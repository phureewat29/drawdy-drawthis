/**
 * Plans the freehand strokes for each drawing primitive, judging every shape
 * against the surface the picture is drawn on (its paper, whiteboard or
 * blackboard): the surface itself is left out, and so is a photo's setting
 * (the sheet's edge, the board's frame, the desk) and the page's ruling.
 * Thin and small marks that stand out are drawn solid (writing, walls,
 * arrowheads, dots), pale tints get an outline, and only larger, strongly
 * coloured areas are hatched.
 */

import { PICTURE_EM } from "../svg/document.ts";
import type { Dash, Paint, Primitive, ShapePrimitive, TextPrimitive } from "../svg/scene.ts";
import { chroma, difference, isPaperOn, over, penFor, type BoardTheme, type Pen } from "./color.ts";
import {
    boundsOf,
    clipPolygon,
    clipPolyline,
    forSpline,
    insidePolygon,
    sampleAlong,
    segmentDistance,
    signedArea,
    simplify,
    type Point,
    type Rect,
} from "./geometry.ts";
import { arrowOf, closedFormOf, type Form } from "./forms.ts";
import { hatch } from "./hatch.ts";

export { ADAPTIVE_INK, WHITE_PAPER, type BoardTheme } from "./color.ts";

/** A line on the board: freehand along `points`, or, with a `form`, as the board's own box, ellipse or arrow (see `forms.ts`). */
export type Stroke = { points: Point[]; color: string; width: number; opacity: number; dash: Dash; form?: Form };

export type Label = {
    /** Top-left corner of the text box. */
    x: number;
    y: number;
    width: number;
    text: string;
    fontSize: number;
    color: string;
    /**
     * The colour the model's own paint gets, which is `color` unless the
     * photo picked another pen. Lines of one paragraph are told by it (see
     * PARAGRAPH): the photo reads each label on its own, so it may pick a
     * pen for one line and not the next.
     */
    modelColor: string;
    opacity: number;
    align: "left" | "center" | "right";
    /** For a line written as the word reader read it, its place in the reading: its words may be mended later (see `words.ts`). */
    read?: number;
};

/**
 * The lit paper or board in a photo, as `sheetOf` found it: a surface
 * painted with a gradient that leaves part of the drawing around it.
 */
export type Sheet = {
    rings: Point[][];
    bounds: Rect;
    /** Its edge inside the picture: the runs of its outline that aren't the picture's border. */
    edges: Point[][];
};

export type PlanOptions = {
    /** The board's theme when the drawing starts: pens are picked to read on it. */
    theme: BoardTheme;
    /** The drawing's area on the board: strokes stay inside it. */
    frame: Rect;
    /** The colour of what the picture is drawn on, as `surfaceOf` found it. */
    surface: string;
    /** The sheets laid down so far: what isn't on one is the photo's setting. */
    sheets?: readonly Sheet[];
    /**
     * The scale text of this size is written at, given the scale this text
     * wants (see FIT) and its words: the sketcher keeps one per size, so
     * lines of one list come out the same size. Without it, each text takes
     * its own.
     */
    textScale?: (fontSize: number, wanted: number, text: string) => number;
    /**
     * Pens the source photo picks for this primitive's paints (see
     * `photo.ts`), keyed by paint. They change only the colour: what is
     * drawn, and how, is still judged by the model's colours.
     */
    pens?: ReadonlyMap<Paint, Pen>;
    /** Hears how a shape's fill is drawn, or why a shape or text is left out (see PlanHow), for the live feed. */
    onHow?: (how: PlanHow) => void;
};

/**
 * What the planner made of a primitive, where it decides: a fill drawn
 * `solid`, `hatch`ed, as a pale `wash`'s outline or as a big area's `edge`;
 * or left out as the `surface`, the photo's `setting`, the page's `ruling`,
 * too `faint` to see, a `speck`, or `outside` the drawing.
 */
export type PlanHow = "solid" | "hatch" | "wash" | "edge" | "surface" | "setting" | "ruling" | "faint" | "speck" | "outside";

export type Plan = { strokes: Stroke[]; labels: Label[] };

/** Paint fainter than this isn't worth a stroke. */
export const MIN_ALPHA = 0.06;
/**
 * What the picture is drawn on, not something drawn: any fill covering
 * `any` of the drawing, or a plain light one (paper, a page, a whiteboard)
 * covering `paper` of it, such as a sheet photographed on a desk. Its fill
 * is left out, and later shapes are judged against it. Four-sided paper or
 * a board loses its edge too; any other keeps the part of its edge that
 * isn't the picture's border, unless it covers `whole` of the drawing.
 */
export const SURFACE = { any: 0.4, paper: 0.12, whole: 0.9 } as const;
/**
 * A sheet in a photo, as told from shaded ground, sky or a panel in a
 * picture: a plain colour (chroma up to `chroma`), four-sided, and lying
 * in the photo with room around it (touching at most `edges` of its sides,
 * within `touch` of the drawing's size). One that runs off two sides must
 * be paper covering `any` of the drawing: a page shot close. Its setting reaches `edge` of its longer side
 * either side of its edge: the board's frame and tray, the sheet's shadow
 * and the light along it.
 */
const SHEET = { chroma: 0.06, corners: 6, sides: 0.03, edges: 2, touch: 0.01, edge: 0.04 } as const;
/**
 * Ruled lines, margins and grid lines: pale and straight (bending less than
 * `bend` of their length), across at least `span` of the sheet or drawing,
 * and for a filled line no thicker than `thickness` reference pixels.
 */
const RULING = { span: 0.7, bend: 0.02, thickness: 3 } as const;
/** Colour differences from the surface (see `difference`): below `unseen` paint doesn't show, below `tint` a fill is a pale wash. */
export const CONTRAST = { unseen: 0.04, tint: 0.2 } as const;
/**
 * Marks drawn solid, in reference pixels: anything thinner than `thickness`
 * (twice its area over its perimeter, which is the width of a long thin
 * shape) or smaller than `area`. Writing, walls, arrowheads and dots.
 */
