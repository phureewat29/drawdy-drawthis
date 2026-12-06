import { describe, expect, it } from "@jest/globals";
import type { ShapePrimitive } from "../svg/scene.ts";
import type { Point } from "./geometry.ts";
import { withoutRunOns } from "./runon.ts";

const PICTURE = { x: 0, y: 0, width: 1024, height: 688 };
const INK = "#000000";

const pointsOf = (d: string): Point[] => {
    const numbers = d.split(" ").map(Number);
    return numbers.flatMap((x, i): Point[] => (i % 2 === 0 ? [[x, numbers[i + 1]]] : []));
};

const line = (d: string, closed = false): ShapePrimitive => ({
    kind: "shape",
    outline: [{ points: pointsOf(d), closed }],
    fill: null,
    fillRule: "nonzero",
    stroke: { paint: { color: INK, alpha: 1 }, width: 1, dash: "solid" },
});

/** `count` points `step` apart, the first one step on from `from`. */
const even = (from: Point, step: Point, count: number) =>
    Array.from({ length: count }, (_, i) => `${from[0] + step[0] * (i + 1)} ${from[1] + step[1] * (i + 1)}`).join(" ");

describe("a line the model runs on with to the picture's edge", () => {
    // A chart's line as the model drew it: a curve, then 16 to the left again and again, off to the left edge.
    const curve = "921 471 909 480 897 493 884 508 872 523 861 536 849 549 836 559 823 567 808 574 793 580 617 607 601 609";

    it("cuts the line where its even steps begin", () => {
        const shape = line(`${curve} ${even([601, 609], [-16, 0], 37)}`);
        const cut = withoutRunOns(shape, PICTURE);
        expect(cut.outline[0].points).toEqual(pointsOf(curve));
    });

    it("takes steps one unit off as even, and a last step cut short at the edge", () => {
        const shape = line(`${curve} ${even([601, 609], [-16, 0], 12)} 392 609 ${even([392, 609], [-16, 0], 24)} 0 609`);
        expect(withoutRunOns(shape, PICTURE).outline[0].points).toEqual(pointsOf(curve));
    });

    it("cuts a line that has left the picture already, as one that runs down a wide picture's canvas", () => {
        const shape = line(`300 200 310 230 318 262 ${even([318, 262], [0, 40], 18)}`);
        expect(withoutRunOns(shape, PICTURE).outline[0].points).toEqual(pointsOf("300 200 310 230 318 262"));
    });

    it("keeps a straight edge traced in even steps that ends inside the picture", () => {
        // A box's top and bottom sides, as the model traced one on a whiteboard.
        const shape = line(`87 344 87 364 90 333 275 337 276 360 ${even([276, 360], [-16, 0], 11)} 90 361`);
        expect(withoutRunOns(shape, PICTURE)).toBe(shape);
    });

    it("keeps a few even steps that reach the edge", () => {
        const shape = line(`${curve} ${even([601, 609], [-80, 0], 7)} 0 609`);
        expect(withoutRunOns(shape, PICTURE)).toBe(shape);
    });

    it("keeps a line that is even from its start: none of it is known to be the picture's own", () => {
        const shape = line(`1000 300 ${even([1000, 300], [-20, 0], 49)}`);
        expect(withoutRunOns(shape, PICTURE)).toBe(shape);
    });

    it("keeps a run of steps that turn, however small each turn", () => {
        // An arc out to the right edge: each step is like the one before it, but not like the last.
        const arc = Array.from({ length: 30 }, (_, i) => `${Math.round(600 + 420 * Math.sin((i / 29) * (Math.PI / 2)))} ${Math.round(100 + 420 * (1 - Math.cos((i / 29) * (Math.PI / 2))))}`).join(" ");
        const shape = line(`500 80 ${arc}`);
        expect(withoutRunOns(shape, PICTURE)).toBe(shape);
    });

    it("leaves closed lines and fills as they are", () => {
        const d = `${curve} ${even([601, 609], [-16, 0], 37)}`;
        const closed = line(d, true);
        const filled = { ...line(d), fill: { color: INK, alpha: 1 } };
        expect(withoutRunOns(closed, PICTURE)).toBe(closed);
        expect(withoutRunOns(filled, PICTURE)).toBe(filled);
    });

    it("cuts only the lines of a shape that run on", () => {
        const shape: ShapePrimitive = { ...line(curve), outline: [{ points: pointsOf(curve), closed: false }, { points: pointsOf(`${curve} ${even([601, 609], [-16, 0], 37)}`), closed: false }] };
        const cut = withoutRunOns(shape, PICTURE);
        expect(cut.outline.map((l) => l.points.length)).toEqual([13, 13]);
    });
});
