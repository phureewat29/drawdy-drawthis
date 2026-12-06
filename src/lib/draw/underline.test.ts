import { describe, expect, it } from "@jest/globals";
import type { Quad } from "../read/lines.ts";
import type { Dash, ShapePrimitive } from "../svg/scene.ts";
import type { Point } from "./geometry.ts";
import { underWords } from "./underline.ts";

/** The letters of a heading: 200 wide and 20 tall, level. */
const LETTERS: Quad = [
    [100, 100],
    [300, 100],
    [300, 120],
    [100, 120],
];

const INK = { color: "#000000", alpha: 1 };

const lines = (outline: Point[][], { closed = false, dash = "dashed" as Dash, stroked = true } = {}): ShapePrimitive => ({
    kind: "shape",
    outline: outline.map((points) => ({ points, closed })),
    fill: stroked ? null : INK,
    fillRule: "nonzero",
    stroke: stroked ? { paint: INK, width: 1, dash } : null,
});

describe("a line the model draws through read words", () => {
    it("goes under the letters, a fifth of their height below them, as it was drawn", () => {
        const through = lines([[[96, 108], [310, 110]]]);
        const moved = underWords(through, [LETTERS]);
        // From 9 down the letters, in the middle, to 24.
        expect(moved.outline).toEqual([{ points: [[96, 123], [310, 125]], closed: false }]);
        expect(moved.stroke).toBe(through.stroke);
    });

    it("moves down the letters' own slant", () => {
        // Writing that runs up the page: its top is on the left, so under it is to the right.
        const upright: Quad = [[100, 300], [100, 100], [120, 100], [120, 300]];
        expect(underWords(lines([[[110, 290], [110, 110]]]), [upright]).outline[0].points).toEqual([[124, 290], [124, 110]]);
        // A heading that leans: a level line through its middle leaves its rows at one end, and is through it still.
        const leaning: Quad = [[100, 100], [300, 110], [300, 130], [100, 120]];
        expect(underWords(lines([[[100, 108], [300, 108]]]), [leaning]).outline[0].points).toEqual([[100, 129], [300, 129]]);
    });

    it("leaves a line over or under the letters, a short one, a steep one, a box and a shape with no line where they are", () => {
        for (const kept of [
            lines([[[100, 97], [300, 97]]]),
            lines([[[100, 123], [300, 123]]]),
            // An arrow between two words, along less than half the line.
            lines([[[180, 110], [260, 110]]]),
            // A stroke of a letter, or a slash through the words.
            lines([[[150, 119], [260, 101]]]),
            lines([[[100, 104], [300, 104], [300, 116], [100, 116]]], { closed: true }),
            lines([[[100, 108], [300, 108], [300, 112]]], { stroked: false }),
        ]) {
            expect(underWords(kept, [LETTERS])).toBe(kept);
        }
        const none = lines([[[100, 110], [300, 110]]]);
        expect(underWords(none, [])).toBe(none);
    });

    it("moves a line SVG fills by default", () => {
        const filled = { ...lines([[[100, 110], [300, 110]]]), fill: INK };
        expect(underWords(filled, [LETTERS]).outline[0].points).toEqual([[100, 124], [300, 124]]);
    });

    it("moves only the lines through letters, each under its own", () => {
        const next: Quad = [[100, 140], [300, 140], [300, 160], [100, 160]];
        const bars = lines([[[100, 110], [300, 110]], [[100, 150], [300, 150]], [[100, 190], [300, 190]]], { dash: "solid" });
        const moved = underWords(bars, [LETTERS, next]);
        expect(moved.outline.map((line) => line.points[0][1])).toEqual([124, 164, 190]);
        expect(moved.outline[2]).toBe(bars.outline[2]);
    });
});