const SOLID = { thickness: 20, area: 500 } as const;
/**
 * Hatching a big region at full strength buries what is drawn over it, so
 * regions larger than this share of the drawing are hatched sparser and lighter.
 */
const LARGE_REGION = { share: 0.15, spacing: 1.5, opacity: 0.6 } as const;

/**
 * Pen sizes, in "reference pixels": a drawing 600 units across uses these
 * as they are (see `penUnit` for other sizes). Strokes are drawn at exactly
 * these widths. Hatching is finer than the outlines it fills, as a person
 * would draw it.
 */
const PEN = {
    outline: 1.4,
    hatchWidth: 1.1,
    hatchSpacing: 5,
    /** The widest stroke that fills a solid mark; wider marks take several, overlapping by half. */
    solidWidth: 3.5,
    /** Curves may stray this far when simplified. */
    simplify: 0.3,
} as const;

const REFERENCE_SIZE = 600;

/**
 * How pens grow with the drawing: as the square root of its size. Scaling
 * them with the size itself made a big picture's drawing look as if done
 * in marker and a small one's in hairlines; a person picks a slightly
 * bolder pen for a bigger page, not a pen four times as wide.
 */
const PEN_GROWTH = 0.5;
const PEN_UNIT = { min: 0.4, max: 4 } as const;

/** Board units per reference pixel of pen for a drawing of this size. */
export const penUnit = (frame: Rect): number =>
    Math.min(PEN_UNIT.max, Math.max(PEN_UNIT.min, (Math.max(frame.width, frame.height) / REFERENCE_SIZE) ** PEN_GROWTH));

/** Board units per reference pixel of the picture itself: how its SVG was scaled. */
export const pictureUnit = (frame: Rect): number => Math.max(frame.width, frame.height) / REFERENCE_SIZE;

/** Whether a fill of this area and thickness (twice its area over its perimeter), in board units, is a mark drawn solid (see SOLID). */
export const isSolid = (area: number, thickness: number, frame: Rect): boolean => {
    const picture = pictureUnit(frame);
    return thickness / picture <= SOLID.thickness || area / (picture * picture) <= SOLID.area;
};

/**
 * The picture's own line widths, in reference pixels, drawn closer to the
 * normal pen: a line k times thinner than normal is drawn about √k times
 * thinner, so hairlines stay visible; one k times bolder is drawn about
 * k^0.8 times bolder, so a plan's walls still stand out from its fittings.
 * All within `min`..`max`, so a thick band reads as a bold line, not a blob.
 */
const LINE = { normal: 1.4, thin: 0.5, bold: 0.8, min: 0.8, max: 6 } as const;

/** A shape's edge is bolder on big shapes than on small details, within these factors. */
const OUTLINE_WEIGHT = { size: 150, growth: 0.2, min: 0.8, max: 1.25 } as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Board width for a line the picture draws `boardWidth` wide. */
const lineWidth = (boardWidth: number, frame: Rect): number => {
    const reference = boardWidth / pictureUnit(frame);
    const k = reference / LINE.normal;
    return clamp(LINE.normal * k ** (k < 1 ? LINE.thin : LINE.bold), LINE.min, LINE.max) * penUnit(frame);
};

/** Board width for the edge of a region this big. */
const outlineWidth = (bounds: Rect, frame: Rect): number => {
    const size = Math.hypot(bounds.width, bounds.height) / pictureUnit(frame);
    return PEN.outline * clamp((size / OUTLINE_WEIGHT.size) ** OUTLINE_WEIGHT.growth, OUTLINE_WEIGHT.min, OUTLINE_WEIGHT.max) * penUnit(frame);
};

/** A small, stable per-shape wobble, so hatching doesn't look machine-made. */
const jitter = (index: number, spread: number): number => {
    const x = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
    return (x - Math.floor(x) - 0.5) * 2 * spread;
};

const polylineArea = (rings: readonly (readonly Point[])[]): number =>
    Math.abs(rings.reduce((s, r) => s + signedArea(r), 0));

const perimeter = (rings: readonly (readonly Point[])[]): number =>
    rings.reduce((sum, ring) => sum + ring.reduce((s, p, i) => s + Math.hypot(p[0] - ring[(i + 1) % ring.length][0], p[1] - ring[(i + 1) % ring.length][1]), 0), 0);

/** The direction a shape is longest in, in degrees, from the spread of its outline. */
const longAxis = (rings: readonly (readonly Point[])[]): number => {
    let [w, sx, sy, sxx, syy, sxy] = [0, 0, 0, 0, 0, 0];
    for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
            const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
            const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
            const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            w += length;
            sx += length * x;
            sy += length * y;
            sxx += length * x * x;
            syy += length * y * y;
            sxy += length * x * y;
        }
    }
    if (w === 0) return 0;
    const [mx, my] = [sx / w, sy / w];
    return (0.5 * Math.atan2(2 * (sxy / w - mx * my), sxx / w - mx * mx - (syy / w - my * my)) * 180) / Math.PI;
};

/** The shape's rings inside the drawing, and the share of the drawing its fill covers. */
const fillArea = (shape: ShapePrimitive, frame: Rect) => {
    const rings = shape.outline.map((p) => clipPolygon(p.points, frame)).filter((r) => r.length >= 3);
    return { rings, share: polylineArea(rings) / (frame.width * frame.height) };
};

/** Fills at least this opaque hide what is under them, so they set the colour later shapes are judged against. */
const OPAQUE = 0.5;

/** Big fills, even see-through ones (a texture, a shadow over the page), are part of the surface. */
const isSurface = (fill: Paint, share: number, under: string) =>
    share >= SURFACE.any || (share >= SURFACE.paper && fill.alpha >= OPAQUE && isPaperOn(fill.color, under));

/** The surface a primitive lays down on `under`, if it is one (see SURFACE). Later shapes sit on the latest surface. */
export const surfaceOf = (primitive: Primitive, frame: Rect, under: string): string | null => {
    // Hatching lies over what is under it, as any lines do.
    if (primitive.kind !== "shape" || !primitive.fill || primitive.fill.alpha < OPAQUE || primitive.fill.hatch) return null;
    return isSurface(primitive.fill, fillArea(primitive, frame).share, under) ? primitive.fill.color : null;
};

