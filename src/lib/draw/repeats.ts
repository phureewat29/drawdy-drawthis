/**
 * Strokes the model draws on top of ones it already drew: it sometimes
 * writes the same curve three, five, ten times over. Drawing it once looks
 * the same and costs the board far fewer elements.
 */

import { boundsOf, sampleAlong, segmentDistance, type Point, type Rect } from "./geometry.ts";
import type { Stroke } from "./plan.ts";

/**
 * A stroke lies on an earlier one of the same colour when every part of it
 * is within `slack` of that stroke's width (and `min` board units at least)
 * of its line, and it is no wider, no stronger and no more solid: drawn
 * again, it would only darken the line under it. It must be `thin` of that
 * stroke's width at least: a thin line on a thick one, such as a cross on
 * a wall, is a detail on it. Earlier strokes are kept by the cells they
 * touch of a grid `cells` cells across the drawing (40 units at 600 wide),
 * so a stroke across the drawing fills the same few cells at any size.
 */
const ON_TOP = { slack: 0.25, min: 0.25, thin: 0.5, cells: 15 } as const;

/** Whether every point of `points` lies within `d` of the polyline `path`. */
const liesAlong = (points: readonly Point[], path: readonly Point[], d: number) =>
    points.every((p) => path.some((q, i) => (i === 0 ? path.length === 1 && Math.hypot(p[0] - q[0], p[1] - q[1]) <= d : segmentDistance(p, path[i - 1], q) <= d)));

/** Whether `inner` lies inside `outer` grown by `d`. */
const contains = (outer: Rect, inner: Rect, d: number) =>
    inner.x >= outer.x - d && inner.y >= outer.y - d && inner.x + inner.width <= outer.x + outer.width + d && inner.y + inner.height <= outer.y + outer.height + d;

export type Repeats = ReturnType<typeof createRepeats>;

/** How close a stroke must lie to `under` to be on top of it. */
const reachOf = (under: Stroke) => Math.max(ON_TOP.min, ON_TOP.slack * under.width);

/** Keeps the strokes drawn so far in `drawing`, to pass over ones that would land on top of them. */
export const createRepeats = (drawing: Rect) => {
    const cell = Math.max(drawing.width, drawing.height) / ON_TOP.cells || 1;
    const cells = new Map<string, { stroke: Stroke; bounds: Rect }[]>();
    /** The grid cells a stroke's bounds touch, grown by `d`. */
    const keysOf = (b: Rect, d: number) => {
        const keys: string[] = [];
        for (let x = Math.floor((b.x - d) / cell); x <= Math.floor((b.x + b.width + d) / cell); x++) {
            for (let y = Math.floor((b.y - d) / cell); y <= Math.floor((b.y + b.height + d) / cell); y++) keys.push(`${x},${y}`);
        }
        return keys;
    };
    const repeats = (stroke: Stroke, bounds: Rect) => {
        // A stroke it lies on covers its middle, give or take its reach.
        const [cx, cy] = [Math.floor((bounds.x + bounds.width / 2) / cell), Math.floor((bounds.y + bounds.height / 2) / cell)];
        return (cells.get(`${cx},${cy}`) ?? []).some(({ stroke: under, bounds: area }) => {
            const d = reachOf(under);
            return (
                under.color === stroke.color &&
                stroke.width <= under.width &&
                stroke.width >= ON_TOP.thin * under.width &&
                stroke.opacity <= under.opacity &&
                (under.dash === "solid" || under.dash === stroke.dash) &&
                contains(area, bounds, d) &&
                // Its ends first: most strokes fail there, before it is sampled all along.
                liesAlong([stroke.points[0], stroke.points[stroke.points.length - 1]], under.points, d) &&
                liesAlong(sampleAlong(stroke.points, d), under.points, d)
            );
        });
    };
    return {
        /** The strokes not on top of ones drawn before, which are kept from now on. */
        fresh: (strokes: readonly Stroke[]): Stroke[] =>
            strokes.filter((stroke) => {
                const bounds = boundsOf(stroke.points);
                if (!bounds) return true;
                if (repeats(stroke, bounds)) return false;
                for (const key of keysOf(bounds, reachOf(stroke))) {
                    const here = cells.get(key);
                    if (here) here.push({ stroke, bounds });
                    else cells.set(key, [{ stroke, bounds }]);
                }
                return true;
            }),
    };
};
