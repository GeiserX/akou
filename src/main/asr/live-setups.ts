/**
 * The live models a user chooses between (`asr.live`, akou-chp.23), with the numbers measured for
 * each (docs/research/asr-architecture.md sections 3.1 and 3.2) and the rule `auto` follows, and
 * the second pass that may review their lines during the call (`asr.review.model`,
 * `asr.review.everySeconds`).
 *
 * | Model      | What writes the live lines                                   | AMI WER |
 * |------------|--------------------------------------------------------------|---------|
 * | `parakeet` | Parakeet re-decoding each pause-cut window (words move back)  | 36.17   |
 * | `nemotron` | streaming Nemotron (a word shown is never taken back)         | 18.80   |
 * | `voxtral`  | listed only: unavailable, with its reason                    |         |
 *
 * `auto` picks `nemotron` when a streaming model is on disk, else `parakeet`. A model whose files
 * are missing is never run: a named one that cannot run falls back the same way and says why.
 *
 * The second pass is the user's choice only, never `auto`'s: every `asr.review.everySeconds`, the
 * utterances Nemotron closed since the last review are decoded again, whole, and their words
 * replace the lines' (upgrade.ts, live-worker.ts). `qwen` runs Qwen on llama-server when its
 * models are here (the window offers it only with a GPU for it and `QWEN_MIN_MEMORY_GB` of memory,
 * `qwenRoom`; chosen elsewhere it runs anyway); `parakeet` decodes each utterance alone on the
 * recognizer the live Worker already holds, and only when Parakeet hears every one of the call's
 * languages. Both review Nemotron's lines, so neither runs on a call whose live model is Parakeet.
 * A review that cannot run is off for the call, with a note saying why.
 *
 * The choice is made when a call takes the recognizer, so a change applies from the next call and
 * a running call keeps its setup.
 */

import { memoryText } from "../../core/memory.ts";
import { type ScoreView, scoreView } from "../server/model-store.ts";
import {
  chooseLiveEngine,
  engineForLanguages,
  isLiveEngine,
  LIVE_ENGINE_IDS,
  LIVE_ENGINES,
  type LiveChoice,
} from "./live-engines.ts";
import { QWEN_ASR } from "./llama-catalog.ts";
import type { Measure, NotMeasured } from "./model-scores.ts";
import { REFERENCE_MACHINE } from "./model-scores.ts";
import { liveModelName, shortModelName } from "./model-text.ts";
import { PARAKEET_LANGUAGES, RECOGNIZER } from "./models.ts";

export { liveModelName, shortModelName };

import { REVIEW_EVERY_MAX, REVIEW_EVERY_MIN, REVIEW_EVERY_SECONDS } from "./upgrade.ts";

export const LIVE_SETUP_IDS = ["nemotron", "parakeet", "voxtral"] as const;
export type LiveSetupId = (typeof LIVE_SETUP_IDS)[number];
/** The live models a call can run. */
export type RunnableSetup = Exclude<LiveSetupId, "voxtral">;
/**
 * The models that can fill the live slot, in the panel's order: every streaming Nemotron, then
 * Parakeet's windows. Each needs a `lines.live` in the catalog (tests/live-setups.test.ts).
 */
export const LIVE_SLOT: readonly string[] = [
  "nemotron-3.5-560",
  "nemotron-3.5-1120",
  "nemotron-en-560",
  ...LIVE_ENGINE_IDS.filter(
    (id) => !["nemotron-3.5-560", "nemotron-3.5-1120", "nemotron-en-560"].includes(id),
  ),
  RECOGNIZER,
];
/** The models that can fill the second-pass slot. Each needs a `lines.review` in the catalog. */
export const REVIEW_SLOT: readonly string[] = [QWEN_ASR, RECOGNIZER];

/**
 * The values of `asr.live`: `auto`, a live slot model's id, or the older names `nemotron` (the
 * Nemotron `asr.live.engine` and the languages pick) and `parakeet`.
 */
export const LIVE_SETTINGS: readonly string[] = ["auto", "parakeet", "nemotron", ...LIVE_SLOT];
export type LiveSetting = string;
/**
 * What a call's own `live` may say (`POST /calls`, `akou start --live`): the values of `asr.live`,
 * and `upgrade`, the old spelling of Nemotron with Qwen's second pass (`legacyLive`).
 */
export const LIVE_CALL_SETTINGS = [...LIVE_SETTINGS, "upgrade"] as const;

