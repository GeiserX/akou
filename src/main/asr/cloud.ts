/**
 * The `cloud` engine: a file job's words from an audio-capable language model behind an
 * OpenAI-style chat route (docs/DESIGN.md section 3.6). It is off until its owner sets
 * `asr.cloud.url`, `asr.cloud.model` and `asr.cloud.apiKey`, and it runs only for a job that names
 * the `cloud` preset: `auto` never picks it, and nothing else sends audio out.
 *
 * - **One request per unit.** The audio goes as a 16 kHz 16-bit WAV `input_audio` part of one user
 *   turn, with the instructions as the system turn, to `<asr.cloud.url>/chat/completions` with the
 *   key as the bearer. OpenAI's API, Gemini's OpenAI-compatible route and a local vLLM all take
 *   this shape. No temperature or token limit is sent: reasoning models refuse both.
 * - **Long units.** A job's pieces are joined up to `CLOUD_UNIT_SECONDS` before they come here
 *   (`unitSeconds`, `runJobPass`), so a long file is a few requests and the model hears each
 *   sentence with the ones around it. A diarized job joins only pieces of one speaker.
 * - **Never translated.** The instructions ask for every word in the language it was spoken in. A
 *   language the job names is said, never forced; a glossary is listed as spellings.
 * - **Annotated**, with `asr.cloud.annotate`: how things were said, as short cues in square
 *   brackets where they happen (`[laughs]`, `[hesitant]`, `[emphasis]`).
 * - **No speech** is the answer `[no speech]`, which becomes empty text.
 * - **Failures.** No answer, a timeout, 429 or 5xx are tried once more after `CLOUD_RETRY_MS`; a
 *   second failure, or any other refusal but 413, is `cloud_unavailable` and `fatal`, so the job
 *   pass stops at once instead of halving every unit (`decodeUnit`). 413 (too large) is a refusal
 *   of this unit only, which the pass halves; a piece still refused at the split floor is
 *   `cloud_unavailable` too. The job then falls back to this machine's own engine
 *   when `asr.cloud.fallback` is `local` (`runJobInWorker`).
 *
 * The key is never part of a message, an error or a log line.
 */

import type { CloudEngineSpec, FinalEngine, FinalUnit, Hypothesis } from "./engine.ts";
import { ASR_RATE } from "./engine.ts";
import { RECOGNIZER } from "./models.ts";
import { wavBytes } from "./qwen.ts";

/** The preset's and the engine's id, and the model a job on it names. */
export const CLOUD_ENGINE = "cloud";

/** The longest unit one request carries, seconds: about 5 MB of WAV as base64. */
export const CLOUD_UNIT_SECONDS = 120;

/** One request's budget: this much, plus `CLOUD_MS_PER_AUDIO_SECOND` per second of audio. */
export const CLOUD_TIMEOUT_MS = 60_000;
export const CLOUD_MS_PER_AUDIO_SECOND = 1_000;

/** The wait before the one retry of a request that got no answer, a 429 or a 5xx. */
export const CLOUD_RETRY_MS = 2_000;

/** The answer the instructions ask for when the unit holds no speech. */
export const NO_SPEECH = "[no speech]";

/** Why `cloud` is refused as a default (`server.default_model`, `server.dictation_engine`). */
export const CLOUD_NOT_DEFAULT =
  "cloud is never a default: it sends the audio out, so it runs only for a job that names it; set the default to auto or a local preset";

/** What an error message keeps of an answer's body. */
const BODY_CHARS = 200;

/**
 * The settings the engine reads, by name, so the app, the job service and the tests share one
 * check of whether it can run.
 */
export interface CloudSettings {
  "asr.cloud.url": string;
  "asr.cloud.model": string;
  "asr.cloud.apiKey": string;
  "asr.cloud.annotate": boolean;
  "asr.cloud.fallback": string;
}

/**
 * The base URL, without a trailing slash, or why it is refused: `https`, or `http` to this machine
 * only (a local model server), no user name or password, no query or fragment. Audio that leaves
 * the machine always goes over TLS.
 */
export function cloudBase(raw: string): string | { error: string } {
  const v = raw.trim();
  if (v === "") return { error: "asr.cloud.url is empty" };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return { error: `${JSON.stringify(v)} is not a URL` };
  }
  if (u.username || u.password)
    return { error: "the URL must not carry a user name or password; the key is asr.cloud.apiKey" };
  if (u.search || u.hash || /[?#]/.test(v))
    return { error: "the URL must not carry a query or a fragment" };
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname.toLowerCase());
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    return { error: `${v} must be https, or http to this machine (127.0.0.1, ::1, localhost)` };
  }
  return v.replace(/\/+$/, "");
}

/** The `check` of `asr.cloud.url`: an empty value is the engine switched off. */
export function checkCloudUrl(v: string): string | null {
  if (v.trim() === "") return null;
  const b = cloudBase(v);
  return typeof b === "string" ? null : b.error;
}

