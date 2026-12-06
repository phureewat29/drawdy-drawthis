import { describe, expect, it } from "@jest/globals";
import type { Dash, ShapePrimitive } from "../svg/scene.ts";
import { ADAPTIVE_INK, labOf, toLinear } from "./color.ts";
import type { Point } from "./geometry.ts";
import { createPhotoInk, photoPen, readInk, type Photo } from "./photo.ts";
import type { Stroke } from "./plan.ts";
import { createSketcher } from "./sketcher.ts";

const bytes = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hexOf = (rgb: number[]) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
/** `t` of the way from colour `a` to colour `b`, as a marker blends into the board at its edge. */
const mix = (a: string, b: string, t: number) => hexOf(bytes(a).map((c, k) => c + (bytes(b)[k] - c) * t));

/** `n` pixels of `hex` as linear sRGB triples, each channel off by up to `noise` bytes in a fixed pattern, like grain. */
const pixels = (hex: string, n: number, noise = 4): number[] =>
    Array.from({ length: n }, (_, i) =>
        bytes(hex).map((c, k) => toLinear(Math.min(255, Math.max(0, c + ((i * 7 + k * 3) % (2 * noise + 1)) - noise))))
    ).flat();

/** A line's footprint: mostly board, with the marker's core and its blended edges. */
const footprint = (ink: string, board: string) => [...pixels(board, 200), ...pixels(ink, 60), ...pixels(mix(ink, board, 0.5), 40)];

const hue = (color: string) => {
    const lab = labOf(color)!;
    return Math.atan2(lab.b, lab.a);
};
const chroma = (color: string) => {
    const lab = labOf(color)!;
    return Math.hypot(lab.a, lab.b);
};
const paint = (color: string) => ({ color, alpha: 1 });

/** A dim, bluish whiteboard and a dim, yellowish one, as phone photos show them. */
const BLUISH = "#b9c3d1";
const YELLOWISH = "#c9bf9f";

