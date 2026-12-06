import type { DrawdyElementSchema } from "@drawdy/driver-protocol";
import { labelElement, strokeElement, type Tag } from "../lib/draw/elements.ts";
import type { BoardTheme, Plan } from "../lib/draw/plan.ts";
import { resume } from "../lib/draw/loops.ts";
import { createSketcher, type Sketcher } from "../lib/draw/sketcher.ts";
import { createFeed, createMeter, type Feed, type FeedLine } from "../lib/feed.ts";
import { serial } from "../lib/fp.ts";
import { placeBeside, union, type Rect } from "../lib/place.ts";
import type { RunInfo, Tone } from "../shared/protocol.ts";
import { focus } from "./camera.ts";
import { explain, type Ddp } from "./ddp.ts";
import type { EngineClient } from "./engine-client.ts";
import { readPhoto, readSource, type Source } from "./source.ts";

export type RunnerDeps = {
    ddp: Ddp;
    generateId: () => string;
    engine: EngineClient;
    /** Tells the panel how the current drawing is going. */
    report: (run: RunInfo | null) => void;
    /** Sends the panel the drawing's new feed lines, along with each report. */
    feed: (runId: string, lines: FeedLine[]) => void;
    notify: (text: string, tone: Tone) => void;
    /** The board's theme right now, so the pens read on it. */
    theme: () => BoardTheme;
};

export type Runner = {
    /** Draws the selection beside it. */
    start: () => Promise<void>;
    stop: () => void;
    /** Takes the last drawing off the board (one undo step brings it back). */
    remove: () => Promise<void>;
    current: () => RunInfo | null;
    /** The last drawing's feed so far, for a panel that starts again. */
    lines: () => FeedLine[];
};

/** How often strokes go onto the board while the model writes; each batch is one undo step. */
const FLUSH_EVERY_MS = 350;
/** Elements per add command, so no single message gets huge. */
const MAX_BATCH = 400;
/** The panel hears about progress at most this often. */
const REPORT_EVERY_MS = 300;
/** Times a stuck model is set back on track, from just before it got stuck, before the drawing stops. */
const RETRIES = 2;

const isFinite2 = ([x, y]: readonly [number, number]) => Number.isFinite(x) && Number.isFinite(y);

/** Everything else near where the drawing could go, as rects to keep clear of. */
const obstacles = async (ddp: Ddp, source: Source): Promise<Rect[]> => {
    const { rect } = source;
    const { drawdyElements } = await ddp.call("command:scene:query-rect", {
        rect: { x: rect.x, y: rect.y - rect.height, width: rect.width * 40 + 4000, height: rect.height * 3 },
        properties: ["type", "x", "y", "width", "height"],
    });
    const mine = new Set(source.ids);
    // A frame around the picture is no reason to move out of it; what is in
    // the frame still counts.
    return drawdyElements.flatMap((e) =>
        mine.has(e.id) || e.type === "frame" || e.x === undefined || e.y === undefined
            ? []
            : [{ x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 }]
    );
};

type Active = {
    info: RunInfo;
    /** The engine's id for the model's current attempt at this drawing. */
    generation: string;
    ids: string[];
    /** What happens in the drawing, line by line, for the panel. */
    feed: Feed;
    stopRequested: boolean;
    finished: boolean;
    /** Settles once the last strokes are on the board. */
    done: Promise<void>;
};

/**
 * For developers: with a `debug` entry in the extension's storage, each drawing's
 * SVG is kept as `debug/svg`, and its feed, as the panel showed it, as
 * `debug/feed`, to read back from the page's IndexedDB. Users never have
 * the entry, so nothing is stored for them.
 */
const keepForDebugging = async (ddp: Ddp, svg: string, feed: readonly FeedLine[]) => {
    const flag = await ddp.call("command:kv-storage:get", { key: "debug" }).catch(() => null);
    if (!flag?.got) return;
    await ddp.call("command:kv-storage:set", { key: "debug/svg", payload: { svg } }).catch(() => undefined);
    await ddp.call("command:kv-storage:set", { key: "debug/feed", payload: { feed } }).catch(() => undefined);
};

