/**
 * One drawing in progress: SVG text goes in as the model writes it, and the
 * strokes for every element it completes come out, placed in the drawing's
 * frame on the board.
 */

import { createSvgStream } from "../svg/document.ts";
import { createSceneReader } from "../svg/scene.ts";
import { canvasOf, fitViewBox, type Matrix, type ViewBox } from "../svg/transform.ts";
import { lineEvents, photoEvent, shapeEvent, sizeOf, tagName, type SketchEvent } from "./events.ts";
import type { Rect } from "./geometry.ts";
import { createLettering, type Lettering } from "./lettering.ts";
import { createLoopGuard, type Rut } from "./loops.ts";
import { createPhotoInk, type Photo, type PhotoInk } from "./photo.ts";
import { createRepeats, type Repeats } from "./repeats.ts";
import { clearOf, copies, followParagraph, inkOf, penUnit, planPrimitive, restates, sheetOf, surfaceOf, WHITE_PAPER, type BoardTheme, type Ink, type Label, type Plan, type PlanHow, type Sheet, type Stroke } from "./plan.ts";

export type { SketchEvent } from "./events.ts";

export type SketchOptions = {
    /** Where the drawing goes on the board; the SVG is fitted inside, centred. */
    frame: Rect;
    /** The board's theme: pens are picked to read on it. */
    theme: BoardTheme;
    /** The picture itself, cropped as it shows: pens take its ink's colours where it shows them clearly. */
    photo?: Photo | null;
    /** Hears what the sketcher reads and decides, as it happens (see SketchEvent), for the live feed. */
    onEvent?: (event: SketchEvent) => void;
};

export type Sketcher = {
    feed: (chunk: string) => Plan;
    /** The part of the frame the SVG's canvas covers, once its root tag has arrived. */
    drawing: () => Rect | null;
    /** Elements drawn so far. */
    elements: () => number;
    /** Where the model got stuck, if it did; once it is found, nothing from its cut on is drawn (see `createLoopGuard`). */
    rut: () => Rut | null;
    /** The strokes held back to see whether a label lands on them (see `createLettering`), for when no more SVG is coming. */
    flush: () => Plan;
    /** Whether the SVG has ended. */
    finished: () => boolean;
};

/** How far curves may stray when flattened, in reference pixels. */
const TOLERANCE = 0.35;

/** How far from 1:1 a canvas may be and still count as square. */
const SQUARE = 0.02;

/**
 * Characters, spaces aside, a text needs to set the scale for its size: one
 * or two letters say little about how wide the picture's font runs ("A" is
 * nearly three times as wide as "i" in the board's handwriting).
 */
const SCALE_LETTERS = 3;

/**
 * The part of the model's canvas that holds the picture. The model reads
 * the picture centred on a grey square and often draws in that square's
 * coordinates, bars included; then the picture is the centred box with the
 * frame's proportions. A canvas already shaped like the picture is all
 * picture.
 */
export const pictureArea = (canvas: ViewBox, aspect: number): ViewBox => {
    const square = Math.abs(canvas.width / canvas.height - 1) <= SQUARE;
    if (!square || Math.abs(aspect - 1) <= SQUARE) return canvas;
    const width = aspect > 1 ? canvas.width : canvas.width * aspect;
    const height = aspect > 1 ? canvas.height / aspect : canvas.height;
    return { x: canvas.x + (canvas.width - width) / 2, y: canvas.y + (canvas.height - height) / 2, width, height };
};

