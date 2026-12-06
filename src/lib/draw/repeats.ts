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
 * a wall, is a detail on it. Earlier strokes are kept by the cells of a
 * grid `cell` board units wide that they touch.
 */
const ON_TOP = { slack: 0.25, min: 0.25, thin: 0.5, cell: 40 } as const;

/** Whether every point of `points` lies within `d` of the polyline `path`. */
const liesAlong = (points: readonly Point[], path: readonly Point[], d: number) =>
    points.every((p) => path.some((q, i) => (i === 0 ? path.length === 1 && Math.hypot(p[0] - q[0], p[1] - q[1]) <= d : segmentDistance(p, path[i - 1], q) <= d)));

/** Whether `inner` lies inside `outer` grown by `d`. */
const contains = (outer: Rect, inner: Rect, d: number) =>
    inner.x >= outer.x - d && inner.y >= outer.y - d && inner.x + inner.width <= outer.x + outer.width + d && inner.y + inner.height <= outer.y + outer.height + d;

/** Keeps the strokes drawn so far, to pass over ones that would land on top of them. */
export const createRepeats = () => {
    const cells = new Map<string, { stroke: Stroke; bounds: Rect }[]>();
    /** The grid cells a stroke's bounds touch. */
    const keysOf = (b: Rect) => {
        const keys: string[] = [];
        for (let x = Math.floor(b.x / ON_TOP.cell); x <= Math.floor((b.x + b.width) / ON_TOP.cell); x++) {
            for (let y = Math.floor(b.y / ON_TOP.cell); y <= Math.floor((b.y + b.height) / ON_TOP.cell); y++) keys.push(`${x},${y}`);
        }
        return keys;
    };
    const repeats = (stroke: Stroke, bounds: Rect) => {
        // A stroke it lies on covers its middle.
        const [cx, cy] = [Math.floor((bounds.x + bounds.width / 2) / ON_TOP.cell), Math.floor((bounds.y + bounds.height / 2) / ON_TOP.cell)];
        return (cells.get(`${cx},${cy}`) ?? []).some(({ stroke: under, bounds: area }) => {
            const d = Math.max(ON_TOP.min, ON_TOP.slack * under.width);
            return (
                under.color === stroke.color &&
                stroke.width <= under.width &&
                stroke.width >= ON_TOP.thin * under.width &&
                stroke.opacity <= under.opacity &&
                (under.dash === "solid" || under.dash === stroke.dash) &&
                contains(area, bounds, d) &&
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
                for (const key of keysOf(bounds)) {
                    const here = cells.get(key);
                    if (here) here.push({ stroke, bounds });
                    else cells.set(key, [{ stroke, bounds }]);
                }
                return true;
            }),
    };
};
