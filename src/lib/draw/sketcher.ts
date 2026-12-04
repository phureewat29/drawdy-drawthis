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
import {
    penUnit,
    planPrimitive,
    type BoardTheme,
    type ColorMode,
    type DrawStyle,
    type Label,
    type Plan,
    type Stroke,
} from "./plan.ts";

export type SketchOptions = {
    /** Where the drawing goes on the board; the SVG is fitted inside, centred. */
    frame: Rect;
    style: DrawStyle;
    colorMode: ColorMode;
    /** The board's theme: pens are picked to read on it. */
    theme: BoardTheme;
};

export type Sketcher = {
    feed: (chunk: string) => Plan;
    /** The part of the frame the SVG's canvas covers, once its root tag has arrived. */
    drawing: () => Rect | null;
    /** Elements drawn so far. */
    elements: () => number;
    /** Whether the model is writing the same elements over and over. */
    repeating: () => boolean;
    /** Whether the SVG has ended. */
    finished: () => boolean;
};

/** The canvas size the model draws on when an SVG names no size. */
const DEFAULT_CANVAS = 2048;
/** How far curves may stray when flattened, in reference pixels. */
const TOLERANCE = 0.35;
const REPEAT_WINDOW = 60;
const REPEAT_LIMIT = 8;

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

export const createSketcher = (options: SketchOptions): Sketcher => {
    const { frame } = options;
    let rootMatrix: Matrix | null = null;
    let drawing: Rect | null = null;
    let reader: ReturnType<typeof createSceneReader> | null = null;
    let count = 0;
    const recent: string[] = [];
    let repeating = false;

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
    });

    const signature = (node: SvgNode) => node.raw + (node.name === "text" ? JSON.stringify(node.children.map((c) => c.text)) : "");

    const feed = (chunk: string): Plan => {
        const strokes: Stroke[] = [];
        const labels: Label[] = [];
        for (const node of stream.feed(chunk)) {
            if (!reader || !drawing) continue;
            const sig = signature(node);
            recent.push(sig);
            if (recent.length > REPEAT_WINDOW) recent.shift();
            if (recent.filter((r) => r === sig).length >= REPEAT_LIMIT) {
                repeating = true;
                break;
            }
            const area = drawing;
            for (const primitive of reader.primitivesOf(node)) {
                const plan = planPrimitive(primitive, count, { ...options, frame: area });
                strokes.push(...plan.strokes);
                labels.push(...plan.labels);
            }
            count++;
        }
        return { strokes, labels };
    };

    return {
        feed,
        drawing: () => drawing,
        elements: () => count,
        repeating: () => repeating,
        finished: () => stream.finished(),
    };
};
