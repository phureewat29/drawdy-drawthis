/** Where a new drawing goes: beside its picture, clear of everything else. */

export type Rect = { x: number; y: number; width: number; height: number };

const overlaps = (a: Rect, b: Rect) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const inflate = (r: Rect, by: number): Rect => ({
    x: r.x - by,
    y: r.y - by,
    width: r.width + 2 * by,
    height: r.height + 2 * by,
});

/** Room between a picture and its drawing, scaled to the picture. */
export const gapFor = (source: Rect): number => Math.max(40, Math.round(Math.max(source.width, source.height) * 0.08));

/**
 * The first spot right of `source`, top-aligned with it, where a rect the
 * size of `source` covers none of `obstacles` (with `gap` to spare). Each
 * blocked try moves past what blocked it.
 */
export const placeBeside = (source: Rect, obstacles: readonly Rect[], gap = gapFor(source)): Rect => {
    let spot: Rect = { x: source.x + source.width + gap, y: source.y, width: source.width, height: source.height };
    for (let tries = 0; tries < 100; tries++) {
        const blockers = obstacles.filter((o) => overlaps(inflate(spot, gap / 2), o));
        if (blockers.length === 0) return spot;
        spot = { ...spot, x: Math.max(...blockers.map((b) => b.x + b.width)) + gap };
    }
    return spot;
};

export const union = (rects: readonly Rect[]): Rect => {
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y));
    return {
        x,
        y,
        width: Math.max(...rects.map((r) => r.x + r.width)) - x,
        height: Math.max(...rects.map((r) => r.y + r.height)) - y,
    };
};
