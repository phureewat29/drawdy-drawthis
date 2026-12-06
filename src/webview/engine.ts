import type { Crop, DriverToWebview, EngineState, WebviewConfig, WebviewToDriver } from "../shared/protocol.ts";
import type { Depot, RepoFile } from "./depot.ts";
import type { LogitsProcessor, Model, Processor, ProgressInfo, RawImage, StoppingCriteria, Transformers } from "./transformers.ts";

export type EngineDeps = {
    config: WebviewConfig;
    post: (message: WebviewToDriver) => void;
    onState: (state: EngineState) => void;
    /** Where the models' files and transformers.js come from. */
    depot: Depot;
    /** Runs jobs one at a time, the word reader's among them: a drawing never races a load or a removal. */
    enqueue: (job: () => Promise<unknown>) => void;
};

export type Engine = {
    handle: (message: Extract<DriverToWebview, { type: "prepare" | "generate" | "stop" | "forget" }>) => void;
    current: () => EngineState;
};

/**
 * The picture model: an image-to-SVG vision-language model on transformers.js
 * and WebGPU. It has every model's files downloaded once, then writes SVG
 * for a picture token by token.
 *
 * Self-contained by design: the driver serializes this function into the
 * webview, so it may only use its parameters, browser globals and what it
 * defines itself.
 */
export const createEngine = ({ config, post, onState, depot, enqueue }: EngineDeps): Engine => {
    const { model: MODEL, reader: READER } = config;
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
    /**
     * After a loop, each retry samples this much more freely, up to
     * MAX_TEMPERATURE, to leave the rut: for its first HEAT_TOKENS tokens, an
     * element or two (assumed enough, not measured), then at TEMPERATURE
     * again. Kept up, the heat shows in the drawing: one drawn at 0.8 from
     * its 7,900th character on came out as scribbles.
     */
    const RETRY_HEAT = 0.3;
    const MAX_TEMPERATURE = 1;
    const HEAT_TOKENS = 200;
    /** Has the first `tokens` tokens sampled at `hot` rather than TEMPERATURE: it runs after the library has divided the logits by TEMPERATURE. */
    const heatedFor = (hot: number, tokens: number): LogitsProcessor => {
        let written = 0;
        return (_ids, logits) => {
            if (written++ >= tokens) return logits;
            for (let i = 0; i < logits.data.length; i++) logits.data[i] *= TEMPERATURE / hot;
            return logits;
        };
    };
    const TEXT_EVERY_MS = 100;
    const PROGRESS_EVERY_MS = 150;
    /** An unused model gives its GPU memory back after this long. */
    const IDLE_UNLOAD_MS = 15 * 60 * 1000;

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

    /** The one-time download: the picture model at this precision, and the word reader, which loads its own files later. */
    const filesFor = (precision: Precision): RepoFile[] => [
        ...[...MODEL.shared, ...MODEL[precision].files].map((file) => ({ repo: MODEL, file })),
        ...[READER.detector, READER.recogniser].flatMap((repo) => repo.files.map((file) => ({ repo, file }))),
    ];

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
            const lib = await depot.library();
            await depot.download(filesFor(precision), (loaded, total) => setState({ phase: "downloading", loaded, total }));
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
            depot.release();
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
            const lib = await depot.library();
            const { raw, picture, scaled } = await prepareImage(lib, message.image, message.crop);
            if (cancelled.delete(runId)) {
                post({ type: "gen-done", runId, tokens: 0, ms: Math.round(performance.now() - started), stopped: true });
                return;
            }
            // Carrying on after a loop: the SVG so far is the start of the answer.
            const inputs = await processor!(raw, PROMPT + message.prefix);
            const heat = message.tries > 0 ? { temperature: Math.min(MAX_TEMPERATURE, TEMPERATURE + RETRY_HEAT * message.tries), tokens: HEAT_TOKENS } : null;
            post({ type: "gen-started", runId, info: { picture, scaled, side: SIDE, temperature: TEMPERATURE, heat, promptTokens: promptTokens(inputs) } });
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
                temperature: TEMPERATURE,
                logits_processor: heat ? [heatedFor(heat.temperature, heat.tokens)] : [],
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
        await depot.clear();
        setState({ phase: "idle", precision: loadedPrecision ?? undefined });
        post({ type: "forgotten" });
    };

    const handle = (message: Extract<DriverToWebview, { type: "prepare" | "generate" | "stop" | "forget" }>) => {
        switch (message.type) {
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
        }
    };

    // Tell the panel early whether this browser can run the model at all.
    void probe().then((support) =>
        setState("reason" in support ? { phase: "unsupported", reason: support.reason } : { phase: "idle", precision: support.precision })
    );

    return { handle, current: () => state };
};