/** Whether a ring is a four-sided shape, give or take a cut or rounded corner: few corners left once simplified, all turning one way. */
const isFourSided = (ring: readonly Point[], bounds: Rect): boolean => {
    const corners = simplify([...ring, ring[0]], SHEET.sides * Math.max(bounds.width, bounds.height)).slice(0, -1);
    if (corners.length < 4 || corners.length > SHEET.corners) return false;
    const turns = corners.map((b, i) => {
        const [a, c] = [corners[(i + corners.length - 1) % corners.length], corners[(i + 1) % corners.length]];
        return Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
    });
    return turns.every((t) => t >= 0) || turns.every((t) => t <= 0);
};

/** How many of the drawing's sides a shape reaches. */
const sidesTouched = (bounds: Rect, frame: Rect): number => {
    const near = SHEET.touch * Math.max(frame.width, frame.height);
    return [
        bounds.x - frame.x,
        bounds.y - frame.y,
        frame.x + frame.width - (bounds.x + bounds.width),
        frame.y + frame.height - (bounds.y + bounds.height),
    ].filter((gap) => gap <= near).length;
};

/** The sheet a primitive lays down on `under`, if it is one (see SURFACE, SHEET and Sheet). */
export const sheetOf = (primitive: Primitive, frame: Rect, under: string): Sheet | null => {
    const fill = primitive.kind === "shape" ? primitive.fill : null;
    if (primitive.kind !== "shape" || !fill?.shaded || fill.alpha < OPAQUE || chroma(fill.color) > SHEET.chroma) return null;
    const { rings, share } = fillArea(primitive, frame);
    const bounds = boundsOf(rings.flat());
    if (!bounds || rings.length !== 1 || share >= SURFACE.whole || !isSurface(fill, share, under)) return null;
    const touched = sidesTouched(bounds, frame);
    const close = touched === SHEET.edges && isPaperOn(fill.color, under) && share >= SURFACE.any;
    if (!isFourSided(rings[0], bounds) || touched > SHEET.edges || (touched === SHEET.edges && !close)) return null;
    return { rings, bounds, edges: offBorder(rings[0], frame, SHEET.touch * Math.max(frame.width, frame.height)) };
};

/** A closed ring's runs that don't lie along the border of `frame` (within `near`). */
const offBorder = (ring: readonly Point[], frame: Rect, near: number): Point[][] => {
    const right = frame.x + frame.width;
    const bottom = frame.y + frame.height;
    const onBorder = (a: Point, b: Point) =>
        (Math.abs(a[0] - frame.x) <= near && Math.abs(b[0] - frame.x) <= near) ||
        (Math.abs(a[0] - right) <= near && Math.abs(b[0] - right) <= near) ||
        (Math.abs(a[1] - frame.y) <= near && Math.abs(b[1] - frame.y) <= near) ||
        (Math.abs(a[1] - bottom) <= near && Math.abs(b[1] - bottom) <= near);
    // Start where the border runs out, so a run doesn't wrap round the ring's start.
    const n = ring.length;
    const start = ring.findIndex((p, i) => onBorder(ring[(i + n - 1) % n], p));
    const runs: Point[][] = [];
    let run: Point[] = [];
    for (let k = 0; k < n; k++) {
        const i = (Math.max(0, start) + k) % n;
        const [a, b] = [ring[i], ring[(i + 1) % n]];
        if (onBorder(a, b)) {
            if (run.length >= 2) runs.push(run);
            run = [];
        } else {
            if (run.length === 0) run.push(a);
            run.push(b);
        }
    }
    if (run.length >= 2) runs.push(run);
    return runs;
};

const edgeBand = (sheet: Sheet) => SHEET.edge * Math.max(sheet.bounds.width, sheet.bounds.height);

const onSheet = (p: Point, sheet: Sheet) => sheet.rings.some((ring) => insidePolygon(p, ring));

const edgeDistance = (p: Point, sheet: Sheet) =>
    Math.min(Infinity, ...sheet.edges.flatMap((run) => run.slice(1).map((b, i) => segmentDistance(p, run[i], b))));

/**
 * Whether a shape is the photo's setting rather than its notes: once there
 * is a sheet, a shape that reaches no sheet's inside, past its edge band,
 * is the sheet's edge, the board's frame and tray, or the desk around it.
 */
const isSetting = (shape: ShapePrimitive, sheets: readonly Sheet[]): boolean => {
    if (sheets.length === 0) return false;
    const step = Math.min(...sheets.map(edgeBand));
    const inside = (p: Point) => sheets.some((sheet) => onSheet(p, sheet) && edgeDistance(p, sheet) > edgeBand(sheet));
    return !shape.outline.some((line) => sampleAlong(line.closed ? [...line.points, line.points[0]] : line.points, step).some(inside));
};

/** The part of the picture a line lies on: the sheet around its middle (edge band included), else the whole drawing. */
const areaUnder = (p: Point, options: PlanOptions): Rect => {
    const near = (sheet: Sheet) => {
        const [b, band] = [sheet.bounds, edgeBand(sheet)];
        return p[0] >= b.x - band && p[0] <= b.x + b.width + band && p[1] >= b.y - band && p[1] <= b.y + b.height + band;
    };
    return options.sheets?.find(near)?.bounds ?? options.frame;
};

