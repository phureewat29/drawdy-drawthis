import type { DriverToWebview, WebviewConfig, WebviewToDriver } from "../shared/protocol.ts";
import type { Depot, Repo } from "./depot.ts";
import type { PlainModel, Tensor, Transformers } from "./transformers.ts";

type ReaderDeps = {
    config: WebviewConfig;
    post: (message: WebviewToDriver) => void;
    depot: Depot;
    enqueue: (job: () => Promise<unknown>) => void;
};

type Reader = {
    handle: (message: Extract<DriverToWebview, { type: "detect" | "recognise" }>) => void;
};

/**
 * The word reader's detector, which marks where writing is, and recogniser, which names the letters
 * along each line. The driver works out the lines and the words from their answers (see `lib/read`).
 * Self-contained: the driver serializes this function into the webview, so it may use only its
 * parameters, browser globals and what it defines itself.
 */
export const createReader = ({ config, post, depot, enqueue }: ReaderDeps): Reader => {
    const { detector: DETECTOR, recogniser: RECOGNISER } = config.reader;
    /** Each model is one plain ONNX file with one input and one output, named so. */
    const MODEL_FILE = "inference";
    const INPUT = "x";
    const OUTPUT = "fetch_name_0";
    /** The recogniser's settings file, which lists its letters. */
    const SETTINGS = "inference.yml";
    const IDLE_UNLOAD_MS = 15 * 60 * 1000;

    const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

    type Loaded = { lib: Transformers; detector: PlainModel; recogniser: PlainModel; settings: string };
    let loading: Promise<Loaded> | null = null;

    const open = async (): Promise<Loaded> => {
        const lib = await depot.library();
        const files = [DETECTOR, RECOGNISER].flatMap((repo) => repo.files.map((file) => ({ repo, file })));
        // The engine's one-time download brings these too; this fetches only what the device lacks.
        await depot.download(files, () => undefined);
        const model = ({ id, revision }: Repo) =>
            lib.PreTrainedModel.from_pretrained(id, {
                // A plain ONNX file has no config of its own: this one says to run it as it is.
                config: { model_type: "custom" },
                revision,
                model_file_name: MODEL_FILE,
                subfolder: "",
                dtype: "fp32",
                device: "webgpu",
            });
        const detector = await model(DETECTOR);
        const recogniser = await model(RECOGNISER);
        const listed = RECOGNISER.files.find((file) => file.path === SETTINGS);
        const settings = listed && (await depot.read({ repo: RECOGNISER, file: listed }));
        if (!settings) throw new Error("the word reader's settings are missing");
        return { lib, detector, recogniser, settings: await settings.text() };
    };
    const load = () => {
        loading ??= open().catch((err: unknown) => {
            loading = null;
            throw err;
        });
        return loading;
    };

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const unload = async () => {
        const loaded = await loading?.catch(() => null);
        loading = null;
        await loaded?.detector.dispose().catch(() => undefined);
        await loaded?.recogniser.dispose().catch(() => undefined);
    };
    const restartIdleTimer = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => enqueue(unload), IDLE_UNLOAD_MS);
    };

    type Canvas = { ctx: CanvasRenderingContext2D; width: number; height: number };
    /** A white canvas: the models were trained on opaque pictures. */
    const canvasOf = (width: number, height: number): Canvas => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.imageSmoothingQuality = "high";
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        return { ctx, width, height };
    };

    /** x, y, width and height of the part of the picture that shows, in its own pixels. */
    const shownPart = (image: ImageBitmap, crop: { topLeft: [number, number]; bottomRight: [number, number] } | null) => {
        const [x0, y0] = crop?.topLeft ?? [0, 0];
        const [x1, y1] = crop?.bottomRight ?? [1, 1];
        return [x0 * image.width, y0 * image.height, Math.max(1, (x1 - x0) * image.width), Math.max(1, (y1 - y0) * image.height)] as const;
    };

    /**
     * Writes RGBA canvas pixels into `target` as the models read them: one plane each of blue,
     * green and red, from -1 to 1. Takes `width` pixels of `rows` rows from row `top`; a plane
     * is `stride` wide and the first begins at `at`.
     */
    const fillPlanes = (rgba: Uint8ClampedArray, canvasWidth: number, top: number, rows: number, width: number, target: Float32Array, at: number, stride: number) => {
        const plane = rows * stride;
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < width; x++) {
                const from = ((top + y) * canvasWidth + x) * 4;
                const to = at + y * stride + x;
                target[to] = rgba[from + 2] / 127.5 - 1;
                target[to + plane] = rgba[from + 1] / 127.5 - 1;
                target[to + 2 * plane] = rgba[from] / 127.5 - 1;
            }
        }
    };

    const run = async (model: PlainModel, input: Tensor): Promise<Tensor> => (await model({ [INPUT]: input }))[OUTPUT];

    const timed = async (step: string, job: () => Promise<void>) => {
        const from = performance.now();
        await job();
        post({ type: "log", level: "info", message: `${step} in ${Math.round(performance.now() - from)} ms` });
    };

    const detect = async ({ runId, image, crop, size }: Extract<DriverToWebview, { type: "detect" }>) => {
        const { lib, detector } = await load();
        const bitmap = await createImageBitmap(image);
        try {
            const { ctx, width, height } = canvasOf(size.width, size.height);
            const [sx, sy, sw, sh] = shownPart(bitmap, crop);
            ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
            const pixels = new Float32Array(3 * width * height);
            fillPlanes(ctx.getImageData(0, 0, width, height).data, width, 0, height, width, pixels, 0, width);
            const map = await run(detector, new lib.Tensor("float32", pixels, [1, 3, height, width]));
            const [rows, columns] = map.dims.slice(-2);
            const data = Uint8Array.from(map.data, (likely) => Math.round(Math.min(1, Math.max(0, likely)) * 255));
            post({ type: "detected", runId, map: { width: columns, height: rows, data } });
        } finally {
            bitmap.close();
        }
    };

    const recognise = async ({ runId, image, crop, picture, height, batches }: Extract<DriverToWebview, { type: "recognise" }>) => {
        const { lib, recogniser, settings } = await load();
        const bitmap = await createImageBitmap(image);
        try {
            const [sx, sy, sw, sh] = shownPart(bitmap, crop);
            const lines: { letters: number[]; likelihoods: number[] }[] = [];
            for (const batch of batches) {
                const count = batch.strips.length;
                const { ctx } = canvasOf(batch.width, height * count);
                batch.strips.forEach((strip, k) => {
                    const [a, b, c, d, e, f] = strip.transform;
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(0, k * height, strip.width, height);
                    ctx.clip();
                    ctx.setTransform(a, b, c, d, e, f + k * height);
                    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, picture.width, picture.height);
                    ctx.restore();
                });
                const rgba = ctx.getImageData(0, 0, batch.width, height * count).data;
                // Past a strip's own width the input stays 0, mid grey, as the recogniser was trained.
                const pixels = new Float32Array(count * 3 * height * batch.width);
                batch.strips.forEach((strip, k) => fillPlanes(rgba, batch.width, k * height, height, strip.width, pixels, k * 3 * height * batch.width, batch.width));
                const answer = await run(recogniser, new lib.Tensor("float32", pixels, [count, 3, height, batch.width]));
                const [, steps, choices] = answer.dims;
                const likely = answer.data;
                for (let k = 0; k < count; k++) {
                    const letters: number[] = [];
                    const likelihoods: number[] = [];
                    for (let step = 0; step < steps; step++) {
                        const from = (k * steps + step) * choices;
                        let best = 0;
                        for (let choice = 1; choice < choices; choice++) if (likely[from + choice] > likely[from + best]) best = choice;
                        letters.push(best);
                        likelihoods.push(likely[from + best]);
                    }
                    lines.push({ letters, likelihoods });
                }
            }
            post({ type: "recognised", runId, lines, settings });
        } finally {
            bitmap.close();
        }
    };

    /** On failure the driver hears, and the drawing goes on with the picture model's words alone. */
    const attempt = (runId: string, job: () => Promise<void>) =>
        enqueue(async () => {
            clearTimeout(idleTimer);
            try {
                await job();
            } catch (err) {
                post({ type: "log", level: "warn", message: `reading failed: ${describe(err)}` });
                post({ type: "read-failed", runId, message: describe(err) });
            } finally {
                restartIdleTimer();
            }
        });

    const handle = (message: Extract<DriverToWebview, { type: "detect" | "recognise" }>) =>
        message.type === "detect"
            ? attempt(message.runId, () => timed(`writing found at ${message.size.width}×${message.size.height}`, () => detect(message)))
            : attempt(message.runId, () => timed(`${message.batches.reduce((sum, batch) => sum + batch.strips.length, 0)} lines read`, () => recognise(message)));

    return { handle };
};
