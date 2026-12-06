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
import { ADAPTIVE_INK, difference, hexOfLab, isGrey, labOf, legible, linearRgb, oklabLinear, over, toLinear, WHITE_PAPER, type BoardTheme, type Lab, type Pen } from "./color.ts";
import { boundsOf, indexRings, liesAlong, signedArea, type Point, type Rect, type RingIndex } from "./geometry.ts";
import { CONTRAST, isSolid, MIN_ALPHA, pictureUnit, pictureWidth, SURFACE } from "./plan.ts";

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
 * Checking that a line has ink under it in the photo. The model's lines
 * sit a little off the photo's, so ink counts within `reach` of the line
 * (a share of the photo's long side, and `min` pixels at least) past its
 * own half width. Ink counts only where it runs along the line: ink wider
 * across than `across` times the line's width with its slack is a line
 * crossing it or a letter it runs through, unless it also runs on along
 * the line for half that each way, as a wall or a window's double line
 * does. A gap shorter than `gap` reaches between inked parts counts as
 * inked: the gaps of a dashed line, a marker skipping on the board. Each
 * polyline is looked at in `samples` places at most.
 *
 * A polyline with less than `keep` of its length inked goes: the model made
 * it up. One shorter than `short` reaches is too short to judge by its
 * share: it goes only if no ink lies within reach of it at all. A line
 * paler than `visible` (OKLab difference from white) may show too faintly
 * in the photo to tell. A closed polyline of up to `sides` corners is told
 * side by side, so a box keeps the sides the photo has. Only plain paper
 * or a whiteboard can tell: a background past `plain` (OKLab, as INK.min)
 * is too busy to. Ink where the word reader read letters is no line's
 * (see WRITING), and a line is judged by its length off the letters.
 */
const SUPPORT = { reach: 0.006, min: 3, across: 2, gap: 2, samples: 160, keep: 0.25, short: 2, visible: 0.25, sides: 6, plain: 0.1 } as const;

/**
 * Fills the photo shows as outlines. A fill with under `empty` of its inside
 * inked (away from its edge) is only an outline in the photo; so is a solid
 * mark (see `isMark`) with under `solid` of its inside inked, if its edge
 * holds a line the photo draws: `edge` of its length inked, with ink no
 * wider across than `across` of the mark's thickness. Its outline is then
 * judged like any line. A fill must cover `inside` photo pixels away from
 * its edge to tell, and less of the drawing than a light fill that may be
 * the surface (SURFACE.paper in plan.ts). Read letters are no part of a
 * fill's inside, and their ink is none of its own (see WRITING).
 *
 * A solid mark too small for that is there or not at all. One up to
 * `compact` reaches long (see SUPPORT) has a shape of its own, a dot or an
 * arrowhead, and the photo must show that shape: it goes unless `fit` of
 * its own pixels are inked with the mark moved by up to a reach. Lines the
 * mark only lies across never ink that much: in one drawing the model
 * stamped 105 made-up blocks, and the drawing under the ones it had put on
 * ink filled 0.2 to 0.7 of each, most under 0.6, where real dots filled
 * all but two. A longer mark is a line drawn as a band, which bends off
 * the photo's: it goes if the ink in it and within reach of it comes to
 * under `solid` of its size.
 */
const OUTLINE = { empty: 0.25, solid: 0.7, edge: 0.5, across: 0.5, inside: 12, compact: 4, fit: 0.6 } as const;

/**
 * What the model draws on letters the word reader read writes them again,
 * as a label does already: a row of bars or blocks for a line of words, the
 * letters as pen strokes. A line with `line` of its length on read letters
 * is such writing, and so is a solid mark with `mark` of its inside there.
 * A shape with `shape` of its lines so is writing all through: what is left
 * of a scribbled word is no drawing.
 */
const WRITING = { line: 0.75, mark: 0.5, shape: 2 / 3 } as const;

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

/** What ink is judged against: the background balanced (see BALANCE), and how far ink stands from it. */
type Ground = { gains: number[]; paper: boolean; base: Lab; threshold: number };

/** The ground under `background`'s pixels (linear sRGB triples); null if they are too few, or too busy to be a background. */
const groundOf = (background: ArrayLike<number>): Ground | null => {
    const nb = Math.floor(background.length / 3);
    if (nb < INK.background) return null;
    const channel = (k: number) => median(numbers(nb, (i) => background[3 * i + k]));
    const { gains, paper } = balance([channel(0), channel(1), channel(2)]);
    const back = labPixels(background, gains);
    const base: Lab = { L: median(back.L.slice()), a: median(back.a.slice()), b: median(back.b.slice()) };
    const spread = median(numbers(nb, (i) => Math.sqrt((back.L[i] - base.L) ** 2 + (back.a[i] - base.a) ** 2 + (back.b[i] - base.b) ** 2)));
    const threshold = Math.max(INK.min, INK.noise * spread);
    return threshold > INK.busy ? null : { gains, paper, base, threshold };
};

/**
 * The ink among `footprint`'s pixels, judged against `background`'s: both
 * linear sRGB triples, one after another, with `expected` the colour the
 * model drew (see INK). Null when there is too little ink, or no colour
 * wins.
 */
export const readInk = (footprint: ArrayLike<number>, background: ArrayLike<number>, expected?: string): InkReading | null => {
    const nf = Math.floor(footprint.length / 3);
    const ground = nf > 0 ? groundOf(background) : null;
    if (!ground) return null;
    const { gains, paper, base, threshold } = ground;
    // Math.hypot is several times slower, and this runs for every pixel read.
    const away = (p: LabPixels, i: number) => Math.sqrt((p.L[i] - base.L) ** 2 + (p.a[i] - base.a) ** 2 + (p.b[i] - base.b) ** 2);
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
    // The model's guess: grey, or its hue give or take half a window.
    const guess = expected === undefined ? null : labOf(expected);
    const guessHue = guess && !isGrey(expected!) ? Math.atan2(guess.b, guess.a) : null;
    // Blur and a photo's coarse colour wash a thin stroke's colour out first,
    // so where the model guessed grey on plain paper, grey fainter than most
    // of the commonest colour may be that colour washed out: only grey as
    // strong as the colour counts for the guess.
    const washed = guessHue === null && guess !== null && paper && threshold <= SUPPORT.plain && common.length > 0;
    const strongest = washed ? median(pick(far, common)) : 0;
    const grey = washed ? neutral.filter((i) => far[i] >= strongest) : neutral;
    const votes = grey.length + hued.length;
    const most = grey.length >= common.length ? grey : common;
    const modelsInk = guess === null ? [] : guessHue === null ? grey : hued.filter((i) => hueGap(hue[i], guessHue) <= VOTE.window / 2);
    const modelsMost = guess !== null && (guessHue === null ? most === grey : most === common && hueGap(guessHue, from + VOTE.window / 2) <= VOTE.same);
    const group =
        modelsMost && most.length >= INK.support * votes ? most
        : modelsInk.length >= INK.support * votes ? modelsInk
        : most.length >= INK.agree * votes ? most
        : null;
    if (!group) return null;
    const cut = quantile(pick(far, group), 1 - Math.max(STRONG, INK.pixels / group.length));
    const strong = group.filter((i) => far[i] >= cut);
    const neutralInk = group === grey || (group === modelsInk && guessHue === null);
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
    /**
     * The primitive as the photo bears it out: a fill the photo shows only
     * the edge of becomes its outline (see OUTLINE), and lines the photo
     * has no ink along go (see SUPPORT). Null when nothing is left. Text,
     * kept fills and what the photo can't judge stay as they are.
     */
    check: (primitive: Primitive, surface: string) => Primitive | null;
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

/** A closed ring as a path that ends where it starts. */
const closedPath = (ring: readonly Point[]) => [...ring, ring[0]];

/**
 * A reader for `photo`, which fills the drawing's area (`drawing`, on the
 * board): primitives in board coordinates map onto it point for point.
 * `writing` rings where the word reader read letters, on the board: the
 * photo's ink there is a label's, and bears out no line (see SUPPORT).
 */
export const createPhotoInk = (photo: Photo, drawing: Rect, writing: readonly (readonly Point[])[] = []): PhotoInk => {
    const { width, height, data } = photo;
    const linear = Float32Array.from({ length: 256 }, (_, i) => toLinear(i));
    const [sx, sy] = [width / drawing.width, height / drawing.height];
    const scale = Math.sqrt(sx * sy);
    const unit = pictureUnit(drawing);
    const toPixel = (p: Point): Point => [(p[0] - drawing.x) * sx, (p[1] - drawing.y) * sy];
    // 1 for each pixel inside `writing`.
    const written = new Uint8Array(width * height);
    const isWritten = (x: number, y: number) => {
        const [xi, yi] = [Math.floor(x), Math.floor(y)];
        return xi >= 0 && yi >= 0 && xi < width && yi < height && written[yi * width + xi] === 1;
    };
    for (const ring of writing.map((r) => r.map(toPixel))) {
        const box = boundsOf(ring);
        if (!box) continue;
        const index = indexRings([ring]);
        for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(height, box.y + box.height); y++) {
            for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(width, box.x + box.width); x++) {
                if (index.inside([x + 0.5, y + 0.5])) written[y * width + x] = 1;
            }
        }
    }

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
    /** Every `stride`th pixel inside `rings` (`index` is theirs, if made already), as footprint or background. */
    const area = (rings: readonly (readonly Point[])[], budget: number, background: boolean, index = indexRings(rings)) => {
        const box = boundsOf(rings.flat());
        if (!box) return;
        const stride = Math.max(1, Math.ceil(Math.sqrt((box.width * box.height) / budget)));
        for (let y = Math.floor(box.y) + 0.5; y <= box.y + box.height; y += stride) {
            for (let x = Math.floor(box.x) + 0.5; x <= box.x + box.width; x += stride) {
                if (index.inside([x, y])) take(x, y, background);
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
        const run = pictureWidth(p);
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
        const index = indexRings(rings);
        begin();
        area(rings, BUDGET.footprint, false, index);
        // A mark thinner than a pixel or two has no pixel centres inside: its edge is its ink.
        const length = rings.reduce((s, r) => s + pathLength(closedPath(r)), 0);
        if (foot.length < 3 * INK.pixels) for (const ring of rings) walk(closedPath(ring), 1, (x, y) => take(x, y, false));
        const step = Math.max(1, (length * 2) / BUDGET.background);
        for (const ring of rings) {
            walk(closedPath(ring), step, (x, y, nx, ny) => {
                for (const d of [FILL_GAP, -FILL_GAP]) {
                    const q: Point = [x + nx * d, y + ny * d];
                    if (!index.inside(q)) take(q[0], q[1], true);
                }
            });
        }
        return read(expected);
    };

    /**
     * Whether plan.ts draws this fill as a solid mark (writing, an arrowhead,
     * a dot; see `isSolid`), and no pale wash: the only fills the photo is
     * read under. Big fills and surfaces keep the model's colour, as the
     * photo under them is too mixed.
     */
    const isMark = (shape: ShapePrimitive, fill: Paint, surface: string) => {
        if (fill.shaded || fill.hatch || difference(over(fill.color, fill.alpha, surface), surface) < CONTRAST.tint) return false;
        const rings = shape.outline.filter((l) => l.points.length >= 3).map((l) => l.points);
        const size = Math.abs(rings.reduce((s, r) => s + signedArea(r), 0));
        const edge = rings.reduce((s, r) => s + pathLength(closedPath(r)), 0);
        return size > 0 && isSolid(size, (2 * size) / edge, drawing);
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

    const reach = Math.max(SUPPORT.min, SUPPORT.reach * Math.max(width, height));
    /** How far a pixel stands from `ground` (OKLab, balanced); off the photo, not at all. */
    const distanceOn = ({ gains, base }: Ground) => (x: number, y: number) => {
        const [xi, yi] = [Math.floor(x), Math.floor(y)];
        if (!(xi >= 0 && yi >= 0 && xi < width && yi < height)) return 0;
        const i = 4 * (yi * width + xi);
        const lab = oklabLinear(linear[data[i]] * gains[0], linear[data[i + 1]] * gains[1], linear[data[i + 2]] * gains[2]);
        return Math.sqrt((lab.L - base.L) ** 2 + (lab.a - base.a) ** 2 + (lab.b - base.b) ** 2);
    };
    /** The ground `off` pixels to either side of `paths`, and not inside `rings`; null unless plain paper or a whiteboard. */
    const plainGround = (paths: readonly (readonly Point[])[], off: number, rings?: RingIndex) => {
        const length = paths.reduce((s, p) => s + pathLength(p), 0);
        begin();
        const step = Math.max(2, (length * 4) / BUDGET.background);
        for (const path of paths) {
            walk(path, step, (x, y, nx, ny) => {
                for (const d of [off, -off, off + 2, -off - 2]) {
                    const q: Point = [x + nx * d, y + ny * d];
                    if (!rings?.inside(q)) take(q[0], q[1], true);
                }
            });
        }
        const ground = groundOf(back.values.subarray(0, back.length));
        return ground && ground.paper && ground.threshold <= SUPPORT.plain ? ground : null;
    };

    /**
     * For each of `paths` (photo pixels), the share of its length with ink
     * along it (see SUPPORT), for a line `lineWidth` wide on the board, with
     * ink at most `widest` pixels across; null where the photo can't tell.
     */
    const inkAlong = (paths: readonly (readonly Point[])[], lineWidth: number, widest?: number): number[] | null => {
        const r = (lineWidth * scale) / 2 + LINE.slack;
        const band = r + reach;
        const across = widest ?? SUPPORT.across * 2 * r;
        const on = across / 2;
        if (paths.every((p) => pathLength(p) === 0)) return null;
        // The background lies past where ink would count.
        const ground = plainGround(paths, band + across);
        if (!ground) return null;
        const distanceAt = distanceOn(ground);
        const inkAt = (x: number, y: number) => distanceAt(x, y) > ground.threshold && !isWritten(x, y);
        /** How many pixels of ink follow offset `d` along the normal, going `way`. */
        const runFrom = (x: number, y: number, nx: number, ny: number, d: number, way: number) => {
            let k = 0;
            while (k <= across && inkAt(x + nx * (d + way * (k + 1)), y + ny * (d + way * (k + 1)))) k++;
            return k;
        };
        /** Whether any ink lies within `band` of the path. */
        const touched = (path: readonly Point[]) => {
            const box = boundsOf(path);
            if (!box) return false;
            for (let y = Math.floor(box.y - band); y <= box.y + box.height + band; y++) {
                for (let x = Math.floor(box.x - band); x <= box.x + box.width + band; x++) {
                    const q: Point = [x + 0.5, y + 0.5];
                    if (liesAlong([q], path, band) && inkAt(q[0], q[1])) return true;
                }
            }
            return false;
        };
        return paths.map((path) => {
            // Too short to judge by its share: inked if any ink lies near it at all.
            if (pathLength(path) <= SUPPORT.short * reach) return touched(path) ? 1 : 0;
            const step = Math.max(1, pathLength(path) / SUPPORT.samples);
            const hits: boolean[] = [];
            walk(path, step, (x, y, nx, ny) => {
                // On read letters there is no telling the line's ink from theirs.
                if (isWritten(x, y)) return;
                // Out from the line, nearest first: ink that runs along it, not
                // across it, as a line crossing this one or a letter does. Ink
                // wider across still counts if it also runs on along the line:
                // a band, such as a window's double line, or a wall.
                let hit = false;
                for (const way of [1, -1]) {
                    for (let d = way > 0 ? 0 : -1; Math.abs(d) <= band && !hit; d += way) {
                        const [px, py] = [x + nx * d, y + ny * d];
                        if (!inkAt(px, py)) continue;
                        const ahead = runFrom(x, y, nx, ny, d, way);
                        const narrow = ahead + runFrom(x, y, nx, ny, d, -way) + 1 <= across;
                        if (narrow || (inkAt(px + ny * on, py - nx * on) && inkAt(px - ny * on, py + nx * on))) hit = true;
                        else d += way * ahead;
                    }
                }
                hits.push(hit);
            });
            // Gaps between inked samples shorter than SUPPORT.gap reaches count as inked, and half that at either end.
            const span = (SUPPORT.gap * reach) / step;
            let [inked, last] = [0, -1];
            hits.forEach((hit, i) => {
                if (!hit) return;
                const gap = i - last - 1;
                inked += 1 + (gap <= (last < 0 ? span / 2 : span) ? gap : 0);
                last = i;
            });
            const tail = hits.length - last - 1;
            if (last >= 0 && tail <= span / 2) inked += tail;
            return hits.length > 0 ? inked / hits.length : 0;
        });
    };

    /** The share of a path's length (photo pixels) that lies on read letters. */
    const writtenAlong = (path: readonly Point[]): number => {
        let [on, all] = [0, 0];
        walk(path, 1, (x, y) => {
            all++;
            if (isWritten(x, y)) on++;
        });
        return on / all;
    };

    /** The share of a shape's inside (`rings`, photo pixels) that lies on read letters. */
    const writtenInside = (rings: readonly (readonly Point[])[]): number => {
        const box = boundsOf(rings.flat());
        if (!box) return 0;
        const index = indexRings(rings);
        let [on, all] = [0, 0];
        for (let y = Math.floor(box.y) + 0.5; y <= box.y + box.height; y++) {
            for (let x = Math.floor(box.x) + 0.5; x <= box.x + box.width; x++) {
                if (!index.inside([x, y])) continue;
                all++;
                if (isWritten(x, y)) on++;
            }
        }
        return all > 0 ? on / all : 0;
    };

    /**
     * The share of a shape's inside (`rings`, photo pixels) that is ink in
     * the photo, away from its edge, where the photo's own outline would be,
     * and off read letters; null where the photo can't tell.
     */
    const inkInside = (rings: readonly (readonly Point[])[]): number | null => {
        const box = boundsOf(rings.flat());
        if (!box) return null;
        const inset = LINE.slack + reach / 2;
        const index = indexRings(rings, inset);
        const ground = plainGround(rings.map(closedPath), FILL_GAP + reach, index);
        if (!ground) return null;
        const distanceAt = distanceOn(ground);
        const stride = Math.max(1, Math.sqrt((box.width * box.height) / BUDGET.footprint));
        let [looked, inked] = [0, 0];
        for (let y = box.y + stride / 2; y <= box.y + box.height; y += stride) {
            for (let x = box.x + stride / 2; x <= box.x + box.width; x += stride) {
                if (!index.inside([x, y]) || index.near([x, y]) || isWritten(x, y)) continue;
                looked++;
                if (distanceAt(x, y) > ground.threshold) inked++;
            }
        }
        return looked >= OUTLINE.inside ? inked / looked : null;
    };

    /** Whether a pixel within reach of a small shape (`rings`, photo pixels) is ink, read letters aside; null where the photo can't tell. */
    const inkNear = (rings: readonly (readonly Point[])[], index: RingIndex) => {
        // The background lies past where ink would count.
        const ground = plainGround(rings.map(closedPath), FILL_GAP + 2 * reach, index);
        if (!ground) return null;
        const distanceAt = distanceOn(ground);
        return (x: number, y: number) => distanceAt(x, y) > ground.threshold && !isWritten(x, y);
    };

    /**
     * The ink in a shape (`rings`, photo pixels, `size` in area) and within
     * reach of it, as a share of its size; null where the photo can't tell.
     */
    const inkAbout = (rings: readonly (readonly Point[])[], box: Rect, size: number): number | null => {
        const index = indexRings(rings, reach);
        const isInk = inkNear(rings, index);
        if (!isInk) return null;
        let inked = 0;
        for (let y = Math.floor(box.y - reach) + 0.5; y <= box.y + box.height + reach; y++) {
            for (let x = Math.floor(box.x - reach) + 0.5; x <= box.x + box.width + reach; x++) {
                if ((index.inside([x, y]) || index.near([x, y])) && isInk(x, y)) inked++;
            }
        }
        return inked / size;
    };

    /**
     * The most of a shape's own pixels (`rings`, photo pixels) that are ink
     * with the shape moved by up to a reach; null where the photo can't tell.
     */
    const inkFit = (rings: readonly (readonly Point[])[], box: Rect): number | null => {
        const index = indexRings(rings, reach);
        const isInk = inkNear(rings, index);
        if (!isInk) return null;
        // A window on the photo a reach past the shape's box, and the shape's own pixels in it.
        const by = Math.floor(reach);
        const [left, top] = [Math.floor(box.x) - by, Math.floor(box.y) - by];
        const [wide, tall] = [Math.ceil(box.width) + 2 * by + 1, Math.ceil(box.height) + 2 * by + 1];
        const inked = new Uint8Array(wide * tall);
        const own: number[] = [];
        for (let y = 0; y < tall; y++) {
            for (let x = 0; x < wide; x++) {
                const [px, py] = [left + x + 0.5, top + y + 0.5];
                if (isInk(px, py)) inked[y * wide + x] = 1;
                if (index.inside([px, py])) own.push(y * wide + x);
            }
        }
        if (own.length === 0) return null;
        let best = 0;
        for (let dy = -by; dy <= by; dy++) {
            for (let dx = -by; dx <= by; dx++) {
                const moved = dy * wide + dx;
                let sum = 0;
                for (const at of own) sum += inked[at + moved];
                best = Math.max(best, sum);
            }
        }
        return best / own.length;
    };

    /** Whether the photo shows a solid mark too small to have an inside away from its edge (see OUTLINE); true where it can't tell. */
    const showsSmall = (rings: readonly (readonly Point[])[], size: number) => {
        const box = boundsOf(rings.flat());
        if (!box) return true;
        const compact = Math.max(box.width, box.height) <= OUTLINE.compact * reach;
        const [inked, least] = compact ? [inkFit(rings, box), OUTLINE.fit] : [inkAbout(rings, box, size), OUTLINE.solid];
        return inked === null || inked >= least;
    };

    /** A shape's closed polylines, as rings in photo pixels, and the area they enclose. */
    const ringsOf = (shape: ShapePrimitive) => {
        const lines = shape.outline.filter((l) => l.points.length >= 3);
        const rings = lines.map((l) => l.points.map(toPixel));
        return { lines, rings, size: Math.abs(rings.reduce((s, r) => s + signedArea(r), 0)) };
    };

    /** What the photo shows of a fill (see OUTLINE): the fill, only its outline, or nothing; a solid mark on read letters is nothing too (see WRITING). */
    const shownOf = (shape: ShapePrimitive, fill: Paint, surface: string): "fill" | "outline" | "nothing" => {
        const { rings, size } = ringsOf(shape);
        if (size === 0 || size >= SURFACE.paper * width * height) return "fill";
        const mark = isMark(shape, fill, surface);
        if (mark && writtenInside(rings) >= WRITING.mark) return "nothing";
        const inside = inkInside(rings);
        if (inside === null) return !mark || showsSmall(rings, size) ? "fill" : "nothing";
        if (inside < OUTLINE.empty) return "outline";
        if (inside >= OUTLINE.solid || !mark) return "fill";
        // Each ring is a line of its own, so none runs on into a hole or the shape's next part.
        const edges = rings.map(closedPath);
        const lengths = edges.map(pathLength);
        const perimeter = lengths.reduce((s, l) => s + l, 0);
        const shares = inkAlong(edges, shape.stroke?.width ?? unit, OUTLINE.across * ((2 * size) / perimeter));
        const inked = shares?.reduce((s, share, i) => s + share * lengths[i], 0) ?? 0;
        return inked < OUTLINE.edge * perimeter ? "fill" : "outline";
    };

    /** A fill as its outline alone, in its own line or one of the fill's colour. */
    const outlined = (shape: ShapePrimitive, fill: Paint): ShapePrimitive => ({
        ...shape,
        fill: null,
        stroke: shape.stroke ?? { paint: fill, width: unit, dash: "solid" },
        outline: ringsOf(shape).lines.map((l) => ({ ...l, closed: true })),
    });

    /** A line's polylines, a closed one of few corners split into its sides, each with the index of its polyline. */
    const piecesOf = (outline: readonly Polyline[]) =>
        outline.flatMap((line, from) => {
            const pts = line.points;
            if (!line.closed || pts.length < 3 || pts.length > SUPPORT.sides) return [{ points: pts, closed: line.closed, from }];
            return pts.map((p, i) => ({ points: [p, pts[(i + 1) % pts.length]], closed: false, from }));
        });

    /** The shape without the lines the photo has no ink along (see SUPPORT), or null if none is left. */
    const supported = (shape: ShapePrimitive): ShapePrimitive | null => {
        const { stroke } = shape;
        if (!stroke || stroke.paint.alpha < MIN_ALPHA || difference(stroke.paint.color, WHITE_PAPER) < SUPPORT.visible) return shape;
        const pieces = piecesOf(shape.outline);
        const paths = pieces.map((piece) => piece.points.map(toPixel));
        const writing = paths.map((path) => writtenAlong(path) >= WRITING.line);
        if (writing.filter(Boolean).length >= WRITING.shape * pieces.length) return null;
        const support = inkAlong(paths, stroke.width);
        const keep = pieces.map((_, i) => !writing[i] && (!support || support[i] >= SUPPORT.keep));
        if (keep.every(Boolean)) return shape;
        // A polyline with every piece kept stays whole.
        const whole = shape.outline.map((_, from) => pieces.every((piece, i) => piece.from !== from || keep[i]));
        const outline = [
            ...shape.outline.filter((_, from) => whole[from]),
            ...pieces.filter((piece, i) => keep[i] && !whole[piece.from]).map(({ points, closed }) => ({ points, closed })),
        ];
        return outline.length > 0 ? { ...shape, outline } : null;
    };

    /**
     * Whether the photo shows a hatch pattern's lines inside a shape: as much
     * ink inside it as a kept fill needs (see OUTLINE). A shape as big as the
     * paper is the plan's to judge (see isSurface in plan.ts).
     */
    const showsHatching = (shape: ShapePrimitive) => {
        const { rings, size } = ringsOf(shape);
        if (size >= SURFACE.paper * width * height) return true;
        const inside = inkInside(rings);
        return inside === null || inside >= OUTLINE.empty;
    };

    const check = (primitive: Primitive, surface: string): Primitive | null => {
        if (primitive.kind !== "shape") return primitive;
        const { fill } = primitive;
        // A fill that encloses nothing (an open line SVG fills black by default) draws nothing either.
        if (!fill || fill.alpha < MIN_ALPHA || ringsOf(primitive).size === 0) return supported(primitive);
        // A hatch pattern's lines are what the photo shows (see patternHatch in scene.ts), with no edge of their own.
        // They stay where the photo has them, and go where it shows bare paper, as in a room the picture gives a
        // wood floor that the photo leaves plain; the shape's own line, if it has one, is checked as any other.
        if (fill.hatch) {
            if (showsHatching(primitive)) return primitive;
            return primitive.stroke ? supported({ ...primitive, fill: null }) : null;
        }
        // Only a fill drawn solid or hatched (see plan.ts) can be the wrong one; a kept fill keeps its edge too.
        if (fill.shaded || difference(over(fill.color, fill.alpha, surface), surface) < CONTRAST.tint) return primitive;
        const shown = shownOf(primitive, fill, surface);
        if (shown === "fill") return primitive;
        return shown === "outline" ? supported(outlined(primitive, fill)) : null;
    };

    return { pensFor, check };
};
