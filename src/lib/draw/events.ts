/** What the sketcher reads and decides, as events for the live feed. Builders here only count what the sketcher already has; they never walk points. */

import type { Primitive, ShapePrimitive } from "../svg/scene.ts";
import type { FormKind } from "./forms.ts";
import type { Rut } from "./loops.ts";
import type { Label, PlanHow, Stroke } from "./plan.ts";

export type Size = { width: number; height: number };

/** How a label fit in: as written, moved or shrunk to clear what is drawn, or set under the paragraph line above. */
type LabelFit = "kept" | "moved" | "shrunk" | "paragraph";

export type SketchEvent =
    /** The root `<svg>`: its canvas, and the drawing's size on the board. */
    | { kind: "canvas"; canvas: Size; board: Size }
    /** A `<style>` sheet closed, bringing the rules so far to `rules`. */
    | { kind: "styles"; rules: number }
    | { kind: "shape"; tag: string; how: PlanHow | null; strokes: number; forms: FormKind[]; pens: string[] }
    /** An element that draws nothing, such as a `<use>` of a shape never made. */
    | { kind: "blank"; tag: string }
    | { kind: "label"; text: string; size: number; fit: LabelFit }
    | { kind: "unlabelled"; text: string; how: PlanHow | null }
    /** The photo's verdict: no ink along a shape at all, only its edge inked, or some of its lines without ink. */
    | { kind: "photo"; tag: string; verdict: "dropped" | "outline" | "trimmed" }
    /** A line cut where the model ran on with it to the picture's edge, and the points cut away. */
    | { kind: "ranOn"; tag: string; points: number }
    /** Lines drawn through read words, moved under them. */
    | { kind: "underlined"; tag: string; lines: number }
    /** Strokes left out as they lie on ones already drawn. */
    | { kind: "repeat"; tag: string; strokes: number }
    /** A line the word reader read from the photo, placed as a label. */
    | { kind: "read"; text: string; sureness: number; size: number; fit: LabelFit }
    /** A read line on the board whose doubted letters the model's text mended. */
    | { kind: "mended"; was: string; now: string }
    /**
     * A line of text left out: written twice in one place, written again smaller elsewhere, over words already
     * written, where the word reader read the line already, or where it read other letters.
     */
    | { kind: "restated"; text: string; how: "twin" | "copy" | "over" | "read" | "unlike" | "unseen" }
    /** Strokes that look like writing, held for a few elements in case a label lands on them. */
    | { kind: "held"; tag: string; strokes: number }
    /** Held strokes drawn after all: no label landed on them in time, or the SVG ended. */
    | { kind: "released"; strokes: number }
    /** Strokes left out as they write a label's words again under it. */
    | { kind: "spelled"; text: string; strokes: number }
    | { kind: "sheet"; share: number }
    /** The model got stuck: the SVG is cut at `at`, inside a tag that is then ended if `short`. */
    | { kind: "rut"; rut: Rut["kind"]; tag: string | null; at: number; short: boolean }
    | { kind: "closed"; elements: number };

/** A shape has a fill pen and a line pen at most, so more would only be noise. */
const MAX_PENS = 2;

/** Moves and size changes smaller than this, in board units, are rounding, not clearing. */
const SAME = 0.01;

/** Element names as long as this are names; past it the model wrote something else. */
const MAX_TAG = 24;

export const tagName = (raw: string | null): string | null => {
    const name = raw ? /^<\s*([A-Za-z][\w:.-]*)/.exec(raw)?.[1] : undefined;
    return name && name.length <= MAX_TAG ? name : null;
};

export const sizeOf = (box: Size): Size => ({ width: box.width, height: box.height });

const pointsIn = (shape: ShapePrimitive) => shape.outline.reduce((n, line) => n + line.points.length, 0);

export const ranOnEvent = (tag: string, written: ShapePrimitive, own: ShapePrimitive): SketchEvent => ({ kind: "ranOn", tag, points: pointsIn(written) - pointsIn(own) });

export const shapeEvent = (tag: string, how: PlanHow | null, strokes: readonly Stroke[]): SketchEvent => ({
    kind: "shape",
    tag,
    how,
    strokes: strokes.length,
    forms: strokes.flatMap((s) => (s.form ? [s.form.kind] : [])),
    pens: [...new Set(strokes.map((s) => s.color))].slice(0, MAX_PENS),
});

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

export const readEvent = (before: Label, after: Label, sureness: number): SketchEvent => ({
    kind: "read",
    text: after.text,
    sureness,
    size: after.fontSize,
    fit: fitOf(before, after, false),
});

/** Events for the lines of one text: `under` is each line before clearing, and `placed` only the kept lines, as cleared. */
export const lineEvents = (
    lines: readonly Label[],
    under: readonly Label[],
    keep: readonly boolean[],
    placed: readonly Label[],
    paragraph: boolean
): SketchEvent[] => {
    let next = 0;
    return lines.map((line, i): SketchEvent => {
        if (!keep[i]) return { kind: "restated", text: line.text, how: "over" };
        const after = placed[next++];
        return { kind: "label", text: after.text, size: after.fontSize, fit: fitOf(under[i], after, paragraph) };
    });
};
