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
import { createPhotoInk, type Photo, type PhotoInk } from "./photo.ts";
import { clearOf, inkOf, penUnit, planPrimitive, restates, sheetOf, surfaceOf, WHITE_PAPER, type BoardTheme, type Ink, type Label, type Plan, type Sheet, type Stroke } from "./plan.ts";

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
    /** Whether the model is writing the same elements over and over. */
    repeating: () => boolean;
    /** The opening tag it keeps repeating, once `repeating`. */
    repeated: () => string | null;
    /** Whether the model has gone on writing one tag far longer than any real one. */
    runaway: () => boolean;
    /** Whether the SVG has ended. */
    finished: () => boolean;
};

/** The canvas size the model draws on when an SVG names no size. */
const DEFAULT_CANVAS = 2048;
/** How far curves may stray when flattened, in reference pixels. */
const TOLERANCE = 0.35;
const REPEAT_WINDOW = 60;
const REPEAT_LIMIT = 8;
/**
 * Characters one tag may run to before it counts as a loop inside it, such
 * as one curve written over and over in a single path. Real tags stay under
 * about 1,500.
 */
const RUNAWAY_TAG = 3000;

const canvasOf = (root: SvgNode): ViewBox => {
    const vb = parseViewBox(root.attrs.viewBox);
    if (vb) return vb;
    const width = length(root.attrs.width, DEFAULT_CANVAS) || DEFAULT_CANVAS;
    const height = length(root.attrs.height, DEFAULT_CANVAS) || DEFAULT_CANVAS;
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

/**
 * Where to pick up after the model loops on `repeated` (an opening tag):
 * just before the second copy in the run of copies at the end, so one copy
 * stays and everything after it goes. The run is the copies spaced about as
 * closely as the last two; earlier copies are the picture's own. Null when
 * there is no run to cut.
 */
export const resumePoint = (svg: string, repeated: string): number | null => {
    const at: number[] = [];
    for (let i = svg.indexOf(repeated); i >= 0; i = svg.indexOf(repeated, i + 1)) at.push(i);
    if (at.length < 2) return null;
    const period = at[at.length - 1] - at[at.length - 2];
    let first = at.length - 2;
    while (first > 0 && at[first] - at[first - 1] <= 2 * period + 40) first--;
    return at[first + 1];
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
    const recent: string[] = [];
    let repeated: string | null = null;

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

    const signature = (node: SvgNode) => node.raw + (node.name === "text" ? JSON.stringify(node.children.map((c) => c.text)) : "");

    /** Characters since the last tag ended. */
    let inTag = 0;
    /** Labels placed so far, so the same words written twice in one place (a shadow, a slip) go down once. */
    const placed: Label[] = [];
    /** Where the picture wrote each placed label, before clearing moved it. */
    const written: Label[] = [];
    /** Strokes drawn so far, for labels to keep clear of. */
    const ink: Ink[] = [];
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
        const end = chunk.lastIndexOf(">");
        inTag = end >= 0 ? chunk.length - end - 1 : inTag + chunk.length;
        const strokes: Stroke[] = [];
        const labels: Label[] = [];
        for (const node of stream.feed(chunk)) {
            if (!reader || !drawing) continue;
            const sig = signature(node);
            recent.push(sig);
            if (recent.length > REPEAT_WINDOW) recent.shift();
            if (recent.filter((r) => r === sig).length >= REPEAT_LIMIT) {
                repeated = node.raw;
                break;
            }
            const area = drawing;
            /** This element's labels: the lines of one text, cleared together. */
            const lines: Label[] = [];
            for (const primitive of reader.primitivesOf(node)) {
                // A surface is drawn against the one beneath it; what follows sits on it.
                const pens = photoInk?.pensFor(primitive, options.theme, surface);
                const plan = planPrimitive(primitive, count, { theme: options.theme, frame: area, surface, sheets, textScale, pens });
                const sheet = sheetOf(primitive, area, surface);
                if (sheet) sheets.push(sheet);
                surface = surfaceOf(primitive, area, surface) ?? surface;
                strokes.push(...plan.strokes);
                ink.push(...plan.strokes.map(inkOf));
                lines.push(...plan.labels.filter((label) => !isTwin(label)));
            }
            if (lines.length > 0) {
                // Words the board's wider handwriting would run into their neighbours move or write smaller.
                const cleared = clearOf(lines, placed, ink);
                // Lines the model writes over words it already wrote restate them: they go, and the rest clear again.
                const kept = lines.filter((line, i) => !restates(line, cleared[i], written, placed));
                const clear = kept.length === lines.length ? cleared : clearOf(kept, placed, ink);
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
        repeating: () => repeated !== null,
        repeated: () => repeated,
        runaway: () => inTag > RUNAWAY_TAG,
        finished: () => stream.finished(),
    };
};
