/**
 * Watches the model's SVG for the ruts it falls into: the same elements or the
 * same spot over and over, a line of text scribbled as one squiggle, one tag
 * without end, or writing with nothing drawn. Each rut says where to cut.
 */

import { DRAWABLE, NOT_RENDERED } from "../svg/document.ts";
import { flatten, transformSubpaths } from "../svg/path.ts";
import { length, outlineOf, SHAPE_ELEMENTS } from "../svg/shapes.ts";
import { cascade, DEFAULT_STYLE, paints, type ComputedStyle } from "../svg/style.ts";
import { canvasOf, fitViewBox, IDENTITY, multiply, parseTransform, parseViewBox, translate, type Matrix, type Point } from "../svg/transform.ts";
import { createXmlTokenizer, type XmlEvent } from "../svg/xml.ts";
import { boundsOf, type Rect } from "./geometry.ts";
import { glyphsOf, sameGlyph, type Glyph } from "./glyphs.ts";
import { inkCells, sameTrace, traceOf, type Trace, type TraceGrid } from "./ink.ts";

export type Rut = {
    kind: "repeat" | "redraw" | "glyphs" | "runaway" | "stall";
    /** The opening tag of the element that showed it; null for a runaway or a long stall. */
    tag: string | null;
    /** Where to cut the SVG: everything from here on goes. */
    at: number;
    /** For a tag cut short, where it starts: it is drawn only once `close` ends it. Else `at`. */
    from: number;
    /** The end of a tag cut short, or the closing tags when the cut falls inside `<defs>`, so the model leaves it and draws. */
    close: string;
};

type LoopGuard = {
    /** Returns the rut once there is one, and the same rut from then on. */
    feed: (chunk: string) => Rut | null;
    rut: () => Rut | null;
};

/** Elements remembered, and how many copies of one among them make a loop. Real pictures have up to 6. */
const REPEAT_WINDOW = 60;
const REPEAT_LIMIT = 8;
/** Characters of copies written back to back that make a loop. Real pictures stay under about 1,000: a block of words written twice. */
const COPY_RUN = 2000;
/**
 * Characters written with nothing drawn. Notes and plans stay under about
 * 2,500, but a picture's `<defs>` can run to 13,000 with glyphs or gradients,
 * so this only backs up the copies, which catch a model stuck there sooner.
 */
const STALL = 16000;
/** Characters one tag may run to before it counts as a loop inside it. Real tags stay under about 1,500, which is as much of a longer one as is kept. */
const RUNAWAY_TAG = 3000;
const REAL_TAG = 1500;
/**
 * From `from` characters on, each `step` characters of a tag must add `cells`
 * new ink cells (eight units of line on a 1024 canvas), or it is a runaway.
 * Real long tags, such as a row of handwriting, add 24 or more per 500.
 */
const RETRACE = { from: 1000, step: 500, cells: 4 } as const;
/** The canvas size the model usually draws on; numbers one unit apart on it count as the same. */
const USUAL_CANVAS = 1024;
/** Drawn elements looked at for redraws, and how many on one spot make a loop. Real pictures have up to 3, such as a brush stroke laid in three tones. */
const SPOT_WINDOW = 12;
const SPOT_LIMIT = 6;
/** How much of each other's ink two shapes must lie on for one to be the other drawn again. */
const SPOT_SHARE = 0.8;
/** Ink grid cell size on a 1024 canvas: ink within a cell of other ink is on it, forgiving a unit or two of jitter. */
const INK_CELL = 2;
/** Shapes looked at for redraws: from 8 units on a 1024 canvas (smaller dots look alike on the grid) to a third of it (paper is often laid in coats). */
const SPOT_SMALLEST = 8;
const SPOT_LARGEST = 1 / 3;
/** Copies of one squiggle along a line, among the last ROW_WINDOW possible letters, that make a row written for words. Real pictures have up to 2. */
const ROW_LIMIT = 6;
const ROW_WINDOW = 40;
const SHAPES_KEPT = 120;
/** Letters are 5 to 48 units across on a 1024 canvas, and copies of one sit at most ROW_PITCH letter widths apart, middle to middle, at the median. */
const LETTER_SMALLEST = 5;
const LETTER_LARGEST = 48;
const ROW_PITCH = 2.5;
/** Units each point of a copy may stray from the first, as the model's copies wander a unit or so. */
const LETTER_SLACK = 1.5;
/** `<use>`s of shapes never made, among the elements drawn lately, that make a stall: the model writes from a font it only imagines. Real pictures have up to 1. */
const LOST_LIMIT = 4;

