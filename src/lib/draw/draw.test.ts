import { describe, expect, it } from "@jest/globals";
import { clipPolygon, clipPolyline, forSpline, simplify, type Point } from "./geometry.ts";
import { hatch } from "./hatch.ts";
import { ADAPTIVE_INK, legible, passesForBoard, penFor } from "./color.ts";
import { penUnit, planPrimitive } from "./plan.ts";
import { createSketcher, pictureArea } from "./sketcher.ts";

const square = (x: number, y: number, size: number): Point[] => [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
];

const FRAME = { x: 0, y: 0, width: 600, height: 600 };

describe("geometry", () => {
    it("clips polygons and polylines to a rect", () => {
        expect(clipPolygon(square(-10, -10, 20), { x: 0, y: 0, width: 100, height: 100 })).toHaveLength(4);
        expect(clipPolygon(square(200, 200, 10), { x: 0, y: 0, width: 100, height: 100 })).toEqual([]);
        const runs = clipPolyline(
            [
                [-10, 5],
                [50, 5],
                [50, 200],
                [60, 200],
                [60, 50],
            ],
            { x: 0, y: 0, width: 100, height: 100 }
        );
        expect(runs).toEqual([
            [
                [0, 5],
                [50, 5],
                [50, 100],
            ],
            [
                [60, 100],
                [60, 50],
            ],
        ]);
    });

    it("simplifies collinear points away", () => {
        expect(
            simplify(
                [
                    [0, 0],
                    [1, 0.01],
                    [2, 0],
                    [2, 5],
                ],
                0.1
            )
        ).toEqual([
            [0, 0],
            [2, 0],
            [2, 5],
        ]);
    });
});

describe("hatch", () => {
    const options = { angle: 0, spacing: 10, inset: 0, fillRule: "nonzero" as const, maxJump: 30 };

    it("fills a square with one zig-zag stroke", () => {
        const chains = hatch([square(0, 0, 100)], options);
        expect(chains).toHaveLength(1);
        // Ten rows, two points each, alternating direction.
        expect(chains[0]).toHaveLength(20);
        expect(chains[0][1][0]).toBe(100);
        expect(chains[0][2][0]).toBe(100);
    });

    it("leaves a hole empty with either fill rule", () => {
        const outer = square(0, 0, 100);
        const hole = square(30, 30, 40).reverse();
        for (const fillRule of ["nonzero", "evenodd"] as const) {
            const points = hatch([outer, hole], { ...options, fillRule }).flat();
            const inHole = points.filter(([x, y]) => x > 31 && x < 69 && y > 31 && y < 69);
            expect(inHole).toEqual([]);
        }
    });

    it("splits strokes where a region forks", () => {
        // A U shape: two arms joined at the bottom.
        const u: Point[] = [
            [0, 0],
            [30, 0],
            [30, 70],
            [70, 70],
            [70, 0],
            [100, 0],
            [100, 100],
            [0, 100],
        ];
        expect(hatch([u], options).length).toBeGreaterThanOrEqual(2);
    });

    it("puts one stroke through a region thinner than a row", () => {
        expect(hatch([square(0, 2, 3)], options)).toHaveLength(1);
    });
});

/** Points along Drawdy's spline through `w` (its catmullRomToBezier, sampled). */
const splinePoints = (w: Point[], steps = 24): Point[] => {
    const n = w.length;
    const at = (i: number) => w[Math.min(n - 1, Math.max(0, i))];
    const out: Point[] = [];
    for (let i = 0; i < n - 1; i++) {
        const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
        const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        for (let k = 0; k <= steps; k++) {
            const t = k / steps, u = 1 - t;
            out.push([
                u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0],
                u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1],
            ]);
        }
    }
    return out;
};

/** How far `p` is from the polyline. */
const offLine = (p: Point, line: Point[]) =>
    Math.min(
        ...line.slice(1).map((b, i) => {
            const a = line[i];
            const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
            const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
            return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
        })
    );

describe("spline strokes", () => {
    // A hatch-like zig-zag: long rows joined by short steps, all sharp turns.
    const zigzag: Point[] = [[0, 0], [300, 0], [300, 5], [0, 5], [0, 10], [300, 10]];

    it("would overshoot sharp corners without extra points", () => {
        const worst = Math.max(...splinePoints(zigzag).map((p) => offLine(p, zigzag)));
        expect(worst).toBeGreaterThan(20);
    });

    it("stays within the corner radius of the line with them", () => {
        const pinned = forSpline(zigzag, 0.7);
        expect(pinned[0]).toEqual(zigzag[0]);
        expect(pinned.at(-1)).toEqual(zigzag.at(-1));
        expect(pinned.length).toBeLessThan(zigzag.length * 12);
        const worst = Math.max(...splinePoints(pinned).map((p) => offLine(p, zigzag)));
        expect(worst).toBeLessThan(0.7);
    });

    it("leaves short segments alone", () => {
        expect(forSpline([[0, 0], [1, 0], [1, 1]], 0.7)).toEqual([[0, 0], [1, 0], [1, 1]]);
    });

    it("adds nothing to straight runs and gentle curves", () => {
        const circle = Array.from({ length: 65 }, (_, i): Point => [100 * Math.cos((i / 64) * 2 * Math.PI), 100 * Math.sin((i / 64) * 2 * Math.PI)]);
        circle[64] = circle[0];
        expect(forSpline(circle, 0.7)).toHaveLength(circle.length);
        expect(forSpline([[0, 0], [100, 0], [400, 0]], 0.7).length).toBeLessThan(8);
    });
});

