import type { DriverModule, DriverSubscriptionEvent } from "@drawdy/driver-protocol";
import { debounce, serial } from "../lib/fp.ts";
import * as g from "../lib/guard.ts";
import { appIcon } from "../shared/app-icon.ts";
import { DRAW_STYLES, type DrawStyle } from "../shared/protocol.ts";
import { createChannel } from "./channel.ts";
import { createDdp, explain, protocolError } from "./ddp.ts";
import { createEngineClient } from "./engine-client.ts";
import { MENU } from "./menu.ts";
import { createRunner } from "./run.ts";
import { describeSelection } from "./source.ts";
import { kvStore, setupFlag } from "./store.ts";

const ACTION_BUTTON_ID = "drawthis:open";
/** The extension's own icon, so the sidebar button matches the extensions list. */
const ACTION_BUTTON_SVG = appIcon(20);

export type Runtime = {
    /** Registers the extension's button, menu and subscriptions. */
    start: () => Promise<void>;
    handle: (event: DriverSubscriptionEvent) => Promise<void>;
};

/** When to retry registering UI the user has not granted yet (see `start`). */
const REGISTER_RETRIES_MS = [800, 2000, 4000, 8000, 15000];

const UNREADABLE =
    "Draw This! can't read this board without permission. Turn it on in Extensions › Draw This! › Manage permissions.";

const SETTINGS_KEY = "settings";
const settingsRecord = g.object({ style: g.oneOf(DRAW_STYLES) });

