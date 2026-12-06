/** Spots the picture model scribbling a line of text as one squiggle over and over: strokes that could be letters, and whether two are the same. */

import type { Polyline } from "../svg/path.ts";
import { sampleAlong, type Point, type Rect } from "./geometry.ts";

export type Glyph = {
    box: Rect;
    /** The middle of its box. */
    x: number;
    y: number;
    /** Its points from the middle of its box, every `hair` or so along it. */
    points: Point[];
    /** Its polyline from the middle of its box, to measure the other way. */
    line: Point[];
};

/** How far a stroke must turn, all told, to look like a letter: a zigzag or a curl, not an arc or a hook. */
const LETTER_TURN = (240 * Math.PI) / 180;
/** Segments within this much of level or upright count as square, so steps and brackets aren't letters. */
const SQUARE = (5 * Math.PI) / 180;

const turnOf = (a: Point, b: Point, c: Point) => {
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
    return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
};

const isStraight = (points: readonly Point[], hair: number) => {
    const start = points[0];
    let [far, reach] = [start, 0];
    for (const p of points) {
        const d = Math.hypot(p[0] - start[0], p[1] - start[1]);
        if (d > reach) [far, reach] = [p, d];
    }
    const [dx, dy] = [far[0] - start[0], far[1] - start[1]];
    return points.every((p) => Math.abs((p[0] - start[0]) * dy - (p[1] - start[1]) * dx) <= hair * (reach || 1));
};

const isSquare = (a: Point, b: Point) => {
    const angle = Math.atan2(Math.abs(b[1] - a[1]), Math.abs(b[0] - a[0]));
    return angle <= SQUARE || angle >= Math.PI / 2 - SQUARE;
};

/** A stroke that starts where the last one ended carries on a line, such as a wavy edge drawn bump by bump; `pen` keeps that end across shapes. */
export const glyphsOf = (lines: readonly Polyline[], hair: number, sizes: { smallest: number; largest: number }, pen: { at: Point | null }): Glyph[] => {
    const out: Glyph[] = [];
    for (const { points, closed } of lines) {
        if (points.length === 0) continue;
        const [start, end] = [points[0], points[points.length - 1]];
        const carriesOn = pen.at !== null && Math.hypot(start[0] - pen.at[0], start[1] - pen.at[1]) <= 2 * hair;
        pen.at = end;
        if (closed || carriesOn || points.length < 3 || Math.hypot(end[0] - start[0], end[1] - start[1]) <= hair) continue;
        let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
        let [turn, square] = [0, true];
        points.forEach((p, i) => {
            if (p[0] < left) left = p[0];
            if (p[0] > right) right = p[0];
            if (p[1] < top) top = p[1];
            if (p[1] > bottom) bottom = p[1];
            if (i > 0 && square) square = isSquare(points[i - 1], p);
            if (i > 1) turn += turnOf(points[i - 2], points[i - 1], p);
        });
        const side = Math.max(right - left, bottom - top);
        if (!(side >= sizes.smallest && side <= sizes.largest) || turn < LETTER_TURN || square || isStraight(points, hair)) continue;
        const [x, y] = [(left + right) / 2, (top + bottom) / 2];
        const line = points.map(([px, py]): Point => [px - x, py - y]);
        out.push({ box: { x: left, y: top, width: right - left, height: bottom - top }, x, y, points: sampleAlong(line, hair), line });
    }
    return out;
};

const distanceTo = (p: Point, line: readonly Point[]) => {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
    }
    return best;
};

const tracks = (a: Glyph, b: Glyph, tolerance: number) => {
    let misses = Math.floor(a.points.length / 10);
    for (const p of a.points) if (distanceTo(p, b.line) > tolerance && --misses < 0) return false;
    return true;
};

export const sameGlyph = (a: Glyph, b: Glyph, tolerance: number): boolean =>
    Math.abs(a.box.width - b.box.width) <= 2 * tolerance &&
    Math.abs(a.box.height - b.box.height) <= 2 * tolerance &&
    tracks(a, b, tolerance) &&
    tracks(b, a, tolerance);
