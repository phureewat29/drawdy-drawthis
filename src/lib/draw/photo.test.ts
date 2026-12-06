import { describe, expect, it } from "@jest/globals";
import { ADAPTIVE_INK, labOf, toLinear } from "./color.ts";
import { photoPen, readInk, type Photo } from "./photo.ts";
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
});

describe("drawing with the photo's colours", () => {
    /** A `width` × `height` photo of `board`, with `ink` wherever `at` says. */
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
    // A red line across at y = 30, and dark letters at the label's place; nothing at y = 70.
    const photo = photoOf(200, 100, BLUISH, (x, y) =>
        x >= 20 && x <= 180 && Math.abs(y - 30) <= 1 ? "#b8322e"
        : y >= 83 && y <= 90 && [22, 23, 27, 28].includes(x) ? "#26272b"
        : null
    );
    const SVG = `<svg viewBox="0 0 200 100"><path d="M20 30H180" stroke="#777" stroke-width="2"/><path d="M20 70H180" stroke="#777" stroke-width="2"/><text x="20" y="90" font-size="10" fill="#2054b4">ok</text></svg>`;
    // The 200 × 100 canvas fills the frame's width: y = 150 to 450 on the board.
    const FRAME = { x: 0, y: 0, width: 600, height: 600 };
    const along = (strokes: Stroke[], y: number) => strokes.filter((s) => s.points.every((p) => Math.abs(p[1] - (150 + 3 * y)) < 6));

    it("draws the photo's marker colours where it shows ink, and the model's elsewhere", () => {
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
});