describe("reading ink from the photo", () => {
    it("reads black marker on a tinted whiteboard as black, and draws it in adaptive ink over the model's colour", () => {
        const reading = readInk(footprint("#2a2c33", BLUISH), pixels(BLUISH, 100), "#2054b4");
        expect(reading).toMatchObject({ neutral: true, onPaper: true });
        expect(reading!.strength).toBeGreaterThan(0.5);
        expect(photoPen(reading, paint("#2054b4"), "dark")).toEqual({ color: ADAPTIVE_INK, alpha: reading!.strength });
        // Where the model already chose grey, its shade of grey stays.
        expect(photoPen(reading, paint("#444444"), "dark")).toBeNull();
    });

    it("reads a coloured marker's own hue through the board's tint", () => {
        for (const [ink, board] of [
            ["#b8322e", YELLOWISH],
            ["#2a55c0", YELLOWISH],
            ["#2f8f4e", BLUISH],
        ]) {
            const reading = readInk(footprint(ink, board), pixels(board, 100), "#777777");
            expect(reading?.neutral).toBe(false);
            expect(Math.abs(hue(reading!.color) - hue(ink))).toBeLessThan(0.4);
            const pen = photoPen(reading, paint("#777777"), "dark")!;
            expect(chroma(pen.color)).toBeGreaterThan(0.06);
            expect(pen.alpha).toBe(1);
        }
    });

    it("still reads a faded marker as the same colour", () => {
        const faded = mix("#2a55c0", "#ffffff", 0.55);
        const reading = readInk(footprint(faded, "#f4f5f7"), pixels("#f4f5f7", 100), "#555555");
        expect(reading?.neutral).toBe(false);
        expect(Math.abs(hue(reading!.color) - hue("#2a55c0"))).toBeLessThan(0.4);
    });

    it("says nothing where no ink stands out, or the background is busy", () => {
        expect(readInk(pixels(BLUISH, 300), pixels(BLUISH, 100), "#2054b4")).toBeNull();
        expect(photoPen(null, paint("#2054b4"), "dark")).toBeNull();
        const busy = [...pixels("#111111", 50), ...pixels("#ffffff", 50)];
        expect(readInk(footprint("#b8322e", "#ffffff"), busy, "#777777")).toBeNull();
    });

    it("lets the model's colour decide between two inks, and keeps it when it can't", () => {
        const both = [...pixels("#ffffff", 200), ...pixels("#c0302c", 50), ...pixels("#2e8b4a", 50)];
        const white = pixels("#ffffff", 100);
        expect(readInk(both, white, "#777777")).toBeNull();
        const red = readInk(both, white, "#d04040");
        expect(red?.neutral).toBe(false);
        expect(Math.abs(hue(red!.color) - hue("#c0302c"))).toBeLessThan(0.4);
    });

    it("leaves a muted colour alone on grey ink, and dark ink on a coloured area", () => {
        const onPaper = readInk(footprint("#2b2b2b", "#ffffff"), pixels("#ffffff", 100), "#a59b7d");
        expect(onPaper?.neutral).toBe(true);
        expect(photoPen(onPaper, paint("#a59b7d"), "dark")).toBeNull();
        // Black writing on a yellow sticky note: the note's colour at its edges is not the ink's.
        for (const model of ["#2054b4", "#222222"]) {
            const onNote = readInk(footprint("#222222", "#f2d04a"), pixels("#f2d04a", 100), model);
            expect(onNote).toMatchObject({ neutral: true, onPaper: false });
            expect(photoPen(onNote, paint(model), "dark")).toBeNull();
        }
    });

    it("takes the colour of thin writing the photo washes out to grey, where the model guessed grey", () => {
        const white = pixels("#fbfbfb", 100);
        const washed = readInk([...pixels("#fbfbfb", 200), ...pixels("#2e8082", 50), ...pixels("#b4b8b8", 40)], white, "#555555");
        expect(washed?.neutral).toBe(false);
        expect(Math.abs(hue(washed!.color) - hue("#2e8082"))).toBeLessThan(0.4);
        // Grey as strong as the colour beside it is grey ink: the guess stands.
        const grey = readInk([...pixels("#fbfbfb", 200), ...pixels("#3a3a3a", 60), ...pixels("#2e8082", 40)], white, "#555555");
        expect(grey?.neutral).toBe(true);
    });
});

/** A `width` × `height` photo of `board`, with ink wherever `at` says. */
const photoOf = (width: number, height: number, board: string, at: (x: number, y: number) => string | null): Photo => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b] = bytes(at(x, y) ?? board);
            data.set([r, g, b, 255], 4 * (y * width + x));
        }
    }
    return { width, height, data };
};

