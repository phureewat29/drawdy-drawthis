/**
 * Where the writing is. The detector marks each pixel of the picture with
 * how likely it is to lie on writing, and every patch of likely pixels
 * becomes a box around one line. The steps and their settings are the
 * detector's own (its reference post-processing), so its boxes come out as
 * it was tuned for.
 */

import type { Point } from "../draw/geometry.ts";

export type Size = { width: number; height: number };

/** The detector's answer: for each pixel of its input, how likely it lies on writing, from 0 to 255. */
export type WritingMap = Size & { data: Uint8Array };

/** A box around one line of writing, which may lean: its corners clockwise from the top left, in the picture's pixels. */
export type Quad = readonly [Point, Point, Point, Point];

export type LineBox = {
    quad: Quad;
    /** How sure the detector is that the box holds writing, from 0 to 1. */
    sureness: number;
};

/**
 * The detector's input: the picture with its long side at most `longest`
 * pixels, scaled up until its short side has `shortest` where that keeps
 * the long side in bounds, each side a multiple of `step`.
 */
const INPUT = { longest: 2000, shortest: 736, step: 32 } as const;

/**
 * `ink`: how likely a pixel must be to count as writing. `sure`: how likely
 * a patch's pixels must be on average for it to be a line. `grow`: the
 * detector marks only a line's core, so its box grows on every side by this
 * much of its area over its perimeter. `speck`: a patch whose short side is
 * under this many pixels of the map is no line; nor is a box with a side of
 * `speck` picture pixels or less.
 */
const BOX = { ink: 0.3, sure: 0.5, grow: 1.6, speck: 3 } as const;

/** Lines whose tops are within this many picture pixels read left to right, as one row. */
const ROW = 10;

/** The size the detector reads a picture of `picture` pixels at. */
export const detectorSize = (picture: Size): Size => {
    const [long, short] = [Math.max(picture.width, picture.height), Math.min(picture.width, picture.height)];
    const shrink = Math.min(1, INPUT.longest / long);
    const scale = Math.max(shrink, Math.min(INPUT.shortest / short, INPUT.longest / long));
    const side = (length: number) => Math.max(INPUT.step, Math.round((length * scale) / INPUT.step) * INPUT.step);
    return { width: side(picture.width), height: side(picture.height) };
};

/** A pixel is on when it or its neighbour to the left, above or above-left is likely writing, so a line's letters join up. */
const maskOf = ({ width, height, data }: WritingMap): Uint8Array => {
    const least = BOX.ink * 255;
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const left = x > 0;
            const above = y > 0;
            const on = data[i] > least || (left && data[i - 1] > least) || (above && data[i - width] > least) || (left && above && data[i - width - 1] > least);
            mask[i] = on ? 1 : 0;
        }
    }
    return mask;
};

/**
 * The patches of joined-up pixels in `mask` (corners count as joined), each
 * as the two ends of every row it covers: enough to box it. Loops and
 * mutates for speed: a map has a million pixels or more.
 */
const patchesOf = (mask: Uint8Array, width: number, height: number): Point[][] => {
    const seen = new Uint8Array(mask.length);
    const stack = new Int32Array(mask.length);
    const [first, last] = [new Int32Array(height), new Int32Array(height)];
    const patches: Point[][] = [];
    for (let start = 0; start < mask.length; start++) {
        if (mask[start] === 0 || seen[start] === 1) continue;
        let [top, bottom, size] = [height, -1, 0];
        stack[size++] = start;
        seen[start] = 1;
        while (size > 0) {
            const i = stack[--size];
            const [x, y] = [i % width, (i / width) | 0];
            if (y < top || y > bottom) {
                // A row the patch reaches for the first time.
                if (y < top) top = y;
                if (y > bottom) bottom = y;
                first[y] = x;
                last[y] = x;
            } else {
                if (x < first[y]) first[y] = x;
                if (x > last[y]) last[y] = x;
            }
            for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
                for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
                    const n = ny * width + nx;
                    if (mask[n] === 0 || seen[n] === 1) continue;
                    seen[n] = 1;
                    stack[size++] = n;
                }
            }
        }
        const ends: Point[] = [];
        for (let y = top; y <= bottom; y++) ends.push([first[y], y], [last[y], y]);
        patches.push(ends);
    }
    return patches;
};

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** The convex hull of `points` (Andrew's monotone chain), without repeats. */
const hullOf = (points: readonly Point[]): Point[] => {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (run: readonly Point[]) => {
        const chain: Point[] = [];
        for (const p of run) {
            while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], p) <= 0) chain.pop();
            chain.push(p);
        }
        return chain.slice(0, -1);
    };
    return [...half(sorted), ...half(sorted.toReversed())];
};

/** A rectangle that may lean: `along` its `axis` (a unit vector) and `across` it, about `centre`. */
type Leaning = { centre: Point; axis: Point; along: number; across: number };