export function isLiveSetting(v: string): v is LiveSetting {
  return LIVE_SETTINGS.includes(v);
}

export function isLiveCallSetting(v: string): boolean {
  return (LIVE_CALL_SETTINGS as readonly string[]).includes(v);
}

/** A second pass that runs: the kind of model that reviews. */
export type Reviewer = "qwen" | "parakeet";
export const REVIEWERS: readonly Reviewer[] = ["qwen", "parakeet"];
/**
 * The values of `asr.review.model`: `none`, a second-pass slot model's id, or the short names
 * `qwen` and `parakeet`.
 */
export const REVIEW_MODELS: readonly string[] = ["none", ...REVIEWERS, ...REVIEW_SLOT];
export type ReviewModel = string;

export function isReviewModel(v: string): v is ReviewModel {
  return REVIEW_MODELS.includes(v);
}

/** The kind of second pass a value of `asr.review.model` names, or null for none. */
export function reviewerOf(v: string | undefined): Reviewer | null {
  if (v === "qwen" || v === QWEN_ASR) return "qwen";
  if (v === "parakeet" || v === RECOGNIZER) return "parakeet";
  return null;
}

/** The catalog id a second pass runs. */
export function reviewerId(r: Reviewer): string {
  return r === "qwen" ? QWEN_ASR : RECOGNIZER;
}

/** Parakeet by its id or its name in `asr.live`. */
function isParakeet(v: string): boolean {
  return v === "parakeet" || v === RECOGNIZER;
}

export { REVIEW_EVERY_MAX, REVIEW_EVERY_MIN, REVIEW_EVERY_SECONDS };

/**
 * A call's `live` in today's terms: `upgrade`, the old spelling, is Nemotron with Qwen's second
 * pass, unless the call names its own review.
 */
export function legacyLive(
  live: string | undefined,
  review: string | undefined,
): { live: string | undefined; review: string | undefined } {
  if (live !== "upgrade") return { live, review };
  return { live: "nemotron", review: review ?? "qwen" };
}

export interface LiveSetupInfo {
  title: string;
  /** What writes the live lines, in one sentence. */
  what: string;
  /**
   * What the Models page says after the accuracy figure, in plain words: how the lines behave,
   * and for a setup with no figure on meetings, what is known instead.
   */
  plain: string;
  /** What the live menu says under the model's name, in one plain line. */
  line: string;
  /** Why no call can run it in this version; absent when it can. */
  unavailable?: string;
  accuracy: Measure | NotMeasured;
  latency: Measure | NotMeasured;
  cores: Measure | NotMeasured;
  memory: Measure | NotMeasured;
}

const ARCH = "docs/research/asr-architecture.md";
const LIVE = `${ARCH}#31-what-replaces-the-12-s-windows`;
/** Memory a Mac needs before Qwen reviews during a call: the call then takes 10 to 13 GB. */
export const QWEN_MIN_MEMORY_GB = 16;

const E22 = `the first 600 s of an Earnings-22 call, one channel, on the ${REFERENCE_MACHINE}`;

