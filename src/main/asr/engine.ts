/**
 * The speech engines behind the live and final passes (docs/DESIGN.md section 3), as interfaces,
 * so the pipelines are plain code that CI runs against deterministic fakes and the app runs
 * against sherpa-onnx (`sherpa.ts`) and the `akou-diarize` helper (`nemotron.ts`).
 *
 * Every engine works on 16 kHz mono float audio. A `ModelSet` loads each model once per app run
 * and counts the loads (TRAPS "Models loaded twice"); the Silero VAD keeps per-stream state, so
 * there is one VAD per channel, never one per part.
 *
 * `FinalEngine`, `LiveEngine` and `Fuser` are the engine interfaces of
 * docs/research/asr-architecture.md section 2.1: any number of engines decode the same units into
 * `Hypothesis` values that carry per-word confidences and times, and a fuser combines them.
 * Parakeet on sherpa-onnx is the first `FinalEngine` (`RecognizerEngine` over the model set's
 * recognizer). Both final passes decode a span through `decodeUnit` (finalize-worker.ts), and a file
 * job's N-engine pass (ASR-6, `runEngines`) runs a list of engines over the same units and fuses.
 */

import type { Provider } from "../llm/provider.ts";
import type { TermCheck } from "../vocab/bpe-vocab.ts";
import type { DecodeList, ModelKind } from "../vocab/decode-list.ts";
import type { Accelerator } from "./models.ts";
import type { LiveGpuSpec } from "./nemo-speech.ts";

export const ASR_RATE = 16000;

/** One word of a hypothesis. Times are seconds into the decoded unit. */
export interface WordHyp {
  w: string;
  /** 0 to 1, when the engine reports token probabilities. */
  conf?: number;
  t0?: number;
  t1?: number;
}

/** What one engine heard in one unit. */
export interface Hypothesis {
  /** The engine's registry id, written into `seg.model`. */
  engine: string;
  text: string;
  words: WordHyp[];
  lang?: string;
  /**
   * 0 to 1: the engine's confidence in the whole unit, when it reports one (Qwen: exp of the mean
   * log-probability of the text's tokens). Kept for a unit whose words carry no confidence.
   */
  conf?: number;
  /** Decode time, milliseconds. */
  ms: number;
  /** The aligner that put the words' times (Qwen's words, aligner.ts), when one did. */
  aligner?: string;
  /** Why the words have no times, when the engine gives them none and no aligner timed them. */
  untimed?: string;
  /**
   * Milliseconds the aligner took inside this decode: left out of the engine's decode time, so the
   * machine's measured speed on the recognizer (SV-U6) stays the recognizer's own.
   */
  alignMs?: number;
}

/** One unit of the final pass: gained, padded audio and what the call knows about it. */
export interface FinalUnit {
  samples: Float32Array;
  lang: "auto" | string;
  glossary: readonly string[];
  /**
   * The ISO codes an `auto` decode may choose among, over the engine's own list (`asr.languages`):
   * a job's `languages[]`. Absent or empty: the engine's list.
   */
  allowed?: readonly string[];
}

/** An engine of the final pass (`asr.final.engines`). */
export interface FinalEngine {
  /** Registry id, written into `seg.model`. */
  readonly id: string;
  readonly features: {
    confidence: boolean;
    timestamps: boolean;
    glossary: boolean;
    languageId: boolean;
  };
  /**
   * About how much memory the engine holds while loaded, MB, when known: the N-engine pass drops an
   * engine over its memory budget (`asr.memoryBudgetMb`) instead of loading it.
   */
  readonly memoryMb?: number;
  /**
   * The length a file job's pieces are joined up to before this engine decodes them, seconds: an
   * engine priced and paced per request (the `cloud` engine) hears a few long units instead of one
   * per pause. Absent: each piece is a unit.
   */
  readonly unitSeconds?: number;
  load(): Promise<void>;
  unload(): Promise<void>;
  decode(unit: FinalUnit): Promise<Hypothesis>;
}

