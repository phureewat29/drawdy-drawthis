/**
 * The word reader seldom skips or makes up a word; the picture model is
 * fluent but does both. So a line the reader is sure of wins over the model's
 * text, which stands only where the reader doubts and it spells much the same.
 */

import type { Quad } from "../read/lines.ts";
import { SURE, type Reading, type ReadLine } from "../read/reading.ts";
import { levelled } from "../read/strips.ts";
import type { TextPrimitive } from "../svg/scene.ts";
import { boundsOf, type Point, type Rect } from "./geometry.ts";
import type { Label } from "./plan.ts";

/** A read line less sure than this is written only over the model's text, never alone: mostly ticks and arrows read as letters. */
const ALONE = 0.7;
const ON = { across: 0.2, down: 0.4 } as const;
const LINE = 1.3;
/** The model often writes a line a row off from the photo's: a label within this many line heights that repeats a read line's words is that line again. */
const NEAR = 1.5;
/** A label with this share of its width or more on lines that stand as read says nothing new. */
const MOSTLY = 0.5;
/** Font size as a share of a read line's box height: the middle of what the model gives the same words on the same photos. */
const LETTERS = 0.62;
/** How far a read line's box reaches past its letters, in box heights, as the model writes the same words; without it, boxes side by side write as one. */
const INSET = 0.15;
/** Share of a word's letters the reader must be sure of for the model's spelling to mend the rest: with fewer, any word as long fits. */
const ANCHORED = 0.5;
/**
 * Share of the shorter text's letters that must match for the model's text to
 * stand in for a doubted line. On eleven drawings of three whiteboard photos,
 * 0.5 to 0.65 all score within a tenth of a point of the best.
 */
const ALIKE = 0.55;
/** A label of this many letters or digits where the reader found no writing is made up: the reader misses a lone letter or number (a Y in a box), not a word. */
const UNSEEN = 4;
/** Black until the photo says what colour the line's ink is. */
const BLACK = { color: "#000000", alpha: 1 } as const;

/** A read line as board text; `box` is where its handwriting is on the board. */
export type ReadText = { line: number; text: TextPrimitive; box: Rect; sureness: number };

/** A read line's new words, by its place in the reading. */
export type Mend = { line: number; text: string };

/** A label is left out as it repeats a read line (`read`), differs from one the reader will write (`unlike`), or lies where it found no writing (`unseen`). */
export type Verdict = { keep: true } | { keep: false; why: "read" | "unlike" | "unseen"; mended: Mend[] };

export type Words = {
    /** The letters of each line the reader would write itself, on the board: the photo's ink there is writing. */
    letters: () => Quad[];
    /** The lines the reader is sure of, to write once the drawing's backdrop is down; empty on later calls. */
    sure: () => ReadText[];
    /** The doubted lines that will be written all the same, by the model or at the end. */
    doubted: () => ReadText[];
    judge: (label: Label) => Verdict;
    /** The lines still unwritten when the drawing ends that the model wrote nothing on. */
    rest: () => ReadText[];
};

type Line = ReadText & { state: "waiting" | "written" | "replaced"; doubts: readonly number[] };

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

const liesOn = (a: Rect, b: Rect) =>
    overlap(a.x, a.x + a.width, b.x, b.x + b.width) > ON.across * Math.min(a.width, b.width) &&
    overlap(a.y, a.y + a.height, b.y, b.y + b.height) > ON.down * Math.min(a.height, b.height);

const isNear = (a: Rect, b: Rect) => {
    const reach = NEAR * Math.max(a.height, b.height);
    return overlap(a.x, a.x + a.width, b.x, b.x + b.width) > -reach && overlap(a.y, a.y + a.height, b.y, b.y + b.height) > -reach;
};

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const repeats = (label: string, line: string): boolean => {
    const [said, known] = [wordsIn(label), new Set(wordsIn(line))];
    return said.length > 0 && said.every((word) => known.has(word));
};

const isLetter = (letter: string) => /[\p{L}\p{N}]/u.test(letter);

const lettersOf = (text: string) => text.toLowerCase().split("").filter(isLetter);

/** The fewest letters to change, add or drop to turn `short` into some stretch of `long`: row `j` holds the cost of a stretch ending there. */
const editsWithin = (short: readonly string[], long: readonly string[]): number => {
    const last = short.reduce<readonly number[]>(
        (above, letter, i) => long.reduce<number[]>((row, other, j) => [...row, Math.min(above[j + 1] + 1, row[j] + 1, above[j] + (letter === other ? 0 : 1))], [i + 1]),
        Array.from({ length: long.length + 1 }, () => 0)
    );
    return Math.min(...last);
};

