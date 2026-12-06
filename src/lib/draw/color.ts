/**
 * Pen colours against the board. Greys and blacks become Drawdy's adaptive
 * ink, which the board renders dark on a light theme and light on a dark
 * one, at the strength they stand out from what the picture is drawn on:
 * black marker on a whiteboard and white chalk on a blackboard both become
 * full ink. Every other colour keeps its hue but moves away from the
 * board's background until it reads: dark pens get lighter on a dark board,
 * pale pens darker on a light one.
 */

import { parseColor } from "../svg/color.ts";

export type BoardTheme = "light" | "dark";

/** What a picture is drawn on when it shows no paper of its own. */
export const WHITE_PAPER = "#ffffff";

/** Drawdy's adaptive foreground: dark ink on a light board, light ink on a dark one. */
export const ADAPTIVE_INK = "oklch(0.25 0.005 260)";

/** The board's background in each theme, as Drawdy paints it. */
export const BOARD_COLOR: Record<BoardTheme, string> = { light: "#ffffff", dark: "#18181b" };

/** A colour to draw with, and how much of it: greys are ink at part strength. */
export type Pen = { color: string; alpha: number };

/** A colour in OKLab: lightness 0..1, and two axes of hue whose length is its chroma. */
export type Lab = { L: number; a: number; b: number };

/** Linear light, 0..1, from an sRGB byte. */
export const toLinear = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

const toByte = (v: number) => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
};

const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/** OKLab, from linear sRGB (channels may run past 1). */
export const oklabLinear = (r: number, g: number, b: number): Lab => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return {
        L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    };
};

/** OKLab, from sRGB bytes. */
const oklab = (r8: number, g8: number, b8: number): Lab => oklabLinear(toLinear(r8), toLinear(g8), toLinear(b8));

/** Linear sRGB from OKLab; channels may fall outside 0..1. */
export const linearRgb = ({ L, a, b }: Lab): [number, number, number] => {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
};

const inGamut = (rgb: readonly number[]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** The colour at this OKLab point, giving up chroma (never hue or lightness) to stay in sRGB. */
export const hexOfLab = (lab: Lab): string => {
    let rgb = linearRgb(lab);
    if (!inGamut(rgb)) {
        let lo = 0;
        let hi = 1;
        for (let i = 0; i < 14; i++) {
            const k = (lo + hi) / 2;
            if (inGamut(linearRgb({ L: lab.L, a: lab.a * k, b: lab.b * k }))) lo = k;
            else hi = k;
        }
        rgb = linearRgb({ L: lab.L, a: lab.a * lo, b: lab.b * lo });
    }
    return `#${rgb.map((v) => hex2(toByte(v))).join("")}`;
};

/** A CSS colour in OKLab, or null if it doesn't parse. */
export const labOf = (color: string): Lab | null => {
    const c = parseColor(color);
    return c ? oklab(c.r, c.g, c.b) : null;
};

/** Below this OKLCH chroma a colour reads as grey. */
const NEUTRAL_CHROMA = 0.035;
/** Whether a colour reads as grey or black, and so is drawn in adaptive ink. */
export const isGrey = (color: string): boolean => {
    const lab = labOf(color);
    return lab !== null && Math.hypot(lab.a, lab.b) < NEUTRAL_CHROMA;
};

/** Paper, a page or a whiteboard: at least this light (OKLab), no more colourful, and this much lighter than what it lies on. */
const PAPER = { lightness: 0.78, chroma: 0.08, lift: 0.1 } as const;
/** ADAPTIVE_INK's own sRGB value on a light board (about #1c1d20). */
const INK_VALUE = 0.115;
/** Ink fainter than this would vanish; lighter greys draw at this strength. */
const MIN_INK = 0.15;

/**
 * The lightness range each board leaves legible. On a dark board, lightness
 * up to `knee` is squeezed into `floor..knee`; on a light board, lightness
 * from `knee` up is squeezed into `knee..ceiling`. Order is kept, so a
 * shadow still reads darker than the face beside it. The dark floor gives
 * the darkest pen 3:1 contrast with the board, as WCAG asks of graphics;
 * the light ceiling stops short of that, so pale colours stay pale.
 */
const LEGIBLE = {
    dark: { floor: 0.5, knee: 0.6 },
    light: { knee: 0.62, ceiling: 0.82 },
} as const;

/** The colour moved away from the board's background until it reads on it. */
export const legible = (color: string, theme: BoardTheme): string => {
    const lab = labOf(color);
    if (!lab) return color;
    let L = lab.L;
    if (theme === "dark") {
        const { floor, knee } = LEGIBLE.dark;
        if (L >= knee) return color;
        L = floor + (Math.max(0, L) / knee) * (knee - floor);
    } else {
        const { knee, ceiling } = LEGIBLE.light;
        if (L <= knee) return color;
        L = knee + ((Math.min(1, L) - knee) / (1 - knee)) * (ceiling - knee);
    }
    return hexOfLab({ ...lab, L });
};

const value = (c: { r: number; g: number; b: number }) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

/**
 * The pen for a colour from the picture, drawn on `surface` (its paper,
 * whiteboard or blackboard). A grey or black is adaptive ink, so it follows
 * the theme even if the user switches later, as strong as it stands out
 * from the surface, darker or lighter. Everything else is made legible on
 * the board as it is now.
 */
export const penFor = (color: string, theme: BoardTheme, surface: string = WHITE_PAPER): Pen => {
    const c = parseColor(color);
    if (!c) return { color, alpha: 1 };
    const lab = oklab(c.r, c.g, c.b);
    if (Math.hypot(lab.a, lab.b) < NEUTRAL_CHROMA) {
        const back = value(parseColor(surface) ?? { r: 255, g: 255, b: 255 });
        const v = value(c);
        // Ink at full strength is as far from the surface as the darkest (or lightest) pen goes.
        const strength = v <= back ? (back - v) / Math.max(0.05, back - INK_VALUE) : (v - back) / Math.max(0.05, 1 - INK_VALUE - back);
        return { color: ADAPTIVE_INK, alpha: Math.min(1, Math.max(MIN_INK, strength)) };
    }
    return { color: legible(color, theme), alpha: 1 };
};

/**
 * Whether a colour could be paper or a whiteboard lying on `under`: light,
 * nearly grey, and lighter than what it lies on (a tinted panel on a page
 * is darker than the page).
 */
export const isPaperOn = (color: string, under: string): boolean => {
    const [lab, back] = [labOf(color), labOf(under)];
    return lab !== null && back !== null && lab.L >= PAPER.lightness && Math.hypot(lab.a, lab.b) <= PAPER.chroma && lab.L >= back.L + PAPER.lift;
};

/** How colourful a colour is (OKLab chroma): about 0 for greys, 0.1 and up for clear hues. */
export const chroma = (color: string): number => {
    const lab = labOf(color);
    return lab ? Math.hypot(lab.a, lab.b) : 0;
};

/** `color` laid over `under` at `alpha`, as it looks. */
export const over = (color: string, alpha: number, under: string): string => {
    const [c, b] = [parseColor(color), parseColor(under)];
    if (!c || !b) return color;
    const t = Math.min(1, Math.max(0, alpha));
    return `#${[[c.r, b.r], [c.g, b.g], [c.b, b.b]].map(([x, y]) => hex2(Math.round(y + (x - y) * t))).join("")}`;
};

/** How different two colours look (OKLab distance; 0.02 is about the least anyone notices). */
export const difference = (a: string, b: string): number => {
    const [x, y] = [labOf(a), labOf(b)];
    return x && y ? Math.hypot(x.L - y.L, x.a - y.a, x.b - y.b) : 1;
};
