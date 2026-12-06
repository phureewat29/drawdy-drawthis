import { describe, expect, it } from "@jest/globals";
import { MODEL, READER, TRANSFORMERS } from "../shared/protocol.ts";
import { ADAPTIVE_INK } from "./draw/color.ts";
import { createFeed, createMeter, formatEvent, type FeedEvent } from "./feed.ts";

const shape = (over: Partial<Extract<FeedEvent, { kind: "shape" }>> = {}): FeedEvent => ({
    kind: "shape",
    tag: "path",
    how: null,
    strokes: 3,
    forms: [],
    pens: [ADAPTIVE_INK],
    ...over,
});

/** What the panel's row holds after a line's time and kind. */
const ROW = 32;

describe("feed lines", () => {
    it.each<[FeedEvent, string, string]>([
        [{ kind: "canvas", canvas: { width: 1024, height: 1024 }, board: { width: 600, height: 337.5 } }, "svg", "<svg> 1024×1024 → 600×338"],
        [{ kind: "styles", rules: 14 }, "svg", "<style> 14 rules"],
        [shape(), "svg", "path → 3 strokes, ink"],
        [shape({ tag: "rect", how: "hatch", strokes: 12, pens: ["#e0a030"] }), "svg", "rect → 12 strokes hatched, #e0a030"],
        [shape({ how: "solid", strokes: 1, pens: [ADAPTIVE_INK, "#2054b4"] }), "svg", "path → 1 stroke solid, ink+#2054b4"],
        [shape({ strokes: 1, forms: ["box"] }), "svg", "path → box, ink"],
        [shape({ tag: "rect", how: "hatch", strokes: 13, forms: ["box"], pens: ["#e0a030"] }), "svg", "rect → box + 12 strokes hatched, #e0a030"],
        [shape({ strokes: 1, forms: ["arrow"], pens: ["#2054b4"] }), "svg", "path → arrow, #2054b4"],
        [shape({ tag: "rect", how: "surface", strokes: 0, pens: [] }), "skip", "rect: the surface"],
        [shape({ tag: "line", how: "ruling", strokes: 0, pens: [] }), "skip", "line: a ruled line"],
        [shape({ strokes: 0, pens: [] }), "skip", "path: nothing to draw"],
        [{ kind: "blank", tag: "use" }, "skip", "use: draws nothing"],
        [{ kind: "label", text: "Step 1", size: 7.62, fit: "kept" }, "text", '"Step 1" 7.6px'],
        [{ kind: "label", text: "Gain deep insight into the core of it", size: 7.8, fit: "shrunk" }, "text", '"Gain deep insi…" 7.8px shrunk'],
        [{ kind: "label", text: "exist on\nthe site", size: 7.6, fit: "paragraph" }, "text", '"exist on the s…" 7.6px in paragraph'],
        [{ kind: "unlabelled", text: "EXIT", how: "setting" }, "skip", '"EXIT" off the sheet'],
        [{ kind: "photo", tag: "path", verdict: "dropped" }, "photo", "path: no ink in photo"],
        [{ kind: "photo", tag: "rect", verdict: "outline" }, "photo", "rect: fill → outline, per photo"],
        [{ kind: "photo", tag: "polygon", verdict: "trimmed" }, "photo", "polygon: inkless lines dropped"],
        [{ kind: "ranOn", tag: "path", points: 38 }, "loop", "path: ran on, 38 points cut"],
        [{ kind: "underlined", tag: "path", lines: 1 }, "text", "path: 1 line moved under words"],
        [{ kind: "repeat", tag: "path", strokes: 3 }, "skip", "path: 3 strokes drawn already"],
        [{ kind: "restated", text: "Hello", how: "twin" }, "skip", '"Hello" written twice'],
        [{ kind: "restated", text: "what one", how: "over" }, "skip", '"what one" over other words'],
        [{ kind: "restated", text: "Fix the underlying issue", how: "copy" }, "skip", '"Fix the underl…" again, smaller'],
        [{ kind: "restated", text: "Diagnose the undrlying isue", how: "read" }, "skip", '"Diagnose the u…" read already'],
        [{ kind: "restated", text: "What is that", how: "unlike" }, "skip", '"What is that" unlike the photo'],
        [{ kind: "restated", text: "Thursday", how: "unseen" }, "skip", '"Thursday" no writing there'],
        [{ kind: "read", text: "Diagnose the underlying issue", sureness: 0.957, size: 11.2, fit: "kept" }, "text", '"Diagnose the u…" read 96%'],
        [{ kind: "read", text: "Step 1", sureness: 0.91, size: 9, fit: "moved" }, "text", '"Step 1" read 91% moved'],
        [{ kind: "mended", was: "D) Extermal Anchers", now: "D) External Anchors" }, "text", 'mended "Extermal" → "External", "Anchers" → "Anchors"'],
        [{ kind: "held", tag: "path", strokes: 18 }, "skip", "path: 18 letter strokes held"],
        [{ kind: "released", strokes: 1 }, "svg", "1 held stroke drawn, no words"],
        [{ kind: "spelled", text: "Unique Value + Amplification", strokes: 18 }, "skip", '"Unique Value +…" as 18 strokes'],
        [{ kind: "sheet", share: 0.784 }, "svg", "sheet: 78% of the drawing"],
        [{ kind: "rut", rut: "repeat", tag: "path", at: 12345, short: false }, "loop", "copies of <path>, cut at 12,345"],
        [{ kind: "rut", rut: "stall", tag: null, at: 18000, short: false }, "loop", "nothing drawn, cut at 18,000"],
        [{ kind: "rut", rut: "runaway", tag: null, at: 22700, short: true }, "loop", "endless tag, ended at 22,700"],
        [{ kind: "closed", elements: 187 }, "svg", "</svg> after 187 elements"],
        [{ kind: "photo-read", photo: { width: 1024, height: 768 } }, "photo", "photo 1024×768 for pen colours"],
        [{ kind: "photo-read", photo: null }, "photo", "photo unreadable, model's pens"],
        [{ kind: "reading-words" }, "text", "reading the photo's words…"],
        [{ kind: "words-read", lines: 54 }, "text", "54 lines of writing read"],
        [{ kind: "words-read", lines: 0 }, "text", "0 lines of writing read"],
        [{ kind: "words-read", lines: null }, "skip", "words not read"],
        [{ kind: "engine", state: { phase: "ready", precision: "fp16", loadMs: 12340 } }, "model", "ready in 12.3 s, half precision"],
        [{ kind: "engine", state: { phase: "loading", progress: 0.45, detail: "Loading the model" } }, "model", "Loading the model 45%"],
        [{ kind: "engine", state: { phase: "loading", progress: null, detail: "Preparing the GPU" } }, "model", "Preparing the GPU…"],
        [{ kind: "engine", state: { phase: "downloading", loaded: 1.2e9, total: 2.5e9 } }, "model", "downloading 1.2 of 2.5 GB"],
        [{ kind: "picture", picture: { width: 3024, height: 4032 }, scaled: { width: 1536, height: 2048 } }, "model", "picture 3024×4032 → 1536×2048"],
        [{ kind: "generating", temperature: 0.2, heat: null, promptTokens: 1031 }, "model", "temp 0.2, prompt 1,031 tok"],
        [{ kind: "generating", temperature: 0.2, heat: 0.5, promptTokens: 8622 }, "model", "temp 0.5→0.2, prompt 8,622 tok"],
        [{ kind: "first-text", ms: 3210 }, "model", "first SVG after 3.2 s"],
        [{ kind: "progress", chars: 15678, rate: 21.43 }, "model", "15,678 chars at 21.4 tok/s"],
        [{ kind: "caught-up", chars: 12345, elements: 187 }, "svg", "kept 12,345 chars, 187 elements"],
        [{ kind: "stopping" }, "model", "asked the model to stop"],
        [{ kind: "generated", tokens: 3412, ms: 46100, stopped: false }, "model", "wrote 3,412 tok in 0:46"],
        [{ kind: "generated", tokens: 1787, ms: 172_800, stopped: true }, "model", "stopped after 1,787 tok in 2:53"],
        [{ kind: "retry", tries: 1, of: 2, at: 12345 }, "loop", "retry 1 of 2 from 12,345"],
        [{ kind: "batch", strokes: 12, labels: 1, total: 340 }, "board", "+12 strokes +1 label → 340 in all"],
        [{ kind: "summary", phase: "done", strokes: 340, labels: 12 }, "board", "done: 340 strokes, 12 labels"],
        [{ kind: "summary", phase: "failed", strokes: 0, labels: 0 }, "error", "failed: 0 strokes, 0 labels"],
    ])("%j", (event, kind, text) => {
        expect(formatEvent(event)).toEqual({ kind, text });
    });

    it("keeps the lines a drawing writes most to one row of the panel", () => {
        const common: FeedEvent[] = [
            shape({ strokes: 12, pens: ["#7d57d9"] }),
            { kind: "label", text: "Unique Value + Amplification", size: 13.4, fit: "shrunk" },
            { kind: "read", text: "What makes this better than what", sureness: 0.99, size: 12, fit: "moved" },
            { kind: "restated", text: "Felling the Searchers' Coal", how: "read" },
            { kind: "photo", tag: "path", verdict: "trimmed" },
            { kind: "repeat", tag: "path", strokes: 29 },
            { kind: "held", tag: "path", strokes: 18 },
            { kind: "spelled", text: "Topics Targeting", strokes: 5 },
            { kind: "rut", rut: "redraw", tag: "path", at: 21_195, short: false },
            { kind: "progress", chars: 21_077, rate: 11.3 },
            { kind: "generating", temperature: 0.2, heat: 0.8, promptTokens: 9159 },
            { kind: "generated", tokens: 8038, ms: 490_800, stopped: true },
            { kind: "caught-up", chars: 21_195, elements: 156 },
            { kind: "batch", strokes: 17, labels: 0, total: 1044 },
            { kind: "summary", phase: "stopped", strokes: 351, labels: 113 },
        ];
        for (const event of common) expect(formatEvent(event)!.text.length).toBeLessThanOrEqual(ROW);
    });

    it("says nothing of an engine going idle", () => {
        expect(formatEvent({ kind: "engine", state: { phase: "idle", precision: "fp16" } })).toBeNull();
    });

    it("never names the model, its maker, or where its files come from", () => {
        const failed = formatEvent({ kind: "engine", state: { phase: "error", message: `Could not download https://huggingface.co/${MODEL.id}/resolve/x (HTTP 500)` } });
        expect(failed).toEqual({ kind: "error", text: "the model failed to load" });
        const ids = [MODEL.id, READER.detector.id, READER.recogniser.id];
        const banned = [...ids, ...ids.flatMap((id) => id.split(/[/_-]/).filter((part) => part.length > 3)), "hugging", "http", TRANSFORMERS.url];
        for (const word of banned) expect(failed!.text.toLowerCase()).not.toContain(word.toLowerCase());
    });
});

