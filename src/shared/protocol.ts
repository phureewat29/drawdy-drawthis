// The models run in the webview, not the driver: Drawdy starts drivers from `blob:` URLs in an opaque frame,
// which gets no WebGPU, while a webview (a sandboxed `srcdoc` frame of a secure page) does.

import type { FeedLine } from "../lib/feed.ts";
import * as g from "../lib/guard.ts";
import type { Size } from "../lib/read/lines.ts";
import type { StripBatch } from "../lib/read/strips.ts";

export type ModelFile = { path: string; size: number };

// Pinned to a revision so files cached on the device never go stale. Half precision where the GPU supports
// `shader-f16`, full elsewhere. Sizes are exact, for honest progress.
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

// Each pinned to a revision. The recogniser's settings file (inference.yml) lists its letters.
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

const precision = g.oneOf(["fp16", "fp32"] as const);
type Precision = g.Infer<typeof precision>;

export const downloadSize = (precision: Precision): number =>
    [...MODEL.shared, ...MODEL[precision].files, ...READER.detector.files, ...READER.recogniser.files].reduce((sum, f) => sum + f.size, 0);

/** Loaded at runtime (the marketplace bans npm imports) through the webview's import map: the browser refuses it unless it matches `integrity`. */
export const TRANSFORMERS = {
    url: "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js",
    integrity: "sha256-i1oxcfiHa6srGCCn1l64dijj0wu16oW53TmOdus03ss=",
} as const;

export type Crop = { topLeft: [number, number]; bottomRight: [number, number] };

export type WebviewConfig = {
    model: typeof MODEL;
    reader: typeof READER;
    downloadBytes: Record<Precision, number>;
};

const engineState = g.union(
    /** `precision`: the weights this GPU will use, once known. */
    g.object({ phase: g.literal("idle"), precision: g.optional(precision) }),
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

// The model reads the picture scaled to `scaled`. `heat`: the hotter temperature a retry starts at.
// `promptTokens` counts picture and kept SVG.
const genInfo = g.object({
    picture: size,
    scaled: size,
    temperature: g.number,
    heat: g.nullable(g.number),
    promptTokens: g.nullable(g.number),
});
export type GenInfo = g.Infer<typeof genInfo>;

export type Tone = "info" | "success" | "error";

export type SelectionInfo = { kind: "none" } | { kind: "image" } | { kind: "elements"; count: number };

export type RunPhase = "reading" | "drawing" | "done" | "stopped" | "failed";

export type RunInfo = {
    id: string;
    phase: RunPhase;
    /** Board elements drawn so far, `labels` of them text. */
    elements: number;
    labels: number;
    startedAt: number;
    endedAt?: number;
    /** For the panel: why it stopped early or failed. */
    message?: string;
    /** Whether Remove and Select still apply. */
    onBoard: boolean;
};

export type DriverToWebview =
    | { type: "theme"; css: string }
    // engine
    /** Sent only after the user agreed to the download. */
    | { type: "prepare" }
    | {
          type: "generate";
          runId: string;
          image: Blob;
          crop: Crop | null;
          /** SVG the model already wrote, to carry on from. */
          prefix: string;
          /** Retries at the place the model got stuck, 0 for a fresh start: each samples more freely. */
          tries: number;
      }
    | { type: "stop"; runId: string }
    | { type: "forget" }
    // word reader
    /** The detector reads the picture scaled to `size`. */
    | { type: "detect"; runId: string; image: Blob; crop: Crop | null; size: Size }
    /** Strips are cut from the picture taken as `picture` pixels in size, `height` pixels tall (see `lib/read/strips.ts`). */
    | { type: "recognise"; runId: string; image: Blob; crop: Crop | null; picture: Size; height: number; batches: StripBatch[] }
    | { type: "store-got"; requestId: number; value: Record<string, unknown> | null }
    /** `ok` is false when storage refused a write (permission denied, disk full). */
    | { type: "store-done"; requestId: number; ok: boolean }
    // panel
    | { type: "setup"; needed: boolean }
    | { type: "selection"; selection: SelectionInfo }
    | { type: "run"; run: RunInfo | null }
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
    g.object({ type: g.literal("gen-started"), runId: g.string, info: genInfo }),
    g.object({ type: g.literal("svg"), runId: g.string, text: g.string, tokens: g.number }),
    g.object({ type: g.literal("gen-done"), runId: g.string, tokens: g.number, stopped: g.boolean }),
    g.object({ type: g.literal("gen-failed"), runId: g.string, message: g.string }),
    g.object({ type: g.literal("forgotten") }),
    // word reader
    /** How likely each pixel of the detector's input lies on writing, from 0 to 255. */
    g.object({ type: g.literal("detected"), runId: g.string, map: g.object({ width: g.number, height: g.number, data: g.instanceOf(Uint8Array) }) }),
    /** One answer per strip, in the order asked; `settings` lists the letters. */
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
