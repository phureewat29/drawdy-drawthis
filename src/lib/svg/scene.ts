/**
 * Turns a drawable SVG element into what Draw This! can draw: filled and
 * stroked outlines and text, in board coordinates. Paint servers become one
 * colour (a gradient's average, a pattern's ink); `use`, symbols and markers
 * are expanded in place.
 */

import { mix, toHex, type Rgba } from "./color.ts";
import { isRendered, textLines, type SvgNode } from "./document.ts";
import { flatten, transformSubpaths, type Polyline } from "./path.ts";
import { length, outlineOf, SHAPE_ELEMENTS } from "./shapes.ts";
import {
    cascade,
    declarationsFor,
    DEFAULT_STYLE,
    parseStyleAttribute,
    type ComputedStyle,
    type CssRule,
    type PaintRef,
} from "./style.ts";
import {
    apply,
    fitViewBox,
    IDENTITY,
    meanScale,
    multiply,
    parseTransform,
    parseViewBox,
    rotate,
    scale,
    translate,
    type Matrix,
    type Point,
} from "./transform.ts";

/**
 * A colour as hex, and how opaque it ends up (colour alpha × opacities).
 * `shaded` marks a gradient: the lit paper, board or desk of a photo;
 * `hatch` a pattern of parallel lines, drawn as hatching.
 */
export type Paint = { color: string; alpha: number; shaded?: true; hatch?: Hatching };

/** The lines of a hatch pattern on the board (see `patternHatch`): their slant in degrees, 0 level, and the distance between them. */
export type Hatching = { angle: number; spacing: number };

export type Dash = "solid" | "dashed" | "dotted";

export type ShapePrimitive = {
    kind: "shape";
    outline: Polyline[];
    fill: Paint | null;
    fillRule: "nonzero" | "evenodd";
    stroke: { paint: Paint; width: number; dash: Dash } | null;
    /** Set when the stroke is ink the SVG never coloured (see `uncolouredLine`). */
    uncoloured?: true;
    /** Set on a marker's shapes, drawn at a line's end: an arrow's head, say. */
    marker?: true;
};

export type TextPrimitive = {
    kind: "text";
    /** The baseline's anchor point, in board coordinates. */
    x: number;
    y: number;
    text: string;
    fontSize: number;
    paint: Paint;
    anchor: "start" | "middle" | "end";
    bold: boolean;
    /** The length the picture fits its text to (`textLength`), on the board, if it sets one. */
    textLength?: number;
    /** Extra room after each character (`letter-spacing`), on the board. */
    letterSpacing: number;
    /** Which way the baseline runs, in radians clockwise from level (the board's y points down). */
    angle: number;
};

export type Primitive = ShapePrimitive | TextPrimitive;

export type SceneContext = {
    byId: (id: string) => SvgNode | undefined;
    /** The document's `<style>` rules; they beat attributes and lose to `style`. */
    rules?: () => readonly CssRule[];
    /** Maps the root's user space (its viewBox) to the board. */
    rootMatrix: Matrix;
    /** How far a flattened curve may stray, in board units. */
    tolerance: number;
};

const MAX_DEPTH = 8;

const hrefOf = (node: SvgNode): string | null => {
    const href = node.attrs.href ?? node.attrs["xlink:href"];
    return href?.startsWith("#") ? href.slice(1) : null;
};

const stopColor = (stop: SvgNode): { offset: number; color: Rgba } | null => {
    const declared = { ...stop.attrs, ...parseStyleAttribute(stop.attrs.style) };
    const style = cascade(DEFAULT_STYLE, { fill: declared["stop-color"] ?? "black" });
    if (style.fill.kind !== "color") return null;
    const opacityText = declared["stop-opacity"];
    const opacity = opacityText === undefined ? 1 : Math.min(1, Math.max(0, parseFloat(opacityText) * (opacityText.endsWith("%") ? 0.01 : 1)));
    const offsetText = stop.attrs.offset ?? "0";
    const raw = parseFloat(offsetText);
    const offset = Number.isFinite(raw) ? Math.min(1, Math.max(0, offsetText.endsWith("%") ? raw / 100 : raw)) : 0;
    return { offset, color: { ...style.fill.color, a: style.fill.color.a * (Number.isFinite(opacity) ? opacity : 1) } };
};

