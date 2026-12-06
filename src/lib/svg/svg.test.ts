import { describe, expect, it } from "@jest/globals";
import { parseColor, toHex } from "./color.ts";
import { createSvgStream, textLines, type SvgNode } from "./document.ts";
import { flatten, parsePath } from "./path.ts";
import { createSceneReader, gradientAverage, type ShapePrimitive } from "./scene.ts";
import { outlineOf } from "./shapes.ts";
import { cascade, DEFAULT_STYLE, paints } from "./style.ts";
import { apply, fitViewBox, IDENTITY, parseTransform } from "./transform.ts";
import { createXmlTokenizer } from "./xml.ts";

/** The words of a `<text>`, one string per line, at the default font size. */
const textContent = (node: SvgNode) => textLines(node, () => 16).map((l) => l.text).join(" | ");

/** Feeds `text` one character at a time, collecting every event. */
const tokenizeByChar = (text: string) => {
    const t = createXmlTokenizer();
    return [...text].flatMap((ch) => t.feed(ch));
};

describe("xml tokenizer", () => {
    it("reports each tag once, only when complete, however the text is split", () => {
        const svg = `<svg viewBox="0 0 10 10"><!-- hi --><path d="M0 0L5 5" fill='red'/><text x="1">a &amp; b<tspan>c</tspan></text></svg>`;
        const whole = createXmlTokenizer().feed(svg);
        expect(tokenizeByChar(svg)).toEqual(whole);
        expect(whole.map((e) => e.kind)).toEqual(["open", "open", "open", "text", "open", "text", "close", "close", "close"]);
        expect(whole[1]).toMatchObject({ kind: "open", name: "path", selfClosing: true, attrs: { d: "M0 0L5 5", fill: "red" } });
        expect(whole[3]).toEqual({ kind: "text", text: "a & b" });
    });

    it("keeps a '>' inside a quoted attribute in the tag", () => {
        const [open] = createXmlTokenizer().feed(`<text data-ocr="a>b">`);
        expect(open).toMatchObject({ kind: "open", attrs: { "data-ocr": "a>b" } });
    });

    it("holds back an unfinished tag", () => {
        const t = createXmlTokenizer();
        expect(t.feed(`<path d="M0 0`)).toEqual([]);
        expect(t.pending()).toBe(`<path d="M0 0`);
        expect(t.feed(` L1 1"/>`)).toHaveLength(1);
    });

    it("survives a stray quote, as a model sometimes writes", () => {
        const svg = `<svg><mask id="m" maskurl(#f)"></mask><path d="M0 0L1 1"/><rect fill="red width="2"/><circle r="1"/></svg>`;
        const opens = createXmlTokenizer()
            .feed(svg)
            .filter((e) => e.kind === "open")
            .map((e) => (e.kind === "open" ? e.name : ""));
        expect(opens).toEqual(["svg", "mask", "path", "rect", "circle"]);
        expect(tokenizeByChar(svg)).toEqual(createXmlTokenizer().feed(svg));
    });
});

describe("path data", () => {
    it("reads relative commands, implicit linetos and closepath", () => {
        const [sub] = parsePath("m10 10 5 0 0 5z");
        expect(sub.start).toEqual([10, 10]);
        expect(sub.segments.map((s) => s.to)).toEqual([
            [15, 10],
            [15, 15],
        ]);
        expect(sub.closed).toBe(true);
    });

    it("reads arc flags written without separators", () => {
        const [sub] = parsePath("M0 0a10 10 0 0110 10");
        const end = sub.segments.at(-1)!.to;
        expect(end[0]).toBeCloseTo(10);
        expect(end[1]).toBeCloseTo(10);
        expect(sub.segments.every((s) => s.kind === "C")).toBe(true);
    });

    it("keeps what came before a syntax error", () => {
        const subs = parsePath("M0 0 L10 0 L10 x 20 20");
        expect(subs[0].segments).toHaveLength(1);
    });

    it("flattens a circle within tolerance", () => {
        const [ring] = flatten(outlineOf("circle", { cx: "0", cy: "0", r: "100" }), 0.25);
        expect(ring.closed).toBe(true);
        for (const [x, y] of ring.points) expect(Math.abs(Math.hypot(x, y) - 100)).toBeLessThan(0.3);
    });

    it("rounds rect corners and drops empty rects", () => {
        expect(outlineOf("rect", { width: "0", height: "10" })).toEqual([]);
        const [rounded] = outlineOf("rect", { width: "20", height: "10", rx: "4" });
        expect(rounded.segments.some((s) => s.kind === "C")).toBe(true);
    });
});

