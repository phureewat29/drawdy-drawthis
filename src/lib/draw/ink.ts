/**
 * Where a shape puts its ink, on a coarse grid, so a shape drawn again a
 * unit or two off can be told from a new one.
 */

import { flatten, transformSubpaths, type Polyline } from "../svg/path.ts";
import { outlineOf } from "../svg/shapes.ts";
import type { Matrix } from "../svg/transform.ts";
import type { Rect } from "./geometry.ts";

/** The grid ink goes on: square cells `size` wide, counted from the canvas corner at `x`, `y`. */
export type InkGrid = { size: number; x: number; y: number };

export type Ink = {
    box: Rect;
    lines: Polyline[];
    /** How long its lines are, all told. */
    length: number;
    /** The cells its lines pass through, worked out when first needed: most shapes are never near another to compare. */
    cells: Set<number> | null;
};

/** Cells are numbered row by row, with room for this many on each side of the canvas corner. */
const REACH = 1 << 13;
const COLUMNS = 2 * REACH;
/** A cell and the eight around it, as steps in cell numbers, nearest first. */
const AROUND = [0, -1, 1, -COLUMNS, COLUMNS, -COLUMNS - 1, -COLUMNS + 1, COLUMNS - 1, COLUMNS + 1];

/**
 * The ink of the shape element `name` drawn through `matrix`, or null when
 * it draws nothing or its larger side is outside `sizes`.
 */
export const inkOf = (name: string, attrs: Record<string, string>, matrix: Matrix, grid: InkGrid, sizes: { smallest: number; largest: number }): Ink | null => {
    const lines = flatten(transformSubpaths(outlineOf(name, attrs), matrix), grid.size / 2);
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    let length = 0;
    for (const { points, closed } of lines)
        points.forEach(([x, y], i) => {
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            if (y > bottom) bottom = y;
            const next = points[i + 1] ?? (closed ? points[0] : null);
            if (next) length += Math.hypot(next[0] - x, next[1] - y);
        });
    const side = Math.max(right - left, bottom - top);
    // Written this way round, the test also turns away no points, and sizes that came out NaN or endless.
    if (!(side >= sizes.smallest && side <= sizes.largest)) return null;
    return { box: { x: left, y: top, width: right - left, height: bottom - top }, lines, length, cells: null };
};

const cellsOf = (ink: Ink, grid: InkGrid): Set<number> => {
    if (ink.cells) return ink.cells;
    const cells = new Set<number>();
    const mark = (x: number, y: number) => {
        const column = Math.floor((x - grid.x) / grid.size) + REACH;
        const row = Math.floor((y - grid.y) / grid.size) + REACH;
        if (column > 0 && row > 0 && column < COLUMNS - 1 && row < COLUMNS - 1) cells.add(row * COLUMNS + column);
    };
    for (const { points, closed } of ink.lines) {
        if (points.length === 0) continue;
        mark(points[0][0], points[0][1]);
        const ends = closed && points.length > 1 ? points.length + 1 : points.length;
        // Steps along each segment no longer than a cell, so every cell it crosses is marked or has a marked neighbour.
        for (let i = 1; i < ends; i++) {
            const [a, b] = [points[i - 1], points[i % points.length]];
            const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / grid.size));
            for (let k = 1; k <= steps; k++) mark(a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps);
        }
    }
    ink.cells = cells;
    return cells;
};

/** Whether `cell` or one around it is among `cells`. */
const touches = (cells: Set<number>, cell: number) => {
    for (const step of AROUND) if (cells.has(cell + step)) return true;
    return false;
};

/** Whether at least `share` of `a` lies on `b`, give or take a cell, stopping as soon as too much has missed. */
const liesOn = (a: Set<number>, b: Set<number>, share: number) => {
    let misses = a.size - Math.ceil(share * a.size - 1e-9);
    for (const cell of a) if (!touches(b, cell) && --misses < 0) return false;
    return true;
};

/** Whether two boxes meet once each is widened by `gap`. */
const meet = (a: Rect, b: Rect, gap: number) =>
    a.x - gap <= b.x + b.width + gap && b.x - gap <= a.x + a.width + gap && a.y - gap <= b.y + b.height + gap && b.y - gap <= a.y + a.height + gap;

/**
 * Whether `a` and `b` trace the same lines: at least `share` of each lies on
 * the other. A part of a shape is not the shape drawn again, nor is a shape
 * drawn around it; the same box drawn twice a little apart is.
 */
export const sameInk = (a: Ink, b: Ink, share: number, grid: InkGrid): boolean => {
    // Lines that lie on each other are about as long: twice as long, give or take a cell each way, is never the same.
    const slack = 4 * grid.size;
    if (!meet(a.box, b.box, grid.size) || a.length > 2 * b.length + slack || b.length > 2 * a.length + slack) return false;
    const mine = cellsOf(a, grid);
    const theirs = cellsOf(b, grid);
    return mine.size > 0 && theirs.size > 0 && liesOn(mine, theirs, share) && liesOn(theirs, mine, share);
};
