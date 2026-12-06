/**
 * Messages between the driver (Drawdy's extension worker) and the Draw This!
 * webview, which hosts the panel, the picture model and the word reader.
 *
 * The models run in the webview because Drawdy starts drivers from `blob:`
 * URLs in an opaque frame, which get no WebGPU, while a webview (a sandboxed
 * `srcdoc` frame of a secure page) does.
 *
 * Messages from the webview are checked at runtime with `webviewToDriver`
 * before the driver acts on them.
 */

import type { FeedLine } from "../lib/feed.ts";
import * as g from "../lib/guard.ts";
import type { Size } from "../lib/read/lines.ts";
import type { StripBatch } from "../lib/read/strips.ts";

export type ModelFile = { path: string; size: number };

/**
 * The image-to-SVG model, as an ONNX build for transformers.js, pinned to a
 * revision so files cached on the device can never go stale.
 *
 * Two sets of weights: half precision where the GPU supports `shader-f16`,
 * full precision elsewhere. Sizes are exact, for honest progress.
 */
export const MODEL = {
    id: "linoyts/Unlimited-SVG-ONNX",
    revision: "d9f71597c0b90fbb71db3997aaeb00dadf68bc61",
    shared: [
        { path: "config.json", size: 1477 },
        { path: "generation_config.json", size: 87 },
        { path: "preprocessor_config.json", size: 470 },
        { path: "processor_config.json", size: 126 },
        { path: "special_tokens_map.json", size: 801 },
        { path: "tokenizer.json", size: 10350376 },
        { path: "tokenizer_config.json", size: 760325 },
    ],
    fp16: {
        dtype: { vision_encoder: "fp16", embed_tokens: "q4f16", decoder_model_merged: "q4f16" },
        files: [
            { path: "onnx/vision_encoder_fp16.onnx", size: 1372993 },
            { path: "onnx/vision_encoder_fp16.onnx_data", size: 838978560 },
            { path: "onnx/embed_tokens_q4f16.onnx", size: 594 },
            { path: "onnx/embed_tokens_q4f16.onnx_data", size: 93081600 },
            { path: "onnx/decoder_model_merged_q4f16.onnx", size: 131898 },
            { path: "onnx/decoder_model_merged_q4f16.onnx_data", size: 1569238528 },
        ],
    },
    fp32: {
        dtype: { vision_encoder: "fp32", embed_tokens: "q4", decoder_model_merged: "q4" },
        files: [
            { path: "onnx/vision_encoder.onnx", size: 1368963 },
            { path: "onnx/vision_encoder.onnx_data", size: 1677961216 },
            { path: "onnx/embed_tokens_q4.onnx", size: 581 },
            { path: "onnx/embed_tokens_q4.onnx_data", size: 103424000 },
            { path: "onnx/decoder_model_merged_q4.onnx", size: 127832 },
            { path: "onnx/decoder_model_merged_q4.onnx_data", size: 1750711296 },
        ],
    },
} as const;

/**
 * The word reader's two models, as plain ONNX files, each pinned to a
 * revision: a detector that finds the lines of writing in a picture, and a
 * recogniser that reads each line. The recogniser's settings file lists
 * its letters.
 */
export const READER = {
    detector: {
        id: "PaddlePaddle/PP-OCRv6_medium_det_onnx",
        revision: "61323801669c338b7891481ec7bac61ce31b576a",
        files: [{ path: "inference.onnx", size: 62032837 }],
    },
    recogniser: {
        id: "PaddlePaddle/PP-OCRv6_medium_rec_onnx",
        revision: "50c7eacafc52fa7bcf4194e8cd08e46f8558504b",
        files: [
            { path: "inference.onnx", size: 76554979 },
            { path: "inference.yml", size: 150580 },
        ],
    },
} as const;

export type Precision = "fp16" | "fp32";

/** Total download for a precision, in bytes: the picture model at that precision, and the word reader. */
export const downloadSize = (precision: Precision): number =>
    [...MODEL.shared, ...MODEL[precision].files, ...READER.detector.files, ...READER.recogniser.files].reduce((sum, f) => sum + f.size, 0);

/** Loaded at runtime (the marketplace bans npm imports) and hash-checked. */
export const TRANSFORMERS = {
    url: "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js",
    sha256: "8b5a3171f8876bab2b1820a7d65eb87628e3d30bb5ea85b9dd398e76eb34decb",
} as const;

export type Crop = { topLeft: [number, number]; bottomRight: [number, number] };

export type WebviewConfig = {
    model: typeof MODEL;
    reader: typeof READER;
    transformers: typeof TRANSFORMERS;
    /** Bytes to download for each precision of weights. */
    downloadBytes: Record<Precision, number>;
};

const precision = g.oneOf(["fp16", "fp32"] as const);

export const engineState = g.union(
    /** Not loaded; `precision` is the weights this GPU will use, once known. */
    g.object({ phase: g.literal("idle"), precision: g.optional(precision) }),
    /** This browser can't run the model; `reason` says why, for the panel. */
    g.object({ phase: g.literal("unsupported"), reason: g.string }),
    g.object({
        phase: g.literal("downloading"),
        loaded: g.number,
        total: g.number,
    }),
    g.object({
        phase: g.literal("loading"),
        /** 0..1, or null while ONNX Runtime prepares the GPU (no measure). */
        progress: g.nullable(g.number),
        detail: g.string,
    }),
    g.object({ phase: g.literal("ready"), precision, loadMs: g.number }),
    g.object({ phase: g.literal("error"), message: g.string })
);
export type EngineState = g.Infer<typeof engineState>;