/** Whether a line from `a` to `b` runs across at least `RULING.span` of what it lies on. */
const spansArea = (a: Point, b: Point, options: PlanOptions): boolean => {
    const area = areaUnder([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], options);
    const [dx, dy] = [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
    return dx >= dy ? dx >= RULING.span * area.width : dy >= RULING.span * area.height;
};

const isPale = (paint: Paint, surface: string) => difference(over(paint.color, paint.alpha, surface), surface) < CONTRAST.tint;

/** Whether an open line is the page's ruling (see RULING). */
const isRuledLine = (points: readonly Point[], paint: Paint, options: PlanOptions): boolean => {
    if (points.length < 2 || !isPale(paint, options.surface)) return false;
    const [a, b] = [points[0], points[points.length - 1]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return length > 0 && points.every((p) => segmentDistance(p, a, b) <= RULING.bend * length) && spansArea(a, b, options);
};

/** Corners of a spline stroke round off to about this share of its width. */
const CORNER = 0.5;

/** The model's colour made legible. */
const modelPen = (paint: Paint, options: PlanOptions): Pen => penFor(paint.color, options.theme, options.surface);

/** The pen for a paint: the photo's, if it picked one, else the model's. */
const pickPen = (paint: Paint, options: PlanOptions): Pen => options.pens?.get(paint) ?? modelPen(paint, options);

const strokeFrom = (points: Point[], paint: Paint, width: number, dash: Dash, options: PlanOptions, fade = 1): Stroke => {
    const pen = pickPen(paint, options);
    return {
        points: forSpline(points, Math.max(0.25, width * CORNER)),
        color: pen.color,
        width,
        opacity: Math.min(1, paint.alpha) * pen.alpha * fade,
        dash,
    };
};

/** A stroke along a run of an outline or a line, as the board's own box or ellipse when it draws one; null when it simplifies to a point. */
const runStroke = (run: readonly Point[], paint: Paint, width: number, dash: Dash, options: PlanOptions): Stroke | null => {
    const points = simplify(run, PEN.simplify * penUnit(options.frame));
    if (points.length < 2) return null;
    const stroke = strokeFrom(points, paint, width, dash, options);
    const form = closedFormOf(run, width);
    return form ? { ...stroke, form } : stroke;
};

const insideRect = ([x, y]: Point, r: Rect) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;

const planShape = (shape: ShapePrimitive, index: number, options: PlanOptions): Stroke[] => {
    const { frame, surface } = options;
    const note = options.onHow ?? (() => {});
    if (isSetting(shape, options.sheets ?? [])) {
        note("setting");
        return [];
    }
    const u = penUnit(frame);
    const picture = pictureUnit(frame);
    const strokes: Stroke[] = [];
    const { rings, share } = fillArea(shape, frame);
    const bounds = boundsOf(rings.flat());
    const stroke =
        shape.stroke &&
        shape.stroke.paint.alpha >= MIN_ALPHA &&
        difference(over(shape.stroke.paint.color, shape.stroke.paint.alpha, surface), surface) >= CONTRAST.unseen
            ? shape.stroke
            : null;
    const fill = shape.fill && shape.fill.alpha >= MIN_ALPHA ? shape.fill : null;
    // A see-through fill is judged by how it looks over the surface.
    const contrast = fill ? difference(over(fill.color, fill.alpha, surface), surface) : 0;

    if (fill && bounds && contrast >= CONTRAST.unseen && Math.max(bounds.width, bounds.height) >= 0.5 * u) {
        const outline = (width: number, runs: (ring: Point[]) => Point[][] = (ring) => [[...ring, ring[0]]]) => {
            // A stroke of the shape's own draws its edge instead.
            if (stroke) return;
            for (const run of rings.flatMap(runs)) {
                const drawn = runStroke(run, fill, width, "solid", options);
                if (drawn) strokes.push(drawn);
            }
        };
        const area = polylineArea(rings);
        const thickness = (2 * area) / Math.max(perimeter(rings), 1e-9);
        if (fill.hatch && !isSurface(fill, share, surface)) {
            // A hatch pattern (see patternHatch in scene.ts) at its own slant and spacing, never closer or heavier
            // than the board's own hatching, with no edge the picture never drew; one over most of it is its paper.
            note("hatch");
            const large = share >= LARGE_REGION.share;
            const width = PEN.hatchWidth * u;
            const spacing = Math.max(fill.hatch.spacing, PEN.hatchSpacing * u * (large ? LARGE_REGION.spacing : 1));
            const chains = hatch(rings, {
                angle: fill.hatch.angle,
                spacing,
                inset: width / 2,
                fillRule: shape.fillRule,
                maxJump: Math.max(spacing * 3, width * 2),
            });
            const fade = large ? LARGE_REGION.opacity : 1;
            for (const chain of chains) strokes.push(strokeFrom(chain, fill, width, "solid", options, fade));
        } else if (isSurface(fill, share, surface)) {
            // Paper, a board, a photo's sheet or what holds it (a lit, plain,
            // four-sided frame or desk): left out, edge and all. Another big
            // area of colour (water, a field) keeps its edge, but not where
            // that is the picture's own border.
            const fourSided = rings.every((ring) => isFourSided(ring, boundsOf(ring)!));
            const lit = fill.shaded === true && chroma(fill.color) <= SHEET.chroma;
            if ((fourSided && (lit || isPaperOn(fill.color, surface))) || sheetOf(shape, frame, surface)) {
                note("surface");
                return [];
            }
            note(share < SURFACE.whole ? "edge" : "surface");
            if (share < SURFACE.whole) outline(outlineWidth(bounds, frame), (ring) => offBorder(ring, frame, 0.5 * u));
        } else if (contrast < CONTRAST.tint) {
            // A pale wash: a room's floor, a box behind a label. Its edge is enough,
            // unless it is a ruled line drawn as a thin band.
            const long = bounds.width >= bounds.height;
            const [a, b]: Point[] = long
                ? [[bounds.x, bounds.y + bounds.height / 2], [bounds.x + bounds.width, bounds.y + bounds.height / 2]]
                : [[bounds.x + bounds.width / 2, bounds.y], [bounds.x + bounds.width / 2, bounds.y + bounds.height]];
            const ruled = thickness / picture <= RULING.thickness && spansArea(a, b, options);
            note(ruled ? "ruling" : "wash");
            if (!ruled) outline(outlineWidth(bounds, frame));
        } else if (isSolid(area, thickness, frame)) {
            // Writing, a wall, an arrowhead: filled in, with strokes along its length.
            note("solid");
            const width = Math.min(thickness, PEN.solidWidth * u);
            const edge = clamp(thickness / 4, 0.5 * u, PEN.outline * u);
            if (thickness > edge) {
                const chains = hatch(rings, {
                    angle: longAxis(rings),
                    spacing: width / 2,
                    inset: width / 2,
                    fillRule: shape.fillRule,
                    maxJump: width * 2,
                });
                for (const chain of chains) strokes.push(strokeFrom(chain, fill, width, "solid", options));
            }
            outline(edge);
        } else {
            // A larger area in a strong colour: hatched, lighter and sparser when big.
            note("hatch");
            const large = share >= LARGE_REGION.share;
            const width = PEN.hatchWidth * u;
            const spacing = PEN.hatchSpacing * u * (large ? LARGE_REGION.spacing : 1);
            const chains = hatch(rings, {
                angle: 45 + jitter(index, 14),
                spacing,
                inset: width / 2,
                fillRule: shape.fillRule,
                maxJump: Math.max(spacing * 3, width * 2),
            });
            const fade = large ? LARGE_REGION.opacity : 1;
            for (const chain of chains) strokes.push(strokeFrom(chain, fill, width, "solid", options, fade));
            outline(outlineWidth(bounds, frame));
        }
    } else if (fill && bounds) {
        note(contrast < CONTRAST.unseen ? "faint" : "speck");
    }

    if (stroke) {
        const width = lineWidth(stroke.width, frame);
        const lines = shape.outline.filter((line) => line.closed || !isRuledLine(line.points, stroke.paint, options));
        if (lines.length < shape.outline.length) note("ruling");
        const arrow = arrowOf(
            lines.map((line) => line.points),
            width
        );
        if (arrow && arrow.points.every((p) => insideRect(p, frame))) {
            strokes.push({ ...strokeFrom(arrow.points, stroke.paint, width, stroke.dash, options), form: arrow });
            return strokes;
        }
        for (const line of lines) {
            const pts = line.closed && line.points.length > 2 ? [...line.points, line.points[0]] : line.points;
            for (const run of clipPolyline(pts, frame)) {
                const drawn = runStroke(run, stroke.paint, width, stroke.dash, options);
                if (drawn) strokes.push(drawn);
            }
        }
    }
    return strokes;
};

/** Wide characters (CJK, fullwidth) take a full em in any font. */
const isWide = (code: number) =>
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x20000;

/**
 * Advance widths of Drawdy's handwriting font, in thousandths of an em, for
 * the printable ASCII characters from the space (32) to the tilde (126).
 */
const HANDWRITING_ASCII = [
    457, 327, 416, 678, 655, 866, 713, 285, 426, 402, 491, 704, 332, 444, 333, 419, 637, 491, 623, 630,
    657, 630, 642, 655, 627, 659, 367, 369, 585, 692, 625, 620, 1012, 748, 721, 776, 772, 730, 709, 825,
    758, 426, 630, 731, 669, 883, 764, 843, 725, 844, 765, 740, 725, 770, 731, 1019, 735, 753, 713, 423,
    437, 379, 613, 687, 339, 614, 672, 582, 612, 638, 432, 611, 592, 271, 269, 563, 271, 909, 604, 606,
    630, 611, 549, 582, 415, 601, 601, 783, 582, 620, 615, 440, 271, 477, 734,
];
/** Other narrow characters in the handwriting font, or the font it falls back to, in ems. */
const HANDWRITING_OTHER = 0.62;

/** How wide `text` is in Drawdy's handwriting font. */
export const textWidth = (text: string, fontSize: number): number =>
    [...text].reduce((sum, ch) => {
        const code = ch.codePointAt(0)!;
        const ascii = code >= 32 && code <= 126 ? HANDWRITING_ASCII[code - 32] / 1000 : null;
        return sum + (ascii ?? (isWide(code) ? 1 : HANDWRITING_OTHER)) * fontSize;
    }, 0);

/** How much room the picture gives its text along the baseline: its `textLength`, or about what its font takes (see PICTURE_EM). */
export const pictureWidth = (p: TextPrimitive): number =>
    p.textLength ?? [...p.text].reduce((sum, ch) => sum + (isWide(ch.codePointAt(0)!) ? 1 : PICTURE_EM) * p.fontSize + p.letterSpacing, 0);

/**
 * Text is written smaller to fit the room the picture gives it, as the
 * board's handwriting runs wider than most fonts, so it runs into nothing
 * the picture's text didn't; but no smaller than `min` of its size.
 */
const FIT = { min: 0.7 } as const;

const penOf = (paint: Paint, options: PlanOptions) => {
    const pen = pickPen(paint, options);
    return { color: pen.color, opacity: Math.min(1, paint.alpha) * pen.alpha };
};

/**
 * Text turned less than this, in radians (about 17°), keeps the edge it is
 * anchored by, as notes written a little askew do; more turned text is
 * centred where it was.
 */
const LEVEL = 0.3;

/**
 * Text sits at its baseline in SVG; on the board, at its box's top-left.
 * Each label takes the room its words take in the picture, so neighbours
 * that don't touch there don't touch on the board.
 */
const planText = (p: TextPrimitive, options: PlanOptions): Label[] => {
    const { frame } = options;
    const note = options.onHow ?? (() => {});
    if (p.paint.alpha < MIN_ALPHA || p.fontSize < 2) {
        note(p.fontSize < 2 ? "speck" : "faint");
        return [];
    }
    const room = pictureWidth(p);
    const wanted = clamp(room / textWidth(p.text, p.fontSize), FIT.min, 1);
    const fontSize = p.fontSize * (options.textScale?.(p.fontSize, wanted, p.text) ?? wanted);
    const width = Math.max(fontSize, textWidth(p.text, fontSize));
    // Board text can't turn, so turned text becomes level text centred where it was.
    const along = p.anchor === "middle" ? 0 : p.anchor === "end" ? -room / 2 : room / 2;
    const [dx, dy] = [Math.cos(p.angle), Math.sin(p.angle)];
    const middle = [p.x + dx * along + dy * p.fontSize * 0.35, p.y + dy * along - dx * p.fontSize * 0.35];
    // Level text keeps the edge it is anchored by, so a list's lines still line up.
    const level = Math.abs(p.angle) <= LEVEL;
    const left =
        level && p.anchor === "start" ? middle[0] - room / 2 : level && p.anchor === "end" ? middle[0] + room / 2 - width : middle[0] - width / 2;
    const top = middle[1] - fontSize * 0.55;
    // Text outside the drawing is dropped rather than drawn over its neighbours.
    const cx = left + width / 2;
    const cy = top + fontSize / 2;
    if (cx < frame.x || cx > frame.x + frame.width || cy < frame.y || cy > frame.y + frame.height) {
        note("outside");
        return [];
    }
    // So is writing off the photo's sheets: a label on the board's frame, a sign on the wall.
    const sheets = options.sheets ?? [];
    if (sheets.length > 0 && !sheets.some((sheet) => onSheet([cx, cy], sheet))) {
        note("setting");
        return [];
    }
    return [
        {
            x: left,
            y: top,
            width,
            text: p.text,
            fontSize,
            ...penOf(p.paint, options),
            modelColor: modelPen(p.paint, options).color,
            align: !level || p.anchor === "middle" ? "center" : p.anchor === "end" ? "right" : "left",
        },
    ];
};

/**
 * Where a label's letters sit in its box, in ems: from `top` below the box's
 * top, `height` tall (the handwriting font's ascent and descent). Two labels
 * keep `gap` ems of the smaller between their letters.
 */
const LETTERS = { top: 0.1, height: 1.05, gap: 0.08 } as const;
/**
 * How a label clears what is drawn before it: moved at most `across` ems
 * sideways or `down` ems up or down (in steps of `step` past lines), else
 * shrunk about its middle in `steps` steps to as little as `min` of its size.
 * Strokes smaller than `speck` ems both ways are left out of it.
 */
const CLEAR = { across: 0.8, down: 0.4, step: 0.1, min: 0.7, steps: 6, speck: 0.5 } as const;

/** A stroke already on the board, with its bounds, for labels to keep clear of. */
export type Ink = { points: readonly Point[]; width: number; bounds: Rect };

export const inkOf = (stroke: Stroke): Ink => ({ points: stroke.points, width: stroke.width, bounds: boundsOf(stroke.points)! });

const lettersOf = (l: Label) => ({ left: l.x, right: l.x + l.width, top: l.y + LETTERS.top * l.fontSize, bottom: l.y + (LETTERS.top + LETTERS.height) * l.fontSize });

const touches = (a: Label, b: Label): boolean => {
    const [p, q] = [lettersOf(a), lettersOf(b)];
    const gap = LETTERS.gap * Math.min(a.fontSize, b.fontSize);
    return p.left < q.right + gap && q.left < p.right + gap && p.top < q.bottom + gap && q.top < p.bottom + gap;
};

/** Whether a label's letters run into a stroke. */
const crosses = (l: Label, ink: Ink): boolean => {
    const box = lettersOf(l);
    const pad = ink.width / 2 + LETTERS.gap * l.fontSize;
    const b = ink.bounds;
    if (b.x > box.right + pad || b.x + b.width < box.left - pad || b.y > box.bottom + pad || b.y + b.height < box.top - pad) return false;
    const rect = { x: box.left - pad, y: box.top - pad, width: box.right - box.left + 2 * pad, height: box.bottom - box.top + 2 * pad };
    return ink.points.length === 1 ? clipPolyline([ink.points[0], ink.points[0]], rect).length > 0 : clipPolyline(ink.points, rect).length > 0;
};

/**
 * The lines of one text (a label, or a wrapped note's lines), moved or
 * shrunk, or both, as little as clears the labels and strokes already
 * placed, for words the picture packs closer than the board's handwriting
 * allows. The lines move and shrink as one, so a note keeps its size, line
 * spacing and edge, and never pushes its own lines apart. Nor do they
 * clear the line of a `paragraph` they carry on (see `followParagraph`):
 * they keep at least the picture's spacing to it instead. Unchanged if
 * they touch nothing, or if nothing within reach clears them (words
 * written on a filled box, or over each other).
 */
export const clearOf = (lines: readonly Label[], placed: readonly Label[], ink: readonly Ink[] = [], paragraph: Paragraph | null = null): Label[] => {
    const above = paragraph ? [paragraph.above] : [];
    const others = paragraph ? placed.filter((p) => p !== paragraph.above) : placed;
    const near = lines.flatMap((line) => others.filter((p) => touches(line, p)).map((p) => [line, p] as const));
    const em = Math.min(...lines.map((l) => l.fontSize));
    // A speck (a dot, a stray tick) is not worth moving or shrinking words for.
    const lineInk = ink.filter((s) => Math.max(s.bounds.width, s.bounds.height) >= CLEAR.speck * em);
    const crossed = lineInk.some((s) => lines.some((line) => crosses(line, s)));
    if (near.length === 0 && !crossed) return [...lines];
    const letters = lines.map(lettersOf);
    const box = {
        left: Math.min(...letters.map((b) => b.left)),
        right: Math.max(...letters.map((b) => b.right)),
        top: Math.min(...lines.map((l) => l.y)),
        bottom: Math.max(...lines.map((l) => l.y)),
    };
    const around = lineInk.filter((s) => {
        const b = s.bounds;
        const reach = 2 * em;
        return !(b.x > box.right + reach || b.x + b.width < box.left - reach || b.y > box.bottom + 2 * reach || b.y + b.height < box.top - reach);
    });
    // How far a line's letters reach up into the paragraph line above it, which clearing never makes further.
    const into = (l: Label, a: Label) => lettersOf(a).bottom - lettersOf(l).top;
    const clearOfWords = (block: readonly Label[]) =>
        block.every((l, i) => !others.some((p) => touches(l, p)) && above.every((a) => into(l, a) <= into(lines[i], a) + 1e-9));
    const clear = (block: readonly Label[]) => clearOfWords(block) && block.every((l) => !around.some((s) => crosses(l, s)));
    // Past lines, small steps either way.
    const steps = (limit: number) => Array.from({ length: Math.round(limit / CLEAR.step) }, (_, k) => (k + 1) * CLEAR.step * em).flatMap((d) => [d, -d]);
    const nudges = crossed ? [...steps(CLEAR.across).map((dx) => ({ dx, dy: 0 })), ...steps(CLEAR.down).map((dy) => ({ dx: 0, dy }))] : [];
    // The least moves past each label a line of `block` touches, and the nudges, nearest first.
    const movesFor = (block: readonly Label[]) =>
        block
            .flatMap((line) =>
                others
                    .filter((p) => touches(line, p))
                    .flatMap((p) => {
                        const [a, b] = [lettersOf(line), lettersOf(p)];
                        const gap = LETTERS.gap * Math.min(line.fontSize, p.fontSize) + 0.01;
                        return [
                            { dx: b.right + gap - a.left, dy: 0 },
                            { dx: b.left - gap - a.right, dy: 0 },
                            { dx: 0, dy: b.bottom + gap - a.top },
                            { dx: 0, dy: b.top - gap - a.bottom },
                        ];
                    }),
            )
            .concat(nudges)
            .filter((m) => Math.abs(m.dx) <= CLEAR.across * em + 1e-9 && Math.abs(m.dy) <= CLEAR.down * em + 1e-9)
            .sort((m, n) => Math.hypot(m.dx, m.dy) - Math.hypot(n.dx, n.dy));
    // Shrunk toward the edge the lines are anchored by, which keeps a list's edge in line, then about the
    // middle of all their letters, for words that fit only short of both sides; both keep the spacing in proportion.
    const middle = LETTERS.top + LETTERS.height / 2;
    const cy = (Math.min(...letters.map((b) => b.top)) + Math.max(...letters.map((b) => b.bottom))) / 2;
    const edge = lines.every((l) => l.align === "left")
        ? Math.min(...lines.map(anchorOf))
        : lines.every((l) => l.align === "right")
          ? Math.max(...lines.map(anchorOf))
          : null;
    const centres = [...(edge === null ? [] : [edge]), (box.left + box.right) / 2];
    const shrunk = (scale: number, cx: number) =>
        lines.map((l) => {
            const fontSize = l.fontSize * scale;
            const y = cy + (l.y + l.fontSize * middle - cy) * scale - fontSize * middle;
            return { ...l, fontSize, width: l.width * scale, x: cx + (l.x - cx) * scale, y };
        });
    // A paragraph's line already writes at the paragraph's scale; together they shrink no further than CLEAR allows.
    const least = Math.min(1, CLEAR.min / (paragraph?.scale ?? 1));
    const scales = Array.from({ length: CLEAR.steps }, (_, k) => 1 - ((1 - least) * (k + 1)) / CLEAR.steps).filter((scale) => scale < 1);
    const moved = (block: readonly Label[], { dx, dy }: { dx: number; dy: number }) => block.map((l) => ({ ...l, x: l.x + dx, y: l.y + dy }));
    // A small mark beside a big word only (an exponent, a degree sign) sits in that word's box by right (see RESTATED):
    // it may move or shrink, but never both at once, and stays where it is if neither alone parts it from the words.
    const marks = !crossed && near.every(([line, p]) => p.fontSize > RESTATED.size * line.fontSize);
    // Each stage is tried only if the ones before clear nothing: moves, then each size from the largest,
    // shrunk where it is and then moved too, for words that barely fit the bubble they sit in, or the gap
    // beside a neighbouring note.
    const stages = [
        () => movesFor(lines).map((m) => moved(lines, m)),
        ...scales.map((scale) => () => {
            const blocks = centres.map((cx) => shrunk(scale, cx));
            return marks ? blocks : [...blocks, ...blocks.flatMap((block) => movesFor(block).map((m) => moved(block, m)))];
        }),
    ];
    const tries: Label[][] = [];
    for (const stage of stages) {
        const batch = stage();
        const clean = batch.find(clear);
        if (clean) return clean;
        tries.push(...batch);
    }
    if (near.length === 0) return [...lines];
    // Else at least clear of the other words, which matters most, over as few strokes as it can.
    const crossings = (block: readonly Label[]) => around.filter((s) => block.some((l) => crosses(l, s))).length;
    const apart = tries.filter(clearOfWords).map((block) => ({ block, n: crossings(block) }));
    return apart.length > 0 ? apart.reduce((best, t) => (t.n < best.n ? t : best)).block : [...lines];
};

/**
 * Separate texts the picture writes as one paragraph or list: a line the
 * model writes in the same pen as a line written above it (`modelColor`
 * within `pen` of each other, whatever pens the photo picks), the two
 * sizes within `size` times each other, its letters' middle `pitch`
 * of its ems below that line's (from where its tall letters clear the
 * baseline above, as a paragraph's do, to a loose line and a half), the
 * edges both are anchored by within `indent` ems (which takes in a list
 * item's hanging indent), and no stroke between them across `parted` or
 * more of the width they share (a box's edge, a rule, an underline).
 */
const PARAGRAPH = { pen: 0.1, size: 1.25, pitch: { min: 0.8, max: 1.6 }, indent: 2.5, parted: 0.5 } as const;

const anchorOf = (l: Label) => (l.align === "left" ? l.x : l.align === "right" ? l.x + l.width : l.x + l.width / 2);
const middleOf = (l: Label) => {
    const b = lettersOf(l);
    return (b.top + b.bottom) / 2;
};

/** Whether a stroke runs between two lines, one above the other, across much of the width they share. */
const parted = (line: Label, above: Label, ink: readonly Ink[]): boolean => {
    const [a, b] = [lettersOf(above), lettersOf(line)];
    const [left, right] = [Math.max(a.left, b.left), Math.min(a.right, b.right)];
    const band = { x: left, y: middleOf(above), width: right - left, height: middleOf(line) - middleOf(above) };
    if (band.width <= 0) return false;
    return ink.some((s) => {
        const o = s.bounds;
        if (o.x > band.x + band.width || o.x + o.width < band.x || o.y > band.y + band.height || o.y + o.height < band.y) return false;
        return clipPolyline(s.points, band).some((run) => {
            const xs = run.map((p) => p[0]);
            return Math.max(...xs) - Math.min(...xs) >= PARAGRAPH.parted * band.width;
        });
    });
};

/** Whether `line` carries on the paragraph `above` belongs to, both where the picture writes them (see PARAGRAPH). */
const continues = (line: Label, above: Label, ink: readonly Ink[]): boolean => {
    const pitch = (middleOf(line) - middleOf(above)) / line.fontSize;
    return (
        pitch >= PARAGRAPH.pitch.min &&
        pitch <= PARAGRAPH.pitch.max &&
        line.align === above.align &&
        Math.abs(anchorOf(line) - anchorOf(above)) <= PARAGRAPH.indent * line.fontSize &&
        Math.max(line.fontSize, above.fontSize) <= PARAGRAPH.size * Math.min(line.fontSize, above.fontSize) &&
        (line.modelColor === above.modelColor || difference(line.modelColor, above.modelColor) <= PARAGRAPH.pen) &&
        !parted(line, above, ink)
    );
};

/** The placed line of a paragraph that a text's lines carry on, and the scale they took from it (see `followParagraph`). */
export type Paragraph = { above: Label; scale: number };

/**
 * A text's lines, placed under the paragraph they carry on (see PARAGRAPH)
 * the way the lines of one text are: they take the move and scale that
 * clearing gave the line above, so the paragraph keeps the picture's
 * spacing and size however it was moved or shrunk. `written` and `placed`
 * are the labels so far, where the picture wrote them and where they went;
 * `ink`, the strokes so far. Returns the lines, and the paragraph for
 * `clearOf`; lines that start no paragraph come back as they are.
 */
export const followParagraph = (
    lines: readonly Label[],
    written: readonly Label[],
    placed: readonly Label[],
    ink: readonly Ink[] = [],
): { lines: Label[]; paragraph: Paragraph | null } => {
    for (const line of lines) {
        // The latest line it carries on: a paragraph is written top down.
        for (let i = written.length - 1; i >= 0; i--) {
            if (!continues(line, written[i], ink)) continue;
            const [from, to] = [written[i], placed[i]];
            const scale = to.fontSize / from.fontSize;
            const under = lines.map((l) => ({
                ...l,
                x: to.x + (l.x - from.x) * scale,
                y: to.y + (l.y - from.y) * scale,
                fontSize: l.fontSize * scale,
                width: l.width * scale,
            }));
            return { lines: under, paragraph: { above: to, scale } };
        }
    }
    return { lines: [...lines], paragraph: null };
};

/**
 * When a label is the model writing again words it has already written,
 * often read differently ("what one" over "what ones"): where the picture
 * writes the two, `share` or more of the later one's letters lie under the
 * earlier ones', or it covers that much of one of them. Measured where the
 * picture puts them, not where `clearOf` moved them, so a list's lines
 * (0.65 em apart overlap about 0.4) stay however clearing shifts them. Only
 * labels within `size` times each other's size count, unless `alike` or
 * more of the shorter one's words are the other's too: a second reading of
 * the same writing comes out about the same size or says the same words,
 * while a small mark beside a big one (the degree sign of a large 19°, a
 * superscript) sits in the big one's box by right.
 */
const RESTATED = { share: 0.5, size: 1.3, alike: 0.6 } as const;

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether two labels say mostly the same words (see RESTATED). */
const sayAlike = (a: string, b: string): boolean => {
    const [short, long] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.length - y.length);
    if (short.length === 0) return false;
    const others = new Set(long);
    return short.filter((w) => others.has(w)).length >= RESTATED.alike * short.length;
};

const areaOf = (b: ReturnType<typeof lettersOf>) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);