export const LIVE_SETUPS: Readonly<Record<LiveSetupId, LiveSetupInfo>> = {
  nemotron: {
    title: "Nemotron",
    what: "Streaming Nemotron writes each word once as it is heard and never takes one back",
    plain: "Words appear as they are said and never change.",
    line: "Words appear as they are said.",
    accuracy: {
      metric: "call-wer",
      value: 18.8,
      set: "meetings",
      what: "AMI meetings through streaming Nemotron at 560 ms: 18.80 % WER, 0 words taken back",
      source: LIVE,
    },
    latency: {
      metric: "seconds",
      value: 0.46,
      what: `a word shows 0.46 s (p50) after it is said, 0.88 s (p95), over ${E22}`,
      source: LIVE,
    },
    cores: {
      metric: "cores",
      value: 0.39,
      what: `0.39 CPU cores for one channel (0.56 for both channels batched) over ${E22}`,
      source: LIVE,
    },
    memory: {
      metric: "gb",
      value: 2.25,
      what: `2.25 GB resident over ${E22}`,
      source: LIVE,
    },
  },
  parakeet: {
    title: "Parakeet",
    what: "Parakeet decodes each stretch of speech between pauses and re-decodes the open one every second, so words on screen can change",
    plain: "Words can change as you watch.",
    line: "Writes each stretch between pauses; words can change for a moment.",
    accuracy: {
      metric: "call-wer",
      value: 36.17,
      set: "meetings",
      what: "AMI meetings through the live path: 36.17 % WER, and 20.8 words taken back per 100",
      source: LIVE,
    },
    latency: {
      metric: "seconds",
      value: 0.78,
      what: `a word shows 0.78 s (p50) after it is said, 3.20 s (p95), over ${E22}`,
      source: LIVE,
    },
    cores: {
      metric: "cores",
      value: 0.95,
      what: `0.95 CPU cores per channel over ${E22}`,
      source: LIVE,
    },
    memory: {
      metric: "gb",
      value: 3.6,
      what: "3.6 GB resident on AMI",
      source: LIVE,
    },
  },
  voxtral: {
    title: "Voxtral Realtime",
    what: "Voxtral Mini 4B Realtime, the most accurate streaming model measured (7.19 % English and 3.60 % Spanish WER on FLEURS)",
    plain: "Not available yet: on a Mac's graphics chip it only just keeps up with speech.",
    line: "Not available yet.",
    unavailable:
      "it runs only at real time on an Apple M4 (real-time factor 1.0), so it needs a faster GPU and one channel, and it gives no word times and takes no vocabulary",
    accuracy: { notMeasured: "not run on AMI meetings; 7.19 % and 3.60 % WER on FLEURS" },
    latency: { notMeasured: "not measured in akou's live path" },
    cores: { notMeasured: "runs on the GPU; not measured in akou's live path" },
    memory: { notMeasured: "not measured in akou's live path" },
  },
};

export interface ReviewInfo {
  /** What the second pass does, in one sentence. */
  what: string;
  /** What the Models page says of it, in plain words. */
  plain: string;
  /** What the live menu says under its name, in one plain line. */
  line: string;
}

export const REVIEWS: Readonly<Record<Reviewer, ReviewInfo>> = {
  qwen: {
    what: "Qwen decodes the sentences Nemotron finished since its last review, whole, and its words replace theirs, once",
    // FLEURS joined into 27 and 34 minute calls, a review a minute, the call's last minute left to
    // the final pass as the app does: 14.39 to 10.37 % (28 % fewer) and 8.00 to 4.19 % (48 % fewer).
    plain:
      "Rewrites the finished sentences with the most accurate model. On read speech it cuts Nemotron's mistakes by a quarter or more. Uses 10 to 13 GB of memory during a call.",
    line: "The most accurate. Uses 10 to 13 GB of memory during a call.",
  },
  parakeet: {
    what: "Parakeet decodes each sentence Nemotron finished since its last review again, alone, and its words replace theirs, once",
    // The same calls, a review a minute, at 2 threads: 14.39 to 12.05 % (16 % fewer) and 8.00 to
    // 4.29 % (46 % fewer), on the recognizer the live Worker already holds
    // (docs/research/asr-architecture.md section 3.2).
    plain:
      "Rewrites the finished sentences with Parakeet, on the processor, with little extra memory. On read speech it cuts Nemotron's mistakes by a sixth in English and by almost half in Spanish.",
    line: "Fewer mistakes, on the processor, with little extra memory.",
  },
};

/** What the next call's setup depends on. */
export interface LiveSetupContext {
  /** `asr.live`, or a call's own `live`. */
  setting: string;
  /** `asr.live.engine`: which Nemotron. */
  engine: string;
  /** `asr.languages`. */
  languages: readonly string[];
  /** `asr.review.model`, or a call's own; absent: none. */
  review?: string;
  /** `asr.review.everySeconds`, or a call's own; absent: `REVIEW_EVERY_SECONDS`. */
  everySeconds?: number;
  /** Whether a catalog model's files are on disk. */
  present: (id: string) => boolean;
  /** The ids of the catalog here; absent: every model akou knows. */
  catalog?: readonly string[];
  /** The llama-server build Qwen runs on here, or null for an own llama-server. */
  runtime: string | null;
  /** What Qwen needs of the machine; absent: not known, and not checked. */
  machine?: {
    /** Qwen's llama-server runs on a GPU here (not `cpu`). */
    gpu: boolean;
    /** The machine's memory, GB. */
    memoryGb: number;
  };
}

/** A second pass a call runs: its model, and how often it reviews. */
export interface ReviewRun {
  model: Reviewer;
  everySeconds: number;
}

