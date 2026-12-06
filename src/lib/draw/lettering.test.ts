import { describe, expect, it } from "@jest/globals";
import type { SketchEvent } from "./events.ts";
import type { Point } from "./geometry.ts";
import { createLettering, looksLikeWriting, spells } from "./lettering.ts";
import { inkOf, type Label, type Stroke } from "./plan.ts";
import { createSketcher } from "./sketcher.ts";

const DRAWING = { x: 0, y: 0, width: 600, height: 600 };
/** Letter-sized on DRAWING: 48 units on a 1024 canvas. */
const LETTER = (48 / 1024) * 600;

const stroke = (...points: Point[]): Stroke => ({ points, color: "#000", width: 1.4, opacity: 1, dash: "solid" });
const moved = (strokes: readonly Stroke[], dx: number, dy: number) => strokes.map((s) => stroke(...s.points.map(([x, y]): Point => [x + dx, y + dy])));

/** "DPPV" written as pen strokes along a baseline at y 200, 14 units tall, from x 100. */
const DPPV = [
    stroke([100, 186], [100, 200]),
    stroke([100, 186], [108, 188], [110, 193], [108, 198], [100, 200]),
    stroke([114, 186], [114, 200]),
    stroke([114, 186], [122, 186], [122, 193], [114, 193]),
    stroke([126, 186], [126, 200]),
    stroke([126, 186], [134, 186], [134, 193], [126, 193]),
    stroke([138, 186], [142, 200], [146, 186]),
];
const ARROWHEAD = [stroke([300, 100], [310, 105], [300, 110])];
const HATCHING = Array.from({ length: 8 }, (_, i) => stroke([200 + i * 4, 300], [210 + i * 4, 310]));
const DASHES_WITH_SPECKS = [...Array.from({ length: 8 }, (_, i) => stroke([100 + i * 12, 400], [108 + i * 12, 400])), stroke([99, 399], [99, 401]), stroke([200, 399], [200, 401])];
const BOX_EDGES = Array.from({ length: 4 }, (_, i) => stroke([100 + i * 70, 500], [160 + i * 70, 500], [160 + i * 70, 540]));

/** A label as the picture writes it: `text` 20 units high, its letters' middle at y 193 (a baseline at 200). */
const label = (text: string, x = 98, size = 20): Label => ({
    x,
    y: 193 - 0.55 * size,
    width: 0.55 * size * text.length,
    text,
    fontSize: size,
    color: "#000",
    modelColor: "#000",
    opacity: 1,
    align: "left",
});

describe("strokes that look like writing", () => {
    it("are four or more letter-sized strokes turning every way", () => {
        expect(looksLikeWriting(DPPV, LETTER)).toBe(true);
    });

    it.each([
        ["an arrowhead", ARROWHEAD],
        ["three letters' strokes, as few as a box with a cross takes", DPPV.slice(0, 3)],
        ["hatching", HATCHING],
        ["a dashed line with a speck or two across it", DASHES_WITH_SPECKS],
        ["strokes bigger than letters, such as a row of boxes' edges", BOX_EDGES],
    ])("leave out %s", (_, strokes) => {
        expect(looksLikeWriting(strokes, LETTER)).toBe(false);
    });
});

describe("strokes that spell a label", () => {
    it("lie on its letters, about the size of its letters", () => {
        expect(spells(DPPV, label("DPPV ok"), 20)).toBe(true);
    });

    it.each([
        ["drawn an em above small words, as a boiler's pipes sit over its name", moved(DPPV, 0, -24), label("DPPV ok")],
        ["beside the words, past their end", moved(DPPV, 90, 0), label("DPPV ok")],
        ["under a label of one letter, which they may ring or box", DPPV, label("D")],
        ["bigger than the label's letters", DPPV, label("dppv ok", 98, 6)],
    ])("leave out strokes %s", (_, strokes, line) => {
        expect(spells(strokes, line, line.fontSize)).toBe(false);
    });
});

/** A watcher on DRAWING, with the events it tells. */
const setup = () => {
    const events: SketchEvent[] = [];
    return { events, lettering: createLettering(DRAWING, (e) => events.push(e)) };
};