/** How much `label` overlaps the labels `before` it, by RESTATED's measure: 0 for none, 1 for all. */
const overlapShare = (label: Label, before: readonly Label[]): number => {
    const own = lettersOf(label);
    const area = areaOf(own);
    if (!(area > 0)) return 0;
    let under = 0;
    let most = 0;
    for (const b of before) {
        if (Math.max(label.fontSize, b.fontSize) > RESTATED.size * Math.min(label.fontSize, b.fontSize) && !sayAlike(label.text, b.text)) continue;
        const theirs = lettersOf(b);
        const shared = areaOf({
            left: Math.max(own.left, theirs.left),
            right: Math.min(own.right, theirs.right),
            top: Math.max(own.top, theirs.top),
            bottom: Math.min(own.bottom, theirs.bottom),
        });
        if (shared === 0) continue;
        under += shared;
        most = Math.max(most, shared / areaOf(theirs));
    }
    return Math.max(Math.min(1, under / area), most);
};

/**
 * Whether a line restates words already placed, so is left out (see
 * RESTATED): `line` is where the picture writes it and `cleared` where
 * `clearOf` moved it; `written` is where the picture wrote the labels
 * already `placed`. Only a line that clearing can't part from them goes.
 */
export const restates = (line: Label, cleared: Label, written: readonly Label[], placed: readonly Label[]): boolean =>
    placed.some((p) => touches(cleared, p)) && overlapShare(line, written) >= RESTATED.share;

/**
 * A line the picture wrote before, word for word, that comes back smaller:
 * the model lost its place, copied a line it had written, and squeezed it in
 * where other words belong. Only a line of `words` or more counts, as short
 * labels ("Step 1", "softmax 4") repeat on purpose; and only one at most
 * `size` times the first, as a picture that names two things alike writes
 * them alike.
 */
const COPIED = { words: 4, size: 0.9 } as const;

/** Whether `line` copies, smaller, a line of `written`, where the picture wrote the labels already placed (see COPIED). */
export const copies = (line: Label, written: readonly Label[]): boolean => {
    const words = line.text.trim().toLowerCase().split(/\s+/);
    if (words.length < COPIED.words) return false;
    const same = words.join(" ");
    return written.some((w) => line.fontSize <= COPIED.size * w.fontSize && w.text.trim().toLowerCase().split(/\s+/).join(" ") === same);
};

/** The strokes and labels for one primitive; `index` keeps each shape's wobble stable. */
export const planPrimitive = (primitive: Primitive, index: number, options: PlanOptions): Plan =>
    primitive.kind === "shape"
        ? { strokes: planShape(primitive, index, options), labels: [] }
        : { strokes: [], labels: planText(primitive, options) };
