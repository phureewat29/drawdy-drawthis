import type { DriverToWebview, WebviewConfig, WebviewToDriver } from "../shared/protocol.ts";
import type { createDepot } from "./depot.ts";
import type { createEngine } from "./engine.ts";
import type { createPanel } from "./panel.ts";
import type { createReader } from "./reader.ts";

export type Factories = {
    createDepot: typeof createDepot;
    createEngine: typeof createEngine;
    createReader: typeof createReader;
    createPanel: typeof createPanel;
    importModule: (url: string) => Promise<unknown>;
};

/**
 * The webview's entry point: wires Drawdy's webview API to the models and the
 * panel. The factories arrive as arguments because every function here is
 * serialized into the webview on its own (see driver/webview-html.ts).
 */
export const webviewMain = (
    config: WebviewConfig,
    { createDepot, createEngine, createReader, createPanel, importModule }: Factories
): void => {
    const api = acquireDrawdyApi();
    const post = (message: WebviewToDriver) => api.postMessage(message);
    const panel = createPanel({ post, document, downloadBytes: config.downloadBytes });
    const depot = createDepot({ config, post, importModule });
    // One job at a time across both models: a drawing never races a load, a reading or a removal.
    let queue: Promise<unknown> = Promise.resolve();
    const enqueue = (job: () => Promise<unknown>) => {
        queue = queue.then(job).catch(() => undefined);
    };
    const engine = createEngine({
        config,
        post,
        depot,
        enqueue,
        onState: (state) => panel.dispatch({ type: "engine", state }),
    });
    const reader = createReader({ config, post, depot, enqueue });
    const theme = document.getElementById("theme");

    api.onMessage((raw) => {
        if (typeof raw !== "object" || raw === null || !("type" in raw)) return;
        const message = raw as DriverToWebview;
        switch (message.type) {
            case "theme":
                if (theme) theme.textContent = `:root{${message.css}}`;
                return;
            case "store-got":
            case "store-done":
                return depot.handle(message);
            case "prepare":
            case "generate":
            case "stop":
            case "forget":
                return engine.handle(message);
            case "detect":
            case "recognise":
                return reader.handle(message);
            default:
                return panel.dispatch({ type: "driver", message });
        }
    });

    post({ type: "ready" });
    post({ type: "engine-state", state: engine.current() });
};
