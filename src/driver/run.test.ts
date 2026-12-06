import { describe, expect, it, jest } from "@jest/globals";
import type { RunInfo } from "../shared/protocol.ts";
import type { Ddp } from "./ddp.ts";
import type { EngineClient } from "./engine-client.ts";
import { createRunner } from "./run.ts";

/** Lets pending promises run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A runner on a board with one picture selected, where looking for room
 * beside it waits until `release` is called: the photo decodes alongside,
 * so the run stays where it is while a big photo decodes.
 */
const setup = () => {
    let release = () => {};
    const answers: Record<string, () => unknown> = {
        "command:scene:get-current-selected-drawdy-elements": () => ({ drawdyElementIds: ["picture"] }),
        "command:scene:get-drawdy-elements": () => ({ drawdyElements: [{ id: "picture", type: "image", x: 0, y: 0, width: 400, height: 300 }] }),
        "command:scene:get-image-source": () => ({ blob: new Blob() }),
        "command:scene:query-rect": () => new Promise((resolve) => (release = () => resolve({ drawdyElements: [] }))),
    };
    const call = async (type: string) => (answers[type] ?? (() => ({})))();
    const ddp = { driverId: "a.drawthis", call, tryCall: (type: string) => call(type).catch(() => null) } as unknown as Ddp;
    const engine = { generate: jest.fn(async () => {}), stop: jest.fn() } as unknown as EngineClient;
    const reports: (RunInfo | null)[] = [];
    const notices: string[] = [];
    let id = 0;
    const runner = createRunner({
        ddp,
        generateId: () => `id${id++}`,
        engine,
        report: (run) => reports.push(run),
        notify: (text) => notices.push(text),
        theme: () => "dark",
    });
    return { runner, engine, reports, notices, release: () => release() };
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
