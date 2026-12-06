/**
 * A picture's words come from two readers. The word reader looks at each
 * line of writing on its own, before the drawing starts: it seldom skips a
 * word or makes one up, though it may get a letter wrong, and it knows how
 * sure it is. The picture model writes words as it draws: fluent, but it
 * leaves some out and makes others up. So a line the word reader is sure
 * of is written as it read it, and the model's text there is left out.
 * Where it is unsure, the model's text stands if it spells much the same
 * letters; text unlike them is the model's own invention, and is left out.
 * Its own doubtful reading is written only if no text of the model's
 * stands there. Within a line it is sure of, it may still doubt a letter:
 * there the model's text, as it is left out, mends the word if it spells
 * it the same but for such letters.
 */

import type { Quad } from "../read/lines.ts";
import { SURE, type Reading, type ReadLine } from "../read/reading.ts";
import { levelled } from "../read/strips.ts";
import type { TextPrimitive } from "../svg/scene.ts";
import { boundsOf, type Point, type Rect } from "./geometry.ts";
import type { Label } from "./plan.ts";

/** A read line less sure than this is written only over the model's text, never alone: mostly ticks and arrows read as letters. */
const ALONE = 0.7;
/**
 * A label lies on a read line when they share more than `across` of the
 * narrower one's width and more than `down` of the shorter one's height.
 */
const ON = { across: 0.2, down: 0.4 } as const;
/** How far a label's letters reach down the board, in font sizes. */
const LINE = 1.3;
/**
 * The model often writes a line a row off from where it is in the photo.
 * A label that says a read line's words within this many line heights of
 * it, the taller of the two, is that line again.
 */
const NEAR = 1.5;
/** A label with this share of its width or more on lines that stand as read says nothing new. */
const MOSTLY = 0.5;
/**
 * The board's letters for a read line, as a share of its box's height:
 * what the model gives the same words on the same photos, at the middle.
 */
const LETTERS = 0.62;
/**
 * A read line's box reaches past its letters at each end by about this
 * much of its height: where the model starts the same words on the same
 * photos. Without it, two boxes side by side write their words as one.
 */
const INSET = 0.15;
/**
 * The share of a word's letters and digits the reader must be sure of for
 * the model's spelling to mend the rest: with fewer, any word as long fits.
 */
const ANCHORED = 0.5;
/**
 * The model's text stands in for a line the reader doubts only where the
 * two spell much the same: this share of the shorter one's letters and
 * digits. Less alike, the model wrote words of its own there. Measured on
 * eleven drawings of three whiteboard photos: any value from 0.5 to 0.65
 * scores within a tenth of a point of the best, and takes a sixth of the
 * made-up words and of the lost ones away, for an eighth more misspelt.
 */
const ALIKE = 0.55;
/**
 * A label of the model's with this many letters and digits or more is made
 * up where the reader found no writing at all. The reader misses a lone
 * letter or number (a Y in a box, the 18 of a dial), but not a word.
 */
const UNSEEN = 4;
/** Read lines start out black: the photo then says what colour their ink is. */
const BLACK = { color: "#000000", alpha: 1 } as const;

/** A read line as text for the board, with its place in the reading, the box its handwriting fills there and how sure the reader is of it. */
export type ReadText = { line: number; text: TextPrimitive; box: Rect; sureness: number };

/** A read line on the board whose words the model's text mended: its place in the reading, and its words now. */
export type Mend = { line: number; text: string };

/**
 * What becomes of a label the model writes. It stays; or it is left out, as
 * a read line says its words already (`read`), as the reader read other
 * letters there and will write those (`unlike`), or as the reader found no
 * writing there (`unseen`). One left out may still mend the lines it lies
 * on, where it spells a word the reader doubted a letter of.
 */
export type Verdict = { keep: true } | { keep: false; why: "read" | "unlike" | "unseen"; mended: Mend[] };

export type Words = {
    /** Where the letters of each line the reader would write itself are, on the board: the photo's ink there is writing. */
    letters: () => Quad[];
    /** The lines the reader is sure of, to write once the drawing's backdrop is down; none the second time. */
    sure: () => ReadText[];
    /** The lines it doubts but that will be written all the same, by the model or at the end: their handwriting is where they are. */
    doubted: () => ReadText[];
    judge: (label: Label) => Verdict;
    /** The lines still unwritten when the drawing ends that the model wrote nothing on. */
    rest: () => ReadText[];
};

type Line = ReadText & {
    state: "waiting" | "written" | "replaced";
    /** Where in the line's words the letters the reader doubts are; a mended word's are doubted no more. */
    doubts: readonly number[];
};

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

const liesOn = (a: Rect, b: Rect) =>
    overlap(a.x, a.x + a.width, b.x, b.x + b.width) > ON.across * Math.min(a.width, b.width) &&
    overlap(a.y, a.y + a.height, b.y, b.y + b.height) > ON.down * Math.min(a.height, b.height);

