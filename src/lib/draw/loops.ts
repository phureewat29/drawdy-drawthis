/**
 * Watches the model's SVG for the ruts it falls into: writing the same
 * elements over and over, drawing the same spot over and over, one tag
 * without end, or writing on and on with nothing drawn. Each rut says where
 * to cut the SVG so the model can carry on from before it.
 */

import { DRAWABLE, NOT_RENDERED } from "../svg/document.ts";
import { length, SHAPE_ELEMENTS } from "../svg/shapes.ts";
import { fitViewBox, IDENTITY, multiply, parseTransform, parseViewBox, translate, type Matrix } from "../svg/transform.ts";
import { createXmlTokenizer, type XmlEvent } from "../svg/xml.ts";
import { inkOf, sameInk, type Ink, type InkGrid } from "./ink.ts";

export type Rut = {
    /** The same elements over and over, the same spot drawn over and over, one tag without end, or writing with nothing drawn. */
    kind: "repeat" | "redraw" | "runaway" | "stall";
    /** For a repeat or a redraw, the opening tag of the element that showed it. */
    tag: string | null;
    /** Where to cut the SVG: everything from here on goes. */
    at: number;
    /** Closing tags to write after the cut when it falls inside `<defs>`, so the model leaves it and draws. */
    close: string;
};

export type LoopGuard = {
    /** Feeds model output; returns the rut once there is one, and the same rut from then on. */
    feed: (chunk: string) => Rut | null;
    rut: () => Rut | null;
};

/** Elements remembered, and how many copies of one among them make a loop. Real pictures have up to 6. */
const REPEAT_WINDOW = 60;
const REPEAT_LIMIT = 8;
/**
 * Characters of copies written back to back that make a loop, however many
 * elements it takes to come round. Real pictures stay under about 1,000: a
 * block of words written twice.
 */
const COPY_RUN = 2000;
/**
 * Characters written with nothing drawn, counted from the last element drawn
 * or the end of `<defs>`. Photos of notes and plans stay under about 2,500,
 * but a picture's `<defs>` can run to 13,000 with a set of glyphs or dozens
 * of gradients. So this only backs up the copies, which catch a model stuck
 * in `<defs>` far sooner.
 */
const STALL = 16000;
/**
 * Characters one tag may run to before it counts as a loop inside it, such
 * as one curve written over and over in a single path. Real tags stay under
 * about 1,500.
 */
const RUNAWAY_TAG = 3000;
/** The canvas size the model usually draws on; numbers one unit apart on it count as the same. */
const USUAL_CANVAS = 1024;
/**
 * Drawn elements looked at for redraws, and how many of them on one spot
 * make a loop: the newest and five of the eleven before it. Real pictures
 * have up to 3, such as a brush stroke laid in three tones.
 */
const SPOT_WINDOW = 12;
const SPOT_LIMIT = 6;
/** How much of each other's ink two shapes must lie on for one to be the other drawn again. */
const SPOT_SHARE = 0.8;
/**
 * Ink goes on a grid of cells this many units wide on a 1024 canvas. Ink
 * within a cell of other ink is on it, which forgives a unit or two of jitter.
 */
const INK_CELL = 2;
/**
 * The sizes of shape looked at for redraws: from 8 units across on a 1024
 * canvas, as smaller marks such as dots can't be told apart on the grid, up
 * to a third of the canvas, as backgrounds and paper are often laid in
 * several coats.
 */
const SPOT_SMALLEST = 8;
const SPOT_LARGEST = 1 / 3;

