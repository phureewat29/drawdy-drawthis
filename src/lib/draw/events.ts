/**
 * What the sketcher reads and decides as the model writes, as events for
 * the live feed: each SVG element and what it became, what the photo, the
 * checks for repeats and for words written twice left out or held back,
 * and where the loop guard cut. Builders
 * here only count what the sketcher already has; they never walk points.
 */

import type { Paint, Primitive, ShapePrimitive } from "../svg/scene.ts";
import type { Pen } from "./color.ts";
import type { Rut } from "./loops.ts";
import type { Label, PlanHow, Stroke } from "./plan.ts";

export type Size = { width: number; height: number };

/** How a label fit in: as written, moved or shrunk to clear what is drawn, or set under the paragraph line above. */
export type LabelFit = "kept" | "moved" | "shrunk" | "paragraph";

export type SketchEvent =
    /** The root `<svg>`: its canvas, the part of it the picture fills when that is less, and the drawing's size on the board. */
    | { kind: "canvas"; canvas: Size; picture: Size | null; board: Size }
    /** A `<style>` sheet closed, bringing the rules so far to `rules`. */
    | { kind: "styles"; rules: number }
    /** A shape read and planned: its outline's points, what the planner made of it, and the strokes kept, their widths and pens. */
    | { kind: "shape"; tag: string; points: number; how: PlanHow | null; strokes: number; widths: [number, number] | null; pens: string[]; photoPen: boolean }
    /** An element that draws nothing, such as a `<use>` of a shape never made. */
    | { kind: "blank"; tag: string }
    /** A line of text placed as a label, at the size the picture writes it and the size it is placed at. */
    | { kind: "label"; text: string; written: number; size: number; fit: LabelFit }
    /** A line of text the planner left out, and why. */
    | { kind: "unlabelled"; text: string; how: PlanHow | null }
    /** The photo's verdict on a shape: no ink along it at all, only its edge inked, or some of its lines without ink. */
    | { kind: "photo"; tag: string; verdict: "dropped" | "outline" | "trimmed" }
    /** Strokes left out as they lie on ones already drawn. */
    | { kind: "repeat"; tag: string; strokes: number }
    /** A line of text left out: written twice in one place, written again smaller elsewhere (see `copies`), or over words already written. */
    | { kind: "restated"; text: string; how: "twin" | "copy" | "over" }
    /** A shape whose strokes look like writing, held for a few elements in case a label lands on it (see `lettering.ts`). */
    | { kind: "held"; tag: string; strokes: number }
    /** Held strokes drawn after all: no label landed on them in time, or the SVG ended. */
    | { kind: "released"; strokes: number }
    /** Strokes left out as they write a label's words again under it, as pen strokes. */
    | { kind: "spelled"; text: string; strokes: number }
    /** A photo's sheet found, covering `share` of the drawing. */
    | { kind: "sheet"; share: number }
    /** The loop guard tripped: how the model got stuck, the element that showed it, and the character the SVG is cut at. */
    | { kind: "rut"; rut: Rut["kind"]; tag: string | null; at: number }
    /** The root `<svg>` closed after `elements` elements. */
    | { kind: "closed"; elements: number };

/** Pens named on one shape's line; a shape has a fill pen and a line pen at most, so more would only be noise. */
const MAX_PENS = 2;

/** Moves and size changes smaller than this, in board units, are rounding, not clearing. */
const SAME = 0.01;

/** Element names as long as this are names; past it the model wrote something else. */
const MAX_TAG = 24;

/** An element's name from its opening tag as the model wrote it, or null if it has none. */
export const tagName = (raw: string | null): string | null => {
    const name = raw ? /^<\s*([A-Za-z][\w:.-]*)/.exec(raw)?.[1] : undefined;
    return name && name.length <= MAX_TAG ? name : null;
};

export const sizeOf = (box: Size): Size => ({ width: box.width, height: box.height });

export const shapeEvent = (
    tag: string,
    shape: ShapePrimitive,
    how: PlanHow | null,
    strokes: readonly Stroke[],
    photoPens: ReadonlyMap<Paint, Pen> | undefined
): SketchEvent => {
    const widths = strokes.map((s) => s.width);
    return {
        kind: "shape",
        tag,
        points: shape.outline.reduce((n, line) => n + line.points.length, 0),
        how,
        strokes: strokes.length,
        widths: widths.length > 0 ? [Math.min(...widths), Math.max(...widths)] : null,
        pens: [...new Set(strokes.map((s) => s.color))].slice(0, MAX_PENS),
        photoPen: (photoPens?.size ?? 0) > 0,
    };
};

/** What the photo did to a primitive it changed (see `PhotoInk.check`). */
export const photoEvent = (tag: string, found: Primitive, checked: Primitive | null): SketchEvent => ({
    kind: "photo",
    tag,
    verdict: checked === null ? "dropped" : found.kind === "shape" && found.fill && checked.kind === "shape" && !checked.fill ? "outline" : "trimmed",
});

const fitOf = (before: Label, after: Label, paragraph: boolean): LabelFit =>
    after.fontSize < before.fontSize - SAME
        ? "shrunk"
        : Math.abs(after.x - before.x) > SAME || Math.abs(after.y - before.y) > SAME
          ? "moved"
          : paragraph
            ? "paragraph"
            : "kept";

/**
 * Events for the lines of one text: each placed line and how it fit in,
 * and each left out as restating words already placed. `written` is the
 * size the picture writes each line at, `under` each line before clearing,
 * `keep` which lines stay, and `placed` the kept lines as cleared.
 */
export const lineEvents = (
    lines: readonly Label[],
    written: readonly number[],
    under: readonly Label[],
    keep: readonly boolean[],
    placed: readonly Label[],
    paragraph: boolean
): SketchEvent[] => {
    let next = 0;
    return lines.map((line, i): SketchEvent => {
        if (!keep[i]) return { kind: "restated", text: line.text, how: "over" };
        const after = placed[next++];
        return { kind: "label", text: after.text, written: written[i], size: after.fontSize, fit: fitOf(under[i], after, paragraph) };
    });
};