/** The smallest rectangle around `hull`: one of its sides lies along one of the hull's. */
const smallestAround = (hull: readonly Point[]): Leaning | null => {
    const candidates = hull.flatMap((a, i): Leaning[] => {
        const b = hull[(i + 1) % hull.length];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length === 0) return [];
        const axis: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        const us = hull.map((p) => p[0] * axis[0] + p[1] * axis[1]);
        const vs = hull.map((p) => p[1] * axis[0] - p[0] * axis[1]);
        const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
        const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
        return [{ centre: [u * axis[0] - v * axis[1], u * axis[1] + v * axis[0]], axis, along: u1 - u0, across: v1 - v0 }];
    });
    return candidates.reduce<Leaning | null>((best, c) => (best && best.along * best.across <= c.along * c.across ? best : c), null);
};

const cornersOf = ({ centre, axis, along, across }: Leaning): Point[] =>
    (
        [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
        ] as const
    ).map(([u, v]) => [
        centre[0] + (u * along * axis[0] - v * across * axis[1]) / 2,
        centre[1] + (u * along * axis[1] + v * across * axis[0]) / 2,
    ]);

/** How likely the map's pixels inside `box` are writing on average, from 0 to 1. */
const surenessOf = (map: WritingMap, box: Leaning): number => {
    const corners = cornersOf(box);
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const [x0, x1] = [Math.max(0, Math.floor(Math.min(...xs))), Math.min(map.width - 1, Math.ceil(Math.max(...xs)))];
    const [y0, y1] = [Math.max(0, Math.floor(Math.min(...ys))), Math.min(map.height - 1, Math.ceil(Math.max(...ys)))];
    const { centre, axis, along, across } = box;
    let [sum, count] = [0, 0];
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const [dx, dy] = [x - centre[0], y - centre[1]];
            if (Math.abs(dx * axis[0] + dy * axis[1]) > along / 2 + 0.5 || Math.abs(dy * axis[0] - dx * axis[1]) > across / 2 + 0.5) continue;
            sum += map.data[y * map.width + x];
            count++;
        }
    }
    return count === 0 ? 0 : sum / count / 255;
};

/** The box grown from a line's core to the whole line (see BOX.grow). */
const grown = (box: Leaning): Leaning => {
    const margin = (box.along * box.across * BOX.grow) / (2 * (box.along + box.across));
    return { ...box, along: box.along + 2 * margin, across: box.across + 2 * margin };
};

/** Four corners in order: clockwise from the top left, the two leftmost being the left side. */
const clockwise = (corners: readonly Point[]): Quad => {
    const byX = corners.toSorted((a, b) => a[0] - b[0]);
    const [topLeft, bottomLeft] = byX.slice(0, 2).toSorted((a, b) => a[1] - b[1]);
    const [topRight, bottomRight] = byX.slice(2).toSorted((a, b) => a[1] - b[1]);
    return [topLeft, topRight, bottomRight, bottomLeft];
};

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Boxes top to bottom, those of one row (see ROW) left to right. */
const inReadingOrder = (boxes: readonly LineBox[]): LineBox[] => {
    const down = boxes.toSorted((a, b) => a.quad[0][1] - b.quad[0][1]);
    let row = 0;
    const rows = down.map((box, i) => {
        if (i > 0 && box.quad[0][1] - down[i - 1].quad[0][1] >= ROW) row++;
        return row;
    });
    return down
        .map((box, i) => ({ box, row: rows[i] }))
        .toSorted((a, b) => a.row - b.row || a.box.quad[0][0] - b.box.quad[0][0])
        .map(({ box }) => box);
};

/** The lines of writing the detector's `map` shows, as boxes in a picture of `picture` pixels, in reading order. */
export const findLines = (map: WritingMap, picture: Size): LineBox[] => {
    const toPicture = ([x, y]: Point): Point => [
        Math.min(picture.width - 1, Math.max(0, Math.round((x / map.width) * picture.width))),
        Math.min(picture.height - 1, Math.max(0, Math.round((y / map.height) * picture.height))),
    ];
    const boxes = patchesOf(maskOf(map), map.width, map.height).flatMap((ends): LineBox[] => {
        const core = smallestAround(hullOf(ends));
        if (!core || Math.min(core.along, core.across) < BOX.speck) return [];
        const sureness = surenessOf(map, core);
        if (sureness < BOX.sure) return [];
        const whole = grown(core);
        if (Math.min(whole.along, whole.across) < BOX.speck + 2) return [];
        const quad = clockwise(cornersOf(whole).map(toPicture));
        if (distance(quad[0], quad[1]) <= BOX.speck || distance(quad[0], quad[3]) <= BOX.speck) return [];
        return [{ quad, sureness }];
    });
    return inReadingOrder(boxes);
};