describe("drawing with the photo's colours", () => {
    // A red line across at y = 30, a grey one at y = 70, and dark letters at the label's place.
    const photo = photoOf(200, 100, BLUISH, (x, y) =>
        x >= 20 && x <= 180 && Math.abs(y - 30) <= 1 ? "#b8322e"
        : x >= 20 && x <= 180 && Math.abs(y - 70) <= 1 ? "#5a5d63"
        : y >= 83 && y <= 90 && [22, 23, 27, 28].includes(x) ? "#26272b"
        : null
    );
    const SVG = `<svg viewBox="0 0 200 100"><path d="M20 30H180" stroke="#777" stroke-width="2"/><path d="M20 70H180" stroke="#777" stroke-width="2"/><text x="20" y="90" font-size="10" fill="#2054b4">ok</text></svg>`;
    // The 200 × 100 canvas fills the frame's width: y = 150 to 450 on the board.
    const FRAME = { x: 0, y: 0, width: 600, height: 600 };
    const along = (strokes: Stroke[], y: number) => strokes.filter((s) => s.points.every((p) => Math.abs(p[1] - (150 + 3 * y)) < 6));

    it("draws the photo's marker colours where it shows them, and the model's elsewhere", () => {
        const { strokes, labels } = createSketcher({ frame: FRAME, theme: "dark", photo }).feed(SVG);
        expect(along(strokes, 30).length).toBeGreaterThan(0);
        for (const stroke of along(strokes, 30)) expect(Math.abs(hue(stroke.color) - hue("#b8322e"))).toBeLessThan(0.4);
        expect(along(strokes, 70).length).toBeGreaterThan(0);
        expect(along(strokes, 70).every((s) => s.color === ADAPTIVE_INK)).toBe(true);
        expect(labels[0].color).toBe(ADAPTIVE_INK);
    });

    it("draws the model's colours without a photo", () => {
        const { strokes, labels } = createSketcher({ frame: FRAME, theme: "dark" }).feed(SVG);
        expect(along(strokes, 30).every((s) => s.color === ADAPTIVE_INK)).toBe(true);
        expect(labels[0].color).not.toBe(ADAPTIVE_INK);
    });

    it("keeps a paragraph's lines together where the photo finds ink under one line but not the next", () => {
        // Dark writing under the first line only, which takes adaptive ink; the next keeps the model's blue.
        const page = photoOf(200, 100, BLUISH, (x, y) => (y >= 32 && y <= 37 && x >= 22 && x <= 96 && x % 4 < 2 ? "#26272b" : null));
        // Lines 0.92 em apart, closer than the board's letters need, each its own text.
        const svg = `<svg viewBox="0 0 200 100"><g font-size="10" fill="#2054b4"><text x="20" y="40">first line of it</text><text x="20" y="49.2">and the next</text></g></svg>`;
        const [first, second] = createSketcher({ frame: FRAME, theme: "dark", photo: page }).feed(svg).labels;
        expect(first.color).toBe(ADAPTIVE_INK);
        expect(second.color).not.toBe(ADAPTIVE_INK);
        expect(second.y - first.y).toBeCloseTo(3 * 9.2, 5);
        expect(second.fontSize).toBe(first.fontSize);
    });

    it("leaves out a line the photo has no ink along, and draws it without a photo", () => {
        const made = SVG.replace("</svg>", `<path d="M20 50H180" fill="none" stroke="#777" stroke-width="2"/></svg>`);
        expect(along(createSketcher({ frame: FRAME, theme: "dark", photo }).feed(made).strokes, 50)).toHaveLength(0);
        expect(along(createSketcher({ frame: FRAME, theme: "dark" }).feed(made).strokes, 50).length).toBeGreaterThan(0);
    });
});

