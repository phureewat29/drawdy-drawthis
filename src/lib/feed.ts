/**
 * The live feed: each thing that happens in a drawing, from the model
 * loading to the last batch on the board, as one short line for the
 * panel, the way a terminal prints a log. Every line comes from an event
 * where it happened; nothing here makes one up or runs on a timer.
 *
 * Lines never name the picture model, nor show file paths or URLs: they
 * are built only from the numbers and words in the events below, never
 * from engine messages.
 */

import { ADAPTIVE_INK } from "./draw/color.ts";
import type { Size, SketchEvent } from "./draw/events.ts";
import type { Rut } from "./draw/loops.ts";
import type { PlanHow } from "./draw/plan.ts";
import type { EngineState, RunPhase } from "../shared/protocol.ts";

/** Which part of the drawing a line comes from; the panel gives each its own colour. */
export type FeedKind = "model" | "svg" | "text" | "photo" | "skip" | "loop" | "board" | "error";

/** One line: `t` is milliseconds since the drawing started. */
export type FeedLine = { t: number; kind: FeedKind; text: string };

/** What the driver sees happen: the engine loading and writing, the photo, retries and the board. */
export type RunEvent =
    /** The photo decoded for pen colours, at this size; null if it could not be read. */
    | { kind: "photo-read"; photo: Size | null }
    | { kind: "engine"; state: EngineState }
    /** The picture as the model reads it: its size, scaled to `scaled` and centred on a grey square `side` wide. */
    | { kind: "picture"; picture: Size; scaled: Size; side: number }
    /** The model started writing, `prefix` characters in when it carries on after a cut. */
    | { kind: "generating"; temperature: number; promptTokens: number | null; prefix: number }
    | { kind: "first-text"; ms: number }
    /** Tokens and characters written so far, and tokens a second since the last report. */
    | { kind: "progress"; tokens: number; chars: number; rate: number }
    /** A new attempt's sketcher read the SVG kept from before the cut, `elements` elements already on the board. */
    | { kind: "caught-up"; chars: number; elements: number }
    | { kind: "stopping" }
    /** The model finished or was stopped: its totals, and how long it wrote, from its first text. */
    | { kind: "generated"; tokens: number; chars: number; ms: number; stopped: boolean }
    | { kind: "retry"; attempt: number; of: number; at: number }
    | { kind: "batch"; strokes: number; labels: number; total: number }
    | { kind: "summary"; phase: RunPhase; strokes: number; labels: number; elements: number; ms: number };

export type FeedEvent = SketchEvent | RunEvent;

/** Words quoted from a label are cut to this many characters, so a long note doesn't fill the feed. */
const QUOTE_CHARS = 28;