describe("the feed of a drawing", () => {
    it("stamps each line with the time since the drawing started, and hands each out once", () => {
        let now = 1000;
        const feed = createFeed(1000, () => now);
        feed.push({ kind: "stopping" });
        now = 2500;
        feed.push({ kind: "closed", elements: 3 });
        expect(feed.take()).toEqual([
            { t: 0, kind: "model", text: "asked the model to stop" },
            { t: 1500, kind: "svg", text: "</svg> after 3 elements" },
        ]);
        expect(feed.take()).toEqual([]);
        expect(feed.lines()).toHaveLength(2);
    });

    it("counts a burst of elements into one line rather than a flood", () => {
        const feed = createFeed(0, () => 0);
        for (let i = 0; i < 8; i++) feed.push(shape());
        feed.push({ kind: "label", text: "Step 1", size: 7.6, fit: "kept" });
        feed.push({ kind: "photo", tag: "path", verdict: "dropped" });
        feed.push({ kind: "repeat", tag: "path", strokes: 1 });
        // A batch on the board is not an element: it always gets its line.
        feed.push({ kind: "batch", strokes: 4, labels: 0, total: 4 });
        const lines = feed.take();
        expect(lines.map((l) => l.text)).toEqual([...Array(6).fill("path → 3 strokes, ink"), "+4 strokes → 4 in all", "+4 more: 6 strokes, 1 label, 1 left out"]);
        // The next batch starts with a fresh allowance.
        feed.push(shape());
        expect(feed.take().map((l) => l.text)).toEqual(["path → 3 strokes, ink"]);
    });

    it("tells the engine loading in steps, not every report", () => {
        const feed = createFeed(0, () => 0);
        for (const progress of [0, 0.05, 0.2, 0.3, 0.45, 1]) feed.push({ kind: "engine", state: { phase: "loading", progress, detail: "Loading the model" } });
        feed.push({ kind: "engine", state: { phase: "loading", progress: null, detail: "Preparing the GPU" } });
        feed.push({ kind: "engine", state: { phase: "loading", progress: null, detail: "Preparing the GPU" } });
        expect(feed.take().map((l) => l.text)).toEqual(["Loading the model…", "Loading the model 30%", "Loading the model 100%", "Preparing the GPU…"]);
    });

    it("keeps the newest lines of a long drawing", () => {
        const feed = createFeed(0, () => 0);
        for (let total = 1; total <= 6000; total++) feed.push({ kind: "batch", strokes: 1, labels: 0, total });
        const lines = feed.lines();
        expect(lines.length).toBeLessThanOrEqual(5500);
        expect(lines.at(-1)!.text).toBe("+1 stroke → 6,000 in all");
        expect(feed.take().at(-1)!.text).toBe("+1 stroke → 6,000 in all");
    });
});

describe("timing the model", () => {
    it("tells when the first text came, the speed now and then as text arrives, and the totals", () => {
        let now = 0;
        const meter = createMeter(() => now);
        now = 3200;
        expect(meter.text("<svg>", 2)).toEqual([{ kind: "first-text", ms: 3200 }]);
        now = 4000;
        expect(meter.text("<path", 20)).toEqual([]);
        now = 6200;
        expect(meter.text(' d="', 62)).toEqual([{ kind: "progress", chars: 14, rate: 20 }]);
        now = 13200;
        expect(meter.done(200, false)).toEqual({ kind: "generated", tokens: 200, ms: 10000, stopped: false });
    });

    it("tells no writing time for a model stopped before it wrote", () => {
        expect(createMeter(() => 0).done(0, true)).toMatchObject({ ms: 0, stopped: true });
    });
});