/** A live token. Append-only: a token is never taken back. */
export interface LiveToken {
  text: string;
  /** Seconds into the stream. */
  t: number;
  conf: number;
}

/**
 * One live stream, kept for the whole call. Token times are seconds on the stream's own timeline:
 * the samples pushed to it, nothing an engine adds itself.
 */
export interface LiveStream {
  /** Appends audio; returns the tokens decoded since the last call. */
  push(samples: Float32Array): LiveToken[];
  /** Decodes everything pushed so far and returns the rest of its tokens; the stream goes on. */
  flush(): LiveToken[];
  close(): void;
  /**
   * For an engine in another process (nemo-speech.ts), whose words come back after `push` returned;
   * all three are absent on an engine that answers at once. `drain` is awaited before a `flush`, so
   * the flush can answer everything pushed.
   */
  drain?(): Promise<void>;
  /** Samples pushed that the engine has not decoded yet. */
  behind?(): number;
  /**
   * Asked before every `push` and `flush`, with the time on the stream (seconds) after which the
   * caller can still change its text. Null, as a rule. When the engine was lost, the tokens another
   * engine gives for the audio since `from`: they take the place of all returned since then.
   */
  recover?(from: number): LiveToken[] | null;
  /** Why no more words can come, once the engine was lost and the other one did not load. */
  failure?(): string | null;
}

/** A streaming engine of the live pass (`asr.live.engine`). */
export interface LiveEngine {
  readonly id: string;
  /** The engine's latency tier (560 or 1120 for Nemotron). */
  readonly tierMs: number;
  readonly languages: readonly string[];
  /** One stream per channel. */
  open(lang: "auto" | string): LiveStream;
}

export type FuserId = "first" | "rover-freq" | "rover-conf" | "llm-pick" | "llm-free";

/** Combines the hypotheses of any number of engines over one unit into one (`asr.fusion`). */
export interface Fuser {
  readonly id: FuserId;
  fuse(
    hyps: readonly Hypothesis[],
    ctx: { lang: string; glossary: readonly string[]; provider?: Provider },
  ): Promise<Hypothesis>;
}

export interface Recognized {
  text: string;
  /** Only models that detect the language report it (Whisper); Parakeet leaves it empty. */
  lang?: string;
  /** Per-word confidences and times, from engines that report them (sherpa-onnx). */
  words?: WordHyp[];
}

export interface Recognizer {
  /** Registry name, written into every `seg` (`parakeet-tdt-0.6b-v3-fp32`). */
  readonly model: string;
  readonly kind: ModelKind;
  /**
   * Decodes one span. `hotwords` is the per-stream list (`createStream(list)`); it is passed only
   * when the model takes hotwords, and never as an empty string.
   */
  decode(samples: Float32Array, hotwords?: string): Recognized;
}

/** Voice activity, one fixed-size window at a time. */
export interface Vad {
  /** Samples per window (512 for Silero at 16 kHz). */
  readonly windowSize: number;
  /** Feeds one window; true while speech is detected. */
  accept(window: Float32Array): boolean;
  /** Clears the stream state (a new part, or audio that skipped ahead). */
  reset(): void;
}

export interface Embedder {
  readonly dim: number;
  embed(samples: Float32Array): Float32Array;
}

export interface DiarizedSpan {
  /** Seconds into the audio given to `process`. */
  start: number;
  end: number;
  speaker: number;
}

/** Who speaks when over a whole stream (the final pass). */
export interface Diarizer {
  /**
   * `withinMs`: the most the whole answer may take, model load included, when the caller has a
   * budget to keep (a call's final pass). A file job passes none.
   */
  process(samples: Float32Array, withinMs?: number): DiarizedSpan[] | Promise<DiarizedSpan[]>;
}

/** Which speaker-label engine a model set runs (`asr.diarizer`). */
export type DiarizerKind = "nemotron" | "embeddings";

