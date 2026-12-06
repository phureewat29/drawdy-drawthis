import { describe, expect, it } from "@jest/globals";
import type { Quad } from "../read/lines.ts";
import type { Reading } from "../read/reading.ts";
import type { SketchEvent } from "./events.ts";
import type { Label } from "./plan.ts";
import { createSketcher } from "./sketcher.ts";
import { createWords, type Verdict } from "./words.ts";

/** A level box in the picture, `width` × `height` from its top left corner. */
const box = (x: number, y: number, width: number, height: number): Quad => [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
];

const PICTURE = { width: 400, height: 300 };
/** A drawing twice the picture's size. */
const DRAWING = { x: 0, y: 0, width: 800, height: 600 };

/** Lines as read; `doubts` are the places in a line's text of the letters the reader doubts. */
const readingOf = (...lines: [quad: Quad, text: string, sureness: number, doubts?: number[]][]): Reading => ({
    picture: PICTURE,
    lines: lines.map(([quad, text, sureness, doubts = []]) => ({ quad, text, sureness, doubts })),
    unread: [],
});

/** A label the model writes, by its box on the board. */
const label = (x: number, y: number, width: number, fontSize: number, text = "words"): Label => ({
    x,
    y,
    width,
    text,
    fontSize,
    color: "#000000",
    modelColor: "#000000",
    opacity: 1,
    align: "left",
});

/** The lines a label left out mended; null for one that stays. */
const mendsOf = (verdict: Verdict) => (verdict.keep ? null : verdict.mended);