/** The average colour of a gradient over its length, stops linearly blended. */
export const gradientAverage = (node: SvgNode, byId: SceneContext["byId"], depth = 0): Rgba | null => {
    const stops = node.children.filter((c) => c.name === "stop").map(stopColor).filter((s) => s !== null);
    if (stops.length === 0) {
        const parent = hrefOf(node);
        const ref = parent ? byId(parent) : undefined;
        return ref && depth < MAX_DEPTH ? gradientAverage(ref, byId, depth + 1) : null;
    }
    // Offsets never go backwards: a smaller one takes the one before it.
    let last = 0;
    const ordered = stops.map((s) => {
        last = Math.max(last, s.offset);
        return { ...s, offset: last };
    });
    const parts: { color: Rgba; weight: number }[] = [];
    parts.push({ color: ordered[0].color, weight: ordered[0].offset });
    for (let i = 0; i + 1 < ordered.length; i++) {
        const w = ordered[i + 1].offset - ordered[i].offset;
        parts.push({ color: ordered[i].color, weight: w / 2 }, { color: ordered[i + 1].color, weight: w / 2 });
    }
    parts.push({ color: ordered[ordered.length - 1].color, weight: 1 - ordered[ordered.length - 1].offset });
    return mix(parts.filter((p) => p.weight > 0)) ?? ordered[0].color;
};

/** Whether a rect's side, as written, spans a tile side of `tile`. */
const spans = (value: string | undefined, tile: number) =>
    value?.trim().endsWith("%") ? parseFloat(value) >= 100 : length(value) >= tile;

/**
 * A pattern's ink: the colour of the first thing it paints, and whether
 * that is a backdrop filling the whole tile, which makes the pattern a
 * textured solid colour rather than marks on what is under it.
 */
const patternInk = (node: SvgNode): { color: Rgba; solid: boolean } | null => {
    const [tileWidth, tileHeight] = [length(node.attrs.width), length(node.attrs.height)];
    const walk = (n: SvgNode, style: ComputedStyle): { color: Rgba; solid: boolean } | null => {
        for (const child of n.children) {
            const s = cascade(style, child.attrs);
            if (SHAPE_ELEMENTS.has(child.name)) {
                const solid =
                    child.name === "rect" &&
                    length(child.attrs.x) <= 0 &&
                    length(child.attrs.y) <= 0 &&
                    spans(child.attrs.width, tileWidth) &&
                    spans(child.attrs.height, tileHeight);
                if (s.fill.kind === "color") return { color: s.fill.color, solid: solid && s.opacity * s.fillOpacity >= 0.5 };
                if (s.stroke.kind === "color") return { color: s.stroke.color, solid: false };
            }
            const inner = walk(child, s);
            if (inner) return inner;
        }
        return null;
    };
    return walk(node, cascade(DEFAULT_STYLE, node.attrs));
};

/** Lines of a hatch pattern may stray this far from parallel: the sine of the angle between them. */
const PARALLEL = 0.05;
/** Pattern lines fainter than this (opacity) are texture, as a page's printed rules or a weave, and stay a tint. */
const HATCH_INK = 0.5;

/** How much of the segment from `a` to `b` lies inside a tile `width` by `height` at the origin. */
const lengthInTile = (a: Point, b: Point, width: number, height: number): number => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    let [from, to] = [0, 1];
    // Each side of the tile cuts the segment's span short where it crosses (Liang-Barsky).
    for (const [p, q] of [[-dx, a[0]], [dx, width - a[0]], [-dy, a[1]], [dy, height - a[1]]]) {
        if (p === 0 && q < 0) return 0;
        if (p < 0) from = Math.max(from, q / p);
        if (p > 0) to = Math.min(to, q / p);
    }
    return to > from ? (to - from) * Math.hypot(dx, dy) : 0;
};

/**
 * The hatching a pattern draws: parallel straight lines and nothing else, as
 * a plan's section hatch or a sketch's shading is written. On the board it
 * is hatching at their slant and spacing, after the pattern's own transform
 * and `matrix`, in the colour of their pen. Null for any other pattern
 * (paper grain, dots, a grid, a backdrop with marks), which stays a tint.
 */
