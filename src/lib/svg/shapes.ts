/** SVG's basic shapes as path outlines, following the spec's equivalent paths. */

import { arcToCubics, parsePath, type Segment, type Subpath } from "./path.ts";
import { parseNumbers, type Point } from "./transform.ts";

/** A length attribute in user units; percentages and units other than px count as plain numbers. */
export const length = (value: string | undefined, fallback = 0): number => {
    const n = parseFloat(value ?? "");
    return Number.isFinite(n) ? n : fallback;
};

/** A full ellipse as four arcs, so it flattens like any curve. */
const ellipseOutline = (cx: number, cy: number, rx: number, ry: number): Subpath | null => {
    if (!(rx > 0 && ry > 0)) return null;
    const start: Point = [cx + rx, cy];
    const quarter: Point[] = [
        [cx, cy + ry],
        [cx - rx, cy],
        [cx, cy - ry],
        [cx + rx, cy],
    ];
    const segments: Segment[] = [];
    let pen = start;
    for (const to of quarter) {
        segments.push(...arcToCubics(pen, rx, ry, 0, 0, 1, to));
        pen = to;
    }
    return { start, segments, closed: true };
};

const rectOutline = (attrs: Record<string, string>): Subpath | null => {
    const x = length(attrs.x);
    const y = length(attrs.y);
    const w = length(attrs.width);
    const h = length(attrs.height);
    if (!(w > 0 && h > 0)) return null;
    // A missing rx or ry takes the other's value; both are capped at half the side.
    const rxRaw = attrs.rx !== undefined ? length(attrs.rx) : undefined;
    const ryRaw = attrs.ry !== undefined ? length(attrs.ry) : undefined;
    const rx = Math.min(Math.max(0, rxRaw ?? ryRaw ?? 0), w / 2);
    const ry = Math.min(Math.max(0, ryRaw ?? rxRaw ?? 0), h / 2);
    if (rx === 0 || ry === 0) {
        return {
            start: [x, y],
            segments: [
                { kind: "L", to: [x + w, y] },
                { kind: "L", to: [x + w, y + h] },
                { kind: "L", to: [x, y + h] },
            ],
            closed: true,
        };
    }
    const segments: Segment[] = [];
    const corner = (from: Point, to: Point) => segments.push(...arcToCubics(from, rx, ry, 0, 0, 1, to));
    segments.push({ kind: "L", to: [x + w - rx, y] });
    corner([x + w - rx, y], [x + w, y + ry]);
    segments.push({ kind: "L", to: [x + w, y + h - ry] });
    corner([x + w, y + h - ry], [x + w - rx, y + h]);
    segments.push({ kind: "L", to: [x + rx, y + h] });
    corner([x + rx, y + h], [x, y + h - ry]);
    segments.push({ kind: "L", to: [x, y + ry] });
    corner([x, y + ry], [x + rx, y]);
    return { start: [x + rx, y], segments, closed: true };
};

const pointsOutline = (text: string | undefined, closed: boolean): Subpath | null => {
    const n = parseNumbers(text ?? "");
    if (n.length < 4) return null;
    const pts: Point[] = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
    return { start: pts[0], segments: pts.slice(1).map((to) => ({ kind: "L" as const, to })), closed };
};

/** The outline of a shape element in its own user space, or [] when it draws nothing. */
export const outlineOf = (name: string, attrs: Record<string, string>): Subpath[] => {
    const one = (s: Subpath | null) => (s ? [s] : []);
    switch (name) {
        case "path":
            return parsePath(attrs.d ?? "");
        case "rect":
            return one(rectOutline(attrs));
        case "circle": {
            const r = length(attrs.r);
            return one(ellipseOutline(length(attrs.cx), length(attrs.cy), r, r));
        }
        case "ellipse": {
            // `rx="auto"` takes the other radius.
            const rx = attrs.rx === "auto" ? length(attrs.ry) : length(attrs.rx);
            const ry = attrs.ry === "auto" ? rx : length(attrs.ry);
            return one(ellipseOutline(length(attrs.cx), length(attrs.cy), rx, ry));
        }
        case "line":
            return [
                {
                    start: [length(attrs.x1), length(attrs.y1)],
                    segments: [{ kind: "L", to: [length(attrs.x2), length(attrs.y2)] }],
                    closed: false,
                },
            ];
        case "polyline":
            return one(pointsOutline(attrs.points, false));
        case "polygon":
            return one(pointsOutline(attrs.points, true));
        default:
            return [];
    }
};

export const SHAPE_ELEMENTS = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
