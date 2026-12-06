/**
 * Draws SVG files the way Draw This! would, offline: streams each file through
 * the sketcher in random chunks, then renders the original and the drawing
 * side by side as one PNG, and prints stroke counts.
 *
 * Usage: node scripts/render.ts <out-dir> <file.svg>... [--theme dark|light] [--aspect 1.5] [--photo source.jpg] [--reading reading.json] [--font Handwriting.ttf]
 *
 * `--aspect` is the source picture's width over its height (default 1, or
 * the photo's). The model often draws a wide or tall picture on a square
 * canvas; with the aspect given, the frame takes the picture's shape and
 * the bars are cut, as on the board.
 *
 * `--photo` takes the picture the SVG was drawn from (PNG or JPEG). Pens
 * then take their colours from its ink, sampled exactly as the extension
 * samples it, and the preview shows the photo in place of the SVG.
 *
 * `--reading` takes the photo's words as the word reader read them: the
 * `reading` a drawing keeps as `debug/reading` (see driver/run.ts). The
 * drawing then combines them with the SVG's text, as on the board.
 *
 * `--font` takes Drawdy's handwriting font file, so labels show at the
 * widths they take on the board; without it they use Comic Sans.
 */

import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BOARD_COLOR } from "../src/lib/draw/color.ts";
import { PHOTO_SIDE, type Photo } from "../src/lib/draw/photo.ts";
import { ADAPTIVE_INK, type Label, type Stroke } from "../src/lib/draw/plan.ts";
import { createSketcher } from "../src/lib/draw/sketcher.ts";
import { parse } from "../src/lib/guard.ts";
import { reading as readingShape } from "../src/lib/read/reading.ts";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args.splice(at, 2)[1] : fallback;
};
const theme = flag("theme", "dark");
const aspectFlag = Number(flag("aspect", ""));
const photoFile = flag("photo", "");
const readingFile = flag("reading", "");
const font = flag("font", "");
const [outDir, ...files] = args;
if (!outDir || files.length === 0) {
    console.error("usage: node scripts/render.ts <out-dir> <file.svg>... [--theme dark|light] [--aspect 1.5] [--photo source.jpg] [--reading reading.json] [--font Handwriting.ttf]");
    process.exit(1);
}
mkdirSync(outDir, { recursive: true });

/**
 * The photo as the driver reads it: at most PHOTO_SIDE on its long side,
 * flattened onto white. Node has no canvas, so resvg decodes it from an
 * SVG that shows just the image.
 */
const loadPhoto = (file: string) => {
    const bytes = readFileSync(file);
    const mime = /\.png$/i.test(file) ? "image/png" : "image/jpeg";
    const href = `data:${mime};base64,${bytes.toString("base64")}`;
    // With no size of its own, the SVG takes the image's.
    const natural = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${href}"/></svg>`);
    const [w, h] = [natural.width, natural.height];
    const side = Math.max(1, Math.round(w * Math.min(1, PHOTO_SIDE / Math.max(w, h))));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" href="${href}"/></svg>`;
    const image = new Resvg(svg, { background: "white", fitTo: { mode: "width", value: side } }).render();
    const photo: Photo = { width: image.width, height: image.height, data: image.pixels };
    return { href, aspect: w / h, photo };
};
const source = photoFile ? loadPhoto(photoFile) : null;
const aspect = aspectFlag || source?.aspect || 1;
const reading = readingFile ? parse(readingShape, JSON.parse(readFileSync(readingFile, "utf8"))) : null;
if (readingFile && !reading) {
    console.error(`${readingFile} holds no reading`);
    process.exit(1);
}

