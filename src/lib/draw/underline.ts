/**
 * Lines the model draws through words the reader read. The model's shapes
 * sit a little off the photo's, while the reader's boxes are the
 * handwriting's own, so a heading's underline often comes out through its
 * words; and the model at times draws a row of bars for a list's lines of
 * words. No line belongs on the letters either way: it goes under them,
 * where an underline is. The photo then keeps an underline it shows, and
 * drops bars, which it has nothing under (see `photo.ts`).
 */

import type { Quad } from "../read/lines.ts";
import type { Polyline } from "../svg/path.ts";
import type { ShapePrimitive } from "../svg/scene.ts";
import type { Point } from "./geometry.ts";

/**
 * A line runs through a row of letters when its middle lies in their box,
 * it runs along `along` of the box's width or more, and it rises under
 * `level` of its run, on the letters' own slant. It moves to `under` of
 * the letters' height below them: the lower edge of the reader's box. On
 * three whiteboard photos the underlines of ten headings lie from 0.06 to
 * 0.51 of that height below the letters, within the photo check's reach
 * of this.
 */
const THROUGH = { along: 0.5, level: 0.1, under: 0.2 } as const;

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Where `p` is in a box of letters: from 0 to 1 along their writing, and from 0 at their top to 1 at their bottom. */
const placeIn = ([a, b, , d]: Quad, p: Point): { along: number; down: number } => {
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1]];
    const [px, py] = [p[0] - a[0], p[1] - a[1]];
    const area = ux * vy - uy * vx;
    return { along: (px * vy - py * vx) / area, down: (ux * py - uy * px) / area };
};

/** How far down `letters` a line runs through them (see THROUGH); null if it doesn't. */
const depthIn = (line: Polyline, letters: Quad): number | null => {
    if (line.closed || line.points.length < 2) return null;
    const places = line.points.map((p) => placeIn(letters, p));
    const [alongs, downs] = [places.map((p) => p.along), places.map((p) => p.down)];
    const [from, to, top, bottom] = [Math.min(...alongs), Math.max(...alongs), Math.min(...downs), Math.max(...downs)];
    const [wide, tall] = [distance(letters[0], letters[1]), distance(letters[0], letters[3])];
    const depth = (top + bottom) / 2;
    const through = depth >= 0 && depth <= 1 && Math.min(to, 1) - Math.max(from, 0) >= THROUGH.along;
    const level = (bottom - top) * tall <= THROUGH.level * (to - from) * wide;
    return through && level ? depth : null;
};

/** A line as it is, or under the first of `letters` it runs through. */
const under = (line: Polyline, letters: readonly Quad[]): Polyline => {
    for (const quad of letters) {
        const depth = depthIn(line, quad);
        if (depth === null) continue;
        const by = 1 + THROUGH.under - depth;
        const [dx, dy] = [(quad[3][0] - quad[0][0]) * by, (quad[3][1] - quad[0][1]) * by];
        return { ...line, points: line.points.map(([x, y]): Point => [x + dx, y + dy]) };
    }
    return line;
};

/**
 * The shape with each line that runs through one of `letters` moved under
 * it; the same shape if none does. `letters` box each read line's letters,
 * from the top left of its writing round by the top right. An open line
 * moves whatever fill SVG gives it: it encloses next to nothing.
 */
export const underWords = (shape: ShapePrimitive, letters: readonly Quad[]): ShapePrimitive => {
    if (!shape.stroke) return shape;
    const outline = shape.outline.map((line) => under(line, letters));
    return outline.every((line, i) => line === shape.outline[i]) ? shape : { ...shape, outline };
};