/** How Parakeet decodes (`asr.parakeet.decoding`); only `beam` takes hotwords. */
export type ParakeetDecoding = "greedy" | "beam";

/** One speaker active over `[start, end)`, in samples on a stream diarizer's own timeline. */
export interface SpeakerTurn {
  /** The model's speaker index in this stream, numbered by first appearance from 0. */
  speaker: number;
  start: number;
  end: number;
}

/** What a stream diarizer reports, as it decides. */
export interface StreamListener {
  /** Newly decided turns, and the stream position before which every sample is decided. */
  turns(turns: readonly SpeakerTurn[], decided: number): void;
  /** The diarizer stopped for good (its process died, or it refused its model). */
  dead(error: string): void;
}

/**
 * Who speaks when, live (Nemotron at its live latency). Audio is appended to one stream whose
 * speaker state carries from one push to the next, so a speaker keeps its index for as long as
 * the stream lives; results come back through the listener, some time after their audio.
 */
export interface StreamDiarizer {
  /** Appends audio (16 kHz mono) to the stream. */
  push(samples: Float32Array): void;
  /** Resolves once everything pushed so far is decided and reported; rejects if it died. */
  flush(): Promise<void>;
  /** Forgets the stream: the next push starts a new one at sample 0, speakers numbered afresh. */
  reset(): void;
  close(): void;
}

/** The hotwords a decode will use, after the tokenization check (bpe-vocab.ts). */
export interface PreparedHotwords {
  recognizer: Recognizer;
  /** The `createStream` argument, or undefined for none. */
  arg: string | undefined;
  /** Entries in force, in the `vocab.used` form (`term` or `term :N`). */
  entries: string[];
  /** Each logged as an error by the pipelines. */
  dropped: { term: string; reason: string }[];
  /** Anything else about the list the pipelines log at warn (a greedy recognizer takes none). */
  warnings: string[];
  /** Per-term results of the tokenization check, for the log and `akou vocab check`. */
  checks: TermCheck[];
}

export interface ModelSet {
  /** The recognizer's registry name, known before it loads (for the decode list). */
  readonly recognizerModel: string;
  /**
   * The recognizer that will decode with this list, and the list as it will be used. A list whose
   * words the loaded recognizer cannot bias (sherpa-onnx fixes its hotword tokenizer at load) may
   * cost one reload; `loads` counts it.
   */
  prepare(list: DecodeList | null): PreparedHotwords;
  /**
   * Whether the recognizer's files are here, so it can load. False when Parakeet was never
   * downloaded because no chosen setup uses it (model-set.ts): the live pass and dictation then
   * skip loading it ahead of time. Absent: always (a test's set).
   */
  recognizerHere?(): boolean;
  /** A VAD with its own stream state. */
  vad(): Vad;
  embedder(): Embedder;
  /** The final pass's diarizer. */
  diarizer(): Diarizer;
  /**
   * The live speaker labeller when the model set runs a streaming diarizer, else null (live
   * labels then come from embedding clusters).
   */
  streamDiarizer(listener: StreamListener): StreamDiarizer | null;
  /**
   * A streaming engine of the live pass (`asr.live.engine`), loaded on first use; a set holds one
   * at a time. Absent when the set has none: the live pass then re-decodes VAD windows.
   */
  liveEngine?(id: string): LiveEngine;
  /** Awaited before `liveEngine` is asked, by a set whose engine starts a process. Never rejects. */
  liveReady?(id: string): Promise<void>;
  /** Model loads so far, by model. */
  readonly loads: Readonly<Record<string, number>>;
  /**
   * Lets go of every model the set holds and collects them until their native memory is freed; a
   * later use loads them again. sherpa-onnx frees a model only in its finalizer, and a Worker that
   * is terminated before its finalizers run never runs them: a final pass that ended in `terminate`
   * without this kept about 2.7 GB for the life of the app, one more set per pass.
   */
  release?(): Promise<void>;
}

