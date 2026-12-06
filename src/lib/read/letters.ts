/**
 * What a line says. The recogniser steps along a line's strip and, at each
 * step, names the letter it sees there or a blank; a letter held over
 * several steps is one letter.
 */

/** The recogniser's answer for one line: at each step along it, the letter it picked and how likely it held that letter, from 0 to 1. */
export type Steps = { letters: readonly number[]; likelihoods: readonly number[] };

export type Spelling = {
    text: string;
    /** How likely the recogniser held its letters on average, from 0 to 1; 0 for no letters. */
    sureness: number;
    /** Where in `text` the letters it doubted are (see DOUBTED). */
    doubts: readonly number[];
    /** How far along the line each letter of `text` was read, from 0 at the line's start to 1 at its end. */
    places: readonly number[];
};

/** In the recogniser's settings file, the list of its letters starts after this line, one `  - x` to a line. */
const LIST = "  character_dict:";
const ENTRY = "  - ";
/** The recogniser's first letter is its blank: nothing here, or the gap between two of a letter. */
const BLANK = 0;
/**
 * A letter the recogniser held less likely than this is one it doubts. On
 * three whiteboard photos, in lines it was sure of as a whole, two in three
 * of the words it got wrong had such a letter, and one in four of those it
 * got right.
 */
const DOUBTED = 0.9;

/** One entry of the list as written (YAML): bare, or in single quotes with a quote doubled. */
const letterOf = (entry: string): string =>
    entry.length >= 2 && entry.startsWith("'") && entry.endsWith("'") ? entry.slice(1, -1).replaceAll("''", "'") : entry;

/**
 * The letters the recogniser picks from, by number, read from its settings
 * file: the blank, then the file's list, then the space.
 */
export const lettersOf = (settings: string): string[] => {
    const lines = settings.split(/\r?\n/);
    const start = lines.indexOf(LIST) + 1;
    const end = lines.findIndex((line, i) => i >= start && !line.startsWith(ENTRY));
    const listed = start === 0 ? [] : lines.slice(start, end === -1 ? lines.length : end);
    return ["", ...listed.map((line) => letterOf(line.slice(ENTRY.length))), " "];
};

/**
 * The words `steps` spell with `letters`. The line fills the first `reach`
 * of the steps: the rest is the padding of a line read beside wider ones.
 */
export const spell = ({ letters: picked, likelihoods }: Steps, letters: readonly string[], reach: number): Spelling => {
    const kept = picked.flatMap((letter, i) => (letter === BLANK || letter === picked[i - 1] ? [] : [i]));
    const read = kept.map((i) => letters[picked[i]] ?? "");
    const sureness = kept.length === 0 ? 0 : kept.reduce((sum, i) => sum + likelihoods[i], 0) / kept.length;
    const doubts = kept.flatMap((i, n) => (likelihoods[i] < DOUBTED ? [read.slice(0, n).join("").length] : []));
    // A place for each character of the text, at the middle of the step that read it.
    const places = kept.flatMap((i, n) => read[n].split("").map(() => (i + 0.5) / reach));
    return { text: read.join(""), sureness, doubts, places };
};