describe("transforms and colours", () => {
    it("composes transform lists left to right", () => {
        const m = parseTransform("translate(10 0) scale(2)");
        expect(apply(m, [1, 1])).toEqual([12, 2]);
        expect(parseTransform("bogus(1)")).toEqual(IDENTITY);
    });

    it("fits a viewBox centred, keeping its aspect", () => {
        const m = fitViewBox({ x: 0, y: 0, width: 200, height: 100 }, { x: 0, y: 0, width: 100, height: 100 });
        expect(apply(m, [0, 0])).toEqual([0, 25]);
        expect(apply(m, [200, 100])).toEqual([100, 75]);
    });

    it("parses CSS colour forms", () => {
        expect(parseColor("#abc")).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc, a: 1 });
        expect(parseColor("rgb(255 0 0 / 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 0.5 });
        expect(toHex(parseColor("hsl(120, 100%, 25%)")!)).toBe("#008000");
        expect(toHex(parseColor("rebeccapurple")!)).toBe("#663399");
        expect(parseColor("url(#x)")).toBeNull();
    });

    it("inherits paint and multiplies opacity", () => {
        const group = cascade(DEFAULT_STYLE, { fill: "red", opacity: "0.5" });
        const child = cascade(group, { style: "opacity: .5; stroke: blue" });
        expect(child.fill).toEqual({ kind: "color", color: { r: 255, g: 0, b: 0, a: 1 } });
        expect(child.opacity).toBeCloseTo(0.25);
        expect(child.stroke.kind).toBe("color");
    });

    it("tells a shape that paints nothing from one with a fill or a stroke that shows", () => {
        const bare = cascade(DEFAULT_STYLE, { fill: "none" });
        expect(paints(bare)).toBe(false);
        expect(paints(cascade(bare, { stroke: "none" }))).toBe(false);
        expect(paints(cascade(bare, { stroke: "#333", "stroke-width": "0" }))).toBe(false);
        expect(paints(cascade(DEFAULT_STYLE, { opacity: "0" }))).toBe(false);
        expect(paints(cascade(DEFAULT_STYLE, { display: "none" }))).toBe(false);
        expect(paints(DEFAULT_STYLE)).toBe(true);
        expect(paints(cascade(bare, { stroke: "#333" }))).toBe(true);
        expect(paints(cascade(bare, { style: "fill: url(#paper)" }))).toBe(true);
    });
});

