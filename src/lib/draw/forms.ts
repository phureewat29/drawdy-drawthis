/**
 * Lines the board's own tools draw: a box, an ellipse or an arrow goes on
 * the board as a Drawdy shape or arrow, which moves, resizes and restyles as
 * one, as if drawn there. A hand-drawn one is never exact, so a line counts
 * when it keeps close to the clean form all the way along.
 */

import type { Primitive } from "../svg/scene.ts";
import { isGrey } from "./color.ts";
import { boundsOf, sampleAlong, signedArea, simplify, type Point, type Rect } from "./geometry.ts";

export type Form =
    /** A box with corners rounded `radius` (0 is square). */
    | { kind: "box"; bounds: Rect; radius: number }
    /** The ellipse that fills `bounds`. */
    | { kind: "ellipse"; bounds: Rect }
    /** A line from its first point to its last, through the rest, with a head at its last. */
    | { kind: "arrow"; points: Point[] };

export type FormKind = Form["kind"];

export type Arrow = Extract<Form, { kind: "arrow" }>;

/**
 * How close a curved line must keep to a clean ellipse or rounded box:
 * within `share` of its shorter side, never asked closer than the pen's
 * width nor let stray more than `pens` widths. One no wider than `min` pen
 * widths is a dot or a dash, not a box. A rounded box encloses `area` of
 * its own at least, so a line that runs along a side and back is none, and
 * its corners take `corner` of its shorter side at most: past that it is a
 * pill or a polygon, not a box.
 */
const FIT = { share: 0.12, pens: 4, min: 4, area: 0.7, corner: 0.3 } as const;

/**
 * A hand-drawn box has four corners and leans: each side within `lean`
 * degrees of level or upright, in turn. A trapezoid or a parallelogram
 * leans further.
 */
const SQUARE = { lean: 12 } as const;

/**
 * A ring turning more than `turn` degrees at a corner has corners: a
 * hexagon is no ellipse. A circle flattened into fewer pieces than that
 * allows stays a line, and is too small for that to show.
 */
const ROUND = { turn: 50 } as const;

/** A rounded box's corner radius from how far its line passes from a corner of its bounds: a quarter circle passes `r(√2 − 1)` off. */
const RADIUS_PER_GAP = 1 / (Math.SQRT2 - 1);

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

const isClosed = (points: readonly Point[]) => points.length > 3 && distance(points[0], points[points.length - 1]) < 1e-6;

/** How far `p` is from the outline of the box `b` with corners rounded `r` (a rounded box's distance field). */
const boxDistance = ([x, y]: Point, b: Rect, r: number): number => {
    const [hw, hh] = [b.width / 2, b.height / 2];
    const qx = Math.abs(x - (b.x + hw)) - (hw - r);
    const qy = Math.abs(y - (b.y + hh)) - (hh - r);
    return Math.abs(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r);
};

/** About how far `p` is from the ellipse filling `b`: along the ray from its centre. */
const ellipseDistance = ([x, y]: Point, b: Rect): number => {
    const [a, c] = [b.width / 2, b.height / 2];
    const [dx, dy] = [x - (b.x + a), y - (b.y + c)];
    const k = Math.hypot(dx / a, dy / c);
    return k === 0 ? Math.min(a, c) : Math.abs(1 - 1 / k) * Math.hypot(dx, dy);
};

