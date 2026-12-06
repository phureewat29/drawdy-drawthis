import { describe, expect, it } from "@jest/globals";
import { clipPolygon, clipPolyline, forSpline, indexRings, insidePolygon, segmentDistance, simplify, type Point } from "./geometry.ts";
import { hatch } from "./hatch.ts";
import { ADAPTIVE_INK, legible, penFor } from "./color.ts";
import { followParagraph, inkOf, penUnit, planPrimitive, surfaceOf, type Label, type PlanOptions } from "./plan.ts";
import { createSketcher, pictureArea } from "./sketcher.ts";

const square = (x: number, y: number, size: number): Point[] => [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
];

const FRAME = { x: 0, y: 0, width: 600, height: 600 };
/** Planning on white paper. */
const ON_PAPER = (theme: "light" | "dark" = "light"): PlanOptions => ({ theme, frame: FRAME, surface: "#ffffff" });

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

    it("tells inside and near from a ring index as from every edge", () => {
        // A wobbly ring with a square hole, a bow tie that crosses itself, and a ring of one point.
        const wobbly = Array.from({ length: 200 }, (_, k): Point => {
            const t = (2 * Math.PI * k) / 200;
            const r = 40 * (1 + 0.2 * Math.sin(7 * t));
            return [50 + r * Math.cos(t), 50 + r * Math.sin(t)];
        });
        const rings: Point[][] = [wobbly, square(40, 40, 20).reverse(), [[100, 0], [140, 40], [140, 0], [100, 40]], [[20, 120]]];
        const reach = 2.5;
        const index = indexRings(rings, reach);
        const [wrong, counts] = [[] as Point[], { inside: 0, near: 0 }];
        for (let y = -10.3; y <= 130; y += 1.1) {
            for (let x = -10.3; x <= 150; x += 1.1) {
                const p: Point = [x, y];
                const inside = rings.filter((ring) => insidePolygon(p, ring)).length % 2 === 1;
                const near = rings.some((ring) => ring.some((b, i) => segmentDistance(p, ring[(i + ring.length - 1) % ring.length], b) <= reach));
                if (index.inside(p) !== inside || index.near(p) !== near) wrong.push(p);
                counts.inside += inside ? 1 : 0;
                counts.near += near ? 1 : 0;
            }
        }
        expect(wrong).toEqual([]);
        // The grid finds plenty of both.
        expect(Math.min(counts.inside, counts.near)).toBeGreaterThan(500);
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

    it("draw the picture's own line widths closer to a normal pen, thin ones more so", () => {
        const widthOf = (svgWidth: number) => {
            const line = { kind: "shape" as const, outline: [{ points: [[0, 300], [600, 300]] as Point[], closed: false }], fill: null, fillRule: "nonzero" as const, stroke: { paint: { color: "#c00", alpha: 1 }, width: svgWidth, dash: "solid" as const } };
            return planPrimitive(line, 0, ON_PAPER()).strokes[0].width;
        };
        expect(widthOf(0.2)).toBeCloseTo(0.8); // a hairline still shows
        expect(widthOf(1.4)).toBeCloseTo(1.4); // a normal line stays as it is
        expect(widthOf(0.7)).toBeCloseTo(1.4 * Math.SQRT1_2); // half as wide comes out about 0.7 times as wide
        expect(widthOf(5.6)).toBeCloseTo(1.4 * 4 ** 0.8); // four times as wide comes out three times as wide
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

    /** Ink laid down: each stroke's length times its width. */
    const ink = (strokes: { points: Point[]; width: number }[]) =>
        strokes.reduce((n, st) => n + st.width * st.points.slice(1).reduce((d, p, i) => d + Math.hypot(p[0] - st.points[i][0], p[1] - st.points[i][1]), 0), 0);

    it("fills writing and walls solid, along their length", () => {
        // A wall 8 across and 300 long, and a pen stroke 3 across.
        const wall = shape("#202020", [[100, 100], [400, 100], [400, 108], [100, 108]]);
        const strokes = planPrimitive(wall, 0, ON_PAPER()).strokes;
        expect(ink(strokes)).toBeGreaterThan(300 * 8);
        // A few strokes along the wall, not hundreds across it.
        expect(strokes.length).toBeLessThan(8);
        expect(strokes.every((st) => st.color === ADAPTIVE_INK && st.opacity > 0.9)).toBe(true);
        const pen = shape("#1a3cc0", [[100, 300], [300, 340], [300, 343], [100, 303]]);
        expect(ink(planPrimitive(pen, 0, ON_PAPER()).strokes)).toBeGreaterThan(200 * 3);
    });

    it("gives a pale wash only its edge, and hatches a strong colour", () => {
        const washed = planPrimitive(shape("#dbe9f7", square(100, 100, 200)), 0, ON_PAPER()).strokes;
        expect(washed).toHaveLength(1);
        const strong = planPrimitive(shape("#cc0000", square(100, 100, 200)), 0, ON_PAPER()).strokes;
        expect(ink(strong)).toBeGreaterThan(4 * ink(washed));
        expect(strong.every((st) => st.color === "#cc0000")).toBe(true);
        // A box with a stroke of its own needs no second edge.
        expect(planPrimitive(shape("#dbe9f7", square(100, 100, 200), "#000000"), 0, ON_PAPER()).strokes).toHaveLength(1);
    });

    it("draws a box, an ellipse and an arrow as the board's own, and the rest freehand", () => {
        const lines = (outline: { points: Point[]; closed: boolean }[]) => ({
            kind: "shape" as const,
            outline,
            fill: null,
            fillRule: "nonzero" as const,
            stroke: { paint: { color: "#000000", alpha: 1 }, width: 2, dash: "solid" as const },
        });
        const formsOf = (outline: { points: Point[]; closed: boolean }[]) => planPrimitive(lines(outline), 0, ON_PAPER()).strokes.map((st) => st.form?.kind ?? "freehand");
        // A box's outline goes on as a box, the hatching inside it freehand.
        expect(planPrimitive(shape("#dbe9f7", square(100, 100, 200)), 0, ON_PAPER()).strokes[0].form).toEqual({ kind: "box", bounds: { x: 100, y: 100, width: 200, height: 200 }, radius: 0 });
        const hatched = planPrimitive(shape("#cc0000", square(100, 100, 200)), 0, ON_PAPER()).strokes;
        expect(hatched.filter((st) => st.form).length).toBe(1);
        expect(hatched.length).toBeGreaterThan(1);
        const circle = Array.from({ length: 40 }, (_, i): Point => [300 + 50 * Math.cos((i * Math.PI) / 20), 300 + 50 * Math.sin((i * Math.PI) / 20)]);
        expect(formsOf([{ points: circle, closed: true }])).toEqual(["ellipse"]);
        // A shaft and its head: one arrow, the head the board's own.
        expect(formsOf([{ points: [[100, 300], [400, 300]], closed: false }, { points: [[370, 285], [400, 300], [370, 315]], closed: false }])).toEqual(["arrow"]);
        // A box cut by the drawing's edge, and a zigzag, stay freehand.
        expect(formsOf([{ points: square(500, 100, 200), closed: true }]).every((kind) => kind === "freehand")).toBe(true);
        expect(formsOf([{ points: [[100, 100], [150, 200], [200, 100], [250, 200]], closed: false }])).toEqual(["freehand"]);
    });

    it("draws a hatch pattern as hatching at its own slant, with no edge the picture never drew", () => {
        const hatched = { ...shape("#ef3c32", square(100, 100, 200)), fill: { color: "#ef3c32", alpha: 1, hatch: { angle: 131, spacing: 12 } } };
        const strokes = planPrimitive(hatched, 0, ON_PAPER()).strokes;
        expect(strokes.length).toBeGreaterThan(0);
        // Each stroke zig-zags along rows at the pattern's slant, and none runs round the square's edge.
        const slants = strokes.flatMap((st) => st.points.slice(1).map((p, i) => [p[0] - st.points[i][0], p[1] - st.points[i][1]]));
        const longest = slants.reduce((a, b) => (Math.hypot(b[0], b[1]) > Math.hypot(a[0], a[1]) ? b : a));
        expect(Math.abs(Math.sin(Math.atan2(longest[1], longest[0]) - (131 * Math.PI) / 180))).toBeLessThan(0.05);
        const level = slants.filter(([dx, dy]) => Math.abs(dy) < 0.01 * Math.abs(dx) && Math.abs(dx) > 50);
        expect(level).toEqual([]);
        const pen = planPrimitive(shape("#ef3c32", square(100, 100, 200)), 0, ON_PAPER()).strokes[0].color;
        expect(strokes.every((st) => st.color === pen)).toBe(true);
        // Never closer than the board's own hatching, however fine the pattern.
        const fine = planPrimitive({ ...hatched, fill: { ...hatched.fill, hatch: { angle: 45, spacing: 0.5 } } }, 0, ON_PAPER()).strokes;
        expect(ink(fine)).toBeLessThan(2 * ink(planPrimitive(shape("#cc0000", square(100, 100, 200)), 0, ON_PAPER()).strokes));
        // Hatching over most of the picture is its paper: no hatching, and no new surface for what follows.
        const page = { ...hatched, outline: [{ points: square(0, 0, 600), closed: true }], fill: { ...hatched.fill, color: "#a8c4d1" } };
        expect(planPrimitive(page, 0, ON_PAPER()).strokes).toEqual([]);
        expect(surfaceOf(page, FRAME, "#ffffff")).toBeNull();
    });

    it("leaves out the paper, the board or the page the picture is drawn on", () => {
        for (const color of ["#ffffff", "#d8dadc", "#1f3a2c", "#020204"]) {
            const surface = shape(color, square(0, 0, 600));
            expect(planPrimitive(surface, 0, ON_PAPER("dark")).strokes).toEqual([]);
            expect(surfaceOf(surface, FRAME, "#ffffff")).toBe(color);
        }
        // A sheet photographed on a desk: left out, edge and all, and what follows sits on it.
        const sheet = shape("#efe9dc", square(150, 100, 300));
        expect(planPrimitive(sheet, 0, { theme: "dark", frame: FRAME, surface: "#4a3b2c" }).strokes).toEqual([]);
        expect(surfaceOf(sheet, FRAME, "#4a3b2c")).toBe("#efe9dc");
        // A tinted panel on a page is darker than the page, so it is not paper.
        expect(surfaceOf(shape("#e6b8af", square(150, 100, 300)), FRAME, "#ffffff")).toBeNull();
        // Paint the colour of the surface doesn't show, so it isn't drawn.
        expect(planPrimitive(shape("#fdfdfd", square(100, 100, 50)), 0, ON_PAPER()).strokes).toEqual([]);
    });

    it("leaves out the page's ruled lines and margin, and keeps lines drawn on it", () => {
        const line = (points: Point[], color: string, alpha = 1) => ({
            kind: "shape" as const,
            outline: [{ points, closed: false }],
            fill: null,
            fillRule: "nonzero" as const,
            stroke: { paint: { color, alpha }, width: 1, dash: "solid" as const },
        });
        const onPaper: PlanOptions = { theme: "dark", frame: FRAME, surface: "#eceee8" };
        // Ruled lines across the page, and the red margin down it.
        expect(planPrimitive(line([[0, 150], [600, 146]], "#a8c4d1", 0.65), 0, onPaper).strokes).toEqual([]);
        expect(planPrimitive(line([[70, 20], [74, 580]], "#d99c9b", 0.65), 0, onPaper).strokes).toEqual([]);
        // A ruled line drawn as a thin band.
        expect(planPrimitive(shape("#c6d6dd", [[0, 300], [600, 300], [600, 301], [0, 301]]), 0, onPaper).strokes).toEqual([]);
        // A pen line across the page, and a short pale one, are drawn.
        expect(planPrimitive(line([[0, 150], [600, 146]], "#24427a"), 0, onPaper).strokes).toHaveLength(1);
        expect(planPrimitive(line([[100, 150], [300, 146]], "#a8c4d1", 0.65), 0, onPaper).strokes).toHaveLength(1);
    });

    it("leaves out lines too faint to see, like wood grain", () => {
        const line = (alpha: number, color = "#5e3d25") => ({
            kind: "shape" as const,
            outline: [{ points: [[0, 300], [600, 296]] as Point[], closed: false }],
            fill: null,
            fillRule: "nonzero" as const,
            stroke: { paint: { color, alpha }, width: 2, dash: "solid" as const },
        });
        const onWood: PlanOptions = { theme: "dark", frame: FRAME, surface: "#80552e" };
        expect(planPrimitive(line(0.18), 0, onWood).strokes).toEqual([]);
        // A line that stands out from the wood is drawn.
        expect(planPrimitive(line(1, "#f2f2f2"), 0, onWood).strokes).toHaveLength(1);
    });

    it("draws black and grey in theme ink, as strong as they stand out from the surface", () => {
        expect(penFor("#000000", "dark").color).toBe(ADAPTIVE_INK);
        expect(penFor("#000000", "dark").alpha).toBe(1);
        // A grey is ink at part strength, so it stays lighter than black in either theme.
        const grey = penFor("#999999", "dark");
        expect(grey.color).toBe(ADAPTIVE_INK);
        expect(grey.alpha).toBeGreaterThan(0.3);
        expect(grey.alpha).toBeLessThan(0.6);
        // White chalk on a blackboard is full ink too, and so is dark ink on brown silk.
        expect(penFor("#f4f4f0", "dark", "#2b2f2c").alpha).toBe(1);
        expect(penFor("#2a2622", "light", "#8a7a63").alpha).toBeGreaterThan(0.6);
    });

    it("lifts dark colours on a dark board and deepens pale ones on a light board", () => {
        const lightness = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
        expect(penFor("#000060", "dark").color).not.toBe("#000060");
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

    const text = (angle: number, extra: { text?: string; textLength?: number; fontSize?: number } = {}) => ({
        kind: "text" as const,
        x: 300,
        y: 300,
        text: "1050",
        fontSize: 10,
        paint: { color: "#000", alpha: 1 },
        anchor: "start" as const,
        bold: false,
        angle,
        letterSpacing: 0,
        ...extra,
    });

    it("lays turned text level, centred where it was", () => {
        const [label] = planPrimitive(text(-Math.PI / 2), 0, ON_PAPER()).labels;
        // Running up from (300, 300) about 22 long, its middle is about (296.5, 289).
        expect(label.x + label.width / 2).toBeCloseTo(296.5, 0);
        expect(label.y + label.fontSize * 0.55).toBeCloseTo(289, 0);
        expect(label.align).toBe("center");
        const level = planPrimitive(text(0), 0, ON_PAPER()).labels[0];
        expect(level.x).toBeCloseTo(300, 5);
        expect(level.align).toBe("left");
    });

    it("writes text no wider than the picture gives it", () => {
        // The picture squeezes 26 characters into 280 units; the board's handwriting is wider.
        const [squeezed] = planPrimitive(text(0, { text: "4. Ask Lee about the venue", textLength: 280, fontSize: 25 }), 0, { ...ON_PAPER(), frame: { x: 0, y: 0, width: 1200, height: 600 } }).labels;
        expect(squeezed.fontSize).toBeLessThan(25);
        expect(squeezed.width).toBeCloseTo(280, 5);
        // Its left edge stays where the picture starts it.
        expect(squeezed.x).toBeCloseTo(300, 5);
        // Room to spare: written at its own size.
        const [roomy] = planPrimitive(text(0, { text: "Hi", textLength: 80 }), 0, ON_PAPER()).labels;
        expect(roomy.fontSize).toBe(10);
    });
});

describe("sketcher", () => {
    const SVG = `<svg viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="80" fill="#3366cc" stroke="#000"/><circle cx="150" cy="50" r="30" fill="orange"/><text x="100" y="95" text-anchor="middle" font-size="8">Hi</text></svg>`;

    it("draws the same strokes however the text is streamed", () => {
        const options = { frame: FRAME, theme: "dark" as const };
        const whole = createSketcher(options).feed(SVG);
        const sketcher = createSketcher(options);
        const parts = [...SVG].map((ch) => sketcher.feed(ch));
        expect({ strokes: parts.flatMap((p) => p.strokes), labels: parts.flatMap((p) => p.labels), mended: [] }).toEqual(whole);
        expect(sketcher.elements()).toBe(3);
        expect(sketcher.finished()).toBe(true);
    });

    it("sets the size text is written at from the first text of a size long enough to tell, not a lone letter", () => {
        const sizeOf = (svg: string) => createSketcher({ frame: FRAME, theme: "light" }).feed(`<svg viewBox="0 0 600 600">${svg}</svg>`).labels.at(-1)!.fontSize;
        const line = `<text x="40" y="300" font-size="16" textLength="300">Recreate this content at a new page</text>`;
        const alone = sizeOf(line);
        for (const letters of ["W", "i", "X2"]) expect(sizeOf(`<text x="40" y="100" font-size="16">${letters}</text>${line}`)).toBeCloseTo(alone);
        // A first text long enough to tell still sets it for the rest of its size.
        const first = sizeOf(`<text x="40" y="100" font-size="16">Wide</text>`);
        expect(sizeOf(`<text x="40" y="100" font-size="16">Wide</text>${line}`)).toBeCloseTo(first);
    });

    it("fits the canvas inside the frame, centred", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        sketcher.feed(SVG.slice(0, 40));
        expect(sketcher.drawing()).toEqual({ x: 0, y: 150, width: 600, height: 300 });
        const { labels } = sketcher.feed(SVG.slice(40));
        expect(labels).toHaveLength(1);
        expect(labels[0].align).toBe("center");
    });

    it("finds the picture inside a square canvas drawn around its grey bars", () => {
        const frame = { x: 0, y: 0, width: 300, height: 200 };
        const sketcher = createSketcher({ frame, theme: "light" });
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

    it("takes a canvas with only one side's size to be square", () => {
        const frame = { x: 0, y: 0, width: 300, height: 200 };
        for (const root of [`<svg width="1024">`, `<svg height="1024">`]) {
            const sketcher = createSketcher({ frame, theme: "light" });
            sketcher.feed(root);
            expect(sketcher.drawing()).toEqual(frame);
        }
    });

    it("notices the model repeating itself", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        sketcher.feed(`<svg viewBox="0 0 10 10">` + `<path d="M1 1L5 5" stroke="red"/>`.repeat(12));
        expect(sketcher.rut()).toMatchObject({ kind: "repeat", tag: `<path d="M1 1L5 5" stroke="red"/>` });
        // Nothing after a rut is drawn: it is cut away.
        expect(sketcher.feed(`<path d="M1 9L9 1" stroke="red"/>`).strokes).toHaveLength(0);
    });

    it("draws nothing from where the model got stuck, even in the chunk that shows it", () => {
        const loop = `<svg viewBox="0 0 10 10">` + `<path d="M1 1L5 5" stroke="red"/>`.repeat(12) + `<path d="M1 9L9 1" stroke="blue"/>`;
        const { strokes } = createSketcher({ frame: FRAME, theme: "light" }).feed(loop);
        // One copy stays; the copies after it and the line after them are past the cut.
        expect(new Set(strokes.map((s) => s.color)).size).toBe(1);
    });

    it("draws a photographed board's writing, without its frame, tray or the wall around it", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "dark" });
        const { strokes, labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><defs><linearGradient id="lit"><stop stop-color="#f4f5f5"/><stop offset="1" stop-color="#d9dcdd"/></linearGradient>` +
                `<linearGradient id="metal"><stop stop-color="#c0c4c6"/><stop offset="1" stop-color="#a6abad"/></linearGradient></defs>` +
                `<rect width="600" height="600" fill="#a39f94"/>` +
                // The board, then its frame along the edge, the tray under it with a marker on it.
                `<path d="M40 60 560 50 570 500 50 510Z" fill="url(#lit)"/>` +
                `<path d="M40 60 560 50 560 58 40 68Z" fill="url(#metal)"/>` +
                `<path d="M150 505 450 498 451 512 151 519Z" fill="#b4b8b9"/>` +
                `<path d="M200 502 240 501 240 507 200 508Z" fill="#1d55c7"/>` +
                // A clock on the wall beside it, and a sign.
                `<circle cx="585" cy="30" r="10" fill="none" stroke="#222"/><text x="560" y="590" font-size="12">EXIT</text>` +
                // What is written on the board.
                `<path d="M100 150 300 150" stroke="#2054b4" stroke-width="4"/><path d="M120 200 220 200 220 260 120 260Z" fill="none" stroke="#303232" stroke-width="3"/>` +
                `<text x="100" y="130" font-size="30">Sprint 14 plan</text></svg>`
        );
        expect(labels.map((l) => l.text)).toEqual(["Sprint 14 plan"]);
        const xs = strokes.flatMap((st) => st.points.map((p) => p[0]));
        const ys = strokes.flatMap((st) => st.points.map((p) => p[1]));
        expect(Math.min(...xs)).toBeGreaterThan(90);
        expect(Math.max(...xs)).toBeLessThan(310);
        expect(Math.min(...ys)).toBeGreaterThan(140);
        expect(Math.max(...ys)).toBeLessThan(270);
    });

    it("keeps a plan's walls along the edge of a room's flat floor colour", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "dark" });
        const { strokes } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><rect x="50" y="50" width="500" height="500" fill="#f3efe6"/>` +
                `<path d="M50 50H550V550H50Z" fill="none" stroke="#222" stroke-width="9"/></svg>`
        );
        expect(strokes.length).toBeGreaterThan(0);
    });

    it("writes words the picture packs close without touching", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // Two words a little apart in the picture's font, which the board's handwriting would run together.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><text x="100" y="300" font-size="30">Budget</text><text x="214" y="300" font-size="30">approved</text></svg>`
        );
        expect(labels).toHaveLength(2);
        const [a, b] = labels;
        expect(a.x + a.width).toBeLessThan(b.x);
    });

    it("writes a wrapped note line by line, lined up and the same size", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // Lines 0.9 em apart: the board's taller letters touch, but a note's lines never push each other.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><text x="100" y="300" font-size="20" data-ocr="Considerably different in scope and detail">` +
                `<tspan x="100" y="300">Considerably different in</tspan><tspan x="100" y="318">scope and detail</tspan></text></svg>`
        );
        expect(labels.map((l) => l.text)).toEqual(["Considerably different in", "scope and detail"]);
        const [first, second] = labels;
        expect(second.fontSize).toBe(first.fontSize);
        expect(second.x).toBe(100);
        expect(first.x).toBe(100);
        expect(second.y - first.y).toBeCloseTo(18, 5);
    });

    it("moves or shrinks a note's lines together to clear a label", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // The note's second line runs into a word already written beside it.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><text x="250" y="325" font-size="20">Notes</text>` +
                `<text x="100" y="300" font-size="20"><tspan x="100" y="300">Considerably</tspan><tspan x="100" y="325">scope and detail</tspan></text></svg>`
        );
        const [word, first, second] = labels;
        expect(second.x + second.width).toBeLessThan(word.x);
        expect(second.x).toBeCloseTo(first.x, 5);
        expect(second.fontSize).toBeCloseTo(first.fontSize, 5);
    });

    it("leaves out words the model writes again over words it already wrote", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // A note, then the same note read again a little off, as separate texts.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><g font-size="15"><text x="100" y="300"><tspan x="100" y="300">what ones</tspan><tspan x="100" y="316">are outliers</tspan>` +
                `<tspan x="100" y="332">across major ratings sites compared</tspan></text>` +
                `<text x="103" y="298" font-size="13">what one</text><text x="101" y="331">across major ratings sites are considered</text>` +
                `<text x="300" y="300">Budget</text></g></svg>`
        );
        expect(labels.map((l) => l.text)).toEqual(["what ones", "are outliers", "across major ratings sites compared", "Budget"]);
    });

    it("keeps close neighbours that are not the same words again", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // A list written line by line 0.66 em apart, a superscript and a degree sign as their own small texts.
        const list = ["1. Buy milk and eggs", "2. Call the plumber", "3. Pay the rent today", "4. Book the venue"];
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><g font-size="16">${list.map((item, i) => `<text x="20" y="${40 + 10.5 * i}">${item}</text>`).join("")}` +
                `<text x="420" y="40" font-size="24">x</text><text x="433" y="30" font-size="14">2</text>` +
                `<text x="420" y="120" font-size="40">19</text><text x="465" y="102" font-size="14">°C</text></g></svg>`
        );
        expect(labels.map((l) => l.text)).toEqual([...list, "x", "2", "19", "°C"]);
    });

    it("keeps a paragraph written as separate texts at the picture's spacing", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // Lines 0.92 em apart, closer than the board's letters need, each its own text.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><g font-size="13" fill="#d0049e"><text x="434" y="359">(consider making</text>` +
                `<text x="442" y="371">it as you receive</text><text x="442" y="383">the page too)</text></g></svg>`
        );
        const [first, second, third] = labels;
        expect(second.y - first.y).toBeCloseTo(12, 5);
        expect(third.y - second.y).toBeCloseTo(12, 5);
        expect(new Set(labels.map((l) => l.fontSize)).size).toBe(1);
        expect(labels.map((l) => l.x)).toEqual([434, 442, 442]);
    });

    it("moves a paragraph's next line with the line above it", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // A word in another pen just above pushes the first line down; the second keeps its place under it.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><g font-size="20"><text x="100" y="283" fill="#c00000">Notes</text>` +
                `<text x="100" y="300">Considerably</text><text x="100" y="320">different</text></g></svg>`
        );
        const [, first, second] = labels;
        expect(first.y).toBeGreaterThan(300 - 0.9 * first.fontSize);
        expect(second.y - first.y).toBeCloseTo(20, 5);
        expect(second.fontSize).toBe(first.fontSize);
    });

    it("leaves out words written again smaller over the same words, but keeps a small mark", () => {
        const texts = (svg: string) => createSketcher({ frame: FRAME, theme: "light" }).feed(`<svg viewBox="0 0 600 600">${svg}</svg>`).labels.map((l) => l.text);
        // The same heading read twice, at 17 and at 13.
        expect(texts(`<text x="100" y="300" font-size="17">Step 2</text><text x="102" y="300" font-size="13">Step-2</text>`)).toEqual(["Step 2"]);
        // A degree sign in the corner of a big number is not the number again.
        expect(texts(`<text x="100" y="300" font-size="40">19</text><text x="136" y="282" font-size="16">°C</text>`)).toEqual(["19", "°C"]);
    });

    it("still leaves out a paragraph's line written again", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><g font-size="15"><text x="100" y="300">what ones</text><text x="100" y="316">are outliers</text>` +
                `<text x="101" y="317">are outlier</text></g></svg>`
        );
        expect(labels.map((l) => l.text)).toEqual(["what ones", "are outliers"]);
    });

    it("takes a paragraph's move and scale only from a line not parted from it", () => {
        const label = (text: string, x: number, y: number): Label => ({ x, y, width: 6 * text.length, text, fontSize: 10, color: "#222222", modelColor: "#222222", opacity: 1, align: "left" });
        const above = label("temp outside", 100, 100);
        const line = label("hallway", 100, 114);
        // Clearing moved the line above and wrote it smaller.
        const placed = { ...above, x: 105, y: 102, fontSize: 8, width: 0.8 * above.width };
        const { lines, paragraph } = followParagraph([line], [above], [placed]);
        expect(paragraph).toEqual({ above: placed, scale: 0.8 });
        expect(lines[0]).toMatchObject({ x: 105, fontSize: 8 });
        expect(lines[0].y).toBeCloseTo(102 + 14 * 0.8, 9);
        // A box's edge between them: a label under the box, not the next line.
        const edge = inkOf({ points: [[90, 113], [200, 112]], color: "#222222", width: 1, opacity: 1, dash: "solid" });
        expect(followParagraph([line], [above], [placed], [edge]).paragraph).toBeNull();
    });

    it("fits a note into the bubble it sits in by writing it smaller and moving it", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // The first line sits on the bubble's top edge, too far over it for a move or a shrink alone.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><path d="M90 300H420V380H90Z" fill="none" stroke="#333"/><text x="110" y="307" font-size="16">` +
                `<tspan x="110" y="307">How do I fix this? It's killing</tspan><tspan x="110" y="325">our rates!</tspan></text></svg>`
        );
        const [first, second] = labels;
        expect(first.y + 0.1 * first.fontSize).toBeGreaterThan(300);
        expect(first.fontSize).toBeGreaterThanOrEqual(0.7 * 16);
        expect(first.fontSize).toBeLessThan(16);
        expect(second.fontSize).toBe(first.fontSize);
        expect(second.x).toBeCloseTo(first.x, 9);
    });

    it("writes a list's line that runs into a word smaller toward its left edge", () => {
        const draw = (before: string) =>
            createSketcher({ frame: FRAME, theme: "light" }).feed(
                `<svg viewBox="0 0 600 600">${before}<text x="100" y="300" font-size="16">Eyeglasses and Designer Glasses</text></svg>`
            ).labels;
        const [alone] = draw("");
        // A word written before it covers the last tenth of the line, more than a move clears.
        const [word, line] = draw(`<text x="${alone.x + 0.9 * alone.width}" y="300" font-size="10">Visit</text>`);
        expect(Math.abs(line.x - alone.x)).toBeLessThan(0.1 * alone.fontSize);
        expect(line.x + line.width).toBeLessThan(word.x);
        expect(line.fontSize).toBeLessThan(alone.fontSize);
        expect(line.fontSize).toBeGreaterThanOrEqual(0.9 * alone.fontSize);
    });

    it("parts a note from the one beside it that it was written into", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // The second note's lines run into the first's last two lines, more than a move clears.
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><g font-size="15"><text x="300" y="100"><tspan>does one</tspan><tspan x="300" dy="16">contribute to</tspan>` +
                `<tspan x="300" dy="16">all kinds of</tspan><tspan x="299" dy="16">convergence.</tspan></text>` +
                `<text x="236" y="133"><tspan>what one</tspan><tspan x="236" dy="16">can I trust</tspan></text></g></svg>`
        );
        const [first, second] = [labels.slice(0, 4), labels.slice(4)];
        expect(second.map((l) => l.text)).toEqual(["what one", "can I trust"]);
        const right = Math.max(...second.map((l) => l.x + l.width));
        expect(right).toBeLessThan(Math.min(...first.map((l) => l.x)));
        expect(second[0].fontSize).toBeGreaterThanOrEqual(0.7 * 15 * 0.9);
    });

    it("leaves words where they are for a speck, but clears a line", () => {
        const label = (marks: string) => {
            const sketcher = createSketcher({ frame: FRAME, theme: "light" });
            return sketcher.feed(`<svg viewBox="0 0 600 600">${marks}<text x="100" y="300" font-size="20">Notes here</text></svg>`).labels[0];
        };
        const alone = label("");
        // A dot 4 units across, inside the words' letters.
        expect(label(`<path d="M120 292 L124 292" stroke="#000" stroke-width="2"/>`)).toEqual(alone);
        // A line through the same letters moves or shrinks them.
        expect(label(`<path d="M80 292 L220 292" stroke="#000" stroke-width="2"/>`)).not.toEqual(alone);
    });

    it("writes the same words in the same place once", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        const { labels } = sketcher.feed(
            `<svg viewBox="0 0 600 600"><text x="90" y="242" font-size="46">Quadratic formula</text><text x="93" y="244" font-size="46">Quadratic formula</text>` +
                `<text x="90" y="400" font-size="46">Quadratic formula</text></svg>`
        );
        expect(labels.map((l) => l.y)).toHaveLength(2);
    });

    it("draws a curve the model repeats on top of itself once", () => {
        const curve = (d: string, extra = "") => `<path d="${d}" fill="none" stroke="#3366cc" stroke-width="2"${extra}/>`;
        const wave = "M10 50Q30 10 50 50T90 50";
        const { strokes } = createSketcher({ frame: FRAME, theme: "dark" }).feed(
            // Three copies, one a hair off and one run backwards, then part of it again, thinner.
            `<svg viewBox="0 0 200 100">${curve(wave)}${curve("M10 50.2Q30 10.2 50 50.2T90 50.2")}${curve("M90 50Q70 90 50 50T10 50")}${curve("M10 50Q30 10 50 50", ' stroke-width="1"')}` +
                // Close beside it, wider, or another colour: drawn.
                `${curve("M10 56Q30 16 50 56T90 56")}${curve(wave, ' stroke-width="4"')}${curve(wave, ' stroke="#cc3333"')}</svg>`
        );
        const wide = strokes.filter((s) => s.width > strokes[0].width);
        // The wave, the one beside it, the wider one and the red one: no copy, and not the thinner part either.
        expect(strokes).toHaveLength(4);
        expect(strokes.filter((s) => s.color === strokes[0].color && s.width === strokes[0].width)).toHaveLength(2);
        expect(wide).toHaveLength(1);
        expect(new Set(strokes.map((s) => s.color)).size).toBe(2);
    });

    it("notices one tag that never ends", () => {
        const sketcher = createSketcher({ frame: FRAME, theme: "light" });
        // A long tag that ends short of the limit is fine, however it streams in.
        const svg = `<svg viewBox="0 0 1024 1024"><path d="M97 217${Array.from({ length: 360 }, (_, i) => `L${111 + i * 2} ${220 + (i % 7)}`).join("")}Z"/>`;
        for (let i = 0; i < svg.length; i += 24) sketcher.feed(svg.slice(i, i + 24));
        expect(sketcher.rut()).toBeNull();
        sketcher.feed(`<path d="M97 217`);
        for (let i = 0; i < 150; i++) sketcher.feed(`Q101 213 107 216L111 220`);
        // The tag is ended where it went round, for the model to pick up after it.
        expect(sketcher.rut()).toMatchObject({ kind: "runaway", from: svg.length, close: `"/>` });
    });
});
