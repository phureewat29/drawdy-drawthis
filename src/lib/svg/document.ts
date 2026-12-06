/**
 * An SVG document that grows as its text streams in. Each drawable element
 * is reported once, the moment it is complete, so drawing can start long
 * before the document ends. Elements keep their ancestors, which decide
 * their style and placement.
 */

import { SHAPE_ELEMENTS } from "./shapes.ts";
import { parseStylesheet, type CssRule } from "./style.ts";
import { createXmlTokenizer } from "./xml.ts";

export type SvgNode = {
    name: string;
    attrs: Record<string, string>;
    children: SvgNode[];
    parent: SvgNode | null;
    /** For a text run (`#text`), its text. */
    text: string;
    closed: boolean;
    /** The opening tag as written, for spotting repeats. */
    raw: string;
};

/** Containers whose content is never drawn where it stands. */
export const NOT_RENDERED = new Set([
    "defs",
    "clipPath",
    "mask",
    "pattern",
    "marker",
    "symbol",
    "linearGradient",
    "radialGradient",
    "filter",
    "title",
    "desc",
    "style",
    "metadata",
    "script",
    "foreignObject",
]);

/** Elements that put something on the page. */
export const DRAWABLE = new Set([...SHAPE_ELEMENTS, "text", "use"]);

/** Elements whose text content is drawn. */
const TEXTUAL = new Set(["text", "tspan", "textPath"]);

/** The name given to runs of text, kept as children so they stay in order with tspans. */
export const TEXT_RUN = "#text";

export type SvgStream = {
    /** Feeds model output; returns the drawables it completed, in document order. */
    feed: (chunk: string) => SvgNode[];
    root: () => SvgNode | null;
    byId: (id: string) => SvgNode | undefined;
    /** Whether the root `<svg>` has closed: the document is complete. */
    finished: () => boolean;
    /** The rules of every `<style>` sheet closed so far. */
    rules: () => readonly CssRule[];
};

export const isRendered = (node: SvgNode): boolean => {
    for (let n = node.parent; n; n = n.parent) {
        if (NOT_RENDERED.has(n.name)) return false;
    }
    return true;
};

const SUPERSCRIPT: Record<string, string> = {
    ...Object.fromEntries([..."0123456789"].map((d, i) => [d, "⁰¹²³⁴⁵⁶⁷⁸⁹"[i]])),
    "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ",
};
const SUBSCRIPT: Record<string, string> = {
    ...Object.fromEntries([..."0123456789"].map((d, i) => [d, "₀₁₂₃₄₅₆₇₈₉"[i]])),
    "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎",
};

/**
 * Raised or lowered text (a square, a chemical formula's count) as
 * superscript or subscript characters, since board text has no baseline
 * of its own. Text with no such characters, such as a fit class (H7), stays
 * as it is: that is how it is written by hand.
 */
const script = (text: string, raised: boolean) => {
    const table = raised ? SUPERSCRIPT : SUBSCRIPT;
    const chars = [...text.trim()];
    return chars.length > 0 && chars.every((c) => table[c]) ? chars.map((c) => table[c]).join("") : text;
};

/** Which way a tspan moves the baseline, from `baseline-shift`: up is negative, as with `dy`. */
const baselineShift = (n: SvgNode): number => {
    const value = n.attrs["baseline-shift"] ?? /baseline-shift\s*:\s*([^;]+)/.exec(n.attrs.style ?? "")?.[1];
    if (!value) return 0;
    if (value.trim() === "super") return -1;
    if (value.trim() === "sub") return 1;
    return -Math.sign(parseFloat(value) || 0);
};

/**
 * The codes CAD programs write in dimension text for their symbols, as the
 * model writes them too: "<MOD-DIAM>12" is ⌀12.
 */
const CAD_SYMBOLS: Record<string, string> = {
    "MOD-DIAM": "⌀",
    "MOD-DEG": "°",
    "MOD-PM": "±",
    "MOD-SQUARE": "□",
    "HOLE-DEPTH": "↧",
    "HOLE-SPOT": "⌴",
    "HOLE-CSINK": "⌵",
};

const cadSymbols = (text: string) => text.replace(/<([A-Z]+-[A-Z]+)>/g, (code, name: string) => CAD_SYMBOLS[name] ?? code);

/**
 * One line of a `<text>`: its words, and where its baseline starts, in the
 * text's own user space. `textLength` is the room the picture fits the line
 * to, when it says.
 */
export type TextLine = { text: string; x: number; y: number; fontSize: number; textLength?: number };

