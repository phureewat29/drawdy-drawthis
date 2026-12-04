/**
 * Path geometry: SVG path data to cubic Bézier outlines, affine transforms
 * of those outlines, and flattening them to polylines.
 *
 * Curves are transformed before they are flattened (an affine map keeps a
 * Bézier a Bézier), so flattening happens at the size the strokes are drawn.
 */

import { apply, type Matrix, type Point } from "./transform.ts";

export type Segment = { kind: "L"; to: Point } | { kind: "C"; c1: Point; c2: Point; to: Point };

export type Subpath = { start: Point; segments: Segment[]; closed: boolean };

/** A flattened subpath: points in order; a closed one does not repeat its start. */
export type Polyline = { points: Point[]; closed: boolean };

const isCommand = (ch: string) => /[MmLlHhVvCcSsQqTtAaZz]/.test(ch);

/** Reads numbers (and arc flags) from path data, one at a time. */
const reader = (d: string) => {
    let i = 0;
    const skip = () => {
        while (i < d.length && /[\s,]/.test(d[i])) i++;
    };
    return {
        peekCommand: (): string | null => {
            skip();
            return i < d.length && isCommand(d[i]) ? d[i] : null;
        },
        takeCommand: (): string => {
            skip();
            return d[i++];
        },
        hasNumber: (): boolean => {
            skip();
            return i < d.length && /[-+.\d]/.test(d[i]);
        },
        number: (): number | null => {
            skip();
            const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(d.slice(i, i + 64));
            if (!m) return null;
            i += m[0].length;
            return Number(m[0]);
        },
        flag: (): number | null => {
            skip();
            const ch = d[i];
            if (ch !== "0" && ch !== "1") return null;
            i++;
            return Number(ch);
        },
        done: () => {
            skip();
            return i >= d.length;
        },
        skipJunk: () => {
            i++;
        },
    };
};

/**
 * An elliptical arc from `p0` as cubic Béziers (SVG implementation notes,
 * F.6.5), split so no piece spans more than 90°.
 */
export const arcToCubics = (
    p0: Point,
    rxIn: number,
    ryIn: number,
    angle: number,
    largeArc: number,
    sweep: number,
    to: Point
): Segment[] => {
    let rx = Math.abs(rxIn);
    let ry = Math.abs(ryIn);
    if (rx === 0 || ry === 0 || (p0[0] === to[0] && p0[1] === to[1])) return [{ kind: "L", to }];
    const phi = (angle * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const dx = (p0[0] - to[0]) / 2;
    const dy = (p0[1] - to[1]) / 2;
    const x1 = cos * dx + sin * dy;
    const y1 = -sin * dx + cos * dy;
    const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if (lambda > 1) {
        rx *= Math.sqrt(lambda);
        ry *= Math.sqrt(lambda);
    }
    const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
    const cx1 = (coef * rx * y1) / ry;
    const cy1 = (-coef * ry * x1) / rx;
    const cx = cos * cx1 - sin * cy1 + (p0[0] + to[0]) / 2;
    const cy = sin * cx1 + cos * cy1 + (p0[1] + to[1]) / 2;
    const vAngle = (ux: number, uy: number, vx: number, vy: number) => {
        const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        return a;
    };
    const theta1 = vAngle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
    let delta = vAngle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    if (sweep && delta < 0) delta += 2 * Math.PI;
    const pieces = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
    const step = delta / pieces;
    const k = (4 / 3) * Math.tan(step / 4);
    const at = (t: number): Point => [
        cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin,
        cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos,
    ];
    const deriv = (t: number): Point => [
        -rx * Math.sin(t) * cos - ry * Math.cos(t) * sin,
        -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos,
    ];
    const out: Segment[] = [];
    for (let n = 0; n < pieces; n++) {
        const t0 = theta1 + n * step;
        const t1 = t0 + step;
        const a = at(t0);
        const b = n === pieces - 1 ? to : at(t1);
        const da = deriv(t0);
        const db = deriv(t1);
        out.push({ kind: "C", c1: [a[0] + k * da[0], a[1] + k * da[1]], c2: [b[0] - k * db[0], b[1] - k * db[1]], to: b });
    }
    return out;
};

/** Parses path data; reading stops at the first error, keeping what came before (as browsers do). */
export const parsePath = (d: string): Subpath[] => {
    const r = reader(d);
    const subpaths: Subpath[] = [];
    let current: Subpath | null = null;
    let pen: Point = [0, 0];
    let start: Point = [0, 0];
    // The previous curve's last control point, for S and T reflections.
    let lastCubic: Point | null = null;
    let lastQuad: Point | null = null;

    const begin = (p: Point) => {
        current = { start: p, segments: [], closed: false };
        subpaths.push(current);
        start = p;
        pen = p;
    };
    const ensure = (): Subpath => {
        if (!current) begin(pen);
        return current!;
    };
    const lineTo = (p: Point) => {
        ensure().segments.push({ kind: "L", to: p });
        pen = p;
    };
    const cubicTo = (c1: Point, c2: Point, p: Point) => {
        ensure().segments.push({ kind: "C", c1, c2, to: p });
        pen = p;
    };

    let command = "";
    while (!r.done()) {
        const next = r.peekCommand();
        if (next) {
            command = r.takeCommand();
        } else if (!command || command === "Z" || command === "z") {
            // Numbers with no command to repeat: path data is broken here.
            break;
        }
        const rel = command === command.toLowerCase();
        const base = (p: Point): Point => (rel ? [pen[0] + p[0], pen[1] + p[1]] : p);
        const nums = (n: number): number[] | null => {
            const out: number[] = [];
            for (let i = 0; i < n; i++) {
                const v = r.number();
                if (v === null) return null;
                out.push(v);
            }
            return out;
        };
        const upper = command.toUpperCase();
        if (upper === "Z") {
            if (current) {
                (current as Subpath).closed = true;
                pen = start;
                current = null;
            }
            lastCubic = lastQuad = null;
            continue;
        }
        const arity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 }[upper] ?? 0;
        if (!r.hasNumber()) {
            if (next) continue;
            r.skipJunk();
            continue;
        }
        let args: number[] | null;
        if (upper === "A") {
            const head = nums(3);
            const large = head ? r.flag() : null;
            const sweep = large !== null ? r.flag() : null;
            const tail = sweep !== null ? nums(2) : null;
            args = head && tail && large !== null && sweep !== null ? [...head, large, sweep, ...tail] : null;
        } else {
            args = nums(arity);
        }
        if (!args) break;
        switch (upper) {
            case "M":
                begin(base([args[0], args[1]]));
                // Further pairs after a moveto are linetos.
                command = rel ? "l" : "L";
                lastCubic = lastQuad = null;
                break;
            case "L":
                lineTo(base([args[0], args[1]]));
                lastCubic = lastQuad = null;
                break;
            case "H":
                lineTo([rel ? pen[0] + args[0] : args[0], pen[1]]);
                lastCubic = lastQuad = null;
                break;
            case "V":
                lineTo([pen[0], rel ? pen[1] + args[0] : args[0]]);
                lastCubic = lastQuad = null;
                break;
            case "C": {
                const c1 = base([args[0], args[1]]);
                const c2 = base([args[2], args[3]]);
                const p = base([args[4], args[5]]);
                cubicTo(c1, c2, p);
                lastCubic = c2;
                lastQuad = null;
                break;
            }
            case "S": {
                const c1: Point = lastCubic ? [2 * pen[0] - lastCubic[0], 2 * pen[1] - lastCubic[1]] : pen;
                const c2 = base([args[0], args[1]]);
                const p = base([args[2], args[3]]);
                cubicTo(c1, c2, p);
                lastCubic = c2;
                lastQuad = null;
                break;
            }
            case "Q":
            case "T": {
                const q: Point =
                    upper === "Q"
                        ? base([args[0], args[1]])
                        : lastQuad
                          ? [2 * pen[0] - lastQuad[0], 2 * pen[1] - lastQuad[1]]
                          : pen;
                const p = upper === "Q" ? base([args[2], args[3]]) : base([args[0], args[1]]);
                const from = pen;
                cubicTo(
                    [from[0] + (2 / 3) * (q[0] - from[0]), from[1] + (2 / 3) * (q[1] - from[1])],
                    [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])],
                    p
                );
                lastQuad = q;
                lastCubic = null;
                break;
            }
            case "A": {
                const p = base([args[5], args[6]]);
                for (const seg of arcToCubics(pen, args[0], args[1], args[2], args[3], args[4], p)) {
                    ensure().segments.push(seg);
                }
                pen = p;
                lastCubic = lastQuad = null;
                break;
            }
        }
    }
    return subpaths.filter((s) => s.segments.length > 0 || s.closed);
};

