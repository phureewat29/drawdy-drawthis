/** At each step along a line's strip the word reader names a letter or a blank; a letter held over several steps is one letter. */

/** At each step along a line, the number of the letter the reader picked and how likely it held it. */
export type Steps = { letters: readonly number[]; likelihoods: readonly number[] };

export type Spelling = {
    text: string;
    sureness: number;
    /** Where in `text` the letters it doubted are (see DOUBTED). */
    doubts: readonly number[];
    /** How far along the line each letter of `text` was read, from 0 at the line's start to 1 at its end. */
    places: readonly number[];
};

/** In the reader's settings file, the list of its letters follows this line, one `  - x` to a line. */
const LIST = "  character_dict:";
const ENTRY = "  - ";
/** The reader's first letter is its blank: nothing here, or the gap between two of a letter. */
const BLANK = 0;
/** In sure lines on three whiteboard photos, two in three of the words the reader got wrong had a letter held less likely than this, and one in four of those it got right. */
const DOUBTED = 0.9;

/** An entry as YAML writes it: bare, or in single quotes with a quote doubled. */
const letterOf = (entry: string): string =>
    entry.length >= 2 && entry.startsWith("'") && entry.endsWith("'") ? entry.slice(1, -1).replaceAll("''", "'") : entry;

/** The reader's letters by number: the blank, then its settings file's list, then the space. */
export const lettersOf = (settings: string): string[] => {
    const lines = settings.split(/\r?\n/);
    const start = lines.indexOf(LIST) + 1;
    const end = lines.findIndex((line, i) => i >= start && !line.startsWith(ENTRY));
    const listed = start === 0 ? [] : lines.slice(start, end === -1 ? lines.length : end);
    return ["", ...listed.map((line) => letterOf(line.slice(ENTRY.length))), " "];
};

/** The line fills the first `reach` of the steps: the rest is the padding of a line read beside wider ones. */
export const spell = ({ letters: picked, likelihoods }: Steps, letters: readonly string[], reach: number): Spelling => {
    const kept = picked.flatMap((letter, i) => (letter === BLANK || letter === picked[i - 1] ? [] : [i]));
    const read = kept.map((i) => letters[picked[i]] ?? "");
    const sureness = kept.length === 0 ? 0 : kept.reduce((sum, i) => sum + likelihoods[i], 0) / kept.length;
    const doubts = kept.flatMap((i, n) => (likelihoods[i] < DOUBTED ? [read.slice(0, n).join("").length] : []));
    const places = kept.flatMap((i, n) => read[n].split("").map(() => (i + 0.5) / reach));
    return { text: read.join(""), sureness, doubts, places };
};
