/**
 * Reads the ink under each primitive in the source photo, as the model often
 * writes a coloured chart in grey or a black list in blue. Ink is what stands
 * apart from the board right around it, once that is balanced to white.
 */

import type { Paint, Primitive, ShapePrimitive, TextPrimitive } from "../svg/scene.ts";
import type { Polyline } from "../svg/path.ts";
import { ADAPTIVE_INK, difference, hexOfLab, isGrey, labOf, legible, linearRgb, oklabLinear, over, toLinear, WHITE_PAPER, type BoardTheme, type Lab, type Pen } from "./color.ts";
import { boundsOf, indexRings, liesAlong, signedArea, type Point, type Rect, type RingIndex } from "./geometry.ts";
import { CONTRAST, isSolid, MIN_ALPHA, pictureUnit, pictureWidth, SURFACE } from "./plan.ts";

/** Long side photos are read at: enough to tell a marker's colour, while a drawing's samples stay within a few milliseconds. */
export const PHOTO_SIDE = 1024;

/** RGBA bytes, row by row, flattened onto white. */
export type Photo = { width: number; height: number; data: ArrayLike<number> };

type InkReading = {
    /** As it would look under white light. */
    color: string;
    neutral: boolean;
    /** How far its lightness stands from the background, 0..1. */
    strength: number;
    onPaper: boolean;
};

/**
 * Ink stands at least `min` (OKLab, balanced) from the background, or `noise`
 * times the background's own spread (grain, a grid, JPEG noise); past `busy`
 * the "background" is other ink. A reading needs `background` background
 * pixels, and `pixels` ink pixels and `share` of what it looks at. Where
 * `support` of the ink has the model's colour, the photo only refines it;
 * otherwise one colour must hold `agree` of the ink to overrule the model.
 */
const INK = { min: 0.06, noise: 3, busy: 0.25, background: 6, pixels: 6, share: 0.03, support: 0.25, agree: 0.6 } as const;

/**
 * A pixel votes for its hue if its own chroma is at least `ratio` of how far
 * it stands out and at least `floor`, else for grey: a pixel half blended
 * into the board keeps its marker's hue, so the ratio holds for it too. Hues
 * within `window` radians count as one; the model's hue is theirs within
 * `same` of their middle.
 */
const VOTE = { ratio: 0.12, floor: 0.02, window: Math.PI / 3, same: Math.PI / 4 } as const;

/** Share of the strongest ink pixels the colour is taken from: a thin line blends into the board at its edges. */
const STRONG = 0.1;

/** Fainter chroma than this can't be told from grey in a photo. */
const CLEAR_HUE = 0.06;

/** Grey ink this far from the background is full strength; it overrides a model's colour only from `sure`, as fainter grey may be a coloured line blurred into the board. */
const NEUTRAL_INK = { full: 0.5, sure: 0.5 } as const;

/**
 * A background at least `light` and at most `chroma` is paper or a
 * whiteboard, lifted to white by at most `gain` times. Every background loses
 * up to `tint` of chroma: a tinted whiteboard turns grey, a sticky note keeps
 * its colour.
 */
const BALANCE = { light: 0.6, chroma: 0.07, gain: 4, tint: 0.05 } as const;

/** In photo pixels: a line's ink lies within half its width plus `slack` (the model's lines sit a pixel or two off), clamped to `min`..`max`; its background at least `gap` past that. */
const LINE = { slack: 1.5, min: 1.5, max: 6, gap: 2 } as const;

/** A label's ink box in ems: `above` and `below` the baseline, `pad` past either end; its background a ring `margin` around it. */
const TEXT_BOX = { above: 0.8, below: 0.25, pad: 0.15, margin: 0.3 } as const;

/** Photo pixels outside a solid mark's edge where its background is read. */
const FILL_GAP = 3;

/** Pixels read per primitive at most, so a long line or a big heading stays cheap. */
const BUDGET = { footprint: 600, background: 150 } as const;

