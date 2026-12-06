import { detectorSize, findLines, type Size } from "../lib/read/lines.ts";
import { readingFrom, type Reading } from "../lib/read/reading.ts";
import { batchesOf, STRIP } from "../lib/read/strips.ts";
import type { Crop, DriverToWebview, WebviewToDriver } from "../shared/protocol.ts";
import type { Channel } from "./channel.ts";
import { ENGINE_MESSAGES } from "./engine-client.ts";

type ReadRequest = {
    image: Blob;
    crop: Crop | null;
    /** The size of the part of the picture that shows, in its own pixels. */
    picture: Size;
};

export type ReaderClient = {
    /** Rejects if the reader fails, goes quiet or is stopped: the drawing can go on without the words. */
    read: (runId: string, request: ReadRequest) => Promise<Reading>;
    stop: (runId: string) => void;
};

/** The picture model's messages count as heard too, since the reader waits its turn behind it; its own models load in seconds. */
const SILENCE_LIMIT_MS = 120_000;

type Question = Extract<DriverToWebview, { type: "detect" | "recognise" }>;
type Answer = Extract<WebviewToDriver, { type: "detected" | "recognised" | "read-failed" }>;

const isAnswer = (message: WebviewToDriver): message is Answer =>
    message.type === "detected" || message.type === "recognised" || message.type === "read-failed";

type Owed = { answer: (answer: Answer) => void; heard: () => void; stop: () => void };

/** The webview runs the word reader's two models; where the lines are and what they say is worked out here (see `lib/read`). */
export const createReaderClient = ({ channel }: { channel: Channel }): ReaderClient => {
    const owed = new Map<string, Owed>();
    channel.subscribe((message) => {
        if (isAnswer(message)) return owed.get(message.runId)?.answer(message);
        if (ENGINE_MESSAGES.has(message.type)) owed.forEach((question) => question.heard());
    });

    const ask = (question: Question): Promise<Answer> =>
        new Promise((resolve, reject) => {
            const { runId } = question;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const close = () => {
                clearTimeout(timer);
                owed.delete(runId);
            };
            const giveUp = (why: string) => {
                close();
                reject(new Error(why));
            };
            const heard = () => {
                clearTimeout(timer);
                timer = setTimeout(() => giveUp("the word reader stopped responding"), SILENCE_LIMIT_MS);
            };
            owed.set(runId, {
                heard,
                stop: () => giveUp("the reading was stopped"),
                answer: (answer) => {
                    close();
                    resolve(answer);
                },
            });
            heard();
            channel.post(question);
        });

    const failure = (answer: Answer) => new Error(answer.type === "read-failed" ? answer.message : `the word reader answered ${answer.type}`);

    return {
        read: async (runId, { image, crop, picture }) => {
            await channel.ensure();
            const detected = await ask({ type: "detect", runId, image, crop, size: detectorSize(picture) });
            if (detected.type !== "detected") throw failure(detected);
            const { map } = detected;
            if (map.data.length !== map.width * map.height) throw new Error("the word reader's map has the wrong size");
            const boxes = findLines(map, picture);
            const batches = batchesOf(boxes);
            if (batches.length === 0) return { picture, lines: [], unread: [] };
            const recognised = await ask({ type: "recognise", runId, image, crop, picture, height: STRIP.height, batches });
            if (recognised.type !== "recognised") throw failure(recognised);
            return readingFrom(picture, boxes, batches, recognised.lines, recognised.settings);
        },
        stop: (runId) => owed.get(runId)?.stop(),
    };
};