describe("checking the drawing against the photo", () => {
    // Plain paper, 400 × 300, mapped one to one onto the board.
    const PAPER = "#f6f7f8";
    const DRAWING = { x: 0, y: 0, width: 400, height: 300 };
    const across = (x: number, y: number, at: number) => x >= 40 && x <= 360 && Math.abs(y - at) <= 1;
    const photo = photoOf(400, 300, PAPER, (x, y) =>
        // A marker line at y = 40, a dashed one at y = 80, a faint one at y = 120; nothing at y = 140.
        across(x, y, 40) ? "#2b2d33"
        : across(x, y, 80) && (x - 40) % 14 < 8 ? "#2b2d33"
        : across(x, y, 120) ? "#c4c8ce"
        // A box with no right side.
        : x >= 60 && x <= 160 && y >= 160 && y <= 260 && (Math.abs(x - 60) <= 1 || Math.abs(y - 160) <= 1 || Math.abs(y - 260) <= 1) ? "#2b2d33"
        // A solid square, and a square's outline.
        : x >= 220 && x <= 260 && y >= 160 && y <= 200 ? "#2b2d33"
        : x >= 300 && x <= 360 && y >= 160 && y <= 220 && (Math.abs(x - 300) <= 1 || Math.abs(x - 360) <= 1 || Math.abs(y - 160) <= 1 || Math.abs(y - 220) <= 1) ? "#c0302c"
        : null
    );
    const ink = createPhotoInk(photo, DRAWING);
    const shape = (points: Point[], { closed = false, color = "#333333", dash = "solid" as Dash, fill = null as string | null } = {}): ShapePrimitive => ({
        kind: "shape",
        outline: [{ points, closed }],
        fill: fill ? paint(fill) : null,
        fillRule: "nonzero",
        stroke: fill ? null : { paint: paint(color), width: 2, dash },
    });
    const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
    ];

    it("drops a line the photo has no ink along, and keeps real, dashed and faint ones", () => {
        expect(ink.check(shape([[40, 141], [360, 139]]), "#ffffff")).toBeNull();
        // The model's lines sit a little off the photo's.
        for (const kept of [shape([[42, 42], [358, 39]]), shape([[40, 80], [360, 80]], { dash: "dashed" }), shape([[40, 118], [360, 121]], { color: "#777777" })]) {
            expect(ink.check(kept, "#ffffff")).toBe(kept);
        }
    });

    it("keeps the sides of a box the photo draws, and drops the one it doesn't", () => {
        const checked = ink.check(shape(box(60, 160, 160, 260), { closed: true }), "#ffffff") as ShapePrimitive;
        expect(checked.outline).toHaveLength(3);
        expect(checked.outline.some((l) => l.points.every((p) => p[0] === 160))).toBe(false);
    });

    it("draws a fill the photo shows only the outline of as that outline, and keeps a solid one", () => {
        const solid = shape(box(220, 160, 260, 200), { closed: true, fill: "#333333" });
        expect(ink.check(solid, "#ffffff")).toBe(solid);
        const outlined = ink.check(shape(box(300, 160, 360, 220), { closed: true, fill: "#d03030" }), "#ffffff") as ShapePrimitive;
        expect(outlined.fill).toBeNull();
        expect(outlined.stroke?.paint.color).toBe("#d03030");
        expect(outlined.outline[0].closed).toBe(true);
    });

    it("judges the edge of a mark in two parts ring by ring", () => {
        // Two squares, each drawn in the photo as a band 5 pixels wide inside its edge, with plain paper between.
        const band = (x: number, y: number, x0: number) => x >= x0 && x < x0 + 20 && y >= 40 && y < 60 && Math.min(x - x0, x0 + 19 - x, y - 40, 59 - y) < 5;
        const outlined = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => (band(x, y, 40) || band(x, y, 340) ? "#2b2d33" : null)), DRAWING);
        const pair: ShapePrimitive = {
            kind: "shape",
            outline: [{ points: box(40, 40, 60, 60), closed: true }, { points: box(340, 40, 360, 60), closed: true }],
            fill: paint("#333333"),
            fillRule: "nonzero",
            stroke: null,
        };
        // No made-up line runs from one square to the other, so both edges hold the photo's lines.
        const checked = outlined.check(pair, "#ffffff") as ShapePrimitive;
        expect(checked.fill).toBeNull();
        expect(checked.outline).toHaveLength(2);
    });

    it("keeps a hatch pattern where the photo hatches, and drops it where the photo is bare", () => {
        // Hatching drawn as upright lines in one square; the square beside it is plain paper.
        const hatched = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => (x >= 40 && x <= 120 && y >= 40 && y <= 120 && x % 4 < 2 ? "#2b2d33" : null)), DRAWING);
        const wood = (x0: number, stroke: boolean): ShapePrimitive => ({
            kind: "shape",
            outline: [{ points: box(x0, 40, x0 + 80, 120), closed: true }],
            fill: { color: "#333333", alpha: 1, hatch: { angle: 90, spacing: 4 } },
            fillRule: "nonzero",
            stroke: stroke ? { paint: paint("#333333"), width: 2, dash: "solid" } : null,
        });
        const shown = wood(40, false);
        expect(hatched.check(shown, "#ffffff")).toBe(shown);
        // With no line of its own, a bare room's pattern leaves nothing, not a made-up outline.
        expect(hatched.check(wood(200, false), "#ffffff")).toBeNull();
        // A line of its own is checked as any other: the photo has no ink along it either.
        expect(hatched.check(wood(200, true), "#ffffff")).toBeNull();
    });

    it("changes nothing where the photo is busy", () => {
        const busy = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => ((x * 7 + y * 13) % 5 < 2 ? "#6a6058" : null)), DRAWING);
        const made = shape([[40, 141], [360, 139]]);
        const filled = shape(box(300, 160, 360, 220), { closed: true, fill: "#d03030" });
        expect(busy.check(made, "#ffffff")).toBe(made);
        expect(busy.check(filled, "#ffffff")).toBe(filled);
    });

    it("leaves text alone", () => {
        const text = { kind: "text", text: "made up", x: 40, y: 140, fontSize: 12, anchor: "start", angle: 0, letterSpacing: 0, paint: paint("#333333") } as const;
        expect(ink.check(text as never, "#ffffff")).toBe(text);
    });

    it("drops a small solid mark the photo has no ink for, and one it shows only a line through", () => {
        // A dot at (50, 50), and a thin line across at y = 150.
        const dotted = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => (Math.hypot(x - 50, y - 50) <= 5 || y === 150 ? "#2b2d33" : null)), DRAWING);
        // Too small to have an inside away from its edge.
        const block = (x: number, y: number) => shape(box(x, y, x + 8, y + 8), { closed: true, fill: "#333333" });
        // The model's dot sits a little off the photo's.
        const dot = block(47, 45);
        expect(dotted.check(dot, "#ffffff")).toBe(dot);
        expect(dotted.check(block(200, 60), "#ffffff")).toBeNull();
        expect(dotted.check(block(200, 146), "#ffffff")).toBeNull();
    });

    it("drops a small blocky mark put in a box the photo draws, however much ink lies about it", () => {
        // A plus sign 12 pixels across with arms 3 thick, from its top left corner.
        const isPlus = (x: number, y: number) => x >= 0 && x < 12 && y >= 0 && y < 12 && ((x >= 5 && x < 8) || (y >= 5 && y < 8));
        const plus = (x: number, y: number): Point[] =>
            [[0, 5], [5, 5], [5, 0], [8, 0], [8, 5], [12, 5], [12, 8], [8, 8], [8, 12], [5, 12], [5, 8], [0, 8]].map(([px, py]): Point => [x + px, y + py]);
        // The photo draws a box's outline 16 pixels across, and a solid plus sign beside it.
        const edge = (x: number, y: number) => x >= 100 && x <= 115 && y >= 100 && y <= 115 && Math.min(x - 100, 115 - x, y - 100, 115 - y) < 2;
        const boxed = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => (edge(x, y) || isPlus(x - 300, y - 100) ? "#2b2d33" : null)), DRAWING);
        expect(boxed.check(shape(plus(102, 102), { closed: true, fill: "#333333" }), "#ffffff")).toBeNull();
        // The model's plus sign sits a little off the photo's.
        const shown = shape(plus(302, 98), { closed: true, fill: "#333333" });
        expect(boxed.check(shown, "#ffffff")).toBe(shown);
    });

    it("keeps a thin band along a line of the photo that bends off it", () => {
        // A line that sags three pixels in the middle, drawn by the model as a straight band two pixels thick.
        const sagging = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => (x >= 40 && x <= 100 && Math.abs(y - (100 + 3 * Math.sin(((x - 40) / 60) * Math.PI))) <= 1 ? "#2b2d33" : null)), DRAWING);
        const band = shape(box(40, 99, 100, 101), { closed: true, fill: "#333333" });
        expect(sagging.check(band, "#ffffff")).toBe(band);
        expect(sagging.check(shape(box(40, 199, 100, 201), { closed: true, fill: "#333333" }), "#ffffff")).toBeNull();
    });
});

