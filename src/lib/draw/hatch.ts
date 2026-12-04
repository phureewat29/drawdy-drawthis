/**
 * Fills a region with zig-zag strokes, the way a hand hatches with a pencil:
 * parallel scanlines at an angle, each run joined to the next row's run while
 * they overlap, so a region becomes a few long strokes instead of hundreds
 * of short ones.
 */

import type { Point } from "./geometry.ts";

export type HatchOptions = {
    /** Hatch direction in degrees; 0 is horizontal. */
    angle: number;
    /** Distance between rows. */
    spacing: number;
    /** Kept clear of the edge on each end of a row (half the pen width keeps ink inside). */
    inset: number;
    fillRule: "nonzero" | "evenodd";
    /** Longest sideways step allowed when joining one row to the next. */
    maxJump: number;
    /** Points per stroke at most; longer strokes are split. */
    maxPoints?: number;
};

type Edge = { x1: number; y1: number; x2: number; y2: number; yMin: number; yMax: number; dir: 1 | -1 };

type Span = { x0: number; x1: number };

type Chain = { points: Point[]; last: Span; endRight: boolean; extended: boolean };

/** The inside runs of one row, by the fill rule. */
const spansAt = (edges: readonly Edge[], y: number, fillRule: HatchOptions["fillRule"]): Span[] => {
    const hits: { x: number; dir: number }[] = [];
    for (const e of edges) {
        if (y < e.yMin || y >= e.yMax) continue;
        hits.push({ x: e.x1 + ((y - e.y1) * (e.x2 - e.x1)) / (e.y2 - e.y1), dir: e.dir });
    }
    hits.sort((a, b) => a.x - b.x);
    const spans: Span[] = [];
    if (fillRule === "evenodd") {
        for (let i = 0; i + 1 < hits.length; i += 2) spans.push({ x0: hits[i].x, x1: hits[i + 1].x });
        return spans;
    }
    let winding = 0;
    let start = 0;
    for (const hit of hits) {
        const before = winding;
        winding += hit.dir;
        if (before === 0 && winding !== 0) start = hit.x;
        else if (before !== 0 && winding === 0) spans.push({ x0: start, x1: hit.x });
    }
    return spans;
};

export const hatch = (rings: readonly (readonly Point[])[], options: HatchOptions): Point[][] => {
    const { spacing, inset, fillRule, maxJump } = options;
    const maxPoints = options.maxPoints ?? 800;
    if (!(spacing > 0)) return [];
    const rad = (options.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Rotate the region so the hatch runs horizontally, then rotate strokes back.
    const toLocal = ([x, y]: Point): Point => [x * cos + y * sin, -x * sin + y * cos];
    const toWorld = ([x, y]: Point): Point => [x * cos - y * sin, x * sin + y * cos];

    const edges: Edge[] = [];
    let top = Infinity;
    let bottom = -Infinity;
    for (const ring of rings) {
        if (ring.length < 3) continue;
        const local = ring.map(toLocal);
        for (let i = 0; i < local.length; i++) {
            const [x1, y1] = local[i];
            const [x2, y2] = local[(i + 1) % local.length];
            if (y1 === y2) continue;
            edges.push({ x1, y1, x2, y2, yMin: Math.min(y1, y2), yMax: Math.max(y1, y2), dir: y2 > y1 ? 1 : -1 });
            top = Math.min(top, y1, y2);
            bottom = Math.max(bottom, y1, y2);
        }
    }
    if (edges.length === 0) return [];

    // Rows sit on one grid for every region, so neighbouring fills line up.
    const rows: number[] = [];
    for (let k = Math.ceil(top / spacing - 0.5); (k + 0.5) * spacing < bottom; k++) rows.push((k + 0.5) * spacing);
    // A region thinner than one row still gets a stroke through its middle.
    if (rows.length === 0) rows.push((top + bottom) / 2);

    edges.sort((a, b) => a.yMin - b.yMin);
    const done: Point[][] = [];
    let open: Chain[] = [];
    let firstActive = 0;
    const active: Edge[] = [];
    for (const y of rows) {
        while (firstActive < edges.length && edges[firstActive].yMin <= y) active.push(edges[firstActive++]);
        for (let i = active.length - 1; i >= 0; i--) if (active[i].yMax <= y) active.splice(i, 1);
        const spans = spansAt(active, y, fillRule)
            .map((s) => ({ x0: s.x0 + inset, x1: s.x1 - inset }))
            .map((s) => (s.x1 >= s.x0 ? s : { x0: (s.x0 + s.x1) / 2, x1: (s.x0 + s.x1) / 2 }));
        for (const chain of open) chain.extended = false;
        for (const span of spans) {
            // Join the open stroke this run overlaps most, if the step is short.
            let best: Chain | null = null;
            let bestOverlap = 0;
            for (const chain of open) {
                if (chain.extended) continue;
                const overlap = Math.min(chain.last.x1, span.x1) - Math.max(chain.last.x0, span.x0);
                if (overlap < 0) continue;
                const from = chain.endRight ? chain.last.x1 : chain.last.x0;
                const to = chain.endRight ? span.x1 : span.x0;
                if (Math.abs(to - from) > maxJump) continue;
                if (!best || overlap > bestOverlap) {
                    best = chain;
                    bestOverlap = overlap;
                }
            }
            if (best && best.points.length + 2 <= maxPoints) {
                if (best.endRight) best.points.push([span.x1, y], [span.x0, y]);
                else best.points.push([span.x0, y], [span.x1, y]);
                best.endRight = !best.endRight;
                best.last = span;
                best.extended = true;
            } else {
                open.push({ points: [[span.x0, y], [span.x1, y]], last: span, endRight: true, extended: true });
            }
        }
        open = open.filter((chain) => {
            if (chain.extended) return true;
            done.push(chain.points);
            return false;
        });
    }
    done.push(...open.map((c) => c.points));
    return done.map((points) => points.map(toWorld));
};
