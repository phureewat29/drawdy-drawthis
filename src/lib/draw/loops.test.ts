import { describe, expect, it } from "@jest/globals";
import { createLoopGuard, NO_RETRIES, resume, retryAfter, type Retries } from "./loops.ts";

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
    it("takes away the whole set of look-alike shapes the model was making up in <defs>, but only one named that way", () => {
        // A font of blocks, as a model made for a whiteboard's numbers: a few of its own, then one over and over.
        const glyph = (n: number, d: string) => `    <g id="number-${n}"><path d="${d}"/></g>\n`;
        const own = ["M0 228H4V225H7V228H11V231H7V234H4V231H0Z", "M1 225H4V228H6V230H4V232H1V234H12V232H9V230H7V228H4V225Z", "M1 225H12V228H9V230H12V234H1V232H6V228H1Z"];
        const font = own.map((d, i) => glyph(i + 1, d)).join("") + Array.from({ length: 10 }, (_, i) => glyph(i + 4, "M1 225H4V228H12V234H6V230H1Z")).join("");
        const head = OPEN + `  <defs>\n` + gradient("paper", "#e8e9e3", "#e6e8e1") + `    <path id="tick" d="M0 0v6"/>\n`;
        const { rut } = watch(head + font);
        expect(rut?.kind).toBe("repeat");
        expect(resume(head + font, rut!).drawn).toBe(head.trimEnd() + `\n  </defs>`);
        // With no names to tell a set by, one copy stays.
        const bare = font.replace(/ id="number-\d+"/g, "");
        const kept = resume(head + bare, watch(head + bare).rut!).drawn;
        expect(kept.split("M1 225H4V228H12V234H6V230H1Z")).toHaveLength(2);
        expect(kept).toContain(own[2]);
    });

    it("catches the model stuck in <defs>, and takes it out of there", () => {
        const { rut, fed } = watch(STUCK);
        expect(rut?.kind).toBe("repeat");
        // Caught at the 8th copy of the note, long before the 2½ minutes it once ran.
        expect(fed).toBeLessThan(STUCK.indexOf(`id="note11"`));
        const next = resume(STUCK, rut!).drawn;
        // The whole set of notes goes, as the model would only stamp them; the gradients stay, and the model has to draw next.
        expect(next).not.toContain(`id="note`);
        expect(next.endsWith(`    </linearGradient>\n  </defs>`)).toBe(true);
        expect(watch(next + `\n  <rect width="1024" height="1024" fill="url(#paper)"/>`).rut).toBeNull();
    });

    // Copies spaced out with other shapes, so too few of them fall among the last 12 drawn for a redraw.
    const between = (i: number) => `<circle cx="${100 + i * 70}" cy="600" r="20"/><circle cx="${100 + i * 70}" cy="700" r="20"/>`;

    it("counts copies that differ only in their names", () => {
        const group = (i: number) => `<g id="part${i}" class="c${i}" stroke="red"><path d="M10 10L50 50"/></g>`;
        const svg = OPEN + Array.from({ length: 10 }, (_, i) => group(i) + between(i)).join("\n");
        const { rut } = watch(svg);
        expect(rut?.kind).toBe("repeat");
        // Cut before the second group, not inside it.
        expect(svg.slice(rut!.at).startsWith(group(1))).toBe(true);
        expect(rut!.close).toBe("");
    });

    it("counts copies a hair apart", () => {
        const svg = OPEN + Array.from({ length: 10 }, (_, i) => `<path d="M100 ${200 + (i % 2)}L300 ${400 - (i % 2)}" stroke="#333"/>` + between(i)).join("\n");
        expect(watch(svg).rut?.kind).toBe("repeat");
    });

    it("judges an SVG that names no size on the drawing's own 2048 canvas", () => {
        const far = (i: number) => `<circle cx="${200 + i * 140}" cy="1200" r="40"/><circle cx="${200 + i * 140}" cy="1400" r="40"/>`;
        // 1.5 units apart: a hair on a 2048 canvas, though not on a 1024 one.
        const body = Array.from({ length: 10 }, (_, i) => `<path d="M200 ${400 + (i % 2) * 1.5}L600 ${800 - (i % 2) * 1.5}" stroke="#333"/>` + far(i)).join("\n");
        expect(watch(`<svg>` + body).rut?.kind).toBe("repeat");
    });

    it("picks up after a loop with one copy kept, and the picture's own copies too", () => {
        const box = `<path d="M100 100H190V190Z" stroke="#333"/>`;
        const star = `<path d="M400 100 440 190 350 130Z" stroke="green"/>`;
        // Two boxes the picture has, a star, then the star over and over.
        const svg = `<svg>\n  ${box}\n  <text x="1" y="2">hi</text>\n  ${box}\n  ${star}\n` + `  ${star}\n`.repeat(9) + `  <pa`;
        const { rut } = watch(svg);
        const kept = resume(svg, rut!).drawn;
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

    it("cuts one tag that goes over its own line again and again long before it runs to 3,000 characters", () => {
        // A box's bottom edge written as tiny dashes, back and forth across its 35 units, in one path that never ends.
        const dashes = Array.from({ length: 400 }, (_, i) => {
            const x = 777 + ((i * 3) % 33);
            return `M${x} 428 ${x + 2} 428`;
        });
        const before = OPEN + `<path d="M760 400H820V428H760Z" fill="none" stroke="#e0c"/>\n`;
        const svg = before + `<path d="${dashes.join("")}`;
        const { rut, fed } = watch(svg);
        expect(rut).toMatchObject({ kind: "runaway", from: before.length });
        expect(fed - before.length).toBeLessThan(1600);
        // The path is ended on a whole dash, where its ink last reached somewhere new: the model carries on after it.
        const { drawn, rest } = resume(svg, rut!);
        expect(drawn).toBe(before);
        expect(rest).toMatch(/^<path d="(M\d+ 428 \d+ 428)+M\d+ 428 \d+ 428"\/>$/);
        expect(rest.length).toBeGreaterThan(400);
        expect(rest.length).toBeLessThan(1100);
        expect(watch(drawn + rest + `\n<circle cx="700" cy="440" r="30"/>\n</svg>`).rut).toBeNull();
    });

    it("keeps as much of a tag that runs on somewhere new as a real one has, ended on a whole step", () => {
        // A row of dots that walks on and on: each is new ink, so only its length tells.
        const dots = (n: number) => Array.from({ length: n }, (_, i) => `${40 + (i % 180) * 5} ${300 + Math.floor(i / 180) * 6}`);
        const path = OPEN + `<path stroke="#000" d="` + dots(400).map((at) => `M${at} ${at}`).join("");
        const walked = watch(path).rut!;
        expect(walked).toMatchObject({ kind: "runaway", from: OPEN.length });
        expect(resume(path, walked).rest).toMatch(/^<path stroke="#000" d="(M\d+ \d+ \d+ \d+)+"\/>$/);
        expect(resume(path, walked).rest.length).toBeGreaterThan(1400);
        expect(resume(path, walked).rest.length).toBeLessThan(1510);
        // One M and a row of points after it, as the model writes most lines: ended after a whole point.
        const line = OPEN + `<path stroke="#000" d="M` + dots(700).join(" ");
        expect(resume(line, watch(line).rut!).rest).toMatch(/^<path stroke="#000" d="M(\d+ \d+ )+\d+ \d+"\/>$/);
        expect(resume(line, watch(line).rut!).rest.length).toBeGreaterThan(1400);
        // A list of points ends after a whole pair.
        const points = OPEN + `<polyline stroke="#000" points="` + dots(700).join(" ");
        expect(resume(points, watch(points).rut!).rest).toMatch(/^<polyline stroke="#000" points="(\d+ \d+ )+\d+ \d+"\/>$/);
    });

    it("takes a tag without end whole when it is no shape's line, or draws nothing in <defs>", () => {
        const title = OPEN + `<circle cx="5" cy="5" r="3"/>\n<g data-note="${"so on and ".repeat(400)}`;
        expect(watch(title).rut).toMatchObject({ kind: "runaway", at: title.indexOf("<g"), from: title.indexOf("<g"), close: "" });
        const hidden = OPEN + `  <defs>\n    <path id="a" d="M0 0H9"/>\n    <path id="b" d="${"M0 0 9 9".repeat(500)}`;
        const rut = watch(hidden).rut!;
        expect(rut).toMatchObject({ kind: "runaway", at: hidden.indexOf(`<path id="b"`), from: hidden.indexOf(`<path id="b"`) });
        expect(resume(hidden, rut)).toEqual({ drawn: OPEN + `  <defs>\n    <path id="a" d="M0 0H9"/>\n  </defs>`, rest: "" });
    });

    it("lets a long tag run on while its line keeps going somewhere new", () => {
        // A dotted line written as dots, one path of 2,500 characters: each dot is new ink.
        const dots = Array.from({ length: 160 }, (_, i) => `M${40 + i * 5} 300 ${40 + i * 5} 300`).join("");
        const row = Array.from({ length: 120 }, (_, i) => `M${40 + i * 8} 500Q${43 + i * 8} 494 ${46 + i * 8} 500`).join("");
        const svg = OPEN + `<path d="${dots}" stroke="#000"/>\n<path d="${row}" stroke="#000"/>\n</svg>`;
        expect(dots.length).toBeGreaterThan(2400);
        expect(dots.length).toBeLessThan(3000);
        expect(watch(svg).rut).toBeNull();
    });

    it("notices writing that never gets drawn, and closes <defs> after its last whole child", () => {
        const hex = (n: number) => `#${(n % 4096).toString(16).padStart(3, "0")}`;
        const colours = Array.from({ length: 130 }, (_, i) => gradient(`g${i}`, hex(i * 37), hex(i * 53)));
        const svg = OPEN + `  <defs>\n` + colours.join("");
        const { rut, fed } = watch(svg);
        expect(rut?.kind).toBe("stall");
        expect(fed).toBeLessThan(OPEN.length + 16100);
        const next = resume(svg, rut!).drawn;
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

    /** A box drawn again a unit or two off each time, as a live run once did for a minute: dashes on and off, now and then stretched. */
    const jittered = (i: number) => {
        const j = [0, 2, 1, 2, 0, 1, 2, 1][i % 8];
        const right = i % 5 === 4 ? 479 : 449;
        const dashes = i % 3 === 2 ? "" : ` stroke-dasharray="4 8"`;
        return `    <path id="divider-${i}" d="M${410 + j} 433 ${right} ${433 + (j % 2)} ${right - 1} 451 ${415 - j} 452ZM413 ${434 + j} ${right - 3} 433 ${right - 4} 450 416 451Z"${dashes}/>\n`;
    };
    const PAGE =
        OPEN +
        `  <g fill="none" stroke="#333" stroke-width="1">\n` +
        `    <text x="90" y="80" font-size="24">Category dividers</text>\n` +
        [90, 200, 310].map((x) => `    <path d="M${x} 427H${x + 80}V447H${x}Z"/>\n`).join("") +
        `    <path d="M136 450H316" stroke-dasharray="4 6"/>\n`;

    it("catches the same spot drawn over and over, each time a little off", () => {
        const svg = PAGE + Array.from({ length: 12 }, (_, i) => jittered(i)).join("");
        const { rut, fed } = watch(svg);
        expect(rut?.kind).toBe("redraw");
        // The stretched fifth box doesn't trace the same lines, so the sixth like the first is the seventh written.
        expect(fed).toBeGreaterThan(svg.indexOf(jittered(6)));
        expect(fed).toBeLessThan(svg.indexOf(jittered(7)));
        // Cut back to just after the first.
        expect(svg.slice(rut!.at)).toMatch(/^<path id="divider-1"/);
        const next = resume(svg, rut!).drawn;
        expect(next.split("divider-")).toHaveLength(2);
        expect(watch(next + `  </g>\n  <circle cx="700" cy="440" r="30"/>\n</svg>`).rut).toBeNull();
    });

    /** A chart's axes, a unit or two off, as a fill its group leaves bare or as the line itself. */
    const axes = (j: number, bare: boolean) => `    <path d="M175 ${461 + j} 175 502 282 ${504 - j}"${bare ? ` stroke="none"` : ""}/>\n`;
    /** Drawn, then written again bare, over and over, as a live run wrote a chart's axes before moving on. */
    const FILLS = [axes(0, false), axes(0, true), axes(1, false), axes(1, true), axes(2, true), axes(0, false), axes(2, true)].join("");
    const BARE_GROUP = `  <g fill="none" stroke="#c90020" stroke-width="1">\n`;
    const MOVES_ON = `  </g>\n  <circle cx="700" cy="440" r="30"/>\n</svg>`;

    it("leaves alone a line written again as fills its group leaves bare, while the copies drawn are few", () => {
        expect(watch(OPEN + BARE_GROUP + FILLS + MOVES_ON).rut).toBeNull();
    });

    it("still catches the same spot written over and over in shapes that paint nothing", () => {
        const svg = OPEN + BARE_GROUP + Array.from({ length: 8 }, (_, i) => axes(i % 3, true)).join("") + MOVES_ON;
        expect(watch(svg).rut?.kind).toBe("redraw");
    });

    it("counts every shape as painted in an SVG with a style sheet, which may paint what its attributes leave bare", () => {
        const styled = OPEN + `  <style>path { stroke: #c90020 }</style>\n`;
        expect(watch(styled + BARE_GROUP + FILLS + MOVES_ON).rut?.kind).toBe("redraw");
    });

    const sketchy = Array.from({ length: 12 }, (_, i) => {
        const [x, y] = [100 + (i % 4) * 70, 100 + Math.floor(i / 4) * 50];
        // Outline, a second pass a unit or two off, and a part of a third.
        return `<path d="M${x} ${y} ${x + 60} ${y - 2} ${x + 60} ${y + 38} ${x + 1} ${y + 38}Z"/><path d="M${x + 1} ${y + 1} ${x + 61} ${y} ${x + 59} ${y + 39} ${x} ${y + 37}Z"/><path d="M${x} ${y + 1} ${x + 60} ${y - 1} ${x + 60} ${y + 37}"/>`;
    }).join("\n");
    const piecemeal = Array.from({ length: 4 }, (_, i) => {
        const x = 100 + i * 120;
        // Side by side, then whole, twice over, then its corners picked out.
        const sides = `<path d="M${x} 400H${x + 100}"/><path d="M${x + 100} 400V480"/><path d="M${x + 100} 480H${x}"/><path d="M${x} 480V400"/>`;
        const whole = (o: number) => `<rect x="${x + o}" y="${400 - o}" width="100" height="80"/>`;
        const corners = `<path d="M${x} 410V400H${x + 10}"/><path d="M${x + 90} 400H${x + 100}V410"/><path d="M${x + 100} 470V480H${x + 90}"/><path d="M${x + 10} 480H${x}V470"/>`;
        return sides + whole(0) + whole(1) + corners;
    }).join("\n");
    const concentric =
        Array.from({ length: 12 }, (_, i) => `<circle cx="300" cy="300" r="${8 + i * 8}"/>`).join("") +
        Array.from({ length: 10 }, (_, i) => `<rect x="${600 + i * 6}" y="${200 + i * 6}" width="${240 - i * 12}" height="${200 - i * 12}"/>`).join("");
    const hatched =
        `<rect x="100" y="600" width="200" height="200"/>` +
        Array.from({ length: 60 }, (_, i) => `<line x1="${100 + i * 3}" y1="600" x2="${100 + i * 3}" y2="800"/>`).join("") +
        Array.from({ length: 60 }, (_, i) => `<line x1="100" y1="${600 + i * 3}" x2="300" y2="${600 + i * 3}"/>`).join("");
    const notes =
        `<rect x="400" y="600" width="300" height="220"/>` +
        Array.from({ length: 14 }, (_, i) => `<text x="410" y="${620 + i * 14}" font-size="12">Line ${i} of the meeting notes</text><path d="M410 ${622 + i * 14}H690"/>`).join("");
    const chart =
        Array.from({ length: 11 }, (_, i) => `<path d="M100 ${200 + i * 30}H700" stroke="#ccc"/>`).join("") +
        Array.from({ length: 11 }, (_, i) => `<path d="M${100 + i * 60} 200V500" stroke="#ccc"/>`).join("") +
        `<path d="M100 200V500H700" stroke="#000"/>` +
        Array.from({ length: 10 }, (_, i) => `<rect x="${110 + i * 60}" y="${500 - (i + 1) * 25}" width="40" height="${(i + 1) * 25}" fill="#4a7"/>`).join("");
    const calligraphy = Array.from({ length: 8 }, (_, i) => {
        const x = 100 + i * 90;
        const stroke = (o: number) => `M${x + o} ${300 + o}C${x + 20} ${280 + o} ${x + 40} 340 ${x + 60 + o} 320L${x + 64} 330C${x + 40} 352 ${x + 18} 300 ${x - 2 + o} 312Z`;
        // Body, a wet edge, dry brush along it and a highlight, all on one stroke.
        return [0, 1, -1, 2].map((o, k) => `<path d="${stroke(o)}" fill="#111" opacity="${0.9 - k * 0.2}"/>`).join("");
    }).join("\n");
    const coats = ["#f5efe0", "url(#grain)", "url(#fibres)", "url(#stain)", "url(#light)", "url(#vignette)", "#fff"]
        .map((fill) => `<rect width="1024" height="1024" fill="${fill}"/>`)
        .join("");
    const stipple = Array.from({ length: 80 }, (_, i) => `<circle cx="${500 + (i % 10) * 2.5}" cy="${500 + Math.floor(i / 10) * 2.5}" r="1.2"/>`).join("");

    it.each([
        ["a sketchy style that draws each box two or three times", sketchy],
        ["a box drawn in pieces, then whole, then its corners", piecemeal],
        ["concentric circles and nested boxes", concentric],
        ["cross-hatching inside a box", hatched],
        ["lines of notes stacked in a box", notes],
        ["a chart's gridlines with axes and bars over them", chart],
        ["calligraphy laid in several strokes on each glyph", calligraphy],
        ["paper laid in several full-page coats", coats],
        ["stippled shading of tiny dots", stipple],
    ])("leaves alone %s", (_, body) => {
        expect(watch(OPEN + `<g fill="none" stroke="#000">\n${body}\n</g>\n</svg>`).rut).toBeNull();
    });

    /** A zigzag squiggle, as a model once wrote for every letter of a line. */
    const zigzag = (x: number, y: number) => `<path d="M${x} ${y} ${x + 5} ${y + 4} ${x + 1} ${y + 10} ${x - 3} ${y + 6} ${x + 1} ${y + 4} ${x + 5} ${y}"/>`;
    /** A "$" and an "e", as another wrote a heading. */
    const dollar = (x: number) => `<path d="M${x} 157C${x - 7} 157 ${x - 8} 162 ${x - 2} 164 ${x + 4} 165 ${x + 7} 170 ${x + 3} 173 ${x} 175 ${x - 7} 173 ${x - 8} 170M${x} 157 ${x} 173M${x - 6} 167 ${x + 4} 167"/>`;
    const e = (x: number) => `<path d="M${x - 6} 170H${x + 6}C${x + 6} 164 ${x - 6} 162 ${x - 6} 169 ${x - 6} 176 ${x + 2} 177 ${x + 6} 174"/>`;

    it("catches a line of text scribbled as one squiggle over and over, and cuts before the line", () => {
        const label = `  <text x="472" y="638" font-size="15">Decorate the page</text>\n`;
        const row = (y: number) => Array.from({ length: 14 }, (_, i) => `    ${zigzag(560 + i * 10, y)}\n`).join("");
        const head = OPEN + label;
        const svg = head + `  <g fill="none" stroke="#ffa500">\n` + row(655) + row(725) + `  </g>\n</svg>`;
        const { rut, fed } = watch(svg);
        expect(rut?.kind).toBe("glyphs");
        // Caught at the sixth copy.
        expect(fed).toBeLessThan(svg.indexOf(zigzag(620, 655)));
        expect(rut!.at).toBe(head.length + 2);
        expect(resume(svg, rut!).drawn.endsWith(label + "  ")).toBe(true);
    });

    it("catches a heading scribbled in a couple of squiggles, and cuts before all of it", () => {
        const heading = OPEN + `  <g fill="none" stroke="#365d91">\n    <path d="M268 195H911"/>\n`;
        const order = "eDDeDDeDDDeDDeD";
        const letters = [...order].map((c, i) => `    ${c === "D" ? dollar(320 + i * 16) : e(320 + i * 16)}\n`).join("");
        const svg = heading + letters + `  </g>\n</svg>`;
        const { rut } = watch(svg);
        expect(rut?.kind).toBe("glyphs");
        // The underline stays; the first squiggle, an "e", goes with the rest.
        expect(rut!.at).toBe(heading.length + 4);
    });

    const star = (x: number, y: number) => {
        const points = Array.from({ length: 10 }, (_, k) => {
            const [r, a] = [k % 2 ? 3 : 8, (Math.PI * k) / 5 - Math.PI / 2];
            return `${(x + r * Math.cos(a)).toFixed(1)} ${(y + r * Math.sin(a)).toFixed(1)}`;
        });
        return `<path d="M${points.join(" ")}Z" fill="#333"/>`;
    };
    const ticks = Array.from({ length: 24 }, (_, i) => `<path d="M${100 + i * 30} 500v6"/><path d="M${100 + i * 30} 520h12"/>`).join("");
    const cells =
        Array.from({ length: 12 }, (_, i) => `<rect x="100" y="${100 + i * 30}" width="20" height="20"/>`).join("") +
        Array.from({ length: 12 }, (_, i) => `<path d="M${200 + i * 40} 100h40v20h-40Z"/><path d="M${200 + i * 40} 140h40v20h-40v-20"/>`).join("");
    const dots =
        Array.from({ length: 40 }, (_, i) => `<circle cx="${100 + i * 4}" cy="700" r="1"/>`).join("") +
        Array.from({ length: 40 }, (_, i) => `<path d="M${100 + i * 4} 720h.5"/>`).join("");
    const stars = [1, 2, 3, 4, 5].flatMap((n, g) => Array.from({ length: n }, (_, k) => star(672 + g * 60 + k * 13, 777))).join("");
    const edges =
        Array.from({ length: 16 }, (_, i) => `<path d="M${100 + i * 10} 300a5 5 0 0 1 10 0"/>`).join("") +
        Array.from({ length: 16 }, (_, i) => `<path d="M${100 + i * 12} 340a5 5 0 0 1 10 0"/>`).join("") +
        Array.from({ length: 16 }, (_, i) => `<path d="M${100 + i * 20} 380q5-6 10 0t10 0"/>`).join("") +
        `<path d="M419 521 458 520 465 526 468 553 464 555 460 552 455 555 451 552 446 555 441 552 437 555 432 552 427 554 423 551 418 553Z"/>`;
    const marks =
        Array.from({ length: 16 }, (_, i) => `<path d="M${100 + i * 8} 400l6 5-6 5"/>`).join("") +
        Array.from({ length: 16 }, (_, i) => `<path d="M${100 + i * 12} 440l8 8m0-8-8 8"/>`).join("");
    const patterns =
        Array.from({ length: 30 }, (_, i) => `<rect x="${100 + (i % 10) * 24 + (Math.floor(i / 10) % 2) * 12}" y="${600 + Math.floor(i / 10) * 12}" width="24" height="12"/>`).join("") +
        Array.from({ length: 12 }, (_, i) => `<path d="M${400 + i * 16} 600h14v12h-14"/>`).join("") +
        Array.from({ length: 12 }, (_, i) => `<path d="M${400 + i * 18} 650v-12h12v8h-6v-4"/>`).join("") +
        Array.from({ length: 20 }, (_, i) => `<path d="M${700 + i * 6} 600l20 20"/>`).join("");
    // Different strokes for different letters, and a word with four of one.
    const writing =
        Array.from({ length: 12 }, (_, i) => `<path d="M${100 + i * 20} 800c4 -${4 + i} ${8 + i} ${i} ${4} ${8 + (i % 4)}s-${i % 5} -4 ${6 + (i % 3)} -${2 + i}"/>`).join("") +
        [..."Mississippi"].map((c, i) => (c === "s" ? `<path d="M${400 + i * 12} 800c-6 -4 -8 2 -2 4s6 6 -2 6"/>` : `<path d="M${400 + i * 12} 790v10"/>`)).join("");

    it.each([
        ["axis ticks and dashes", ticks],
        ["a column of checkboxes and a row of table cells", cells],
        ["dotted leaders and stippling", dots],
        ["rating stars in groups of one to five", stars],
        ["scalloped and wavy edges drawn bump by bump, and a torn edge", edges],
        ["rows of arrowheads and crosses", marks],
        ["bricks, brackets, a key pattern and hatching", patterns],
        ["handwriting with its letters as strokes", writing],
    ])("leaves alone %s", (_, body) => {
        expect(watch(OPEN + `<g fill="none" stroke="#000">\n${body}\n</g>\n</svg>`).rut).toBeNull();
    });

    /** How a model once set a heading in a font of its own: a few letters in `<defs>`, then `<use>`s of letters it never made. */
    const FONT =
        OPEN +
        `  <defs fill="none" stroke="#202324">\n` +
        `    <g id="number-1"><path d="M1 226H6V232H1ZM1 226 6 232M6 226 1 232"/></g>\n` +
        `    <g id="number-2"><path d="M1 225 4 225 5 226 4 230 1 230 0 228 1 226M1 228 4 228"/></g>\n` +
        `    <g id="comma"><path d="M1 231 1 232 1 234"/></g>\n` +
        // A letter used here before it is made, or never made, draws nothing yet and counts for nothing.
        `    <g id="title-2"><use href="#number-8"/><use href="#number-1" x="11"/><use href="#number-2" x="22"/><use href="#comma" x="30" y="9"/></g>\n` +
        `  </defs>\n` +
        `  <path d="M0 225H1024V800H0Z" fill="#f6f6f6"/>\n  `;
    const HEADING: [string, string][] = [
        ["title-2", ""],
        ["number-2", ` x="38"`],
        ["letter-8", ` x="86" y="19" transform="scale(.57 1)"`],
        ["comma", ` x="100" y="19" transform="translate(0 76) scale(.8 .65)"`],
        ["letter-2", ` x="150" transform="translate(0 44) scale(1 .8)"`],
        ["word-2", ` x="172" y="17" transform="translate(0 76) scale(1 .65)"`],
        ["letter-6", ` x="244" transform="translate(0 97) scale(.9 .5)"`],
        ["number-1", ` x="271" y="17" transform="translate(0 94) scale(.9 .5)"`],
    ];
    const set = (letters: [string, string][]) => letters.map(([id, place]) => `      <use href="#${id}"${place}/>\n`).join("");

    it("catches a heading set in letters never made, and cuts before all of it", () => {
        const svg = FONT + `<g id="page-heading" fill="none" stroke="#202324">\n    <g transform="translate(288 18) rotate(1.6)">\n` + set(HEADING) + `    </g>\n  </g>\n</svg>`;
        const { rut, fed } = watch(svg);
        expect(rut?.kind).toBe("stall");
        // Caught at the fourth letter never made.
        expect(fed).toBeLessThan(svg.indexOf(`href="#number-1" x="271"`));
        // The heading goes whole, letters that were made with it; the page under it stays.
        expect(rut!.at).toBe(FONT.length);
        expect(resume(svg, rut!).drawn.endsWith(`fill="#f6f6f6"/>\n  `)).toBe(true);
    });

    const icons =
        `<defs>\n<g id="star">${star(0, 0)}</g><path id="tick" d="M0 0v6"/><rect id="checkbox" width="12" height="12"/><path id="head" d="M0 0l6 5-6 5"/>\n` +
        `<g id="undo"><path d="M4 10a6 6 0 1 1 6 6M4 6v4h4"/></g><g id="redo"><path d="M16 10a6 6 0 1 0-6 6M16 6v4h-4"/></g>` +
        `<g id="search"><circle cx="7" cy="7" r="5"/><path d="M11 11l5 5"/></g><g id="bin"><path d="M3 4h12M5 4v12h8V4"/></g><circle id="swatch" r="5"/>\n` +
        `<g id="server"><rect width="80" height="140"/><path d="M10 20h60M10 40h60"/></g><g id="person"><circle cx="20" cy="12" r="10"/><path d="M0 70V40q20-20 40 0v30"/></g>` +
        `<rect id="crate" width="100" height="60"/>\n</defs>\n`;
    const uses = (id: string, n: number, place: (i: number) => string) => Array.from({ length: n }, (_, i) => `<use href="#${id}" ${place(i)}/>`).join("");

    it.each([
        ["a row of one icon: rating stars, ticks along an axis, a column of checkboxes and arrowheads",
            uses("star", 5, (i) => `x="${700 + i * 13}" y="777"`) + uses("tick", 24, (i) => `x="${100 + i * 30}" y="500"`) +
            uses("checkbox", 8, (i) => `x="100" y="${100 + i * 30}"`) + uses("head", 12, (i) => `x="${100 + i * 8}" y="400"`)],
        ["a toolbar and a legend",
            ["undo", "redo", "search", "bin"].map((id, i) => `<use href="#${id}" x="${600 + i * 40}" y="40"/>`).join("") +
            ["#e33", "#3a3", "#33e", "#999"].map((c, i) => `<use href="#swatch" x="${100 + i * 120}" y="950" fill="${c}"/><text x="${112 + i * 120}" y="954">Series ${i + 1}</text>`).join("")],
        ["copies of big shapes: servers, people and crates",
            uses("server", 6, (i) => `x="${100 + i * 110}" y="200"`) + uses("person", 8, (i) => `x="${100 + i * 50}" y="600"`) + uses("crate", 5, (i) => `x="${100 + i * 110}" y="800"`)],
        ["a pattern's tiles, written before the tile they copy",
            `<defs><pattern id="wall" width="48" height="24" patternUnits="userSpaceOnUse">${uses("brick", 6, (i) => `x="${(i % 2) * 24}" y="${Math.floor(i / 2) * 12}"`)}</pattern>` +
            `<rect id="brick" width="24" height="12"/></defs><rect width="400" height="200" fill="url(#wall)"/>`],
        ["a shape copied a few times before it is made", uses("logo", 3, (i) => `x="${100 + i * 300}" y="40"`) + `<defs><g id="logo"><circle r="20"/></g></defs><use href="#logo" x="900" y="40"/>`],
        ["shapes never made, here and there",
            uses("cloud", 3, (i) => `x="${100 + i * 300}" y="40"`) + uses("checkbox", 130, (i) => `x="${100 + (i % 20) * 30}" y="${100 + Math.floor(i / 20) * 30}"`) + uses("bird", 3, (i) => `x="${100 + i * 300}" y="900"`)],
    ])("leaves alone %s", (_, body) => {
        expect(watch(OPEN + `<g fill="none" stroke="#000">\n${icons}${body}\n</g>\n</svg>`).rut).toBeNull();
    });
});

describe("counting retries", () => {
    it("allows two running at one place, and starts again once the model gets past it", () => {
        const first = retryAfter(NO_RETRIES, 1074);
        expect(first).toEqual({ cuts: 1, tries: 1, at: 1074 });
        const second = retryAfter(first!, 1168);
        expect(second).toEqual({ cuts: 2, tries: 2, at: 1168 });
        expect(retryAfter(second!, 1500)).toBeNull();
        expect(retryAfter(second!, 9905)).toEqual({ cuts: 3, tries: 1, at: 9905 });
    });

    it("takes a first cut far into the SVG, or a cut further back than the last, for a first try or one more at the place", () => {
        expect(retryAfter(NO_RETRIES, 16002)).toEqual({ cuts: 1, tries: 1, at: 16002 });
        expect(retryAfter({ cuts: 1, tries: 1, at: 16002 }, 15800)).toEqual({ cuts: 2, tries: 2, at: 15800 });
    });

    it("stops after six cuts in all, however far apart", () => {
        const six = [2000, 4000, 6000, 8000, 10000, 12000].reduce<Retries | null>((retries, at) => retries && retryAfter(retries, at), NO_RETRIES);
        expect(six).toEqual({ cuts: 6, tries: 1, at: 12000 });
        expect(retryAfter(six!, 14000)).toBeNull();
    });
});
