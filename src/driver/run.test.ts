import { describe, expect, it, jest } from "@jest/globals";
import type { FeedLine } from "../lib/feed.ts";
import type { Quad } from "../lib/read/lines.ts";
import type { Reading } from "../lib/read/reading.ts";
import type { RunInfo } from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";
import type { EngineClient, GenerationHandlers } from "./engine-client.ts";
import type { ReaderClient } from "./reader-client.ts";
import { createRunner } from "./run.ts";

/** Lets pending promises run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A runner on a board with one picture selected, where looking for room
 * beside it waits until `release` is called: the photo decodes alongside,
 * so the run stays where it is while a big photo decodes. With `debug`,
 * the extension's storage holds the developer flag, and keeps what is set.
 */
const setup = ({ debug = false } = {}) => {
    let release = () => {};
    const stored: Record<string, Record<string, unknown>> = {};
    const answers: Record<string, (req: { key?: string; payload?: Record<string, unknown> }) => unknown> = {
        "command:scene:get-current-selected-drawdy-elements": () => ({ drawdyElementIds: ["picture"] }),
        "command:scene:get-drawdy-elements": () => ({ drawdyElements: [{ id: "picture", type: "image", x: 0, y: 0, width: 400, height: 300 }] }),
        "command:scene:get-image-source": () => ({ blob: new Blob() }),
        "command:scene:query-rect": () => new Promise((resolve) => (release = () => resolve({ drawdyElements: [] }))),
        "command:kv-storage:get": () => (debug ? { got: { on: true } } : {}),
        "command:kv-storage:set": ({ key, payload }) => void (stored[key!] = payload!),
    };
    /** Every command sent to the board, in order. */
    const sent: { type: string; req: Record<string, unknown> }[] = [];
    const call = async (type: string, req: { key?: string; payload?: Record<string, unknown> } = {}) => {
        sent.push({ type, req });
        return (answers[type] ?? (() => ({})))(req);
    };
    const ddp = { driverId: "a.drawthis", call, tryCall: (type: string) => call(type).catch(() => null) } as unknown as Ddp;
    const engine = { generate: jest.fn(async () => {}), stop: jest.fn(), state: () => ({ phase: "idle" }) } as unknown as EngineClient;
    const reader = { read: jest.fn(async () => ({ picture: { width: 400, height: 300 }, lines: [], unread: [] })), stop: jest.fn() } as unknown as ReaderClient;
    const reports: (RunInfo | null)[] = [];
    const notices: string[] = [];
    const feeds: FeedLine[] = [];
    let id = 0;
    const runner = createRunner({
        ddp,
        generateId: () => `id${id++}`,
        engine,
        reader,
        report: (run) => reports.push(run),
        feed: (_, lines) => feeds.push(...lines),
        notify: (text) => notices.push(text),
        theme: () => "dark",
    });
    return { runner, engine, reader, reports, notices, feeds, stored, sent, release: () => release() };
};

/**
 * Gives the runtime what a driver needs to decode a photo, which Node
 * lacks: every photo decodes as 400 × 300 white pixels. Returns the way back.
 */
