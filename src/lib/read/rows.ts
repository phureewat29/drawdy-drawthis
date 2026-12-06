/**
 * Writing in one row: boxes side by side, of a height and on one slant, as
 * the number before a list's line, or one line the detector boxed as two.
 */

import type { Point } from "../draw/geometry.ts";
import type { Quad } from "./lines.ts";
import { isUpright, levelled } from "./strips.ts";

/**
 * Two boxes are of one row when the sine of the angle between them is at
 * most `slant`, the shorter is at least `size` of the taller, and, in
 * shares of the taller's height: their middles are less than `offset` apart
 * across the row, and along it they are no more than `gap` apart and
 * overlap by no more than `overlap` (more is one line boxed twice, or two
 * lines one on the other).
 */
const ROW = { slant: 0.17, size: 0.6, offset: 0.3, gap: 0.6, overlap: 1 } as const;

/** A box's own bearings: `origin` at its writing's top left, unit vectors `along` and `down` the writing, and its sides. */
type Frame = { origin: Point; along: Point; down: Point; wide: number; tall: number };

const frameOf = (quad: Quad): Frame => {
    const { corners, wide, tall } = levelled(quad);
    const [origin, right] = corners;
    const along: Point = [(right[0] - origin[0]) / wide, (right[1] - origin[1]) / wide];
    return { origin, along, down: [-along[1], along[0]], wide, tall };
};

/** How far `point` is along and down `frame` from its origin. */
const placeIn = (frame: Frame, [x, y]: Point): Point => {
    const [dx, dy] = [x - frame.origin[0], y - frame.origin[1]];
    return [dx * frame.along[0] + dy * frame.along[1], dx * frame.down[0] + dy * frame.down[1]];
};

/** The reach of a box's corners along (0) or down (1) `frame`. */
const reachOf = (frame: Frame, quad: Quad, axis: 0 | 1): readonly [number, number] => {
    const places = quad.map((corner) => placeIn(frame, corner)[axis]);
    return [Math.min(...places), Math.max(...places)];
};

/**
 * How far apart `a` and `b` are along their row, in shares of the taller's
 * height: negative where they overlap. Null if they are not of one row
 * (see ROW); writing that runs up the page never is.
 */
export const gapInRow = (a: Quad, b: Quad): number | null => {
    if (isUpright(a) || isUpright(b)) return null;
    const [frame, other] = [frameOf(a), frameOf(b)];
    const taller = Math.max(frame.tall, other.tall);
    const [from, to] = reachOf(frame, b, 0);
    const [top, bottom] = reachOf(frame, b, 1);
    const gap = (Math.max(0, from) - Math.min(frame.wide, to)) / taller;
    const ofOneRow =
        Math.abs(frame.along[0] * other.along[1] - frame.along[1] * other.along[0]) <= ROW.slant &&
        Math.min(frame.tall, other.tall) >= ROW.size * taller &&
        Math.abs((top + bottom) / 2 - frame.tall / 2) < ROW.offset * taller &&
        gap <= ROW.gap &&
        gap >= -ROW.overlap;
    return ofOneRow ? gap : null;
};

/** Two boxes of one row as one: the box around both, on the slant of the longer, and whether `a`'s writing is read first. */
export const asOneRow = (a: Quad, b: Quad): { quad: Quad; aFirst: boolean } => {
    const [fa, fb] = [frameOf(a), frameOf(b)];
    const frame = fa.wide >= fb.wide ? fa : fb;
    const [alongA, alongB, downA, downB] = [reachOf(frame, a, 0), reachOf(frame, b, 0), reachOf(frame, a, 1), reachOf(frame, b, 1)];
    const [from, to] = [Math.min(alongA[0], alongB[0]), Math.max(alongA[1], alongB[1])];
    const [top, bottom] = [Math.min(downA[0], downB[0]), Math.max(downA[1], downB[1])];
    const at = (along: number, down: number): Point => [
        frame.origin[0] + along * frame.along[0] + down * frame.down[0],
        frame.origin[1] + along * frame.along[1] + down * frame.down[1],
    ];
    return { quad: [at(from, top), at(to, top), at(to, bottom), at(from, bottom)], aFirst: alongA[0] <= alongB[0] };
};
