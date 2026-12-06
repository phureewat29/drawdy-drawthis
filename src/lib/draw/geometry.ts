/** Plane geometry for strokes: rectangles, clipping, simplification. */

export type Point = readonly [number, number];

export type Rect = { x: number; y: number; width: number; height: number };

export const boundsOf = (points: readonly Point[]): Rect | null => {
    if (points.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
};

/** Signed area by the shoelace formula; positive is clockwise on screen (y down). */
export const signedArea = (ring: readonly Point[]): number => {
    let sum = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    }
    return sum / 2;
};

/** Clips a closed polygon to `rect` (Sutherland–Hodgman); [] when nothing is left. */
export const clipPolygon = (ring: readonly Point[], rect: Rect): Point[] => {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    type Edge = { inside: (p: Point) => boolean; cross: (a: Point, b: Point) => Point };
    const at = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const edges: Edge[] = [
        { inside: (p) => p[0] >= rect.x, cross: (a, b) => at(a, b, (rect.x - a[0]) / (b[0] - a[0])) },
        { inside: (p) => p[0] <= right, cross: (a, b) => at(a, b, (right - a[0]) / (b[0] - a[0])) },
        { inside: (p) => p[1] >= rect.y, cross: (a, b) => at(a, b, (rect.y - a[1]) / (b[1] - a[1])) },
        { inside: (p) => p[1] <= bottom, cross: (a, b) => at(a, b, (bottom - a[1]) / (b[1] - a[1])) },
    ];
    let output: Point[] = [...ring];
    for (const edge of edges) {
        if (output.length === 0) break;
        const input = output;
        output = [];
        for (let i = 0; i < input.length; i++) {
            const current = input[i];
            const previous = input[(i + input.length - 1) % input.length];
            if (edge.inside(current)) {
                if (!edge.inside(previous)) output.push(edge.cross(previous, current));
                output.push(current);
            } else if (edge.inside(previous)) {
                output.push(edge.cross(previous, current));
            }
        }
    }
    return output.length >= 3 ? output : [];
};

/** Clips a polyline to `rect` (Liang–Barsky per segment), splitting it where it leaves. */
export const clipPolyline = (points: readonly Point[], rect: Rect): Point[][] => {
    const runs: Point[][] = [];
    let run: Point[] = [];
    const flush = () => {
        if (run.length >= 2) runs.push(run);
        run = [];
    };
    for (let i = 0; i + 1 < points.length; i++) {
        const [x0, y0] = points[i];
        const [x1, y1] = points[i + 1];
        const dx = x1 - x0;
        const dy = y1 - y0;
        let t0 = 0;
        let t1 = 1;
        const tests: [number, number][] = [
            [-dx, x0 - rect.x],
            [dx, rect.x + rect.width - x0],
            [-dy, y0 - rect.y],
            [dy, rect.y + rect.height - y0],
        ];
        let visible = true;
        for (const [p, q] of tests) {
            if (p === 0) {
                if (q < 0) visible = false;
            } else {
                const t = q / p;
                if (p < 0) t0 = Math.max(t0, t);
                else t1 = Math.min(t1, t);
            }
        }
        if (!visible || t0 > t1) {
            flush();
            continue;
        }
        const a: Point = [x0 + dx * t0, y0 + dy * t0];
        const b: Point = [x0 + dx * t1, y0 + dy * t1];
        const last = run[run.length - 1];
        if (!last || t0 > 0 || last[0] !== a[0] || last[1] !== a[1]) {
            flush();
            run.push(a);
        }
        run.push(b);
        if (t1 < 1) flush();
    }
    flush();
    return runs;
};

/** How far `p` is from the segment `a`–`b`. */
export const segmentDistance = (p: Point, a: Point, b: Point): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

/** Whether `p` lies inside the closed `ring` (even–odd). */
export const insidePolygon = (p: Point, ring: readonly Point[]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [a, b] = [ring[i], ring[j]];
        if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
};

/** Whether every point of `points` lies within `d` of the polyline `path`. */
export const liesAlong = (points: readonly Point[], path: readonly Point[], d: number): boolean =>
    points.every((p) => path.some((q, i) => (i === 0 ? path.length === 1 && Math.hypot(p[0] - q[0], p[1] - q[1]) <= d : segmentDistance(p, path[i - 1], q) <= d)));

/** Edges per row of a `RingIndex`: few enough that a point meets only a handful. */
const EDGES_PER_ROW = 4;
/** How much further than its reach an edge is filed, so rounding never leaves out one that `segmentDistance` finds within it. */
const ROW_SLACK = 1e-6;

/** Closed rings, with their edges filed by the rows they span (see `indexRings`). */
export type RingIndex = {
    /** Whether `p` is inside an odd number of the rings, as `insidePolygon` tells ring by ring: inside the shape, holes left out. */
    inside: (p: Point) => boolean;
    /** Whether `p` lies within the index's reach of an edge of the rings, each ring's closing edge included. */
    near: (p: Point) => boolean;
};

/**
 * Closed rings with each edge filed by the rows of the plane it spans, give
 * or take `reach`, so a point is tested only against the edges in its row:
 * the answers testing every edge would give, in a few steps rather than one
 * an edge.
 */
