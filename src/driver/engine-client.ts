import type { Crop, EngineState, GenInfo, WebviewToDriver } from "../shared/protocol.ts";
import type { Channel } from "./channel.ts";
import type { Store } from "./store.ts";

export type GenerationHandlers = {
    /** The model began writing, set up as `info` says. */
    onStarted: (info: GenInfo) => void;
    /** The engine's state changed while this drawing waits on it or runs, such as the model loading. */
    onState: (state: EngineState) => void;
    onText: (text: string, tokens: number) => void;
    onDone: (result: { tokens: number; ms: number; stopped: boolean }) => void;
    onFailed: (message: string) => void;
};

export type GenerationRequest = {
    image: Blob;
    crop: Crop | null;
    /** SVG the model already wrote, to carry on from. */
    prefix: string;
    /** Retries running at the place the model got stuck, 0 for a fresh start: each samples more freely. */
    tries: number;
};

export type EngineClient = {
    state: () => EngineState;
    /** Downloads what is missing and loads the model, ahead of the first drawing. */
    prepare: () => Promise<void>;
    generate: (runId: string, request: GenerationRequest, handlers: GenerationHandlers) => Promise<void>;
    stop: (runId: string) => void;
    /** Deletes the downloaded model from this device. */
    forget: () => Promise<void>;
};

/**
 * How long the engine may stay silent while it owes a drawing. The first
 * drawing compiles the GPU kernels before its first word, so this is
 * generous; silence this long means the webview hung or crashed.
 */
const SILENCE_LIMIT_MS = 240_000;

/** Messages that show the engine itself is alive (the panel's come from the same page). */
export const ENGINE_MESSAGES = new Set<WebviewToDriver["type"]>([
    "engine-state",
    "gen-started",
    "svg",
    "gen-done",
    "gen-failed",
    "store-get",
    "store-put",
]);

/**
 * The driver's handle on the engine running in the webview: starts and
 * stops drawings, routes their text to whoever asked, and answers the
 * engine's storage requests with Drawdy's kv-storage.
 */
export const createEngineClient = (deps: { channel: Channel; store: Store }): EngineClient => {
    const { channel, store } = deps;
    let state: EngineState = { phase: "idle" };
    const runs = new Map<string, GenerationHandlers>();
    let forgetting: (() => void) | null = null;

    let heardAt = Date.now();
    let watchdog: ReturnType<typeof setInterval> | undefined;
    const finish = (runId: string) => {
        const handlers = runs.get(runId);
        runs.delete(runId);
        if (runs.size === 0 && watchdog !== undefined) {
            clearInterval(watchdog);
            watchdog = undefined;
        }
        return handlers;
    };
    const watch = () => {
        heardAt = Date.now();
        watchdog ??= setInterval(() => {
            if (Date.now() - heardAt <= SILENCE_LIMIT_MS) return;
            for (const runId of [...runs.keys()]) {
                finish(runId)?.onFailed("The picture model stopped responding. Reload the page, then try again.");
            }
        }, 5_000);
    };

    channel.subscribe(async (message) => {
        if (ENGINE_MESSAGES.has(message.type)) heardAt = Date.now();
        switch (message.type) {
            case "engine-state":
                state = message.state;
                runs.forEach((handlers) => handlers.onState(message.state));
                return;
            case "gen-started":
                return runs.get(message.runId)?.onStarted(message.info);
            case "svg":
                return runs.get(message.runId)?.onText(message.text, message.tokens);
            case "gen-done":
                return finish(message.runId)?.onDone(message);
            case "gen-failed":
                return finish(message.runId)?.onFailed(message.message);
            case "forgotten":
                forgetting?.();
                forgetting = null;
                return;
            case "store-get": {
                const value = await store.get(message.key).catch(() => null);
                return channel.post({ type: "store-got", requestId: message.requestId, value });
            }
            case "store-put": {
                // A failed write (storage denied, disk full) only means a
                // download next session: the engine keeps that piece in memory.
                const ok = await store.put(message.key, message.value).then(
                    () => true,
                    (err: unknown) => {
                        console.warn(`[drawthis] could not keep ${message.key}: ${err instanceof Error ? err.message : String(err)}`);
                        return false;
                    }
                );
                return channel.post({ type: "store-done", requestId: message.requestId, ok });
            }
            case "store-delete":
                await store.delete(message.key);
                return channel.post({ type: "store-done", requestId: message.requestId, ok: true });
            case "log":
                return console[message.level](`[drawthis] ${message.message}`);
            default:
                return;
        }
    });

    return {
        state: () => state,
        prepare: async () => {
            await channel.ensure();
            channel.post({ type: "prepare" });
        },
        generate: async (runId, request, handlers) => {
            await channel.ensure();
            runs.set(runId, handlers);
            watch();
            channel.post({ type: "generate", runId, ...request });
        },
        stop: (runId) => channel.post({ type: "stop", runId }),
        forget: async () => {
            await channel.ensure();
            await new Promise<void>((resolve) => {
                forgetting = resolve;
                channel.post({ type: "forget" });
            });
        },
    };
};
