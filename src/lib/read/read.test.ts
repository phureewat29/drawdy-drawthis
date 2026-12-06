import { describe, expect, it } from "@jest/globals";
import { lettersOf, spell } from "./letters.ts";
import { detectorSize, findLines, type LineBox, type Quad, type WritingMap } from "./lines.ts";
import { readingOf } from "./reading.ts";
import { aspectOf, batchesOf, STRIP, stripOf } from "./strips.ts";

/** A map of `width` × `height` where `likely(x, y)` says how likely each pixel is writing, from 0 to 1. */
const mapOf = (width: number, height: number, likely: (x: number, y: number) => number): WritingMap => ({
    width,
    height,
    data: Uint8Array.from({ length: width * height }, (_, i) => Math.round(255 * likely(i % width, Math.floor(i / width)))),
});

const within = (x: number, y: number, [x0, y0, x1, y1]: readonly number[]) => (x >= x0 && x <= x1 && y >= y0 && y <= y1 ? 1 : 0);

/** Applies a strip's transform to a point of the picture. */
const through = ([a, b, c, d, e, f]: readonly number[], [x, y]: readonly [number, number]) => [a * x + c * y + e, b * x + d * y + f];

describe("the size the detector reads at", () => {
    it("keeps a picture of ordinary size, each side rounded to a multiple of 32", () => {
        expect(detectorSize({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1088 });
    });

    it("shrinks a big photo to 2000 on its long side and grows a small one to 736 on its short side", () => {
        expect(detectorSize({ width: 4000, height: 3000 })).toEqual({ width: 2016, height: 1504 });
        expect(detectorSize({ width: 800, height: 600 })).toEqual({ width: 992, height: 736 });
    });

    it("never grows a long strip past 2000 on its long side", () => {
        expect(detectorSize({ width: 3000, height: 200 })).toEqual({ width: 2016, height: 128 });
    });
});

describe("finding lines of writing", () => {
    it("boxes each patch of likely pixels, grown to take in the whole line, in the picture's pixels", () => {
        const map = mapOf(200, 100, (x, y) => within(x, y, [40, 40, 139, 49]));
        const [line, ...rest] = findLines(map, { width: 400, height: 200 });
        expect(rest).toEqual([]);
        expect(line.sureness).toBeGreaterThan(0.9);
        const [topLeft, topRight, bottomRight, bottomLeft] = line.quad;
        // The core is 100 × 10 map pixels; it grows by about 7 a side, then doubles into the picture's pixels.
        expect(topLeft[0]).toBeGreaterThan(55);
        expect(topLeft[0]).toBeLessThan(72);
        expect(topRight[0]).toBeGreaterThan(288);
        expect(bottomRight[1] - topRight[1]).toBeGreaterThan(40);
        expect(bottomRight[1] - topRight[1]).toBeLessThan(56);
        expect(bottomLeft[0]).toBe(topLeft[0]);
    });

    it("leaves out specks and patches it is unsure of", () => {
        const speck = mapOf(200, 100, (x, y) => within(x, y, [10, 10, 11, 11]));
        const faint = mapOf(200, 100, (x, y) => 0.4 * within(x, y, [40, 40, 139, 49]));
        expect(findLines(speck, { width: 200, height: 100 })).toEqual([]);
        expect(findLines(faint, { width: 200, height: 100 })).toEqual([]);
    });

    it("boxes a leaning line along its lean", () => {
        // A band 10 pixels thick that climbs one pixel in four.
        const map = mapOf(200, 120, (x, y) => (x >= 30 && x <= 170 && Math.abs(y - (90 - x / 4)) <= 5 ? 1 : 0));
        const [line] = findLines(map, { width: 200, height: 120 });
        const [topLeft, topRight] = line.quad;
        const lean = Math.atan2(topRight[1] - topLeft[1], topRight[0] - topLeft[0]);
        expect(lean).toBeCloseTo(-Math.atan(1 / 4), 1);
    });

    it("lists lines top to bottom, and those of one row left to right", () => {
        const map = mapOf(300, 120, (x, y) =>
            Math.max(within(x, y, [170, 22, 280, 31]), within(x, y, [20, 20, 130, 29]), within(x, y, [20, 80, 130, 89]))
        );
        const lines = findLines(map, { width: 300, height: 120 });
        expect(lines.map((l) => [l.quad[0][0] < 100, l.quad[0][1] < 50])).toEqual([
            [true, true],
            [false, true],
            [true, false],
        ]);
    });
});

describe("laying lines out as strips", () => {
    const level: Quad = [
        [100, 50],
        [340, 50],
        [340, 90],
        [100, 90],
    ];

    it("scales a level box to the strip's height", () => {
        const strip = stripOf(level, 0)!;
        expect(strip.width).toBe(288);
        expect(through(strip.transform, [100, 50])).toEqual([0, 0]);
        expect(through(strip.transform, [340, 90])).toEqual([288, STRIP.height]);
    });

    it("turns a leaning box level", () => {
        const leaning: Quad = [
            [100, 100],
            [180, 40],
            [198, 64],
            [118, 124],
        ];
        const strip = stripOf(leaning, 0)!;
        const [x, y] = through(strip.transform, [198, 64]);
        expect(x).toBeCloseTo(strip.width);
        expect(y).toBeCloseTo(STRIP.height);
    });

    it("reads an upright box from its bottom, as writing that runs up the page", () => {
        const upright: Quad = [
            [10, 10],
            [40, 10],
            [40, 130],
            [10, 130],
        ];
        expect(aspectOf(upright)).toBe(4);
        const strip = stripOf(upright, 0)!;
        const [x0, y0] = through(strip.transform, [10, 130]);
        const [x1, y1] = through(strip.transform, [40, 10]);
        expect([x0, y0].map(Math.round)).toEqual([0, 0]);
        expect([x1, y1].map(Math.round)).toEqual([strip.width, STRIP.height]);
    });

    it("batches narrow lines first, each batch as wide as its widest line and no narrower than the recogniser's own", () => {
        const wide = (width: number): Quad => [
            [0, 0],
            [width, 0],
            [width, 48],
            [0, 48],
        ];
        const batches = batchesOf([wide(900), ...Array.from({ length: 6 }, () => wide(100)), wide(0)]);
        expect(batches.map((b) => [b.width, b.strips.map((s) => s.line)])).toEqual([
            [320, [1, 2, 3, 4, 5, 6]],
            [900, [0]],
        ]);
    });
});

describe("spelling a line", () => {
    const SETTINGS = ["Global:", "  model_name: x", "PostProcess:", "  name: CTCLabelDecode", "  character_dict:", "  - a", "  - ''''", "  - '1'", "  - b", ""].join("\n");

    it("reads the letters from the settings file, between the blank and the space", () => {
        expect(lettersOf(SETTINGS)).toEqual(["", "a", "'", "1", "b", " "]);
        expect(lettersOf("Global:\n  model_name: x\n")).toEqual(["", " "]);
    });

    it("takes a letter held over several steps once, and blanks as gaps", () => {
        const letters = lettersOf(SETTINGS);
        const steps = { letters: [0, 1, 1, 0, 1, 4, 4, 5, 3, 0], likelihoods: [1, 0.9, 0.2, 1, 0.7, 0.8, 0.1, 1, 0.6, 1] };
        const { text, sureness, doubts, places } = spell(steps, letters, 10);
        expect(text).toBe("aab 1");
        expect(sureness).toBeCloseTo((0.9 + 0.7 + 0.8 + 1 + 0.6) / 5);
        // The letters held under nine in ten likely, by their place in the text.
        expect(doubts).toEqual([1, 2, 4]);
        // Each letter at the middle of the step that first read it.
        expect(places).toEqual([0.15, 0.45, 0.55, 0.75, 0.85]);
    });

    it("places the letters along the line's own share of the steps, when it was read beside a wider one", () => {
        const steps = { letters: [0, 1, 0, 4, 0, 0, 0, 0], likelihoods: [1, 1, 1, 1, 1, 1, 1, 1] };
        expect(spell(steps, ["", "a", "'", "1", "b", " "], 4).places).toEqual([0.375, 0.875]);
    });

    it("spells nothing from blanks alone", () => {
        expect(spell({ letters: [0, 0, 0], likelihoods: [1, 1, 1] }, ["", "a", " "], 3)).toEqual({ text: "", sureness: 0, doubts: [], places: [] });
    });
});

describe("a picture's reading", () => {
    /** A level box `width` × `height` from its top left corner. */
    const at = (x: number, y: number, width: number, height: number): LineBox => ({
        quad: [
            [x, y],
            [x + width, y],
            [x + width, y + height],
            [x, y + height],
        ],
        sureness: 0.9,
    });
    const box = (x: number) => at(x, 0, 50, 20);
    /** A spelling whose letters run from one end of its box to the other. */
    const spelt = (text: string, sureness: number, doubts: number[] = []) => ({
        text,
        sureness,
        doubts,
        places: text.split("").map((_, i, all) => (all.length === 1 ? 0.5 : i / (all.length - 1))),
    });
    const sure = (text: string) => spelt(text, 0.95);
    const picture = { width: 400, height: 300 };

    it("keeps each line the reader is sure enough of, with its box, and the boxes of the rest as unread", () => {
        const padded = { text: " Step 1 ", sureness: 0.95, doubts: [], places: [0, 0.1, 0.26, 0.42, 0.58, 0.74, 0.9, 1] };
        // A line it is unsure of, one it never spelt, a drawn mark, and a letter alone.
        const boxes = [box(0), box(50), box(100), box(150), box(200)];
        const reading = readingOf(picture, boxes, [padded, spelt("x-", 0.41), undefined, spelt("\u2192", 0.95), spelt("Y", 0.98)]);
        expect(reading).toEqual({ picture, lines: [{ quad: box(0).quad, text: "Step 1", sureness: 0.95, doubts: [] }], unread: boxes.slice(1).map(({ quad }) => quad) });
    });

    it("cuts a line's box to its words, where a checkbox, a mark or a gap is boxed with them", () => {
        // A checkbox the reader spelt as a mark, then the words from a fifth of the way along; the box is 300 by 40.
        const marked = { text: "\u25a1 Great UI", sureness: 0.95, doubts: [], places: [0.05, 0.12, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] };
        // One the reader skipped: the words start as far along, and stop well short of the end.
        const skipped = { text: "Great", sureness: 0.95, doubts: [], places: [0.2, 0.3, 0.4, 0.5, 0.6] };
        const reading = readingOf(picture, [at(0, 0, 300, 40), at(0, 100, 300, 40)], [marked, skipped]);
        const reach = (line: number) => reading.lines[line].quad.map(([x]) => x);
        // From 0.42 of the height before the first letter to 0.33 of it past the last, within the box.
        expect(reach(0)).toEqual([expect.closeTo(43.2), expect.closeTo(283.2), expect.closeTo(283.2), expect.closeTo(43.2)]);
        expect(reach(1)).toEqual([expect.closeTo(43.2), expect.closeTo(193.2), expect.closeTo(193.2), expect.closeTo(43.2)]);
        expect(reading.lines.map((line) => line.quad.map(([, y]) => y))).toEqual([[0, 0, 40, 40], [100, 100, 140, 140]]);
    });

    it("cuts no box to less than a square, and none whose writing runs up the page", () => {
        const one = { text: "\u2192 no", sureness: 0.95, doubts: [], places: [0.1, 0.3, 0.8, 0.9] };
        const reading = readingOf(picture, [at(0, 0, 100, 40), at(200, 0, 40, 120)], [one, { ...one, text: "\u2192 up" }]);
        // The words' own reach is 22 wide; the cut keeps 40, about their middle, and stays in the box.
        expect(reading.lines[0].quad.map(([x]) => x)).toEqual([expect.closeTo(60), expect.closeTo(100), expect.closeTo(100), expect.closeTo(60)]);
        expect(reading.lines[1].quad).toEqual(at(200, 0, 40, 120).quad);
    });

    it("joins lines whose boxes overlap along one row into one, read left to right", () => {
        const lines = [at(200, 105, 180, 50), at(40, 110, 190, 40), at(360, 108, 30, 44)];
        const reading = readingOf(picture, lines, ["design", "System", "2"].map(sure));
        expect(reading.lines).toEqual([{ quad: at(40, 105, 350, 50).quad, text: "System design 2", sureness: expect.closeTo(0.95), doubts: [] }]);
    });

    it("joins no lines apart, on other rows, of other sizes or slants, or that run up the page", () => {
        const leaning: LineBox = {
            quad: [
                [200, 240],
                [290, 200],
                [306, 236],
                [216, 276],
            ],
            sureness: 0.9,
        };
        const lines = [at(10, 10, 100, 40), at(115, 10, 100, 40), at(10, 40, 100, 40), at(10, 110, 100, 40), at(100, 120, 100, 20), at(100, 230, 100, 40), leaning];
        const reading = readingOf(picture, lines, ["one", "two", "three", "four", "five", "six", "seven"].map(sure));
        expect(reading.lines.map((line) => line.text)).toEqual(["one", "two", "three", "four", "five", "six", "seven"]);
        const upright = readingOf(picture, [at(10, 10, 40, 120), at(10, 125, 40, 120)], ["up", "page"].map(sure));
        expect(upright.lines.map((line) => line.text)).toEqual(["up", "page"]);
    });

    it("joins only lines the reader is sure of, and a joined line is as sure as its letters together", () => {
        const lines = [at(10, 10, 100, 40), at(105, 10, 100, 40), at(10, 110, 100, 40), at(105, 110, 100, 40)];
        const reading = readingOf(picture, lines, [spelt("sure", 0.98), spelt("doubtful", 0.7), spelt("four", 1), spelt("eighteen", 0.91)]);
        expect(reading.lines.map((line) => line.text)).toEqual(["sure", "doubtful", "four eighteen"]);
        expect(reading.lines[2].sureness).toBeCloseTo((4 * 1 + 8 * 0.91) / 12);
    });

    it("leaves a lone letter or digit to the picture model, unless it stands in a row with words", () => {
        // A list's number before its line and a number after it; then a ring far from any words, one much smaller than the words beside it, and one the reader doubts.
        const lines = [at(10, 10, 30, 40), at(50, 12, 300, 36), at(365, 8, 30, 44), at(10, 100, 30, 40), at(50, 212, 300, 36), at(360, 222, 12, 16), at(10, 210, 30, 40)];
        const texts = ["#1", "Fulfil the goal", "2", "0", "Speed", "D", "7"];
        const reading = readingOf(
            picture,
            lines,
            texts.map((text) => spelt(text, text === "7" ? 0.82 : 0.95))
        );
        expect(reading.lines.map((line) => line.text)).toEqual(["#1", "Fulfil the goal", "2", "Speed"]);
        expect(reading.lines[0].quad).toEqual(lines[0].quad);
    });

    it("keeps no lone letter beside words the reader doubts: the model's text will stand there, number and all", () => {
        const reading = readingOf(picture, [at(10, 10, 30, 40), at(50, 12, 300, 36)], [sure("#1"), spelt("Fulfin the gaol", 0.8)]);
        expect(reading.lines.map((line) => line.text)).toEqual(["Fulfin the gaol"]);
    });

    it("keeps track of the letters the reader doubts as marks go and lines join", () => {
        // A doubted mark goes with its doubt; the letters after it move up.
        const marked = readingOf(picture, [box(0)], [spelt(" \u2192  Comtent sigmals", 0.95, [1, 6, 15])]);
        expect(marked.lines).toMatchObject([{ text: "Comtent sigmals", doubts: [2, 11] }]);
        const joined = readingOf(picture, [at(200, 105, 180, 50), at(40, 110, 190, 40)], [
            spelt("desigm", 0.95, [5]),
            spelt("Sgstem", 0.95, [1]),
        ]);
        expect(joined.lines).toMatchObject([{ text: "Sgstem desigm", doubts: [1, 12] }]);
    });

    it("takes a checkbox spelt as a lone doubted letter of another script for a mark, and cuts the box to the words", () => {
        const boxed = { text: "\u03b1 Great UI", sureness: 0.95, doubts: [0], places: [0.05, 0.12, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] };
        const [line] = readingOf(picture, [at(0, 0, 300, 40)], [boxed]).lines;
        expect(line).toMatchObject({ text: "Great UI", doubts: [] });
        // As for a checkbox spelt as a mark: the words start a fifth of the way along the box.
        expect(line.quad[0][0]).toBeCloseTo(43.2);
        // A letter the reader is sure of, one among words of its own script, and one with no words after it stay.
        const kept = [{ ...boxed, doubts: [] }, { ...boxed, text: "\u03b1 \u03b2\u03b7\u03c4\u03b1 UI" }, { ...boxed, text: "\u03b1 = 0.05" }, { ...boxed, text: "A Great UI" }];
        expect(readingOf(picture, kept.map((_, i) => at(0, 100 * i, 300, 40)), kept).lines.map((l) => l.text)).toEqual(kept.map((k) => k.text));
    });

    it("takes drawn marks out of the words, and drops a line that is only marks", () => {
        const reading = readingOf(picture, [box(0), box(100), box(200)], [
            spelt("\u2192 Content signals", 0.9),
            spelt("\u25a1", 0.9),
            spelt("a \u2264 b \u2713", 0.9),
        ]);
        expect(reading.lines.map((line) => line.text)).toEqual(["Content signals", "a \u2264 b"]);
    });
});