describe("a picture's words from two readers", () => {
    it("writes a line the reader is sure of where it is in the picture, at letters sized to its box, a little in from its ends", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "Step 1", 0.95]), DRAWING);
        const [{ text, sureness }, ...rest] = words.sure();
        expect(rest).toEqual([]);
        expect(sureness).toBe(0.95);
        expect(text).toMatchObject({ kind: "text", text: "Step 1", anchor: "start", textLength: 288, angle: 0 });
        expect(text.x).toBeCloseTo(106);
        expect(text.fontSize).toBeCloseTo(0.62 * 40);
        // The baseline lies a little under the middle of the box.
        expect(text.y).toBeGreaterThan(220);
        expect(text.y).toBeLessThan(240);
        expect(words.sure()).toEqual([]);
    });

    it("writes a leaning line on its lean, and one in an upright box up the page", () => {
        const leaning: Quad = [
            [100, 100],
            [180, 40],
            [198, 64],
            [118, 124],
        ];
        const words = createWords(readingOf([leaning, "leaning", 0.95], [box(10, 10, 30, 120), "upright", 0.95]), DRAWING);
        const [first, second] = words.sure();
        expect(first.text.angle).toBeCloseTo(Math.atan2(-60, 80));
        expect(second.text.angle).toBeCloseTo(-Math.PI / 2);
        expect(second.text.textLength).toBeCloseTo(222);
    });

    it("leaves out the model's label where a line the reader is sure of lies, and keeps one on writing it could not read", () => {
        const words = createWords({ ...readingOf([box(50, 100, 150, 20), "Step 1", 0.95]), unread: [box(50, 200, 150, 20)] }, DRAWING);
        expect(words.judge(label(110, 205, 250, 24)).keep).toBe(false);
        expect(words.judge(label(110, 400, 250, 24)).keep).toBe(true);
        // A label that only touches the line's end, or the line under it, is another line.
        expect(words.judge(label(380, 205, 250, 24)).keep).toBe(true);
        expect(words.judge(label(110, 232, 250, 24)).keep).toBe(true);
    });

    it("leaves out a label of four letters or more where the reader found no writing, and keeps a shorter one", () => {
        const words = createWords({ ...readingOf([box(50, 100, 150, 20), "Step 1", 0.95]), unread: [box(300, 200, 20, 20)] }, DRAWING);
        expect(words.judge(label(110, 400, 250, 24, "To increase the"))).toEqual({ keep: false, why: "unseen", mended: [] });
        expect(words.judge(label(110, 400, 60, 24, "July")).keep).toBe(false);
        // A lone letter or number is what the reader misses.
        expect(words.judge(label(110, 400, 30, 24, "Y")).keep).toBe(true);
        expect(words.judge(label(110, 400, 60, 24, "18.5°")).keep).toBe(true);
        // Where it found writing, whatever it made of it, the model's words stand.
        expect(words.judge(label(590, 400, 60, 24, "Total")).keep).toBe(true);
    });

    it("lets the model's label stand in for a line the reader is unsure of, where it spells much the same", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "5tep l", 0.8], [box(50, 200, 150, 20), "Stcp 2", 0.8]), DRAWING);
        expect(words.sure()).toEqual([]);
        expect(words.judge(label(110, 205, 250, 24, "Step 1")).keep).toBe(true);
        // The line the model wrote on is the model's; the other is still the reader's.
        expect(words.rest().map((line) => line.text.text)).toEqual(["Stcp 2"]);
        expect(words.rest()).toEqual([]);
    });

    it("leaves out a label that repeats a sure line's words a row off, but keeps other words there", () => {
        // The reader found writing it could not read a row lower, and further down.
        const words = createWords({ ...readingOf([box(50, 100, 150, 20), "mobile phone", 0.95]), unread: [box(50, 125, 150, 20), box(50, 200, 150, 20)] }, DRAWING);
        // One row lower: no overlap, but the same words, or some of them.
        expect(words.judge(label(110, 250, 250, 24, "Mobile phone")).keep).toBe(false);
        expect(words.judge(label(110, 250, 120, 24, "mobile")).keep).toBe(false);
        expect(words.judge(label(110, 250, 250, 24, "mobile home")).keep).toBe(true);
        // Far off, the same words are another line.
        expect(words.judge(label(110, 400, 250, 24, "mobile phone")).keep).toBe(true);
    });

    it("leaves out a label unlike the doubted line it lies on, and keeps the line for one that reads like it", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "Can I trvst", 0.86]), DRAWING);
        // The model's own words, where the reader saw other letters.
        expect(words.judge(label(110, 205, 250, 24, "What is that"))).toEqual({ keep: false, why: "unlike", mended: [] });
        expect(words.judge(label(110, 205, 250, 24, "can I trust")).keep).toBe(true);
        expect(words.rest()).toEqual([]);
    });

    it("writes a doubted line at the end when every label on it was unlike it", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "Can I trvst", 0.86]), DRAWING);
        expect(words.judge(label(110, 205, 250, 24, "What is that")).keep).toBe(false);
        expect(words.rest().map((line) => line.text.text)).toEqual(["Can I trvst"]);
    });

    it("takes a label for a piece of a long doubted line, and a long label for a short line within it", () => {
        const long = createWords(readingOf([box(50, 100, 150, 20), "wf amards lesities", 0.81]), DRAWING);
        expect(long.judge(label(110, 205, 120, 24, "awards")).keep).toBe(true);
        const short = createWords(readingOf([box(50, 100, 150, 20), "pepulacty", 0.85]), DRAWING);
        expect(short.judge(label(110, 205, 250, 24, "awards vs. popularity")).keep).toBe(true);
    });

    it("lets any label stand on a line the reader would never write itself", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "x-", 0.6]), DRAWING);
        expect(words.judge(label(110, 205, 250, 24, "What is that")).keep).toBe(true);
    });

    it("lets a label a row off stand in for the doubted line whose words it says", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "mobile", 0.8]), DRAWING);
        expect(words.judge(label(110, 250, 120, 24, "mobile")).keep).toBe(true);
        expect(words.rest()).toEqual([]);
    });

    it("leaves out a label that lies mostly on a sure line, though a doubted line is under it too", () => {
        // "17°" read surely, and the mark after it doubtfully: the model's "17" lies on both.
        const reading = readingOf([box(100, 100, 40, 40), "17°", 0.97], [box(135, 102, 15, 15), "oc", 0.75]);
        const words = createWords(reading, DRAWING);
        expect(words.judge(label(204, 204, 90, 60, "17")).keep).toBe(false);
        // The doubted line is still the reader's to write.
        expect(words.rest().map((line) => line.text.text)).toEqual(["17°", "oc"]);
        // A label mostly past the sure line stands in for the doubted one.
        const others = createWords(reading, DRAWING);
        expect(others.judge(label(262, 204, 60, 24, "°C")).keep).toBe(true);
        expect(others.rest().map((line) => line.text.text)).toEqual(["17°"]);
    });

    it("tells which doubted lines will be written all the same, with the boxes their handwriting fills", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "sure", 0.95], [box(50, 150, 150, 20), "doubted", 0.8], [box(50, 200, 150, 20), "x-", 0.6]), DRAWING);
        expect(words.doubted()).toMatchObject([{ box: { x: 100, y: 300, width: 300, height: 40 }, text: { text: "doubted" } }]);
    });

    it("never writes alone a line the reader is quite unsure of", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "x-", 0.6]), DRAWING);
        expect([...words.sure(), ...words.rest()]).toEqual([]);
    });

    it("leaves out the model's label over an unsure line once that line is on the board", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "Step 1", 0.8]), DRAWING);
        expect(words.rest()).toHaveLength(1);
        expect(words.judge(label(110, 205, 250, 24)).keep).toBe(false);
    });
});