const isNear = (a: Rect, b: Rect) => {
    const reach = NEAR * Math.max(a.height, b.height);
    return overlap(a.x, a.x + a.width, b.x, b.x + b.width) > -reach && overlap(a.y, a.y + a.height, b.y, b.y + b.height) > -reach;
};

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether every word of `label` is among the words of `line`: the same line, or a piece of it. */
const repeats = (label: string, line: string): boolean => {
    const [said, known] = [wordsIn(label), new Set(wordsIn(line))];
    return said.length > 0 && said.every((word) => known.has(word));
};

const isLetter = (letter: string) => /[\p{L}\p{N}]/u.test(letter);

const lettersOf = (text: string) => text.toLowerCase().split("").filter(isLetter);

/** The fewest letters to change, add or drop to turn `short` into some stretch of `long`. */
const editsWithin = (short: readonly string[], long: readonly string[]): number => {
    // A row for each letter of `short`: at `j`, the fewest edits for the letters so far against a stretch of `long` that ends there.
    const last = short.reduce<readonly number[]>(
        (above, letter, i) => long.reduce<number[]>((row, other, j) => [...row, Math.min(above[j + 1] + 1, row[j] + 1, above[j] + (letter === other ? 0 : 1))], [i + 1]),
        Array.from({ length: long.length + 1 }, () => 0)
    );
    return Math.min(...last);
};

/** Whether two texts spell much the same letters (see ALIKE): the shorter one against the stretch of the longer most like it. */
const readsLike = (a: string, b: string): boolean => {
    const [short, long] = [lettersOf(a), lettersOf(b)].toSorted((x, y) => x.length - y.length);
    return short.length > 0 && short.length - editsWithin(short, long) >= ALIKE * short.length;
};

/**
 * A read word as the model spelt it, if one of the words it `said` is that
 * word but for letters the reader doubted: as long, the same wherever the
 * reader was sure, and with a letter or digit where it differs. The reader
 * must be sure of ANCHORED of the word. Null when the model said no such
 * word, or more than one.
 */
const respelt = (word: string, doubted: (at: number) => boolean, said: readonly string[]): string | null => {
    const letters = word.split("").flatMap((letter, at) => (isLetter(letter) ? [at] : []));
    if (letters.filter((at) => !doubted(at)).length < ANCHORED * letters.length) return null;
    const fits = (other: string) =>
        other !== word && other.length === word.length && other.split("").every((letter, at) => letter === word[at] || (doubted(at) && isLetter(letter)));
    const spellings = new Set(said.filter(fits));
    return spellings.size === 1 ? [...spellings][0] : null;
};

/** A line's words with those the reader doubted a letter of respelt from `said` where it can be (see `respelt`), and the doubts left. */
const mendedBy = (text: string, doubts: readonly number[], said: readonly string[]): { text: string; doubts: readonly number[] } =>
    [...text.matchAll(/\S+/g)].reduce(
        (line, { 0: word, index: from }) => {
            const within = (at: number) => at >= from && at < from + word.length;
            if (!line.doubts.some(within)) return line;
            const now = respelt(word, (at) => line.doubts.includes(from + at), said);
            // As long as the word it stands in for, so the places after it hold.
            return now === null ? line : { text: line.text.slice(0, from) + now + line.text.slice(from + word.length), doubts: line.doubts.filter((at) => !within(at)) };
        },
        { text, doubts }
    );

/** How far a line's letters start from each end of its box, `wide` by `tall` (see INSET). */
const insetOf = (wide: number, tall: number) => Math.min(INSET * tall, wide / 4);

/** Where a line's letters are in its box: the box less its inset, all round. */
const lettersIn = (quad: Quad): Quad => {
    const { corners, wide, tall } = levelled(quad);
    const [across, down] = [insetOf(wide, tall) / wide, INSET];
    const [a, b, c, d] = corners;
    const at = (u: number, v: number): Point => [
        a[0] + (b[0] - a[0]) * u * (1 - v) + (c[0] - d[0]) * u * v + (d[0] - a[0]) * v,
        a[1] + (b[1] - a[1]) * u * (1 - v) + (c[1] - d[1]) * u * v + (d[1] - a[1]) * v,
    ];
    return [at(across, down), at(1 - across, down), at(1 - across, 1 - down), at(across, 1 - down)];
};