/**
 * A final engine that runs as a llama-server child process (Qwen3-ASR, `qwen.ts`). The Worker that
 * decodes starts and supervises the process; `command` is an own llama-server (`asr.llamaServer`)
 * or a test's fake, else `build` is the pinned download, unpacked on first use.
 */
export interface LlamaEngineSpec {
  kind: "llama-server";
  /** The catalog id (`qwen3-asr-1.7b`). */
  engine: string;
  model: string;
  mmproj: string;
  accelerator: Accelerator;
  command?: readonly string[];
  build?: { dir: string; archives: readonly string[]; platform: string };
  threads?: number;
  /** Layers on the GPU; default every one on a GPU build and none on a CPU build. */
  gpuLayers?: number;
  /** ISO codes the engine may choose among on `auto`; empty for any. */
  languages?: readonly string[];
  /**
   * The word-time aligner (aligner.ts), when it can run here: its GGUF and CrispASR, the image's or
   * an own one (`command`), else the pinned build unpacked on first use. Only a single-engine job
   * on `best` carries it.
   */
  aligner?: {
    engine: string;
    model: string;
    command?: readonly string[];
    build?: { dir: string; archives: readonly string[]; platform: string };
  };
  /** Why a job's words keep no times when there is no aligner, said in the job's warnings. */
  untimed?: string;
}

/**
 * How a Worker gets its models: sherpa-onnx with files from the models folder, or a module that
 * exports `createModels(options)` (the test fakes, which CI uses). `final`, when set, is the engine
 * that decodes a file job's units in place of the model set's recognizer, which then never loads;
 * the model set still gives the VAD and the speaker labels. `fusion`, when set, is the N-engine pass
 * (ASR-6): every engine of its list decodes every unit, one engine at a time, and the fuser joins
 * their words; it takes the place of `final`. `translate`, when set, is the engine of a job's
 * `task=translate` (Canary or Whisper on transcribe-cpp, or a module's `createEngine`), which
 * decodes into English in place of the recognizer and stays loaded across jobs as `final` does.
 */
export type ModelSpec = (
  | {
      kind: "sherpa";
      dir: string;
      cacheDir: string;
      threads?: number;
      /** Default `nemotron`, the setting's default. */
      diarizer?: DiarizerKind;
      /** Default `greedy`, the setting's default. */
      decoding?: ParakeetDecoding;
      /** The `akou-diarize` command, program first (`locateHelper`). */
      diarizeHelper?: readonly string[];
    }
  | { kind: "module"; path: string; model: string; options?: unknown }
) & {
  final?: LlamaEngineSpec;
  fusion?: FusionSpec;
  translate?: TranslateSpec;
  cloud?: CloudEngineSpec;
  /** The live Worker's experimental GPU engine (`asr.live.gpu`); absent: it does not exist. */
  liveGpu?: LiveGpuSpec;
};

/**
 * The `cloud` engine of a file job (cloud.ts): a model behind an OpenAI-style chat route that takes
 * audio. It decodes the job's units in place of the recognizer, as `final` does; the model set
 * still gives the VAD, the speaker labels and, with `fallback` `local`, the recognizer the job
 * falls back to when the cloud fails.
 */
export interface CloudEngineSpec {
  kind: "cloud";
  engine: "cloud";
  /** `asr.cloud.route`: the user's Codex sign-in (`codex`), or an API key (`api`). */
  route: "codex" | "api";
  /** `asr.cloud.url`, checked, without a trailing slash; empty on the Codex route. */
  url: string;
  /** `asr.cloud.model`; on the Codex route, `CODEX_AUDIO_MODEL` when the setting is empty. */
  model: string;
  /** `asr.cloud.apiKey`: never logged, never part of a message; empty on the Codex route. */
  key: string;
  /** `asr.cloud.effort`: the reasoning effort the Codex route asks for. */
  effort: string;
  /**
   * The Codex program, `[path]`; empty when there is none (the unit then says so); absent while
   * unknown, so the engine looks it up in its Worker.
   */
  codex?: string[];
  /** akou's version, which the Codex route introduces itself with. */
  version?: string;
  /** `asr.cloud.annotate`: mark how things were said. */
  annotate: boolean;
  /** `asr.cloud.fallback`. */
  fallback: "local" | "error";
}

