import * as g from "../lib/guard.ts";
import { MODEL } from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";

/**
 * Drawdy's kv-storage: IndexedDB on Drawdy's origin, which the webview's sandbox
 * lacks. Payloads travel by structured clone, so Blobs come back as Blobs.
 * With `storage` denied, every read misses and the model downloads each session.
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

/** Whether this device agreed to the one-time download; a new model revision asks again. */
export const setupFlag = (store: Store) => ({
    isDone: async () => g.parse(setupRecord, await store.get(SETUP_KEY))?.revision === MODEL.revision,
    markDone: () => store.put(SETUP_KEY, { revision: MODEL.revision }).catch(() => undefined),
    clear: () => store.delete(SETUP_KEY),
});
