import type { Crop, DriverToWebview, EngineState, ModelFile, WebviewConfig, WebviewToDriver } from "../shared/protocol.ts";
import type { CustomCache, Model, Processor, ProgressInfo, RawImage, StoppingCriteria, Transformers } from "./transformers.ts";

export type EngineDeps = {
    config: WebviewConfig;
    post: (message: WebviewToDriver) => void;
    onState: (state: EngineState) => void;
    /**
     * `import()` from the generated script: compiled code may not contain
     * `import()` itself, since compilers rewrite it with helpers that would
     * not exist in the webview.
     */
    importModule: (url: string) => Promise<unknown>;
};

export type Engine = {
    handle: (message: DriverToWebview) => void;
    current: () => EngineState;
};

/**
 * The picture model: an image-to-SVG vision-language model on transformers.js
 * and WebGPU. It downloads its files once, in resumable pieces kept in
 * Drawdy's storage, then writes SVG for a picture token by token.
 *
 * Self-contained by design: the driver serializes this function into the
 * webview, so it may only use its parameters, browser globals and what it
 * defines itself.
 */
export const createEngine = ({ config, post, onState, importModule }: EngineDeps): Engine => {
    const { model: MODEL } = config;
    /** Downloads are stored in pieces this size, so an interrupted one resumes. */
    const CHUNK_BYTES = 64 * 1024 * 1024;
    const PROMPT = "<image> SVG:";
    /** Enough for the longest SVGs the model writes, well inside its context. */
    const MAX_NEW_TOKENS = 16384;
    /**
     * The model reads a square this many pixels on a side: the picture scaled
     * to fit and centred on grey, exactly as its reference code prepares it.
     * Padded any other way, it takes the bars for part of the picture and
     * draws a square canvas.
     */
    const SIDE = 2048;
    const PAD_GREY = "rgb(127, 127, 127)";
    /**
     * Low, for notes, plans and diagrams: their words and lines come out
     * exact. Sampling, not always the likeliest word, keeps the model out of
     * the ruts that greedy decoding falls into, such as one letter drawn
     * over and over.
     */
    const TEMPERATURE = 0.2;
    /** After a loop, each retry samples this much more freely, up to MAX_TEMPERATURE, to leave the rut. */
    const RETRY_HEAT = 0.3;
    const MAX_TEMPERATURE = 1;
    const TEXT_EVERY_MS = 100;
    const PROGRESS_EVERY_MS = 150;
    /** An unused model gives its GPU memory back after this long. */
    const IDLE_UNLOAD_MS = 15 * 60 * 1000;
    const REPO_PREFIX = `https://huggingface.co/${MODEL.id}/resolve/${encodeURIComponent(MODEL.revision)}/`;

    type Precision = "fp16" | "fp32";
    type GpuAdapter = { features: { has(name: string): boolean } };
    type GpuNavigator = Navigator & { gpu?: { requestAdapter(options?: object): Promise<GpuAdapter | null> } };

    const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));
    const log = (level: "info" | "warn" | "error", message: string) => post({ type: "log", level, message });

    let state: EngineState = { phase: "idle" };
    const setState = (next: EngineState) => {
        state = next;
        post({ type: "engine-state", state: next });
        onState(next);
    };

    // Storage lives with the driver: this frame's opaque origin has no
    // IndexedDB or Cache API of its own.
    type StoreReply = { value: Record<string, unknown> | null; ok: boolean };
    let storeSeq = 0;
    const storeReplies = new Map<number, (reply: StoreReply) => void>();
    const storeRequest = (message: Extract<WebviewToDriver, { type: "store-get" | "store-put" | "store-delete" }>) =>
        new Promise<StoreReply>((resolve) => {
            storeReplies.set(message.requestId, resolve);
            post(message);
        });
    const storeGet = async (key: string) => (await storeRequest({ type: "store-get", requestId: storeSeq++, key })).value;
    /** Whether storage took the value. */
    const storePut = async (key: string, value: Record<string, unknown>) =>
        (await storeRequest({ type: "store-put", requestId: storeSeq++, key, value })).ok;
    const storeDelete = (key: string) => storeRequest({ type: "store-delete", requestId: storeSeq++, key });
    const blobOf = (value: Record<string, unknown> | null) => (value?.blob instanceof Blob ? value.blob : null);

    /**
     * Pieces storage refused this session (the permission was denied, or the
     * disk is full): the model still loads from them, it just downloads again
     * next session. Dropped once the model is loaded.
     */
    let sessionChunks = new Map<string, Blob>();
    /** Attempts per file before a download gives up; each resumes where the last stopped. */
    const DOWNLOAD_ATTEMPTS = 5;

    const fileKey = (path: string) => `model/${MODEL.revision}/${path}`;
    const chunkKey = (path: string, index: number) => `${fileKey(path)}#${index}`;
    const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK_BYTES));

    type Manifest = { size: number; chunks: number; complete: boolean };
    const readManifest = async (file: ModelFile): Promise<Manifest | null> => {
        const value = await storeGet(fileKey(file.path));
        if (!value || value.size !== file.size || typeof value.chunks !== "number") return null;
        return { size: file.size, chunks: value.chunks, complete: value.complete === true };
    };

    /** A downloaded file, whole, or null if any piece is missing. */
    const readFile = async (file: ModelFile): Promise<Blob | null> => {
        const pieces = await Promise.all(
            Array.from({ length: chunkCount(file.size) }, async (_, i) => {
                const key = chunkKey(file.path, i);
                return sessionChunks.get(key) ?? blobOf(await storeGet(key));
            })
        );
        if (pieces.some((p) => p === null)) return null;
        const blob = new Blob(pieces as Blob[]);
        return blob.size === file.size ? blob : null;
    };

    /**
     * Streams one file from Hugging Face into pieces in storage. After an
     * interruption it asks only for the bytes it lacks: a dropped connection
     * resumes on its own, a few times, before the download fails.
     */
    const downloadFile = async (file: ModelFile, onBytes: (n: number) => void) => {
        for (let attempt = 1; ; attempt++) {
            const before = (await readManifest(file))?.chunks ?? 0;
            try {
                return await downloadFileOnce(file, onBytes);
            } catch (err) {
                const after = (await readManifest(file))?.chunks ?? 0;
                // Bytes past the last stored piece are fetched again.
                if (attempt >= DOWNLOAD_ATTEMPTS) throw err;
                log("warn", `download of ${file.path} interrupted (${describe(err)}), resuming`);
                onBytes(-Math.max(0, partialBytes));
                partialBytes = 0;
                if (after <= before) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
            }
        }
    };
    /** Bytes of the current file received since its last stored piece. */
    let partialBytes = 0;

    const downloadFileOnce = async (file: ModelFile, onBytes: (n: number) => void) => {
        partialBytes = 0;
        const manifest = await readManifest(file);
        if (manifest?.complete && (await readFile(file))) return;
        let have = manifest?.chunks ?? 0;
        const from = have * CHUNK_BYTES;
        const url = REPO_PREFIX + file.path;
        let response = await fetch(url, from > 0 ? { headers: { Range: `bytes=${from}-` } } : undefined);
        if (from > 0 && response.status === 200) {
            // The server sent the whole file instead: start over.
            onBytes(-from);
            have = 0;
        } else if (from > 0 && response.status === 416) {
            response = await fetch(url);
            onBytes(-from);
            have = 0;
        }
        if (!response.ok || !response.body) throw new Error(`Could not download ${file.path} (HTTP ${response.status})`);
        const reader = response.body.getReader();
        let parts: BlobPart[] = [];
        let pending = 0;
        const keep = async (piece: Blob) => {
            const key = chunkKey(file.path, have);
            if (!(await storePut(key, { blob: piece }))) sessionChunks.set(key, piece);
            have++;
            await storePut(fileKey(file.path), { size: file.size, chunks: have, complete: false });
        };
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value);
            pending += value.byteLength;
            onBytes(value.byteLength);
            while (pending >= CHUNK_BYTES) {
                const joined = new Blob(parts);
                await keep(joined.slice(0, CHUNK_BYTES));
                const rest = joined.slice(CHUNK_BYTES);
                parts = [rest];
                pending = rest.size;
            }
            partialBytes = pending;
        }
        if (pending > 0) await keep(new Blob(parts));
        if (have !== chunkCount(file.size)) throw new Error(`Download of ${file.path} was cut short`);
        await storePut(fileKey(file.path), { size: file.size, chunks: have, complete: true });
    };

    const filesFor = (precision: Precision): ModelFile[] => [...MODEL.shared, ...MODEL[precision].files];

    /** Downloads every file this precision needs that the device lacks. */
    const downloadAll = async (precision: Precision) => {
        const files = filesFor(precision);
        const total = files.reduce((s, f) => s + f.size, 0);
        const manifests = await Promise.all(files.map(readManifest));
        const missing = files.filter((_, i) => !manifests[i]?.complete);
        if (missing.length === 0) return;
        let loaded = files.reduce(
            (s, f, i) => s + (manifests[i]?.complete ? f.size : Math.min(f.size, (manifests[i]?.chunks ?? 0) * CHUNK_BYTES)),
            0
        );
        let reportedAt = 0;
        const report = (force = false) => {
            const now = performance.now();
            if (!force && now - reportedAt < PROGRESS_EVERY_MS) return;
            reportedAt = now;
            setState({ phase: "downloading", loaded: Math.max(0, loaded), total });
        };
        report(true);
        for (const file of missing) {
            await downloadFile(file, (n) => {
                loaded += n;
                report();
            });
        }
        report(true);
    };

    const sha256 = async (blob: Blob) =>
        Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), (b) =>
            b.toString(16).padStart(2, "0")
        ).join("");

    /** Caches what transformers.js fetches beyond the pinned files (ONNX Runtime's WebAssembly). */
    const CACHE_INDEX = "cache-index";
    const cacheKeyFor = (url: string) => `cache/${url}`;
    const rememberCacheKey = async (key: string) => {
        const index = await storeGet(CACHE_INDEX);
        const keys = Array.isArray(index?.keys) ? (index.keys as string[]) : [];
        if (!keys.includes(key)) await storePut(CACHE_INDEX, { keys: [...keys, key] });
    };

    const pinned = new Map<string, ModelFile>(
        [...MODEL.shared, ...MODEL.fp16.files, ...MODEL.fp32.files].map((f) => [f.path, f])
    );
    const customCache: CustomCache = {
        match: async (url) => {
            const file = url.startsWith(REPO_PREFIX) ? pinned.get(url.slice(REPO_PREFIX.length)) : undefined;
            const blob = file ? await readFile(file) : blobOf(await storeGet(cacheKeyFor(url)));
            return blob ? new Response(blob, { headers: { "content-length": String(blob.size) } }) : undefined;
        },
        put: async (url, response) => {
            // Model files are stored by the downloader, in pieces.
            if (url.startsWith(REPO_PREFIX) && pinned.has(url.slice(REPO_PREFIX.length))) return;
            await storePut(cacheKeyFor(url), { blob: await response.blob() });
            await rememberCacheKey(cacheKeyFor(url));
        },
    };

    /**
     * transformers.js comes from jsDelivr (the marketplace allows no npm
     * imports), must match its pinned SHA-256, and is kept with the model.
     */
    const fetchLibrary = async (): Promise<Transformers> => {
        const { url, sha256: expected } = config.transformers;
        const key = cacheKeyFor(url);
        const cached = blobOf(await storeGet(key));
        const download = async (): Promise<Blob> => {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`Could not download transformers.js (HTTP ${response.status})`);
            return response.blob();
        };
        const source: Blob = cached ?? (await download());
        if ((await sha256(source)) !== expected) throw new Error("transformers.js did not match its pinned SHA-256");
        if (!cached) {
            await storePut(key, { blob: source });
            await rememberCacheKey(key);
        }
        const lib = (await importModule(URL.createObjectURL(new Blob([source], { type: "text/javascript" })))) as Transformers;
        lib.env.allowLocalModels = false;
        lib.env.allowRemoteModels = true;
        lib.env.useBrowserCache = false;
        lib.env.useCustomCache = true;
        lib.env.customCache = customCache;
        return lib;
    };
    let library: Promise<Transformers> | null = null;
    const loadLibrary = () => {
        library ??= fetchLibrary().catch((err: unknown) => {
            library = null;
            throw err;
        });
        return library;
    };

    /** WebGPU and its precision, or why this browser can't run the model. */
    let probed: Promise<{ precision: Precision } | { reason: string }> | null = null;
    const probe = () => {
        probed ??= (async () => {
            const gpu = (navigator as GpuNavigator).gpu;
            if (!gpu) {
                return { reason: "Draw This! needs WebGPU, which this browser doesn't have. Try Chrome or Edge on a computer." };
            }
            const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
            if (!adapter) return { reason: "WebGPU is turned off or unavailable on this device, and Draw This! needs it." };
            return { precision: adapter.features.has("shader-f16") ? ("fp16" as const) : ("fp32" as const) };
        })();
        return probed;
    };

    let model: Model | null = null;
    let processor: Processor | null = null;
    let loadedPrecision: Precision | null = null;

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const unload = async () => {
        clearTimeout(idleTimer);
        const m = model;
        model = null;
        processor = null;
        await m?.dispose().catch(() => undefined);
        if (state.phase === "ready") setState({ phase: "idle", precision: loadedPrecision ?? undefined });
    };
    const restartIdleTimer = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => void unload(), IDLE_UNLOAD_MS);
    };

    /** Downloads what is missing, then loads the model onto the GPU. */
    const load = async (): Promise<void> => {
        if (model && processor) return;
        const support = await probe();
        if ("reason" in support) {
            setState({ phase: "unsupported", reason: support.reason });
            throw new Error(support.reason);
        }
        const { precision } = support;
        const started = performance.now();
        try {
            setState({ phase: "loading", progress: 0, detail: "Starting" });
            const lib = await loadLibrary();
            await downloadAll(precision);
            setState({ phase: "loading", progress: 0, detail: "Loading the model" });
            let reportedAt = 0;
            const progress_callback = (info: ProgressInfo) => {
                if (info.status !== "progress_total" || !("total" in info) || info.total <= 0) return;
                const now = performance.now();
                const finished = info.loaded >= info.total;
                if (!finished && now - reportedAt < PROGRESS_EVERY_MS) return;
                reportedAt = now;
                // Once every byte is in, ONNX Runtime builds the GPU sessions,
                // which takes a while and reports nothing.
                setState(
                    finished
                        ? { phase: "loading", progress: null, detail: "Preparing the GPU" }
                        : { phase: "loading", progress: info.loaded / info.total, detail: "Loading the model" }
                );
            };
            const { id, revision } = MODEL;
            const [p, m] = await Promise.all([
                lib.AutoProcessor.from_pretrained(id, { revision }),
                lib.AutoModelForImageTextToText.from_pretrained(id, {
                    revision,
                    device: "webgpu",
                    dtype: { ...MODEL[precision].dtype },
                    progress_callback,
                }),
            ]);
            processor = p;
            model = m;
            loadedPrecision = precision;
            sessionChunks = new Map();
            setState({ phase: "ready", precision, loadMs: Math.round(performance.now() - started) });
            restartIdleTimer();
        } catch (err) {
            setState({ phase: "error", message: describe(err) });
            throw err;
        }
    };

    const decode = async (blob: Blob): Promise<CanvasImageSource & { width: number; height: number }> => {
        try {
            return await createImageBitmap(blob);
        } catch {
            // SVG and a few other formats only decode through an <img>.
            const url = URL.createObjectURL(blob);
            try {
                const img = new Image();
                img.src = url;
                await img.decode();
                return img;
            } finally {
                URL.revokeObjectURL(url);
            }
        }
    };

    /**
     * The picture as the model reads it: cropped, flattened onto white (it
     * was trained on opaque pictures), scaled up or down to fit SIDE × SIDE
     * and centred on grey. Also its size, cropped and scaled, for the feed.
     */
    const prepareImage = async (lib: Transformers, blob: Blob, crop: Crop | null) => {
        const image = await decode(blob);
        const [x0, y0] = crop?.topLeft ?? [0, 0];
        const [x1, y1] = crop?.bottomRight ?? [1, 1];
        const sx = x0 * image.width;
        const sy = y0 * image.height;
        const sw = Math.max(1, (x1 - x0) * image.width);
        const sh = Math.max(1, (y1 - y0) * image.height);
        /** The picture at w × h, on white, centred in a canvas of side × side (grey around it). */
        const draw = (w: number, h: number, side = 0) => {
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(w, side);
            canvas.height = Math.max(h, side);
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
            ctx.imageSmoothingQuality = "high";
            ctx.fillStyle = PAD_GREY;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            const x = Math.floor((canvas.width - w) / 2);
            const y = Math.floor((canvas.height - h) / 2);
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(x, y, w, h);
            ctx.drawImage(image, sx, sy, sw, sh, x, y, w, h);
            return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const fit = SIDE / Math.max(sw, sh);
        const width = Math.max(1, Math.round(sw * fit));
        const height = Math.max(1, Math.round(sh * fit));
        const raw: RawImage = new lib.RawImage(draw(width, height, SIDE), SIDE, SIDE, 4);
        if ("close" in image && typeof image.close === "function") image.close();
        return { raw, picture: { width: Math.round(sw), height: Math.round(sh) }, scaled: { width, height } };
    };

    /** The prompt's length in tokens, from the processor's `input_ids` (shaped batch × tokens), if it has them. */
    const promptTokens = (inputs: Record<string, unknown>): number | null => {
        const dims = (inputs.input_ids as { dims?: unknown } | undefined)?.dims;
        const last = Array.isArray(dims) ? dims[dims.length - 1] : undefined;
        return typeof last === "number" ? last : null;
    };

    // A drawing in progress, and drawings stopped before they began.
    let stopping: StoppingCriteria | null = null;
    let generatingRun: string | null = null;
    const cancelled = new Set<string>();

    const generate = async (message: Extract<DriverToWebview, { type: "generate" }>) => {
        const { runId } = message;
        const started = performance.now();
        if (cancelled.delete(runId)) {
            post({ type: "gen-done", runId, tokens: 0, ms: 0, stopped: true });
            return;
        }
        clearTimeout(idleTimer);
        try {
            await load();
            const lib = await loadLibrary();
            const { raw, picture, scaled } = await prepareImage(lib, message.image, message.crop);
            if (cancelled.delete(runId)) {
                post({ type: "gen-done", runId, tokens: 0, ms: Math.round(performance.now() - started), stopped: true });
                return;
            }
            // Carrying on after a loop: the SVG so far is the start of the answer.
            const inputs = await processor!(raw, PROMPT + message.prefix);
            const temperature = Math.min(MAX_TEMPERATURE, TEMPERATURE + RETRY_HEAT * message.attempt);
            post({ type: "gen-started", runId, info: { picture, scaled, side: SIDE, temperature, promptTokens: promptTokens(inputs) } });
            stopping = new lib.InterruptableStoppingCriteria();
            generatingRun = runId;
            let buffered = "";
            let tokens = 0;
            let sentAt = performance.now();
            const send = () => {
                if (!buffered) return;
                post({ type: "svg", runId, text: buffered, tokens });
                buffered = "";
                sentAt = performance.now();
            };
            const streamer = new lib.TextStreamer(processor!.tokenizer, {
                skip_prompt: true,
                skip_special_tokens: true,
                callback_function: (text) => {
                    buffered += text;
                    if (performance.now() - sentAt >= TEXT_EVERY_MS) send();
                },
                token_callback_function: () => {
                    tokens++;
                },
            });
            await model!.generate({
                ...inputs,
                do_sample: true,
                temperature,
                max_new_tokens: MAX_NEW_TOKENS,
                repetition_penalty: 1.0,
                streamer,
                stopping_criteria: [stopping],
            });
            send();
            post({
                type: "gen-done",
                runId,
                tokens,
                ms: Math.round(performance.now() - started),
                stopped: stopping.interrupted,
            });
        } catch (err) {
            log("error", `drawing failed: ${describe(err)}`);
            post({ type: "gen-failed", runId, message: `The picture model failed: ${describe(err)}` });
        } finally {
            stopping = null;
            generatingRun = null;
            cancelled.delete(runId);
            if (model) restartIdleTimer();
        }
    };

    /** Deletes every downloaded file, so the device gets its space back. */
    const forget = async () => {
        await unload();
        for (const file of [...MODEL.shared, ...MODEL.fp16.files, ...MODEL.fp32.files]) {
            for (let i = 0; i < chunkCount(file.size); i++) await storeDelete(chunkKey(file.path, i));
            await storeDelete(fileKey(file.path));
        }
        const index = await storeGet(CACHE_INDEX);
        for (const key of Array.isArray(index?.keys) ? (index.keys as string[]) : []) await storeDelete(key);
        await storeDelete(CACHE_INDEX);
        sessionChunks = new Map();
        library = null;
        setState({ phase: "idle", precision: loadedPrecision ?? undefined });
        post({ type: "forgotten" });
    };

    // One job at a time: a drawing never races a load or a removal.
    let queue: Promise<unknown> = Promise.resolve();
    const enqueue = (job: () => Promise<unknown>) => {
        queue = queue.then(job).catch(() => undefined);
    };

    const handle = (message: DriverToWebview) => {
        switch (message.type) {
            case "store-got":
                storeReplies.get(message.requestId)?.({ value: message.value, ok: true });
                storeReplies.delete(message.requestId);
                return;
            case "store-done":
                storeReplies.get(message.requestId)?.({ value: null, ok: message.ok });
                storeReplies.delete(message.requestId);
                return;
            case "prepare":
                return enqueue(load);
            case "generate":
                return enqueue(() => generate(message));
            case "stop":
                if (generatingRun === message.runId) stopping?.interrupt();
                else cancelled.add(message.runId);
                return;
            case "forget":
                return enqueue(forget);
            default:
                return;
        }
    };

    // Tell the panel early whether this browser can run the model at all.
    void probe().then((support) =>
        setState("reason" in support ? { phase: "unsupported", reason: support.reason } : { phase: "idle", precision: support.precision })
    );

    return { handle, current: () => state };
};