const FRAME = { x: 0, y: 0, width: aspect >= 1 ? 600 : 600 * aspect, height: aspect >= 1 ? 600 / aspect : 600 };
const BOARD = BOARD_COLOR[theme === "light" ? "light" : "dark"];
const INK = theme === "dark" ? "#ececef" : "#2a2a2e";

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const pointList = (points: readonly (readonly [number, number])[]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
/** An arrowhead as Drawdy draws one: two barbs 30° off the line, 30% of its length long, 12 at most. */
const arrowHead = (points: readonly (readonly [number, number])[]) => {
    const [from, to] = [points[points.length - 2], points[points.length - 1]];
    const length = Math.hypot(to[0] - points[0][0], to[1] - points[0][1]);
    const size = Math.min(12, Math.max(2, 0.3 * length));
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    const barb = (turn: number): [number, number] => [to[0] - size * Math.cos(angle + turn), to[1] - size * Math.sin(angle + turn)];
    return [barb(-Math.PI / 6), to, barb(Math.PI / 6)];
};
const strokeSvg = (s: Stroke) => {
    const color = s.color === ADAPTIVE_INK ? INK : s.color;
    const dash = s.dash === "dashed" ? ` stroke-dasharray="${s.width * 4} ${s.width * 3}"` : s.dash === "dotted" ? ` stroke-dasharray="0.1 ${s.width * 2}"` : "";
    const pen = `fill="none" stroke="${color}" stroke-width="${s.width.toFixed(2)}" stroke-opacity="${s.opacity.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"${dash}`;
    const form = s.form;
    if (form?.kind === "box") {
        const b = form.bounds;
        return `<rect x="${b.x.toFixed(1)}" y="${b.y.toFixed(1)}" width="${b.width.toFixed(1)}" height="${b.height.toFixed(1)}" rx="${form.radius.toFixed(1)}" ${pen}/>`;
    }
    if (form?.kind === "ellipse") {
        const b = form.bounds;
        return `<ellipse cx="${(b.x + b.width / 2).toFixed(1)}" cy="${(b.y + b.height / 2).toFixed(1)}" rx="${(b.width / 2).toFixed(1)}" ry="${(b.height / 2).toFixed(1)}" ${pen}/>`;
    }
    if (form?.kind === "arrow") return `<polyline points="${pointList(form.points)}" ${pen}/><polyline points="${pointList(arrowHead(form.points))}" ${pen}/>`;
    return `<polyline points="${pointList(s.points)}" ${pen}/>`;
};

const labelSvg = (l: Label) => {
    const color = l.color === ADAPTIVE_INK ? INK : l.color;
    const anchor = l.align === "center" ? "middle" : l.align === "right" ? "end" : "start";
    const x = l.align === "center" ? l.x + l.width / 2 : l.align === "right" ? l.x + l.width : l.x;
    return `<text x="${x.toFixed(1)}" y="${(l.y + l.fontSize * 0.9).toFixed(1)}" font-size="${l.fontSize.toFixed(1)}" font-family="Handwriting, Comic Sans MS, sans-serif" fill="${color}" fill-opacity="${l.opacity}" text-anchor="${anchor}">${escape(l.text)}</text>`;
};

/** Feeds text in random 1..40 character chunks, like streamed tokens. */
const streamed = (text: string) => {
    const sketcher = createSketcher({ frame: FRAME, theme: theme === "light" ? "light" : "dark", photo: source?.photo, reading });
    const strokes: Stroke[] = [];
    const labels: Label[] = [];
    /** Each mended read line's words as they stand, by the line's place in the reading. */
    const mended = new Map<number, string>();
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const started = performance.now();
    for (let i = 0; i < text.length; ) {
        const n = 1 + Math.floor(rand() * 40);
        const plan = sketcher.feed(text.slice(i, i + n));
        strokes.push(...plan.strokes);
        labels.push(...plan.labels);
        for (const { line, text } of plan.mended) mended.set(line, text);
        i += n;
        if (sketcher.rut()) break;
    }
    // Once the SVG ends, shapes held to see whether a label lands on them are drawn and the read lines left go on, as the driver does.
    const rest = sketcher.finish();
    strokes.push(...rest.strokes);
    labels.push(...rest.labels);
    // A mended line shows its new words, as the driver rewrites it on the board.
    const asMended = labels.map((label) => (label.read === undefined ? label : { ...label, text: mended.get(label.read) ?? label.text }));
    return { strokes, labels: asMended, ms: performance.now() - started, elements: sketcher.elements(), drawing: sketcher.drawing(), rut: sketcher.rut() };
};

for (const file of files) {
    const text = readFileSync(file, "utf8");
    const panels: string[] = [];
    const counts: string[] = [];
    if (source) {
        // The photo it was drawn from, filling the frame as on the board.
        panels.push(`<image x="0" y="0" width="${FRAME.width}" height="${FRAME.height}" href="${source.href}" preserveAspectRatio="none"/>`);
    } else {
        // The original, fitted into the same frame for comparison.
        const original = Buffer.from(text).toString("base64");
        // With an aspect, a square canvas loses its bars, as on the board.
        const fit = aspect === 1 ? "meet" : "slice";
        panels.push(`<image x="0" y="0" width="${FRAME.width}" height="${FRAME.height}" href="data:image/svg+xml;base64,${original}" preserveAspectRatio="xMidYMid ${fit}"/>`);
    }
    const r = streamed(text);
    const points = r.strokes.reduce((s, st) => s + st.points.length, 0);
    const forms = (["box", "ellipse", "arrow"] as const).map((kind) => `${r.strokes.filter((st) => st.form?.kind === kind).length} ${kind}`).join(" ");
    counts.push(`${r.strokes.length} strokes (${forms}), ${points} pts, ${r.labels.length} labels, ${r.ms.toFixed(0)} ms${r.rut ? ` (${r.rut.kind.toUpperCase()} at ${r.rut.at})` : ""}`);
    panels.push(`<g transform="translate(620 0)">${r.strokes.map(strokeSvg).join("")}${r.labels.map(labelSvg).join("")}</g>`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * 620 - 20}" height="600"><rect x="620" width="600" height="600" fill="${BOARD}"/>${panels.join("")}</svg>`;
    const name = basename(file, ".svg");
    writeFileSync(join(outDir, `${name}.preview.svg`), svg);
    const png = new Resvg(svg, { fitTo: { mode: "width", value: 2440 }, font: { loadSystemFonts: true, fontFiles: font ? [font] : [] } }).render().asPng();
    writeFileSync(join(outDir, `${name}.png`), png);
    console.log(`${name}\n  ${counts.join("\n  ")}`);
}
