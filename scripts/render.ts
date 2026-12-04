/**
 * Draws SVG files the way Draw This! would, offline: streams each file through
 * the sketcher in random chunks, then renders the original and every style
 * side by side as one PNG, and prints stroke counts.
 *
 * Usage: node scripts/render.ts <out-dir> <file.svg>... [--theme dark|light] [--mode ink|true] [--aspect 1.5]
 *
 * `--aspect` is the source picture's width over its height (default 1). The
 * model often draws a wide or tall picture on a square canvas; with the
 * aspect given, the frame takes the picture's shape and the bars are cut,
 * as on the board.
 */

import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BOARD_COLOR } from "../src/lib/draw/color.ts";
import { ADAPTIVE_INK, type ColorMode, type DrawStyle, type Label, type Stroke } from "../src/lib/draw/plan.ts";
import { createSketcher } from "../src/lib/draw/sketcher.ts";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args.splice(at, 2)[1] : fallback;
};
const theme = flag("theme", "dark");
const mode = flag("mode", "ink") as ColorMode;
const aspect = Number(flag("aspect", "1")) || 1;
const [outDir, ...files] = args;
if (!outDir || files.length === 0) {
    console.error("usage: node scripts/render.ts <out-dir> <file.svg>... [--theme dark|light] [--mode ink|true] [--aspect 1.5]");
    process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const FRAME = { x: 0, y: 0, width: aspect >= 1 ? 600 : 600 * aspect, height: aspect >= 1 ? 600 / aspect : 600 };
const STYLES: DrawStyle[] = ["sketch", "hatch", "paint"];
const BOARD = BOARD_COLOR[theme === "light" ? "light" : "dark"];
const INK = theme === "dark" ? "#ececef" : "#2a2a2e";

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const strokeSvg = (s: Stroke) => {
    const color = s.color === ADAPTIVE_INK ? INK : s.color;
    const dash = s.dash === "dashed" ? ` stroke-dasharray="${s.width * 4} ${s.width * 3}"` : s.dash === "dotted" ? ` stroke-dasharray="0.1 ${s.width * 2}"` : "";
    return `<polyline points="${s.points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}" fill="none" stroke="${color}" stroke-width="${s.width.toFixed(2)}" stroke-opacity="${s.opacity.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
};

const labelSvg = (l: Label) => {
    const color = l.color === ADAPTIVE_INK ? INK : l.color;
    const anchor = l.align === "center" ? "middle" : l.align === "right" ? "end" : "start";
    const x = l.align === "center" ? l.x + l.width / 2 : l.align === "right" ? l.x + l.width : l.x;
    return `<text x="${x.toFixed(1)}" y="${(l.y + l.fontSize * 0.9).toFixed(1)}" font-size="${l.fontSize.toFixed(1)}" font-family="Comic Sans MS, sans-serif" fill="${color}" fill-opacity="${l.opacity}" text-anchor="${anchor}">${escape(l.text)}</text>`;
};

/** Feeds text in random 1..40 character chunks, like streamed tokens. */
const streamed = (text: string, style: DrawStyle) => {
    const sketcher = createSketcher({ frame: FRAME, style, colorMode: mode, theme: theme === "light" ? "light" : "dark" });
    const strokes: Stroke[] = [];
    const labels: Label[] = [];
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const started = performance.now();
    for (let i = 0; i < text.length; ) {
        const n = 1 + Math.floor(rand() * 40);
        const plan = sketcher.feed(text.slice(i, i + n));
        strokes.push(...plan.strokes);
        labels.push(...plan.labels);
        i += n;
        if (sketcher.repeating()) break;
    }
    return { strokes, labels, ms: performance.now() - started, elements: sketcher.elements(), drawing: sketcher.drawing(), repeating: sketcher.repeating() };
};

for (const file of files) {
    const source = readFileSync(file, "utf8");
    const panels: string[] = [];
    const counts: string[] = [];
    // The original, fitted into the same frame for comparison.
    const original = Buffer.from(source).toString("base64");
    // With an aspect, a square canvas loses its bars, as on the board.
    const fit = aspect === 1 ? "meet" : "slice";
    panels.push(`<image x="0" y="0" width="${FRAME.width}" height="${FRAME.height}" href="data:image/svg+xml;base64,${original}" preserveAspectRatio="xMidYMid ${fit}"/>`);
    STYLES.forEach((style, i) => {
        const r = streamed(source, style);
        const points = r.strokes.reduce((s, st) => s + st.points.length, 0);
        counts.push(`${style}: ${r.strokes.length} strokes, ${points} pts, ${r.labels.length} labels, ${r.ms.toFixed(0)} ms${r.repeating ? " (REPEATING)" : ""}`);
        panels.push(`<g transform="translate(${(i + 1) * 620} 0)">${r.strokes.map(strokeSvg).join("")}${r.labels.map(labelSvg).join("")}</g>`);
    });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${4 * 620 - 20}" height="600"><rect x="620" width="${3 * 620 - 20}" height="600" fill="${BOARD}"/>${panels.join("")}</svg>`;
    const name = basename(file, ".svg");
    writeFileSync(join(outDir, `${name}.preview.svg`), svg);
    const png = new Resvg(svg, { fitTo: { mode: "width", value: 2480 }, font: { loadSystemFonts: true } }).render().asPng();
    writeFileSync(join(outDir, `${name}.png`), png);
    console.log(`${name}\n  ${counts.join("\n  ")}`);
}
