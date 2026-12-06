/**
 * The style cascade the drawing needs: presentation attributes and inline
 * `style`, inherited down the tree. Style sheets (`<style>`) are ignored.
 */

import { parseColor, type Rgba } from "./color.ts";
import { parseNumbers } from "./transform.ts";

export type PaintRef =
    | { kind: "none" }
    | { kind: "color"; color: Rgba }
    | { kind: "current" }
    /** A gradient or pattern, with the colour to use if it can't be found. */
    | { kind: "url"; id: string; fallback: Rgba | null };

export type ComputedStyle = {
    fill: PaintRef;
    stroke: PaintRef;
    fillOpacity: number;
    strokeOpacity: number;
    strokeWidth: number;
    fillRule: "nonzero" | "evenodd";
    /** Dash lengths, or null for a solid line. */
    dash: number[] | null;
    color: Rgba;
    fontSize: number;
    fontWeight: number;
    textAnchor: "start" | "middle" | "end";
    /** Group and element opacity, multiplied down the tree (not inherited as such). */
    opacity: number;
    hidden: boolean;
    markerStart: string | null;
    markerEnd: string | null;
    /**
     * What the element and the groups around it say of its line: nothing
     * (`unset`); a pen's width, caps, joins or dashes but never a colour, not
     * even "none" (`uncoloured`); or a colour (`set`).
     */
    pen: "unset" | "uncoloured" | "set";
};

const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

export const DEFAULT_STYLE: ComputedStyle = {
    fill: { kind: "color", color: BLACK },
    stroke: { kind: "none" },
    fillOpacity: 1,
    strokeOpacity: 1,
    strokeWidth: 1,
    fillRule: "nonzero",
    dash: null,
    color: BLACK,
    fontSize: 16,
    fontWeight: 400,
    textAnchor: "start",
    opacity: 1,
    hidden: false,
    markerStart: null,
    markerEnd: null,
    pen: "unset",
};

/** Inline `style` declarations as a map; they win over attributes. */
export const parseStyleAttribute = (style: string | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const part of (style ?? "").split(";")) {
        const colon = part.indexOf(":");
        if (colon < 0) continue;
        const key = part.slice(0, colon).trim().toLowerCase();
        const value = part
            .slice(colon + 1)
            .replace(/!important/i, "")
            .trim();
        if (key && value) out[key] = value;
    }
    return out;
};

/** One rule of a `<style>` sheet, for a single compound selector such as `path.ink`. */
export type CssRule = {
    tag: string | null;
    id: string | null;
    classes: string[];
    declarations: Record<string, string>;
    /** CSS specificity, then source order, decide which rule wins. */
    specificity: number;
    order: number;
};

/**
 * The rules of a `<style>` sheet. Selectors are matched on their last
 * compound only (`.legend text` applies to every `text`), and pseudo-classes
 * and at-rules are skipped: enough for the sheets a model writes.
 */
export const parseStylesheet = (css: string, startOrder = 0): CssRule[] => {
    const rules: CssRule[] = [];
    const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "");
    for (const match of text.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const declarations = parseStyleAttribute(match[2]);
        for (const raw of match[1].split(",")) {
            const compound = raw.trim().split(/[\s>+~]+/).at(-1) ?? "";
            if (!compound || /[:[\]*]/.test(compound)) continue;
            const tag = /^[a-zA-Z][\w-]*/.exec(compound)?.[0] ?? null;
            const id = /#([\w-]+)/.exec(compound)?.[1] ?? null;
            const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
            if (!tag && !id && classes.length === 0) continue;
            const specificity = (id ? 100 : 0) + classes.length * 10 + (tag ? 1 : 0);
            rules.push({ tag, id, classes, declarations, specificity, order: startOrder + rules.length });
        }
    }
    return rules;
};

/** The declarations the sheet gives this element, weakest first, strongest last. */
export const declarationsFor = (
    rules: readonly CssRule[],
    name: string,
    attrs: Record<string, string>
): Record<string, string> => {
    if (rules.length === 0) return {};
    const classes = new Set((attrs.class ?? "").split(/\s+/).filter(Boolean));
    const matched = rules
        .filter(
            (r) =>
                (r.tag === null || r.tag === name) &&
                (r.id === null || r.id === attrs.id) &&
                r.classes.every((c) => classes.has(c))
        )
        .sort((a, b) => a.specificity - b.specificity || a.order - b.order);
    return Object.assign({}, ...matched.map((r) => r.declarations));
};