describe("where the read letters are", () => {
    it("boxes the letters of each line the reader would write itself, inside the line's box, on the board", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "sure", 0.95], [box(50, 150, 150, 20), "alone", 0.7], [box(50, 200, 150, 20), "x-", 0.6]), DRAWING);
        // 0.15 of the line's height in from each side, at twice the picture's size.
        expect(words.letters()).toEqual([
            [[106, 206], [394, 206], [394, 234], [106, 234]],
            [[106, 306], [394, 306], [394, 334], [106, 334]],
        ]);
    });

    it("boxes writing that runs up the page along its own lines", () => {
        // 20 wide and 150 tall in the picture: the writing starts at the bottom left.
        const [letters] = createWords(readingOf([box(50, 100, 20, 150), "axis", 0.95]), DRAWING).letters();
        expect(letters.map(([x, y]) => [Math.round(x), Math.round(y)])).toEqual([[106, 494], [106, 206], [134, 206], [134, 494]]);
    });
});

describe("a letter the reader doubts, in a line it is sure of", () => {
    /** One sure line on the board, with the model's label lying on it. */
    const mendedBy = (said: string, text: string, doubts: number[]) => {
        const words = createWords(readingOf([box(50, 100, 150, 20), text, 0.95, doubts]), DRAWING);
        words.sure();
        return mendsOf(words.judge(label(110, 205, 250, 24, said)));
    };

    it("is taken from the model's label there, when it spells the word the same but for such letters", () => {
        // "External" read with an m for its n; the model's label is left out all the same.
        expect(mendedBy("External Anchers", "Extermal Anchors", [5])).toEqual([{ line: 0, text: "External Anchors" }]);
        // Two doubted letters in one word, and a doubted mark that is a letter.
        expect(mendedBy("last 30 days", "last 30 dags", [9, 10])).toEqual([{ line: 0, text: "last 30 days" }]);
        expect(mendedBy("content signals", "Content signa's", [13])).toEqual([{ line: 0, text: "Content signals" }]);
    });

    it("stands when the model's word differs where the reader was sure, is longer or shorter, or is no word there", () => {
        expect(mendedBy("Filler", "Filter", [])).toEqual([]);
        expect(mendedBy("Eternal", "Extermal", [5])).toEqual([]);
        expect(mendedBy("Externals", "Extermal", [5])).toEqual([]);
        expect(mendedBy("EXTERNAL", "Extermal", [5])).toEqual([]);
        expect(mendedBy("External", "Extermal", [4])).toEqual([]);
        // A stroke read as a digit is not mended to a mark.
        expect(mendedBy("Step |", "Step 1", [5])).toEqual([]);
    });

    it("stands when the reader doubts most of the word, or the model spells it two ways", () => {
        // Any two-letter word fits "U5" with both letters doubted; with one, "UX" does.
        expect(mendedBy("on", "U5", [0, 1])).toEqual([]);
        expect(mendedBy("UX", "U5", [1])).toEqual([{ line: 0, text: "UX" }]);
        expect(mendedBy("for fur", "far", [1])).toEqual([]);
    });

    it("is mended once: the model's spelling settles the word", () => {
        const words = createWords(readingOf([box(50, 100, 150, 20), "Extermal", 0.95, [5]]), DRAWING);
        words.sure();
        expect(mendsOf(words.judge(label(110, 205, 250, 24, "External")))).toHaveLength(1);
        expect(mendsOf(words.judge(label(110, 205, 250, 24, "Exterval")))).toEqual([]);
    });

    it("is left alone in a line not on the board, and by a label that stays", () => {
        // A doubted line gives way to the model's label whole.
        const doubted = createWords(readingOf([box(50, 100, 150, 20), "Extermal", 0.8, [5]]), DRAWING);
        expect(doubted.judge(label(110, 205, 250, 24, "External"))).toEqual({ keep: true });
        // A label elsewhere mends nothing.
        const words = createWords({ ...readingOf([box(50, 100, 150, 20), "Extermal", 0.95, [5]]), unread: [box(50, 200, 150, 20)] }, DRAWING);
        words.sure();
        expect(words.judge(label(110, 400, 250, 24, "External"))).toEqual({ keep: true });
    });
});