describe("pen sizes", () => {
    const frameOf = (size: number) => ({ x: 0, y: 0, width: size, height: size });

    it("grow with the square root of the drawing's size, not the size itself", () => {
        expect(penUnit(frameOf(600))).toBeCloseTo(1);
        expect(penUnit(frameOf(2400))).toBeCloseTo(2);
        expect(penUnit(frameOf(150))).toBeCloseTo(0.5);
    });

    it("squeeze the picture's own line widths toward a normal pen", () => {
        const widthOf = (svgWidth: number) => {
            const line = { kind: "shape" as const, outline: [{ points: [[0, 300], [600, 300]] as Point[], closed: false }], fill: null, fillRule: "nonzero" as const, stroke: { paint: { color: "#c00", alpha: 1 }, width: svgWidth, dash: "solid" as const } };
            return planPrimitive(line, 0, { style: "sketch", colorMode: "true", theme: "light", frame: FRAME }).strokes[0].width;
        };
        expect(widthOf(0.2)).toBeCloseTo(0.8); // a hairline still shows
        expect(widthOf(1.4)).toBeCloseTo(1.4); // a normal line stays as it is
        expect(widthOf(5.6)).toBeCloseTo(2.8); // four times as wide comes out twice as wide
        expect(widthOf(60)).toBeCloseTo(6); // a band is capped
    });
});

describe("plan", () => {
    const shape = (fill: string, outline: Point[], stroke?: string) => ({
        kind: "shape" as const,
        outline: [{ points: outline, closed: true }],
        fill: { color: fill, alpha: 1 },
        fillRule: "nonzero" as const,
        stroke: stroke ? { paint: { color: stroke, alpha: 1 }, width: 2, dash: "solid" as const } : null,
    });

    it("draws only outlines as a sketch, and adds fill strokes otherwise", () => {
        const s = shape("#cc0000", square(100, 100, 100));
        const sketch = planPrimitive(s, 0, { style: "sketch", colorMode: "true", theme: "light", frame: FRAME }).strokes;
        const hatched = planPrimitive(s, 0, { style: "hatch", colorMode: "true", theme: "light", frame: FRAME }).strokes;
        const painted = planPrimitive(s, 0, { style: "paint", colorMode: "true", theme: "light", frame: FRAME }).strokes;
        expect(sketch).toHaveLength(1);
        expect(hatched.length).toBeGreaterThan(1);
        // Ink laid down: each stroke's length times its width.
        const ink = (strokes: typeof painted) =>
            strokes.reduce((n, st) => n + st.width * st.points.slice(1).reduce((d, p, i) => d + Math.hypot(p[0] - st.points[i][0], p[1] - st.points[i][1]), 0), 0);
        expect(ink(painted)).toBeGreaterThan(2 * ink(hatched));
        expect(painted.every((st) => st.color === "#cc0000")).toBe(true);
    });

    it("skips white paper behind the drawing", () => {
        const paper = shape("#ffffff", square(0, 0, 600));
        expect(planPrimitive(paper, 0, { style: "paint", colorMode: "true", theme: "dark", frame: FRAME }).strokes).toEqual([]);
    });

    it("draws a drawing's black and grey in theme ink, at any size", () => {
        const wedge = shape("#050504", [
            [300, 300],
            [320, 300],
            [330, 420],
            [290, 420],
        ]);
        const region = shape("#101010", square(0, 0, 300), "#000000");
        for (const s of [wedge, region]) {
            const strokes = planPrimitive(s, 0, { style: "hatch", colorMode: "ink", theme: "dark", frame: FRAME }).strokes;
            expect(strokes.length).toBeGreaterThan(1);
            expect(strokes.every((st) => st.color === ADAPTIVE_INK && st.opacity > 0.5)).toBe(true);
        }
        // A grey is ink at part strength, so it stays lighter than black in either theme.
        const grey = penFor("#999999", "ink", "dark");
        expect(grey.color).toBe(ADAPTIVE_INK);
        expect(grey.alpha).toBeGreaterThan(0.3);
        expect(grey.alpha).toBeLessThan(0.6);
    });

    it("lifts dark colours on a dark board and deepens pale ones on a light board", () => {
        const lightness = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
        expect(penFor("#111111", "true", "dark").color).not.toBe("#111111");
        expect(lightness(legible("#111111", "dark"))).toBeGreaterThan(3 * 85);
        expect(lightness(legible("#ffffaa", "light"))).toBeLessThan(lightness("#ffffaa"));
        // Colours that already read are left alone, and shades keep their order.
        expect(legible("#ff8800", "dark")).toBe("#ff8800");
        expect(legible("#cc0000", "light")).toBe("#cc0000");
        expect(lightness(legible("#202020", "dark"))).toBeLessThan(lightness(legible("#505050", "dark")));
        // Hue survives the lift.
        const navy = legible("#000060", "dark");
        expect(parseInt(navy.slice(5, 7), 16)).toBeGreaterThan(parseInt(navy.slice(1, 3), 16));
    });

    it("skips what the board already shows", () => {
        expect(passesForBoard("#000000", "dark")).toBe(true);
        expect(passesForBoard("#000000", "light")).toBe(false);
        expect(passesForBoard("#000060", "dark")).toBe(false);
        const space = shape("#020204", square(0, 0, 600));
        expect(planPrimitive(space, 0, { style: "hatch", colorMode: "ink", theme: "dark", frame: FRAME }).strokes).toEqual([]);
        expect(planPrimitive(space, 0, { style: "hatch", colorMode: "ink", theme: "light", frame: FRAME }).strokes.length).toBeGreaterThan(0);
        const sky = shape("#0a0a0a", square(0, 0, 300));
        expect(planPrimitive(sky, 0, { style: "paint", colorMode: "true", theme: "dark", frame: FRAME }).strokes).toEqual([]);
    });
});