export const indexRings = (rings: readonly (readonly Point[])[], reach = 0): RingIndex => {
    // Each edge runs from the point before to its point, the closing edge first.
    const edges = rings.flatMap((ring) => ring.map((b, i) => [ring[(i + ring.length - 1) % ring.length], b] as const));
    const bounds = boundsOf(rings.flat());
    if (!bounds) return { inside: () => false, near: () => false };
    const pad = reach + ROW_SLACK;
    const top = bounds.y - pad;
    const count = Math.max(1, Math.ceil(edges.length / EDGES_PER_ROW));
    const height = (bounds.height + 2 * pad) / count;
    const rowOf = (y: number) => Math.min(count - 1, Math.max(0, Math.floor((y - top) / height)));
    const rows: (readonly [Point, Point])[][] = Array.from({ length: count }, () => []);
    for (const edge of edges) {
        const [a, b] = edge;
        for (let r = rowOf(Math.min(a[1], b[1]) - pad); r <= rowOf(Math.max(a[1], b[1]) + pad); r++) rows[r].push(edge);
    }
    // A point that isn't a number has no row, and is in and near nothing.
    const at = (p: Point) => rows[rowOf(p[1])] ?? [];
    return {
        inside: (p) => {
            // As `insidePolygon`, the same sums in the same order: only edges across the point's row can count.
            let inside = false;
            for (const [b, a] of at(p)) {
                if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
            }
            return inside;
        },
        near: (p) => at(p).some(([a, b]) => segmentDistance(p, a, b) <= reach),
    };
};

/** Points along a polyline no more than `step` apart, its own points included. */
export const sampleAlong = (points: readonly Point[], step: number): Point[] => {
    const out: Point[] = points.length > 0 ? [points[0]] : [];
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
        for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    return out;
};

/** Extra points along a segment sit this many times further out each step (see `forSpline`). */
const SPLINE_SPREAD = 4;
/** At a sharp turn the first extra point sits this many corner radii away, further on gentle turns. */
const SPLINE_TURN = 4;

/**
 * Points for a Drawdy spline stroke, which runs a Catmull-Rom curve through
 * every point. Through sparse points such a curve strays: past a sharp
 * corner by up to a sixth of the segment before it, and back past a short
 * segment that meets a long one. Extra points near such places, starting
 * close and spreading SPLINE_SPREAD times further each step, hold the curve
 * to within about `radius` of the line. Straight runs and gentle curves get
 * none.
 */
export const forSpline = (points: readonly Point[], radius: number): Point[] => {
    const n = points.length;
    if (n < 3 || radius <= 0) return [...points];
    // Drawdy closes the curve into a loop when the stroke ends where it starts.
    const closed = n > 3 && points[0][0] === points[n - 1][0] && points[0][1] === points[n - 1][1];
    const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
    // The longest piece of line that may touch each point.
    const reach = points.map((_, i) => {
        const end = i === 0 || i === n - 1;
        if (end && !closed) return Infinity;
        const [before, after] = end ? [n - 2, 0] : [i - 1, i];
        const [a, b] = [lengths[before], lengths[after]];
        if (a === 0 || b === 0) return radius / 2;
        const [p, q, r] = [points[before], points[after], points[after + 1]];
        const cos = ((q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1])) / (a * b);
        const turn = Math.acos(Math.max(-1, Math.min(1, cos)));
        const bend = turn < 1e-3 ? Infinity : (SPLINE_TURN * radius) / Math.sin(Math.min(turn, Math.PI / 2));
        return Math.max(radius / 2, Math.min(bend, SPLINE_SPREAD * Math.min(a, b)));
    });
    const out: Point[] = [points[0]];
    for (let i = 1; i < n; i++) {
        const [a, b, length] = [points[i - 1], points[i], lengths[i - 1]];
        const at = (d: number): Point => [a[0] + ((b[0] - a[0]) * d) / length, a[1] + ((b[1] - a[1]) * d) / length];
        const near = (first: number): number[] => {
            const out: number[] = [];
            for (let d = first; d < length / 2; d *= SPLINE_SPREAD) out.push(d);
            return out;
        };
        for (const d of near(reach[i - 1])) out.push(at(d));
        for (const d of near(reach[i]).reverse()) out.push(at(length - d));
        out.push(b);
    }
    return out;
};

/** Ramer–Douglas–Peucker: drops points that move the line less than `tolerance`. */
export const simplify = (points: readonly Point[], tolerance: number): Point[] => {
    if (points.length <= 2) return [...points];
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack: [number, number][] = [[0, points.length - 1]];
    while (stack.length > 0) {
        const [first, last] = stack.pop()!;
        let worst = -1;
        let worstDistance = tolerance;
        for (let i = first + 1; i < last; i++) {
            const d = segmentDistance(points[i], points[first], points[last]);
            if (d > worstDistance) {
                worst = i;
                worstDistance = d;
            }
        }
        if (worst > 0) {
            keep[worst] = 1;
            stack.push([first, worst], [worst, last]);
        }
    }
    return points.filter((_, i) => keep[i] === 1);
};