describe("watching for words written twice", () => {
    it("holds a shape that looks like writing, and drops it when a label lands on it", () => {
        const { events, lettering } = setup();
        const inks = DPPV.map(inkOf);
        expect(lettering.shape("path", DPPV, inks).verdict).toBe("hold");
        expect(lettering.passed()).toEqual([]);
        expect(lettering.label(label("DPPV ok"), 20)).toEqual(inks);
        expect(lettering.flush()).toEqual([]);
        expect(events).toEqual([
            { kind: "held", tag: "path", strokes: 7 },
            { kind: "spelled", text: "DPPV ok", strokes: 7 },
        ]);
    });

    it("draws held shapes once three other elements go by with no label on them, not counting more such shapes", () => {
        const { events, lettering } = setup();
        const later = moved(DPPV, 0, 100);
        lettering.shape("path", DPPV, DPPV.map(inkOf));
        lettering.passed();
        lettering.shape("path", later, later.map(inkOf));
        expect(lettering.passed()).toEqual([]);
        expect(lettering.shape("path", ARROWHEAD, ARROWHEAD.map(inkOf)).verdict).toBe("draw");
        expect(lettering.passed()).toEqual([]);
        expect(lettering.label(label("Far away", 400), 20)).toEqual([]);
        expect(lettering.passed()).toEqual([]);
        expect(lettering.passed()).toEqual([...DPPV, ...later]);
        expect(events.at(-1)).toEqual({ kind: "released", strokes: 14 });
    });

    it("draws the oldest held shape once eight more are held", () => {
        const { lettering } = setup();
        const lines = Array.from({ length: 9 }, (_, i) => moved(DPPV, 0, i * 30));
        const out = lines.map((line) => {
            lettering.shape("path", line, line.map(inkOf));
            return lettering.passed();
        });
        expect(out.slice(0, 8).every((strokes) => strokes.length === 0)).toBe(true);
        expect(out[8]).toEqual(lines[0]);
        expect(lettering.flush()).toHaveLength(8 * DPPV.length);
    });

    it("drops strokes written over a label placed already, and draws other shapes at once", () => {
        const { events, lettering } = setup();
        expect(lettering.label(label("DPPV ok"), 20)).toEqual([]);
        expect(lettering.shape("path", DPPV, DPPV.map(inkOf)).verdict).toBe("drop");
        expect(lettering.shape("path", HATCHING, HATCHING.map(inkOf)).verdict).toBe("draw");
        expect(events).toEqual([{ kind: "spelled", text: "DPPV ok", strokes: 7 }]);
    });
});

describe("a word the reader found, written out a letter at a time", () => {
    /** Three letters of "DPPV", each a shape of two strokes: too few to look like writing alone. */
    const [D, P, P2] = [DPPV.slice(0, 2), DPPV.slice(2, 4), DPPV.slice(4, 6)];
    const V = [stroke([138, 186], [142, 200]), stroke([142, 200], [146, 186])];
    const judge = (lettering: ReturnType<typeof createLettering>, strokes: Stroke[]) => lettering.shape("path", strokes, strokes.map(inkOf));
    /** Where the word's handwriting is: from x 98, 52 wide, its letters' middle at y 193. */
    const handwriting = { text: "DPPV", x: 98, y: 193 - 0.55 * 20, width: 52, fontSize: 20 };

    it("holds the first small shapes on a read line, and drops the run once a third shows the word is being written out", () => {
        const { events, lettering } = setup();
        expect(lettering.read(handwriting, 20)).toEqual([]);
        const inks = D.map(inkOf);
        expect(lettering.shape("path", D, inks)).toEqual({ verdict: "hold", gone: [] });
        expect(judge(lettering, P).verdict).toBe("hold");
        const third = judge(lettering, P2);
        expect(third.verdict).toBe("drop");
        // The two held before it go too: their ink is handed back.
        expect(third.gone).toHaveLength(4);
        expect(third.gone.slice(0, 2)).toEqual(inks);
        // The rest of the word goes as it comes.
        expect(judge(lettering, V)).toEqual({ verdict: "drop", gone: [] });
        expect(lettering.flush()).toEqual([]);
        expect(events.filter((e) => e.kind === "spelled")).toEqual([
            { kind: "spelled", text: "DPPV", strokes: 6 },
            { kind: "spelled", text: "DPPV", strokes: 2 },
        ]);
    });

    it("drops the small shapes that wait on a read line once a shape there looks like writing", () => {
        const { events, lettering } = setup();
        lettering.read(handwriting, 20);
        expect(judge(lettering, D).verdict).toBe("hold");
        const whole = judge(lettering, DPPV);
        expect(whole.verdict).toBe("drop");
        expect(whole.gone).toHaveLength(2);
        expect(judge(lettering, V).verdict).toBe("drop");
        expect(events.filter((e) => e.kind === "spelled")).toEqual([
            { kind: "spelled", text: "DPPV", strokes: 9 },
            { kind: "spelled", text: "DPPV", strokes: 2 },
        ]);
    });

    it("draws one or two small shapes on a read line once their wait is over: a tick and its box, not letters", () => {
        const { lettering } = setup();
        lettering.read(handwriting, 20);
        expect(judge(lettering, D).verdict).toBe("hold");
        expect(judge(lettering, P).verdict).toBe("hold");
        expect(lettering.passed()).toEqual([]);
        for (let i = 0; i < 2; i++) {
            judge(lettering, ARROWHEAD);
            expect(lettering.passed()).toEqual([]);
        }
        judge(lettering, ARROWHEAD);
        expect(lettering.passed()).toEqual([...D, ...P]);
    });

    it("keeps to one line: small shapes on other read lines, on the model's own label or by one stroke make no run", () => {
        const { lettering } = setup();
        lettering.read(handwriting, 20);
        lettering.read({ ...handwriting, y: handwriting.y + 100 }, 20);
        lettering.label(label("DPPV", 98 + 200), 20);
        expect(judge(lettering, D).verdict).toBe("hold");
        expect(judge(lettering, moved(P, 0, 100)).verdict).toBe("hold");
        // On the model's label, shapes must look like writing as a whole; and one stroke is no letter shape.
        expect(judge(lettering, moved(P2, 200, 0)).verdict).toBe("draw");
        expect(judge(lettering, P2.slice(0, 1)).verdict).toBe("draw");
        expect(judge(lettering, P).verdict).toBe("hold");
        expect(judge(lettering, P2).verdict).toBe("drop");
    });

    it("lets no label take a small shape that waits on a read line", () => {
        const { lettering } = setup();
        lettering.read(handwriting, 20);
        expect(judge(lettering, D).verdict).toBe("hold");
        expect(lettering.label(label("DPPV"), 20)).toEqual([]);
        expect(lettering.flush()).toEqual(D);
    });
});

