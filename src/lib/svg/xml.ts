/**
 * A small, forgiving XML tokenizer for SVG that arrives a few tokens at a
 * time. `feed` returns the events that the new text completes and keeps any
 * unfinished tag, comment or text run for the next call, so a tag is never
 * reported twice or half-read.
 */

/** Tags carry where they sit in all the text fed so far: `at` is their "<", `end` just past their ">". */
export type XmlEvent =
    | { kind: "open"; name: string; attrs: Record<string, string>; selfClosing: boolean; raw: string; at: number; end: number }
    | { kind: "close"; name: string; at: number; end: number }
    | { kind: "text"; text: string };

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export const decodeEntities = (text: string): string =>
    text.includes("&")
        ? text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, body: string) => {
              if (body[0] !== "#") return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
              const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
              return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
          })
        : text;

const ATTRIBUTE = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;

export const parseAttributes = (source: string): Record<string, string> => {
    const attrs: Record<string, string> = {};
    for (const m of source.matchAll(ATTRIBUTE)) {
        attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
    }
    return attrs;
};

/**
 * Where the tag starting at `start` (a "<") ends, honouring quoted values;
 * -1 if not yet. Models sometimes write a stray quote (`maskurl(#a)">`), so
 * a quote opens a value only right after `=`, and a value that runs into a
 * `<` (never valid inside one) is taken back: its quote is ignored and the
 * scan resumes after it.
 */
const tagEnd = (text: string, start: number): number => {
    let quote = "";
    let quoteAt = -1;
    let ignored = -1;
    let previous = "";
    for (let i = start + 1; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === quote) {
                quote = "";
                previous = ch;
            } else if (ch === "<") {
                quote = "";
                ignored = quoteAt;
                i = quoteAt;
                previous = "";
            }
        } else if ((ch === '"' || ch === "'") && previous === "=" && i !== ignored) {
            quote = ch;
            quoteAt = i;
        } else if (ch === ">") {
            return i;
        } else if (!/\s/.test(ch)) {
            previous = ch;
        }
    }
    return -1;
};

export type XmlTokenizer = {
    feed: (chunk: string) => XmlEvent[];
    /** Text held back because it may still be the start of something. */
    pending: () => string;
};

export const createXmlTokenizer = (): XmlTokenizer => {
    let buffer = "";
    /** Characters fed before `buffer` starts. */
    let offset = 0;

    const feed = (chunk: string): XmlEvent[] => {
        buffer += chunk;
        // Every event ends at a "<" or a ">": without one, nothing new can end, so a long tag is not scanned again.
        if (!chunk.includes("<") && !chunk.includes(">")) return [];
        const events: XmlEvent[] = [];
        let i = 0;
        const consumeUntil = (marker: string, from: number): number => {
            const end = buffer.indexOf(marker, from);
            return end < 0 ? -1 : end + marker.length;
        };
        while (i < buffer.length) {
            if (buffer[i] !== "<") {
                const next = buffer.indexOf("<", i);
                // Text runs end at the next tag; until then more may follow.
                if (next < 0) break;
                events.push({ kind: "text", text: decodeEntities(buffer.slice(i, next)) });
                i = next;
                continue;
            }
            if (buffer.startsWith("<!--", i)) {
                const end = consumeUntil("-->", i + 4);
                if (end < 0) break;
                i = end;
                continue;
            }
            if (buffer.startsWith("<![CDATA[", i)) {
                const end = consumeUntil("]]>", i + 9);
                if (end < 0) break;
                events.push({ kind: "text", text: buffer.slice(i + 9, end - 3) });
                i = end;
                continue;
            }
            // A lone "<" at the end could still become any of the above.
            if (buffer.length - i < 9 && ("<!--".startsWith(buffer.slice(i)) || "<![CDATA[".startsWith(buffer.slice(i)))) {
                break;
            }
            if (buffer[i + 1] === "?" || buffer[i + 1] === "!") {
                const end = tagEnd(buffer, i);
                if (end < 0) break;
                i = end + 1;
                continue;
            }
            const end = tagEnd(buffer, i);
            if (end < 0) break;
            const raw = buffer.slice(i, end + 1);
            if (raw[1] === "/") {
                events.push({ kind: "close", name: raw.slice(2, -1).trim(), at: offset + i, end: offset + end + 1 });
            } else {
                const body = raw.slice(1, -1);
                const selfClosing = body.trimEnd().endsWith("/");
                const inner = selfClosing ? body.trimEnd().slice(0, -1) : body;
                const nameMatch = /^\s*([^\s/>]+)/.exec(inner);
                if (nameMatch) {
                    events.push({
                        kind: "open",
                        name: nameMatch[1],
                        attrs: parseAttributes(inner.slice(nameMatch[0].length)),
                        selfClosing,
                        raw,
                        at: offset + i,
                        end: offset + end + 1,
                    });
                }
            }
            i = end + 1;
        }
        offset += i;
        buffer = buffer.slice(i);
        return events;
    };

    return { feed, pending: () => buffer };
};
