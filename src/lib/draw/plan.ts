/**
 * Plans the freehand strokes for each drawing primitive, judging every shape
 * against the surface the picture is drawn on (its paper, whiteboard or
 * blackboard): the surface itself is left out, thin and small marks that
 * stand out from it are drawn solid (writing, walls, arrowheads, dots),
 * pale tints get an outline, and only larger, strongly coloured areas are
 * hatched.
 */

import type { Dash, Paint, Primitive, ShapePrimitive } from "../svg/scene.ts";
import { difference, isPaperOn, over, penFor, type BoardTheme } from "./color.ts";
import { boundsOf, clipPolygon, clipPolyline, forSpline, signedArea, simplify, type Point, type Rect } from "./geometry.ts";
import { hatch } from "./hatch.ts";

export { ADAPTIVE_INK, WHITE_PAPER, type BoardTheme } from "./color.ts";

export type Stroke = { points: Point[]; color: string; width: number; opacity: number; dash: Dash };

export type Label = {
    /** Top-left corner of the text box. */
    x: number;
    y: number;
    width: number;
    text: string;
    fontSize: number;
    color: string;
    opacity: number;
    align: "left" | "center" | "right";
};

export type PlanOptions = {
    /** The board's theme when the drawing starts: pens are picked to read on it. */
    theme: BoardTheme;
    /** The drawing's area on the board: strokes stay inside it. */
    frame: Rect;
    /** The colour of what the picture is drawn on, as `surfaceOf` found it. */
    surface: string;
};

export type Plan = { strokes: Stroke[]; labels: Label[] };

/** Paint fainter than this isn't worth a stroke. */
const MIN_ALPHA = 0.06;
/**
 * What the picture is drawn on, not something drawn: any fill covering
 * `any` of the drawing, or a plain light one (paper, a page, a whiteboard)
 * covering `paper` of it, such as a sheet photographed on a desk. Its fill
 * is left out, and later shapes are judged against it. Its edge is drawn
 * unless it covers `edgeless` of the drawing, where its edge is the frame.
 */
const SURFACE = { any: 0.4, paper: 0.12, edgeless: 0.9 } as const;
/** Colour differences from the surface (see `difference`): below `unseen` paint doesn't show, below `tint` a fill is a pale wash. */
const CONTRAST = { unseen: 0.04, tint: 0.2 } as const;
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
const pictureUnit = (frame: Rect): number => Math.max(frame.width, frame.height) / REFERENCE_SIZE;

/**
 * The picture's own line widths, in reference pixels, squeezed toward the
 * normal pen: a line k times as wide as normal is drawn about √k times as
 * wide, within `min`..`max`. Hairlines stay visible, and a thick band
 * reads as a bold line instead of a blob.
 */
const LINE = { normal: 1.4, squeeze: 0.5, min: 0.8, max: 6 } as const;

/** A shape's edge is bolder on big shapes than on small details, within these factors. */
const OUTLINE_WEIGHT = { size: 150, growth: 0.2, min: 0.8, max: 1.25 } as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Board width for a line the picture draws `boardWidth` wide. */
const lineWidth = (boardWidth: number, frame: Rect): number => {
    const reference = boardWidth / pictureUnit(frame);
    return clamp(LINE.normal * (reference / LINE.normal) ** LINE.squeeze, LINE.min, LINE.max) * penUnit(frame);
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
    if (primitive.kind !== "shape" || !primitive.fill || primitive.fill.alpha < OPAQUE) return null;
    return isSurface(primitive.fill, fillArea(primitive, frame).share, under) ? primitive.fill.color : null;
};

/** Corners of a spline stroke round off to about this share of its width. */
const CORNER = 0.5;

const strokeFrom = (points: Point[], paint: Paint, width: number, dash: Dash, options: PlanOptions, fade = 1): Stroke => {
    const pen = penFor(paint.color, options.theme, options.surface);
    return {
        points: forSpline(points, Math.max(0.25, width * CORNER)),
        color: pen.color,
        width,
        opacity: Math.min(1, paint.alpha) * pen.alpha * fade,
        dash,
    };
};

