/**
 * Plans the freehand strokes for each drawing primitive: outlines in the
 * shape's own colours, plus a hatch or a dense paint fill, depending on the
 * style the user picked.
 */

import { parseColor } from "../svg/color.ts";
import type { Dash, Paint, Primitive, ShapePrimitive } from "../svg/scene.ts";
import { passesForBoard, penFor, type BoardTheme, type ColorMode } from "./color.ts";
import { boundsOf, clipPolygon, clipPolyline, forSpline, signedArea, simplify, type Point, type Rect } from "./geometry.ts";
import { hatch } from "./hatch.ts";

export type DrawStyle = "sketch" | "hatch" | "paint";

export { ADAPTIVE_INK, type BoardTheme, type ColorMode } from "./color.ts";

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
    style: DrawStyle;
    colorMode: ColorMode;
    /** The board's theme when the drawing starts: pens are picked to read on it. */
    theme: BoardTheme;
    /** The drawing's area on the board: strokes stay inside it. */
    frame: Rect;
};

export type Plan = { strokes: Stroke[]; labels: Label[] };

/** Paint fainter than this isn't worth a stroke. */
const MIN_ALPHA = 0.06;
/** A pale fill covering this much of the drawing is its backdrop, not content. */
const BACKGROUND_COVER = 0.5;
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
    sketchOutline: 1.7,
    hatchWidth: 1.1,
    hatchSpacing: 5,
    paintWidth: 3.8,
    paintSpacing: 3.3,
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

/** Board width for the edge of a region this big, drawn with a pen `pen` reference pixels wide. */
const outlineWidth = (bounds: Rect, pen: number, frame: Rect): number => {
    const size = Math.hypot(bounds.width, bounds.height) / pictureUnit(frame);
    return pen * clamp((size / OUTLINE_WEIGHT.size) ** OUTLINE_WEIGHT.growth, OUTLINE_WEIGHT.min, OUTLINE_WEIGHT.max) * penUnit(frame);
};

/** Lightness (0..1, luma) and spread between channels (0..255, how far from grey). */
const tone = (hex: string): { lightness: number; spread: number } | null => {
    const c = parseColor(hex);
    if (!c) return null;
    return {
        lightness: (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255,
        spread: Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b),
    };
};

/** White paper: dropped in every style. */
const isPaper = (hex: string) => {
    const t = tone(hex);
    return t !== null && t.spread <= 24 && t.lightness >= 0.93;
};

/** A pale, nearly grey backdrop: dropped where only lines and hatching are drawn. */
const isPaleBackdrop = (hex: string) => {
    const t = tone(hex);
    return t !== null && t.spread <= 40 && t.lightness >= 0.85;
};

/** A small, stable per-shape wobble, so hatching doesn't look machine-made. */
const jitter = (index: number, spread: number): number => {
    const x = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
    return (x - Math.floor(x) - 0.5) * 2 * spread;
};

const polylineArea = (rings: readonly (readonly Point[])[]): number =>
    Math.abs(rings.reduce((s, r) => s + signedArea(r), 0));

/** Corners of a spline stroke round off to about this share of its width. */
const CORNER = 0.5;

const strokeFrom = (points: Point[], paint: Paint, width: number, dash: Dash, options: PlanOptions, fade = 1): Stroke => {
    const pen = penFor(paint.color, options.colorMode, options.theme);
    return {
        points: process.env.NOPIN ? points : forSpline(points, Math.max(0.25, width * CORNER)),
        color: pen.color,
        width,
        opacity: Math.min(1, paint.alpha) * pen.alpha * fade,
        dash,
    };
};

const planShape = (shape: ShapePrimitive, index: number, options: PlanOptions): Stroke[] => {
    const { frame, style, colorMode, theme } = options;
    const u = penUnit(frame);
    const strokes: Stroke[] = [];
    const rings = shape.outline.map((p) => clipPolygon(p.points, frame)).filter((r) => r.length >= 3);
    const bounds = boundsOf(rings.flat());
    const fill = shape.fill && shape.fill.alpha >= MIN_ALPHA ? shape.fill : null;
    const frameArea = frame.width * frame.height;
    const area = fill ? polylineArea(rings) : 0;
    const share = area / frameArea;
    // The picture's paper, and regions the board already shows (a black sky
    // on a dark board), need no strokes. A drawing's dark regions are its
    // ink unless they are its backdrop, so they are drawn at any size.
    const boardLike = fill !== null && passesForBoard(fill.color, theme);
    const backdrop =
        fill !== null &&
        ((share >= BACKGROUND_COVER &&
            (isPaper(fill.color) || boardLike || (style !== "paint" && isPaleBackdrop(fill.color)))) ||
            (colorMode === "true" && share >= LARGE_REGION.share && boardLike));
    const stroke = shape.stroke && shape.stroke.paint.alpha >= MIN_ALPHA ? shape.stroke : null;

    if (fill && !backdrop && bounds && Math.max(bounds.width, bounds.height) >= 0.5 * u) {
        if (style !== "sketch") {
            const paint = style === "paint";
            const large = !paint && share >= LARGE_REGION.share;
            const width = (paint ? PEN.paintWidth : PEN.hatchWidth) * u;
            const spacing = (paint ? PEN.paintSpacing : PEN.hatchSpacing) * u * (large ? LARGE_REGION.spacing : 1);
            const chains = hatch(rings, {
                angle: 45 + jitter(index, paint ? 8 : 14),
                spacing,
                inset: width / 2,
                fillRule: shape.fillRule,
                maxJump: Math.max(spacing * 3, width * 2),
            });
            const fade = large ? LARGE_REGION.opacity : 1;
            for (const chain of chains) strokes.push(strokeFrom(chain, fill, width, "solid", options, fade));
        }
        // The region's edge, in its own colour, unless a stroke will draw it anyway.
        if (!stroke || style !== "sketch") {
            const width = outlineWidth(bounds, style === "sketch" ? PEN.sketchOutline : PEN.outline, frame);
            for (const ring of rings) {
                const points = simplify([...ring, ring[0]], PEN.simplify * u);
                if (points.length >= 2) strokes.push(strokeFrom(points, fill, width, "solid", options));
            }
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

const penOf = (paint: Paint, mode: ColorMode, theme: BoardTheme) => {
    const pen = penFor(paint.color, mode, theme);
    return { color: pen.color, opacity: Math.min(1, paint.alpha) * pen.alpha };
};

/** Text sits at its baseline in SVG; on the board, at its box's top-left. */
const planText = (p: Extract<Primitive, { kind: "text" }>, options: PlanOptions): Label[] => {
    const { frame, colorMode, theme } = options;
    if (p.paint.alpha < MIN_ALPHA || p.fontSize < 2) return [];
    const width = Math.max(p.fontSize, textWidth(p.text, p.fontSize));
    const left = p.anchor === "middle" ? p.x - width / 2 : p.anchor === "end" ? p.x - width : p.x;
    const top = p.y - p.fontSize * 0.9;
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
            ...penOf(p.paint, colorMode, theme),
            align: p.anchor === "middle" ? "center" : p.anchor === "end" ? "right" : "left",
        },
    ];
};

/** The strokes and labels for one primitive; `index` keeps each shape's wobble stable. */
export const planPrimitive = (primitive: Primitive, index: number, options: PlanOptions): Plan =>
    primitive.kind === "shape"
        ? { strokes: planShape(primitive, index, options), labels: [] }
        : { strokes: [], labels: planText(primitive, options) };