/** Attributes that only name an element: copies that differ only in these are still copies. */
const NAMES = new Set(["id", "xml:id", "class", "name", "data-name", "inkscape:label"]);
/** Elements whose children are parts of them, counted with them rather than alone. */
const COMPOUND = new Set(["text", "tspan", "textPath", "linearGradient", "radialGradient", "filter"]);
const TEXTUAL = new Set(["text", "tspan", "textPath"]);
/** References and colours stay as written; other numbers come out, to compare with a little slack. */
const TOKEN = /(#[\w.:-]+|url\([^)]*\))|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

type Frame = {
    name: string;
    raw: string;
    parent: Frame | null;
    depth: number;
    /** Offsets of its "<", and of the end of its closing tag once closed. */
    at: number;
    end: number;
    /** Whether it is, or sits in, a container never drawn where it stands, such as `<defs>`. */
    hidden: boolean;
    /** Its opening tag with names dropped and numbers taken out, and those numbers. */
    tag: string;
    tagNumbers: number[];
    /** The same for the opening tags around it, outermost first. */
    context: string;
    contextNumbers: number[];
    /** The same for its whole markup, children and text included. */
    markup: string;
    markupNumbers: number[];
    /** Once finished: what it is compared by, context and markup together. */
    key: string;
    numbers: number[];
    /** For a container never drawn: where its last finished child ends, and where its first child that copies an earlier element starts. */
    lastChild: number;
    firstCopy: number;
    attrs: Record<string, string>;
    /** Every transform from the root down to it, its own included. */
    matrix: Matrix;
};

const shape = (attrs: Record<string, string>, numbers: number[]) => {
    let out = "";
    for (const [name, value] of Object.entries(attrs)) {
        if (NAMES.has(name)) continue;
        // A text's words stay words: "Sprint 14" is not a copy of "Sprint 15".
        const written = name === "data-ocr" ? JSON.stringify(value) : value.replace(TOKEN, (token, kept?: string) => kept ?? (numbers.push(parseFloat(token)), "~"));
        out += ` ${name}=${written}`;
    }
    return out;
};

const near = (a: number[], b: number[], hair: number) => a.every((x, i) => Math.abs(x - b[i]) <= hair);

/** The tags that close `open` and every container around it, out to the outermost one never drawn. */
const closing = (open: Frame | null) => {
    let tags = "";
    for (let f = open; f?.hidden; f = f.parent) tags += `\n${"  ".repeat(f.depth)}</${f.name}>`;
    return tags;
};

/** `copy`, or the outermost element around it that began after `after`, so a cut leaves no empty shell. */
const lift = (copy: Frame, after: number) => {
    let top = copy;
    for (let f = copy.parent; f && f.at >= after; f = f.parent) top = f;
    return top;
};

/**
 * Where to pick up after a loop of `copies` (in the order written): just
 * before the second copy in the run at the end, so one copy stays and
 * everything after it goes. The run is the copies spaced about as closely
 * as the last two; earlier copies are the picture's own.
 */
const loopCut = (copies: Frame[]): Frame => {
    const at = copies.map((c) => c.at);
    const period = at[at.length - 1] - at[at.length - 2];
    let first = at.length - 2;
    while (first > 0 && at[first] - at[first - 1] <= 2 * period + 40) first--;
    return lift(copies[first + 1], copies[first].end);
};

/** The larger side of the model's canvas, from the root's `viewBox` or size. */
const canvasSize = (attrs: Record<string, string>) => {
    const box = parseViewBox(attrs.viewBox);
    return (box ? Math.max(box.width, box.height) : Math.max(length(attrs.width), length(attrs.height))) || USUAL_CANVAS;
};

/** The transform an element adds, a nested `<svg>`'s place and `viewBox` included, as in the drawing. */
const ownMatrix = (name: string, attrs: Record<string, string>): Matrix => {
    const own = parseTransform(attrs.transform);
    if (name !== "svg") return own;
    const [x, y, width, height] = [length(attrs.x), length(attrs.y), length(attrs.width), length(attrs.height)];
    const box = parseViewBox(attrs.viewBox);
    return multiply(own, box && width > 0 && height > 0 ? fitViewBox(box, { x, y, width, height }) : translate(x, y));
};

/** The SVG to carry on from after `rut`: cut back, then out of any `<defs>` it was stuck in. */
export const resume = (svg: string, rut: Rut): string => (rut.close ? svg.slice(0, rut.at).trimEnd() + rut.close : svg.slice(0, rut.at));

/**
 * Two elements are copies when they match once names such as `id` are
 * dropped and numbers a hair apart (a unit on a 1024 canvas) count as the
 * same, inside matching opening tags. So a list's checkboxes, a table's rows
 * and one symbol used in many places are not copies, but `note2`, `note3`
 * and so on with one shape are.
 */
export const createLoopGuard = (): LoopGuard => {
    const tokenizer = createXmlTokenizer();
    const stack: Frame[] = [];
    let root: Frame | null = null;
    let hair = 1;
    let grid: InkGrid = { size: INK_CELL, x: 0, y: 0 };
    let spotSizes = { smallest: SPOT_SMALLEST, largest: USUAL_CANVAS * SPOT_LARGEST };
    let fed = 0;
    let rut: Rut | null = null;
    /** Elements finished lately, oldest first, and the same filed by key. */
    const recent: Frame[] = [];
    const byKey = new Map<string, Frame[]>();
    /** The earliest element in the run of copies written back to back, while the last one was a copy. */
    let runFrom: Frame | null = null;
    /** Where the stall clock starts: the end of the last element drawn, or of `<defs>`. */
    let stallFrom = 0;
    /** The elements drawn just before, oldest first, with their ink when it is a shape's that can be compared. */
    const drawn: { frame: Frame; ink: Ink | null }[] = [];

    const remember = (f: Frame) => {
        recent.push(f);
        const same = byKey.get(f.key);
        if (same) same.push(f);
        else byKey.set(f.key, [f]);
        if (recent.length <= REPEAT_WINDOW) return;
        const old = recent.shift()!;
        const list = byKey.get(old.key)!;
        list.shift();
        if (list.length === 0) byKey.delete(old.key);
    };

    const repeat = (cut: Frame, last: Frame, kind: Rut["kind"] = "repeat"): Rut => ({ kind, tag: last.raw, at: cut.at, close: closing(cut.parent) });

    /** Counts a finished element against those before it; a rut if that makes a loop. */
    const count = (f: Frame): Rut | null => {
        f.key = f.context + f.markup;
        f.numbers = [...f.contextNumbers, ...f.markupNumbers];
        const copies = (byKey.get(f.key) ?? []).filter((r) => near(r.numbers, f.numbers, hair));
        remember(f);
        if (copies.length === 0) {
            runFrom = null;
            return null;
        }
        const parent = f.parent!;
        if (parent.hidden && !parent.parent?.hidden && parent.firstCopy < 0) parent.firstCopy = f.at;
        if (copies.length + 1 >= REPEAT_LIMIT) return repeat(loopCut([...copies, f]), f);
        if (!runFrom || f.at < runFrom.at) runFrom = f;
        return f.end - runFrom.at >= COPY_RUN ? repeat(runFrom, f) : null;
    };

    /**
     * Compares a drawn element with those drawn just before it; a rut once
     * it and enough of them trace the same lines. The cut keeps the first of
     * them and goes before the second.
     */
    const redrawn = (f: Frame): Rut | null => {
        const ink = SHAPE_ELEMENTS.has(f.name) ? inkOf(f.name, f.attrs, f.matrix, grid, spotSizes) : null;
        const same: Frame[] = [];
        if (ink) for (const d of drawn) if (d.ink && sameInk(ink, d.ink, SPOT_SHARE, grid)) same.push(d.frame);
        drawn.push({ frame: f, ink });
        if (drawn.length >= SPOT_WINDOW) drawn.shift();
        return same.length + 1 >= SPOT_LIMIT ? repeat(lift(same[1], same[0].end), f, "redraw") : null;
    };

    const close = (f: Frame, end: number): Rut | null => {
        f.end = end;
        f.markup += "</>";
        const parent = f.parent;
        if (!parent) return null;
        if (parent.hidden) parent.lastChild = end;
        else if (DRAWABLE.has(f.name) || f.name === "defs") stallFrom = end;
        // Children go into their parent's markup; the root and <defs> are never compared.
        if (parent !== root && parent.name !== "defs") {
            parent.markup += f.markup;
            for (const n of f.markupNumbers) parent.markupNumbers.push(n);
        }
        if (COMPOUND.has(parent.name) || f.name === "defs") return null;
        return count(f) ?? (DRAWABLE.has(f.name) && !f.hidden ? redrawn(f) : null);
    };

    const open = ({ name, raw, attrs, at, end }: Extract<XmlEvent, { kind: "open" }>): Frame => {
        const parent = stack.at(-1) ?? null;
        const tagNumbers: number[] = [];
        const tag = `<${name}${shape(attrs, tagNumbers)}>`;
        return {
            name,
            raw,
            parent,
            depth: parent ? parent.depth + 1 : 0,
            at,
            end: -1,
            hidden: NOT_RENDERED.has(name) || (parent?.hidden ?? false),
            tag,
            tagNumbers,
            context: parent ? parent.context + parent.tag : "",
            contextNumbers: parent ? [...parent.contextNumbers, ...parent.tagNumbers] : [],
            markup: tag,
            markupNumbers: [...tagNumbers],
            key: "",
            numbers: [],
            lastChild: end,
            firstCopy: -1,
            attrs,
            // The root's own place on the board doesn't matter: ink is compared in its units.
            matrix: parent ? multiply(parent.matrix, ownMatrix(name, attrs)) : IDENTITY,
        };
    };

    /**
     * The rut a stall leaves. Inside `<defs>` the cut goes before its first
     * child that copies an earlier one, or else after its last whole child,
     * and closes it; elsewhere it goes back to just after the last thing drawn.
     */
    const stall = (): Rut => {
        const container = stack.find((f) => f.hidden);
        if (!container) return { kind: "stall", tag: null, at: stallFrom, close: "" };
        const at = container.firstCopy >= 0 ? container.firstCopy : container.lastChild;
        return { kind: "stall", tag: null, at, close: closing(container) };
    };

    const step = (chunk: string): Rut | null => {
        fed += chunk.length;
        for (const event of tokenizer.feed(chunk)) {
            if (event.kind === "text") {
                const top = stack.at(-1);
                if (top && TEXTUAL.has(top.name)) top.markup += JSON.stringify(event.text);
                continue;
            }
            if (event.kind === "close") {
                // Unbalanced tags are forgiven, as in the drawing: close back to the matching one.
                const at = stack.map((f) => f.name).lastIndexOf(event.name);
                while (at >= 0 && stack.length > at) {
                    const found = close(stack.pop()!, event.end);
                    if (found) return found;
                }
                continue;
            }
            // Nothing counts before the root <svg>, as in the drawing.
            if (!root && event.name !== "svg") continue;
            const frame = open(event);
            if (!root) {
                root = frame;
                const canvas = canvasSize(event.attrs);
                hair = canvas / USUAL_CANVAS;
                const box = parseViewBox(event.attrs.viewBox);
                grid = { size: INK_CELL * hair, x: box?.x ?? 0, y: box?.y ?? 0 };
                spotSizes = { smallest: SPOT_SMALLEST * hair, largest: SPOT_LARGEST * canvas };
                stallFrom = event.end;
            }
            if (!event.selfClosing) stack.push(frame);
            else {
                const found = close(frame, event.end);
                if (found) return found;
            }
        }
        const pending = tokenizer.pending().length;
        if (pending > RUNAWAY_TAG) return { kind: "runaway", tag: null, at: fed - pending, close: closing(stack.at(-1) ?? null) };
        return fed - stallFrom > STALL ? stall() : null;
    };

    return {
        feed: (chunk) => (rut ??= step(chunk)),
        rut: () => rut,
    };
};