export const createRunner = (deps: RunnerDeps): Runner => {
    const { ddp, generateId, engine, report, notify, theme } = deps;
    let active: Active | null = null;

    let reportedAt = 0;
    const tell = (force = false) => {
        const now = Date.now();
        if (!force && now - reportedAt < REPORT_EVERY_MS) return;
        reportedAt = now;
        report(active ? { ...active.info } : null);
        const lines = active?.feed.take() ?? [];
        if (active && lines.length > 0) deps.feed(active.info.id, lines);
    };

    const start = async () => {
        if (active && !active.finished) {
            notify("Already drawing. Stop it first, or wait for it to finish.", "info");
            return;
        }
        const source = await readSource(ddp);
        if (!source) {
            notify("Select a picture on the board first.", "info");
            return;
        }
        const runId = generateId();
        const tag: Tag = { groupId: generateId(), meta: { drawThis: { run: runId } } };
        let settle = () => {};
        const startedAt = Date.now();
        const feed = createFeed(startedAt);
        const run: Active = {
            info: {
                id: runId,
                phase: "reading",
                shapes: 0,
                elements: 0,
                labels: 0,
                startedAt,
                onBoard: false,
            },
            generation: runId,
            ids: [],
            feed,
            stopRequested: false,
            finished: false,
            done: new Promise<void>((resolve) => {
                settle = resolve;
            }),
        };
        // The run starts before the photo decodes, which can take a while for a big one: the panel shows it
        // with its Stop button, and another start is turned away.
        active = run;
        tell(true);
        // The photo decodes while the board is searched for room.
        const [nearby, photo] = await Promise.all([obstacles(ddp, source).catch(() => []), readPhoto(source)]);
        const frame = placeBeside(source.rect, nearby);
        feed.push({ kind: "photo-read", photo: photo && { width: photo.width, height: photo.height } });
        // A model loaded or loading already says where it is; from here on, each step reports as it comes.
        const state = engine.state();
        if (state.phase === "ready" || state.phase === "loading" || state.phase === "downloading") feed.push({ kind: "engine", state });
        void focus(ddp, union([source.rect, frame]), { durationMs: 600 });

        // Strokes wait here until the next flush; flushes run one at a time.
        let pending: DrawdyElementSchema[] = [];
        /** Strokes and labels on the board so far, for the feed's summary. */
        const added = { strokes: 0, labels: 0 };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const queue = serial();
        const flush = () =>
            queue(async () => {
                clearTimeout(timer);
                timer = undefined;
                while (pending.length > 0) {
                    const batch = pending.slice(0, MAX_BATCH);
                    pending = pending.slice(MAX_BATCH);
                    await ddp.call("command:scene:add-drawdy-elements", { elements: batch });
                    run.ids.push(...batch.map((e) => e.drawdyElementId));
                    run.info.elements = run.ids.length;
                    run.info.onBoard = true;
                    const strokes = batch.filter((e) => e.type === "freedraw").length;
                    added.strokes += strokes;
                    added.labels += batch.length - strokes;
                    run.info.labels = added.labels;
                    feed.push({ kind: "batch", strokes, labels: batch.length - strokes, total: run.ids.length });
                }
                tell();
            });
        const scheduleFlush = () => {
            timer ??= setTimeout(() => {
                void flush().catch(fail);
            }, FLUSH_EVERY_MS);
        };

        let sketcher: Sketcher | null = null;
        /** The model's SVG so far, kept only for the debug hook below. */
        let written = "";
        const take = (plan: Plan) => {
            for (const stroke of plan.strokes) {
                if (stroke.points.length >= 2 && stroke.points.every(isFinite2)) {
                    pending.push(strokeElement(stroke, generateId(), tag));
                }
            }
            for (const label of plan.labels) {
                if (label.text.trim()) pending.push(labelElement(label, generateId(), tag));
            }
            if (pending.length > 0) scheduleFlush();
        };

        const end = async (phase: RunInfo["phase"], message?: string) => {
            if (run.finished) return;
            run.finished = true;
            // Strokes held to see whether a label lands on them are drawn: no more SVG is coming.
            if (sketcher) take(sketcher.flush());
            await flush().catch((err: unknown) => {
                phase = "failed";
                message = explain(err);
            });
            run.info.phase = phase;
            run.info.endedAt = Date.now();
            if (message) run.info.message = message;
            feed.push({ kind: "summary", phase, ...added, elements: run.info.shapes, ms: run.info.endedAt - startedAt });
            tell(true);
            void keepForDebugging(ddp, written, feed.lines());
            settle();
        };
        function fail(err: unknown) {
            if (run.finished) return;
            engine.stop(run.generation);
            void end("failed", explain(err));
        }

        let attempt = 0;
        let meter: ReturnType<typeof createMeter> | null = null;
        const generate = (prefix: string): Promise<void> =>
            engine.generate(run.generation, { image: source.image, crop: source.crop, prefix, attempt }, {
                onStarted: (info) => {
                    meter = createMeter();
                    if (attempt === 0) feed.push({ kind: "picture", picture: info.picture, scaled: info.scaled, side: info.side });
                    feed.push({ kind: "generating", temperature: info.temperature, promptTokens: info.promptTokens, prefix: prefix.length });
                    // The SVG kept from before a cut was told of as it was drawn.
                    let catchingUp = prefix.length > 0;
                    sketcher = createSketcher({
                        frame,
                        theme: theme(),
                        photo,
                        onEvent: (event) => {
                            if (!catchingUp) feed.push(event);
                        },
                    });
                    // What the model already wrote is on the board; it only
                    // brings the sketcher to where the model picks up.
                    if (prefix) {
                        sketcher.feed(prefix);
                        // The last attempt drew or dropped every shape it kept, so those held here are on the board already.
                        sketcher.flush();
                        catchingUp = false;
                        feed.push({ kind: "caught-up", chars: prefix.length, elements: sketcher.elements() });
                    }
                    run.info.phase = "drawing";
                    tell(true);
                },
                onState: (state) => {
                    feed.push({ kind: "engine", state });
                    tell();
                },
                onText: (text, tokens) => {
                    if (!sketcher || run.finished) return;
                    written += text;
                    meter?.text(text, tokens).forEach((event) => feed.push(event));
                    take(sketcher.feed(text));
                    run.info.shapes = sketcher.elements();
                    tell();
                    // The model is done once the SVG closes, and stuck if it writes the same
                    // elements again and again, one without end, or on with nothing drawn.
                    if (sketcher.finished() || sketcher.rut()) engine.stop(run.generation);
                },
                onDone: ({ tokens, stopped }) => {
                    // This attempt writes no more, so shapes held for a label to land on are drawn.
                    if (sketcher && !run.finished) take(sketcher.flush());
                    // Stopped once the SVG closed, the model wrote all it had to.
                    if (meter) feed.push(meter.done(tokens, stopped && !sketcher?.finished()));
                    const rut = sketcher?.rut() ?? null;
                    if (rut && !run.stopRequested) {
                        // Back to just before it got stuck, sampling more freely.
                        if (attempt >= RETRIES || rut.at <= 0) {
                            return void end("stopped", rut.kind === "stall" ? "Stopped when the model kept writing without drawing." : "Stopped when the model began repeating itself.");
                        }
                        attempt++;
                        feed.push({ kind: "retry", attempt, of: RETRIES, at: rut.at });
                        written = resume(written, rut);
                        run.generation = `${runId}:${attempt}`;
                        void generate(written).catch(fail);
                    } else if (run.stopRequested) {
                        void end("stopped");
                    } else if (!sketcher || sketcher.elements() === 0) {
                        void end("failed", "The model drew nothing for this picture. Try again, or try another picture.");
                    } else {
                        void end(stopped && !sketcher.finished() ? "stopped" : "done");
                    }
                },
                onFailed: (message) => void end("failed", message),
            });
        // Stopped while the photo decoded: the model was never asked.
        if (run.stopRequested) return end("stopped");
        await generate("");
    };

    const stop = () => {
        if (!active || active.finished) return;
        active.stopRequested = true;
        active.feed.push({ kind: "stopping" });
        engine.stop(active.generation);
    };

    const remove = async () => {
        const run = active;
        if (!run) return;
        if (!run.finished) {
            stop();
            await run.done;
        }
        if (run.ids.length === 0) return;
        const { removed } = await ddp.call("command:scene:remove-drawdy-elements", { drawdyElementIds: run.ids });
        run.info.onBoard = false;
        tell(true);
        if (removed === 0) notify("That drawing is no longer on the board.", "info");
    };

    return { start, stop, remove, current: () => (active ? { ...active.info } : null), lines: () => active?.feed.lines() ?? [] };
};