const decodingPhotos = () => {
    const context = {
        fillStyle: "",
        imageSmoothingQuality: "",
        fillRect: () => {},
        drawImage: () => {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    };
    const decoding = {
        createImageBitmap: async () => ({ width: 400, height: 300, close: () => {} }),
        OffscreenCanvas: class {
            getContext = () => context;
        },
    };
    Object.assign(globalThis, decoding);
    return () => Object.keys(decoding).forEach((name) => Reflect.deleteProperty(globalThis, name));
};

describe("starting a drawing", () => {
    it("shows the run, and turns another start away, while the photo decodes", async () => {
        const { runner, engine, reports, notices, release } = setup();
        const first = runner.start();
        await settle();
        expect(reports.at(-1)?.phase).toBe("reading");
        await runner.start();
        expect(notices).toEqual(["Already drawing. Stop it first, or wait for it to finish."]);
        release();
        await first;
        expect(engine.generate).toHaveBeenCalledTimes(1);
    });

    it("ends a run stopped while the photo decodes without asking the model", async () => {
        const { runner, engine, reports, release } = setup();
        const first = runner.start();
        await settle();
        runner.stop();
        release();
        await first;
        expect(engine.generate).not.toHaveBeenCalled();
        expect(reports.at(-1)?.phase).toBe("stopped");
    });
});

describe("the live feed", () => {
    it("sends the panel each step of a drawing, and keeps it for developers with the debug flag", async () => {
        const { runner, engine, reports, feeds, stored, release } = setup({ debug: true });
        jest.mocked(engine.generate).mockImplementation(async (_id: string, _request: unknown, handlers: GenerationHandlers) => {
            handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
            handlers.onText(`<svg viewBox="0 0 400 300"><path d="M10 10H200" stroke="#000" stroke-width="2"/></svg>`, 30);
            handlers.onDone({ tokens: 30, ms: 900, stopped: false });
        });
        const started = runner.start();
        await settle();
        release();
        await started;
        while (!stored["debug/feed"]) await settle();
        const texts = feeds.map((line) => line.text);
        expect(texts).toEqual([
            "photo unreadable, model's pens",
            "picture 400×300 → 2048×1536",
            "temp 0.2, prompt 1,000 tok",
            expect.stringMatching(/^first SVG after 0\.\d s$/),
            expect.stringMatching(/^<svg> 400×300 → \d+×\d+$/),
            "path → 1 stroke, ink",
            "</svg> after 1 element",
            "wrote 30 tok in 0:00",
            "+1 stroke → 1 in all",
            "done: 1 stroke, 0 labels",
        ]);
        expect(feeds.every((line) => line.t >= 0 && line.t < 5000)).toBe(true);
        expect(reports.at(-1)?.phase).toBe("done");
        expect(stored["debug/feed"]).toEqual({ feed: feeds });
        expect(runner.lines()).toEqual(feeds);
    });

    it("draws strokes held for a label once the model stops, once only, even when it carries on after a cut", async () => {
        const { runner, engine, feeds, release } = setup();
        const head = `<svg viewBox="0 0 400 300"><g fill="none" stroke="#000" stroke-width="2">`;
        const letters = `<path d="M100 186V200M100 186Q110 186 110 193 110 200 100 200M114 186V200M114 186H122V193H114M126 186V200M126 186H134V193H126M138 186L142 200 146 186"/>`;
        // One tag without end: the guard ends it where it went round, while the letters still wait for a label.
        const runaway = `<path d="M0 0${" L1 1".repeat(700)}`;
        const circles = [0, 1, 2].map((i) => `<circle cx="${250 + i * 40}" cy="150" r="10"/>`).join("");
        jest.mocked(engine.generate).mockImplementation(async (_id: string, request: { prefix: string }, handlers: GenerationHandlers) => {
            handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
            handlers.onText(request.prefix ? circles + `</g></svg>` : head + letters + runaway, 900);
            handlers.onDone({ tokens: 900, ms: 900, stopped: true });
        });
        const started = runner.start();
        await settle();
        release();
        await started;
        await settle();
        const texts = feeds.map((line) => line.text);
        expect(texts).toContain("7 held strokes drawn, no words");
        // The letters, the tag cut short, and the three circles.
        expect(texts.at(-1)).toMatch(/^done: 11 strokes, 0 labels/);
    });

    it("sets a stuck model back on track at each new place, and stops it the third time running at one", async () => {
        const head = `<svg viewBox="0 0 1024 768"><g fill="none" stroke="#000" stroke-width="2">`;
        /** Sixty lines of a part of the picture, none like another: over 1,000 characters. */
        const part = (n: number) => Array.from({ length: 60 }, (_, i) => `<path d="M${20 + (i % 8) * 100} ${20 + n * 240 + Math.floor(i / 8) * 28}h${30 + i}"/>`).join("");
        const copies = (n: number) => `<path d="M900 ${100 + n * 240}v40"/>`.repeat(12);
        /** Draws with a model that writes `texts` in turn, one for each time it is asked, and tells how it went. */
        const drawn = async (texts: readonly string[]) => {
            const { runner, engine, feeds, release } = setup();
            jest.mocked(engine.generate).mockImplementation(async (_id: string, _request: unknown, handlers: GenerationHandlers) => {
                const text = texts[jest.mocked(engine.generate).mock.calls.length - 1];
                handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
                handlers.onText(text, 900);
                handlers.onDone({ tokens: 900, ms: 900, stopped: !text.endsWith("</svg>") });
            });
            const started = runner.start();
            await settle();
            release();
            await started;
            while (!feeds.some((line) => /^(done|stopped):/.test(line.text))) await settle();
            const tries = jest.mocked(engine.generate).mock.calls.map(([, request]) => (request as { tries: number }).tries);
            return { tries, retries: feeds.filter((line) => line.text.startsWith("retry")).map((line) => line.text.replace(/ from .*/, "")), last: feeds.at(-1)?.text };
        };
        const apart = await drawn([head + part(0) + copies(0), part(1) + copies(1), part(2) + copies(2), `</g></svg>`]);
        expect(apart.tries).toEqual([0, 1, 1, 1]);
        expect(apart.retries).toEqual(["retry 1 of 2", "retry 1 of 2", "retry 1 of 2"]);
        // Each part whole, and one copy of each line the model went round on.
        expect(apart.last).toMatch(/^done: 183 strokes/);
        const together = await drawn([head + part(0) + copies(0), copies(1), copies(2), `</g></svg>`]);
        expect(together.tries).toEqual([0, 1, 2]);
        expect(together.retries).toEqual(["retry 1 of 2", "retry 2 of 2"]);
        expect(together.last).toMatch(/^stopped: /);
    });

    it("keeps what a stuck model wrote from the cut on, for developers with the debug flag", async () => {
        const { runner, engine, stored, release } = setup({ debug: true });
        const head = `<svg viewBox="0 0 400 300"><path d="M10 10H200" stroke="#000" stroke-width="2"/>`;
        const copies = `<path d="M20 50V90" stroke="#000" stroke-width="2"/>`.repeat(12);
        jest.mocked(engine.generate).mockImplementation(async (_id: string, request: unknown, handlers: GenerationHandlers) => {
            const again = (request as { prefix: string }).prefix !== "";
            handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
            handlers.onText(again ? "</svg>" : head + copies, 30);
            handlers.onDone({ tokens: 30, ms: 900, stopped: !again });
        });
        const started = runner.start();
        await settle();
        release();
        await started;
        while (!stored["debug/feed"]) await settle();
        expect(engine.generate).toHaveBeenCalledTimes(2);
        const { svg } = stored["debug/svg"] as { svg: string };
        const { cuts } = stored["debug/cuts"] as { cuts: string[] };
        // The drawing carried on from the cut, and what was cut away is all copies of the one line.
        expect(svg.startsWith(head)).toBe(true);
        expect(svg.endsWith("</svg>")).toBe(true);
        expect(cuts).toHaveLength(1);
        expect(copies.endsWith(cuts[0])).toBe(true);
        expect(svg.length + cuts[0].length).toBe(head.length + copies.length + "</svg>".length);
    });

    it("reads the photo's words before the model draws, and writes them into the drawing", async () => {
        const restore = decodingPhotos();
        try {
            const { runner, engine, reader, feeds, stored, release } = setup({ debug: true });
            const quad: Quad = [
                [20, 20],
                [220, 20],
                [220, 44],
                [20, 44],
            ];
            const reading: Reading = { picture: { width: 400, height: 300 }, lines: [{ quad, text: "Hello world", sureness: 0.97, doubts: [] }], unread: [] };
            jest.mocked(reader.read).mockImplementation(async () => reading);
            jest.mocked(engine.generate).mockImplementation(async (_id: string, _request: unknown, handlers: GenerationHandlers) => {
                handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
                handlers.onText(`<svg viewBox="0 0 400 300"><path d="M10 150H200" stroke="#000" stroke-width="2"/><text x="22" y="40" font-size="20">Helo wrld</text></svg>`, 30);
                handlers.onDone({ tokens: 30, ms: 900, stopped: false });
            });
            const started = runner.start();
            await settle();
            release();
            await started;
            while (!stored["debug/feed"]) await settle();
            expect(reader.read).toHaveBeenCalledWith("id0", expect.objectContaining({ crop: null, picture: { width: 400, height: 300 } }));
            // The words were asked for before the model.
            expect(jest.mocked(reader.read).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(engine.generate).mock.invocationCallOrder[0]);
            const texts = feeds.map((line) => line.text);
            expect(texts).toEqual(
                expect.arrayContaining([
                    "reading the photo's words…",
                    "1 line of writing read",
                    '"Hello world" read 97%',
                    '"Helo wrld" read already',
                ])
            );
            expect(texts.at(-1)).toMatch(/^done: \d strokes?, 1 label$/);
            expect(stored["debug/reading"]).toEqual({ reading });
        } finally {
            restore();
        }
    });

    it("writes the read lines once, even when a cut takes away the shape they went on at", async () => {
        const restore = decodingPhotos();
        try {
            const { runner, engine, reader, feeds, sent, release } = setup();
            const quad: Quad = [
                [20, 20],
                [220, 20],
                [220, 44],
                [20, 44],
            ];
            jest.mocked(reader.read).mockImplementation(async () => ({ picture: { width: 400, height: 300 }, lines: [{ quad, text: "Hello world", sureness: 0.97, doubts: [] }], unread: [] }));
            const head = `<svg viewBox="0 0 1024 768"><g fill="none" stroke="#ffa500">`;
            // A line of text scribbled as one squiggle over and over: the read line goes on at the first, and the cut takes the whole row.
            const row = Array.from({ length: 14 }, (_, i) => `<path d="M${560 + i * 10} 400 ${565 + i * 10} 404 ${561 + i * 10} 410 ${557 + i * 10} 406 ${561 + i * 10} 404 ${565 + i * 10} 400"/>`);
            jest.mocked(engine.generate).mockImplementation(async (_id: string, request: { prefix: string }, handlers: GenerationHandlers) => {
                handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
                // The row shows only once it is a few squiggles long.
                const texts = request.prefix ? [`<path d="M100 600H400"/></g></svg>`] : [head + row[0], row.slice(1).join("")];
                texts.forEach((text) => handlers.onText(text, 900));
                handlers.onDone({ tokens: 900, ms: 900, stopped: !request.prefix });
            });
            const started = runner.start();
            await settle();
            release();
            await started;
            while (!feeds.some((line) => line.text.startsWith("done:"))) await settle();
            expect(engine.generate).toHaveBeenCalledTimes(2);
            const texts = sent.filter(({ type }) => type === "command:scene:add-drawdy-elements").flatMap(({ req }) => (req.elements as { type: string; text?: string }[]).filter((element) => element.type === "text"));
            expect(texts.map((element) => element.text)).toEqual(["Hello world"]);
            expect(feeds.at(-1)?.text).toMatch(/^done: \d strokes?, 1 label$/);
        } finally {
            restore();
        }
    });

    it("mends a read line's doubted letter from the model's text: before it goes on the board, or on it", async () => {
        const restore = decodingPhotos();
        try {
            const quad: Quad = [
                [20, 20],
                [220, 20],
                [220, 44],
                [20, 44],
            ];
            const reading: Reading = { picture: { width: 400, height: 300 }, lines: [{ quad, text: "Hello wor1d", sureness: 0.97, doubts: [9] }], unread: [] };
            const head = `<svg viewBox="0 0 400 300"><path d="M10 150H200" stroke="#000" stroke-width="2"/>`;
            const text = `<text x="22" y="40" font-size="20">Helo world</text></svg>`;
            /** Draws the board with the model's text coming `later` or at once, and tells what went to the board. */
            const drawn = async (later: boolean) => {
                const { runner, engine, reader, feeds, sent, release } = setup();
                jest.mocked(reader.read).mockImplementation(async () => reading);
                jest.mocked(engine.generate).mockImplementation(async (_id: string, _request: unknown, handlers: GenerationHandlers) => {
                    handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
                    handlers.onText(head, 20);
                    // Long enough for the read line to go onto the board.
                    if (later) await new Promise((resolve) => setTimeout(resolve, 400));
                    handlers.onText(text, 10);
                    handlers.onDone({ tokens: 30, ms: 900, stopped: false });
                });
                const started = runner.start();
                await settle();
                release();
                await started;
                while (!feeds.some((line) => line.text.startsWith("done:"))) await settle();
                const added = sent.filter(({ type }) => type === "command:scene:add-drawdy-elements").flatMap(({ req }) => req.elements as { type: string; text?: string; drawdyElementId: string }[]);
                const updates = sent.filter(({ type }) => type === "command:scene:update-drawdy-elements").flatMap(({ req }) => req.updates as unknown[]);
                return { label: added.find((element) => element.type === "text"), updates, feeds };
            };
            const atOnce = await drawn(false);
            expect(atOnce.label?.text).toBe("Hello world");
            expect(atOnce.updates).toEqual([]);
            const later = await drawn(true);
            expect(later.label?.text).toBe("Hello wor1d");
            expect(later.updates).toEqual([{ drawdyElementId: later.label?.drawdyElementId, properties: { text: "Hello world" } }]);
            expect(later.feeds.map((line) => line.text)).toContain('mended "wor1d" → "world"');
        } finally {
            restore();
        }
    });

    it("draws with the model's words alone when the reader fails", async () => {
        const restore = decodingPhotos();
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const { runner, engine, reader, feeds, release } = setup();
            jest.mocked(reader.read).mockRejectedValue(new Error("the word reader stopped responding"));
            jest.mocked(engine.generate).mockImplementation(async (_id: string, _request: unknown, handlers: GenerationHandlers) => {
                handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, heat: null, promptTokens: 1000 });
                handlers.onText(`<svg viewBox="0 0 400 300"><text x="22" y="40" font-size="20">Hello world</text></svg>`, 30);
                handlers.onDone({ tokens: 30, ms: 900, stopped: false });
            });
            const started = runner.start();
            await settle();
            release();
            await started;
            await settle();
            const texts = feeds.map((line) => line.text);
            expect(texts).toContain("words not read");
            expect(texts.at(-1)).toMatch(/^done: 0 strokes, 1 label$/);
        } finally {
            warn.mockRestore();
            restore();
        }
    });

    it("keeps nothing without the debug flag", async () => {
        const { runner, stored, release } = setup();
        const started = runner.start();
        await settle();
        runner.stop();
        release();
        await started;
        await settle();
        expect(stored).toEqual({});
    });
});