const size = g.object({ width: g.number, height: g.number });

/**
 * How the engine set out on a drawing, for the live feed: the picture's
 * size, scaled to `scaled` and centred on a grey square `side` wide as the
 * model reads it, the temperature it samples at, the higher one it starts
 * at for `heat.tokens` tokens after a loop, and the prompt's length in
 * tokens (picture and kept SVG), when the processor tells it.
 */
export const genInfo = g.object({
    picture: size,
    scaled: size,
    side: g.number,
    temperature: g.number,
    heat: g.nullable(g.object({ temperature: g.number, tokens: g.number })),
    promptTokens: g.nullable(g.number),
});
export type GenInfo = g.Infer<typeof genInfo>;

export type Tone = "info" | "success" | "error";

/** What the driver knows about the selection, for the panel's Draw button. */
export type SelectionInfo = { kind: "none" } | { kind: "image" } | { kind: "elements"; count: number };

export type RunPhase = "reading" | "drawing" | "done" | "stopped" | "failed";

export type RunInfo = {
    id: string;
    phase: RunPhase;
    /** SVG elements drawn so far, and the board elements they became, `labels` of them text. */
    shapes: number;
    elements: number;
    labels: number;
    startedAt: number;
    /** Set once finished. */
    endedAt?: number;
    /** Why it stopped early or failed, in words for the panel. */
    message?: string;
    /** Whether its elements are still on the board (Remove and Select apply). */
    onBoard: boolean;
};

export type DriverToWebview =
    | { type: "theme"; css: string }
    // engine
    /** Downloads what is missing (only after the user agreed) and loads the model. */
    | { type: "prepare" }
    | {
          type: "generate";
          runId: string;
          image: Blob;
          crop: Crop | null;
          /** SVG the model already wrote, to carry on from rather than start over. */
          prefix: string;
          /** Retries running at the place the model got stuck, 0 for a fresh start: each samples more freely. */
          tries: number;
      }
    | { type: "stop"; runId: string }
    /** Deletes the downloaded models from this device. */
    | { type: "forget" }
    // word reader
    /** Asks where the picture's writing is: the detector reads the picture scaled to `size`. */
    | { type: "detect"; runId: string; image: Blob; crop: Crop | null; size: Size }
    /**
     * Asks what the lines say: each strip is cut from the picture, taken as
     * `picture` pixels in size, `height` pixels tall (see `lib/read/strips.ts`).
     */
    | { type: "recognise"; runId: string; image: Blob; crop: Crop | null; picture: Size; height: number; batches: StripBatch[] }
    | { type: "store-got"; requestId: number; value: Record<string, unknown> | null }
    /** `ok` is false when storage refused a write (permission denied, disk full). */
    | { type: "store-done"; requestId: number; ok: boolean }
    // panel
    | { type: "setup"; needed: boolean }
    | { type: "selection"; selection: SelectionInfo }
    | { type: "run"; run: RunInfo | null }
    /** New lines of the drawing's live feed, oldest first. */
    | { type: "feed"; runId: string; lines: FeedLine[] }
    | { type: "notice"; text: string; tone: Tone };

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const webviewToDriver = g.union(
    g.object({ type: g.literal("ready") }),
    // engine
    g.object({ type: g.literal("engine-state"), state: engineState }),
    g.object({ type: g.literal("store-get"), requestId: g.number, key: g.string }),
    g.object({ type: g.literal("store-put"), requestId: g.number, key: g.string, value: record }),
    g.object({ type: g.literal("store-delete"), requestId: g.number, key: g.string }),
    /** The model began writing. */
    g.object({ type: g.literal("gen-started"), runId: g.string, info: genInfo }),
    /** The next piece of SVG text. */
    g.object({ type: g.literal("svg"), runId: g.string, text: g.string, tokens: g.number }),
    g.object({ type: g.literal("gen-done"), runId: g.string, tokens: g.number, ms: g.number, stopped: g.boolean }),
    g.object({ type: g.literal("gen-failed"), runId: g.string, message: g.string }),
    g.object({ type: g.literal("forgotten") }),
    // word reader
    /** The detector's answer: how likely each pixel of its input lies on writing, from 0 to 255. */
    g.object({ type: g.literal("detected"), runId: g.string, map: g.object({ width: g.number, height: g.number, data: g.instanceOf(Uint8Array) }) }),
    /** The recogniser's answer for each strip, in the order asked, and its settings file, which lists its letters. */
    g.object({
        type: g.literal("recognised"),
        runId: g.string,
        lines: g.arrayOf(g.object({ letters: g.arrayOf(g.number), likelihoods: g.arrayOf(g.number) })),
        settings: g.string,
    }),
    g.object({ type: g.literal("read-failed"), runId: g.string, message: g.string }),
    g.object({ type: g.literal("log"), level: g.oneOf(["info", "warn", "error"] as const), message: g.string }),
    // panel
    /** The user agreed to the one-time download. */
    g.object({ type: g.literal("download") }),
    g.object({ type: g.literal("draw") }),
    g.object({ type: g.literal("stop-run") }),
    g.object({ type: g.literal("remove-run") }),
    g.object({ type: g.literal("forget-model") })
);
export type WebviewToDriver = g.Infer<typeof webviewToDriver>;
