import type { ContextMenu, DriverModule, DriverSubscriptionEvent } from "@drawdy/driver-protocol";
import { debounce, serial } from "../lib/fp.ts";
import { appIcon } from "../shared/app-icon.ts";
import { createChannel } from "./channel.ts";
import { createDdp, explain, protocolError } from "./ddp.ts";
import { createEngineClient } from "./engine-client.ts";
import { createReaderClient } from "./reader-client.ts";
import { createRunner } from "./run.ts";
import { describeSelection } from "./source.ts";
import { kvStore, setupFlag } from "./store.ts";

const ACTION_BUTTON_ID = "drawthis:open";
const ACTION_BUTTON_SVG = appIcon(20);
const MENU: ContextMenu = { menuId: "drawthis:draw", menuTitle: "Draw This!" };

export type Runtime = {
    start: () => Promise<void>;
    handle: (event: DriverSubscriptionEvent) => Promise<void>;
};

const REGISTER_RETRIES_MS = [800, 2000, 4000, 8000, 15000];

const UNREADABLE =
    "Draw This! can't read this board without permission. Turn it on in Extensions › Draw This! › Manage permissions.";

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
    const reader = createReaderClient({ channel });
    const notify = (text: string, tone: "info" | "success" | "error") => channel.post({ type: "notice", text, tone });
    const runner = createRunner({
        ddp,
        generateId: args.generateId,
        engine,
        reader,
        report: (run) => channel.post({ type: "run", run }),
        feed: (runId, lines) => channel.post({ type: "feed", runId, lines }),
        notify,
        theme: () => styling.theme,
    });

    let toldDenied = false;
    const unreadable = (err: unknown) => {
        if (protocolError(err)?.type !== "unauthorized" || toldDenied) return;
        toldDenied = true;
        notify(UNREADABLE, "error");
    };
    const recountSelection = debounce(() => {
        describeSelection(ddp).then((selection) => channel.post({ type: "selection", selection }), unreadable);
    }, 120);

    // Subscribed only when the panel opens, so Drawdy asks for the scene permission then, not on load.
    let watching = false;
    const watchSelection = async () => {
        if (watching) return;
        watching = true;
        await ddp.tryCall("subscription:scene:drawdy-element-selection");
        recountSelection();
    };

    const setup = setupFlag(store);
    let setupDone: boolean | null = null;

    const openPanel = async () => {
        await channel.open();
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

    // Serial, so two quick clicks can't both pass the runner's "already drawing" check.
    const queue = serial();
    const draw = () =>
        queue(() =>
            safely(async () => {
                await openPanel();
                if (!setupDone) {
                    notify("Draw This! needs its one-time download first. Choose Download model above.", "info");
                    return;
                }
                await runner.start();
            })
        );

    channel.subscribe((message) => {
        const recover = (err: unknown) => notify(explain(err), "error");
        switch (message.type) {
            case "ready": {
                if (setupDone !== null) channel.post({ type: "setup", needed: !setupDone });
                const run = runner.current();
                channel.post({ type: "run", run });
                // A reloaded panel shows the last drawing's feed so far.
                if (run) channel.post({ type: "feed", runId: run.id, lines: runner.lines() });
                return recountSelection();
            }
            case "download":
                return void engine.prepare();
            case "engine-state":
                if (message.state.phase !== "ready" || setupDone === true) return;
                setupDone = true;
                channel.post({ type: "setup", needed: false });
                return void setup.markDone();
            case "draw":
                return void draw();
            case "stop-run":
                return runner.stop();
            case "remove-run":
                return void runner.remove().catch(recover);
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

    // The button and the menu need the dom permission, which on install is granted only after
    // activation: retry until it lands. Nothing here may reject `activate`, or Drawdy fails the install.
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

    // Long actions are not awaited: events keep flowing while they run.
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
