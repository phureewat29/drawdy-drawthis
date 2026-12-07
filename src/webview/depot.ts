import type { DriverToWebview, ModelFile, WebviewConfig, WebviewToDriver } from "../shared/protocol.ts";
import type { CustomCache, Transformers } from "./transformers.ts";

export type Repo = { id: string; revision: string };

export type RepoFile = { repo: Repo; file: ModelFile };

type DepotDeps = {
    config: WebviewConfig;
    post: (message: WebviewToDriver) => void;
    /** Imports a module from its source, never from a web address; `import()` lives in the generated script (see driver/webview-html.ts). */
    importModule: (source: Blob) => Promise<unknown>;
};

export type Depot = {
    handle: (message: Extract<DriverToWebview, { type: "store-got" | "store-done" }>) => void;
    /** transformers.js, set up to load the models' files from here. */
    library: () => Promise<Transformers>;
    /** Downloads those of `wanted` the device lacks; `onProgress` gets the bytes it has of them and their total. */
    download: (wanted: readonly RepoFile[], onProgress: (loaded: number, total: number) => void) => Promise<void>;
    /** Null if any piece of the file is missing. */
    read: (wanted: RepoFile) => Promise<Blob | null>;
    /** Drops the pieces kept in memory because storage refused them, once the models hold them. */
    release: () => void;
    clear: () => Promise<void>;
};

/**
 * The models' files, downloaded once in resumable pieces into Drawdy's storage and served from
 * there to transformers.js. Self-contained: the driver serializes this function into the webview,
 * so it may use only its parameters, browser globals and what it defines itself.
 */