const grouped = (n: number) => Math.round(n).toLocaleString("en-US");
/** One decimal, without a trailing ".0". */
const short = (n: number) => String(Math.round(n * 10) / 10);
const size = ({ width, height }: Size) => `${Math.round(width)}×${Math.round(height)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${grouped(n)} ${n === 1 ? one : many}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const quote = (text: string) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return `"${flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS - 1)}…` : flat}"`;
};
const pen = (color: string) => (color === ADAPTIVE_INK ? "ink" : color);
const clock = (ms: number) => {
    const total = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** What the planner made of a shape that is drawn. */
const DRAWN_AS: Record<PlanHow, string> = {
    solid: "solid",
    hatch: "hatched",
    wash: "pale fill, outlined",
    edge: "big area, edge only",
    surface: "surface, lines only",
    setting: "setting",
    ruling: "ruled line left out",
    faint: "faint fill left out",
    speck: "speck fill left out",
    outside: "outside",
};

/** Why the planner left a shape or a line of text out. */
const LEFT_OUT: Record<PlanHow, string> = {
    solid: "nothing to draw",
    hatch: "nothing to draw",
    wash: "nothing to draw",
    edge: "nothing to draw",
    surface: "the surface, left out",
    setting: "off the sheet, left out",
    ruling: "a ruled line, left out",
    faint: "too faint, left out",
    speck: "too small, left out",
    outside: "outside the drawing, left out",
};

const RUT: Record<Rut["kind"], string> = {
    repeat: "copies of one",
    redraw: "same spot drawn again,",
    glyphs: "a row of one squiggle,",
    runaway: "one tag without end",
    stall: "writing with nothing drawn",
};

/** Why a line of text was left out, by how it restates words already placed. */
const RESTATED_WHY: Record<Extract<SketchEvent, { kind: "restated" }>["how"], string> = {
    twin: "twice in one place, kept once",
    copy: "written again smaller, left out",
    over: "over earlier words, left out",
};

const ENGINE_PRECISION = { fp16: "half precision", fp32: "full precision" } as const;

const engineLine = (state: EngineState): { kind: FeedKind; text: string } | null => {
    switch (state.phase) {
        case "downloading":
            return { kind: "model", text: `downloading ${(state.loaded / 1e9).toFixed(1)} of ${(state.total / 1e9).toFixed(1)} GB` };
        case "loading":
            // A step just begun has no measure yet, whether it says null or 0.
            return { kind: "model", text: state.progress ? `${state.detail} ${percent(state.progress)}` : `${state.detail}…` };
        case "ready":
            return { kind: "model", text: `model ready: ${ENGINE_PRECISION[state.precision]} on WebGPU, loaded in ${seconds(state.loadMs)}` };
        case "error":
            return { kind: "error", text: "the model failed to load" };
        case "unsupported":
            return { kind: "error", text: "this browser can't run the model" };
        case "idle":
            return null;
    }
};

const shapeLine = (e: Extract<SketchEvent, { kind: "shape" }>): { kind: FeedKind; text: string } => {
    if (e.strokes === 0) return { kind: "skip", text: `${e.tag}: ${e.how ? LEFT_OUT[e.how] : "nothing to draw"}` };
    const widths = e.widths && (e.widths[1] - e.widths[0] < 0.05 ? `w${short(e.widths[0])}` : `w${short(e.widths[0])}–${short(e.widths[1])}`);
    const pens = e.pens.map(pen).join(" + ") + (e.photoPen ? " from photo" : "");
    const how = e.how ? ` ${DRAWN_AS[e.how]}:` : "";
    return { kind: "svg", text: `${e.tag} ${grouped(e.points)} pts →${how} ${plural(e.strokes, "stroke")} ${widths} ${pens}` };
};

const FIT = { kept: "", moved: " (moved to clear)", shrunk: " (shrunk to clear)", paragraph: " (under the line above)" } as const;

/** The line for an event, or null for one not worth a line (the engine going idle). */
export const formatEvent = (e: FeedEvent): { kind: FeedKind; text: string } | null => {
    switch (e.kind) {
        case "canvas":
            return { kind: "svg", text: `<svg> ${size(e.canvas)}${e.picture ? `, picture ${size(e.picture)}` : ""} → ${size(e.board)} on the board` };
        case "styles":
            return { kind: "svg", text: `<style> ${plural(e.rules, "rule")} so far` };
        case "shape":
            return shapeLine(e);
        case "blank":
            return { kind: "skip", text: `${e.tag}: draws nothing` };
        case "label":
            return { kind: "text", text: `${quote(e.text)} ${short(e.written)}px → label ${short(e.size)}px${FIT[e.fit]}` };
        case "unlabelled":
            return { kind: "skip", text: `text ${quote(e.text)} ${e.how ? LEFT_OUT[e.how] : "left out"}` };
        case "photo":
            return {
                kind: "photo",
                text:
                    e.verdict === "dropped"
                        ? `${e.tag}: no ink in the photo, dropped`
                        : e.verdict === "outline"
                          ? `${e.tag}: photo shows only its edge, fill → outline`
                          : `${e.tag}: lines with no ink in the photo dropped`,
            };
        case "repeat":
            return { kind: "skip", text: `${e.tag}: ${plural(e.strokes, "stroke")} on top of earlier ones, skipped` };
        case "restated":
            return { kind: "skip", text: `text ${quote(e.text)} ${RESTATED_WHY[e.how]}` };
        case "held":
            return { kind: "skip", text: `${e.tag}: ${plural(e.strokes, "stroke")} shaped like letters, held in case words land on them` };
        case "released":
            return { kind: "svg", text: `${plural(e.strokes, "held stroke")} drawn: no words landed on them` };
        case "spelled":
            return { kind: "skip", text: `${plural(e.strokes, "stroke")} under ${quote(e.text)} write its words again, left out` };
        case "sheet":
            return { kind: "svg", text: `sheet found: ${percent(e.share)} of the drawing, what lies off it is left out` };
        case "rut":
            return { kind: "loop", text: `${RUT[e.rut]}${e.tag ? ` <${e.tag}>` : ""}, cut at char ${grouped(e.at)}` };
        case "closed":
            return { kind: "svg", text: `</svg> closed after ${plural(e.elements, "element")}` };
        case "photo-read":
            return { kind: "photo", text: e.photo ? `photo ${size(e.photo)} read for pen colours` : "photo unreadable, pens keep the model's colours" };
        case "engine":
            return engineLine(e.state);
        case "picture":
            return { kind: "model", text: `picture ${size(e.picture)} → ${size(e.scaled)} on a ${e.side}² grey square` };
        case "generating":
            return {
                kind: "model",
                text:
                    `writing at temperature ${short(e.temperature)}` +
                    (e.promptTokens === null ? "" : `, prompt ${plural(e.promptTokens, "token")}`) +
                    (e.prefix > 0 ? `, after ${plural(e.prefix, "char")} kept` : ""),
            };
        case "first-text":
            return { kind: "model", text: `first SVG after ${seconds(e.ms)}` };
        case "progress":
            return { kind: "model", text: `${plural(e.tokens, "token")}, ${plural(e.chars, "char")}, ${short(e.rate)} tok/s` };
        case "caught-up":
            return { kind: "svg", text: `caught up: ${plural(e.chars, "char")} kept, ${plural(e.elements, "element")} already drawn` };
        case "stopping":
            return { kind: "model", text: "asked the model to stop" };
        case "generated": {
            const rate = e.ms > 0 ? `, ${short(e.tokens / (e.ms / 1000))} tok/s` : "";
            return { kind: "model", text: `${e.stopped ? "stopped after" : "wrote"} ${plural(e.tokens, "token")}, ${plural(e.chars, "char")} in ${seconds(e.ms)}${rate}` };
        }
        case "retry":
            return { kind: "loop", text: `retry ${e.attempt} of ${e.of}, from char ${grouped(e.at)}` };
        case "batch": {
            const added = [e.strokes > 0 ? `+${plural(e.strokes, "stroke")}` : "", e.labels > 0 ? `+${plural(e.labels, "label")}` : ""].filter(Boolean).join(" ");
            return { kind: "board", text: `${added} → ${grouped(e.total)} on the board` };
        }
        case "summary":
            return {
                kind: e.phase === "failed" ? "error" : "board",
                text: `${e.phase}: ${plural(e.strokes, "stroke")}, ${plural(e.labels, "label")} from ${plural(e.elements, "element")} in ${clock(e.ms)}`,
            };
    }
};

/**
 * Elements' lines kept as they come, per batch sent to the panel; past
 * this, they are counted into one line, so a burst (a chunk that closes
 * dozens of elements at once) reads as "+12 more" rather than a flood.
 */
const BURST = 6;

/** Lines kept for `debug/feed`: a long, busy drawing writes a few thousand; the newest win. */
const MAX_LOG = 5000;

/** Events from the elements of the drawing, which can come many at once. */
const BUSY = new Set<FeedEvent["kind"]>(["shape", "blank", "label", "unlabelled", "photo", "repeat", "restated", "held", "released"]);

export type Feed = {
    /** Stamps an event's line with the time since the drawing started; busy events past BURST are counted instead. */
    push: (event: FeedEvent) => void;
    /** The lines since the last call, ending with one for the counted events, if any. */
    take: () => FeedLine[];
    /** Every line so far (the newest MAX_LOG). */
    lines: () => FeedLine[];
};

/** Counts of the elements folded into one line, and what they became. */
type Tally = { elements: Map<string, number>; strokes: number; labels: number; left: number };

const tallyLine = (tally: Tally): string => {
    const total = [...tally.elements.values()].reduce((a, b) => a + b, 0);
    const parts = [...tally.elements].sort((a, b) => b[1] - a[1]).map(([tag, n]) => `${n} ${tag}`);
    const made = [
        tally.strokes > 0 ? plural(tally.strokes, "stroke") : "",
        tally.labels > 0 ? plural(tally.labels, "label") : "",
        tally.left > 0 ? `${grouped(tally.left)} left out` : "",
    ].filter(Boolean);
    return `+${grouped(total)} more: ${parts.join(", ")}${made.length > 0 ? ` → ${made.join(", ")}` : ""}`;
};

/** Counts a busy event into the tally. */
const count = (tally: Tally, e: FeedEvent) => {
    const element = (tag: string) => tally.elements.set(tag, (tally.elements.get(tag) ?? 0) + 1);
    switch (e.kind) {
        case "shape":
            element(e.tag);
            tally.strokes += e.strokes;
            if (e.strokes === 0) tally.left++;
            return;
        case "label":
            element("text");
            tally.labels++;
            return;
        case "unlabelled":
        case "restated":
            element("text");
            tally.left++;
            return;
        case "blank":
            element(e.tag);
            tally.left++;
            return;
        case "photo":
            // A shape the photo only trims or outlines is still drawn, and counted with its shape event.
            if (e.verdict !== "dropped") return;
            element(e.tag);
            tally.left++;
            return;
        default:
            // A repeat, or a shape held or let go, is a second word on a shape already counted.
            return;
    }
};

/** Engine states that would say the same as the last one: the same step, or within the same quarter of a download or load. */
const engineKey = (state: EngineState) =>
    state.phase === "downloading"
        ? `${state.phase}:${Math.floor((state.loaded / Math.max(state.total, 1)) * 4)}`
        : state.phase === "loading"
          ? `${state.phase}:${state.detail}:${state.progress === null ? "-" : Math.floor(state.progress * 4)}`
          : state.phase;

/**
 * The feed of one drawing, started at `startedAt` (`now`'s clock). Lines
 * go to the panel in batches through `take`, at the pace the panel already
 * hears about progress.
 */
export const createFeed = (startedAt: number, now: () => number = Date.now): Feed => {
    let log: FeedLine[] = [];
    let sent = 0;
    let shown = 0;
    let tally: Tally | null = null;
    let lastEngine = "";
    const add = (kind: FeedKind, text: string) => {
        log.push({ t: Math.max(0, now() - startedAt), kind, text });
        // Trimmed a tenth at a time, so the log isn't copied on every line.
        if (log.length > MAX_LOG * 1.1) {
            const cut = log.length - MAX_LOG;
            log = log.slice(cut);
            sent = Math.max(0, sent - cut);
        }
    };
    const push = (event: FeedEvent) => {
        if (event.kind === "engine") {
            const key = engineKey(event.state);
            if (key === lastEngine) return;
            lastEngine = key;
        }
        if (BUSY.has(event.kind) && shown >= BURST) {
            tally ??= { elements: new Map(), strokes: 0, labels: 0, left: 0 };
            count(tally, event);
            return;
        }
        const line = formatEvent(event);
        if (!line) return;
        if (BUSY.has(event.kind)) shown++;
        add(line.kind, line.text);
    };
    const take = () => {
        if (tally && tally.elements.size > 0) add("svg", tallyLine(tally));
        tally = null;
        shown = 0;
        const fresh = log.slice(sent);
        sent = log.length;
        return fresh;
    };
    return { push, take, lines: () => [...log] };
};

/** How often the model's speed is reported while it writes. */
const RATE_EVERY_MS = 3000;

/**
 * Times one attempt of the model's writing, from the moment it starts:
 * when its first text comes, its speed every RATE_EVERY_MS as text
 * arrives, and its totals when it ends. Text arriving is the only clock.
 */
export const createMeter = (now: () => number = Date.now) => {
    const started = now();
    let first: number | null = null;
    let chars = 0;
    let tokens = 0;
    let last = { at: started, tokens: 0 };
    return {
        /** Events for a piece of text, with the attempt's tokens so far. */
        text: (text: string, total: number): RunEvent[] => {
            const at = now();
            chars += text.length;
            tokens = total;
            if (first === null) {
                first = at;
                last = { at, tokens };
                return [{ kind: "first-text", ms: at - started }];
            }
            if (at - last.at < RATE_EVERY_MS) return [];
            const rate = ((tokens - last.tokens) * 1000) / (at - last.at);
            last = { at, tokens };
            return [{ kind: "progress", tokens, chars, rate }];
        },
        /** The attempt's totals; `total` is the engine's own count of tokens. */
        done: (total: number, stopped: boolean): RunEvent => ({
            kind: "generated",
            tokens: Math.max(total, tokens),
            chars,
            ms: first === null ? 0 : now() - first,
            stopped,
        }),
    };
};
