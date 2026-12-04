import * as g from "../lib/guard.ts";
import { MODEL } from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";

/**
 * Drawdy's kv-storage: IndexedDB on Drawdy's origin, so the model survives
 * reloads, which nothing inside the webview's sandbox can do. Payloads
 * travel by structured clone, so Blobs go in and come back as Blobs.
 *
 * If the user denies `storage`, every read misses and the model downloads
 * again each session; nothing else changes.
 */
export type Store = {
    get: (key: string) => Promise<Record<string, unknown> | null>;
    put: (key: string, value: Record<string, unknown>) => Promise<void>;
    delete: (key: string) => Promise<void>;
};

export const kvStore = (ddp: Ddp): Store => ({
    get: async (key) => (await ddp.tryCall("command:kv-storage:get", { key }))?.got ?? null,
    put: async (key, value) => {
        await ddp.call("command:kv-storage:set", { key, payload: value });
    },
    delete: async (key) => {
        await ddp.tryCall("command:kv-storage:delete", { key });
    },
});

const SETUP_KEY = "setup";
const setupRecord = g.object({ revision: g.string });

/**
 * Remembers on this device that the user agreed to the one-time download,
 * so later sessions load the model without asking. A new model revision
 * asks again: it is a new download.
 */
export const setupFlag = (store: Store) => ({
    isDone: async () => g.parse(setupRecord, await store.get(SETUP_KEY).catch(() => null))?.revision === MODEL.revision,
    markDone: () => store.put(SETUP_KEY, { revision: MODEL.revision }).catch(() => undefined),
    clear: () => store.delete(SETUP_KEY),
});