export const createSketcher = (options: SketchOptions): Sketcher => {
    const { frame } = options;
    // Called as `emit?.(...)`, so without a listener no event is even built.
    const emit = options.onEvent;
    let rootMatrix: Matrix | null = null;
    let drawing: Rect | null = null;
    let reader: ReturnType<typeof createSceneReader> | null = null;
    let photoInk: PhotoInk | null = null;
    /** Strokes drawn so far, so one the model draws again on top goes down once. */
    let repeats: Repeats | null = null;
    /** Shapes that look like writing, held until it is clear whether a label lands on them. */
    let lettering: Lettering | null = null;
    let count = 0;
    /** What the picture is drawn on so far: its paper until it paints a surface of its own. */
    let surface = WHITE_PAPER;
    /** The photo's lit sheets so far (see `sheetOf`). */
    const sheets: Sheet[] = [];
    const guard = createLoopGuard();

    const stream = createSvgStream((root) => {
        const whole = canvasOf(root.attrs);
        const canvas = pictureArea(whole, frame.width / frame.height);
        rootMatrix = fitViewBox(canvas, frame);
        const s = rootMatrix[0];
        drawing = { x: rootMatrix[4] + canvas.x * s, y: rootMatrix[5] + canvas.y * s, width: canvas.width * s, height: canvas.height * s };
        reader = createSceneReader({
            byId: (id) => stream.byId(id),
            rules: () => stream.rules(),
            rootMatrix,
            tolerance: TOLERANCE * penUnit(drawing),
        });
        // The model's canvas is the whole picture, so the photo maps onto the drawing's area.
        photoInk = options.photo ? createPhotoInk(options.photo, drawing) : null;
        repeats = createRepeats(drawing);
        lettering = createLettering(drawing, emit);
        emit?.({ kind: "canvas", canvas: sizeOf(whole), picture: canvas === whole ? null : sizeOf(canvas), board: sizeOf(drawing) });
    });

    /** Labels placed so far, so the same words written twice in one place (a shadow, a slip) go down once. */
    const placed: Label[] = [];
    /** Where the picture wrote each placed label, before clearing moved it. */
    const written: Label[] = [];
    /** Strokes drawn so far, for labels to keep clear of. */
    const ink: Ink[] = [];
    /** The scale text of each size is written at: the first text of a size long enough to tell sets it (see SCALE_LETTERS). */
    const scales = new Map<number, number>();
    const textScale = (fontSize: number, wanted: number, text: string) => {
        const size = Math.round(fontSize * 2) / 2;
        if (!scales.has(size) && [...text.replace(/\s/g, "")].length >= SCALE_LETTERS) scales.set(size, wanted);
        return scales.get(size) ?? wanted;
    };
    /** Takes the ink of strokes a label dropped off what labels keep clear of. */
    const takeBack = (dropped: readonly Ink[]) => {
        if (dropped.length === 0) return;
        const gone = new Set(dropped);
        let kept = 0;
        for (const i of ink) if (!gone.has(i)) ink[kept++] = i;
        ink.length = kept;
    };
    const isTwin = (label: Label) =>
        placed.some((p) => p.text === label.text && Math.hypot(p.x - label.x, p.y - label.y) < 0.5 * label.fontSize);

    /** Characters fed so far, to find where a rut's cut falls in the chunk that shows it. */
    let fed = 0;
    /** Style rules and whether the SVG had ended, as last told to the listener. */
    let toldRules = 0;
    let toldClosed = false;

    const feed = (chunk: string): Plan => {
        const strokes: Stroke[] = [];
        const labels: Label[] = [];
        // What the model writes once stuck is cut away, so nothing from the cut on is drawn, however the text is chunked.
        if (guard.rut()) return { strokes, labels };
        const rut = guard.feed(chunk);
        if (rut) emit?.({ kind: "rut", rut: rut.kind, tag: tagName(rut.tag), at: rut.at });
        const text = rut ? chunk.slice(0, Math.max(0, rut.at - fed)) : chunk;
        fed += chunk.length;
        for (const node of stream.feed(text)) {
            if (!reader || !drawing || !repeats || !lettering) continue;
            const area = drawing;
            /** This element's labels: the lines of one text, cleared together. */
            const lines: Label[] = [];
            /** The size the picture writes each of `lines` at. */
            const sizes: number[] = [];
            /** This element's strokes, judged together as writing or not. */
            const made: Stroke[] = [];
            const primitives = reader.primitivesOf(node);
            if (primitives.length === 0) emit?.({ kind: "blank", tag: node.name });
            for (const found of primitives) {
                // A surface is drawn against the one beneath it; what follows sits on it.
                const [laid, sheet] = [surfaceOf(found, area, surface), sheetOf(found, area, surface)];
                // The photo may show a fill to be only an outline, and lines the model made up (see `photo.ts`).
                // That only takes a fill or lines away, so what is left lays down no surface or sheet either.
                const primitive = photoInk && !laid && !sheet ? photoInk.check(found, surface) : found;
                if (primitive !== found) emit?.(photoEvent(node.name, found, primitive));
                if (!primitive) continue;
                const pens = photoInk?.pensFor(primitive, options.theme, surface);
                let how: PlanHow | null = null;
                // The planner's first word on a shape is about its fill, which says most about it.
                const onHow = emit && ((said: PlanHow) => {
                    how ??= said;
                });
                const plan = planPrimitive(primitive, count, { theme: options.theme, frame: area, surface, sheets, textScale, pens, onHow });
                if (sheet) {
                    sheets.push(sheet);
                    emit?.({ kind: "sheet", share: (sheet.bounds.width * sheet.bounds.height) / (area.width * area.height) });
                }
                surface = laid ?? surface;
                const fresh = repeats.fresh(plan.strokes);
                made.push(...fresh);
                if (primitive.kind === "text") {
                    if (plan.labels.length === 0) emit?.({ kind: "unlabelled", text: primitive.text, how });
                } else if (fresh.length > 0 || plan.strokes.length === 0) {
                    // A shape whose every stroke is drawn already is told of as a repeat only.
                    emit?.(shapeEvent(node.name, primitive, how, fresh, pens));
                }
                if (fresh.length < plan.strokes.length) emit?.({ kind: "repeat", tag: node.name, strokes: plan.strokes.length - fresh.length });
                for (const label of plan.labels) {
                    if (isTwin(label) || copies(label, written)) {
                        emit?.({ kind: "restated", text: label.text, how: isTwin(label) ? "twin" : "copy" });
                        continue;
                    }
                    lines.push(label);
                    sizes.push(primitive.kind === "text" ? primitive.fontSize : label.fontSize);
                }
            }
            const inks = made.map(inkOf);
            // Strokes shaped like letters may write a label's words again (see `lettering.ts`).
            const verdict = made.length > 0 && lines.length === 0 ? lettering.shape(node.name, made, inks) : "draw";
            if (verdict !== "drop") ink.push(...inks);
            if (verdict === "draw") strokes.push(...made);
            if (lines.length > 0) {
                // Held strokes a line lands on spell its words again, and go before it clears what is drawn.
                for (const [i, line] of lines.entries()) takeBack(lettering.label(line, sizes[i]));
                // A text that carries on a paragraph written line by line sits under it as the picture has it.
                const { lines: under, paragraph } = followParagraph(lines, written, placed, ink);
                // Words the board's wider handwriting would run into their neighbours move or write smaller.
                const cleared = clearOf(under, placed, ink, paragraph);
                // Lines the model writes over words it already wrote restate them: they go, and the rest clear again.
                const keep = lines.map((line, i) => !restates(line, cleared[i], written, placed));
                const kept = lines.filter((_, i) => keep[i]);
                const clear = kept.length === lines.length ? cleared : clearOf(under.filter((_, i) => keep[i]), placed, ink, paragraph);
                placed.push(...clear);
                written.push(...kept);
                labels.push(...clear);
                if (emit) lineEvents(lines, sizes, under, keep, clear, paragraph !== null).forEach((event) => emit(event));
            }
            strokes.push(...lettering.passed());
            count++;
        }
        // The SVG is whole, so no label is coming for strokes still held.
        if (stream.finished() && lettering) strokes.push(...lettering.flush());
        if (emit && stream.rules().length > toldRules) {
            toldRules = stream.rules().length;
            emit({ kind: "styles", rules: toldRules });
        }
        if (emit && stream.finished() && !toldClosed) {
            toldClosed = true;
            emit({ kind: "closed", elements: count });
        }
        return { strokes, labels };
    };

    return {
        feed,
        drawing: () => drawing,
        elements: () => count,
        rut: guard.rut,
        flush: () => ({ strokes: lettering?.flush() ?? [], labels: [] }),
        finished: () => stream.finished(),
    };
};