/** A read line as the text the picture would write there: on the line's own slant, along its box less the box's inset. */
const textOf = (line: ReadLine, quad: Quad): TextPrimitive => {
    const { corners, wide, tall } = levelled(quad);
    const [origin, right, , down] = corners;
    const [dx, dy] = [(right[0] - origin[0]) / wide, (right[1] - origin[1]) / wide];
    const fontSize = LETTERS * tall;
    const inset = insetOf(wide, tall);
    // The baseline starts under the middle of the box's left side (see `planText`, which goes the other way).
    return {
        kind: "text",
        x: (origin[0] + down[0]) / 2 + dx * inset - dy * 0.35 * fontSize,
        y: (origin[1] + down[1]) / 2 + dy * inset + dx * 0.35 * fontSize,
        text: line.text,
        fontSize,
        paint: BLACK,
        anchor: "start",
        bold: false,
        textLength: wide - 2 * inset,
        letterSpacing: 0,
        angle: Math.atan2(dy, dx),
    };
};

/** The words of `reading` for a drawing on `drawing`, which the picture fills. */
export const createWords = (reading: Reading, drawing: Rect): Words => {
    const toBoard = ([x, y]: Point): Point => [
        drawing.x + (x / reading.picture.width) * drawing.width,
        drawing.y + (y / reading.picture.height) * drawing.height,
    ];
    const quads = reading.lines.map(({ quad: [a, b, c, d] }): Quad => [toBoard(a), toBoard(b), toBoard(c), toBoard(d)]);
    const lines = reading.lines.map(
        (line, at): Line => ({ line: at, text: textOf(line, quads[at]), sureness: line.sureness, box: boundsOf(quads[at])!, state: "waiting", doubts: line.doubts })
    );
    /** Every place the reader found writing, read or not. */
    const seen = [...lines.map((line) => line.box), ...reading.unread.flatMap((quad) => boundsOf(quad.map(toBoard)) ?? [])];
    const isSeen = (box: Rect) => seen.some((other) => overlap(box.x, box.x + box.width, other.x, other.x + other.width) > 0 && overlap(box.y, box.y + box.height, other.y, other.y + other.height) > 0);
    const readText = ({ line, text, box, sureness }: Line): ReadText => ({ line, text, box, sureness });
    /** Marks the waiting lines that pass as written and hands them over. */
    const write = (passes: (line: Line) => boolean): ReadText[] => {
        const ready = lines.filter((line) => line.state === "waiting" && passes(line));
        for (const line of ready) line.state = "written";
        return ready.map(readText);
    };
    /** A line stands as read once it is on the board, or will be for sure. */
    const stands = (line: Line) => line.state === "written" || line.sureness >= SURE;
    /** The lines of `on` already on the board that a label left out there mends, each with its new words. */
    const mend = (on: readonly Line[], label: Label): Mend[] => {
        const said = label.text.split(/\s+/).filter(Boolean);
        return on.flatMap((line) => {
            if (line.state !== "written" || line.doubts.length === 0) return [];
            const { text, doubts } = mendedBy(line.text.text, line.doubts, said);
            if (text === line.text.text) return [];
            line.text = { ...line.text, text };
            line.doubts = doubts;
            return [{ line: line.line, text }];
        });
    };
    const judge = (label: Label): Verdict => {
        const box = { x: label.x, y: label.y, width: label.width, height: LINE * label.fontSize };
        const on = lines.filter((line) => liesOn(box, line.box));
        const again = lines.filter((line) => !on.includes(line) && isNear(box, line.box) && repeats(label.text, line.text.text));
        const leftOut = (): Verdict => ({ keep: false, why: "read", mended: mend(on, label) });
        // Lines the reader is unsure of give way to the model's text, as long as they are not on the board yet.
        const open = [...on, ...again].filter((line) => !stands(line));
        if (on.length === 0 && again.length === 0) return lettersOf(label.text).length >= UNSEEN && !isSeen(box) ? { keep: false, why: "unseen", mended: [] } : { keep: true };
        if (open.length === 0) return leftOut();
        // A label on a doubted line and on one that stands is the standing one again if most of it lies there.
        const covered = on.filter(stands).reduce((sum, line) => sum + Math.max(0, overlap(box.x, box.x + box.width, line.box.x, line.box.x + line.box.width)), 0);
        if (again.some(stands) || covered >= MOSTLY * box.width) return leftOut();
        // Where the reader would write a line itself, the label must read like one of them: the lines stay for text that does, or for the end.
        const readerWrites = open.filter((line) => line.sureness >= ALONE);
        const saysOne = readerWrites.some((line) => again.includes(line) || readsLike(label.text, line.text.text));
        if (readerWrites.length > 0 && !saysOne) return { keep: false, why: "unlike", mended: [] };
        for (const line of open) line.state = "replaced";
        return { keep: true };
    };
    return {
        letters: () => quads.filter((_, at) => lines[at].sureness >= ALONE).map(lettersIn),
        sure: () => write((line) => line.sureness >= SURE),
        doubted: () => lines.filter((line) => line.state === "waiting" && line.sureness >= ALONE && line.sureness < SURE).map(readText),
        judge,
        rest: () => write((line) => line.sureness >= ALONE),
    };
};