/** Runs `step`, reporting whether it worked; failures are logged, not thrown. */
const attempt = (label: string, step: () => Promise<unknown>): Promise<boolean> =>
    step().then(
        () => true,
        (err: unknown) => {
            console.warn(`[drawthis] ${label} unavailable: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
    );

export const createRuntime = (args: Parameters<DriverModule["activate"]>[0]): Runtime => {
    const ddp = createDdp(args.issueCommand, args.manifest.driverId);
    let styling = args.styling;
    const channel = createChannel({ ddp, styling: () => styling });
    const store = kvStore(ddp);
    const engine = createEngineClient({ channel, store });
    const notify = (text: string, tone: "info" | "success" | "error") => channel.post({ type: "notice", text, tone });
    const runner = createRunner({
        ddp,
        generateId: args.generateId,
        engine,
        report: (run) => channel.post({ type: "run", run }),
        notify,
        theme: () => styling.theme,
    });

    let settings: { style: DrawStyle } = { style: "hatch" };
    let settingsLoaded = false;
    const loadSettings = async () => {
        if (settingsLoaded) return;
        settingsLoaded = true;
        const saved = g.parse(settingsRecord, await store.get(SETTINGS_KEY).catch(() => null));
        if (saved) settings = { style: saved.style };
    };

    let toldDenied = false;
    const unreadable = (err: unknown) => {
        if (protocolError(err)?.type !== "unauthorized" || toldDenied) return;
        toldDenied = true;
        notify(UNREADABLE, "error");
    };
    const recountSelection = debounce(() => {
        describeSelection(ddp).then((selection) => channel.post({ type: "selection", selection }), unreadable);
    }, 120);

    // The selection subscription starts with the panel, so Drawdy asks for
    // the scene permission when the user first opens Draw This!, not on load.
    let watching = false;
    const watchSelection = async () => {
        if (watching) return;
        watching = true;
        await ddp.tryCall("subscription:scene:drawdy-element-selection");
        recountSelection();
    };

    // The model downloads only once the user agrees to it in the panel;
    // after that, this device remembers, and later sessions load it at once.
    const setup = setupFlag(store);
    let setupDone: boolean | null = null;

    const openPanel = async () => {
        await channel.open();
        await loadSettings();
        channel.post({ type: "settings", ...settings });
        await watchSelection();
        setupDone ??= await setup.isDone();
        channel.post({ type: "setup", needed: !setupDone });
        if (setupDone) void engine.prepare();
    };

    const safely = async (job: () => Promise<unknown>) => {
        try {
            await job();
        } catch (err) {
            console.error("[drawthis]", err);
            notify(explain(err), "error");
        }
    };

    // Starting a drawing waits for the one before it to have started, so
    // two quick clicks can't both pass the "already drawing" check.
    const queue = serial();
    /** Draws the selection; without a style, in the one the panel last used. */
    const draw = (style?: DrawStyle) =>
        queue(() =>
            safely(async () => {
                await openPanel();
                if (!setupDone) {
                    notify("Draw This! needs its one-time download first. Choose Download above.", "info");
                    return;
                }
                await runner.start(style ?? settings.style);
            })
        );

    channel.subscribe((message) => {
        const recover = (err: unknown) => notify(explain(err), "error");
        switch (message.type) {
            case "ready":
                if (setupDone !== null) channel.post({ type: "setup", needed: !setupDone });
                channel.post({ type: "settings", ...settings });
                channel.post({ type: "run", run: runner.current() });
                return recountSelection();
            case "download":
                return void engine.prepare();
            case "engine-state":
                // The first time the model is ready, the one-time setup is done.
                if (message.state.phase !== "ready" || setupDone === true) return;
                setupDone = true;
                channel.post({ type: "setup", needed: false });
                return void setup.markDone();
            case "draw":
                return void draw(message.style);
            case "stop-run":
                return runner.stop();
            case "remove-run":
                return void runner.remove().catch(recover);
            case "settings-changed":
                settings = { style: message.style };
                return void store.put(SETTINGS_KEY, settings).catch(() => undefined);
            case "forget-model":
                return void safely(async () => {
                    runner.stop();
                    await engine.forget();
                    await setup.clear();
                    setupDone = false;
                    channel.post({ type: "setup", needed: true });
                    notify("Removed the download from this device.", "success");
                });
            default:
                return;
        }
    });

    // The button and the menu spend the dom permission, which on install is
    // granted only after activation: retry them until it lands. Nothing here
    // may reject `activate`, or Drawdy fails the install.
    const registered = { button: false, menu: false };
    const registerUi = async () => {
        registered.button ||= await attempt("panel button", () =>
            ddp.call("command:dom:create-action-button", { domElementId: ACTION_BUTTON_ID, svg: ACTION_BUTTON_SVG })
        );
        registered.menu ||= await attempt("menu", () => ddp.call("command:context-menu:add", MENU));
    };

    const start = async () => {
        // Subscriptions only need their permission declared, not granted.
        await attempt("subscriptions", async () => {
            await ddp.call("subscription:dom:element-clicked", { domElementId: ACTION_BUTTON_ID });
            await ddp.call("subscription:webview:message", { webviewDomId: channel.id });
            await ddp.call("subscription:dom:theme-changed");
            await ddp.call("subscription:context-menu:clicked", { menuId: MENU.menuId });
        });
        await registerUi();
        REGISTER_RETRIES_MS.forEach((delay) =>
            setTimeout(() => {
                if (!registered.button || !registered.menu) void registerUi();
            }, delay)
        );
    };

    // Long actions are not awaited here: events keep flowing while they run.
    const handle = async (event: DriverSubscriptionEvent) => {
        switch (event.type) {
            case "subscription:dom:theme-changed":
                styling = event.body.styling;
                return channel.pushTheme();
            case "subscription:dom:element-clicked":
                if (event.body.domElementId === ACTION_BUTTON_ID) void safely(openPanel);
                return;
            case "subscription:webview:message":
                if (event.body.webviewDomId === channel.id) channel.receive(event.body.message);
                return;
            case "subscription:context-menu:clicked":
                if (event.body.menuId === MENU.menuId) void draw();
                return;
            case "subscription:scene:drawdy-element-selection":
                return recountSelection();
            default:
                return;
        }
    };

    return { start, handle };
};
