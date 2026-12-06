/** 2D affine matrices in SVG's `matrix(a b c d e f)` order, and their parsing. */

export type Point = readonly [number, number];

/** Maps (x, y) to (a·x + c·y + e, b·x + d·y + f). */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m · n`: applies `n` first, then `m`. */
export const multiply = (m: Matrix, n: Matrix): Matrix => [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
];

export const apply = (m: Matrix, [x, y]: Point): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export const translate = (tx: number, ty: number): Matrix => [1, 0, 0, 1, tx, ty];

export const scale = (sx: number, sy = sx): Matrix => [sx, 0, 0, sy, 0, 0];

export const rotate = (degrees: number, cx = 0, cy = 0): Matrix => {
    const r = (degrees * Math.PI) / 180;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    const turn: Matrix = [cos, sin, -sin, cos, 0, 0];
    return cx === 0 && cy === 0 ? turn : multiply(translate(cx, cy), multiply(turn, translate(-cx, -cy)));
};

/** How much the matrix scales lengths, on average over directions. */
export const meanScale = (m: Matrix): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** Numbers in an SVG list: commas or spaces, and "1-2" or ".5.5" without either. */
export const parseNumbers = (text: string): number[] =>
    Array.from(text.matchAll(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g), (m) => Number(m[0]));

/** Parses a `transform` attribute; anything it can't read counts as no transform. */
export const parseTransform = (text: string | undefined): Matrix => {
    if (!text) return IDENTITY;
    let result: Matrix = IDENTITY;
    for (const m of text.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
        const n = parseNumbers(m[2]);
        let step: Matrix | null = null;
        switch (m[1]) {
            case "matrix":
                if (n.length === 6) step = [n[0], n[1], n[2], n[3], n[4], n[5]];
                break;
            case "translate":
                if (n.length >= 1) step = translate(n[0], n[1] ?? 0);
                break;
            case "scale":
                if (n.length >= 1) step = scale(n[0], n[1] ?? n[0]);
                break;
            case "rotate":
                if (n.length >= 1) step = rotate(n[0], n[1] ?? 0, n[2] ?? 0);
                break;
            case "skewX":
                if (n.length === 1) step = [1, 0, Math.tan((n[0] * Math.PI) / 180), 1, 0, 0];
                break;
            case "skewY":
                if (n.length === 1) step = [1, Math.tan((n[0] * Math.PI) / 180), 0, 1, 0, 0];
                break;
        }
        if (step && step.every(Number.isFinite)) result = multiply(result, step);
    }
    return result;
};

export type ViewBox = { x: number; y: number; width: number; height: number };

export const parseViewBox = (text: string | undefined): ViewBox | null => {
    const n = parseNumbers(text ?? "");
    return n.length === 4 && n[2] > 0 && n[3] > 0 ? { x: n[0], y: n[1], width: n[2], height: n[3] } : null;
};

/** The canvas size the model draws on when an SVG names no size. */
export const DEFAULT_CANVAS = 2048;

/** A root `width` or `height` in user units; 0 when unset, not positive, or relative (`100%`). */
const side = (value: string | undefined) => {
    const n = parseFloat(value ?? "");
    return n > 0 && Number.isFinite(n) && !value!.trim().endsWith("%") ? n : 0;
};

/**
 * The model's canvas, from the root `<svg>`'s `viewBox` or size. The model's
 * canvas is square, so a size it gives for one side holds for the other.
 */
export const canvasOf = (attrs: Record<string, string>): ViewBox => {
    const box = parseViewBox(attrs.viewBox);
    if (box) return box;
    const width = side(attrs.width) || side(attrs.height) || DEFAULT_CANVAS;
    return { x: 0, y: 0, width, height: side(attrs.height) || width };
};

/**
 * Maps `viewBox` into the `width × height` box at (x, y), keeping its aspect
 * ratio and centring it (SVG's default `xMidYMid meet`).
 */
export const fitViewBox = (viewBox: ViewBox, box: { x: number; y: number; width: number; height: number }): Matrix => {
    const s = Math.min(box.width / viewBox.width, box.height / viewBox.height);
    const dx = box.x + (box.width - viewBox.width * s) / 2 - viewBox.x * s;
    const dy = box.y + (box.height - viewBox.height * s) / 2 - viewBox.y * s;
    return [s, 0, 0, s, dx, dy];
};