export interface LiveSetupChoice {
  /** The live model the call runs. */
  setup: RunnableSetup;
  /** Its streaming engine, or null for Parakeet's windows. */
  choice: LiveChoice | null;
  /** The second pass the call runs, or null for none. */
  review: ReviewRun | null;
  /** Why the setup differs from the one asked for, or why a streaming model is not used. */
  note?: string;
}

/**
 * The model ids a live model loads here, for the Models page's Download and the sweep: the
 * Nemotron the setting and languages name (or the one `auto` falls back to on disk).
 */
export function setupModels(id: LiveSetupId, c: LiveSetupContext): string[] {
  switch (id) {
    case "parakeet":
      return [RECOGNIZER];
    case "nemotron": {
      if (isLiveEngine(c.setting)) return [c.setting];
      if (isLiveEngine(c.engine)) return [c.engine];
      return [
        chooseLiveEngine(c.engine, c.languages, c.present).choice?.engine ??
          engineForLanguages(c.languages),
      ];
    }
    case "voxtral":
      return [];
  }
}

/** The model ids a second pass loads here beyond the live model's. */
export function reviewModels(id: Reviewer, c: LiveSetupContext): string[] {
  return id === "qwen" ? [QWEN_ASR, ...(c.runtime ? [c.runtime] : [])] : [RECOGNIZER];
}

/**
 * Why the menu and the Models page do not offer Qwen's review on this machine, in plain words, or
 * null when they do: Qwen on a GPU and `QWEN_MIN_MEMORY_GB` or more. Not known (no `machine`):
 * null. It is advice, not a block: a review chosen anyway (in `config.json`, the CLI or the API)
 * runs, and turns itself off for a call it cannot keep up with.
 */
export function qwenRoom(c: LiveSetupContext): string | null {
  const m = c.machine;
  if (!m) return null;
  if (!m.gpu) return "Qwen would run on the processor here, too slow to keep up with a call.";
  if (m.memoryGb < QWEN_MIN_MEMORY_GB)
    return `Needs ${QWEN_MIN_MEMORY_GB} GB of memory; this computer has ${memoryText(m.memoryGb)}.`;
  return null;
}

/**
 * Why a second pass can never run on the next call here, whatever is downloaded, or null: it
 * reviews Nemotron's lines, so the live model must be Nemotron; and Parakeet hears 25 European
 * languages, so every one of the call's languages must be among them. An empty `asr.languages`
 * (any language) blocks Parakeet too: the streaming Nemotron gives no language per utterance, so
 * nothing tells which utterances Parakeet could hear. A live model that hears one language only
 * (Nemotron English) answers that: every utterance is in its language.
 */
export function reviewCannot(
  id: Reviewer,
  c: LiveSetupContext,
  live: RunnableSetup,
): string | null {
  if (live !== "nemotron")
    return id === "parakeet"
      ? "Parakeet already writes the live lines."
      : "It reviews Nemotron's lines; the live model is Parakeet.";
  if (id === "parakeet") {
    // A Nemotron named by its id in `asr.live` wins over `asr.live.engine`, as in `chooseLiveSetup`.
    const engine = isLiveEngine(c.setting) ? c.setting : c.engine;
    const only = isLiveEngine(engine) ? LIVE_ENGINES[engine] : null;
    const languages =
      c.languages.length === 0 && only && !only.multilingual ? only.languages : c.languages;
    if (languages.length === 0)
      return "Parakeet hears 25 European languages; name this call's languages in Settings to use it.";
    const out = languages.filter((l) => !PARAKEET_LANGUAGES.includes(l));
    if (out.length > 0) return `Parakeet does not hear ${out.join(", ")}.`;
  }
  return null;
}

/**
 * Why the live panel does not offer a live model for these call languages, or null: it must hear
 * every one of them, the rule `reviewCannot` applies to Parakeet's pass. Any language (none named):
 * null. Advice, not a block: a model chosen anyway runs.
 */
export function liveCannot(id: string, languages: readonly string[]): string | null {
  const hears = isLiveEngine(id)
    ? LIVE_ENGINES[id].languages
    : id === RECOGNIZER
      ? PARAKEET_LANGUAGES
      : null;
  if (!hears) return null;
  const out = languages.filter((l) => !hears.includes(l));
  return out.length > 0 ? `${liveModelName(id)} does not hear ${out.join(", ")}.` : null;
}

