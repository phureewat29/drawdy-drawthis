import { SHAPE_ELEMENTS } from "./shapes.ts";
import { parseStylesheet, type CssRule } from "./style.ts";
import { createXmlTokenizer } from "./xml.ts";

export type SvgNode = {
    name: string;
    attrs: Record<string, string>;
    children: SvgNode[];
    parent: SvgNode | null;
    /** A text run's text, or a `<style>` sheet's. */
    text: string;
};

// Containers whose content is never drawn where it stands.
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

export const DRAWABLE = new Set([...SHAPE_ELEMENTS, "text", "use"]);

const TEXTUAL = new Set(["text", "tspan", "textPath"]);

// Runs of text are kept as children so they stay in order with tspans.
const TEXT_RUN = "#text";

type SvgStream = {
    /** Returns the drawables the chunk completed, in document order. */
    feed: (chunk: string) => SvgNode[];
    byId: (id: string) => SvgNode | undefined;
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

// Board text has no baseline shift, so raised or lowered text becomes super- or subscript characters;
// text with a character that has none, such as a fit class (H7), stays as written, as by hand.
const script = (text: string, raised: boolean) => {
    const table = raised ? SUPERSCRIPT : SUBSCRIPT;
    const chars = [...text.trim()];
    return chars.length > 0 && chars.every((c) => table[c]) ? chars.map((c) => table[c]).join("") : text;
};

/** Up is negative, as with `dy`. */
const baselineShift = (n: SvgNode): number => {
    const value = n.attrs["baseline-shift"] ?? /baseline-shift\s*:\s*([^;]+)/.exec(n.attrs.style ?? "")?.[1];
    if (!value) return 0;
    if (value.trim() === "super") return -1;
    if (value.trim() === "sub") return 1;
    return -Math.sign(parseFloat(value) || 0);
};

// CAD programs write these codes in dimension text, and so does the model: "<MOD-DIAM>12" is ⌀12.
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

/** `x` and `y`: where the baseline starts, in the text's own user space. */
type TextLine = { text: string; x: number; y: number; fontSize: number; textLength?: number };

// In ems of the line: raised and lowered text moves about half an em, lines of writing sit an em apart or more.
const BASELINE = { line: 0.7, script: 0.1 } as const;

/** A picture font's advance per narrow character, in ems: a little above most fonts (Arial, Georgia, Comic Sans: 0.5 to 0.53). */
export const PICTURE_EM = 0.55;

/** The first value of a position list (`x`, `dy`...), with `em` taken as `fontSize`. */
const coordinate = (value: string | undefined, fontSize: number): number | null => {
    const token = value?.trim().split(/[\s,]+/)[0];
    const n = parseFloat(token ?? "");
    if (!Number.isFinite(n)) return null;
    return token!.endsWith("em") ? n * fontSize : n;
};

const setsFontSize = (n: SvgNode) => n.attrs["font-size"] !== undefined || /font-size/.test(n.attrs.style ?? "");

// Markup the model slips into a text's words when it closes the tag too soon: `<text x="130">"Do you want to" textLength="62">"Do you want"</text>`.
// Text with a "<" of its own is markup written out on purpose.
const STRAY_MARKUP = /\s[A-Za-z][\w:-]*="[^"]*"\/?>\S/;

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

// A bare quote inside `data-ocr` ends the attribute early (`data-ocr="How to Create "10X"` reads "How to Create "),
// so written words that go on past the reading win.
const readingOf = (ocr: string | undefined, written: string): string | undefined => {
    const [read, own] = [squeezed(cadSymbols(ocr ?? "")), squeezed(written)];
    return own.length > read.length && own.startsWith(read) ? undefined : ocr?.trim() || undefined;
};

/** A tspan that moves the baseline a line or more starts a new line. One line takes the model's `data-ocr` reading; several keep their own words. */
export const textLines = (node: SvgNode, sizeOf: (n: SvgNode) => number): TextLine[] => {
    type Open = { parts: string[]; x: number; y: number; fontSize: number; textLength?: number };
    const lines: Open[] = [];
    let line: Open | null = null;
    // Where the next character goes, as SVG moves it: `dx` and `dy` last past the tspan that sets them.
    const pen = { x: 0, y: 0 };
    // A line takes its size and textLength from the element that last set a position.
    let opener = node;
    // Raised and lowered text is measured from the line's baseline, or a fresh start along it.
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
    // One line takes the whole text's textLength.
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
        if (node.name === "style") rules = [...rules, ...parseStylesheet(node.text, rules.length)];
        if (DRAWABLE.has(node.name) && isRendered(node)) out.push(node);
        if (node === root) finished = true;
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
                        top.children.push({ name: TEXT_RUN, attrs: {}, children: [], parent: top, text: event.text });
                    }
                    break;
                }
            }
        }
        return out;
    };

    return { feed, byId: (id) => ids.get(id), finished: () => finished, rules: () => rules };
};