export const createDepot = ({ config, post, importModule }: DepotDeps): Depot => {
    const { model: MODEL, reader: READER } = config;
    /** Stored in pieces this size, so an interrupted download resumes. */
    const CHUNK_BYTES = 64 * 1024 * 1024;
    const PROGRESS_EVERY_MS = 150;
    const DOWNLOAD_ATTEMPTS = 5;

    const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

    // Storage lives with the driver: this frame's opaque origin has no IndexedDB or Cache API of its own.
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

    /** Pieces storage refused (permission denied, disk full): the models load from these, and download again next session. */
    let sessionChunks = new Map<string, Blob>();

    const urlOf = ({ repo, file }: RepoFile) => `https://huggingface.co/${repo.id}/resolve/${encodeURIComponent(repo.revision)}/${file.path}`;
    // Revisions are commit hashes, so two models' files never share a key.
    const fileKey = ({ repo, file }: RepoFile) => `model/${repo.revision}/${file.path}`;
    const chunkKey = (wanted: RepoFile, index: number) => `${fileKey(wanted)}#${index}`;
    const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK_BYTES));

    const everyFile: RepoFile[] = [
        ...[...MODEL.shared, ...MODEL.fp16.files, ...MODEL.fp32.files].map((file) => ({ repo: MODEL, file })),
        ...[READER.detector, READER.recogniser].flatMap((repo) => repo.files.map((file) => ({ repo, file }))),
    ];
    const pinned = new Map<string, RepoFile>(everyFile.map((wanted) => [urlOf(wanted), wanted]));

    /** The one call that reaches the network: it downloads the pinned model files and transformers.js, and refuses any other URL. */
    const request = (url: string, init?: RequestInit): Promise<Response> =>
        pinned.has(url) || url === config.transformers.url
            ? fetch(url, init)
            : Promise.reject(new Error(`Draw This! downloads only its pinned files, not ${url}`));

    type Manifest = { chunks: number; complete: boolean };
    const readManifest = async (wanted: RepoFile): Promise<Manifest | null> => {
        const value = await storeGet(fileKey(wanted));
        if (!value || value.size !== wanted.file.size || typeof value.chunks !== "number") return null;
        return { chunks: value.chunks, complete: value.complete === true };
    };

    const read = async (wanted: RepoFile): Promise<Blob | null> => {
        const pieces = await Promise.all(
            Array.from({ length: chunkCount(wanted.file.size) }, async (_, i) => {
                const key = chunkKey(wanted, i);
                return sessionChunks.get(key) ?? blobOf(await storeGet(key));
            })
        );
        if (pieces.some((p) => p === null)) return null;
        const blob = new Blob(pieces as Blob[]);
        return blob.size === wanted.file.size ? blob : null;
    };

    /** Bytes of the current file received since its last stored piece. */
    let partialBytes = 0;

    /** A dropped connection resumes from the last stored piece, a few times, before the download fails. */
    const downloadFile = async (wanted: RepoFile, onBytes: (n: number) => void) => {
        for (let attempt = 1; ; attempt++) {
            const before = (await readManifest(wanted))?.chunks ?? 0;
            try {
                return await downloadFileOnce(wanted, onBytes);
            } catch (err) {
                const after = (await readManifest(wanted))?.chunks ?? 0;
                if (attempt >= DOWNLOAD_ATTEMPTS) throw err;
                post({ type: "log", level: "warn", message: `download of ${wanted.file.path} interrupted (${describe(err)}), resuming` });
                // Bytes past the last stored piece are fetched again.
                onBytes(-Math.max(0, partialBytes));
                partialBytes = 0;
                if (after <= before) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
            }
        }
    };

    const downloadFileOnce = async (wanted: RepoFile, onBytes: (n: number) => void) => {
        const { file } = wanted;
        partialBytes = 0;
        const manifest = await readManifest(wanted);
        if (manifest?.complete && (await read(wanted))) return;
        let have = manifest?.chunks ?? 0;
        const from = have * CHUNK_BYTES;
        const url = urlOf(wanted);
        let response = await request(url, from > 0 ? { headers: { Range: `bytes=${from}-` } } : undefined);
        if (from > 0 && response.status === 200) {
            // The server sent the whole file instead: start over.
            onBytes(-from);
            have = 0;
        } else if (from > 0 && response.status === 416) {
            response = await request(url);
            onBytes(-from);
            have = 0;
        }
        if (!response.ok || !response.body) throw new Error(`Could not download ${file.path} (HTTP ${response.status})`);
        const reader = response.body.getReader();
        let parts: BlobPart[] = [];
        let pending = 0;
        const keep = async (piece: Blob) => {
            const key = chunkKey(wanted, have);
            if (!(await storePut(key, { blob: piece }))) sessionChunks.set(key, piece);
            have++;
            await storePut(fileKey(wanted), { size: file.size, chunks: have, complete: false });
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
        await storePut(fileKey(wanted), { size: file.size, chunks: have, complete: true });
    };

    const download = async (wanted: readonly RepoFile[], onProgress: (loaded: number, total: number) => void) => {
        const total = wanted.reduce((s, w) => s + w.file.size, 0);
        const manifests = await Promise.all(wanted.map(readManifest));
        const missing = wanted.filter((_, i) => !manifests[i]?.complete);
        if (missing.length === 0) return;
        let loaded = wanted.reduce(
            (s, w, i) => s + (manifests[i]?.complete ? w.file.size : Math.min(w.file.size, (manifests[i]?.chunks ?? 0) * CHUNK_BYTES)),
            0
        );
        let reportedAt = 0;
        const report = (force = false) => {
            const now = performance.now();
            if (!force && now - reportedAt < PROGRESS_EVERY_MS) return;
            reportedAt = now;
            onProgress(Math.max(0, loaded), total);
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

    /** Lists what transformers.js fetched beyond the pinned files (ONNX Runtime's WebAssembly), for `clear`. */
    const CACHE_INDEX = "cache-index";
    const cacheKeyFor = (url: string) => `cache/${url}`;
    const rememberCacheKey = async (key: string) => {
        const index = await storeGet(CACHE_INDEX);
        const keys = Array.isArray(index?.keys) ? (index.keys as string[]) : [];
        if (!keys.includes(key)) await storePut(CACHE_INDEX, { keys: [...keys, key] });
    };

    const customCache: CustomCache = {
        match: async (url) => {
            const wanted = pinned.get(url);
            const blob = wanted ? await read(wanted) : blobOf(await storeGet(cacheKeyFor(url)));
            return blob ? new Response(blob, { headers: { "content-length": String(blob.size) } }) : undefined;
        },
        put: async (url, response) => {
            // Model files are stored by the downloader, in pieces.
            if (pinned.has(url)) return;
            await storePut(cacheKeyFor(url), { blob: await response.blob() });
            await rememberCacheKey(cacheKeyFor(url));
        },
    };

    /** From jsDelivr, since the marketplace allows no npm imports; pinned by SHA-256 and kept with the models. */
    const fetchLibrary = async (): Promise<Transformers> => {
        const { url, sha256: expected } = config.transformers;
        const key = cacheKeyFor(url);
        const cached = blobOf(await storeGet(key));
        const fetched = async (): Promise<Blob> => {
            const response = await request(url);
            if (!response.ok) throw new Error(`Could not download transformers.js (HTTP ${response.status})`);
            return response.blob();
        };
        const source: Blob = cached ?? (await fetched());
        if ((await sha256(source)) !== expected) throw new Error("transformers.js did not match its pinned SHA-256");
        if (!cached) {
            await storePut(key, { blob: source });
            await rememberCacheKey(key);
        }
        const lib = (await importModule(new Blob([source], { type: "text/javascript" }))) as Transformers;
        lib.env.allowLocalModels = false;
        lib.env.allowRemoteModels = true;
        lib.env.useBrowserCache = false;
        lib.env.useCustomCache = true;
        lib.env.customCache = customCache;
        return lib;
    };
    let loading: Promise<Transformers> | null = null;
    const library = () => {
        loading ??= fetchLibrary().catch((err: unknown) => {
            loading = null;
            throw err;
        });
        return loading;
    };

    const clear = async () => {
        for (const wanted of everyFile) {
            for (let i = 0; i < chunkCount(wanted.file.size); i++) await storeDelete(chunkKey(wanted, i));
            await storeDelete(fileKey(wanted));
        }
        const index = await storeGet(CACHE_INDEX);
        for (const key of Array.isArray(index?.keys) ? (index.keys as string[]) : []) await storeDelete(key);
        await storeDelete(CACHE_INDEX);
        sessionChunks = new Map();
        loading = null;
    };

    const handle = (message: Extract<DriverToWebview, { type: "store-got" | "store-done" }>) => {
        const reply: StoreReply = message.type === "store-got" ? { value: message.value, ok: true } : { value: null, ok: message.ok };
        storeReplies.get(message.requestId)?.(reply);
        storeReplies.delete(message.requestId);
    };

    return {
        handle,
        library,
        download,
        read,
        release: () => {
            sessionChunks = new Map();
        },
        clear,
    };
};