/** Attributes that only name an element: copies that differ only in these are still copies. */
const NAMES = new Set(["id", "xml:id", "class", "name", "data-name", "inkscape:label"]);
/** Elements whose children are parts of them, counted with them rather than alone. */
const COMPOUND = new Set(["text", "tspan", "textPath", "linearGradient", "radialGradient", "filter"]);
const TEXTUAL = new Set(["text", "tspan", "textPath"]);
const LINE_SO_FAR = /\s(d|points)\s*=\s*"([^"]*)/;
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
    key: string;
    numbers: number[];
    /** For a container never drawn: where its last finished child ends, where its first child that copies an earlier element starts, and its children so far. */
    lastChild: number;
    firstCopy: number;
    made: Frame[];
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

/** An `id` less the number it ends in: one name for `number-1`, `number-2` and so on, or `note`, `note2`. */
const stemOf = (id: string | undefined) => id?.replace(/[-_.]?\d+$/, "");

/**
 * Where the run of children named alike but for a number that `cut` is in
 * starts, in a container never drawn. Stuck in `<defs>`, the model makes up
 * such a set to stamp later: six live drawings of one whiteboard stamped what
 * a cut left 4 to 162 times, none a shape the photo has. So the whole set goes.
 */
const setStart = (cut: Frame): Frame => {
    let top = cut;
    while (top.parent?.hidden && top.parent.parent?.hidden) top = top.parent;
    const [stem, made] = [stemOf(top.attrs.id), top.parent?.hidden ? top.parent.made : []];
    if (stem === undefined) return cut;
    let first = made.indexOf(top);
    while (first > 0 && stemOf(made[first - 1].attrs.id) === stem) first--;
    return first >= 0 ? made[first] : cut;
};

/** `copy`, or the outermost element around it that began after `after`, so a cut leaves no empty shell. */
const lift = (copy: Frame, after: number) => {
    let top = copy;
    for (let f = copy.parent; f && f.at >= after; f = f.parent) top = f;
    return top;
};

/** Just before the second copy in the closely spaced run at the end, so one stays; earlier copies are the picture's own. */
const loopCut = (copies: Frame[]): Frame => {
    const at = copies.map((c) => c.at);
    const period = at[at.length - 1] - at[at.length - 2];
    let first = at.length - 2;
    while (first > 0 && at[first] - at[first - 1] <= 2 * period + 40) first--;
    return lift(copies[first + 1], copies[first].end);
};

/** The transform an element adds, a nested `<svg>`'s place and `viewBox` included, as in the drawing. */
const ownMatrix = (name: string, attrs: Record<string, string>): Matrix => {
    const own = parseTransform(attrs.transform);
    if (name !== "svg") return own;
    const [x, y, width, height] = [length(attrs.x), length(attrs.y), length(attrs.width), length(attrs.height)];
    const box = parseViewBox(attrs.viewBox);
    return multiply(own, box && width > 0 && height > 0 ? fitViewBox(box, { x, y, width, height }) : translate(x, y));
};

/** Null when a `<use>` names no `id` or copies from another file. */
const hrefOf = (attrs: Record<string, string>) => {
    const href = attrs.href ?? attrs["xlink:href"];
    return href?.startsWith("#") ? href.slice(1) : null;
};