const patternHatch = (node: SvgNode, matrix: Matrix): { color: Rgba; hatch: Hatching } | null => {
    const [width, height] = [length(node.attrs.width), length(node.attrs.height)];
    if (node.attrs.patternUnits !== "userSpaceOnUse" || !(width > 0 && height > 0)) return null;
    const base = cascade(DEFAULT_STYLE, node.attrs);
    let pen: Rgba | null = null;
    let direction: Point | null = null;
    let drawn = 0;
    for (const child of node.children) {
        const style = cascade(base, child.attrs);
        if (!SHAPE_ELEMENTS.has(child.name) || style.stroke.kind !== "color") return null;
        for (const { points } of flatten(outlineOf(child.name, child.attrs), 0.1)) {
            if (points.length !== 2) return null;
            const [a, b] = points;
            const along = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (along === 0) continue;
            const unit: Point = [(b[0] - a[0]) / along, (b[1] - a[1]) / along];
            direction ??= unit;
            if (Math.abs(unit[0] * direction[1] - unit[1] * direction[0]) > PARALLEL) return null;
            drawn += lengthInTile(a, b, width, height);
        }
        pen ??= { ...style.stroke.color, a: style.stroke.color.a * style.strokeOpacity * style.opacity };
    }
    if (!pen || pen.a < HATCH_INK || !direction || drawn === 0) return null;
    // Lines `drawn` long in all fill the tile when they lie its area over that apart; the transform turns and stretches them.
    const m = multiply(matrix, parseTransform(node.attrs.patternTransform));
    const [dx, dy] = [m[0] * direction[0] + m[2] * direction[1], m[1] * direction[0] + m[3] * direction[1]];
    const spacing = (((width * height) / drawn) * Math.abs(m[0] * m[3] - m[1] * m[2])) / Math.hypot(dx, dy);
    return { color: pen, hatch: { angle: (Math.atan2(dy, dx) * 180) / Math.PI, spacing } };
};

/**
 * The ink of a shape painted with nothing, neither fill nor stroke, that its
 * own style or a group's gives a pen's width, caps, joins or dashes but never
 * a colour: the model meant a line and left out its colour, as when it writes
 * a group of pencil lines with `stroke-width` but no `stroke`. Drawn black,
 * which becomes the board's ink; the photo picks the pen where it shows one,
 * and drops the line where it shows no ink along it. Null for any other shape.
 */
const uncolouredLine = (style: ComputedStyle): Paint | null =>
    style.pen === "uncoloured" && style.opacity * style.strokeOpacity > 0 ? { color: "#000000", alpha: style.opacity * style.strokeOpacity } : null;

/** The paint `ref` stands for; `matrix` places a hatch pattern's lines on the board. */
const resolvePaint = (ref: PaintRef, style: ComputedStyle, opacity: number, byId: SceneContext["byId"], matrix: Matrix = IDENTITY): Paint | null => {
    let color: Rgba | null = null;
    let weaken = 1;
    let shaded = false;
    let hatch: Hatching | null = null;
    switch (ref.kind) {
        case "none":
            return null;
        case "color":
            color = ref.color;
            break;
        case "current":
            color = style.color;
            break;
        case "url": {
            const server = byId(ref.id);
            if (server?.name === "linearGradient" || server?.name === "radialGradient") {
                color = gradientAverage(server, byId);
                shaded = true;
            } else if (server?.name === "pattern") {
                // Most patterns are texture (paper grain, ruled lines, a grid): a light tint
                // of their ink. One over a backdrop of its own is that backdrop's colour.
                const ink = patternInk(server);
                const lines = patternHatch(server, matrix);
                color = lines?.color ?? ink?.color ?? null;
                hatch = lines?.hatch ?? null;
                weaken = lines || ink?.solid ? 1 : 0.3;
            } else {
                color = ref.fallback;
            }
        }
    }
    if (!color) return null;
    const alpha = color.a * opacity * style.opacity * weaken;
    if (!(alpha > 0)) return null;
    return { color: toHex(color), alpha, ...(shaded ? { shaded: true } : {}), ...(hatch ? { hatch } : {}) };
};

/** A number attribute set on the node or the nearest ancestor that sets it; 0 if none does. */
const inheritedNumber = (node: SvgNode, name: string): number => {
    for (let n: SvgNode | null = node; n; n = n.parent) {
        const value = parseFloat(n.attrs[name] ?? "");
        if (Number.isFinite(value)) return value;
    }
    return 0;
};

const dashOf = (dash: number[] | null, width: number): Dash => {
    if (!dash) return "solid";
    const on = dash[0] ?? 0;
    return on <= Math.max(width * 1.5, 1.5) ? "dotted" : "dashed";
};

/** The transform a nested `<svg>` or `<symbol>` adds for its viewport. */
const viewportMatrix = (node: SvgNode, width: number, height: number): Matrix => {
    const vb = parseViewBox(node.attrs.viewBox);
    const x = length(node.attrs.x);
    const y = length(node.attrs.y);
    if (!vb || !(width > 0 && height > 0)) return translate(x, y);
    return fitViewBox(vb, { x, y, width, height });
};

