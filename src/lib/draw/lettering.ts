/**
 * Words the model writes twice: once as pen strokes shaped like letters,
 * once as text on the same spot. On the board the strokes read as
 * scribbles under the label, so they are left out. The strokes often come
 * first, and the driver adds strokes to the board every 350 ms, so a shape
 * that looks like writing waits a few elements for a label to land on it,
 * and is drawn once the wait is over or the SVG ends.
 */

import type { SketchEvent } from "./events.ts";
import { boundsOf, segmentDistance, type Point, type Rect } from "./geometry.ts";
import type { Ink, Label, Stroke } from "./plan.ts";

/** Where a line of words is in the picture: its box's left and top, how wide it is, and its letters' size. */
export type Place = Pick<Label, "x" | "y" | "width" | "fontSize" | "text">;

/** Strokes a shape needs to look like writing: words take several, an arrowhead, a tick, a box or a cross one to three. */
const MIN_STROKES = 4;
/** Share of a shape's strokes that must be letter-sized: the rest may be a tail or a scribble through the words. */
const LETTER_SHARE = 2 / 3;
/** Letters are at most this share of the drawing's longer side: 48 units on a 1024 canvas, as for the loop guard's (see `loops.ts`). */
const LETTER_LARGEST = 48 / 1024;
/** Straight strokes within this angle of each other run one way. */
const PARALLEL = (20 * Math.PI) / 180;
/**
 * Share of a shape's ink that must bend or run another way than most of
 * it: writing turns every way, while hatching, ticks and a dashed line,
 * even with a speck or two across, run one way.
 */
const TURNING = 1 / 4;
/** A stroke is straight when none of it strays this share of its length from the line between its ends. */
const STRAIGHT = 0.1;
/**
 * Where strokes that spell a label lie, in the label's ems: their middles
 * within `across` of its letters' ends and `down` of their top and bottom
 * (the model writes them about where its text goes, not exactly), each at
 * most `letter` across, and `share` of the shape's ink so. A drawing just
 * above or below small words, such as a boiler's pipes over its name, lies
 * further off.
 */
const SPELLS = { across: 0.5, down: 0.25, letter: 1.5, share: 0.5 } as const;
/** Letters or digits a label needs: one mark on a one-letter label may be the ring or box around it. */
const MIN_LETTERS = 2;
/**
 * Small shapes that write a read line again. The reader's box is the
 * handwriting's own, and the model draws some words a letter at a time,
 * `strokes` or more to a letter: too few to look like writing alone. One
 * or two such shapes on a line may be marks among its words, a tick and
 * its box; a run of `run`, or a shape there that looks like writing, shows
 * the word being written out, and the rest of it is on its way.
 */
const READ = { strokes: 2, run: 3 } as const;
/** Elements a held shape waits for its label: the model writes a line's underline or box, then its text. */
const WAIT = 3;
/** Shapes held at once, about two lines of words written as strokes; past this the oldest is drawn, so a long run of marks still shows as it comes. */
const MAX_HELD = 8;

/** What to do with a shape's strokes: draw them now, hold them for a label, or drop them as they spell one placed already. */
export type Verdict = "draw" | "hold" | "drop";

/** A verdict on a shape, with the ink of the shapes held before it that it shows to be writing too, which go. */
export type Judgement = { verdict: Verdict; gone: readonly Ink[] };

export type Lettering = {
    /** Judges a drawn shape's strokes; `inks` are their ink, kept to take back should a label drop them later. */
    shape: (tag: string, strokes: readonly Stroke[], inks: readonly Ink[]) => Judgement;
    /** A label where the picture writes it, `size` its font size there: the ink of the held strokes it spells, which go. */
    label: (line: Place, size: number) => Ink[];
    /** The same for a line the word reader found, `line` being where its handwriting is (see READ). */
    read: (line: Place, size: number) => Ink[];
    /** One more element went by: the held strokes that waited long enough, to draw now. */
    passed: () => Stroke[];
    /** Every held stroke, to draw now, as no more SVG is coming. */
    flush: () => Stroke[];
};

const lengthOf = (points: readonly Point[]) => {
    let sum = 0;
    for (let i = 1; i < points.length; i++) sum += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    return sum;
};

const sizeOf = (box: Rect) => Math.max(box.width, box.height);

/** A stroke's direction, from 0 to π, if it runs straight; null if it bends. */
const directionOf = (points: readonly Point[]): number | null => {
    const [a, b] = [points[0], points[points.length - 1]];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (chord === 0 || points.some((p) => segmentDistance(p, a, b) > STRAIGHT * chord)) return null;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return angle < 0 ? angle + Math.PI : angle;
};

const parallel = (a: number, b: number) => {
    const apart = Math.abs(a - b);
    return Math.min(apart, Math.PI - apart) <= PARALLEL;
};

/** Whether TURNING of the strokes' ink or more bends, or runs another way than the way most of it runs. */
const turnsEveryWay = (strokes: readonly Stroke[]) => {
    const lines = strokes.map((s) => ({ length: lengthOf(s.points), direction: directionOf(s.points) }));
    const ink = lines.reduce((sum, l) => sum + l.length, 0);
    const straight = lines.filter((l): l is { length: number; direction: number } => l.direction !== null);
    const along = Math.max(0, ...straight.map((l) => straight.reduce((sum, m) => sum + (parallel(l.direction, m.direction) ? m.length : 0), 0)));
    return ink - along >= TURNING * ink;
};

