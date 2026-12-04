import type { DrawStyle, DriverToWebview, EngineState, RunInfo, SelectionInfo, Tone, WebviewToDriver } from "../shared/protocol.ts";

export type PanelEvent = { type: "engine"; state: EngineState } | { type: "driver"; message: DriverToWebview };

export type PanelDeps = {
    post: (message: WebviewToDriver) => void;
    document: Document;
    /** Bytes to download for each precision of weights. */
    downloadBytes: { fp16: number; fp32: number };
};

export type Panel = { dispatch: (event: PanelEvent) => void };

/**
 * The Draw This! panel: the one-time download, then a style and a Draw button,
 * with one line saying how the drawing is going. It renders from its state
 * after every event.
 *
 * Self-contained by design: the driver serializes this function into the
 * webview, so it may only use its parameters, browser globals and what it
 * defines itself.
 */
export const createPanel = ({ post, document, downloadBytes }: PanelDeps): Panel => {
    const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

    const STYLE_TITLES: Record<DrawStyle, string> = {
        sketch: "Outlines only, like a pencil sketch",
        hatch: "Outlines, with hatching to fill the shapes",
        paint: "Dense strokes that fill every shape with its colour",
    };
    const NOTICE_MS = 8000;
    const FORGET_CONFIRM_MS = 4000;

    const s = {
        engine: { phase: "idle" } as EngineState,
        setupNeeded: null as boolean | null,
        selection: { kind: "none" } as SelectionInfo,
        run: null as RunInfo | null,
        style: "hatch" as DrawStyle,
        notice: null as { text: string; tone: Tone } | null,
        confirmForget: false,
    };

    const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
    const percent = (fraction: number) => `${Math.floor(Math.max(0, Math.min(1, fraction)) * 100)}%`;
    const clock = (ms: number) => {
        const total = Math.max(0, Math.round(ms / 1000));
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
    };
    const strokes = (n: number) => `${n.toLocaleString()} ${n === 1 ? "stroke" : "strokes"}`;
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
        document.querySelectorAll<HTMLButtonElement>(".seg button").forEach((b) => {
            const on = b.dataset.value === s.style;
            b.setAttribute("aria-checked", String(on));
            b.tabIndex = on ? 0 : -1;
            b.title = STYLE_TITLES[b.dataset.value as DrawStyle];
        });
        const active = running();
        const none = s.selection.kind === "none";
        $("draw").hidden = active;
        $<HTMLButtonElement>("draw").disabled = none;
        $("draw-label").textContent = none ? "Select a picture to draw" : "Draw it";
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
                    text = `Drawing · ${strokes(run.elements)}`;
                    bar = null;
                    time = elapsed;
                    break;
                case "done":
                    text = `Done · ${strokes(run.elements)} in ${elapsed}`;
                    note = run.message ?? "";
                    break;
                case "stopped":
                    text = `Stopped · ${strokes(run.elements)}`;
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
        post({ type: "draw", style: s.style });
        render();
    });
    $("stop").addEventListener("click", () => post({ type: "stop-run" }));
    $("remove").addEventListener("click", () => post({ type: "remove-run" }));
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

    const seg = document.querySelector<HTMLElement>(".seg")!;
    const choose = (style: DrawStyle) => {
        s.style = style;
        post({ type: "settings-changed", style });
        render();
    };
    seg.addEventListener("click", (event) => {
        const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-value]");
        if (button?.dataset.value) choose(button.dataset.value as DrawStyle);
    });
    // Arrow keys move through a radio group, as they should.
    seg.addEventListener("keydown", (event) => {
        const buttons = [...seg.querySelectorAll<HTMLButtonElement>("button[data-value]")];
        const at = buttons.findIndex((b) => b.dataset.value === s.style);
        const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const next = buttons[(at + step + buttons.length) % buttons.length];
        choose(next.dataset.value as DrawStyle);
        next.focus();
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
                break;
            case "notice":
                showNotice(message.text, message.tone);
                break;
            case "settings":
                s.style = message.style;
                break;
            default:
                return;
        }
        render();
    };

    render();
    return { dispatch };
};
