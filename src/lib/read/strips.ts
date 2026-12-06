/**
 * How each line of writing is laid out for the recogniser, which reads one
 * line at a time as a level strip of fixed height. A box that leans is
 * turned level, and one much taller than wide is taken as writing that
 * runs up the page.
 */

import type { Point } from "../draw/geometry.ts";
import type { Quad } from "./lines.ts";

/**
 * Strips are `height` pixels tall and at least `width` wide, and go to the
 * recogniser `batch` at a time. A box `upright` times taller than wide or
 * more is turned a quarter turn first.
 */
export const STRIP = { height: 48, width: 320, batch: 6, upright: 1.5 } as const;

/**
 * Where one line's strip comes from: `transform` takes the picture's pixels
 * to the strip's, as a canvas transform (a, b, c, d, e, f), and the line
 * fills the strip's first `width` pixels.
 */
export type Strip = {
    /** The line's place in the list the strips were made from. */
    line: number;
    transform: readonly [number, number, number, number, number, number];
    width: number;
};

/** Strips read together: all `width` wide, each line at the left of its own. */
export type StripBatch = { width: number; strips: Strip[] };

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** How long a box's level sides and its upright sides are. */
const sidesOf = ([a, b, c, d]: Quad) => ({ level: Math.max(distance(a, b), distance(c, d)), upright: Math.max(distance(a, d), distance(b, c)) });

/** Whether the box stands on end (see STRIP.upright): its writing runs up the page, as along a graph's upright axis. */
export const isUpright = (quad: Quad): boolean => {
    const { level, upright } = sidesOf(quad);
    return upright / level >= STRIP.upright;
};

/** The box's corners with the writing's own top left first, and how wide and tall the writing is. */
export const levelled = (quad: Quad): { corners: Quad; wide: number; tall: number } => {
    const [a, b, c, d] = quad;
    const { level, upright } = sidesOf(quad);
    // Writing that runs up the page reads from the box's bottom left.
    return isUpright(quad) ? { corners: [d, a, b, c], wide: upright, tall: level } : { corners: quad, wide: level, tall: upright };
};

/**
 * The box from `from` to `to` along its writing, in shares of its width,
 * held within it. A cut leaves a square at least: narrower, the rest would
 * be taken for writing up the page (see STRIP.upright). A box of writing
 * up the page stays whole.
 */
export const cutAlong = (quad: Quad, from: number, to: number): Quad => {
    const { wide, tall } = levelled(quad);
    if (isUpright(quad) || wide <= tall) return quad;
    const least = tall / wide;
    const middle = Math.min(1 - least / 2, Math.max(least / 2, (from + to) / 2));
    const [start, end] = [Math.max(0, Math.min(from, middle - least / 2)), Math.min(1, Math.max(to, middle + least / 2))];
    const [a, b, c, d] = quad;
    const between = (p: Point, q: Point, share: number): Point => [p[0] + (q[0] - p[0]) * share, p[1] + (q[1] - p[1]) * share];
    return [between(a, b, start), between(a, b, end), between(d, c, end), between(d, c, start)];
};

/** How many times wider than tall a line's writing is. */
export const aspectOf = (quad: Quad): number => {
    const { wide, tall } = levelled(quad);
    return wide / tall;
};

/** The strip for line number `line`, boxed by `quad`, or null for a box with no area. */
export const stripOf = (quad: Quad, line: number): Strip | null => {
    const { corners, wide, tall } = levelled(quad);
    const [origin, right, , down] = corners;
    const [e1, e2] = [
        [right[0] - origin[0], right[1] - origin[1]],
        [down[0] - origin[0], down[1] - origin[1]],
    ];
    const area = e1[0] * e2[1] - e1[1] * e2[0];
    if (area === 0) return null;
    const width = Math.ceil((STRIP.height * wide) / tall);
    const [a, c] = [(width * e2[1]) / area, (-width * e2[0]) / area];
    const [b, d] = [(-STRIP.height * e1[1]) / area, (STRIP.height * e1[0]) / area];
    return { line, transform: [a, b, c, d, -(a * origin[0] + c * origin[1]), -(b * origin[0] + d * origin[1])], width };
};

/** The lines' strips in batches for the recogniser, narrow lines first, so a batch's strips are of a width. */
export const batchesOf = (quads: readonly Quad[]): StripBatch[] => {
    const strips = quads.flatMap((quad, line) => stripOf(quad, line) ?? []).toSorted((a, b) => a.width - b.width);
    return Array.from({ length: Math.ceil(strips.length / STRIP.batch) }, (_, i) => {
        const batch = strips.slice(i * STRIP.batch, (i + 1) * STRIP.batch);
        return { width: Math.max(STRIP.width, ...batch.map((s) => s.width)), strips: batch };
    });
};