/** The SVG to carry on from: what was drawn, cut back and out of any `<defs>`, then a tag cut short and ended, yet to be drawn. */
export const resume = (svg: string, rut: Rut): { drawn: string; rest: string } => {
    if (rut.from < rut.at) return { drawn: svg.slice(0, rut.from), rest: svg.slice(rut.from, rut.at) + rut.close };
    return { drawn: rut.close ? svg.slice(0, rut.at).trimEnd() + rut.close : svg.slice(0, rut.at), rest: "" };
};

const PATH_STEP = /[MLHVCSQTAZ][^MLHVCSQTAZ]*$/i;
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
const STEP_NUMBERS: Record<string, number> = { M: 2, L: 2, T: 2, H: 1, V: 1, S: 4, Q: 4, C: 6, A: 7, Z: 0 };

/** Where the last whole step of `takes` numbers ends, or 0. The last number may be cut off, so it never counts. */
const wholeSteps = (numbers: string, takes: number): number => {
    const whole = [...numbers.matchAll(NUMBER)].slice(0, -1);
    const last = whole[whole.length - (whole.length % takes) - 1];
    return last ? last.index + last[0].length : 0;
};

/** Where the last whole step ends in `d`, cut off anywhere: in its last command if that draws one, or else before it. */
const wholePath = (d: string): number => {
    const at = d.search(PATH_STEP);
    if (at < 0) return 0;
    const letter = d[at].toUpperCase();
    const takes = STEP_NUMBERS[letter];
    if (takes === 0) return at + 1;
    const end = wholeSteps(d.slice(at + 1), takes);
    // A move alone draws nothing: its first point is where the line starts.
    const moves = letter === "M" && (d.slice(at + 1, at + 1 + end).match(NUMBER)?.length ?? 0) <= takes;
    return end > 0 && !moves ? at + 1 + end : at;
};

/**
 * A shape's tag cut to end on a whole step of its line within `limit`
 * characters, inside the last command, as the model writes many lines as one
 * M and a row of points. Null for any other tag, or with no line left.
 */
const cutShort = (tag: string, limit: number): string | null => {
    const name = /^<\s*([\w:-]+)/.exec(tag)?.[1];
    const found = LINE_SO_FAR.exec(tag);
    if (!name || !SHAPE_ELEMENTS.has(name) || !found) return null;
    const start = found.index + found[0].length - found[2].length;
    const value = tag.slice(start, Math.max(start, limit));
    const kept = value.slice(0, found[1] === "d" ? wholePath(value) : wholeSteps(value, 2)).trimEnd();
    return (kept.match(NUMBER)?.length ?? 0) > 2 ? tag.slice(0, start) + kept : null;
};

/**
 * `tries` running at one place and `cuts` in all are assumed, not measured. A
 * cut under `past` characters on from the last is at the same place: of four
 * gaps seen between cuts, one was 94 characters and the rest 6,000 or more.
 */
export const RETRY = { tries: 2, past: 1000, cuts: 6 } as const;

/** `tries` counts the cuts running at one place, and `at` is where the last fell. */
export type Retries = { cuts: number; tries: number; at: number };

export const NO_RETRIES: Retries = { cuts: 0, tries: 0, at: 0 };

/** Null when the model has had its tries. */
export const retryAfter = (retries: Retries, at: number): Retries | null => {
    const moved = retries.cuts > 0 && at - retries.at >= RETRY.past;
    const next = { cuts: retries.cuts + 1, tries: moved ? 1 : retries.tries + 1, at };
    return next.tries > RETRY.tries || next.cuts > RETRY.cuts ? null : next;
};

/**
 * Copies match once names are dropped and numbers a hair apart count as the
 * same, inside matching opening tags: so a table's rows are not copies, but
 * `note2`, `note3` with one shape are.
 */
