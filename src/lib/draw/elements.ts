/**
 * Planned strokes and labels as Drawdy elements: freehand strokes, and
 * handwriting text for what the picture says.
 */

import type { DrawdyElementSchema } from "@drawdy/driver-protocol";
import type { Label, Stroke } from "./plan.ts";

/** What ties a drawing's elements together on the board. */
export type Tag = { groupId: string; meta: Record<string, unknown> };

/** Two decimals is far finer than anyone can see, and keeps messages small. */
const round = (n: number) => Math.round(n * 100) / 100;

export const strokeElement = (stroke: Stroke, id: string, tag: Tag): DrawdyElementSchema => {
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
}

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
