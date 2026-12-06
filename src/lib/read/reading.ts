import * as g from "../guard.ts";
import { lettersOf, spell, type Spelling, type Steps } from "./letters.ts";
import type { Quad } from "./lines.ts";
import { asOneRow, gapInRow } from "./rows.ts";
import { cutAlong, levelled, type StripBatch } from "./strips.ts";

const point = (value: unknown): value is Quad[number] => Array.isArray(value) && value.length === 2 && value.every(g.number);
const quad = (value: unknown): value is Quad => Array.isArray(value) && value.length === 4 && value.every(point);

const readLine = g.object({
    quad,
    text: g.string,
    sureness: g.number,
    /** Where in `text` the letters the reader doubts are. */
    doubts: g.arrayOf(g.number),
});
export type ReadLine = g.Infer<typeof readLine>;

/** Checks a reading saved outside the code (a developer's `debug/reading`). */
export const reading = g.object({
    picture: g.object({ width: g.number, height: g.number }),
    lines: g.arrayOf(readLine),
    /** Writing the reader took no line from: what it could not read, drawn marks and lone letters. */
    unread: g.arrayOf(quad),
});
export type Reading = g.Infer<typeof reading>;

/** A line the reader is less sure of than this is a mark it took for writing, not words. */
const LEAST = 0.5;
/** A line this sure is taken at its word: on three whiteboard photos the reader got a third of a blurry one's words right below this, three in four above. */
export const SURE = 0.9;
/** Letters or digits a line needs to stand alone: one letter is as often a drawn mark (a ring read as 0, a tick as V), so it is left to the picture model unless it stands in a row with words. */
const ALONE = 2;

/** Arrows, boxes, ticks and stars the reader spells: the picture model draws those as strokes. */
const MARKS = /[\u2190-\u21ff\u2500-\u27bf\u2b00-\u2bff]/g;

const LETTER = /\p{L}/u;
const LATIN = /\p{Script=Latin}/u;

/** Where a line starts with a lone doubted letter of another script than its words: a checkbox before English words spelt as α. */
const strayLetter = (text: string, doubted: ReadonlySet<number>): number | null => {
    const at = text.search(/\S/);
    if (at === -1 || !doubted.has(at) || !/^\s/.test(text.slice(at + 1))) return null;
    const words = text.slice(at + 1).match(/\p{L}/gu) ?? [];
    const foreign = LETTER.test(text[at]) && !LATIN.test(text[at]) && words.length > 0 && words.every((letter) => LATIN.test(letter));
    return foreign ? at : null;
};

/**
 * A box is cut from `lead` line heights before its first letter to `trail`
 * past its last. On a whiteboard photo's 88 lines of four letters or more,
 * the first letter was read 0.42 heights in for 82 and the last a quarter
 * short of the end for 81: a box of words alone stays, a checkbox in it goes.
 */
const FIT = { lead: 0.42, trail: 0.33 } as const;

/** A line's words without drawn marks, single spaces apart, and how far along the line its first and last letters are. */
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

const fitted = (box: Quad, first: number, last: number): Quad => {
    const { wide, tall } = levelled(box);
    return cutAlong(box, first - (FIT.lead * tall) / wide, last + (FIT.trail * tall) / wide);
};

const lettersIn = (text: string): number => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** `box` is the detector's whole box, uncut: a number before a checkbox is of the row of the words after it. */
type Found = ReadLine & { box: Quad };

const isSure = (line: ReadLine) => line.sureness >= SURE;

/** Whether two lines are one run of writing the detector boxed as two. */
const overlap = (a: Found, b: Found): boolean => {
    const gap = gapInRow(a.box, b.box);
    return gap !== null && gap <= 0;
};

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

/** Written apart, overlapping lines' words would run into each other. Only sure lines join: a doubtful one would cast its doubt on its neighbour's words. */
const inRuns = (lines: readonly Found[]): Found[] => {
    const runs = lines.reduce<Found[]>((runs, line) => {
        const at = isSure(line) ? runs.findIndex((run) => isSure(run) && overlap(run, line)) : -1;
        return at === -1 ? [...runs, line] : runs.with(at, joined(runs[at], line));
    }, []);
    // A joined run may now reach one it passed before.
    return runs.length === lines.length ? runs : inRuns(runs);
};

/** `spellings[i]` goes with `boxes[i]`. */
export const readingOf = (picture: Reading["picture"], boxes: readonly Quad[], spellings: readonly (Spelling | undefined)[]): Reading => {
    const found = boxes.map((box, i): Found | null => {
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
        unread: [...boxes.filter((_, i) => found[i] === null), ...runs.filter((line) => !keeps(line)).map(({ box }) => box)],
    };
};

/** `steps` holds the reader's answer for each strip of `batches`, in order; `settings` is its settings file, which lists its letters. */
export const readingFrom = (
    picture: Reading["picture"],
    boxes: readonly Quad[],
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
