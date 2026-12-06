/**
 * Planned strokes and labels as Drawdy elements: freehand strokes, the
 * board's own boxes, ellipses and arrows, and handwriting text for what the
 * picture says.
 */

import type { DrawdyElementSchema } from "@drawdy/driver-protocol";
import type { Point, Rect } from "./geometry.ts";
import type { Label, Stroke } from "./plan.ts";

/** What ties a drawing's elements together on the board. */
export type Tag = { groupId: string; meta: Record<string, unknown> };

/** Two decimals is far finer than anyone can see, and keeps messages small. */
const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Drawdy's own shapes and arrows look hand-drawn at this roughness, as its
 * rectangle, circle and arrow tools draw them.
 */
const ROUGHNESS = 1;

const freedraw = (stroke: Stroke, id: string, tag: Tag): DrawdyElementSchema => {
    const xs = stroke.points.map((p) => p[0]);
    const ys = stroke.points.map((p) => p[1]);
    return {
        type: "freedraw",
        drawdyElementId: id,
        points: stroke.points.flatMap(([x, y]) => [round(x), round(y)]),
        width: round(Math.max(...xs) - Math.min(...xs)),
        height: round(Math.max(...ys) - Math.min(...ys)),
        strokeColor: stroke.color,
        strokeWidth: round(stroke.width),
        opacity: round(stroke.opacity),
        strokeDash: stroke.dash,
        // A spline is drawn at exactly `strokeWidth`. Without it Drawdy
        // guesses pen pressure from how far apart the points are, and the
        // same pen comes out anywhere from 0.8 to 1.8 times as wide.
        spline: true,
        groupId: tag.groupId,
        meta: tag.meta,
    };
};

const shape = (stroke: Stroke, bounds: Rect, componentType: "rect" | "circle", radius: number, id: string, tag: Tag): DrawdyElementSchema => ({
    type: "shape",
    componentType,
    drawdyElementId: id,
    x: round(bounds.x),
    y: round(bounds.y),
    width: round(bounds.width),
    height: round(bounds.height),
    strokeColor: stroke.color,
    fillColor: "transparent",
    strokeWidth: round(stroke.width),
    opacity: round(stroke.opacity),
    strokeDash: stroke.dash,
    // Drawdy rounds a box's corners unless told not to.
    cornerRadius: round(radius),
    roughness: ROUGHNESS,
    groupId: tag.groupId,
    meta: tag.meta,
});

const arrow = (stroke: Stroke, points: readonly Point[], id: string, tag: Tag): DrawdyElementSchema => {
    const at = ([x, y]: Point): [number, number] => [round(x), round(y)];
    const bend = points.slice(1, -1).map(at);
    return {
        type: "arrow",
        drawdyElementId: id,
        from: at(points[0]),
        to: at(points[points.length - 1]),
        ...(bend.length > 0 ? { bend } : {}),
        color: stroke.color,
        strokeWidth: round(stroke.width),
        opacity: round(stroke.opacity),
        strokeDash: stroke.dash,
        roughness: ROUGHNESS,
        groupId: tag.groupId,
        meta: tag.meta,
    };
};

/** A stroke as a Drawdy element: its form as the board's own box, ellipse or arrow, else a freehand stroke. */
export const strokeElement = (stroke: Stroke, id: string, tag: Tag): DrawdyElementSchema => {
    const { form } = stroke;
    if (!form) return freedraw(stroke, id, tag);
    if (form.kind === "box") return shape(stroke, form.bounds, "rect", form.radius, id, tag);
    if (form.kind === "ellipse") return shape(stroke, form.bounds, "circle", 0, id, tag);
    return arrow(stroke, form.points, id, tag);
};

/**
 * Room beyond the estimated width, so a font a little wider than guessed
 * still fits on one line; the anchor (left, centre or right) stays put.
 */
const SLACK = 1.25;

export const labelElement = (label: Label, id: string, tag: Tag): DrawdyElementSchema => {
    const width = label.width * SLACK + label.fontSize;
    const extra = width - label.width;
    const x = label.align === "center" ? label.x - extra / 2 : label.align === "right" ? label.x - extra : label.x;
    return {
        type: "text",
        drawdyElementId: id,
        x: round(x),
        y: round(label.y),
        width: round(width),
        text: label.text,
        fontSize: round(label.fontSize),
        color: label.color,
        opacity: round(label.opacity),
        textAlign: label.align,
        fontFamily: "handwriting",
        groupId: tag.groupId,
        meta: tag.meta,
    };
};