describe("the sketcher with words written twice", () => {
    const OPEN = `<svg viewBox="0 0 600 600"><g fill="none" stroke="#000" stroke-width="2">`;
    const LETTERS = `<path d="M100 186V200M100 186Q110 186 110 193 110 200 100 200M114 186V200M114 186H122V193H114M126 186V200M126 186H134V193H126M138 186L142 200 146 186"/>`;
    const UNDERLINE = `<path d="M96 208H200"/>`;
    const TEXT = `<text x="100" y="200" font-size="20">DPPV ok</text>`;

    /** Feeds `svg` a few characters at a time, as the model writes it, collecting what each feed draws. */
    const stream = (svg: string, flush = false) => {
        const sketcher = createSketcher({ frame: DRAWING, theme: "light" });
        const feeds = [];
        for (let i = 0; i < svg.length; i += 5) feeds.push(sketcher.feed(svg.slice(i, i + 5)));
        if (flush) feeds.push(sketcher.flush());
        return { strokes: feeds.flatMap((f) => f.strokes), labels: feeds.flatMap((f) => f.labels), feeds };
    };

    it("draws a line written as letter strokes and then as text as the text alone, where the picture writes it", () => {
        const { strokes, labels } = stream(OPEN + LETTERS + UNDERLINE + `</g>` + TEXT + `</svg>`);
        expect(strokes).toHaveLength(1);
        expect(labels.map((l) => l.text)).toEqual(["DPPV ok"]);
        expect(labels[0].x).toBeCloseTo(100, 0);
    });

    it("leaves out letter strokes written over words placed already", () => {
        const { strokes, labels } = stream(OPEN.replace("<g", TEXT + "<g") + LETTERS + `</g></svg>`);
        expect(strokes).toEqual([]);
        expect(labels).toHaveLength(1);
    });

    it("draws letter strokes no label lands on after three more elements, or once the SVG ends", () => {
        const circles = [0, 1, 2].map((i) => `<circle cx="${300 + i * 60}" cy="400" r="20"/>`);
        const { feeds } = stream(OPEN + LETTERS + circles.join(""));
        const at = feeds.findIndex((f) => f.strokes.length > 1);
        expect(feeds[at].strokes.length).toBeGreaterThanOrEqual(7);
        expect(feeds.slice(0, at).flatMap((f) => f.strokes).length).toBe(2);
        expect(stream(OPEN + LETTERS, true).strokes).toHaveLength(7);
        expect(stream(OPEN + LETTERS + `</g></svg>`).strokes).toHaveLength(7);
    });

    it("draws arrowheads, ticks, a checkbox, a cross and hatching beside words the moment each closes", () => {
        const marks = [
            `<path d="M60 186 70 193 60 200"/>`,
            `<path d="M200 190 204 196 212 184"/>`,
            `<rect x="76" y="186" width="14" height="14"/>`,
            `<path d="M220 186 232 200M232 186 220 200"/>`,
            `<path d="M240 186 248 200M246 186 254 200M252 186 260 200M258 186 266 200M264 186 272 200"/>`,
        ];
        const svg = OPEN.replace("<g", TEXT + "<g") + marks.join("") + `</g></svg>`;
        const sketcher = createSketcher({ frame: DRAWING, theme: "light" });
        sketcher.feed(svg.slice(0, svg.indexOf(marks[0])));
        for (const mark of marks) expect(sketcher.feed(mark).strokes.length).toBeGreaterThan(0);
    });
});