describe("a drawing with the picture's words read", () => {
    const FRAME = { x: 0, y: 0, width: 400, height: 300 };
    const drawn = (svg: string, reading: Reading) => {
        const events: SketchEvent[] = [];
        const sketcher = createSketcher({ frame: FRAME, theme: "light", reading, onEvent: (e) => events.push(e) });
        const during = sketcher.feed(svg).labels.map((l) => l.text);
        const after = sketcher.finish().labels.map((l) => l.text);
        return { during, after, events };
    };
    const head = `<svg viewBox="0 0 400 300"><rect width="400" height="300" fill="#ffffff"/>`;
    const line = `<path d="M20 150H380" stroke="#000" stroke-width="2"/>`;

    it("writes the lines the reader is sure of once the picture draws on its backdrop, over the model's text there", () => {
        const reading = readingOf([box(20, 20, 200, 24), "Hello world", 0.97]);
        const { during, after, events } = drawn(`${head}${line}<text x="22" y="40" font-size="20">Helo wrld</text></svg>`, reading);
        expect(during).toEqual(["Hello world"]);
        expect(after).toEqual([]);
        expect(events.filter((e) => e.kind === "read" || e.kind === "restated")).toMatchObject([
            { kind: "read", text: "Hello world", sureness: 0.97, fit: "kept" },
            { kind: "restated", text: "Helo wrld", how: "read" },
        ]);
        // The words wait for the backdrop: the white sheet alone brings none.
        const sketcher = createSketcher({ frame: FRAME, theme: "light", reading });
        expect(sketcher.feed(head).labels).toEqual([]);
        expect(sketcher.feed(line).labels.map((l) => l.text)).toEqual(["Hello world"]);
    });

    it("mends a doubted letter of a line on the board from the model's text there, and tells of it", () => {
        const reading = readingOf([box(20, 20, 200, 24), "Hello wor1d", 0.97, [9]]);
        const events: SketchEvent[] = [];
        const sketcher = createSketcher({ frame: FRAME, theme: "light", reading, onEvent: (e) => events.push(e) });
        const first = sketcher.feed(`${head}${line}`);
        expect(first.labels).toMatchObject([{ text: "Hello wor1d", read: 0 }]);
        expect(first.mended).toEqual([]);
        const second = sketcher.feed(`<text x="22" y="40" font-size="20">Helo world</text>`);
        expect(second).toEqual({ strokes: [], labels: [], mended: [{ line: 0, text: "Hello world" }] });
        expect(events.filter((e) => e.kind === "mended")).toEqual([{ kind: "mended", was: "Hello wor1d", now: "Hello world" }]);
        // The mended words are the line's from then on: the model's same words elsewhere are a copy of them.
        expect(sketcher.feed(`<text x="22" y="41" font-size="20">Hello world</text></svg>`)).toEqual({ strokes: [], labels: [], mended: [] });
    });

    it("keeps the model's text on a line the reader is unsure of, and the reader's where the model wrote none", () => {
        const reading = readingOf([box(20, 20, 200, 24), "He11o wor1d", 0.8], [box(20, 200, 200, 24), "Good bye", 0.8]);
        const { during, after } = drawn(`${head}${line}<text x="22" y="40" font-size="20">Hello world</text></svg>`, reading);
        expect(during).toEqual(["Hello world"]);
        expect(after).toEqual(["Good bye"]);
    });

    it("leaves out the model's text unlike a line the reader is unsure of, writes that line at the end, and tells of it", () => {
        const reading = readingOf([box(20, 20, 200, 24), "Can I trvst", 0.86]);
        const { during, after, events } = drawn(`${head}${line}<text x="22" y="40" font-size="20">What is that</text></svg>`, reading);
        expect(during).toEqual([]);
        expect(after).toEqual(["Can I trvst"]);
        expect(events.filter((e) => e.kind === "restated")).toEqual([{ kind: "restated", text: "What is that", how: "unlike" }]);
    });

    it("writes every read line it may at the end of a drawing that never drew on its backdrop", () => {
        const { during, after } = drawn(head, readingOf([box(20, 20, 200, 24), "Hello world", 0.97]));
        expect(during).toEqual([]);
        expect(after).toEqual(["Hello world"]);
    });

    it("draws a line the model puts through a read line's words under them, and tells of it", () => {
        // The reader's box is 24 tall: its letters fill the rows from 23.6 to 40.4, and the box ends at 44.
        const reading = readingOf([box(20, 20, 200, 24), "Hello world", 0.97]);
        const events: SketchEvent[] = [];
        const sketcher = createSketcher({ frame: FRAME, theme: "light", reading, onEvent: (e) => events.push(e) });
        const { strokes } = sketcher.feed(`${head}<path d="M20 32H220" stroke="#000" stroke-width="2" stroke-dasharray="6 4"/>${line}</svg>`);
        const [underline] = strokes.filter((stroke) => stroke.points.every(([, y]) => y < 100));
        for (const [, y] of underline.points) expect(y).toBeCloseTo(43.76);
        expect(events.filter((e) => e.kind === "underlined")).toEqual([{ kind: "underlined", tag: "path", lines: 1 }]);
    });

    it("writes each read line once, however often the drawing is finished", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light", reading: readingOf([box(20, 20, 200, 24), "Hello world", 0.97]) });
        sketcher.feed(`${head}${line}</svg>`);
        expect(sketcher.flush().labels).toEqual([]);
        expect(sketcher.finish().labels).toEqual([]);
    });
});