export const transformSubpaths = (subpaths: readonly Subpath[], m: Matrix): Subpath[] =>
    subpaths.map((s) => ({
        start: apply(m, s.start),
        closed: s.closed,
        segments: s.segments.map((seg) =>
            seg.kind === "L"
                ? { kind: "L" as const, to: apply(m, seg.to) }
                : { kind: "C" as const, c1: apply(m, seg.c1), c2: apply(m, seg.c2), to: apply(m, seg.to) }
        ),
    }));

const distanceToLine = (p: Point, a: Point, b: Point): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len;
};

const flattenCubic = (p0: Point, c1: Point, c2: Point, p3: Point, tolerance: number, out: Point[], depth = 0) => {
    if (depth >= 14 || Math.max(distanceToLine(c1, p0, p3), distanceToLine(c2, p0, p3)) <= tolerance) {
        out.push(p3);
        return;
    }
    const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const a = mid(p0, c1);
    const b = mid(c1, c2);
    const c = mid(c2, p3);
    const ab = mid(a, b);
    const bc = mid(b, c);
    const m = mid(ab, bc);
    flattenCubic(p0, a, ab, m, tolerance, out, depth + 1);
    flattenCubic(m, bc, c, p3, tolerance, out, depth + 1);
};

/** Polylines within `tolerance` of the curves (in the outline's own units). */
export const flatten = (subpaths: readonly Subpath[], tolerance: number): Polyline[] =>
    subpaths.map((s) => {
        const points: Point[] = [s.start];
        let pen = s.start;
        for (const seg of s.segments) {
            if (seg.kind === "L") points.push(seg.to);
            else flattenCubic(pen, seg.c1, seg.c2, seg.to, tolerance, points);
            pen = seg.to;
        }
        // A closed outline that returns to its start doesn't need the start twice.
        const last = points[points.length - 1];
        if (s.closed && points.length > 1 && Math.hypot(last[0] - s.start[0], last[1] - s.start[1]) < 1e-9) points.pop();
        return { points, closed: s.closed };
    });
