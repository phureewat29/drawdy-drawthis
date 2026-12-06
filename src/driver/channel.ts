import type { ModuleStyling } from "@drawdy/driver-protocol";
import { parse } from "../lib/guard.ts";
import {
    downloadSize,
    MODEL,
    READER,
    TRANSFORMERS,
    webviewToDriver,
    type DriverToWebview,
    type WebviewConfig,
    type WebviewToDriver,
} from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";
import { webviewHtml } from "./webview-html.ts";

const WEBVIEW_ID = "drawthis:panel";
const START_TIMEOUT_MS = 20_000;

const CONFIG: WebviewConfig = {
    model: MODEL,
    reader: READER,
    transformers: TRANSFORMERS,
    downloadBytes: { fp16: downloadSize("fp16"), fp32: downloadSize("fp32") },
};

export type Channel = {
    id: string;
    /** Opens the panel, or brings it back, and resolves once its script is listening. */
    open: () => Promise<void>;
    /** Resolves once the webview is listening, opening it only if needed. */
    ensure: () => Promise<void>;
    post: (message: DriverToWebview) => void;
    receive: (raw: unknown) => void;
    subscribe: (handler: (message: WebviewToDriver) => void) => void;
    pushTheme: () => void;
};

/** Drawdy's `--dd-*` tokens for the webview's `:root`, plus the colour scheme so form controls and scrollbars match. */
const themeCss = (styling: ModuleStyling): string =>
    `color-scheme: ${styling.theme};` +
    Object.entries(styling.tokens ?? {})
        .filter(([name]) => name.startsWith("--dd-"))
        .map(([name, value]) => `${name}: ${value};`)
        .join("");

/** The driver's end of the webview: queues messages until its script announces `ready`, and checks every message coming back. */
export const createChannel = (deps: { ddp: Ddp; styling: () => ModuleStyling }): Channel => {
    const { ddp, styling } = deps;
    const id = WEBVIEW_ID;
    let ready = false;
    let queued: DriverToWebview[] = [];
    let waiters: (() => void)[] = [];
    let opening: Promise<void> | null = null;
    const handlers = new Set<(message: WebviewToDriver) => void>();

    const send = (message: DriverToWebview) =>
        ddp.tryCall("command:webview:post-message", { webviewDomId: id, message });

    const post = (message: DriverToWebview) => {
        if (ready) void send(message);
        else queued = [...queued, message];
    };

    const markReady = () => {
        if (ready) return;
        ready = true;
        void send({ type: "theme", css: themeCss(styling()) });
        queued.forEach((message) => void send(message));
        waiters.forEach((wake) => wake());
        queued = [];
        waiters = [];
    };

    const waitReady = () =>
        new Promise<void>((resolve, reject) => {
            if (ready) return resolve();
            const timer = setTimeout(() => reject(new Error("The Draw This! panel did not start")), START_TIMEOUT_MS);
            waiters = [
                ...waiters,
                () => {
                    clearTimeout(timer);
                    resolve();
                },
            ];
        });

    // Drawdy removes a driver's webview with the driver, so this id is always ours. It keeps its
    // state while closed, which the model needs: a drawing goes on with the panel closed.
    const create = async () => {
        await ddp.call("command:webview:create", {
            webviewDomId: id,
            htmlContent: webviewHtml(themeCss(styling()), CONFIG),
            keepStateWhenClosed: true,
        });
        await waitReady();
    };

    const open = () => {
        opening ??= create().finally(() => {
            opening = null;
        });
        return opening;
    };

    const receive = (raw: unknown) => {
        const message = parse(webviewToDriver, raw);
        if (!message) {
            console.warn(`[drawthis] ignored a malformed webview message: ${JSON.stringify(raw)?.slice(0, 300)}`);
            return;
        }
        if (message.type === "ready") markReady();
        handlers.forEach((handler) => handler(message));
    };

    return {
        id,
        open,
        ensure: async () => {
            if (!ready) await open();
        },
        post,
        receive,
        subscribe: (handler) => void handlers.add(handler),
        pushTheme: () => {
            if (ready) void send({ type: "theme", css: themeCss(styling()) });
        },
    };
};
