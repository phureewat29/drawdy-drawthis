/** What the word reader found in a picture: its lines of writing, where each is and what it says. */

import * as g from "../guard.ts";
import { lettersOf, spell, type Spelling, type Steps } from "./letters.ts";
import type { LineBox, Quad } from "./lines.ts";
import { asOneRow, gapInRow } from "./rows.ts";
import { cutAlong, levelled, type StripBatch } from "./strips.ts";

const point = (value: unknown): value is Quad[number] => Array.isArray(value) && value.length === 2 && value.every(g.number);
const quad = (value: unknown): value is Quad => Array.isArray(value) && value.length === 4 && value.every(point);

const readLine = g.object({
    /** The line's box in the picture, which may lean: its corners clockwise from the top left. */
    quad,
    text: g.string,
    /** How sure the reader is of the line's letters, from 0 to 1. */
    sureness: g.number,
    /** Where in `text` the letters are that the reader doubts, each on its own (see `spell`). */
    doubts: g.arrayOf(g.number),
});
export type ReadLine = g.Infer<typeof readLine>;

/** A reading, as a shape to check one kept outside the code against (a developer's saved `debug/reading`). */
export const reading = g.object({
    /** The picture's size, in the pixels the lines' boxes are in. */
    picture: g.object({ width: g.number, height: g.number }),
    lines: g.arrayOf(readLine),
    /** Where the reader found writing it took no line from: the boxes of what it could not read, of drawn marks and of lone letters. */
    unread: g.arrayOf(quad),
});
export type Reading = g.Infer<typeof reading>;

/** A line the reader is less sure of than this is a mark it took for writing, not words. */
const LEAST = 0.5;
/**
 * A line the reader is this sure of or more can be taken at its word.
 * Measured on three whiteboard photos: of a blurry one's words, the reader
 * got a third right in lines less sure than this, and three in four or
 * more above it.
 */
export const SURE = 0.9;
/**
 * Letters or digits a line needs to stand alone. One letter is as often a
 * drawn mark as writing (a ring read as 0, a tick as V, a dial as D), so it
 * is left to the picture model, which sees what is around it; unless it
 * stands in a row with words, as the number before a list's line.
 */
const ALONE = 2;

/**
 * Marks the reader spells that are drawings, not writing: arrows, boxes,
 * ticks, stars and the like. The picture model draws those as strokes.
 */
const MARKS = /[\u2190-\u21ff\u2500-\u27bf\u2b00-\u2bff]/g;

const LETTER = /\p{L}/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * Where a line starts with a mark the reader spelt as a letter: a lone
 * first letter it doubts, of another script than the line's words. It
 * spells a checkbox before English words as α. Null if there is none.
 */
const strayLetter = (text: string, doubted: ReadonlySet<number>): number | null => {
    const at = text.search(/\S/);
    if (at === -1 || !doubted.has(at) || !/^\s/.test(text.slice(at + 1))) return null;
    const words = text.slice(at + 1).match(/\p{L}/gu) ?? [];
    const foreign = LETTER.test(text[at]) && !LATIN.test(text[at]) && words.length > 0 && words.every((letter) => LATIN.test(letter));
    return foreign ? at : null;
};

/**
 * A line's box is cut to its words: from `lead` of the line's height
 * before its first letter to `trail` of it past its last. On a whiteboard
 * photo's 88 lines of four letters or more, the reader read the first
 * letter 0.42 of the height in from the box's start for 82, give or take
 * a sixth of it, and the last a quarter short of the end for 81, so a box
 * of words alone stays much as it is. A checkbox, a bullet or an arrow in
 * the box, which the reader skips or spells as a mark, puts the words
 * further in: that box is cut to where one of the words alone would be.
 */
const FIT = { lead: 0.42, trail: 0.33 } as const;

/** A line's words without the drawn marks between them, single spaces apart; where its doubted letters are in them; and how far along the line its first and last letters are. */
const wordsOf = ({ text, doubts, places }: Spelling): Pick<ReadLine, "text" | "doubts"> & { first: number; last: number } => {
    const doubted = new Set(doubts);
    const stray = strayLetter(text, doubted);
    const words = text
        .replace(MARKS, " ")
        .split("")
        .map((letter, at) => (at === stray ? " " : letter))
        .reduce<{ text: string; doubts: number[]; kept: number[] }>(
            (line, letter, at) => {
                if (/\s/.test(letter)) return line.text === "" || line.text.endsWith(" ") ? line : { ...line, text: `${line.text} ` };
                return { text: line.text + letter, doubts: doubted.has(at) ? [...line.doubts, line.text.length] : line.doubts, kept: [...line.kept, at] };
            },
            { text: "", doubts: [], kept: [] }
        );
    return { text: words.text.trimEnd(), doubts: words.doubts, first: places[words.kept[0]] ?? 0, last: places[words.kept[words.kept.length - 1]] ?? 1 };
};