/**
 * How far, in ems of the line, the baseline must move to start a new line
 * (`line`, for a tspan that sets its own `x` or `y`) or to raise or lower a
 * smaller tspan within one (`script`). Raised and lowered text moves about
 * half an em; lines of writing sit about an em apart or more.
 */
const BASELINE = { line: 0.7, script: 0.1 } as const;

/**
 * About how far a picture's own font advances per narrow character, in
 * ems: a little above most fonts (Arial, Georgia, Comic Sans: 0.5 to
 * 0.53). It places a line that sets its own baseline but not its `x`,
 * which SVG starts where the text before it ended, and it is the room the
 * planner fits a label to when the picture doesn't say (see `plan.ts`).
 */
export const PICTURE_EM = 0.55;

/** The first value of a position attribute (`x`, `dy`...), with `em` taken as `fontSize`; null if unset. */
const coordinate = (value: string | undefined, fontSize: number): number | null => {
    const token = value?.trim().split(/[\s,]+/)[0];
    const n = parseFloat(token ?? "");
    if (!Number.isFinite(n)) return null;
    return token!.endsWith("em") ? n * fontSize : n;
};

const setsFontSize = (n: SvgNode) => n.attrs["font-size"] !== undefined || /font-size/.test(n.attrs.style ?? "");

/**
 * Attribute markup the model slips into a text's words when it closes the
 * tag too soon (`<text x="130">"Do you want to" textLength="62">"Do you
 * want"</text>`): a name="value" pair right before a ">" that the next word
 * follows with no space, as a tag's end does. Text with a "<" of its own is
 * markup written out on purpose, such as a label in a diagram of HTML.
 */
const STRAY_MARKUP = /\s[A-Za-z][\w:-]*="[^"]*"\/?>\S/;

/** A text's words without the markup slipped into them (see STRAY_MARKUP): what follows the last ">", unquoted. */
const withoutMarkup = (text: string): string => {
    if (text.includes("<") || !STRAY_MARKUP.test(text)) return text;
    const words = text
        .slice(text.lastIndexOf(">") + 1)
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .trim();
    return words || text;
};

const squeezed = (s: string) => s.replace(/\s+/g, "");

/**
 * The model's reading of a one-line text (its `data-ocr`), which mends the
 * words its tspans split or run together, unless the reading stops short of
 * the words written out: a bare quote inside it ends the attribute early
 * (`data-ocr="How to Create "10X"` reads "How to Create "), so the written
 * words, which go on from where the reading stops, are the whole of it.
 */
const readingOf = (ocr: string | undefined, written: string): string | undefined => {
    const [read, own] = [squeezed(cadSymbols(ocr ?? "")), squeezed(written)];
    return own.length > read.length && own.startsWith(read) ? undefined : ocr?.trim() || undefined;
};

/**
 * The lines of a `<text>` element, in order: each tspan that sets its own
 * `y`, or `x` with a `dy`, and so moves the baseline a line or more, starts
 * a new one, as models write wrapped notes. Whitespace is collapsed, CAD
 * codes become their symbols and markup slipped into the words goes (see
 * STRAY_MARKUP). Text on one line keeps the model's OCR text (`data-ocr`)
 * when it has one, unless it stops short of the words (see `readingOf`);
 * over several lines that is just the lines joined, so each line keeps its
 * own words. `sizeOf` gives an element's font size, in user units.
 */