export const createLoopGuard = (): LoopGuard => {
    const tokenizer = createXmlTokenizer();
    const stack: Frame[] = [];
    let root: Frame | null = null;
    let hair = 1;
    let grid: TraceGrid = { size: INK_CELL, x: 0, y: 0 };
    let spotSizes = { smallest: SPOT_SMALLEST, largest: USUAL_CANVAS * SPOT_LARGEST };
    let fed = 0;
    let rut: Rut | null = null;
    const recent: Frame[] = [];
    const byKey = new Map<string, Frame[]>();
    /** The earliest element in the run of copies written back to back, while the last one was a copy. */
    let runFrom: Frame | null = null;
    /** The end of the last element drawn, or of `<defs>`. */
    let stallFrom = 0;
    const drawn: { frame: Frame; trace: Trace | null; bare: boolean }[] = [];
    const letters: { frame: Frame; glyph: Glyph }[] = [];
    /** Elements drawn lately, with the box around a shape's lines and whether its strokes are no bigger than letters: where a row of squiggles is cut back to. */
    const shapes: { frame: Frame; box: Rect | null; small: boolean }[] = [];
    /** Where the last stroke drawn ended. */
    const pen: { at: Point | null } = { at: null };
    /** Every `id` so far, known from its element's opening tag, as in the drawing. */
    const named = new Set<string>();
    const lost: Frame[] = [];
    let letterSizes = { smallest: LETTER_SMALLEST, largest: LETTER_LARGEST };
    const styles = new WeakMap<Frame, ComputedStyle>();
    let styled = false;

    const styleOf = (f: Frame): ComputedStyle => {
        let style = styles.get(f);
        if (!style) styles.set(f, (style = cascade(f.parent ? styleOf(f.parent) : DEFAULT_STYLE, f.attrs)));
        return style;
    };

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

    const repeat = (cut: Frame, last: Frame, kind: Rut["kind"] = "repeat"): Rut => {
        const from = setStart(cut);
        return { kind, tag: last.raw, at: from.at, from: from.at, close: closing(from.parent) };
    };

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
     * A shape that paints nothing counts only with others that paint nothing:
     * SVGs that draw fill and stroke apart write a line again as a fill its
     * group leaves bare, then move on.
     */
    const redrawn = (f: Frame, trace: Trace | null, bare: boolean): Rut | null => {
        const same: Frame[] = [];
        if (trace) for (const d of drawn) if (d.trace && d.bare === bare && sameTrace(trace, d.trace, SPOT_SHARE, grid)) same.push(d.frame);
        drawn.push({ frame: f, trace, bare });
        if (drawn.length >= SPOT_WINDOW) drawn.shift();
        return same.length + 1 >= SPOT_LIMIT ? repeat(lift(same[1], same[0].end), f, "redraw") : null;
    };

    /** Where to cut to go back to just before the element drawn `at` in `shapes`, leaving no empty shell. */
    const before = (at: number) => lift(shapes[at].frame, at > 0 ? shapes[at - 1].frame.end : shapes[at].frame.at);

    /** Back over the letter-sized shapes just before `first`, on its line and to its left: the row's other scribbles. */
    const rowStart = (first: Frame, glyph: Glyph): Frame => {
        let at = shapes.findIndex((s) => s.frame === first);
        // A row older than the shapes kept is cut just before its first copy.
        if (at < 0) return first;
        const size = Math.max(glyph.box.width, glyph.box.height);
        const [top, bottom] = [glyph.y - 2 * size, glyph.y + 2 * size];
        while (at > 0) {
            const { box, small } = shapes[at - 1];
            if (!box || !small || box.y < top || box.y + box.height > bottom || box.x > glyph.box.x) break;
            at--;
        }
        return before(at);
    };

    /** A row of one squiggle packed like letters along a line is cut before the row, no copy kept, so the model can write the words as text. */
    const scribbled = (f: Frame, glyphs: Glyph[]): Rut | null => {
        for (const glyph of glyphs) {
            const width = Math.max(glyph.box.width, glyph.box.height / 2, hair);
            const row = [{ frame: f, glyph }];
            for (let i = letters.length - 1; i >= 0; i--) {
                const earlier = letters[i].glyph;
                const onLine = Math.abs(earlier.y - glyph.y) <= 0.3 * Math.max(glyph.box.height, 2 * hair) + hair;
                if (onLine && earlier.x < row[0].glyph.x - width / 2 && sameGlyph(glyph, earlier, LETTER_SLACK * hair)) row.unshift(letters[i]);
            }
            letters.push({ frame: f, glyph });
            if (letters.length > ROW_WINDOW) letters.shift();
            if (row.length < ROW_LIMIT) continue;
            const pitches = row.slice(1).map((r, i) => (r.glyph.x - row[i].glyph.x) / width).sort((a, b) => a - b);
            if (pitches[Math.floor((pitches.length - 1) / 2)] > ROW_PITCH) continue;
            return repeat(rowStart(row[0].frame, row[0].glyph), f, "glyphs");
        }
        return null;
    };

    /** The stall's cut goes before the run of `<use>`s the first lost one is in, as they set out one heading or picture together. */
    const missed = (f: Frame): Rut | null => {
        lost.push(f);
        while (lost[0].at < shapes[0].frame.at) lost.shift();
        if (lost.length < LOST_LIMIT) return null;
        let at = shapes.findIndex((s) => s.frame === lost[0]);
        while (at > 0 && shapes[at - 1].frame.name === "use" && shapes[at - 1].frame.parent === lost[0].parent) at--;
        return repeat(before(at), f, "stall");
    };

    const looked = (f: Frame): Rut | null => {
        const lines = SHAPE_ELEMENTS.has(f.name) ? flatten(transformSubpaths(outlineOf(f.name, f.attrs), f.matrix), hair) : [];
        // A style sheet may paint what the attributes leave bare, so with one every shape counts as painted.
        const bare = lines.length > 0 && !styled && !paints(styleOf(f));
        const trace = lines.length > 0 ? traceOf(lines, spotSizes) : null;
        const small = lines.every((l) => {
            const b = boundsOf(l.points);
            return !b || Math.max(b.width, b.height) <= letterSizes.largest;
        });
        shapes.push({ frame: f, box: trace?.box ?? boundsOf(lines.flatMap((l) => l.points)), small });
        if (shapes.length > SHAPES_KEPT) shapes.shift();
        const found = redrawn(f, trace, bare) ?? scribbled(f, glyphsOf(lines, hair, letterSizes, pen));
        // A `<use>` of an `id` no element has draws nothing.
        const id = f.name === "use" ? hrefOf(f.attrs) : null;
        return found ?? (id !== null && !named.has(id) ? missed(f) : null);
    };

    const close = (f: Frame, end: number): Rut | null => {
        f.end = end;
        f.markup += "</>";
        const parent = f.parent;
        if (!parent) return null;
        if (parent.hidden) parent.lastChild = end;
        else if (DRAWABLE.has(f.name) || f.name === "defs") stallFrom = end;
        // The root and <defs> are never compared, so they gather no markup.
        if (parent !== root && parent.name !== "defs") {
            parent.markup += f.markup;
            for (const n of f.markupNumbers) parent.markupNumbers.push(n);
        }
        if (COMPOUND.has(parent.name) || f.name === "defs") return null;
        return count(f) ?? (DRAWABLE.has(f.name) && !f.hidden ? looked(f) : null);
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
            made: [],
            attrs,
            // The root's own place on the board doesn't matter: ink is compared in its units.
            matrix: parent ? multiply(parent.matrix, ownMatrix(name, attrs)) : IDENTITY,
        };
    };

    /** Inside `<defs>` the cut goes before its first child that copies an earlier one, or else after its last whole child, and closes it; elsewhere just after the last thing drawn. */
    const stall = (): Rut => {
        const container = stack.find((f) => f.hidden);
        if (!container) return { kind: "stall", tag: null, at: stallFrom, from: stallFrom, close: "" };
        const at = container.firstCopy >= 0 ? container.firstCopy : container.lastChild;
        return { kind: "stall", tag: null, at, from: at, close: closing(container) };
    };

    /** The tag being written, once watched (see RETRACE): where it starts, how long it was when last looked at, and its ink then. */
    let watched = { at: -1, length: 0, cells: 0 };

    const lineSoFar = (tag: string): number | null => {
        const name = /^<\s*([\w:-]+)/.exec(tag)?.[1];
        const [, attribute, value] = LINE_SO_FAR.exec(tag) ?? [];
        if (!name || !SHAPE_ELEMENTS.has(name) || attribute === undefined) return null;
        // A number cut off at the end would put a point where the model never meant one.
        const written = { [attribute]: value.replace(/[\d.eE+-]+$/, "") };
        const lines = flatten(transformSubpaths(outlineOf(name, written), stack.at(-1)?.matrix ?? IDENTITY), hair);
        return inkCells(lines, grid).size;
    };

    /** How long `pending` was when its ink last reached somewhere new, once it has gone over its own line for RETRACE.step since; null while its ink grows. */
    const retracedFrom = (pending: string): number | null => {
        const at = fed - pending.length;
        if (watched.at !== at) watched = { at, length: 0, cells: 0 };
        if (pending.length < watched.length + RETRACE.step || pending.length < RETRACE.from - RETRACE.step) return null;
        const cells = lineSoFar(pending);
        const looked = watched.length > 0 && pending.length >= RETRACE.from;
        const was = watched;
        watched = { at, length: pending.length, cells: cells ?? 0 };
        return cells !== null && looked && cells - was.cells < RETRACE.cells ? was.length : null;
    };

    /**
     * A shape's tag is cut short at `sound` and ended: set back to before it,
     * the model wrote the same tag again three times running at one path of
     * dots. In `<defs>`, where a shape draws nothing, the tag goes whole.
     */
    const runaway = (pending: string, sound: number): Rut => {
        const from = fed - pending.length;
        const leave = closing(stack.at(-1) ?? null);
        const short = leave === "" ? cutShort(pending, sound) : null;
        return short === null ? { kind: "runaway", tag: null, at: from, from, close: leave } : { kind: "runaway", tag: null, at: from + short.length, from, close: `"/>` };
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
            if (frame.parent?.hidden) frame.parent.made.push(frame);
            if (event.attrs.id !== undefined) named.add(event.attrs.id);
            if (event.name === "style") styled = true;
            if (!root) {
                root = frame;
                // The same canvas the drawing reads, so an SVG that names no size is judged at the drawing's scale.
                const box = canvasOf(event.attrs);
                const canvas = Math.max(box.width, box.height);
                hair = canvas / USUAL_CANVAS;
                grid = { size: INK_CELL * hair, x: box.x, y: box.y };
                spotSizes = { smallest: SPOT_SMALLEST * hair, largest: SPOT_LARGEST * canvas };
                letterSizes = { smallest: LETTER_SMALLEST * hair, largest: LETTER_LARGEST * hair };
                stallFrom = event.end;
            }
            if (!event.selfClosing) stack.push(frame);
            else {
                const found = close(frame, event.end);
                if (found) return found;
            }
        }
        const pending = tokenizer.pending();
        const sound = retracedFrom(pending) ?? (pending.length > RUNAWAY_TAG ? REAL_TAG : null);
        if (sound !== null) return runaway(pending, sound);
        return fed - stallFrom > STALL ? stall() : null;
    };

    return {
        feed: (chunk) => (rut ??= step(chunk)),
        rut: () => rut,
    };
};
