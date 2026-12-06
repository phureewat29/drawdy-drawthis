/**
 * Reads the ink under each primitive in the source photo, so pens match the
 * markers in it rather than the model's guess: the model often writes a
 * coloured chart in grey, or a black list in blue. The photo is read only
 * where a primitive puts ink: along a line, inside a label's box, inside a
 * small solid shape. Ink is whatever stands apart from the board or paper
 * right around it, once that is balanced to white (photos of whiteboards
 * are often blue or yellow), so light and tint don't pass for colour.
 */

import type { Paint, Primitive, ShapePrimitive, TextPrimitive } from "../svg/scene.ts";
import type { Polyline } from "../svg/path.ts";
import { ADAPTIVE_INK, difference, hexOfLab, isGrey, labOf, legible, linearRgb, oklabLinear, over, toLinear, type BoardTheme, type Lab, type Pen } from "./color.ts";
import { insidePolygon, signedArea, type Point, type Rect } from "./geometry.ts";

/**
 * The long side, in pixels, photos are read at: enough to tell a marker's
 * colour, and a drawing's worth of samples stays within a few milliseconds.
 */
export const PHOTO_SIDE = 1024;

/** A photo's pixels: RGBA bytes, row by row, flattened onto white. */
export type Photo = { width: number; height: number; data: ArrayLike<number> };

/** What a photo shows under a primitive. */
export type InkReading = {
    /** The ink's colour, as it would look under white light. */
    color: string;
    /** Black or grey ink, rather than a clear hue. */
    neutral: boolean;
    /** How far its lightness stands from the background, 0..1. */
    strength: number;
    /** Whether it lies on paper or a whiteboard (light and nearly grey), rather than on a coloured area. */
    onPaper: boolean;
};

/**
 * Telling ink from its background, in OKLab distance once balanced: ink
 * stands at least `min` from the background, or `noise` times the
 * background's own spread (grain, a grid, JPEG noise), whichever is more.
 * Past `busy`, the "background" is other ink, and the reading is off. A
 * reading needs `background` background pixels, and `pixels` ink pixels
 * and `share` of what it looks at.
 *
 * The model's colour is the first guess: where the most ink has the
 * model's hue (or is grey, as the model says), the photo only refines the
 * colour, and where `support` of the ink still does, the photo's version of
 * the model's colour is taken. Otherwise one colour must hold `agree` of
 * the ink to overrule the model; else it is a neighbour's ink, or several
 * colours at once.
 */
const INK = { min: 0.06, noise: 3, busy: 0.25, background: 6, pixels: 6, share: 0.03, support: 0.25, agree: 0.6 } as const;

/**
 * How ink pixels vote for a colour: one votes for its hue if its own
 * chroma (what grey ink blended into the background can't give it) is at
 * least `ratio` of how far it stands out, and at least `floor`; otherwise
 * for black or grey. A pixel half blended into the board keeps its
 * marker's hue, so the ratio holds for it too.
 * Hues within `window` radians of each other count as one, and the
 * model's hue is that ink's if within `same` of their middle.
 */
const VOTE = { ratio: 0.12, floor: 0.02, window: Math.PI / 3, same: Math.PI / 4 } as const;

/**
 * The ink's colour is the median of its strongest pixels, this share of
 * them (and INK.pixels at least): a thin line blends into the board at its
 * edges, so its strongest pixels are nearest the marker's own colour.
 */
const STRONG = 0.1;

/** Ink this colourful (OKLab chroma) has a clear hue; fainter colour can't be told from grey in a photo. */
const CLEAR_HUE = 0.06;

/**
 * Black or grey ink this far from the background in lightness is full
 * strength. It overrides a colour the model chose only from `sure`
 * strength: fainter grey may be a coloured line blurred into the board.
 */
const NEUTRAL_INK = { full: 0.5, sure: 0.5 } as const;

/**
 * Balancing the background: one at least `light` (OKLab lightness) and at
 * most `chroma` colourful is paper or a whiteboard, lifted to white by at
 * most `gain` times, so a marker under dim light reads as it would in
 * daylight. Every background loses up to `tint` of chroma: a tinted
 * whiteboard turns grey, while a sticky note, silk or a coloured floor
 * keeps the rest of its colour.
 */
