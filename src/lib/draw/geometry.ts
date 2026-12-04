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

const perpendicularDistance = (p: Point, a: Point, b: Point): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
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
            const d = perpendicularDistance(points[i], points[first], points[last]);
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