const planShape = (shape: ShapePrimitive, index: number, options: PlanOptions): Stroke[] => {
    const { frame, surface } = options;
    const u = penUnit(frame);
    const picture = pictureUnit(frame);
    const strokes: Stroke[] = [];
    const { rings, share } = fillArea(shape, frame);
    const bounds = boundsOf(rings.flat());
    const stroke =
        shape.stroke && shape.stroke.paint.alpha >= MIN_ALPHA && difference(shape.stroke.paint.color, surface) >= CONTRAST.unseen
            ? shape.stroke
            : null;
    const fill = shape.fill && shape.fill.alpha >= MIN_ALPHA ? shape.fill : null;
    // A see-through fill is judged by how it looks over the surface.
    const contrast = fill ? difference(over(fill.color, fill.alpha, surface), surface) : 0;

    if (fill && bounds && contrast >= CONTRAST.unseen && Math.max(bounds.width, bounds.height) >= 0.5 * u) {
        const outline = (width: number) => {
            // A stroke of the shape's own draws its edge instead.
            if (stroke) return;
            for (const ring of rings) {
                const points = simplify([...ring, ring[0]], PEN.simplify * u);
                if (points.length >= 2) strokes.push(strokeFrom(points, fill, width, "solid", options));
            }
        };
        const area = polylineArea(rings);
        const thickness = (2 * area) / Math.max(perimeter(rings), 1e-9);
        if (isSurface(fill, share, surface)) {
            // Paper or a board: only its edge, where that isn't the frame.
            if (share < SURFACE.edgeless) outline(outlineWidth(bounds, frame));
        } else if (contrast < CONTRAST.tint) {
            // A pale wash: a room's floor, a box behind a label. Its edge is enough.
            outline(outlineWidth(bounds, frame));
        } else if (thickness / picture <= SOLID.thickness || area / (picture * picture) <= SOLID.area) {
            // Writing, a wall, an arrowhead: filled in, with strokes along its length.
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
            if (process.env.DEBUG) console.log("hatch", fill.color, fill.alpha.toFixed(2), "share", share.toFixed(3), "contrast", contrast.toFixed(3), "surface", surface, "thick", (thickness / picture).toFixed(1));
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
    }

    if (stroke) {
        const width = lineWidth(stroke.width, frame);
        for (const line of shape.outline) {
            const pts = line.closed && line.points.length > 2 ? [...line.points, line.points[0]] : line.points;
            for (const run of clipPolyline(pts, frame)) {
                const points = simplify(run, PEN.simplify * u);
                if (points.length >= 2) strokes.push(strokeFrom(points, stroke.paint, width, stroke.dash, options));
            }
        }
    }
    return strokes;
};

/**
 * About how wide `text` is in Drawdy's handwriting font: wide (CJK,
 * fullwidth) characters take a full em, the rest a little over half.
 */
export const textWidth = (text: string, fontSize: number): number =>
    [...text].reduce((sum, ch) => {
        const code = ch.codePointAt(0)!;
        const wide =
            (code >= 0x1100 && code <= 0x115f) ||
            (code >= 0x2e80 && code <= 0xa4cf) ||
            (code >= 0xac00 && code <= 0xd7a3) ||
            (code >= 0xf900 && code <= 0xfaff) ||
            (code >= 0xfe30 && code <= 0xfe4f) ||
            (code >= 0xff00 && code <= 0xff60) ||
            (code >= 0xffe0 && code <= 0xffe6) ||
            code >= 0x20000;
        return sum + (wide ? 1 : 0.62) * fontSize;
    }, 0);

const penOf = (paint: Paint, options: PlanOptions) => {
    const pen = penFor(paint.color, options.theme, options.surface);
    return { color: pen.color, opacity: Math.min(1, paint.alpha) * pen.alpha };
};

/** Text sits at its baseline in SVG; on the board, at its box's top-left. */
const planText = (p: Extract<Primitive, { kind: "text" }>, options: PlanOptions): Label[] => {
    const { frame } = options;
    if (p.paint.alpha < MIN_ALPHA || p.fontSize < 2) return [];
    const width = Math.max(p.fontSize, textWidth(p.text, p.fontSize));
    // Board text can't turn, so turned text becomes level text centred where it was.
    const along = p.anchor === "middle" ? 0 : p.anchor === "end" ? -width / 2 : width / 2;
    const [dx, dy] = [Math.cos(p.angle), Math.sin(p.angle)];
    const middle = [p.x + dx * along + dy * p.fontSize * 0.35, p.y + dy * along - dx * p.fontSize * 0.35];
    const left = middle[0] - width / 2;
    const top = middle[1] - p.fontSize * 0.55;
    // Text outside the drawing is dropped rather than drawn over its neighbours.
    const cx = left + width / 2;
    const cy = top + p.fontSize / 2;
    if (cx < frame.x || cx > frame.x + frame.width || cy < frame.y || cy > frame.y + frame.height) return [];
    return [
        {
            x: left,
            y: top,
            width,
            text: p.text,
            fontSize: p.fontSize,
            ...penOf(p.paint, options),
            align: Math.abs(p.angle) > 0.05 || p.anchor === "middle" ? "center" : p.anchor === "end" ? "right" : "left",
        },
    ];
};

/** The strokes and labels for one primitive; `index` keeps each shape's wobble stable. */
export const planPrimitive = (primitive: Primitive, index: number, options: PlanOptions): Plan =>
    primitive.kind === "shape"
        ? { strokes: planShape(primitive, index, options), labels: [] }
        : { strokes: [], labels: planText(primitive, options) };
