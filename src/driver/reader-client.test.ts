import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { DriverToWebview, WebviewToDriver } from "../shared/protocol.ts";
import type { Channel } from "./channel.ts";
import { createReaderClient } from "./reader-client.ts";

/** A channel to a webview that never answers by itself: `say` speaks for it. */
const setup = () => {
    const posted: DriverToWebview[] = [];
    const handlers: ((message: WebviewToDriver) => void)[] = [];
    const channel = {
        ensure: async () => {},
        post: (message: DriverToWebview) => posted.push(message),
        subscribe: (handler: (message: WebviewToDriver) => void) => handlers.push(handler),
    } as unknown as Channel;
    const say = (message: WebviewToDriver) => handlers.forEach((handler) => handler(message));
    return { reader: createReaderClient({ channel }), posted, say };
};

/** Lets pending promises run, under fake timers too. */
const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

const PICTURE = { width: 640, height: 480 };
const REQUEST = { image: new Blob(), crop: null, picture: PICTURE };
/** The recogniser's letters: blank, a, b, c, space. */
const SETTINGS = ["PostProcess:", "  character_dict:", "  - a", "  - b", "  - c", ""].join("\n");

/** A detector's map of a 992 × 736 input with one line of writing across its middle. */
const mapWithOneLine = () => {
    const [width, height] = [992, 736];
    const data = new Uint8Array(width * height);
    for (let y = 350; y < 380; y++) data.fill(230, y * width + 200, y * width + 700);
    return { width, height, data };
};

describe("the driver's word reader", () => {
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => void jest.useRealTimers());

    it("asks where the writing is, then what each line says, and spells the answer", async () => {
        const { reader, posted, say } = setup();
        const read = reader.read("run1", REQUEST);
        await settle();
        expect(posted).toEqual([{ type: "detect", runId: "run1", image: REQUEST.image, crop: null, size: { width: 992, height: 736 } }]);
        say({ type: "detected", runId: "run1", map: mapWithOneLine() });
        await settle();
        const asked = posted[1];
        expect(asked).toMatchObject({ type: "recognise", runId: "run1", picture: PICTURE, height: 48 });
        if (asked.type !== "recognise") throw new Error("no lines to read");
        expect(asked.batches.map((batch) => batch.strips.length)).toEqual([1]);
        // The line says "cab": each letter held over two steps, with blanks between, the c in some doubt.
        say({ type: "recognised", runId: "run1", lines: [{ letters: [0, 3, 3, 0, 1, 0, 2, 2], likelihoods: [1, 0.85, 0.8, 1, 1, 1, 1, 0.9] }], settings: SETTINGS });
        const reading = await read;
        expect(reading.picture).toEqual(PICTURE);
        expect(reading.lines).toEqual([{ quad: expect.any(Array), text: "cab", sureness: expect.closeTo(0.95), doubts: [0] }]);
        // Its box is the writing's, in the picture's own pixels: the map's 200–700 by 350–380, scaled by 640/992,
        // and cut along the line to the letters, which were read from an eighth of the way to three quarters.
        const [[left, top], , [right, bottom]] = reading.lines[0].quad;
        expect([top < 228, bottom > 247, top > 200, bottom < 275]).toEqual([true, true, true, true]);
        expect([left > 129, left < 200, right > 380, right < 451]).toEqual([true, true, true, true]);
    });

    it("reads no lines from a picture with no writing, without asking the recogniser", async () => {
        const { reader, posted, say } = setup();
        const read = reader.read("run1", REQUEST);
        await settle();
        say({ type: "detected", runId: "run1", map: { width: 992, height: 736, data: new Uint8Array(992 * 736) } });
        expect(await read).toEqual({ picture: PICTURE, lines: [], unread: [] });
        expect(posted).toHaveLength(1);
    });

    it("fails when the reader says it failed, or answers with a map of the wrong size", async () => {
        const { reader, say } = setup();
        const failed = reader.read("run1", REQUEST);
        await settle();
        say({ type: "read-failed", runId: "run1", message: "no WebGPU here" });
        await expect(failed).rejects.toThrow("no WebGPU here");
        const short = reader.read("run2", REQUEST);
        await settle();
        say({ type: "detected", runId: "run2", map: { width: 992, height: 736, data: new Uint8Array(10) } });
        await expect(short).rejects.toThrow("wrong size");
    });

    it("gives up on a webview gone quiet, but waits while the picture model shows it is at work", async () => {
        const { reader, say } = setup();
        const read = reader.read("run1", REQUEST);
        const outcome = jest.fn();
        read.then(outcome, outcome);
        await settle();
        // The model loads for three minutes, reporting as it goes.
        for (let i = 0; i < 6; i++) {
            jest.advanceTimersByTime(30_000);
            say({ type: "engine-state", state: { phase: "loading", progress: i / 6, detail: "Loading the model" } });
        }
        await settle();
        expect(outcome).not.toHaveBeenCalled();
        jest.advanceTimersByTime(120_000);
        await settle();
        expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ message: "the word reader stopped responding" }));
    });

    it("gives up on a reading that is stopped, and ignores its late answer", async () => {
        const { reader, say } = setup();
        const read = reader.read("run1", REQUEST);
        await settle();
        reader.stop("run1");
        await expect(read).rejects.toThrow("stopped");
        expect(() => say({ type: "detected", runId: "run1", map: mapWithOneLine() })).not.toThrow();
        // Stopping a reading that is not owed does nothing.
        expect(() => reader.stop("run9")).not.toThrow();
    });
});