/** The sharpest turn along a line, in degrees, closing it if it ends where it starts. */
const sharpestTurn = (points: readonly Point[]): number => {
    const ring = isClosed(points) ? [...points.slice(0, -1), points[0], points[1]] : points;
    let sharpest = 0;
    for (let i = 1; i < ring.length - 1; i++) {
        const [p, q, r] = [ring[i - 1], ring[i], ring[i + 1]];
        const [a, b] = [distance(p, q), distance(q, r)];
        if (a === 0 || b === 0) continue;
        const cos = ((q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1])) / (a * b);
        sharpest = Math.max(sharpest, (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
    }
    return sharpest;
};

/** How far a line `width` wide may stray from a clean form whose shorter side is `side`. */
const toleranceOf = (side: number, width: number) => Math.max(width, Math.min(FIT.share * side, FIT.pens * width));

/** The square-cornered box four corners draw, leaning no more than SQUARE allows: its sides where the drawn ones run, on average. */
const squareBoxOf = (corners: readonly Point[]): Form | null => {
    if (corners.length !== 5) return null;
    const slope = Math.tan((SQUARE.lean * Math.PI) / 180);
    const sides = corners.slice(1).map((b, i) => [corners[i], b] as const);
    const level = sides.map(([a, b]) => Math.abs(b[1] - a[1]) <= slope * Math.abs(b[0] - a[0]));
    const upright = sides.map(([a, b]) => Math.abs(b[0] - a[0]) <= slope * Math.abs(b[1] - a[1]));
    const turns = level[0] ? level[0] && upright[1] && level[2] && upright[3] : upright[0] && level[1] && upright[2] && level[3];
    if (!turns) return null;
    const ys = sides.filter((_, i) => level[i]).map(([a, b]) => (a[1] + b[1]) / 2).toSorted((p, q) => p - q);
    const xs = sides.filter((_, i) => upright[i]).map(([a, b]) => (a[0] + b[0]) / 2).toSorted((p, q) => p - q);
    return { kind: "box", bounds: { x: xs[0], y: ys[0], width: xs[1] - xs[0], height: ys[1] - ys[0] }, radius: 0 };
};

const ellipseOf = (ring: readonly Point[], along: readonly Point[], b: Rect, near: number): Form | null =>
    sharpestTurn(ring) <= ROUND.turn && along.every((p) => ellipseDistance(p, b) <= near) ? { kind: "ellipse", bounds: b } : null;

/** A box with rounded corners: their radius from how far its line passes from its bounds' corners, the middle two of four. */
const roundedBoxOf = (ring: readonly Point[], along: readonly Point[], b: Rect, near: number): Form | null => {
    const corners: Point[] = [
        [b.x, b.y],
        [b.x + b.width, b.y],
        [b.x + b.width, b.y + b.height],
        [b.x, b.y + b.height],
    ];
    const gaps = corners.map((c) => Math.min(...ring.map((p) => distance(p, c)))).toSorted((x, y) => x - y);
    const radius = Math.min(((gaps[1] + gaps[2]) / 2) * RADIUS_PER_GAP, FIT.corner * Math.min(b.width, b.height));
    const area = b.width * b.height - (4 - Math.PI) * radius * radius;
    const fits = Math.abs(signedArea(ring)) >= FIT.area * area && along.every((p) => boxDistance(p, b, radius) <= near);
    return fits ? { kind: "box", bounds: b, radius } : null;
};

/** The box or ellipse a closed line `width` wide draws, if it draws one (see FIT, SQUARE and ROUND). */
export const closedFormOf = (points: readonly Point[], width: number): Form | null => {
    const bounds = isClosed(points) ? boundsOf(points) : null;
    if (!bounds) return null;
    const side = Math.min(bounds.width, bounds.height);
    if (side < FIT.min * width) return null;
    const near = toleranceOf(side, width);
    const along = sampleAlong(points, near);
    return squareBoxOf(simplify(points, near)) ?? ellipseOf(points, along, bounds, near) ?? roundedBoxOf(points, along, bounds, near);
};

/**
 * An arrow's head: two barbs, each `min` to `max` degrees off the line
 * back along the shaft, one either side, longer than two pen widths and no
 * longer than `share` of the shaft. Hand-drawn barbs meet within `reach` of
 * the shaft's length of its end (two pen widths at least): a live drawing
 * of a whiteboard put its arrow's head 22% of the shaft past its end. A shaft turning
 * more than `turn` degrees anywhere is no arrow the board's tool draws: it
 * would round the corner off.
 */
const HEAD = { min: 15, max: 75, share: 0.6, reach: 0.25, turn: 45 } as const;

const lengthOf = (points: readonly Point[]) => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);

/** A barb: where it leaves the head's apex, and where it ends. */
type Barb = { from: Point; to: Point };