/** The engine of a translate job: Canary or Whisper on transcribe-cpp, or a test module's. */
export type TranslateSpec = (
  | { kind: "transcribe-cpp"; engine: string; modelsDir: string }
  | { kind: "module"; path: string; engine: string; options?: unknown }
) & { /** Default transcribe-cpp's `auto`; see `translateBackend`. */ backend?: "cpu" };

/**
 * One engine of the N-engine pass, as the Worker builds it: the model set's recognizer (Parakeet),
 * Qwen on llama-server, Whisper or Canary on transcribe-cpp, or a module's `createEngine(options,
 * engine)` (the test fakes). `memoryMb` is the engine's estimate for the memory budget.
 */
export type FusionEngineSpec = (
  | { kind: "recognizer"; engine: string }
  | LlamaEngineSpec
  | {
      kind: "transcribe-cpp";
      engine: string;
      /** The models folder: the GGUF is `<modelsDir>/<engine>/<file>`. */
      modelsDir: string;
      /** The user's languages (`asr.languages`), forced in this order when a unit has none. */
      languages?: readonly string[];
    }
  | { kind: "module"; path: string; engine: string; options?: unknown }
) & { memoryMb?: number };

/** The N-engine pass of a file job, or of a call's final pass on `fusion` (ASR-6). */
export interface FusionSpec {
  /** `asr.fusion`. */
  fuser: "first" | "rover-freq" | "rover-conf";
  /** In priority order: the order the fuser breaks ties in. */
  engines: readonly FusionEngineSpec[];
  /** The memory budget, MB; an engine whose estimate is over it is dropped. 0 or absent: none. */
  memoryBudgetMb?: number;
  /** Engines the host left out before the pass (a call's: not downloaded), for `final.done`. */
  dropped?: readonly { engine: string; reason: string; units: number | null }[];
}

export async function loadModelSet(spec: ModelSpec): Promise<ModelSet> {
  if (spec.kind === "module") {
    const mod = (await import(spec.path)) as {
      createModels(o: unknown, model: string): ModelSet;
    };
    return mod.createModels(spec.options, spec.model);
  }
  const { SherpaModels } = await import("./sherpa.ts");
  return new SherpaModels(spec);
}

/**
 * A model set's recognizer as a `FinalEngine`: Parakeet on sherpa-onnx in the app, the fake
 * recognizer in CI. It decodes through `prepare`, so the recognizer still loads once per app run
 * whichever path asks for it. It takes no glossary: Parakeet decodes greedy, which takes no
 * hotwords, and the vocabulary applies when reading and after the call.
 */
export class RecognizerEngine implements FinalEngine {
  readonly id: string;
  readonly features = { confidence: true, timestamps: true, glossary: false, languageId: false };
  private rec: Recognizer | null = null;

  constructor(private readonly models: Pick<ModelSet, "recognizerModel" | "prepare">) {
    this.id = models.recognizerModel;
  }

  async load(): Promise<void> {
    this.rec ??= this.models.prepare(null).recognizer;
  }

  async unload(): Promise<void> {
    this.rec = null;
  }

  async decode(unit: FinalUnit): Promise<Hypothesis> {
    await this.load();
    const rec = this.rec as Recognizer;
    const t = performance.now();
    const r = rec.decode(unit.samples);
    const ms = performance.now() - t;
    const h: Hypothesis = { engine: this.id, text: r.text, words: r.words ?? [], ms };
    if (r.lang) h.lang = r.lang;
    return h;
  }
}
