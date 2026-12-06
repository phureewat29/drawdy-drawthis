import { describe, expect, it } from "@jest/globals";
import type { ShapePrimitive } from "../svg/scene.ts";
import { arrowOf, closedFormOf, withHeads } from "./forms.ts";
import type { Point } from "./geometry.ts";

/** A closed ring, its first point repeated at the end as the planner's runs have it. */
const ring = (points: Point[]): Point[] => [...points, points[0]];

/** Points around an ellipse, `n` of them. */
const ellipse = (cx: number, cy: number, rx: number, ry: number, n = 48): Point[] =>
    Array.from({ length: n }, (_, i): Point => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)]);

/** A box with corners rounded `r`, each corner flattened into `steps` pieces. */
const roundedBox = (x: number, y: number, w: number, h: number, r: number, steps = 6): Point[] => {
    const corners: [number, number, number][] = [
        [x + w - r, y + r, -Math.PI / 2],
        [x + w - r, y + h - r, 0],
        [x + r, y + h - r, Math.PI / 2],
        [x + r, y + r, Math.PI],
    ];
    return corners.flatMap(([cx, cy, from]) =>
        Array.from({ length: steps + 1 }, (_, i): Point => [cx + r * Math.cos(from + (Math.PI / 2) * (i / steps)), cy + r * Math.sin(from + (Math.PI / 2) * (i / steps))])
    );
};

describe("boxes and ellipses", () => {
    it("takes a hand-drawn box, leaning a little, for a square-cornered box where its sides run", () => {
        // The On-Page board's "#1" box as the model drew it: its top leans 8°, its right side 5°.
        const form = closedFormOf(ring([[98, 294], [135, 289], [133, 313], [98, 312]]), 1.4);
        expect(form).toEqual({ kind: "box", bounds: { x: 98, y: 291.5, width: 36, height: 21 }, radius: 0 });
    });

    it("leaves a trapezoid and a parallelogram, leaning 17°, as they are drawn", () => {
        expect(closedFormOf(ring([[30, 0], [170, 0], [200, 100], [0, 100]]), 2)).toBeNull();
        expect(closedFormOf(ring([[30, 0], [230, 0], [200, 100], [0, 100]]), 2)).toBeNull();
    });

    it("keeps a rounded box's corner radius", () => {
        const form = closedFormOf(ring(roundedBox(0, 0, 200, 100, 20)), 2);
        expect(form?.kind).toBe("box");
        expect(form?.kind === "box" && form.radius).toBeCloseTo(20, 0);
    });

    it("takes a circle and a flattened ellipse for ellipses", () => {
        expect(closedFormOf(ring(ellipse(50, 50, 40, 40)), 2)).toEqual({ kind: "ellipse", bounds: { x: 10, y: 10, width: 80, height: 80 } });
        expect(closedFormOf(ring(ellipse(300, 100, 120, 30)), 2)?.kind).toBe("ellipse");
    });

    it("leaves other closed lines as they are drawn", () => {
        const cases: Point[][] = [
            // A hexagon and a diamond: neither box nor ellipse.
            ellipse(100, 100, 60, 60, 6),
            [[100, 0], [200, 100], [100, 200], [0, 100]],
            // A line along a box's top and back: close to its outline, but round nothing.
            [[0, 0], [200, 0], [200, 4], [0, 4]].map(([x, y]): Point => [x, y * 0.25]),
            // A box too small to tell from a dot.
            [[0, 0], [4, 0], [4, 4], [0, 4]],
            // An L-shaped room.
            [[0, 0], [200, 0], [200, 80], [100, 80], [100, 200], [0, 200]],
        ];
        for (const points of cases) expect(closedFormOf(ring(points), 2)).toBeNull();
    });

    it("takes no open line for a box, however boxy", () => {
        expect(closedFormOf([[0, 0], [200, 0], [200, 100], [0, 100], [0, 2]], 2)).toBeNull();
    });
});

describe("arrows", () => {
    it("takes a shaft and a chevron at its end for an arrow, running to the head", () => {
        // The On-Page board's down arrow: the shaft, then both barbs as one stroke.
        const form = arrowOf([[[450, 493], [451, 514]], [[445, 508], [451, 514], [455, 508]]], 1.4);
        expect(form).toEqual({ kind: "arrow", points: [[450, 493], [451, 514]] });
    });

    it("finds a head drawn at the shaft's start, as two barbs, and turns the arrow round", () => {
        const form = arrowOf([[[200, 100], [100, 100]], [[200, 100], [188, 92]], [[200, 100], [188, 108]]], 1.4);
        expect(form).toEqual({ kind: "arrow", points: [[100, 100], [200, 100]] });
    });

    it("takes a curved head a little off the shaft's end", () => {
        // The heating diagram's up arrow: its head a curve whose apex sits 6 off the shaft's end.
        const head: Point[] = [[506, 376], [510, 369], [514, 363], [518, 361], [522, 366], [526, 371], [531, 375]];
        const form = arrowOf([[[520, 414], [516, 392], [512, 361]], head], 2);
        expect(form?.points[form.points.length - 1]).toEqual([512, 361]);
    });

    it("takes a head drawn past the shaft's end, as the model draws one from a photo", () => {
        // A live drawing of the heating diagram: the head's apex 10 past a shaft 45 long.
        const form = arrowOf([[[511, 414], [509, 403], [508, 392], [508, 369]], [[504, 376], [512, 360], [520, 372], [531, 376]]], 2);
        expect(form?.points[0]).toEqual([511, 414]);
    });

    it("leaves lines that only look like arrows as they are drawn", () => {
        const shaft: Point[] = [[0, 100], [100, 100]];
        const cases: Point[][][] = [
            // A head at each end: the board's arrow has one.
            [shaft, [[88, 92], [100, 100], [88, 108]], [[12, 92], [0, 100], [12, 108]]],
            // One barb: a tick.
            [shaft, [[100, 100], [88, 92]]],
            // Arms pointing on, not back: a Y.
            [shaft, [[112, 92], [100, 100], [112, 108]]],
            // Barbs as long as the shaft.
            [shaft, [[30, 60], [100, 100], [30, 140]]],
            // A shaft with a right-angled corner, which the board's arrow would round off.
            [[[0, 0], [0, 100], [100, 100]], [[88, 92], [100, 100], [88, 108]]],
            // A line alone.
            [shaft],
        ];
        for (const lines of cases) expect(arrowOf(lines, 1.4)).toBeNull();
    });
});

describe("heads drawn as markers", () => {
    const line = (color: string, points: Point[], marker = false): ShapePrimitive => ({
        kind: "shape",
        outline: [{ points, closed: false }],
        fill: null,
        fillRule: "nonzero",
        stroke: { paint: { color, alpha: 1 }, width: 2, dash: "solid" },
        ...(marker ? { marker: true as const } : {}),
    });
    const shaft = line("#444444", [[0, 50], [100, 50]]);
    const head = (color: string) => line(color, [[88, 42], [100, 50], [88, 58]], true);

    it("joins a head in the line's pen, or in another grey, to the line", () => {
        expect(withHeads([shaft, head("#444444")])).toEqual([{ ...shaft, outline: [...shaft.outline, ...head("#444444").outline] }]);
        // Greys and blacks are all the board's ink.
        expect(withHeads([shaft, head("#111111")])).toHaveLength(1);
    });

    it("leaves a head in another colour, and shapes no marker drew, as they are", () => {
        expect(withHeads([shaft, head("#cc0000")])).toHaveLength(2);
        expect(withHeads([shaft, line("#444444", [[88, 42], [100, 50], [88, 58]])])).toHaveLength(2);
    });
});
