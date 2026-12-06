/** The slice of the transformers.js 4 API in use. The library itself loads at runtime (see depot.ts). */

export type ProgressInfo = { status: "progress_total"; loaded: number; total: number } | { status: string };

type Tokenizer = unknown;

export type Processor = {
    (image: RawImage, text: string): Promise<Record<string, unknown>>;
    tokenizer: Tokenizer;
};

export type StoppingCriteria = { interrupt(): void; interrupted: boolean };

type Streamer = unknown;

/** Changes the scores of the next token, in place: `logits.data` holds one score for each token of the vocabulary. */
export type LogitsProcessor = (ids: unknown, logits: { data: Float32Array }) => { data: Float32Array };

type GenerateOptions = Record<string, unknown> & {
    max_new_tokens: number;
    do_sample: boolean;
    temperature?: number;
    /** Run in order on each token's scores, after the temperature is applied. */
    logits_processor?: LogitsProcessor[];
    repetition_penalty?: number;
    streamer: Streamer;
    stopping_criteria: StoppingCriteria[];
};

export type Model = {
    generate(options: GenerateOptions): Promise<unknown>;
    dispose(): Promise<unknown>;
};

export type RawImage = { width: number; height: number };

/** Numbers in a grid of `dims`, row by row. */
export type Tensor = { dims: number[]; data: Float32Array };

/** A plain ONNX model: tensors in by input name, tensors out by output name. */
export type PlainModel = {
    (inputs: Record<string, Tensor>): Promise<Record<string, Tensor>>;
    dispose(): Promise<unknown>;
};

type PlainModelOptions = {
    config: { model_type: "custom" };
    revision: string;
    /** The file's name without `.onnx`, in `subfolder` of the repo. */
    model_file_name: string;
    subfolder: string;
    dtype: "fp32";
    device: "webgpu";
};

/** What transformers.js expects of `env.customCache`: a subset of the Web Cache API. */
export type CustomCache = {
    match(key: string): Promise<Response | undefined>;
    put(key: string, response: Response): Promise<void>;
};

type PretrainedOptions = {
    revision?: string;
    progress_callback?: (info: ProgressInfo) => void;
    device?: "webgpu";
    dtype?: Record<string, string>;
};

export type Transformers = {
    env: {
        allowLocalModels: boolean;
        allowRemoteModels: boolean;
        useBrowserCache: boolean;
        useCustomCache: boolean;
        customCache: CustomCache | null;
    };
    AutoProcessor: { from_pretrained(id: string, options?: PretrainedOptions): Promise<Processor> };
    AutoModelForImageTextToText: { from_pretrained(id: string, options?: PretrainedOptions): Promise<Model> };
    PreTrainedModel: { from_pretrained(id: string, options: PlainModelOptions): Promise<PlainModel> };
    Tensor: new (type: "float32", data: Float32Array, dims: number[]) => Tensor;
    RawImage: new (data: Uint8ClampedArray, width: number, height: number, channels: number) => RawImage;
    TextStreamer: new (
        tokenizer: Tokenizer,
        options: {
            skip_prompt: boolean;
            skip_special_tokens: boolean;
            callback_function: (text: string) => void;
            token_callback_function: () => void;
        }
    ) => Streamer;
    InterruptableStoppingCriteria: new () => StoppingCriteria;
};