/** Whether an element of this style lays down any paint: a fill or a stroke that shows. */
export const paints = (style: ComputedStyle): boolean =>
    !style.hidden &&
    style.opacity > 0 &&
    ((style.fill.kind !== "none" && style.fillOpacity > 0) || (style.stroke.kind !== "none" && style.strokeOpacity > 0 && style.strokeWidth > 0));

export const parsePaint = (value: string): PaintRef | null => {
    const v = value.trim();
    if (v === "none") return { kind: "none" };
    if (v === "currentColor" || v === "currentcolor") return { kind: "current" };
    const url = /^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)\s*(.*)$/.exec(v);
    if (url) {
        const fallback = url[2] ? parseColor(url[2]) : null;
        return { kind: "url", id: url[1], fallback };
    }
    const color = parseColor(v);
    return color ? { kind: "color", color } : null;
};

const unit = (value: string): number | null => {
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return null;
    return value.trim().endsWith("%") ? n / 100 : n;
};

/** The properties that shape a line but don't colour it. */
const PEN_SHAPE = ["stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray"];

const markerRef = (value: string): string | null | undefined => {
    if (value.trim() === "none") return null;
    return /url\(\s*['"]?#([^'")\s]+)/.exec(value)?.[1];
};

/**
 * The style of an element whose parent computed to `parent`. `attrs` are the
 * element's own attributes (including `style`).
 */
export const cascade = (parent: ComputedStyle, attrs: Record<string, string>): ComputedStyle => {
    const declared = { ...attrs, ...parseStyleAttribute(attrs.style) };
    const get = (key: string): string | undefined => {
        const v = declared[key];
        return v === undefined || v.trim() === "inherit" ? undefined : v;
    };
    const next: ComputedStyle = { ...parent, opacity: parent.opacity, hidden: parent.hidden };

    const color = get("color");
    if (color) next.color = parseColor(color) ?? parent.color;
    const fill = get("fill");
    if (fill) next.fill = parsePaint(fill) ?? parent.fill;
    const stroke = get("stroke");
    if (stroke) next.stroke = parsePaint(stroke) ?? parent.stroke;
    if (stroke) next.pen = "set";
    else if (parent.pen === "unset" && PEN_SHAPE.some((key) => get(key) !== undefined)) next.pen = "uncoloured";
    const fillOpacity = get("fill-opacity");
    if (fillOpacity) next.fillOpacity = Math.min(1, Math.max(0, unit(fillOpacity) ?? parent.fillOpacity));
    const strokeOpacity = get("stroke-opacity");
    if (strokeOpacity) next.strokeOpacity = Math.min(1, Math.max(0, unit(strokeOpacity) ?? parent.strokeOpacity));
    const strokeWidth = get("stroke-width");
    if (strokeWidth) next.strokeWidth = Math.max(0, unit(strokeWidth) ?? parent.strokeWidth);
    const fillRule = get("fill-rule");
    if (fillRule === "evenodd" || fillRule === "nonzero") next.fillRule = fillRule;
    const dash = get("stroke-dasharray");
    if (dash) {
        const lengths = dash.trim() === "none" ? [] : parseNumbers(dash).filter((n) => n >= 0);
        next.dash = lengths.length > 0 && lengths.some((n) => n > 0) ? lengths : null;
    }
    const fontSize = get("font-size");
    if (fontSize) {
        const n = parseFloat(fontSize);
        if (Number.isFinite(n) && n > 0) next.fontSize = fontSize.trim().endsWith("%") ? (parent.fontSize * n) / 100 : n;
    }
    const fontWeight = get("font-weight");
    if (fontWeight) next.fontWeight = fontWeight === "bold" || fontWeight === "bolder" ? 700 : (parseFloat(fontWeight) || 400);
    const anchor = get("text-anchor");
    if (anchor === "start" || anchor === "middle" || anchor === "end") next.textAnchor = anchor;
    const markerStart = get("marker-start");
    if (markerStart) next.markerStart = markerRef(markerStart) ?? parent.markerStart;
    const markerEnd = get("marker-end");
    if (markerEnd) next.markerEnd = markerRef(markerEnd) ?? parent.markerEnd;

    // Not inherited: opacity multiplies, display hides the whole subtree.
    const opacity = declared.opacity;
    if (opacity !== undefined) next.opacity = parent.opacity * Math.min(1, Math.max(0, unit(opacity) ?? 1));
    if (declared.display?.trim() === "none") next.hidden = true;
    const visibility = get("visibility");
    if (visibility === "hidden" || visibility === "collapse") next.hidden = true;
    return next;
};