/**
 * Whether a line has ink under it. Ink counts within `reach` (a share of the
 * photo's long side, `min` pixels at least) past the line's half width, and
 * only where it runs along the line: ink wider than `across` line widths is
 * a crossing line or a letter, unless it also runs on along the line, as a
 * wall's double line does. Gaps under `gap` reaches count as inked (dashes, a
 * skipping marker). Each line is sampled `samples` times at most; under
 * `keep` of it inked, the model made it up. One under `short` reaches goes
 * only with no ink near it at all. A line paler than `visible` may not show;
 * a closed one of up to `sides` corners is judged side by side; a background
 * past `plain` is too busy to judge on.
 */
const SUPPORT = { reach: 0.006, min: 3, across: 2, gap: 2, samples: 160, keep: 0.25, short: 2, visible: 0.25, sides: 6, plain: 0.1 } as const;

/**
 * A fill with under `empty` of its inside inked is an outline in the photo;
 * so is a solid mark under `solid` inked whose edge holds a line the photo
 * draws (`edge` of its length, ink no wider than `across` of its thickness).
 * A fill needs `inside` pixels away from its edge to judge. A smaller mark up
 * to `compact` reaches long (a dot, an arrowhead) goes unless `fit` of its
 * pixels are inked with it moved by up to a reach: in one drawing, 105
 * made-up blocks on lines had 0.2 to 0.7 of each inked, most under 0.6, where
 * real dots filled all but two. A longer mark is a band, kept if the ink in
 * and within reach of it comes to `solid` of its size.
 */
const OUTLINE = { empty: 0.25, solid: 0.7, edge: 0.5, across: 0.5, inside: 12, compact: 4, fit: 0.6 } as const;

/** What the model draws on letters the word reader read writes them again: a line `line` on them, a mark with `mark` of its inside, a shape with `shape` of its lines. */
const WRITING = { line: 0.75, mark: 0.5, shape: 2 / 3 } as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The value `q` of the way up `values`, which it reorders: Hoare's selection, as a drawing takes thousands of these. */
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

// A plain loop: `Float64Array.from` with a map function is slow.
const numbers = (n: number, f: (i: number) => number): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = f(i);
    return out;
};

/** Per-channel gains that bring a background (linear sRGB) to white or nearer grey (see BALANCE). */
const balance = (back: readonly number[]) => {
    const lab = oklabLinear(back[0], back[1], back[2]);
    const c = Math.hypot(lab.a, lab.b);
    const paper = lab.L >= BALANCE.light && c <= BALANCE.chroma;
    const keep = c > 0 ? Math.max(0, c - BALANCE.tint) / c : 0;
    const target = linearRgb({ L: paper ? 1 : lab.L, a: lab.a * keep, b: lab.b * keep });
    const gain = (k: number) => clamp(target[k] / Math.max(back[k], 1e-4), 1 / BALANCE.gain, BALANCE.gain);
    return { gains: [gain(0), gain(1), gain(2)], paper };
};

type LabPixels = { L: Float64Array; a: Float64Array; b: Float64Array };

/** Linear sRGB triples, balanced by `gains`, in OKLab. */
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

/** Where the run of `hues` within VOTE.window of each other that holds the most of them starts, going round the circle. */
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

