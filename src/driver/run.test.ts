import { describe, expect, it, jest } from "@jest/globals";
import type { FeedLine } from "../lib/feed.ts";
import type { RunInfo } from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";
import type { EngineClient, GenerationHandlers } from "./engine-client.ts";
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
    const call = async (type: string, req: { key?: string; payload?: Record<string, unknown> } = {}) => (answers[type] ?? (() => ({})))(req);
    const ddp = { driverId: "a.drawthis", call, tryCall: (type: string) => call(type).catch(() => null) } as unknown as Ddp;
    const engine = { generate: jest.fn(async () => {}), stop: jest.fn(), state: () => ({ phase: "idle" }) } as unknown as EngineClient;
    const reports: (RunInfo | null)[] = [];
    const notices: string[] = [];
    const feeds: FeedLine[] = [];
    let id = 0;
    const runner = createRunner({
        ddp,
        generateId: () => `id${id++}`,
        engine,
        report: (run) => reports.push(run),
        feed: (_, lines) => feeds.push(...lines),
        notify: (text) => notices.push(text),
        theme: () => "dark",
    });
    return { runner, engine, reports, notices, feeds, stored, release: () => release() };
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
            handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, promptTokens: 1000 });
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
            "photo unreadable, pens keep the model's colours",
            "picture 400×300 → 2048×1536 on a 2048² grey square",
            "writing at temperature 0.2, prompt 1,000 tokens",
            expect.stringMatching(/^first SVG after 0\.\d s$/),
            expect.stringMatching(/^<svg> 400×300 → \d+×\d+ on the board$/),
            expect.stringMatching(/^path 2 pts → 1 stroke w[\d.]+ ink$/),
            "</svg> closed after 1 element",
            expect.stringMatching(/^wrote 30 tokens, 86 chars in 0\.\d s(, [\d.]+ tok\/s)?$/),
            "+1 stroke → 1 on the board",
            "done: 1 stroke, 0 labels from 1 element in 0:00",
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
        // One tag without end: the guard cuts before it, while the letters still wait for a label.
        const runaway = `<path d="M0 0${" L1 1".repeat(700)}`;
        const circles = [0, 1, 2].map((i) => `<circle cx="${250 + i * 40}" cy="150" r="10"/>`).join("");
        jest.mocked(engine.generate).mockImplementation(async (_id: string, request: { prefix: string }, handlers: GenerationHandlers) => {
            handlers.onStarted({ picture: { width: 400, height: 300 }, scaled: { width: 2048, height: 1536 }, side: 2048, temperature: 0.2, promptTokens: 1000 });
            handlers.onText(request.prefix ? circles + `</g></svg>` : head + letters + runaway, 900);
            handlers.onDone({ tokens: 900, ms: 900, stopped: true });
        });
        const started = runner.start();
        await settle();
        release();
        await started;
        await settle();
        const texts = feeds.map((line) => line.text);
        expect(texts).toContain("7 held strokes drawn: no words landed on them");
        expect(texts.at(-1)).toMatch(/^done: 10 strokes, 0 labels/);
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