describe("sketcher", () => {
    const SVG = `<svg viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="80" fill="#3366cc" stroke="#000"/><circle cx="150" cy="50" r="30" fill="orange"/><text x="100" y="95" text-anchor="middle" font-size="8">Hi</text></svg>`;

    it("draws the same strokes however the text is streamed", () => {
        const options = { frame: FRAME, style: "hatch" as const, colorMode: "ink" as const, theme: "dark" as const };
        const whole = createSketcher(options).feed(SVG);
        const sketcher = createSketcher(options);
        const parts = [...SVG].map((ch) => sketcher.feed(ch));
        expect({ strokes: parts.flatMap((p) => p.strokes), labels: parts.flatMap((p) => p.labels) }).toEqual(whole);
        expect(sketcher.elements()).toBe(3);
        expect(sketcher.finished()).toBe(true);
    });

    it("fits the canvas inside the frame, centred", () => {
        const sketcher = createSketcher({ frame: FRAME, style: "sketch", colorMode: "true", theme: "light" });
        sketcher.feed(SVG.slice(0, 40));
        expect(sketcher.drawing()).toEqual({ x: 0, y: 150, width: 600, height: 300 });
        const { labels } = sketcher.feed(SVG.slice(40));
        expect(labels).toHaveLength(1);
        expect(labels[0].align).toBe("center");
    });

    it("finds the picture inside a square canvas drawn around its grey bars", () => {
        const frame = { x: 0, y: 0, width: 300, height: 200 };
        const sketcher = createSketcher({ frame, style: "sketch", colorMode: "true", theme: "light" });
        // A 3:2 picture centred in 2048²: rows 341⅓ to 1706⅔ hold the picture.
        const { strokes } = sketcher.feed(
            `<svg viewBox="0 0 2048 2048"><rect x="0" y="341.33" width="2048" height="1365.33" fill="none" stroke="#c00"/></svg>`
        );
        expect(sketcher.drawing()).toEqual(frame);
        const xs = strokes.flatMap((s) => s.points.map((p) => p[0]));
        const ys = strokes.flatMap((s) => s.points.map((p) => p[1]));
        expect(Math.min(...xs)).toBeCloseTo(0, 0);
        expect(Math.max(...xs)).toBeCloseTo(300, 0);
        expect(Math.min(...ys)).toBeCloseTo(0, 0);
        expect(Math.max(...ys)).toBeCloseTo(200, 0);
        expect(pictureArea({ x: 0, y: 0, width: 1536, height: 1024 }, 1.5)).toEqual({ x: 0, y: 0, width: 1536, height: 1024 });
        expect(pictureArea({ x: 0, y: 0, width: 100, height: 100 }, 0.5)).toEqual({ x: 25, y: 0, width: 50, height: 100 });
    });

    it("notices the model repeating itself", () => {
        const sketcher = createSketcher({ frame: FRAME, style: "sketch", colorMode: "true", theme: "light" });
        sketcher.feed(`<svg viewBox="0 0 10 10">` + `<path d="M1 1L5 5" stroke="red"/>`.repeat(12));
        expect(sketcher.repeating()).toBe(true);
    });
});
