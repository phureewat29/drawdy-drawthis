/**
 * @jest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { FeedLine } from "../lib/feed.ts";
import type { DriverToWebview, RunInfo } from "../shared/protocol.ts";
import { panelBody } from "./markup.ts";
import { createPanel } from "./panel.ts";

const RUN: RunInfo = { id: "r1", phase: "drawing", shapes: 3, elements: 12, labels: 0, startedAt: Date.now(), onBoard: true };
const line = (text: string, t = 1234): FeedLine => ({ t, kind: "svg", text });

/** A panel past setup, with a picture selected; `send` plays the driver's messages. */
const setup = () => {
    document.body.innerHTML = panelBody("");
    const panel = createPanel({ post: () => {}, document, downloadBytes: { fp16: 2.5e9, fp32: 3.5e9 } });
    const send = (message: DriverToWebview) => panel.dispatch({ type: "driver", message });
    send({ type: "setup", needed: false });
    send({ type: "selection", selection: { kind: "image" } });
    const feed = document.getElementById("feed")!;
    return { send, feed, rows: () => [...feed.children].map((row) => row.textContent) };
};

describe("the live feed", () => {
    // The panel's clock ticks every second while a drawing runs.
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    it("shows each line with its time and kind, newest last", () => {
        const { send, feed, rows } = setup();
        send({ type: "run", run: RUN });
        expect(feed.hidden).toBe(true);
        send({ type: "feed", runId: "r1", lines: [line("first", 3200), { t: 65_400, kind: "board", text: "+3 strokes → 15 on the board" }] });
        expect(feed.hidden).toBe(false);
        expect(rows()).toEqual(["0:03svgfirst", "1:05board+3 strokes → 15 on the board"]);
        expect(feed.lastElementChild!.className).toBe("ln board");
        // The whole line on hover, for one too long for its row.
        expect((feed.lastElementChild as HTMLElement).title).toBe("+3 strokes → 15 on the board");
    });

    it("stays once the drawing ends, and goes with Remove or the next drawing", () => {
        const { send, feed, rows } = setup();
        send({ type: "run", run: RUN });
        send({ type: "feed", runId: "r1", lines: [line("from the first")] });
        send({ type: "run", run: { ...RUN, phase: "done", endedAt: Date.now() } });
        expect(feed.hidden).toBe(false);
        send({ type: "run", run: { ...RUN, phase: "done", endedAt: Date.now(), onBoard: false } });
        expect(feed.hidden).toBe(true);
        send({ type: "run", run: { ...RUN, id: "r2" } });
        send({ type: "feed", runId: "r2", lines: [line("from the second")] });
        expect(feed.hidden).toBe(false);
        expect(rows()).toEqual(["0:01svgfrom the second"]);
    });

    it("keeps the feed of a drawing that drew nothing, to show why", () => {
        const { send, feed } = setup();
        send({ type: "run", run: { ...RUN, elements: 0 } });
        send({ type: "feed", runId: "r1", lines: [line("the model failed")] });
        send({ type: "run", run: { ...RUN, elements: 0, phase: "failed", onBoard: false, endedAt: Date.now() } });
        expect(feed.hidden).toBe(false);
    });

    it("keeps the newest 200 lines on the page", () => {
        const { send, rows } = setup();
        send({ type: "run", run: RUN });
        for (let i = 0; i < 5; i++) send({ type: "feed", runId: "r1", lines: Array.from({ length: 100 }, (_, k) => line(`line ${i * 100 + k}`)) });
        expect(rows()).toHaveLength(200);
        expect(rows()[0]).toBe("0:01svgline 300");
        expect(rows().at(-1)).toBe("0:01svgline 499");
    });

    it("shows the model's words as text, never as markup", () => {
        const { send, feed } = setup();
        send({ type: "run", run: RUN });
        send({ type: "feed", runId: "r1", lines: [line(`"<img src=x onerror=alert(1)>" 9px → label 9px`)] });
        expect(feed.querySelector("img")).toBeNull();
        expect(feed.textContent).toContain("<img src=x onerror=alert(1)>");
    });
});

describe("the status line", () => {
    const status = () => document.getElementById("status-text")!.textContent;

    it("counts strokes and labels apart, as the feed's summary does", () => {
        const { send } = setup();
        send({ type: "run", run: { ...RUN, elements: 244, labels: 49 } });
        expect(status()).toBe("Drawing · 195 strokes, 49 labels");
        send({ type: "run", run: { ...RUN, elements: 244, labels: 49, phase: "done", endedAt: RUN.startedAt + 427_000 } });
        expect(status()).toBe("Done · 195 strokes, 49 labels in 7:07");
    });

    it("names only strokes while there are no labels, one in the singular", () => {
        const { send } = setup();
        send({ type: "run", run: { ...RUN, elements: 1 } });
        expect(status()).toBe("Drawing · 1 stroke");
        send({ type: "run", run: { ...RUN, elements: 13, labels: 1, phase: "stopped", endedAt: Date.now() } });
        expect(status()).toBe("Stopped · 12 strokes, 1 label");
    });
});