const BALANCE = { light: 0.6, chroma: 0.07, gain: 4, tint: 0.05 } as const;

/**
 * Where to look, in photo pixels: a line's ink within half its width plus
 * `slack` of it (the model's lines sit a pixel or two off), within
 * `min`..`max`; its background `gap` past that on either side.
 */
const LINE = { slack: 1.5, min: 1.5, max: 6, gap: 2 } as const;

/**
 * A label's ink lies in its box: `above` ems over the baseline to `below`
 * under it, `pad` ems past either end. Its background is the ring `margin`
 * ems around that.
 */
const TEXT_BOX = { above: 0.8, below: 0.25, pad: 0.15, margin: 0.3 } as const;

/** A small solid shape's background lies this many photo pixels outside its edge. */
const FILL_GAP = 3;

/** Pixels read per primitive at most, and background pixels, so a long line or a big heading stays cheap. */
const BUDGET = { footprint: 600, background: 150 } as const;

/**
 * Fills read from the photo: only marks plan.ts draws solid (writing, an
 * arrowhead, a dot), thinner than `thickness` or smaller than `area`
 * reference pixels and no pale wash (contrast under `tint`). Big fills and
 * surfaces keep the model's colour: the photo under them is too mixed.
 */
const MARK = { thickness: 20, area: 500, tint: 0.2, reference: 600 } as const;

/** Paint fainter than this isn't drawn (as in plan.ts). */
const MIN_ALPHA = 0.06;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The value `q` of the way up `values`, which it reorders: Hoare's
 * selection, in linear time, as a drawing takes thousands of these.
 */
const quantile = (values: Float64Array, q: number): number => {
    if (values.length === 0) return 0;
    const k = clamp(Math.floor(q * values.length), 0, values.length - 1);
    let [lo, hi] = [0, values.length - 1];
    while (lo < hi) {
        const pivot = values[(lo + hi) >> 1];
        let [i, j] = [lo, hi];
        while (i <= j) {
            while (values[i] < pivot) i++;
            while (values[j] > pivot) j--;
            if (i <= j) {
                const swap = values[i];
                values[i++] = values[j];
                values[j--] = swap;
            }
        }
        if (k <= j) hi = j;
        else if (k >= i) lo = i;
        else break;
    }
    return values[k];
};

const median = (values: Float64Array) => quantile(values, 0.5);

/** `n` numbers from `f`, in a plain loop: `Float64Array.from` with a map function is slow. */
const numbers = (n: number, f: (i: number) => number): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = f(i);
    return out;
};

/** Per-channel gains that bring a background (linear sRGB) to white, or nearer grey, and whether it is paper (see BALANCE). */
const balance = (back: readonly number[]) => {
    const lab = oklabLinear(back[0], back[1], back[2]);
    const c = Math.hypot(lab.a, lab.b);
    const paper = lab.L >= BALANCE.light && c <= BALANCE.chroma;
    const keep = c > 0 ? Math.max(0, c - BALANCE.tint) / c : 0;
    const target = linearRgb({ L: paper ? 1 : lab.L, a: lab.a * keep, b: lab.b * keep });
    const gain = (k: number) => clamp(target[k] / Math.max(back[k], 1e-4), 1 / BALANCE.gain, BALANCE.gain);
    return { gains: [gain(0), gain(1), gain(2)], paper };
};

/** Pixels in OKLab, one array per axis. */
type LabPixels = { L: Float64Array; a: Float64Array; b: Float64Array };

/** The given linear sRGB triples, balanced by `gains`, in OKLab. */
const labPixels = (pixels: ArrayLike<number>, gains: readonly number[]): LabPixels => {
    const n = Math.floor(pixels.length / 3);
    const out = { L: new Float64Array(n), a: new Float64Array(n), b: new Float64Array(n) };
    for (let i = 0; i < n; i++) {
        const lab = oklabLinear(pixels[3 * i] * gains[0], pixels[3 * i + 1] * gains[1], pixels[3 * i + 2] * gains[2]);
        out.L[i] = lab.L;
        out.a[i] = lab.a;
        out.b[i] = lab.b;
    }
    return out;
};