/**
 * Why a second pass cannot run on the next call, or null when it can: `reviewCannot`, then its
 * models must be here.
 */
export function reviewBlock(id: Reviewer, c: LiveSetupContext, live: RunnableSetup): string | null {
  const cannot = reviewCannot(id, c, live);
  if (cannot) return cannot;
  const missing = reviewModels(id, c).filter((m) => !c.present(m));
  if (missing.length > 0) return `Needs ${missing.join(", ")} (\`akou models pull <id>\`).`;
  return null;
}

/** `asr.review.everySeconds` kept inside its bounds. */
function every(c: LiveSetupContext): number {
  const n = c.everySeconds ?? REVIEW_EVERY_SECONDS;
  return Math.min(REVIEW_EVERY_MAX, Math.max(REVIEW_EVERY_MIN, Math.round(n)));
}

/** The live model and second pass the next call runs, never one whose models are missing. */
export function chooseLiveSetup(c: LiveSetupContext): LiveSetupChoice {
  const setting = isLiveSetting(c.setting) ? c.setting : "auto";
  // A Nemotron named by its id wins over `asr.live.engine`.
  const stream = chooseLiveEngine(
    isLiveEngine(setting) ? setting : c.engine,
    c.languages,
    c.present,
  );
  const live: Omit<LiveSetupChoice, "review"> = isParakeet(setting)
    ? { setup: "parakeet", choice: null }
    : stream.choice
      ? { setup: "nemotron", choice: stream.choice }
      : { setup: "parakeet", choice: null, ...(stream.note ? { note: stream.note } : {}) };
  const asked = reviewerOf(c.review);
  if (asked === null) return { ...live, review: null };
  const block = reviewBlock(asked, c, live.setup);
  if (block === null) return { ...live, review: { model: asked, everySeconds: every(c) } };
  const note = [live.note, `no ${liveModelName(reviewerId(asked))} second pass: ${block}`]
    .filter((x) => x)
    .join("; ");
  return { ...live, review: null, note };
}

// ---------------------------------------------------------------------------
// What the Models page, the live menu and `GET /models` show

export interface LiveSetupView {
  id: LiveSetupId;
  /** Its name here: the Nemotron that would run, by its model. */
  title: string;
  what: string;
  /** The Models page's words after the accuracy figure (`LiveSetupInfo.plain`). */
  plain: string;
  /** The live menu's line under the name (`LiveSetupInfo.line`). */
  line: string;
  /** Why no call can run it in this version, or null. */
  unavailable: string | null;
  /** The next call runs it: the setting as it resolves on this machine now. */
  selected: boolean;
  /** The live call runs it. */
  running: boolean;
  /** The models it loads here, each with its state on disk. */
  models: { id: string; state: "ready" | "downloading" | "missing" }[];
  accuracy: ScoreView;
  latency: ScoreView;
  cores: ScoreView;
  memory: ScoreView;
}

export interface ReviewChoiceView {
  id: Reviewer;
  title: string;
  what: string;
  plain: string;
  line: string;
  /** The models it loads beyond the live model's, each with its state on disk. */
  models: { id: string; state: "ready" | "downloading" | "missing" }[];
  /**
   * Why it is not offered with the next call's live model on this machine, in plain words, or
   * null: it cannot run (the live model is Parakeet), or for Qwen, `qwenRoom`. Missing models are in
   * `models`, not here.
   */
  blocked: string | null;
}

export interface ReviewView {
  /** `asr.review.model`. */
  setting: ReviewModel;
  /** `asr.review.everySeconds`. */
  everySeconds: number;
  /** The second pass the next call runs, or null. */
  next: ReviewRun | null;
  /** The live call's second pass, or null. */
  running: ReviewRun | null;
  choices: ReviewChoiceView[];
}

/** One model of a slot in the live panel: the value a pick saves, and what it needs here. */
export interface SlotEntry {
  /** The catalog id a pick saves (`asr.live` or `asr.review.model`). */
  id: string;
  /** The models it needs on disk here, in the order a download fetches them. */
  models: string[];
  /** The next call runs it. */
  checked: boolean;
  /** Why it is not offered here in plain words, or null; a missing download is not a reason. */
  blocked: string | null;
}