/**
 * The barbs of a piece of an arrow's head near `tip`: one from the apex, or
 * both as one line, straight or curved, through it. The apex is the point
 * furthest on, `back` pointing the other way: a barb's far end may lie
 * nearer the tip than the apex does. Null if the piece does not reach the
 * tip.
 */
const barbsOf = (piece: readonly Point[], tip: Point, back: Point, reach: number): Barb[] | null => {
    const near = piece.map((_, i) => i).filter((i) => distance(piece[i], tip) <= reach);
    if (near.length === 0) return null;
    const ahead = (p: Point) => -((p[0] - tip[0]) * back[0] + (p[1] - tip[1]) * back[1]);
    const apex = near.reduce((a, b) => (ahead(piece[b]) > ahead(piece[a]) ? b : a));
    const ends = [...(apex > 0 ? [piece[0]] : []), ...(apex < piece.length - 1 ? [piece[piece.length - 1]] : [])];
    return ends.map((to) => ({ from: piece[apex], to }));
};

/** Whether `pieces` are two barbs at the shaft's last point: a head, as HEAD has it. */
const headedAt = (shaft: readonly Point[], pieces: readonly (readonly Point[])[], width: number): boolean => {
    const tip = shaft[shaft.length - 1];
    const length = lengthOf(shaft);
    const behind = shaft.findLast((p) => distance(p, tip) > 2 * width) ?? shaft[0];
    const back: Point = [(behind[0] - tip[0]) / distance(behind, tip), (behind[1] - tip[1]) / distance(behind, tip)];
    const found = pieces.map((piece) => barbsOf(piece, tip, back, Math.max(2 * width, HEAD.reach * length)));
    if (found.some((barbs) => barbs === null)) return false;
    const barbs = found.flatMap((b) => b ?? []);
    const fits = ({ from, to }: Barb) => {
        const [bx, by, long] = [to[0] - from[0], to[1] - from[1], distance(from, to)];
        const angle = (Math.acos(Math.max(-1, Math.min(1, (bx * back[0] + by * back[1]) / long))) * 180) / Math.PI;
        return long > 2 * width && long <= HEAD.share * length && angle >= HEAD.min && angle <= HEAD.max;
    };
    const side = ({ from, to }: Barb) => Math.sign(back[0] * (to[1] - from[1]) - back[1] * (to[0] - from[0]));
    return barbs.length === 2 && barbs.every(fits) && side(barbs[0]) * side(barbs[1]) < 0;
};

/**
 * The arrow a shape's lines draw, if they are a shaft and a head at one end
 * of it (see HEAD), as the shaft running to its head. `width` is the pen's.
 */
export const arrowOf = (lines: readonly (readonly Point[])[], width: number): Arrow | null => {
    if (lines.length < 2 || lines.length > 3 || lines.some(isClosed)) return null;
    const shaft = lines.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a));
    const pieces = lines.filter((line) => line !== shaft);
    const straight = simplify(shaft, width);
    if (sharpestTurn(straight) > HEAD.turn) return null;
    const run = [straight, straight.toReversed()].find((s) => headedAt(s, pieces, width));
    return run ? { kind: "arrow", points: run } : null;
};

/** Whether two colours are one pen: the same, or both grey or black, which the board draws alike in its own ink. */
const samePen = (a: string, b: string) => a === b || (isGrey(a) && isGrey(b));

/**
 * An element's primitives with its line's markers joined to the line when
 * they are lines in its pen, such as an arrow's head: one shape, so the
 * arrow is found whole and its head goes on the board with it.
 */
export const withHeads = (primitives: readonly Primitive[]): Primitive[] => {
    const [line, ...marks] = primitives;
    if (line?.kind !== "shape" || line.fill || !line.stroke || marks.length === 0) return [...primitives];
    const pen = line.stroke.paint.color;
    const heads = marks.flatMap((mark) =>
        mark.kind === "shape" && mark.marker && !mark.fill && mark.stroke?.dash === "solid" && samePen(mark.stroke.paint.color, pen) ? [mark] : []
    );
    return heads.length === marks.length ? [{ ...line, outline: [...line.outline, ...heads.flatMap((head) => head.outline)] }] : [...primitives];
};