/** A line's box cut to its words, whose first and last letters are `first` and `last` of the way along it (see FIT). */
const fitted = (box: Quad, first: number, last: number): Quad => {
    const { wide, tall } = levelled(box);
    return cutAlong(box, first - (FIT.lead * tall) / wide, last + (FIT.trail * tall) / wide);
};

const lettersIn = (text: string): number => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/**
 * A line as found: `quad` is cut to its words (see FIT), and `box` is the
 * detector's whole box, which says what row the line is in: a number
 * before a checkbox is of the row of the words after it.
 */
type Found = ReadLine & { box: Quad };

const isSure = (line: ReadLine) => line.sureness >= SURE;

/** Whether two lines' boxes overlap along one row: one run of writing the detector boxed as two. */
const overlap = (a: Found, b: Found): boolean => {
    const gap = gapInRow(a.box, b.box);
    return gap !== null && gap <= 0;
};

/** Two lines of one row as one, as sure as the reader is of their letters together. */
const joined = (a: Found, b: Found): Found => {
    const { quad: box, aFirst } = asOneRow(a.box, b.box);
    const [first, second] = aFirst ? [a, b] : [b, a];
    const [m, n] = [lettersIn(a.text), lettersIn(b.text)];
    return {
        box,
        quad: asOneRow(a.quad, b.quad).quad,
        text: `${first.text} ${second.text}`,
        sureness: (a.sureness * m + b.sureness * n) / (m + n),
        doubts: [...first.doubts, ...second.doubts.map((at) => first.text.length + 1 + at)],
    };
};

/**
 * The lines with those that overlap along a row joined into one: written
 * apart, their words would run into each other. Only lines the reader is
 * sure of join: a doubtful one would cast its doubt on its neighbour's words.
 */
const inRuns = (lines: readonly Found[]): Found[] => {
    const runs = lines.reduce<Found[]>((runs, line) => {
        const at = isSure(line) ? runs.findIndex((run) => isSure(run) && overlap(run, line)) : -1;
        return at === -1 ? [...runs, line] : runs.with(at, joined(runs[at], line));
    }, []);
    // A joined run may now reach one it passed before.
    return runs.length === lines.length ? runs : inRuns(runs);
};

/** The reading of a picture from its lines' boxes and what each spells; `spellings[i]` goes with `boxes[i]`. */
export const readingOf = (picture: Reading["picture"], boxes: readonly LineBox[], spellings: readonly (Spelling | undefined)[]): Reading => {
    const found = boxes.map(({ quad: box }, i): Found | null => {
        const spelling = spellings[i];
        if (!spelling || spelling.sureness < LEAST) return null;
        const { text, doubts, first, last } = wordsOf(spelling);
        return lettersIn(text) > 0 ? { box, quad: fitted(box, first, last), text, doubts, sureness: spelling.sureness } : null;
    });
    const runs = inRuns(found.filter((line) => line !== null));
    const words = runs.filter((line) => lettersIn(line.text) >= ALONE);
    const inRow = (lone: Found) => isSure(lone) && words.some((line) => isSure(line) && gapInRow(line.box, lone.box) !== null);
    const keeps = (line: Found) => lettersIn(line.text) >= ALONE || inRow(line);
    return {
        picture,
        lines: runs.filter(keeps).map(({ quad, text, sureness, doubts }) => ({ quad, text, sureness, doubts })),
        unread: [...boxes.filter((_, i) => found[i] === null).map(({ quad }) => quad), ...runs.filter((line) => !keeps(line)).map(({ box }) => box)],
    };
};

/**
 * The reading from the recogniser's answers: `steps` holds one for each
 * strip of `batches`, in their order, and `settings` is its settings file,
 * which lists its letters.
 */
export const readingFrom = (
    picture: Reading["picture"],
    boxes: readonly LineBox[],
    batches: readonly StripBatch[],
    steps: readonly Steps[],
    settings: string
): Reading => {
    const letters = lettersOf(settings);
    // A strip fills its own width of its batch's, and so that share of the steps.
    const strips = batches.flatMap((batch) => batch.strips.map((strip) => ({ line: strip.line, share: strip.width / batch.width })));
    const spelled = new Map(strips.map(({ line, share }, i) => [line, steps[i] && spell(steps[i], letters, steps[i].letters.length * share)]));
    return readingOf(
        picture,
        boxes,
        boxes.map((_, line) => spelled.get(line))
    );
};