export interface LiveView {
  /** `asr.live`. */
  setting: LiveSetting;
  /** What the next call runs, and why it differs from the setting when it does. */
  next: RunnableSetup;
  /** What `auto` runs on this machine now. */
  auto?: RunnableSetup;
  note: string | null;
  /** What the live call runs, or null with no call or no live transcript. */
  running: RunnableSetup | null;
  /** The catalog id of the model the live call runs, or null. */
  runningId: string | null;
  setups: LiveSetupView[];
  review: ReviewView;
  /** The live panel's two slots: every catalog model that can fill each. */
  slots: { live: SlotEntry[]; review: SlotEntry[] };
  /**
   * Why a catalog model does not suit this machine or the call's languages, one plain line by its
   * id, whether or not it is downloaded: a live model that does not hear one of the languages
   * (`liveCannot`), Qwen with no GPU for it or too little memory (`qwenRoom`). Advice, not a block:
   * the Models page still offers its Download, and a model chosen anyway runs.
   */
  advice: Record<string, string>;
}

export function liveView(
  c: LiveSetupContext,
  running: { setup: RunnableSetup; review: ReviewRun | null; engine?: string | null } | null,
  state: (id: string) => "ready" | "downloading" | "missing",
): LiveView {
  const next = chooseLiveSetup(c);
  const models = (ids: readonly string[]) => ids.map((m) => ({ id: m, state: state(m) }));
  const review = c.review && isReviewModel(c.review) ? c.review : "none";
  const inCatalog = (id: string) => !c.catalog || c.catalog.includes(id);
  const nextId = next.setup === "parakeet" ? RECOGNIZER : (next.choice?.engine ?? null);
  const advice: Record<string, string> = {};
  for (const id of LIVE_SLOT.filter(inCatalog)) {
    const why = liveCannot(id, c.languages);
    if (why) advice[id] = why;
  }
  const room = inCatalog(QWEN_ASR) ? qwenRoom(c) : null;
  if (room) advice[QWEN_ASR] = room;
  return {
    setting: isLiveSetting(c.setting) ? c.setting : "auto",
    next: next.setup,
    auto: chooseLiveSetup({ ...c, setting: "auto" }).setup,
    note: next.note ?? null,
    running: running?.setup ?? null,
    runningId: running
      ? running.setup === "parakeet"
        ? RECOGNIZER
        : (running.engine ?? null)
      : null,
    setups: LIVE_SETUP_IDS.map((id) => {
      const s = LIVE_SETUPS[id];
      const ids = setupModels(id, c);
      return {
        id,
        title: id === "nemotron" ? liveModelName(ids[0] as string) : s.title,
        what: s.what,
        plain: s.plain,
        line: s.line,
        unavailable: s.unavailable ?? null,
        selected: next.setup === id,
        running: running?.setup === id,
        models: models(ids),
        accuracy: scoreView(s.accuracy),
        latency: scoreView(s.latency),
        cores: scoreView(s.cores),
        memory: scoreView(s.memory),
      };
    }),
    review: {
      setting: review,
      everySeconds: every(c),
      next: next.review,
      running: running?.review ?? null,
      choices: REVIEWERS.map((id) => {
        const ids = reviewModels(id, c);
        const cannot = reviewCannot(id, c, next.setup);
        const here = ids.every((m) => c.present(m));
        return {
          id,
          title: liveModelName(id === "qwen" ? QWEN_ASR : RECOGNIZER),
          what: REVIEWS[id].what,
          plain: REVIEWS[id].plain,
          line: REVIEWS[id].line,
          models: models(ids),
          // What it can never do here is said in words whether or not it is downloaded; missing
          // models otherwise show as models, with Get, and the machine's advice waits for them.
          blocked: cannot ?? (here && id === "qwen" ? qwenRoom(c) : null),
        };
      }),
    },
    slots: {
      live: LIVE_SLOT.filter(inCatalog).map((id) => ({
        id,
        models: [id],
        checked: id === nextId,
        blocked: liveCannot(id, c.languages),
      })),
      review: REVIEW_SLOT.filter(inCatalog).map((id) => {
        const kind = reviewerOf(id) as Reviewer;
        const ids = reviewModels(kind, c);
        // Only a reason other than a missing download: that one is the Add a model list's. The
        // machine's advice on Qwen waits until it is here.
        const why =
          reviewCannot(kind, c, next.setup) ??
          (kind === "qwen" && ids.every((m) => c.present(m)) ? qwenRoom(c) : null);
        return { id, models: ids, checked: next.review?.model === kind, blocked: why };
      }),
    },
    advice,
  };
}
