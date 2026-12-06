import type { FeedLine } from "../lib/feed.ts";
import type { DriverToWebview, EngineState, RunInfo, SelectionInfo, Tone, WebviewToDriver } from "../shared/protocol.ts";

export type PanelEvent = { type: "engine"; state: EngineState } | { type: "driver"; message: DriverToWebview };

export type PanelDeps = {
    post: (message: WebviewToDriver) => void;
    document: Document;
    /** Bytes to download for each precision of weights. */
    downloadBytes: { fp16: number; fp32: number };
};

export type Panel = { dispatch: (event: PanelEvent) => void };

/**
 * The Draw This! panel: the one-time download, then a Draw button, with one
 * line saying how the drawing is going and a live feed of what it does
 * under it. It renders from its state after every event; the feed's lines
 * are added as they come, since they only ever grow.
 *
 * Self-contained by design: the driver serializes this function into the
 * webview, so it may only use its parameters, browser globals and what it
 * defines itself.
 */
export const createPanel = ({ post, document, downloadBytes }: PanelDeps): Panel => {
    const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

    const NOTICE_MS = 8000;
    const FORGET_CONFIRM_MS = 4000;
    /** Feed lines kept on the page: enough to scroll back over, few enough to stay light. */
    const FEED_LINES = 200;
    /** Scrolled within this many pixels of the end, the feed follows new lines; further up, it stays put for reading. */
    const FEED_FOLLOW_PX = 24;

    const s = {
        engine: { phase: "idle" } as EngineState,
        setupNeeded: null as boolean | null,
        selection: { kind: "none" } as SelectionInfo,
        run: null as RunInfo | null,
        notice: null as { text: string; tone: Tone } | null,
        confirmForget: false,
    };

    const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
    const percent = (fraction: number) => `${Math.floor(Math.max(0, Math.min(1, fraction)) * 100)}%`;
    const clock = (ms: number) => {
        const total = Math.max(0, Math.round(ms / 1000));
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
    };
    const count = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`;
    /** What a drawing has put on the board: its strokes, and its labels apart, as the feed's summary counts them. */
    const made = (run: RunInfo) => {
        const strokes = count(run.elements - run.labels, "stroke");
        return run.labels > 0 ? `${strokes}, ${count(run.labels, "label")}` : strokes;
    };
    const size = () => {
        const e = s.engine;
        const precision = e.phase === "idle" || e.phase === "ready" ? (e.precision ?? "fp16") : "fp16";
        return gb(downloadBytes[precision]);
    };
    const setBar = (bar: HTMLElement, fraction: number | null) => {
        bar.classList.toggle("indeterminate", fraction === null);
        (bar.firstElementChild as HTMLElement).style.width = fraction === null ? "" : percent(fraction);
    };
    const running = () => s.run !== null && (s.run.phase === "reading" || s.run.phase === "drawing");
    const loading = () => s.engine.phase === "downloading" || s.engine.phase === "loading";
    /** "Getting ready · 45%" while the model loads. */
    const readiness = (): { text: string; progress: number | null } | null => {
        const e = s.engine;
        if (e.phase === "downloading") return { text: `Downloading · ${gb(e.loaded)} of ${gb(e.total)}`, progress: e.loaded / Math.max(e.total, 1) };
        if (e.phase === "loading") return { text: e.progress === null ? "Getting ready…" : `Getting ready · ${percent(e.progress)}`, progress: e.progress };
        return null;
    };

    const renderSetup = () => {
        const e = s.engine;
        $("setup-size").textContent = size();
        $<HTMLButtonElement>("download").disabled = loading();
        $("download-label").textContent = loading() ? "Downloading…" : e.phase === "error" ? "Try again" : "Download";
        const ready = readiness();
        $("setup-progress").hidden = ready === null;
        if (ready) {
            setBar($("setup-progress").querySelector<HTMLElement>(".bar")!, ready.progress);
            $("setup-detail").textContent = ready.text;
        }
        $("setup-error").hidden = e.phase !== "error";
        $("setup-error").textContent = e.phase === "error" ? `It stopped: ${e.message}` : "";
    };

    const renderControls = () => {
        const active = running();
        const none = s.selection.kind === "none";
        $("draw").hidden = active;
        $<HTMLButtonElement>("draw").disabled = none;
        $("draw-label").textContent = none ? "Select any picture!" : "Draw This!";
        $("stop").hidden = !active;
    };

    /** One line: the drawing in progress or just finished, else the model getting ready or failing. */
    const renderStatus = () => {
        const run = s.run;
        const ready = readiness();
        let text = "";
        let time = "";
        let bar: number | null | undefined; // undefined hides the bar
        let error = false;
        let note = "";
        if (run) {
            const elapsed = clock((run.endedAt ?? Date.now()) - run.startedAt);
            switch (run.phase) {
                case "reading":
                    text = ready?.text ?? "Looking at the picture…";
                    bar = ready ? ready.progress : null;
                    time = elapsed;
                    break;
                case "drawing":
                    text = `Drawing · ${made(run)}`;
                    bar = null;
                    time = elapsed;
                    break;
                case "done":
                    text = `Done · ${made(run)} in ${elapsed}`;
                    note = run.message ?? "";
                    break;
                case "stopped":
                    text = `Stopped · ${made(run)}`;
                    note = run.message ?? "";
                    break;
                case "failed":
                    text = run.message ?? "Couldn't draw it.";
                    error = true;
                    break;
            }
        } else if (ready) {
            text = ready.text;
            bar = ready.progress;
        } else if (s.engine.phase === "error") {
            text = s.engine.message;
            error = true;
        }
        // A removed drawing needs no more words.
        if (run && !running() && !run.onBoard && run.elements > 0) text = "";
        $("status").hidden = text === "";
        $("status-text").textContent = text;
        $("status-text").classList.toggle("error", error);
        $("status-time").textContent = time;
        $("status-bar").hidden = bar === undefined;
        if (bar !== undefined) setBar($("status-bar"), bar);
        $("status-note").hidden = note === "";
        $("status-note").textContent = note;
        $("remove").hidden = !run || running() || !run.onBoard || run.elements === 0;
    };

    const renderFooter = () => {
        $("footer").hidden = s.setupNeeded !== false || s.engine.phase === "unsupported" || running() || loading();
        $("forget").classList.toggle("danger", s.confirmForget);
        $("forget").textContent = s.confirmForget ? `Click again to remove ${size()} from this device` : "Remove download";
    };

    const renderNotice = () => {
        const notice = $("notice");
        notice.hidden = s.notice === null;
        notice.className = s.notice?.tone ?? "";
        notice.textContent = s.notice?.text ?? "";
    };

    const render = () => {
        const unsupported = s.engine.phase === "unsupported";
        $("boot").hidden = s.setupNeeded !== null || unsupported;
        $("unsupported").hidden = !unsupported;
        if (s.engine.phase === "unsupported") $("unsupported-reason").textContent = s.engine.reason;
        $("setup").hidden = unsupported || s.setupNeeded !== true;
        $("work").hidden = unsupported || s.setupNeeded !== false;
        renderSetup();
        renderControls();
        renderStatus();
        renderFooter();
        renderNotice();
        renderFeed();
    };

    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    const showNotice = (text: string, tone: Tone) => {
        s.notice = { text, tone };
        clearTimeout(noticeTimer);
        if (tone !== "error") {
            noticeTimer = setTimeout(() => {
                s.notice = null;
                render();
            }, NOTICE_MS);
        }
    };

    // The clock ticks while a drawing runs.
    setInterval(() => {
        if (running()) renderStatus();
    }, 1000);

    $("download").addEventListener("click", () => {
        s.notice = null;
        post({ type: "download" });
        render();
    });
    $("draw").addEventListener("click", () => {
        s.notice = null;
        post({ type: "draw" });
        render();
    });
    $("stop").addEventListener("click", () => post({ type: "stop-run" }));
    $("remove").addEventListener("click", () => post({ type: "remove-run" }));

    // The feed of the drawing shown, from its start until the next drawing or Remove.
    const feed = $("feed");
    let feedRun: string | null = null;
    const resetFeed = (runId: string | null) => {
        feedRun = runId;
        feed.replaceChildren();
    };
    /** m:ss since the drawing started. */
    const stamp = (t: number) => `${Math.floor(t / 60000)}:${String(Math.floor(t / 1000) % 60).padStart(2, "0")}`;
    const span = (className: string, text: string) => {
        const el = document.createElement("span");
        el.className = className;
        el.textContent = text;
        return el;
    };
    const addFeed = (runId: string, lines: FeedLine[]) => {
        if (runId !== feedRun) resetFeed(runId);
        const follow = feed.hidden || feed.scrollHeight - feed.scrollTop - feed.clientHeight <= FEED_FOLLOW_PX;
        const rows = document.createDocumentFragment();
        for (const line of lines.slice(-FEED_LINES)) {
            const row = document.createElement("div");
            row.className = `ln ${line.kind}`;
            row.title = line.text;
            // Text only, never markup: the words come from the model.
            row.append(span("t", stamp(line.t)), span("k", line.kind), line.text);
            rows.append(row);
        }
        feed.append(rows);
        while (feed.childElementCount > FEED_LINES) feed.firstElementChild!.remove();
        renderFeed();
        if (follow) feed.scrollTop = feed.scrollHeight;
    };
    const renderFeed = () => {
        const run = s.run;
        const removed = run !== null && !running() && !run.onBoard && run.elements > 0;
        const wasHidden = feed.hidden;
        feed.hidden = run === null || run.id !== feedRun || removed || feed.childElementCount === 0;
        if (wasHidden && !feed.hidden) feed.scrollTop = feed.scrollHeight;
    };
    let forgetTimer: ReturnType<typeof setTimeout> | undefined;
    $("forget").addEventListener("click", () => {
        clearTimeout(forgetTimer);
        if (s.confirmForget) {
            s.confirmForget = false;
            post({ type: "forget-model" });
        } else {
            s.confirmForget = true;
            forgetTimer = setTimeout(() => {
                s.confirmForget = false;
                render();
            }, FORGET_CONFIRM_MS);
        }
        render();
    });

    const dispatch = (event: PanelEvent) => {
        if (event.type === "engine") {
            s.engine = event.state;
            return render();
        }
        const message = event.message;
        switch (message.type) {
            case "setup":
                s.setupNeeded = message.needed;
                break;
            case "selection":
                s.selection = message.selection;
                break;
            case "run":
                s.run = message.run;
                if ((message.run?.id ?? null) !== feedRun) resetFeed(message.run?.id ?? null);
                break;
            case "feed":
                return addFeed(message.runId, message.lines);
            case "notice":
                showNotice(message.text, message.tone);
                break;
            default:
                return;
        }
        render();
    };

    render();
    return { dispatch };
};
