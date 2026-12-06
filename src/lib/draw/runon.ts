/**
 * A line the model runs on with: stuck on one step, it writes point after
 * point the same step apart until the line would leave the picture. The
 * line is the picture's own up to where that begins.
 */

import type { ShapePrimitive } from "../svg/scene.ts";
import type { Point, Rect } from "./geometry.ts";

/**
 * A run-on ends a line with `steps` steps or more, each within `even` of
 * the last one's length of it, and one step more would leave the picture.
 * The line's very last step may be a shorter one, cut off at the edge.
 * The model also traces a real straight edge in steps as even, up to 11 of
 * them in 210 saved drawings, so only a run that goes on to the picture's
 * edge counts: there it cut the two run-ons, of 37 steps and 55, and no
 * other line.
 */
const RUN_ON = { steps: 8, even: 0.1 } as const;

const lengthOf = ([x, y]: Point) => Math.hypot(x, y);

const isInside = ([x, y]: Point, area: Rect) => x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height;

/** How many of an open line's points are its own: all of them, or those up to where it runs on (see RUN_ON). */
const ownPoints = (points: readonly Point[], picture: Rect): number => {
    const steps = points.slice(1).map((to, i): Point => [to[0] - points[i][0], to[1] - points[i][1]]);
    const cutOff = steps.length >= 2 && lengthOf(steps[steps.length - 1]) < lengthOf(steps[steps.length - 2]);
    const whole = cutOff ? steps.slice(0, -1) : steps;
    const step = whole.at(-1);
    if (!step || lengthOf(step) === 0) return points.length;
    const slack = RUN_ON.even * lengthOf(step);
    // The run begins after the last step unlike it; a line even from its start has no part of its own to keep.
    const before = whole.findLastIndex(([x, y]) => Math.abs(x - step[0]) > slack || Math.abs(y - step[1]) > slack);
    if (before === -1 || whole.length - before - 1 < RUN_ON.steps) return points.length;
    const end = points[points.length - 1];
    return isInside([end[0] + step[0], end[1] + step[1]], picture) ? points.length : before + 2;
};

/** The shape with each line that runs on cut where the run-on begins; the shape itself when none does. */
export const withoutRunOns = (shape: ShapePrimitive, picture: Rect): ShapePrimitive => {
    // A fill's outline closes on itself wherever it ends.
    if (shape.fill) return shape;
    const own = shape.outline.map((line) => (line.closed ? line.points.length : ownPoints(line.points, picture)));
    if (own.every((count, i) => count === shape.outline[i].points.length)) return shape;
    return { ...shape, outline: shape.outline.map((line, i) => ({ ...line, points: line.points.slice(0, own[i]) })) };
};
