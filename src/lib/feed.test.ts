import { describe, expect, it } from "@jest/globals";
import { MODEL, TRANSFORMERS } from "../shared/protocol.ts";
import { ADAPTIVE_INK } from "./draw/color.ts";
import { createFeed, createMeter, formatEvent, type FeedEvent } from "./feed.ts";

const shape = (over: Partial<Extract<FeedEvent, { kind: "shape" }>> = {}): FeedEvent => ({
    kind: "shape",
    tag: "path",
    points: 34,
    how: null,
    strokes: 3,
    widths: [1.4, 1.4],
    pens: [ADAPTIVE_INK],
    photoPen: false,
    ...over,
});

describe("feed lines", () => {
    it.each<[FeedEvent, string, string]>([
        [{ kind: "canvas", canvas: { width: 1024, height: 1024 }, picture: { width: 1024, height: 576 }, board: { width: 600, height: 337.5 } }, "svg", "<svg> 1024×1024, picture 1024×576 → 600×338 on the board"],
        [{ kind: "styles", rules: 14 }, "svg", "<style> 14 rules so far"],
        [shape(), "svg", "path 34 pts → 3 strokes w1.4 ink"],
        [shape({ tag: "rect", points: 5, how: "hatch", strokes: 12, widths: [1.1, 1.6], pens: ["#e0a030"], photoPen: true }), "svg", "rect 5 pts → hatched: 12 strokes w1.1–1.6 #e0a030 from photo"],
        [shape({ how: "solid", strokes: 1, widths: [2.5, 2.5], pens: [ADAPTIVE_INK, "#2054b4"] }), "svg", "path 34 pts → solid: 1 stroke w2.5 ink + #2054b4"],
        [shape({ tag: "rect", how: "surface", strokes: 0, widths: null, pens: [] }), "skip", "rect: the surface, left out"],
        [shape({ tag: "line", how: "ruling", strokes: 0, widths: null, pens: [] }), "skip", "line: a ruled line, left out"],
        [shape({ strokes: 0, widths: null, pens: [] }), "skip", "path: nothing to draw"],
        [{ kind: "blank", tag: "use" }, "skip", "use: draws nothing"],
        [{ kind: "label", text: "Step 1", written: 13, size: 7.62, fit: "kept" }, "text", '"Step 1" 13px → label 7.6px'],
        [{ kind: "label", text: "Gain deep insight into the core of it", written: 8.8, size: 7.8, fit: "shrunk" }, "text", '"Gain deep insight into the …" 8.8px → label 7.8px (shrunk to clear)'],
        [{ kind: "label", text: "exist on\nthe site", written: 7.6, size: 7.6, fit: "paragraph" }, "text", '"exist on the site" 7.6px → label 7.6px (under the line above)'],
        [{ kind: "unlabelled", text: "EXIT", how: "setting" }, "skip", 'text "EXIT" off the sheet, left out'],
        [{ kind: "photo", tag: "path", verdict: "dropped" }, "photo", "path: no ink in the photo, dropped"],
        [{ kind: "photo", tag: "rect", verdict: "outline" }, "photo", "rect: photo shows only its edge, fill → outline"],
        [{ kind: "photo", tag: "polygon", verdict: "trimmed" }, "photo", "polygon: lines with no ink in the photo dropped"],
        [{ kind: "repeat", tag: "path", strokes: 3 }, "skip", "path: 3 strokes on top of earlier ones, skipped"],
        [{ kind: "restated", text: "Hello", how: "twin" }, "skip", 'text "Hello" twice in one place, kept once'],
        [{ kind: "restated", text: "what one", how: "over" }, "skip", 'text "what one" over earlier words, left out'],
        [{ kind: "restated", text: "Fix the underlying issue", how: "copy" }, "skip", 'text "Fix the underlying issue" written again smaller, left out'],
        [{ kind: "held", tag: "path", strokes: 18 }, "skip", "path: 18 strokes shaped like letters, held in case words land on them"],
        [{ kind: "released", strokes: 1 }, "svg", "1 held stroke drawn: no words landed on them"],
        [{ kind: "spelled", text: "Unique Value + Amplification", strokes: 18 }, "skip", '18 strokes under "Unique Value + Amplification" write its words again, left out'],
        [{ kind: "sheet", share: 0.784 }, "svg", "sheet found: 78% of the drawing, what lies off it is left out"],
        [{ kind: "rut", rut: "repeat", tag: "path", at: 12345 }, "loop", "copies of one <path>, cut at char 12,345"],
        [{ kind: "rut", rut: "stall", tag: null, at: 18000 }, "loop", "writing with nothing drawn, cut at char 18,000"],
        [{ kind: "closed", elements: 187 }, "svg", "</svg> closed after 187 elements"],
        [{ kind: "photo-read", photo: { width: 1024, height: 768 } }, "photo", "photo 1024×768 read for pen colours"],
        [{ kind: "photo-read", photo: null }, "photo", "photo unreadable, pens keep the model's colours"],
        [{ kind: "engine", state: { phase: "ready", precision: "fp16", loadMs: 12340 } }, "model", "model ready: half precision on WebGPU, loaded in 12.3 s"],
        [{ kind: "engine", state: { phase: "loading", progress: 0.45, detail: "Loading the model" } }, "model", "Loading the model 45%"],
        [{ kind: "engine", state: { phase: "loading", progress: null, detail: "Preparing the GPU" } }, "model", "Preparing the GPU…"],
        [{ kind: "engine", state: { phase: "downloading", loaded: 1.2e9, total: 2.5e9 } }, "model", "downloading 1.2 of 2.5 GB"],
        [{ kind: "picture", picture: { width: 3024, height: 4032 }, scaled: { width: 1536, height: 2048 }, side: 2048 }, "model", "picture 3024×4032 → 1536×2048 on a 2048² grey square"],
        [{ kind: "generating", temperature: 0.2, promptTokens: 1031, prefix: 0 }, "model", "writing at temperature 0.2, prompt 1,031 tokens"],
        [{ kind: "generating", temperature: 0.5, promptTokens: null, prefix: 12345 }, "model", "writing at temperature 0.5, after 12,345 chars kept"],
        [{ kind: "first-text", ms: 3210 }, "model", "first SVG after 3.2 s"],
        [{ kind: "progress", tokens: 1234, chars: 5678, rate: 21.43 }, "model", "1,234 tokens, 5,678 chars, 21.4 tok/s"],
        [{ kind: "caught-up", chars: 12345, elements: 187 }, "svg", "caught up: 12,345 chars kept, 187 elements already drawn"],
        [{ kind: "stopping" }, "model", "asked the model to stop"],
        [{ kind: "generated", tokens: 3412, chars: 18233, ms: 46100, stopped: false }, "model", "wrote 3,412 tokens, 18,233 chars in 46.1 s, 74 tok/s"],
        [{ kind: "generated", tokens: 120, chars: 480, ms: 6000, stopped: true }, "model", "stopped after 120 tokens, 480 chars in 6.0 s, 20 tok/s"],
        [{ kind: "retry", attempt: 1, of: 2, at: 12345 }, "loop", "retry 1 of 2, from char 12,345"],
        [{ kind: "batch", strokes: 12, labels: 1, total: 340 }, "board", "+12 strokes +1 label → 340 on the board"],
        [{ kind: "summary", phase: "done", strokes: 340, labels: 12, elements: 187, ms: 108_000 }, "board", "done: 340 strokes, 12 labels from 187 elements in 1:48"],
        [{ kind: "summary", phase: "failed", strokes: 0, labels: 0, elements: 0, ms: 4000 }, "error", "failed: 0 strokes, 0 labels from 0 elements in 0:04"],
    ])("%j", (event, kind, text) => {
        expect(formatEvent(event)).toEqual({ kind, text });
    });

    it("says nothing of an engine going idle", () => {
        expect(formatEvent({ kind: "engine", state: { phase: "idle", precision: "fp16" } })).toBeNull();
    });

    it("never names the model, its maker, or where its files come from", () => {
        const failed = formatEvent({ kind: "engine", state: { phase: "error", message: `Could not download https://huggingface.co/${MODEL.id}/resolve/x (HTTP 500)` } });
        expect(failed).toEqual({ kind: "error", text: "the model failed to load" });
        const banned = [MODEL.id, ...MODEL.id.split(/[/-]/).filter((part) => part.length > 3), "hugging", "http", TRANSFORMERS.url];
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
            { t: 1500, kind: "svg", text: "</svg> closed after 3 elements" },
        ]);
        expect(feed.take()).toEqual([]);
        expect(feed.lines()).toHaveLength(2);
    });

    it("counts a burst of elements into one line rather than a flood", () => {
        const feed = createFeed(0, () => 0);
        for (let i = 0; i < 8; i++) feed.push(shape());
        feed.push({ kind: "label", text: "Step 1", written: 13, size: 7.6, fit: "kept" });
        feed.push({ kind: "photo", tag: "path", verdict: "dropped" });
        feed.push({ kind: "repeat", tag: "path", strokes: 1 });
        // A batch on the board is not an element: it always gets its line.
        feed.push({ kind: "batch", strokes: 4, labels: 0, total: 4 });
        const lines = feed.take();
        expect(lines.map((l) => l.text)).toEqual([
            ...Array(6).fill("path 34 pts → 3 strokes w1.4 ink"),
            "+4 strokes → 4 on the board",
            "+4 more: 3 path, 1 text → 6 strokes, 1 label, 1 left out",
        ]);
        // The next batch starts with a fresh allowance.
        feed.push(shape());
        expect(feed.take().map((l) => l.text)).toEqual(["path 34 pts → 3 strokes w1.4 ink"]);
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
        expect(lines.at(-1)!.text).toBe("+1 stroke → 6,000 on the board");
        expect(feed.take().at(-1)!.text).toBe("+1 stroke → 6,000 on the board");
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
        expect(meter.text(' d="', 62)).toEqual([{ kind: "progress", tokens: 62, chars: 14, rate: 20 }]);
        now = 13200;
        expect(meter.done(200, false)).toEqual({ kind: "generated", tokens: 200, chars: 14, ms: 10000, stopped: false });
    });

    it("tells no writing time for a model stopped before it wrote", () => {
        expect(createMeter(() => 0).done(0, true)).toMatchObject({ ms: 0, stopped: true });
    });
});