/** How far hue `p` lies round from hue `q`, -π..π. */
const turn = (p: number, q: number) => ((((p - q) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;

const hueGap = (p: number, q: number) => Math.abs(turn(p, q));

/** The balanced background, and how far from it ink stands. */
type Ground = { gains: number[]; paper: boolean; base: Lab; threshold: number };

/** Null when `background` (linear sRGB triples) has too few pixels, or is too busy to be one. */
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

/** The ink among `footprint`'s pixels against `background`'s, both linear sRGB triples; null when there is too little ink or no colour wins. */
export const readInk = (footprint: ArrayLike<number>, background: ArrayLike<number>, expected: string): InkReading | null => {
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
        // Grey ink blended into a coloured background (dark writing on a sticky
        // note) takes on part of its colour: only colour past that is the ink's own.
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
    const guess = labOf(expected);
    const guessHue = guess && !isGrey(expected) ? Math.atan2(guess.b, guess.a) : null;
    // Blur washes a thin stroke's colour out first: where the model guessed grey
    // on plain paper, only grey as strong as most of the commonest colour counts.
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
    // Median hue and chroma, not per-axis medians, which can pair one pixel's
    // redness with another's blueness, a colour none of them has.
    const hueOf = (k: number) => Math.atan2(ink.b[strong[k]], ink.a[strong[k]]);
    const h = hueOf(0) + median(numbers(strong.length, (k) => turn(hueOf(k), hueOf(0))));
    const c = median(numbers(strong.length, (k) => Math.hypot(ink.a[strong[k]], ink.b[strong[k]])));
    const lab = { L: median(pick(ink.L, strong)), a: c * Math.cos(h), b: c * Math.sin(h) };
    if (!neutralInk && Math.hypot(lab.a, lab.b) < CLEAR_HUE) return null;
    return { color: hexOfLab(lab), neutral: neutralInk, strength: clamp(Math.abs(lab.L - base.L) / NEUTRAL_INK.full, 0, 1), onPaper: paper };
};

/** The photo's colour made legible, or adaptive ink for clear grey ink on paper where the model guessed a colour; null keeps the model's pen. */
export const photoPen = (reading: InkReading | null, paint: Paint, theme: BoardTheme): Pen | null => {
    if (!reading) return null;
    if (!reading.neutral) return { color: legible(reading.color, theme), alpha: 1 };
    if (isGrey(paint.color) || reading.strength < NEUTRAL_INK.sure) return null;
    // Dark ink on a coloured area may be its shading or outline, not a marker;
    // and a muted colour near the photo's grey (a tan line) is no wrong guess.
    const [model, photo] = [labOf(paint.color), labOf(reading.color)];
    if (!reading.onPaper || !model || !photo || Math.hypot(model.a - photo.a, model.b - photo.b) < CLEAR_HUE) return null;
    return { color: ADAPTIVE_INK, alpha: reading.strength };
};

export type PhotoInk = {
    /** Pens for the paints whose ink the photo shows clearly; the rest keep the model's colour. */
    pensFor: (primitive: Primitive, theme: BoardTheme, surface: string) => Map<Paint, Pen>;
    /** The primitive as the photo bears it out (see OUTLINE and SUPPORT); null when nothing is left. */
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

const closedPath = (ring: readonly Point[]) => [...ring, ring[0]];

/** `photo` fills `drawing` on the board; `writing` rings, on the board, are where the word reader read letters, whose ink bears out no line. */
export const createPhotoInk = (photo: Photo, drawing: Rect, writing: readonly (readonly Point[])[] = []): PhotoInk => {
    const { width, height, data } = photo;
    const linear = Float32Array.from({ length: 256 }, (_, i) => toLinear(i));
    const [sx, sy] = [width / drawing.width, height / drawing.height];
    const scale = Math.sqrt(sx * sy);
    const unit = pictureUnit(drawing);
    const toPixel = (p: Point): Point => [(p[0] - drawing.x) * sx, (p[1] - drawing.y) * sy];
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

    // Which reading last took each pixel, so a pixel counts once and never as
    // both: a reading's footprint is marked `mark`, its background `mark + 1`.
    const seen = new Uint32Array(width * height);
    let mark = 0;
    // Kept from one reading to the next: a drawing takes hundreds of readings.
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
    const takeInside = (rings: readonly (readonly Point[])[], index = indexRings(rings)) => {
        const box = boundsOf(rings.flat());
        if (!box) return;
        const stride = Math.max(1, Math.ceil(Math.sqrt((box.width * box.height) / BUDGET.footprint)));
        for (let y = Math.floor(box.y) + 0.5; y <= box.y + box.height; y += stride) {
            for (let x = Math.floor(box.x) + 0.5; x <= box.x + box.width; x += stride) {
                if (index.inside([x, y])) take(x, y, false);
            }
        }
    };

    const readLine = (outline: readonly Polyline[], lineWidth: number, expected: string): InkReading | null => {
        const r = clamp((lineWidth * scale) / 2 + LINE.slack, LINE.min, LINE.max);
        const paths = outline.map((l) => (l.closed && l.points.length > 2 ? closedPath(l.points) : l.points).map(toPixel));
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
        takeInside([box(0)]);
        const ring = (grow: number) => [...box(grow), box(grow)[0]];
        const step = Math.max(1, (2 * pathLength(ring(TEXT_BOX.margin))) / BUDGET.background);
        for (const grow of [TEXT_BOX.margin / 2, TEXT_BOX.margin]) walk(ring(grow), step, (x, y) => take(x, y, true));
        return read(expected);
    };

    const readFill = (shape: ShapePrimitive, expected: string): InkReading | null => {
        const rings = shape.outline.filter((l) => l.points.length >= 3).map((l) => l.points.map(toPixel));
        const index = indexRings(rings);
        begin();
        takeInside(rings, index);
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

    /** Whether plan.ts draws this fill as a solid mark (see `isSolid`): the only fills read, as the photo under big ones is too mixed. */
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
    const distanceOn = ({ gains, base }: Ground) => (x: number, y: number) => {
        const [xi, yi] = [Math.floor(x), Math.floor(y)];
        if (!(xi >= 0 && yi >= 0 && xi < width && yi < height)) return 0;
        const i = 4 * (yi * width + xi);
        const lab = oklabLinear(linear[data[i]] * gains[0], linear[data[i + 1]] * gains[1], linear[data[i + 2]] * gains[2]);
        return Math.sqrt((lab.L - base.L) ** 2 + (lab.a - base.a) ** 2 + (lab.b - base.b) ** 2);
    };
    /** The ground `off` pixels to either side of `paths`, outside `rings`; null unless plain paper or a whiteboard. */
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

    /** For each of `paths` (photo pixels), the share of its length with ink at most `widest` across along it (see SUPPORT); null where the photo can't tell. */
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
            if (pathLength(path) <= SUPPORT.short * reach) return touched(path) ? 1 : 0;
            const step = Math.max(1, pathLength(path) / SUPPORT.samples);
            const hits: boolean[] = [];
            walk(path, step, (x, y, nx, ny) => {
                if (isWritten(x, y)) return;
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
            // Gaps under SUPPORT.gap reaches count as inked, and half that at either end.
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

    const writtenAlong = (path: readonly Point[]): number => {
        let [on, all] = [0, 0];
        walk(path, 1, (x, y) => {
            all++;
            if (isWritten(x, y)) on++;
        });
        return on / all;
    };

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

    /** The share of a shape's inside that is ink, away from its edge where the photo's own outline would be; null where the photo can't tell. */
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

    const inkNear = (rings: readonly (readonly Point[])[], index: RingIndex) => {
        const ground = plainGround(rings.map(closedPath), FILL_GAP + 2 * reach, index);
        if (!ground) return null;
        const distanceAt = distanceOn(ground);
        return (x: number, y: number) => distanceAt(x, y) > ground.threshold && !isWritten(x, y);
    };

    /** The ink in a shape of area `size` and within reach of it, as a share of its size. */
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

    /** The most of a shape's own pixels that are ink with the shape moved by up to a reach. */
    const inkFit = (rings: readonly (readonly Point[])[], box: Rect): number | null => {
        const index = indexRings(rings, reach);
        const isInk = inkNear(rings, index);
        if (!isInk) return null;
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

    /** Whether the photo shows a solid mark too small to have an inside away from its edge; true where it can't tell. */
    const showsSmall = (rings: readonly (readonly Point[])[], size: number) => {
        const box = boundsOf(rings.flat());
        if (!box) return true;
        const compact = Math.max(box.width, box.height) <= OUTLINE.compact * reach;
        const [inked, least] = compact ? [inkFit(rings, box), OUTLINE.fit] : [inkAbout(rings, box, size), OUTLINE.solid];
        return inked === null || inked >= least;
    };

    const ringsOf = (shape: ShapePrimitive) => {
        const lines = shape.outline.filter((l) => l.points.length >= 3);
        const rings = lines.map((l) => l.points.map(toPixel));
        return { lines, rings, size: Math.abs(rings.reduce((s, r) => s + signedArea(r), 0)) };
    };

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
        const whole = shape.outline.map((_, from) => pieces.every((piece, i) => piece.from !== from || keep[i]));
        const outline = [
            ...shape.outline.filter((_, from) => whole[from]),
            ...pieces.filter((piece, i) => keep[i] && !whole[piece.from]).map(({ points, closed }) => ({ points, closed })),
        ];
        return outline.length > 0 ? { ...shape, outline } : null;
    };

    // A shape as big as the paper is the plan's to judge (see isSurface in plan.ts).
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
        // A hatch's lines are what the photo shows (see patternHatch in scene.ts), with no edge of their own:
        // they go where the photo shows bare paper, and the shape's own line is checked as any other.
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
