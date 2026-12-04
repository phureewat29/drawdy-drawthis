/**
 * The slice of the transformers.js 4 API Draw This! uses. The library itself is
 * loaded at runtime (see engine.ts), so only these types are compiled in.
 */

export type ProgressInfo =
    | { status: "progress_total"; loaded: number; total: number }
    | { status: "progress"; file: string; loaded: number; total: number }
    | { status: string };

export type Tokenizer = unknown;

export type Processor = {
    (image: RawImage, text: string): Promise<Record<string, unknown>>;
    tokenizer: Tokenizer;
};

export type StoppingCriteria = { interrupt(): void; reset(): void; interrupted: boolean };

export type Streamer = unknown;

export type GenerateOptions = Record<string, unknown> & {
    max_new_tokens: number;
    do_sample: boolean;
    temperature?: number;
    repetition_penalty?: number;
    streamer: Streamer;
    stopping_criteria: StoppingCriteria[];
};

export type Model = {
    generate(options: GenerateOptions): Promise<unknown>;
    dispose(): Promise<unknown>;
};

export type RawImage = { width: number; height: number };

/** What transformers.js expects of `env.customCache` (a Web Cache subset). */
export type CustomCache = {
    match(key: string): Promise<Response | undefined>;
    put(key: string, response: Response): Promise<void>;
};

export type PretrainedOptions = {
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