/**
 * Whether a shape's strokes look like writing: MIN_STROKES or more, most of
 * them no bigger than a letter (`largest` across), and running every way.
 */
export const looksLikeWriting = (strokes: readonly Stroke[], largest: number): boolean => {
    if (strokes.length < MIN_STROKES) return false;
    const small = strokes.filter((s) => sizeOf(boundsOf(s.points)!) <= largest).length;
    return small >= LETTER_SHARE * strokes.length && turnsEveryWay(strokes);
};

/**
 * Whether strokes spell `line` again: it has MIN_LETTERS or more, and most
 * of the strokes are its letters' size and lie on its letters (see SPELLS),
 * `size` being its font size where the picture writes it.
 */
export const spells = (strokes: readonly Stroke[], line: Place, size: number): boolean => {
    if ((line.text.match(/[\p{L}\p{N}]/gu) ?? []).length < MIN_LETTERS) return false;
    const middle = line.y + 0.55 * line.fontSize;
    const [left, right] = [line.x - SPELLS.across * size, line.x + line.width + SPELLS.across * size];
    const [top, bottom] = [middle - (0.5 + SPELLS.down) * size, middle + (0.5 + SPELLS.down) * size];
    let [ink, on, letters] = [0, 0, 0];
    for (const { points } of strokes) {
        const box = boundsOf(points)!;
        const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
        const inside = cx >= left && cx <= right && cy >= top && cy <= bottom;
        const length = lengthOf(points);
        ink += length;
        if (inside) on += length;
        if (inside && sizeOf(box) <= SPELLS.letter * size) letters++;
    }
    return on >= SPELLS.share * ink && letters >= LETTER_SHARE * strokes.length;
};

/** A line of words on the board; `rewritten` once strokes wrote it again: on a read line, small shapes that follow are more of its letters. */
type Landed = { line: Place; size: number; read: boolean; rewritten: boolean };

/** A shape that waits; `on` is the read line a small shape lies on, if that is why it waits (see READ). */
type Held = { tag: string; strokes: readonly Stroke[]; inks: readonly Ink[]; waited: number; on?: Landed };

/**
 * Watches the shapes and labels of a drawing on `drawing` for words written
 * twice. A shape that looks like writing (see `looksLikeWriting`) is held
 * until WAIT more elements go by, other such shapes not counted, as they
 * are the same line of writing; a label that lands on it in that time drops
 * it. One that spells a label placed already goes at once. Small shapes on
 * a read line wait the same way, for more of their like (see READ).
 */
export const createLettering = (drawing: Rect, emit?: (event: SketchEvent) => void): Lettering => {
    const largest = LETTER_LARGEST * Math.max(drawing.width, drawing.height);
    const held: Held[] = [];
    const landed: Landed[] = [];
    /** Whether the last element was held, so it doesn't count as one going by. */
    let holding = false;

    const letGo = (shapes: readonly Held[]): Stroke[] => {
        const strokes = shapes.flatMap((h) => h.strokes);
        if (strokes.length > 0) emit?.({ kind: "released", strokes: strokes.length });
        return strokes;
    };

    const shape = (tag: string, strokes: readonly Stroke[], inks: readonly Ink[]): Judgement => {
        const writing = looksLikeWriting(strokes, largest);
        const on = landed.find((l) => (writing || (l.read && strokes.length >= READ.strokes)) && spells(strokes, l.line, l.size));
        // The small shapes that wait on the line are its letters too, once this one shows it is being written out.
        const run = on ? held.filter((h) => h.on === on) : [];
        if (on && (writing || on.rewritten || run.length + 1 >= READ.run)) {
            on.rewritten = true;
            for (const h of run) held.splice(held.indexOf(h), 1);
            emit?.({ kind: "spelled", text: on.line.text, strokes: run.reduce((n, h) => n + h.strokes.length, strokes.length) });
            return { verdict: "drop", gone: run.flatMap((h) => h.inks) };
        }
        if (!writing && !on) return { verdict: "draw", gone: [] };
        held.push({ tag, strokes, inks, waited: 0, on });
        holding = true;
        emit?.({ kind: "held", tag, strokes: strokes.length });
        return { verdict: "hold", gone: [] };
    };

    const land =
        (read: boolean) =>
        (line: Place, size: number): Ink[] => {
            landed.push({ line, size, read, rewritten: false });
            // A small shape waiting on a read line is that line's to judge.
            const gone = held.filter((h) => !h.on && spells(h.strokes, line, size));
            if (gone.length === 0) return [];
            for (const h of gone) held.splice(held.indexOf(h), 1);
            emit?.({ kind: "spelled", text: line.text, strokes: gone.reduce((n, h) => n + h.strokes.length, 0) });
            return gone.flatMap((h) => h.inks);
        };

    const passed = (): Stroke[] => {
        if (!holding) for (const h of held) h.waited++;
        holding = false;
        const over = Math.max(0, held.length - MAX_HELD);
        const done = held.filter((h, i) => i < over || h.waited >= WAIT);
        for (const h of done) held.splice(held.indexOf(h), 1);
        return letGo(done);
    };

    return { shape, label: land(false), read: land(true), passed, flush: () => letGo(held.splice(0)) };
};