describe("streaming document", () => {
    const SVG = `<svg viewBox="0 0 100 100">
        <defs>
            <linearGradient id="g"><stop stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>
            <path id="dot" d="M0 0h4v4h-4z"/>
        </defs>
        <g transform="translate(10 10)" fill="url(#g)">
            <rect width="10" height="10"/>
            <use href="#dot" x="20" y="0"/>
        </g>
        <text x="50" y="90" data-ocr="H₂O">H<tspan>2</tspan>O</text>
    </svg>`;

    it("reports drawables as they complete, never what sits in defs", () => {
        const stream = createSvgStream();
        const names = [...SVG].flatMap((ch) => stream.feed(ch)).map((n) => n.name);
        expect(names).toEqual(["rect", "use", "text"]);
        expect(stream.finished()).toBe(true);
    });

    it("prefers the model's OCR text, and keeps tspans in order without it", () => {
        const stream = createSvgStream();
        const [withOcr] = stream.feed(SVG).filter((n) => n.name === "text");
        expect(textContent(withOcr)).toBe("H₂O");
        const plain = createSvgStream().feed(`<svg><text>H<tspan>2</tspan>O</text></svg>`)[0];
        expect(textContent(plain)).toBe("H2O");
    });

    it("writes the text's own words where the model's OCR stops short of them", () => {
        const text = (svg: string) => textContent(createSvgStream().feed(`<svg>${svg}</svg>`)[0]);
        // A bare quote inside the reading ends the attribute early, at "How to Create ".
        expect(text(`<text x="263" y="234" data-ocr="How to Create "10X" transform="rotate(-1)">How to Create "10X"</text>`)).toBe('How to Create "10X"');
        // A reading that mends the words, or has more of them, still wins.
        expect(text(`<text x="0" y="20" data-ocr="System design"><tspan>System</tspan><tspan>design</tspan></text>`)).toBe("System design");
        expect(text(`<text x="0" y="20" data-ocr="APPLE">APPL</text>`)).toBe("APPLE");
    });

    it("keeps only the words of a text the model wrote its tag's attributes into", () => {
        const text = (inner: string) => textContent(createSvgStream().feed(`<svg><text x="0" y="20">${inner}</text></svg>`)[0]);
        // The tag closed too soon, so its last attributes and their ">" land in the words.
        expect(text(`"Do you want to" textLength="62" lengthAdjust="spacingAndGlyphs">"Do you want"`)).toBe("Do you want");
        // Speech, comparisons, arrows, code written out on purpose and CAD notes stay as written.
        const lookAlikes = [`He said "stop" &gt; go`, `x &gt; y`, `"A &gt; B"`, `&lt;div class="box"&gt;Hi&lt;/div&gt;`, `L="200 mm" &gt; max`, `R="5" TYP.`];
        for (const words of lookAlikes) {
            const plain = words.replace(/&gt;/g, ">").replace(/&lt;/g, "<");
            expect(text(words)).toBe(plain);
        }
    });

    it("writes raised and lowered text as superscripts and subscripts", () => {
        const text = (inner: string) => textContent(createSvgStream().feed(`<svg><text x="0" y="20">${inner}</text></svg>`)[0]);
        expect(text(`ax<tspan dy="-11" font-size="22">2</tspan><tspan dy="11"> + bx + c = 0</tspan>`)).toBe("ax² + bx + c = 0");
        expect(text(`H<tspan baseline-shift="sub">2</tspan>O`)).toBe("H₂O");
        expect(text(`φ47<tspan baseline-shift="sub" font-size="10">H7</tspan>`)).toBe("φ47H7");
        expect(text(`10<tspan style="baseline-shift: super; font-size: 8px">-3</tspan> m`)).toBe("10⁻³ m");
        // Set by its own y, a little above the line.
        expect(text(`x<tspan y="14" font-size="10">2</tspan> + 1`)).toBe("x² + 1");
        // A slip of the pen is neither.
        expect(text(`Total <tspan y="21" font-size="16">2024</tspan>`)).toBe("Total 2024");
        expect(text(`Total<tspan x="60" y="22" font-size="16">2024</tspan>`)).toBe("Total 2024");
    });

    it("splits a wrapped note into its lines, each with its own words and baseline", () => {
        const lines = (svg: string) => textLines(createSvgStream().feed(`<svg>${svg}</svg>`)[0], () => 15);
        // The OCR text runs the lines together; each line keeps its tspan's words.
        const note = lines(
            `<text x="47" y="440" data-ocr="Considerably different in scope and detail">\n` +
                `<tspan x="47" y="440">Considerably different in</tspan>\n<tspan x="49" y="457">scope and detail</tspan>\n</text>`
        );
        expect(note).toEqual([
            { text: "Considerably different in", x: 47, y: 440, fontSize: 15 },
            { text: "scope and detail", x: 49, y: 457, fontSize: 15 },
        ]);
        // A line moved down an em with dy, back to its x.
        const moved = lines(`<text x="10" y="20">first line<tspan x="10" dy="1.2em">second</tspan></text>`);
        expect(moved.map((l) => [l.text, l.x, l.y])).toEqual([
            ["first line", 10, 20],
            ["second", 10, 38],
        ]);
        // Raised and lowered text inside each line stays on its line.
        const formulas = lines(
            `<text><tspan x="0" y="20">E = mc<tspan dy="-6" font-size="10">2</tspan></tspan>` +
                `<tspan x="0" y="40">H<tspan dy="4" font-size="10">2</tspan><tspan dy="-4">O is water</tspan></tspan></text>`
        );
        expect(formulas.map((l) => [l.text, l.y])).toEqual([
            ["E = mc²", 20],
            ["H₂O is water", 40],
        ]);
        // A tspan moved along the same baseline is part of the line.
        expect(lines(`<text x="0" y="20">Total<tspan x="60">12</tspan></text>`).map((l) => l.text)).toEqual(["Total 12"]);
        // One line keeps the model's OCR text, and the text's textLength.
        expect(lines(`<text x="5" y="9" textLength="40" data-ocr="H₂O">H<tspan>2</tspan>O</text>`)).toEqual([{ text: "H₂O", x: 5, y: 9, fontSize: 15, textLength: 40 }]);
    });

    it("places each line of a wrapped note at its own baseline on the board", () => {
        const stream = createSvgStream();
        const [node] = stream.feed(
            `<svg viewBox="0 0 100 100"><g font-size="10" transform="scale(2)"><text x="5" y="20" data-ocr="one two">` +
                `<tspan x="5" y="20">one</tspan><tspan x="5" y="32" font-size="8">two</tspan></text></g></svg>`
        );
        const reader = createSceneReader({ byId: stream.byId, rootMatrix: IDENTITY, tolerance: 0.5 });
        const lines = reader.primitivesOf(node).map((p) => (p.kind === "text" ? [p.text, p.x, p.y, p.fontSize] : []));
        // Each line takes the size its own tspan sets.
        expect(lines).toEqual([
            ["one", 10, 40, 20],
            ["two", 10, 64, 16],
        ]);
    });

    it("writes a CAD drawing's symbol codes as the symbols", () => {
        const text = (inner: string) => textContent(createSvgStream().feed(`<svg><text x="0" y="20">${inner}</text></svg>`)[0]);
        expect(text(`4-&lt;MOD-DIAM&gt;14`)).toBe("4-⌀14");
        expect(text(`&lt;MOD-DIAM&gt; 4.20 &lt;HOLE-DEPTH&gt; 12`)).toBe("⌀ 4.20 ↧ 12");
        // Other words in angle brackets stay as written.
        expect(text(`&lt;NOTE-A&gt; see sheet 2`)).toBe("<NOTE-A> see sheet 2");
    });

    it("places shapes on the board with their group's transform and gradient", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(SVG);
        const reader = createSceneReader({
            byId: (id) => stream.byId(id),
            rootMatrix: fitViewBox({ x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 200, height: 200 }),
            tolerance: 0.5,
        });
        const [rect] = reader.primitivesOf(nodes[0]) as ShapePrimitive[];
        expect(rect.outline[0].points[0]).toEqual([20, 20]);
        expect(rect.fill?.color).toBe("#808080");
        const [dot] = reader.primitivesOf(nodes[1]) as ShapePrimitive[];
        expect(dot.outline[0].points[0]).toEqual([60, 20]);
        expect(gradientAverage(stream.byId("g")!, stream.byId)).toMatchObject({ r: 127.5, g: 127.5, b: 127.5 });
    });

    it("reads a pattern over a backdrop as its colour, and lines alone as a light tint", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(`<svg viewBox="0 0 100 100"><defs>
            <pattern id="ink" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="20" height="20" fill="#9b4d40"/><path d="M1 4h9" stroke="#b38c64"/></pattern>
            <pattern id="ruled" width="100" height="10" patternUnits="userSpaceOnUse"><path d="M0 10H100" fill="none" stroke="#a8c4d1" opacity=".4"/></pattern>
            </defs><rect width="50" height="50" fill="url(#ink)"/><rect width="50" height="50" fill="url(#ruled)"/></svg>`);
        const reader = createSceneReader({ byId: (id) => stream.byId(id), rootMatrix: IDENTITY, tolerance: 0.5 });
        const [solid, lines] = nodes.map((n) => (reader.primitivesOf(n) as ShapePrimitive[])[0].fill);
        expect(solid).toEqual({ color: "#9b4d40", alpha: 1 });
        expect(lines?.color).toBe("#a8c4d1");
        expect(lines?.alpha).toBeLessThan(0.5);
        expect(lines?.hatch).toBeUndefined();
    });
    it("draws in ink a line given a pen's width but no colour, as the model meant", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(
            `<svg viewBox="0 0 100 100"><defs><g id="arrow"><path d="M0 0H9"/></g></defs>` +
                `<g fill="none" stroke-linecap="round" stroke-width="2"><path d="M10 10H90"/><use href="#arrow" x="5"/></g>` +
                `<line x1="0" y1="50" x2="90" y2="50" stroke-dasharray="4 2"/></svg>`
        );
        const reader = createSceneReader({ byId: stream.byId, rootMatrix: IDENTITY, tolerance: 0.5 });
        const shapes = nodes.flatMap((n) => reader.primitivesOf(n) as ShapePrimitive[]);
        expect(shapes).toHaveLength(3);
        for (const shape of shapes) expect(shape).toMatchObject({ fill: null, uncoloured: true, stroke: { paint: { color: "#000000", alpha: 1 } } });
        expect(shapes[0].stroke?.width).toBe(2);
    });
    it("leaves alone what is painted, or told to draw no line, or hidden", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(
            `<svg viewBox="0 0 100 100"><g stroke-width="3"><path d="M0 0H9V9Z"/></g>` +
                `<g fill="none" stroke="none" stroke-width="2"><path d="M10 10H90"/></g>` +
                `<g fill="none" stroke-width="2" opacity="0"><path d="M10 20H90"/></g>` +
                `<g stroke="#e33"><path fill="none" stroke-width="2" d="M10 30H90"/></g>` +
                `<path fill="none" d="M10 40H90"/></svg>`
        );
        const reader = createSceneReader({ byId: stream.byId, rootMatrix: IDENTITY, tolerance: 0.5 });
        expect(nodes).toHaveLength(5);
        const [filled, none, hidden, red, bare] = nodes.map((n) => reader.primitivesOf(n) as ShapePrimitive[]);
        expect(filled[0]).toMatchObject({ fill: { color: "#000000" }, stroke: null });
        expect(filled[0].uncoloured).toBeUndefined();
        expect([none, hidden, bare]).toEqual([[], [], []]);
        expect(red[0].stroke?.paint.color).toBe("#ee3333");
        expect(red[0].uncoloured).toBeUndefined();
    });
    it("reads a pattern of parallel lines as hatching, at its slant and spacing", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(`<svg viewBox="0 0 100 100"><defs>
            <pattern id="turned" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V8" stroke="#123456" opacity=".5"/></pattern>
            <pattern id="slant" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M-1 1 1-1M0 8 8 0M7 9 9 7" stroke="#222"/></pattern>
            </defs><rect width="50" height="50" fill="url(#turned)"/><rect width="50" height="50" fill="url(#slant)" transform="scale(2)"/></svg>`);
        const reader = createSceneReader({ byId: (id) => stream.byId(id), rootMatrix: IDENTITY, tolerance: 0.5 });
        const [turned, slant] = nodes.map((n) => (reader.primitivesOf(n) as ShapePrimitive[])[0].fill);
        expect(turned).toMatchObject({ color: "#123456", alpha: 0.5 });
        expect(turned?.hatch?.angle).toBeCloseTo(135);
        expect(turned?.hatch?.spacing).toBeCloseTo(8);
        // Only the long middle line lies in the tile: rows 8/√2 apart, twice that once the rect is scaled.
        expect(slant).toMatchObject({ color: "#222222", alpha: 1 });
        expect(slant?.hatch?.angle).toBeCloseTo(-45);
        expect(slant?.hatch?.spacing).toBeCloseTo((2 * 8) / Math.SQRT2);
    });
    it("keeps other patterns a tint: grain, dots, a grid, a backdrop, a tile sized by the shape", () => {
        const stream = createSvgStream();
        const patterns = [
            `<pattern id="p0" width="9" height="9" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#777"/></pattern>`,
            `<pattern id="p1" width="9" height="9" patternUnits="userSpaceOnUse"><path d="M0 0H9M0 0V9" stroke="#777"/></pattern>`,
            `<pattern id="p2" width="9" height="9" patternUnits="userSpaceOnUse"><rect width="9" height="9" fill="#53652a"/><path d="M2 0V9" stroke="#86914a"/></pattern>`,
            `<pattern id="p3" width=".1" height=".1"><path d="M0 0V1" stroke="#777"/></pattern>`,
        ];
        const nodes = stream.feed(`<svg viewBox="0 0 100 100"><defs>${patterns.join("")}</defs>${patterns.map((_, i) => `<rect width="50" height="50" fill="url(#p${i})"/>`).join("")}</svg>`);
        const reader = createSceneReader({ byId: (id) => stream.byId(id), rootMatrix: IDENTITY, tolerance: 0.5 });
        const fills = nodes.map((n) => (reader.primitivesOf(n) as ShapePrimitive[])[0].fill);
        expect(fills.map((f) => f?.hatch)).toEqual([undefined, undefined, undefined, undefined]);
        expect(fills[2]).toEqual({ color: "#53652a", alpha: 1 });
        expect(fills[1]?.alpha).toBeLessThan(0.5);
    });
    it("places a marker's shapes at the line's end, marked as a marker's", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(
            `<svg viewBox="0 0 100 100"><defs><marker id="head" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="userSpaceOnUse">` +
                `<path d="M1 1 8 5 1 9" fill="none" stroke="#6c8cbd"/></marker></defs><path d="M10 50H90" fill="none" stroke="#6c8cbd" marker-end="url(#head)"/></svg>`
        );
        const reader = createSceneReader({ byId: stream.byId, rules: stream.rules, rootMatrix: IDENTITY, tolerance: 0.5 });
        const [line, head] = reader.primitivesOf(nodes[0]) as ShapePrimitive[];
        expect(line.marker).toBeUndefined();
        expect(head.marker).toBe(true);
        expect(head.outline[0].points[1]).toEqual([90, 50]);
    });

    it("applies <style> rules: over attributes, under the style attribute", () => {
        const stream = createSvgStream();
        const nodes = stream.feed(
            `<svg viewBox="0 0 10 10"><defs><style><![CDATA[ /* ink */ .ink, g.x { fill: none; stroke: #050504 } #red { stroke: red } ]]></style></defs>` +
                `<g class="ink"><path d="M0 0L5 5L9 0"/></g><path class="ink" fill="blue" d="M0 0L5 5"/>` +
                `<path id="red" class="ink" d="M0 0L1 1"/><path class="ink" style="fill: green" d="M0 0L5 5L9 0"/></svg>`
        );
        const reader = createSceneReader({ byId: stream.byId, rules: stream.rules, rootMatrix: IDENTITY, tolerance: 0.5 });
        const [grouped, classed, red, inline] = nodes.map((n) => reader.primitivesOf(n)[0] as ShapePrimitive);
        expect(grouped.fill).toBeNull();
        expect(grouped.stroke?.paint.color).toBe("#050504");
        expect(classed.fill).toBeNull();
        expect(red.stroke?.paint.color).toBe("#ff0000");
        expect(inline.fill?.color).toBe("#008000");
    });
});