describe("checking the drawing against a photo of writing the reader read", () => {
    const PAPER = "#f6f7f8";
    const DRAWING = { x: 0, y: 0, width: 400, height: 300 };
    /** A row of letters, 14 pixels tall from `top`, as short pen strokes along it. */
    const row = (x: number, y: number, top: number) => x >= 40 && x <= 200 && y >= top && y < top + 14 && (y - top) % 5 < 2 && x % 8 < 5;
    const page = photoOf(400, 300, PAPER, (x, y) =>
        // A heading with a dashed line under it, and a line of a list with nothing under it.
        row(x, y, 100) || row(x, y, 160) ? "#2b2d33"
        : x >= 40 && x <= 200 && Math.abs(y - 120) <= 1 && (x - 40) % 14 < 8 ? "#2b2d33"
        // A line down through the heading, as a box's side would run.
        : Math.abs(x - 120) <= 1 && y >= 80 && y <= 130 ? "#2b2d33"
        : null
    );
    const letters = (top: number): Point[] => [[40, top], [200, top], [200, top + 14], [40, top + 14]];
    const read = createPhotoInk(page, DRAWING, [letters(100), letters(160)]);
    const unread = createPhotoInk(page, DRAWING);
    const line = (points: Point[], dash: Dash = "solid"): ShapePrimitive => ({
        kind: "shape",
        outline: [{ points, closed: false }],
        fill: null,
        fillRule: "nonzero",
        stroke: { paint: paint("#333333"), width: 2, dash },
    });

    it("drops a line through read letters, which their ink alone would bear out", () => {
        const through = line([[40, 107], [200, 107]]);
        expect(unread.check(through, "#ffffff")).toBe(through);
        expect(read.check(through, "#ffffff")).toBeNull();
    });

    it("keeps the line the photo has under the letters, and drops one it has nothing under", () => {
        const underline = line([[40, 119], [200, 119]], "dashed");
        expect(read.check(underline, "#ffffff")).toBe(underline);
        // Within reach of the letters' ink, and of nothing else.
        const made = line([[40, 176], [200, 176]]);
        expect(unread.check(made, "#ffffff")).toBe(made);
        expect(read.check(made, "#ffffff")).toBeNull();
    });

    it("judges a line that crosses the letters by what it has off them", () => {
        const side = line([[120, 82], [120, 128]]);
        expect(read.check(side, "#ffffff")).toBe(side);
        expect(read.check(line([[160, 82], [160, 128]]), "#ffffff")).toBeNull();
    });

    it("drops the rest of a shape most of whose lines are on the letters", () => {
        // A word scribbled as bars, with a tail along the line under it.
        const scribble: ShapePrimitive = { ...line([]), outline: [[40, 104], [40, 110], [40, 119]].map(([x, y]) => ({ points: [[x, y], [200, y]], closed: false })) };
        expect(read.check(scribble, "#ffffff")).toBeNull();
        expect((unread.check(scribble, "#ffffff") as ShapePrimitive).outline).toHaveLength(3);
    });

    it("drops a solid mark on the letters, and keeps one beside them the photo shows", () => {
        const block = (x: number, y: number): ShapePrimitive => ({ ...line([]), outline: [{ points: [[x, y], [x + 10, y], [x + 10, y + 12], [x, y + 12]], closed: true }], fill: paint("#333333"), stroke: null });
        const solid = createPhotoInk(photoOf(400, 300, PAPER, (x, y) => (row(x, y, 100) || (x >= 220 && x <= 230 && y >= 100 && y <= 112) ? "#2b2d33" : null)), DRAWING, [letters(100)]);
        expect(solid.check(block(100, 101), "#ffffff")).toBeNull();
        const beside = block(220, 100);
        expect(solid.check(beside, "#ffffff")).toBe(beside);
    });
});
