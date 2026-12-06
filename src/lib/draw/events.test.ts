import { describe, expect, it } from "@jest/globals";
import { ADAPTIVE_INK } from "./color.ts";
import { lineEvents, tagName, type SketchEvent } from "./events.ts";
import type { Photo } from "./photo.ts";
import type { Label } from "./plan.ts";
import { createSketcher, type SketchOptions } from "./sketcher.ts";

const FRAME = { x: 0, y: 0, width: 600, height: 600 };

/** The events a sketcher tells while it reads `svg`, in random-sized chunks as the model streams it. */
const eventsOf = (svg: string, options: Partial<SketchOptions> = {}) => {
    const events: SketchEvent[] = [];
    const sketcher = createSketcher({ frame: FRAME, theme: "light", ...options, onEvent: (e) => events.push(e) });
    for (let i = 0, n = 1; i < svg.length; i += n, n = 1 + ((i * 7) % 23)) sketcher.feed(svg.slice(i, i + n));
    return events;
};
const ofKind = <K extends SketchEvent["kind"]>(events: SketchEvent[], kind: K) =>
    events.filter((e): e is Extract<SketchEvent, { kind: K }> => e.kind === kind);

const bytes = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const photoOf = (width: number, height: number, paper: string, at: (x: number, y: number) => string | null): Photo => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...bytes(at(x, y) ?? paper), 255], 4 * (y * width + x));
    return { width, height, data };
};

describe("sketcher events", () => {
    it("tells the canvas, each shape and what it became, each label, and the end of the SVG", () => {
        const events = eventsOf(
            `<svg viewBox="0 0 600 600"><style>.red { fill: #c03030 }</style>` +
                `<path d="M10 10L100 100" stroke="#000" stroke-width="2"/>` +
                `<rect class="red" x="200" y="200" width="200" height="200"/>` +
                `<rect class="red" x="50" y="420" width="200" height="6"/>` +
                `<rect x="300" y="450" width="200" height="100" fill="#d8e4f8"/>` +
                `<text x="20" y="580" font-size="20">Step 1</text></svg>`
        );
        expect(events[0]).toEqual({ kind: "canvas", canvas: { width: 600, height: 600 }, board: { width: 600, height: 600 } });
        const shapes = ofKind(events, "shape");
        expect(shapes.map((s) => s.how)).toEqual([null, "hatch", "solid", "wash"]);
        expect(shapes[0]).toMatchObject({ tag: "path", strokes: 1, pens: [ADAPTIVE_INK] });
        // Hatching, and the outline around it.
        expect(shapes[1].strokes).toBeGreaterThanOrEqual(2);
        const [label] = ofKind(events, "label");
        expect(label).toMatchObject({ text: "Step 1", fit: "kept" });
        expect(label.size).toBeLessThanOrEqual(20);
        expect(ofKind(events, "styles")).toEqual([{ kind: "styles", rules: 1 }]);
        expect(events.at(-1)).toEqual({ kind: "closed", elements: 5 });
    });

    it("tells why shapes and text are left out", () => {
        const events = eventsOf(
            `<svg viewBox="0 0 600 600"><rect width="600" height="600" fill="#203828"/>` +
                `<rect x="10" y="10" width="40" height="40" fill="#203829"/>` +
                `<use href="#never-made"/>` +
                `<text x="900" y="40" font-size="20" fill="#fff">off the page</text></svg>`
        );
        expect(ofKind(events, "shape").map((s) => [s.how, s.strokes])).toEqual([["surface", 0], ["faint", 0]]);
        expect(ofKind(events, "blank")).toEqual([{ kind: "blank", tag: "use" }]);
        expect(ofKind(events, "unlabelled")).toEqual([{ kind: "unlabelled", text: "off the page", how: "outside" }]);
    });

    it("tells strokes drawn again on top, and words written twice in one place", () => {
        const line = `<path d="M10 300H590" stroke="#000" stroke-width="2"/>`;
        const words = `<text x="20" y="100" font-size="20">Hello</text>`;
        const events = eventsOf(`<svg viewBox="0 0 600 600">${line}${line}${words}${words}</svg>`);
        // The second line is told of as a repeat only.
        expect(ofKind(events, "shape")).toHaveLength(1);
        expect(ofKind(events, "repeat")).toEqual([{ kind: "repeat", tag: "path", strokes: 1 }]);
        expect(ofKind(events, "label")).toHaveLength(1);
        expect(ofKind(events, "restated")).toEqual([{ kind: "restated", text: "Hello", how: "twin" }]);
    });

    it("leaves out a long line written again smaller somewhere else, so it doesn't crowd out the words that belong there", () => {
        const events = eventsOf(
            `<svg viewBox="0 0 600 600"><text x="300" y="100" font-size="20">Find the underlying issue</text>` +
                `<text x="40" y="380" font-size="14" transform="translate(0 20)">Find the underlying issue</text>` +
                `<text x="40" y="400" font-size="18">Step 2</text></svg>`
        );
        expect(ofKind(events, "restated")).toEqual([{ kind: "restated", text: "Find the underlying issue", how: "copy" }]);
        expect(ofKind(events, "label").map((l) => l.text)).toEqual(["Find the underlying issue", "Step 2"]);
    });

    it("tells of a line cut where the model ran on with it", () => {
        const curve = "90 20 80 30 72 42 66 56";
        const runOn = Array.from({ length: 16 }, (_, i) => `${62 - 4 * i} 58`).join(" ");
        const events = eventsOf(`<svg viewBox="0 0 100 100"><path d="M${curve} ${runOn}" fill="none" stroke="#000"/></svg>`);
        // The line keeps the point its even steps set out from.
        expect(ofKind(events, "ranOn")).toEqual([{ kind: "ranOn", tag: "path", points: 15 }]);
        expect(ofKind(events, "shape")).toMatchObject([{ tag: "path", strokes: 1 }]);
    });

    it("keeps short labels a picture repeats, and long ones written again as large", () => {
        const events = eventsOf(
            `<svg viewBox="0 0 600 600"><text x="40" y="100" font-size="20">Step 1</text><text x="40" y="300" font-size="12">Step 1</text>` +
                `<text x="300" y="100" font-size="16">: suggested promoting signal</text><text x="300" y="132" font-size="16">: suggested promoting signal</text></svg>`
        );
        expect(ofKind(events, "restated")).toEqual([]);
        expect(ofKind(events, "label")).toHaveLength(4);
    });

    it("tells where the loop guard cut, once", () => {
        const loop = `<svg viewBox="0 0 10 10">` + `<path d="M1 1L5 5" stroke="red"/>`.repeat(12);
        const ruts = ofKind(eventsOf(loop), "rut");
        expect(ruts).toHaveLength(1);
        expect(ruts[0]).toMatchObject({ rut: "repeat", tag: "path" });
        expect(loop.slice(ruts[0].at)).toMatch(/^<path/);
    });

    it("tells what the photo dropped or turned to an outline", () => {
        // Plain paper with a marker line at y = 40 and a box's outline, mapped one to one onto the board.
        const box = (x: number, y: number) => x >= 60 && x <= 160 && y >= 160 && y <= 260 && (Math.abs(x - 60) <= 1 || Math.abs(x - 160) <= 1 || Math.abs(y - 160) <= 1 || Math.abs(y - 260) <= 1);
        const photo = photoOf(400, 300, "#f6f7f8", (x, y) => ((x >= 40 && x <= 360 && Math.abs(y - 40) <= 1) || box(x, y) ? "#2b2d33" : null));
        const events = eventsOf(
            `<svg viewBox="0 0 400 300"><path d="M40 40H360" stroke="#2054b4" stroke-width="2"/>` +
                `<path d="M40 140H360" stroke="#333" stroke-width="2"/>` +
                `<rect x="60" y="160" width="100" height="100" fill="#2b2d33"/></svg>`,
            { frame: { x: 0, y: 0, width: 400, height: 300 }, photo }
        );
        expect(ofKind(events, "photo")).toEqual([
            { kind: "photo", tag: "path", verdict: "dropped" },
            { kind: "photo", tag: "rect", verdict: "outline" },
        ]);
        // The model's blue over the photo's black marker takes the photo's pen.
        expect(ofKind(events, "shape")[0]).toMatchObject({ pens: [ADAPTIVE_INK] });
    });

    it("draws the same with or without a listener", () => {
        const svg =
            `<svg viewBox="0 0 600 600"><rect x="200" y="200" width="200" height="200" fill="#c03030"/>` +
            `<path d="M10 10L100 100" stroke="#000"/><text x="20" y="580" font-size="20">Step 1</text></svg>`;
        const quiet = createSketcher({ frame: FRAME, theme: "light" }).feed(svg);
        const told = createSketcher({ frame: FRAME, theme: "light", onEvent: () => {} }).feed(svg);
        expect(told).toEqual(quiet);
    });
});

