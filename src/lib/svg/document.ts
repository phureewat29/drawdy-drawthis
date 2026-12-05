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
const NOT_RENDERED = new Set([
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

const DRAWABLE = new Set([...SHAPE_ELEMENTS, "text", "use"]);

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

/** Text of a `<text>` element: its own and its tspans', whitespace collapsed, CAD codes as their symbols. */
export const textContent = (node: SvgNode): string => cadSymbols(rawText(node));

const rawText = (node: SvgNode): string => {
    const own = node.attrs["data-ocr"];
    if (own) return own.trim();
    const parts: string[] = [];
    // `dy` moves the baseline for everything after it; a tspan with its own `x` starts a new line.
    let drift = 0;
    const walk = (n: SvgNode, small: boolean) => {
        for (const c of n.children) {
            if (c.name === TEXT_RUN) {
                const shift = baselineShift(n) || (small ? Math.sign(drift) : 0);
                parts.push(n !== node && shift !== 0 ? script(c.text, shift < 0) : c.text);
            } else if (TEXTUAL.has(c.name)) {
                if (c.attrs.x !== undefined || c.attrs.y !== undefined) {
                    // A new line: a space keeps its first word off the last line's.
                    drift = 0;
                    if (parts.length > 0) parts.push(" ");
                }
                drift += parseFloat(c.attrs.dy ?? "") || 0;
                walk(c, small || c.attrs["font-size"] !== undefined || /font-size/.test(c.attrs.style ?? ""));
            }
        }
    };
    walk(node, false);
    return parts.join("").replace(/\s+/g, " ").trim();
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
