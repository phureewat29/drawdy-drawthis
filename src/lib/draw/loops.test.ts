import { describe, expect, it } from "@jest/globals";
import { createLoopGuard, resume } from "./loops.ts";

/** Streams `svg` through a fresh guard a few characters at a time, as the model writes, until it finds a rut. */
const watch = (svg: string, size = 7) => {
    const guard = createLoopGuard();
    let fed = 0;
    while (fed < svg.length && !guard.rut()) {
        guard.feed(svg.slice(fed, fed + size));
        fed = Math.min(fed + size, svg.length);
    }
    return { rut: guard.rut(), fed };
};

const OPEN = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">\n`;
const gradient = (id: string, from: string, to: string) =>
    `    <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">\n      <stop stop-color="${from}"/>\n      <stop offset="1" stop-color="${to}"/>\n    </linearGradient>\n`;

const note = (id: string, d: string) =>
    `    <g id="${id}" fill="none" stroke="#a64b91" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">\n      <path d="${d}"/>\n    </g>\n`;
/** How a dense whiteboard photo went wrong: one note defined in `<defs>` again and again under new ids, nothing ever drawn. */
const STUCK =
    OPEN +
    `  <defs>\n` +
    gradient("paper", "#e8e9e3", "#e6e8e1") +
    gradient("blueInk", "#365b91", "#4c659b") +
    gradient("greenInk", "#66b79b", "#439d87") +
    note("note", "M0 139V133Q0 130 4 130H7V139H1") +
    note("note2", "M0 139V133Q0 130 4 130H7V139H1") +
    note("note3", "M0 133Q4 129 7 133V139H0V133") +
    [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((i) => note(`note${i}`, "M0 133Q4 130 7 133V139H0V133")).join("");

describe("loop guard", () => {
    it("catches the model stuck in <defs>, and takes it out of there", () => {
        const { rut, fed } = watch(STUCK);
        expect(rut?.kind).toBe("repeat");
        // Caught at the 8th copy of the note, long before the 2½ minutes it once ran.
        expect(fed).toBeLessThan(STUCK.indexOf(`id="note11"`));
        const next = resume(STUCK, rut!);
        // One copy stays, the rest goes, and the model has to draw next.
        expect(next).toContain(`id="note3"`);
        expect(next).not.toContain(`id="note4"`);
        expect(next.endsWith(`    </g>\n  </defs>`)).toBe(true);
        expect(watch(next + `\n  <rect width="1024" height="1024" fill="url(#paper)"/>`).rut).toBeNull();
    });

    it("counts copies that differ only in their names", () => {
        const group = (i: number) => `<g id="part${i}" class="c${i}" stroke="red"><path d="M10 10L50 50"/></g>`;
        const svg = OPEN + Array.from({ length: 10 }, (_, i) => group(i)).join("\n");
        const { rut } = watch(svg);
        expect(rut?.kind).toBe("repeat");
        // Cut before the second group, not inside it.
        expect(svg.slice(rut!.at).startsWith(group(1))).toBe(true);
        expect(rut!.close).toBe("");
    });

    it("counts copies a hair apart", () => {
        const svg = OPEN + Array.from({ length: 10 }, (_, i) => `<path d="M100 ${200 + (i % 2)}L300 ${400 - (i % 2)}" stroke="#333"/>`).join("\n");
        expect(watch(svg).rut?.kind).toBe("repeat");
    });

    it("picks up after a loop with one copy kept, and the picture's own copies too", () => {
        const box = `<path d="M0 0H9V9Z" stroke="#333"/>`;
        const star = `<path d="M5 0 9 9 0 3Z" stroke="green"/>`;
        // Two boxes the picture has, a star, then the star over and over.
        const svg = `<svg>\n  ${box}\n  <text x="1" y="2">hi</text>\n  ${box}\n  ${star}\n` + `  ${star}\n`.repeat(9) + `  <pa`;
        const { rut } = watch(svg);
        const kept = resume(svg, rut!);
        expect(kept.split(star)).toHaveLength(2);
        expect(kept.split(box)).toHaveLength(3);
        expect(svg.slice(rut!.at).startsWith(star)).toBe(true);
    });

    it("catches a loop that takes many elements to come round", () => {
        const block = Array.from({ length: 12 }, (_, i) => `<path d="M${i * 40} 100Q${i * 40 + 20} 60 ${i * 40 + 30} 100" stroke="#123"/>`).join("\n");
        const svg = OPEN + Array(6).fill(block).join("\n");
        const { rut } = watch(svg);
        expect(rut?.kind).toBe("repeat");
        // Back to where the first copy of the block began.
        expect(rut!.at).toBe(OPEN.length + block.length + 1);
    });

    it("leaves alone what pictures repeat on purpose", () => {
        const checklist = Array.from({ length: 14 }, (_, i) => `<use href="#box" x="27" y="${130 + i * 50}"/><text x="60" y="${150 + i * 50}">Item ${i}</text>`);
        const table = Array.from({ length: 20 }, (_, i) => `<rect x="100" y="${300 + i * 24}" width="400" height="24" fill="none" stroke="#000"/>`);
        const placed = Array.from({ length: 12 }, (_, i) => `<g transform="translate(${i * 60} 900)"><circle r="10" fill="#e33"/><path d="M-5 0H5"/></g>`);
        const bars = Array.from({ length: 16 }, (_, i) => `<rect x="${600 + i * 20}" y="${800 - i * 7}" width="14" height="${i * 7}" fill="#4a7"/>`);
        const lines = Array.from({ length: 12 }, (_, i) => `<tspan x="40" dy="30">line ${i} of the notes</tspan>`);
        const svg =
            OPEN +
            `<defs><symbol id="box"><rect width="20" height="20" fill="none" stroke="#000"/></symbol></defs>\n` +
            [...checklist, ...table, ...placed, ...bars, `<text x="40" y="40">${lines.join("")}</text>`].join("\n") +
            `\n</svg>`;
        expect(watch(svg).rut).toBeNull();
    });

    it("notices writing that never gets drawn, and closes <defs> after its last whole child", () => {
        const hex = (n: number) => `#${(n % 4096).toString(16).padStart(3, "0")}`;
        const colours = Array.from({ length: 130 }, (_, i) => gradient(`g${i}`, hex(i * 37), hex(i * 53)));
        const svg = OPEN + `  <defs>\n` + colours.join("");
        const { rut, fed } = watch(svg);
        expect(rut?.kind).toBe("stall");
        expect(fed).toBeLessThan(OPEN.length + 16100);
        const next = resume(svg, rut!);
        expect(next.endsWith(`    </linearGradient>\n  </defs>`)).toBe(true);
        // Out of <defs>, the model has its full allowance again.
        const guard = createLoopGuard();
        guard.feed(next);
        expect(guard.feed(`\n  <g fill="none"><title>${"x".repeat(1000)}</title>`)).toBeNull();
    });

    it("goes back to the last thing drawn when writing outside <defs> draws nothing", () => {
        const drawn = OPEN + `<path d="M0 0L90 90" stroke="#000"/>`;
        const svg = drawn + `<text x="10" y="10">` + Array.from({ length: 500 }, (_, i) => `<tspan x="10" dy="20">row ${i}</tspan>`).join("");
        const { rut } = watch(svg);
        expect(rut).toMatchObject({ kind: "stall", at: drawn.length, close: "" });
    });

    it("lets a picture define a big set of glyphs before drawing, as real ones do", () => {
        const glyph = (i: number) =>
            `    <g id="glyph-${i}">\n` +
            `      <path d="M${2 + i} ${21 - (i % 5)}Q${12 + i} 20 ${22 + 2 * i} 17L29 ${17 + i} 34 20Q30 22 24 22L10 24Q4 25 2 23Z"/>\n` +
            `      <path d="M17 ${2 + i}Q22 2 23 5L22 14 ${23 + 2 * i} 27Q23 33 21 36L18 32 18 22 17 10 15 4Z"/>\n` +
            `      <path d="M${3 * i} 15Q9 16 17 14L29 12Q33 12 35 15L34 17 22 17 10 19Q5 20 3 18Z"/>\n    </g>\n`;
        const glyphs = Array.from({ length: 50 }, (_, i) => glyph(i)).join("");
        const uses = Array.from({ length: 50 }, (_, i) => `  <use href="#glyph-${i}" x="${100 + (i % 10) * 45}" y="${100 + Math.floor(i / 10) * 45}" fill="#222"/>\n`).join("");
        const svg = OPEN + `  <defs>\n${glyphs}  </defs>\n${uses}</svg>`;
        expect(svg.indexOf("</defs>")).toBeGreaterThan(13000);
        expect(watch(svg).rut).toBeNull();
    });
});