/** Why the `cloud` preset cannot run with these settings, or null when it can. */
export function cloudRefusal(s: CloudSettings): string | null {
  const missing = (["asr.cloud.url", "asr.cloud.model", "asr.cloud.apiKey"] as const).filter(
    (k) => s[k].trim() === "",
  );
  if (missing.length > 0) {
    return `the cloud preset is off: it sends the audio to a cloud model, and runs only once ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} set`;
  }
  const b = cloudBase(s["asr.cloud.url"]);
  return typeof b === "string" ? null : `asr.cloud.url: ${b.error}`;
}

/** The engine's spec from the settings, or null while it is off. */
export function cloudSpec(s: CloudSettings): CloudEngineSpec | null {
  if (cloudRefusal(s) !== null) return null;
  return {
    kind: "cloud",
    engine: CLOUD_ENGINE,
    url: cloudBase(s["asr.cloud.url"]) as string,
    model: s["asr.cloud.model"].trim(),
    key: s["asr.cloud.apiKey"],
    annotate: s["asr.cloud.annotate"],
    fallback: s["asr.cloud.fallback"] === "error" ? "error" : "local",
  };
}

/**
 * The catalog models a `cloud` job needs on this machine beside the VAD and speaker models: the
 * recognizer its local fallback runs, unless the owner chose `error`, where it needs none.
 */
export function cloudRequires(s: Pick<CloudSettings, "asr.cloud.fallback">): string[] {
  return s["asr.cloud.fallback"] === "error" ? [] : [RECOGNIZER];
}

/** English names of the languages a job may name, for the instructions; others go as the code. */
const NAMES: Readonly<Record<string, string>> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
  ca: "Catalan",
  eu: "Basque",
  gl: "Galician",
  pl: "Polish",
  ru: "Russian",
  uk: "Ukrainian",
  ja: "Japanese",
  zh: "Chinese",
  ko: "Korean",
  ar: "Arabic",
  hi: "Hindi",
  tr: "Turkish",
  sv: "Swedish",
};

/** The language as the instructions name it: `Spanish (es)`, or the tag as it came. */
function languageName(tag: string): string {
  const base = tag.toLowerCase().split(/[-_]/)[0] as string;
  const name = NAMES[base];
  return name ? `${name} (${tag})` : tag;
}

/** The system turn: what to write, and what never to do. */
export function cloudInstructions(o: {
  lang: string;
  glossary: readonly string[];
  annotate: boolean;
}): string {
  const lines = [
    "You transcribe audio. Write down exactly what is said, word for word, in the language each word is spoken in.",
    "Never translate, summarise, correct, complete or explain what was said. Keep fillers, repeats and false starts.",
    "Use normal punctuation and capitals. Start a new paragraph when the speaker changes.",
    `Answer with the transcript only: no preamble, no quotes, no notes. If there is no speech, answer exactly ${NO_SPEECH}`,
  ];
  if (o.lang !== "auto") {
    lines.push(
      `The speech is expected in ${languageName(o.lang)}. Write any part spoken in another language in that language, untranslated.`,
    );
  }
  if (o.glossary.length > 0) {
    lines.push(
      `These names and terms may be said; when they are, spell them like this: ${o.glossary.join(", ")}.`,
    );
  }
  if (o.annotate) {
    lines.push(
      "Also mark how things are said, as short cues in square brackets where they happen: [laughs], [sighs], [pause], [hesitant], [whispering], [shouting], [sarcastic], [crosstalk], [inaudible], and [emphasis] right before a stressed word. Use a cue only for what is clearly audible. Put nothing else in square brackets.",
    );
  }
  return lines.join("\n");
}

/** The model's answer as transcript text: trimmed, and empty for the no-speech answer. */
export function cloudText(content: string): string {
  const t = content.trim();
  return t.toLowerCase() === NO_SPEECH ? "" : t;
}

/** A failure that ends the pass: no retry left, or a refusal a retry cannot change. */
export class CloudUnavailable extends Error {
  override name = "CloudUnavailable";
  readonly code = "cloud_unavailable";
  readonly fatal = true;
}

export interface CloudOptions {
  /** Aborts the request in flight: its job was cancelled. */
  signal?: () => AbortSignal | undefined;
  /** The wait before the retry; tests shorten it. */
  retryMs?: number;
  /** One request's budget before the audio's share; tests shorten it. */
  timeoutMs?: number;
}

export class CloudEngine implements FinalEngine {
  readonly id = CLOUD_ENGINE;
  readonly features = { confidence: false, timestamps: false, glossary: true, languageId: false };
  /** The job pass joins its pieces up to this length for this engine. */
  readonly unitSeconds = CLOUD_UNIT_SECONDS;