describe("event builders", () => {
    const label = (over: Partial<Label> = {}): Label => ({
        x: 0,
        y: 0,
        width: 50,
        text: "words",
        fontSize: 10,
        color: ADAPTIVE_INK,
        modelColor: ADAPTIVE_INK,
        opacity: 1,
        align: "left",
        ...over,
    });

    it("tells how each line of a text fit in, and which restate earlier words", () => {
        const lines = [label({ text: "a" }), label({ text: "b" }), label({ text: "c" }), label({ text: "d" })];
        const placed = [label({ text: "a" }), label({ text: "b", x: 4 }), label({ text: "d", fontSize: 8 })];
        expect(lineEvents(lines, lines, [true, true, false, true], placed, false)).toEqual([
            { kind: "label", text: "a", size: 10, fit: "kept" },
            { kind: "label", text: "b", size: 10, fit: "moved" },
            { kind: "restated", text: "c", how: "over" },
            { kind: "label", text: "d", size: 8, fit: "shrunk" },
        ]);
        expect(lineEvents([lines[0]], [lines[0]], [true], [lines[0]], true)[0]).toMatchObject({ fit: "paragraph" });
    });

    it("reads an element's name from its opening tag, and nothing else", () => {
        expect(tagName(`<path d="M1 1"/>`)).toBe("path");
        expect(tagName(`<  use href="#a">`)).toBe("use");
        expect(tagName(`not a tag`)).toBeNull();
        expect(tagName(`<${"x".repeat(40)}>`)).toBeNull();
        expect(tagName(null)).toBeNull();
    });
});