const readsLike = (a: string, b: string): boolean => {
    const [short, long] = [lettersOf(a), lettersOf(b)].toSorted((x, y) => x.length - y.length);
    return short.length > 0 && short.length - editsWithin(short, long) >= ALIKE * short.length;
};

/** The one word of `said` that is `word` but for letters the reader doubted; null when there is none, or more than one. */
const respelt = (word: string, doubted: (at: number) => boolean, said: readonly string[]): string | null => {
    const letters = word.split("").flatMap((letter, at) => (isLetter(letter) ? [at] : []));
    if (letters.filter((at) => !doubted(at)).length < ANCHORED * letters.length) return null;
    const fits = (other: string) =>
        other !== word && other.length === word.length && other.split("").every((letter, at) => letter === word[at] || (doubted(at) && isLetter(letter)));
    const spellings = new Set(said.filter(fits));
    return spellings.size === 1 ? [...spellings][0] : null;
};

const mendedBy = (text: string, doubts: readonly number[], said: readonly string[]): { text: string; doubts: readonly number[] } =>
    [...text.matchAll(/\S+/g)].reduce(
        (line, { 0: word, index: from }) => {
            const within = (at: number) => at >= from && at < from + word.length;
            if (!line.doubts.some(within)) return line;
            const now = respelt(word, (at) => line.doubts.includes(from + at), said);
            // `respelt` keeps the word's length, so the doubts after it keep their places.
            return now === null ? line : { text: line.text.slice(0, from) + now + line.text.slice(from + word.length), doubts: line.doubts.filter((at) => !within(at)) };
        },
        { text, doubts }
    );

const insetOf = (wide: number, tall: number) => Math.min(INSET * tall, wide / 4);

/** A read line's box shrunk by its inset on every side. */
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

const textOf = (line: ReadLine, quad: Quad): TextPrimitive => {
    const { corners, wide, tall } = levelled(quad);
    const [origin, right, , down] = corners;
    const [dx, dy] = [(right[0] - origin[0]) / wide, (right[1] - origin[1]) / wide];
    const fontSize = LETTERS * tall;
    const inset = insetOf(wide, tall);
    // The baseline starts under the middle of the box's left side: the inverse of `planText`.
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

export const createWords = (reading: Reading, drawing: Rect): Words => {
    const toBoard = ([x, y]: Point): Point => [
        drawing.x + (x / reading.picture.width) * drawing.width,
        drawing.y + (y / reading.picture.height) * drawing.height,
    ];
    const quads = reading.lines.map(({ quad: [a, b, c, d] }): Quad => [toBoard(a), toBoard(b), toBoard(c), toBoard(d)]);
    const lines = reading.lines.map(
        (line, at): Line => ({ line: at, text: textOf(line, quads[at]), sureness: line.sureness, box: boundsOf(quads[at])!, state: "waiting", doubts: line.doubts })
    );
    const seen = [...lines.map((line) => line.box), ...reading.unread.flatMap((quad) => boundsOf(quad.map(toBoard)) ?? [])];
    const isSeen = (box: Rect) => seen.some((other) => overlap(box.x, box.x + box.width, other.x, other.x + other.width) > 0 && overlap(box.y, box.y + box.height, other.y, other.y + other.height) > 0);
    const readText = ({ line, text, box, sureness }: Line): ReadText => ({ line, text, box, sureness });
    const write = (passes: (line: Line) => boolean): ReadText[] => {
        const ready = lines.filter((line) => line.state === "waiting" && passes(line));
        for (const line of ready) line.state = "written";
        return ready.map(readText);
    };
    const stands = (line: Line) => line.state === "written" || line.sureness >= SURE;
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
        const open = [...on, ...again].filter((line) => !stands(line));
        if (on.length === 0 && again.length === 0) return lettersOf(label.text).length >= UNSEEN && !isSeen(box) ? { keep: false, why: "unseen", mended: [] } : { keep: true };
        if (open.length === 0) return leftOut();
        const covered = on.filter(stands).reduce((sum, line) => sum + Math.max(0, overlap(box.x, box.x + box.width, line.box.x, line.box.x + line.box.width)), 0);
        if (again.some(stands) || covered >= MOSTLY * box.width) return leftOut();
        // A line the reader would write itself yields only to a label that reads like it.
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