const pick = (values: Float64Array, at: readonly number[]) => numbers(at.length, (k) => values[at[k]]);

/** Where the run of `hues` (radians) within VOTE.window of each other that holds the most of them starts, going round the circle. */
const commonHue = (hues: Float64Array): number => {
    hues.sort();
    const n = hues.length;
    const at = (k: number) => (k < n ? hues[k] : hues[k - n] + 2 * Math.PI);
    let [best, from] = [0, 0];
    for (let i = 0, j = 0; i < n; i++) {
        j = Math.max(j, i);
        while (j < i + n && at(j) - hues[i] <= VOTE.window) j++;
        if (j - i > best) [best, from] = [j - i, hues[i]];
    }
    return from;
};

/** How far hue `p` lies round from hue `q`, in radians, -π..π. */
const turn = (p: number, q: number) => ((((p - q) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;

/** How far apart two hues are, in radians, going round the shorter way. */
const hueGap = (p: number, q: number) => Math.abs(turn(p, q));

/**
 * The ink among `footprint`'s pixels, judged against `background`'s: both
 * linear sRGB triples, one after another, with `expected` the colour the
 * model drew (see INK). Null when there is too little ink, or no colour
 * wins.
 */
export const readInk = (footprint: ArrayLike<number>, background: ArrayLike<number>, expected?: string): InkReading | null => {
    const nb = Math.floor(background.length / 3);
    const nf = Math.floor(footprint.length / 3);
    if (nb < INK.background || nf === 0) return null;
    const channel = (k: number) => median(numbers(nb, (i) => background[3 * i + k]));
    const { gains, paper } = balance([channel(0), channel(1), channel(2)]);
    const back = labPixels(background, gains);
    const base: Lab = { L: median(back.L.slice()), a: median(back.a.slice()), b: median(back.b.slice()) };
    // Math.hypot is several times slower, and this runs for every pixel read.
    const away = (p: LabPixels, i: number) => Math.sqrt((p.L[i] - base.L) ** 2 + (p.a[i] - base.a) ** 2 + (p.b[i] - base.b) ** 2);
    const threshold = Math.max(INK.min, INK.noise * median(numbers(nb, (i) => away(back, i))));
    if (threshold > INK.busy) return null;
    const ink = labPixels(footprint, gains);
    const far = new Float64Array(nf);
    const hue = new Float64Array(nf);
    const [neutral, hued]: number[][] = [[], []];
    const baseChroma = base.a * base.a + base.b * base.b;
    for (let i = 0; i < nf; i++) {
        far[i] = away(ink, i);
        if (far[i] <= threshold) continue;
        // Grey ink blended into a coloured background (dark writing on a
        // sticky note) takes part of the background's colour, never more
        // and never another: only colour past that is the ink's own.
        const blend = baseChroma > 1e-6 ? clamp((ink.a[i] * base.a + ink.b[i] * base.b) / baseChroma, 0, 1) : 0;
        const [da, db] = [ink.a[i] - blend * base.a, ink.b[i] - blend * base.b];
        if (Math.sqrt(da * da + db * db) < Math.max(VOTE.floor, VOTE.ratio * far[i])) {
            neutral.push(i);
        } else {
            hue[i] = Math.atan2(db, da);
            hued.push(i);
        }
    }
    const count = neutral.length + hued.length;
    if (count < Math.max(INK.pixels, INK.share * nf)) return null;
    const from = hued.length > 0 ? commonHue(pick(hue, hued)) : 0;
    const common = hued.filter((i) => (hue[i] - from + 2 * Math.PI) % (2 * Math.PI) <= VOTE.window);
    const most = neutral.length >= common.length ? neutral : common;
    // The model's guess: grey, or its hue give or take half a window.
    const guess = expected === undefined ? null : labOf(expected);
    const guessHue = guess && !isGrey(expected!) ? Math.atan2(guess.b, guess.a) : null;
    const modelsInk = guess === null ? [] : guessHue === null ? neutral : hued.filter((i) => hueGap(hue[i], guessHue) <= VOTE.window / 2);
    const modelsMost = guess !== null && (guessHue === null ? most === neutral : most === common && hueGap(guessHue, from + VOTE.window / 2) <= VOTE.same);
    const group =
        modelsMost && most.length >= INK.support * count ? most
        : modelsInk.length >= INK.support * count ? modelsInk
        : most.length >= INK.agree * count ? most
        : null;
    if (!group) return null;
    const cut = quantile(pick(far, group), 1 - Math.max(STRONG, INK.pixels / group.length));
    const strong = group.filter((i) => far[i] >= cut);
    const neutralInk = group === neutral || (group === modelsInk && guessHue === null);
    // The median hue and chroma: the medians of each axis apart can pair
    // one pixel's redness with another's blueness, a colour none of them has.
    const hueOf = (k: number) => Math.atan2(ink.b[strong[k]], ink.a[strong[k]]);
    const h = hueOf(0) + median(numbers(strong.length, (k) => turn(hueOf(k), hueOf(0))));
    const c = median(numbers(strong.length, (k) => Math.hypot(ink.a[strong[k]], ink.b[strong[k]])));
    const lab = { L: median(pick(ink.L, strong)), a: c * Math.cos(h), b: c * Math.sin(h) };
    // Colour too faint to tell from grey says nothing either way.
    if (!neutralInk && Math.hypot(lab.a, lab.b) < CLEAR_HUE) return null;
    return { color: hexOfLab(lab), neutral: neutralInk, strength: clamp(Math.abs(lab.L - base.L) / NEUTRAL_INK.full, 0, 1), onPaper: paper };
};

/**
 * The pen for `paint` once the photo has been read under it: the photo's
 * colour, made legible on the board; adaptive ink where the photo shows
 * clearly black or grey ink on paper but the model guessed a colour. Null
 * keeps the model's pen: the photo was unsure, or agrees that the ink is
 * grey (the model's shade of grey stays).
 */
export const photoPen = (reading: InkReading | null, paint: Paint, theme: BoardTheme): Pen | null => {
    if (!reading) return null;
    if (!reading.neutral) return { color: legible(reading.color, theme), alpha: 1 };
    if (isGrey(paint.color) || reading.strength < NEUTRAL_INK.sure) return null;
    // Dark ink on a coloured area may be its shading or its outline, not a
    // marker; and a muted colour near the photo's grey (a tan line, an olive
    // shade) is no wrong guess.
    const [model, photo] = [labOf(paint.color), labOf(reading.color)];
    if (!reading.onPaper || !model || !photo || Math.hypot(model.a - photo.a, model.b - photo.b) < CLEAR_HUE) return null;
    return { color: ADAPTIVE_INK, alpha: reading.strength };
};

export type PhotoInk = {
    /** Pens for the primitive's paints where the photo shows its ink clearly; other paints keep the model's colour. */
    pensFor: (primitive: Primitive, theme: BoardTheme, surface: string) => Map<Paint, Pen>;
};

/** Calls `visit` every `step` along a path, with the unit normal there. */
const walk = (path: readonly Point[], step: number, visit: (x: number, y: number, nx: number, ny: number) => void) => {
    if (path.length === 1) visit(path[0][0], path[0][1], 0, 1);
    for (let i = 1; i < path.length; i++) {
        const [a, b] = [path[i - 1], path[i]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length === 0) continue;
        const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        for (let t = 0; t < length; t += step) visit(a[0] + ux * t, a[1] + uy * t, -uy, ux);
        if (i === path.length - 1) visit(b[0], b[1], -uy, ux);
    }
};

const pathLength = (path: readonly Point[]) => path.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);

const boxOf = (rings: readonly (readonly Point[])[]) => {
    const pts = rings.flat();
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};

/** Whether `p` is inside an odd number of `rings`: inside the shape, holes left out. */
const within = (p: Point, rings: readonly (readonly Point[])[]) => rings.reduce((n, ring) => n + (insidePolygon(p, ring) ? 1 : 0), 0) % 2 === 1;

/**
 * A reader for `photo`, which fills the drawing's area (`drawing`, on the
 * board): primitives in board coordinates map onto it point for point.
 */
export const createPhotoInk = (photo: Photo, drawing: Rect): PhotoInk => {
    const { width, height, data } = photo;
    const linear = Float32Array.from({ length: 256 }, (_, i) => toLinear(i));
    const [sx, sy] = [width / drawing.width, height / drawing.height];
    const scale = Math.sqrt(sx * sy);
    const unit = Math.max(drawing.width, drawing.height) / MARK.reference;
    const toPixel = (p: Point): Point => [(p[0] - drawing.x) * sx, (p[1] - drawing.y) * sy];

    // Which reading last took each pixel, so a pixel counts once, and never
    // as both ink and background: a reading's footprint is marked `mark`,
    // its background `mark + 1`.
    const seen = new Uint32Array(width * height);
    let mark = 0;
    // The pixels a reading takes, as linear sRGB triples, in buffers kept
    // from one reading to the next: a drawing takes hundreds of readings.
    const pixels = () => ({ values: new Float32Array(3 * BUDGET.footprint), length: 0 });
    const [foot, back] = [pixels(), pixels()];
    const begin = () => {
        mark += 2;
        foot.length = back.length = 0;
    };
    const take = (x: number, y: number, background: boolean) => {
        const [xi, yi] = [Math.floor(x), Math.floor(y)];
        // Written this way round, a point that isn't a number is off the photo too.
        if (!(xi >= 0 && yi >= 0 && xi < width && yi < height)) return;
        const i = yi * width + xi;
        if (seen[i] >= mark) return;
        seen[i] = background ? mark + 1 : mark;
        const into = background ? back : foot;
        if (into.length + 3 > into.values.length) {
            const grown = new Float32Array(2 * into.values.length);
            grown.set(into.values);
            into.values = grown;
        }
        into.values[into.length++] = linear[data[4 * i]];
        into.values[into.length++] = linear[data[4 * i + 1]];
        into.values[into.length++] = linear[data[4 * i + 2]];
    };
    const read = (expected: string) => readInk(foot.values.subarray(0, foot.length), back.values.subarray(0, back.length), expected);
    /** Every `stride`th pixel inside `rings`, as footprint or background. */
    const area = (rings: readonly (readonly Point[])[], budget: number, background: boolean) => {
        const box = boxOf(rings);
        const stride = Math.max(1, Math.ceil(Math.sqrt(((box.x1 - box.x0) * (box.y1 - box.y0)) / budget)));
        for (let y = Math.floor(box.y0) + 0.5; y <= box.y1; y += stride) {
            for (let x = Math.floor(box.x0) + 0.5; x <= box.x1; x += stride) {
                if (within([x, y], rings)) take(x, y, background);
            }
        }
    };

    /** A line's ink: within its width of its path; its background just past that, either side. */
    const readLine = (outline: readonly Polyline[], lineWidth: number, expected: string): InkReading | null => {
        const r = clamp((lineWidth * scale) / 2 + LINE.slack, LINE.min, LINE.max);
        const paths = outline.map((l) => (l.closed && l.points.length > 2 ? [...l.points, l.points[0]] : l.points).map(toPixel));
        const length = paths.reduce((s, p) => s + pathLength(p), 0);
        // Strips across the line, a pixel apart each way, take each pixel of it about once.
        const step = Math.max(1, (length * (2 * r + 1)) / BUDGET.footprint);
        begin();
        for (const path of paths) {
            walk(path, step, (x, y, nx, ny) => {
                for (let d = -r; d <= r; d++) take(x + nx * d, y + ny * d, false);
            });
        }
        const off = r + Math.max(LINE.gap, r);
        const backStep = Math.max(2, (length * 4) / BUDGET.background);
        for (const path of paths) {
            walk(path, backStep, (x, y, nx, ny) => {
                for (const d of [off, -off, off + 2, -off - 2]) take(x + nx * d, y + ny * d, true);
            });
        }
        return read(expected);
    };

    /** A label's ink: inside its box, as tall as its letters and as long as its words; its background: the ring around that. */
    const readText = (p: TextPrimitive, expected: string): InkReading | null => {
        const em = p.fontSize;
        const run = p.textLength ?? [...p.text].reduce((s, ch) => s + (ch.codePointAt(0)! >= 0x2e80 ? 1 : 0.55) * em + p.letterSpacing, 0);
        const start = p.anchor === "middle" ? -run / 2 : p.anchor === "end" ? -run : 0;
        const [dx, dy] = [Math.cos(p.angle), Math.sin(p.angle)];
        // Along the baseline by `u`, and down from it by `v`.
        const at = (u: number, v: number) => toPixel([p.x + dx * u - dy * v, p.y + dy * u + dx * v]);
        const box = (grow: number) => {
            const [u0, u1] = [start - (TEXT_BOX.pad + grow) * em, start + run + (TEXT_BOX.pad + grow) * em];
            const [v0, v1] = [-(TEXT_BOX.above + grow) * em, (TEXT_BOX.below + grow) * em];
            return [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
        };
        begin();
        area([box(0)], BUDGET.footprint, false);
        const ring = (grow: number) => [...box(grow), box(grow)[0]];
        const step = Math.max(1, (2 * pathLength(ring(TEXT_BOX.margin))) / BUDGET.background);
        for (const grow of [TEXT_BOX.margin / 2, TEXT_BOX.margin]) walk(ring(grow), step, (x, y) => take(x, y, true));
        return read(expected);
    };

    /** A solid mark's ink: inside it; its background: just outside its edge. */
    const readFill = (shape: ShapePrimitive, expected: string): InkReading | null => {
        const rings = shape.outline.filter((l) => l.points.length >= 3).map((l) => l.points.map(toPixel));
        if (rings.length === 0) return null;
        begin();
        area(rings, BUDGET.footprint, false);
        // A mark thinner than a pixel or two has no pixel centres inside: its edge is its ink.
        const length = rings.reduce((s, r) => s + pathLength([...r, r[0]]), 0);
        if (foot.length < 3 * INK.pixels) for (const ring of rings) walk([...ring, ring[0]], 1, (x, y) => take(x, y, false));
        const step = Math.max(1, (length * 2) / BUDGET.background);
        for (const ring of rings) {
            walk([...ring, ring[0]], step, (x, y, nx, ny) => {
                for (const d of [FILL_GAP, -FILL_GAP]) {
                    const q: Point = [x + nx * d, y + ny * d];
                    if (!within(q, rings)) take(q[0], q[1], true);
                }
            });
        }
        return read(expected);
    };

    /** Whether plan.ts draws this fill as a solid mark (see MARK). */
    const isMark = (shape: ShapePrimitive, fill: Paint, surface: string) => {
        if (fill.shaded || difference(over(fill.color, fill.alpha, surface), surface) < MARK.tint) return false;
        const rings = shape.outline.filter((l) => l.points.length >= 3).map((l) => l.points);
        const size = Math.abs(rings.reduce((s, r) => s + signedArea(r), 0));
        const edge = rings.reduce((s, r) => s + pathLength([...r, r[0]]), 0);
        return size > 0 && ((2 * size) / edge / unit <= MARK.thickness || size / (unit * unit) <= MARK.area);
    };

    const pensFor = (primitive: Primitive, theme: BoardTheme, surface: string) => {
        const pens = new Map<Paint, Pen>();
        const use = (paint: Paint, read: (expected: string) => InkReading | null) => {
            if (paint.alpha < MIN_ALPHA) return;
            const pen = photoPen(read(paint.color), paint, theme);
            if (pen) pens.set(paint, pen);
        };
        if (primitive.kind === "text") {
            use(primitive.paint, (expected) => readText(primitive, expected));
        } else {
            const { stroke, fill } = primitive;
            if (stroke) use(stroke.paint, (expected) => readLine(primitive.outline, stroke.width, expected));
            if (fill && isMark(primitive, fill, surface)) use(fill, (expected) => readFill(primitive, expected));
        }
        return pens;
    };

    return { pensFor };
};