export const textLines = (node: SvgNode, sizeOf: (n: SvgNode) => number): TextLine[] => {
    type Open = { parts: string[]; x: number; y: number; fontSize: number; textLength?: number };
    const lines: Open[] = [];
    let line: Open | null = null;
    // Where the next character goes, as SVG moves it: `dx` and `dy` last past the tspan that sets them.
    const pen = { x: 0, y: 0 };
    // The element that last set a position: a line it starts takes its size and textLength.
    let opener = node;
    // What raised and lowered text is measured from: the line's baseline, or a fresh start along it.
    let base = 0;
    const visit = (el: SvgNode, small: boolean) => {
        const size = sizeOf(el);
        const [x, y] = [coordinate(el.attrs.x, size), coordinate(el.attrs.y, size)];
        pen.x = (x ?? pen.x) + (coordinate(el.attrs.dx, size) ?? 0);
        pen.y = (y ?? pen.y) + (coordinate(el.attrs.dy, size) ?? 0);
        if (x !== null || y !== null) {
            opener = el;
            if (line && Math.abs(pen.y - line.y) >= BASELINE.line * line.fontSize) line = null;
            else if (line && x !== null) {
                // Moved along the same line (a column, a fresh start): a space keeps the words apart.
                line.parts.push(" ");
                base = pen.y;
            }
        }
        for (const c of el.children) {
            if (c.name === TEXT_RUN) {
                if (!line && c.text.trim() === "") continue;
                if (!line) {
                    const length = parseFloat(opener.attrs.textLength ?? "");
                    line = { parts: [], x: pen.x, y: pen.y, fontSize: sizeOf(opener), ...(length > 0 ? { textLength: length } : {}) };
                    lines.push(line);
                    base = pen.y;
                }
                // A slip of the pen is neither raised nor lowered.
                const drift = pen.y - base;
                const shift = baselineShift(el) || (small && Math.abs(drift) > BASELINE.script * line.fontSize ? Math.sign(drift) : 0);
                line.parts.push(el !== node && shift !== 0 ? script(c.text, shift < 0) : c.text);
                pen.x += c.text.replace(/\s+/g, " ").length * PICTURE_EM * size;
            } else if (TEXTUAL.has(c.name)) {
                visit(c, small || setsFontSize(c));
            }
        }
    };
    visit(node, false);
    const found = lines
        .map(({ parts, ...at }) => ({ ...at, text: cadSymbols(withoutMarkup(parts.join("").replace(/\s+/g, " ").trim())) }))
        .filter((l) => l.text !== "");
    if (found.length > 1) return found;
    const ocr = readingOf(node.attrs["data-ocr"], found[0]?.text ?? "");
    // OCR text with nothing written under it goes where the text's positions leave the pen.
    const one = found[0] ?? (ocr ? { x: pen.x, y: pen.y, fontSize: sizeOf(node), text: "" } : null);
    if (!one) return [];
    // One line: the whole text's own textLength is the line's.
    const length = parseFloat(node.attrs.textLength ?? "");
    return [{ ...one, ...(ocr ? { text: cadSymbols(ocr) } : {}), ...(length > 0 ? { textLength: length } : {}) }];
};

export const createSvgStream = (onRoot?: (root: SvgNode) => void): SvgStream => {
    const tokenizer = createXmlTokenizer();
    const ids = new Map<string, SvgNode>();
    const stack: SvgNode[] = [];
    let root: SvgNode | null = null;
    let finished = false;
    let rules: CssRule[] = [];

    const close = (node: SvgNode, out: SvgNode[]) => {
        node.closed = true;
        if (node.name === "style") rules = [...rules, ...parseStylesheet(node.text, rules.length)];
        if (DRAWABLE.has(node.name) && isRendered(node) && root !== null && isUnder(node, root)) out.push(node);
        if (node === root) finished = true;
    };
    const isUnder = (node: SvgNode, ancestor: SvgNode) => {
        for (let n: SvgNode | null = node; n; n = n.parent) if (n === ancestor) return true;
        return false;
    };

    const feed = (chunk: string): SvgNode[] => {
        const out: SvgNode[] = [];
        if (finished) return out;
        for (const event of tokenizer.feed(chunk)) {
            if (finished) break;
            switch (event.kind) {
                case "open": {
                    const parent = stack.at(-1) ?? null;
                    // Nothing counts before the root <svg>: stray text or tags are skipped.
                    if (!root && event.name !== "svg") break;
                    const node: SvgNode = {
                        name: event.name,
                        attrs: event.attrs,
                        children: [],
                        parent,
                        text: "",
                        closed: false,
                        raw: event.raw,
                    };
                    parent?.children.push(node);
                    if (!root) {
                        root = node;
                        onRoot?.(node);
                    }
                    if (event.attrs.id && !ids.has(event.attrs.id)) ids.set(event.attrs.id, node);
                    if (event.selfClosing) close(node, out);
                    else stack.push(node);
                    break;
                }
                case "close": {
                    // Unbalanced tags are forgiven: close back to the matching one.
                    const at = stack.map((n) => n.name).lastIndexOf(event.name);
                    if (at < 0) break;
                    while (stack.length > at) close(stack.pop()!, out);
                    break;
                }
                case "text": {
                    const top = stack.at(-1);
                    if (top?.name === "style") top.text += event.text;
                    else if (top && TEXTUAL.has(top.name)) {
                        top.children.push({ name: TEXT_RUN, attrs: {}, children: [], parent: top, text: event.text, closed: true, raw: "" });
                    }
                    break;
                }
            }
        }
        return out;
    };

    return { feed, root: () => root, byId: (id) => ids.get(id), finished: () => finished, rules: () => rules };
};