  constructor(
    private readonly spec: CloudEngineSpec,
    private readonly o: CloudOptions = {},
  ) {}

  async load(): Promise<void> {}

  async unload(): Promise<void> {}

  async decode(unit: FinalUnit): Promise<Hypothesis> {
    const t = performance.now();
    const content = await this.ask(unit);
    const text = cloudText(content);
    const h: Hypothesis = {
      engine: this.id,
      text,
      words: text.split(/\s+/).flatMap((w) => (w ? [{ w }] : [])),
      ms: performance.now() - t,
    };
    // The model is told the language, not asked for it: a named one is the job's own.
    if (unit.lang !== "auto" && text !== "") h.lang = unit.lang.split(/[-_]/)[0] as string;
    return h;
  }

  private async ask(unit: FinalUnit): Promise<string> {
    const seconds = unit.samples.length / ASR_RATE;
    const body = JSON.stringify({
      model: this.spec.model,
      messages: [
        {
          role: "system",
          content: cloudInstructions({
            lang: unit.lang,
            glossary: unit.glossary,
            annotate: this.spec.annotate,
          }),
        },
        {
          role: "user",
          content: [
            { type: "text", text: "Transcribe this audio." },
            {
              type: "input_audio",
              input_audio: {
                data: Buffer.from(wavBytes(unit.samples)).toString("base64"),
                format: "wav",
              },
            },
          ],
        },
      ],
    });
    const budget =
      (this.o.timeoutMs ?? CLOUD_TIMEOUT_MS) + Math.ceil(seconds * CLOUD_MS_PER_AUDIO_SECOND);
    let why = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await this.pause(this.o.retryMs ?? CLOUD_RETRY_MS);
      const job = this.o.signal?.();
      const timeout = AbortSignal.timeout(budget);
      let r: Response;
      try {
        // `timeout: false` leaves the budget to the signal, as for Qwen (qwen.ts).
        const init: BunFetchRequestInit & { timeout: false } = {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.spec.key}`,
          },
          body,
          signal: job ? AbortSignal.any([job, timeout]) : timeout,
          timeout: false,
        };
        r = await fetch(`${this.spec.url}/chat/completions`, init);
      } catch (err) {
        // Cancelled: the pass stops here, with no retry and no fallback.
        if (job?.aborted) {
          throw Object.assign(new Error(`${this.id}: the request was given up`), {
            code: "cancelled",
            fatal: true,
          });
        }
        why = timeout.aborted
          ? `no answer within ${Math.round(budget / 1000)} s`
          : `no answer: ${(err as Error).message}`;
        continue;
      }
      if (r.ok) return answerText(await r.json().catch(() => null));
      // An answer may echo the request's bearer: it is cut out before the body is kept.
      const said = redact(await r.text().catch(() => ""), this.spec.key)
        .slice(0, BODY_CHARS)
        .replace(/\s+/g, " ");
      why = `HTTP ${r.status}${said ? `: ${said}` : ""}`;
      // Too large: this unit only, which the pass halves. A piece too short to halve that is still
      // refused is the cloud failing (`atFloor`), so the job falls back or fails, never skips it.
      if (r.status === 413) {
        const msg = `${this.id} refused the unit as too large (${why})`;
        throw Object.assign(new Error(msg), {
          atFloor: new CloudUnavailable(`the cloud model at ${host(this.spec.url)} failed: ${msg}`),
        });
      }
      if (r.status !== 429 && r.status < 500) break;
    }
    throw new CloudUnavailable(`the cloud model at ${host(this.spec.url)} failed: ${why}`);
  }

  private pause(ms: number): Promise<void> {
    // clock: a real pause before a retry to a server across the network; tests pass 1 ms.
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * The text of a chat completion: a string, or the text parts of a list. An answer with no text, a
 * part that is not a text part, or only blanks is a failure of the cloud, never an empty
 * transcript: only the no-speech answer is that.
 */
export function answerText(r: unknown): string {
  const content = (r as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]
    ?.message?.content;
  let text: string | null = null;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    const parts = content.map((p) =>
      p !== null && typeof p === "object" && typeof (p as { text?: unknown }).text === "string"
        ? (p as { text: string }).text
        : null,
    );
    if (parts.every((p) => p !== null)) text = parts.join("");
  }
  if (text === null) throw new CloudUnavailable("the cloud model's answer had no text");
  if (text.trim() === "") throw new CloudUnavailable("the cloud model's answer was empty");
  return text;
}

/** `text` with the key, and any bearer it shows, cut out: an error never carries a secret. */
export function redact(text: string, key: string): string {
  const out = key.length >= 4 ? text.split(key).join("[redacted]") : text;
  return out.replace(/(bearer\s+)[^\s"',;]+/gi, "$1[redacted]");
}

/** The host of the base URL, for messages: never a path that could carry a secret. */
function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the configured URL";
  }
}
