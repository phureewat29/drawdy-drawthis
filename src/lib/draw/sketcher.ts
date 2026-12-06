/**
 * One drawing in progress: SVG text goes in as the model writes it, and the
 * strokes for every element it completes come out, placed in the drawing's
 * frame on the board.
 */

import { createSvgStream, type SvgNode } from "../svg/document.ts";
import { createSceneReader } from "../svg/scene.ts";
import { length } from "../svg/shapes.ts";
import { fitViewBox, parseViewBox, type Matrix, type ViewBox } from "../svg/transform.ts";
import type { Rect } from "./geometry.ts";
import { createLoopGuard, type Rut } from "./loops.ts";
import { createPhotoInk, type Photo, type PhotoInk } from "./photo.ts";
import { createRepeats } from "./repeats.ts";
import { clearOf, followParagraph, inkOf, penUnit, planPrimitive, restates, sheetOf, surfaceOf, WHITE_PAPER, type BoardTheme, type Ink, type Label, type Plan, type Sheet, type Stroke } from "./plan.ts";

export type SketchOptions = {
    /** Where the drawing goes on the board; the SVG is fitted inside, centred. */
    frame: Rect;
    /** The board's theme: pens are picked to read on it. */
    theme: BoardTheme;
    /** The picture itself, cropped as it shows: pens take its ink's colours where it shows them clearly. */
    photo?: Photo | null;
};

export type Sketcher = {
    feed: (chunk: string) => Plan;
    /** The part of the frame the SVG's canvas covers, once its root tag has arrived. */
    drawing: () => Rect | null;
    /** Elements drawn so far. */
    elements: () => number;
    /** Where the model got stuck, if it did; nothing after that is drawn (see `createLoopGuard`). */
    rut: () => Rut | null;
    /** Whether the SVG has ended. */
    finished: () => boolean;
};

/** The canvas size the model draws on when an SVG names no size. */
const DEFAULT_CANVAS = 2048;
/** How far curves may stray when flattened, in reference pixels. */
const TOLERANCE = 0.35;

const canvasOf = (root: SvgNode): ViewBox => {
    const vb = parseViewBox(root.attrs.viewBox);
    if (vb) return vb;
    // The model's canvas is square, so a size it gives for one side holds for the other.
    const width = length(root.attrs.width) || length(root.attrs.height) || DEFAULT_CANVAS;
    const height = length(root.attrs.height) || width;
    return { x: 0, y: 0, width, height };
};

/** How far from 1:1 a canvas may be and still count as square. */
const SQUARE = 0.02;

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
    let rootMatrix: Matrix | null = null;
    let drawing: Rect | null = null;
    let reader: ReturnType<typeof createSceneReader> | null = null;
    let photoInk: PhotoInk | null = null;
    let count = 0;
    /** What the picture is drawn on so far: its paper until it paints a surface of its own. */
    let surface = WHITE_PAPER;
    /** The photo's lit sheets so far (see `sheetOf`). */
    const sheets: Sheet[] = [];
    const guard = createLoopGuard();

    const stream = createSvgStream((root) => {
        const canvas = pictureArea(canvasOf(root), frame.width / frame.height);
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
    });

    /** Labels placed so far, so the same words written twice in one place (a shadow, a slip) go down once. */
    const placed: Label[] = [];
    /** Where the picture wrote each placed label, before clearing moved it. */
    const written: Label[] = [];
    /** Strokes drawn so far, for labels to keep clear of. */
    const ink: Ink[] = [];
    /** Strokes drawn so far, so one the model draws again on top goes down once. */
    const repeats = createRepeats();
    /** The scale text of each size is written at: the first text of a size sets it (see `textScale`). */
    const scales = new Map<number, number>();
    const textScale = (fontSize: number, wanted: number) => {
        const size = Math.round(fontSize * 2) / 2;
        if (!scales.has(size)) scales.set(size, wanted);
        return scales.get(size)!;
    };
    const isTwin = (label: Label) =>
        placed.some((p) => p.text === label.text && Math.hypot(p.x - label.x, p.y - label.y) < 0.5 * label.fontSize);

    const feed = (chunk: string): Plan => {
        const strokes: Stroke[] = [];
        const labels: Label[] = [];
        // What the model writes once stuck is cut away, so it is not drawn; the chunk that shows it may draw one copy too many.
        if (guard.rut()) return { strokes, labels };
        guard.feed(chunk);
        for (const node of stream.feed(chunk)) {
            if (!reader || !drawing) continue;
            const area = drawing;
            /** This element's labels: the lines of one text, cleared together. */
            const lines: Label[] = [];
            for (const found of reader.primitivesOf(node)) {
                // The photo may show a fill to be only an outline, and lines the model made up (see `photo.ts`).
                const primitive = photoInk && !surfaceOf(found, area, surface) && !sheetOf(found, area, surface) ? photoInk.check(found, surface) : found;
                if (!primitive) continue;
                // A surface is drawn against the one beneath it; what follows sits on it.
                const pens = photoInk?.pensFor(primitive, options.theme, surface);
                const plan = planPrimitive(primitive, count, { theme: options.theme, frame: area, surface, sheets, textScale, pens });
                const sheet = sheetOf(primitive, area, surface);
                if (sheet) sheets.push(sheet);
                surface = surfaceOf(primitive, area, surface) ?? surface;
                const fresh = repeats.fresh(plan.strokes);
                strokes.push(...fresh);
                ink.push(...fresh.map(inkOf));
                lines.push(...plan.labels.filter((label) => !isTwin(label)));
            }
            if (lines.length > 0) {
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
            }
            count++;
        }
        return { strokes, labels };
    };

    return {
        feed,
        drawing: () => drawing,
        elements: () => count,
        rut: guard.rut,
        finished: () => stream.finished(),
    };
};