const ownMatrix = (node: SvgNode, isRoot: boolean, ctx: SceneContext): Matrix => {
    if (isRoot) return ctx.rootMatrix;
    const own = parseTransform(node.attrs.transform);
    if (node.name === "svg") {
        return multiply(own, viewportMatrix(node, length(node.attrs.width), length(node.attrs.height)));
    }
    return own;
};

/** Style and placement inherited from a node's ancestors, cached per node. */
export const createSceneReader = (ctx: SceneContext) => {
    const cache = new WeakMap<SvgNode, { style: ComputedStyle; matrix: Matrix }>();

    /** A node's attributes with its `<style>` rules folded in: attributes < rules < `style`. */
    const declared = (node: SvgNode): Record<string, string> => {
        const sheet = declarationsFor(ctx.rules?.() ?? [], node.name, node.attrs);
        return Object.keys(sheet).length === 0 ? node.attrs : { ...node.attrs, ...sheet, style: node.attrs.style ?? "" };
    };

    const contextOf = (node: SvgNode): { style: ComputedStyle; matrix: Matrix } => {
        const hit = cache.get(node);
        if (hit) return hit;
        const parent = node.parent ? contextOf(node.parent) : { style: DEFAULT_STYLE, matrix: IDENTITY };
        const result = {
            style: cascade(parent.style, declared(node)),
            matrix: multiply(parent.matrix, ownMatrix(node, node.parent === null, ctx)),
        };
        // Attributes are final once the opening tag is read, so this never goes stale.
        cache.set(node, result);
        return result;
    };

    const shapePrimitive = (node: SvgNode, style: ComputedStyle, m: Matrix, depth: number): Primitive[] => {
        const subpaths = outlineOf(node.name, node.attrs);
        if (subpaths.length === 0) return [];
        const outline = flatten(transformSubpaths(subpaths, m), ctx.tolerance).filter((p) => p.points.length > 0);
        // Lines and polylines are never filled.
        const fillable = node.name !== "line" && node.name !== "polyline";
        const fill = fillable ? resolvePaint(style.fill, style, style.fillOpacity, ctx.byId, m) : null;
        const painted = resolvePaint(style.stroke, style, style.strokeOpacity, ctx.byId);
        const guessed = fill || painted ? null : uncolouredLine(style);
        const strokePaint = painted ?? guessed;
        const width = style.strokeWidth * meanScale(m);
        const stroke = strokePaint && width > 0 ? { paint: strokePaint, width, dash: dashOf(style.dash, width) } : null;
        const shape: ShapePrimitive = { kind: "shape", outline, fill, fillRule: style.fillRule, stroke, ...(guessed && stroke ? { uncoloured: true } : {}) };
        const own: Primitive[] = fill || stroke ? [shape] : [];
        return [...own, ...markers(subpaths.length > 0 ? outline : [], style, m, depth)];
    };

    /** Marker content placed at the path's first or last vertex, as the spec lays it out. */
    const markers = (outline: Polyline[], style: ComputedStyle, m: Matrix, depth: number): Primitive[] => {
        if (depth >= MAX_DEPTH || (!style.markerStart && !style.markerEnd)) return [];
        const open = outline.filter((p) => p.points.length >= 2);
        const first = open[0];
        const last = open[open.length - 1];
        const place = (id: string | null, at: Point | undefined, toward: Point | undefined, start: boolean): Primitive[] => {
            const marker = id ? ctx.byId(id) : undefined;
            if (!marker || marker.name !== "marker" || !at || !toward) return [];
            const orientAttr = marker.attrs.orient ?? "0";
            const direction = (Math.atan2(at[1] - toward[1], at[0] - toward[0]) * 180) / Math.PI;
            const angle =
                orientAttr === "auto"
                    ? start
                        ? direction + 180
                        : direction
                    : orientAttr === "auto-start-reverse"
                      ? direction
                      : parseFloat(orientAttr) || 0;
            const units = marker.attrs.markerUnits === "userSpaceOnUse" ? 1 : style.strokeWidth * meanScale(m);
            const mw = length(marker.attrs.markerWidth, 3);
            const mh = length(marker.attrs.markerHeight, 3);
            const vb = parseViewBox(marker.attrs.viewBox);
            const fit = vb ? fitViewBox(vb, { x: 0, y: 0, width: mw, height: mh }) : IDENTITY;
            const ref = apply(fit, [length(marker.attrs.refX), length(marker.attrs.refY)]);
            const placed = multiply(
                translate(at[0], at[1]),
                multiply(rotate(angle), multiply(scale(units), multiply(translate(-ref[0], -ref[1]), fit)))
            );
            const markerStyle = cascade(DEFAULT_STYLE, declared(marker));
            return marker.children.flatMap((c) => renderNode(c, markerStyle, placed, depth + 1)).map((p): Primitive => (p.kind === "shape" ? { ...p, marker: true } : p));
        };
        const startPoints = first?.points;
        const endPoints = last?.points;
        return [
            ...place(style.markerStart, startPoints?.[0], startPoints?.[1], true),
            ...place(style.markerEnd, endPoints?.at(-1), endPoints?.at(-2), false),
        ];
    };

    /** One text primitive per line, each at its own baseline: wrapped notes stay wrapped. */
    const textPrimitive = (node: SvgNode, style: ComputedStyle, m: Matrix): Primitive[] => {
        const paint = resolvePaint(style.fill, style, style.fillOpacity, ctx.byId);
        if (!paint) return [];
        // A tspan's font size cascades from the text's, as rendered here (a `use` may restyle it).
        const styles = new Map<SvgNode, ComputedStyle>([[node, style]]);
        const styleOf = (n: SvgNode): ComputedStyle => {
            const hit = styles.get(n);
            if (hit) return hit;
            const own = cascade(n.parent ? styleOf(n.parent) : style, declared(n));
            styles.set(n, own);
            return own;
        };
        const scale = meanScale(m);
        return textLines(node, (n) => styleOf(n).fontSize).map((line): Primitive => {
            const [x, y] = apply(m, [line.x, line.y]);
            return {
                kind: "text",
                x,
                y,
                text: line.text,
                fontSize: line.fontSize * scale,
                paint,
                anchor: style.textAnchor,
                bold: style.fontWeight >= 600,
                angle: Math.atan2(m[1], m[0]),
                ...(line.textLength ? { textLength: line.textLength * scale } : {}),
                letterSpacing: inheritedNumber(node, "letter-spacing") * scale,
            };
        });
    };

    const useInstance = (node: SvgNode, style: ComputedStyle, m: Matrix, depth: number): Primitive[] => {
        const id = hrefOf(node);
        const ref = id ? ctx.byId(id) : undefined;
        if (!ref || depth >= MAX_DEPTH) return [];
        const placed = multiply(m, translate(length(node.attrs.x), length(node.attrs.y)));
        if (ref.name === "symbol") {
            const vb = parseViewBox(ref.attrs.viewBox);
            const width = node.attrs.width !== undefined ? length(node.attrs.width) : (vb?.width ?? 0);
            const height = node.attrs.height !== undefined ? length(node.attrs.height) : (vb?.height ?? 0);
            const inner = vb && width > 0 && height > 0 ? fitViewBox(vb, { x: 0, y: 0, width, height }) : IDENTITY;
            const symbolStyle = cascade(style, declared(ref));
            const at = multiply(placed, inner);
            return ref.children.flatMap((c) => renderNode(c, symbolStyle, at, depth + 1));
        }
        return renderNode(ref, style, placed, depth + 1);
    };

    /** Draws `node` given its parent's style and placement. */
    const renderNode = (node: SvgNode, parentStyle: ComputedStyle, parentMatrix: Matrix, depth: number): Primitive[] => {
        if (depth > MAX_DEPTH) return [];
        const style = cascade(parentStyle, declared(node));
        if (style.hidden) return [];
        const m = multiply(parentMatrix, ownMatrix(node, false, ctx));
        if (SHAPE_ELEMENTS.has(node.name)) return shapePrimitive(node, style, m, depth);
        switch (node.name) {
            case "text":
                return textPrimitive(node, style, m);
            case "use":
                return useInstance(node, style, m, depth);
            case "g":
            case "a":
            case "switch":
            case "svg":
                return node.children.flatMap((c) => renderNode(c, style, m, depth + 1));
            default:
                return [];
        }
    };

    /** The primitives for one drawable the stream reported. */
    const primitivesOf = (node: SvgNode): Primitive[] => {
        if (!isRendered(node) || !node.parent) return [];
        const parent = contextOf(node.parent);
        if (parent.style.hidden) return [];
        return renderNode(node, parent.style, parent.matrix, 0);
    };

    return { primitivesOf };
};
