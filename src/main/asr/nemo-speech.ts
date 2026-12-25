/**
 * The experimental GPU live engine (`asr.live.gpu`, docs/DESIGN.md section 3.1): a streaming
 * Nemotron 3.5 on a Mac's GPU, run by NVIDIA's NeMo-Speech.cpp in a child process, with the
 * sherpa-onnx CPU engine behind it.
 *
 * - `NemoSpeechServer` starts and stops the one child, `nemo-speech serve` on a loopback port. One
 *   loaded model serves every stream, each on a WebSocket of its own.
 * - `GpuStream` is one channel (or one dictation) as a `LiveStream`. `push` sends the audio and
 *   returns the words that have come back so far; `drain` waits for the rest before a `flush`.
 * - `GpuLiveEngine` ties them together. When the child does not start, exits, or falls more than
 *   `BEHIND_SECONDS` behind, every stream goes on with the CPU engine: `recover` decodes the audio
 *   since the consumer's last closed line again, so no audio is lost and no word is written twice.
 *   It then stays on the CPU until the models are let go.
 * - `withLiveGpu` puts the engine in front of a model set's own `liveEngine`.
 *
 * Why the runtime's own server and not a helper over its C library: both give a stream's words
 * without their times until the stream ends, so a helper would tell akou nothing more, and it
 * would be one more native program to build, sign and ship.
 */

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  ASR_RATE,
  type LiveEngine,
  type LiveStream,
  type LiveToken,
  type ModelSet,
} from "./engine.ts";
import { isLiveEngine, LIVE_ENGINES, type LiveEngineInfo } from "./live-engines.ts";
import { spacelessPieces, startsWord } from "./live-stream.ts";
import { extractBuild, freePort } from "./llama-server.ts";
import { NEMO_SPEECH_BUILD, NEMO_SPEECH_NAME, NEMOTRON_GGUF } from "./nemo-speech-catalog.ts";

/** What the live Worker needs to run the GPU engine. */
export interface LiveGpuSpec {
  /** The GGUF's path. */
  model: string;
  /** The pinned build, unpacked on first use. */
  build?: { dir: string; archives: readonly string[]; platform: string };
  /** A program to run in its place, first the program: a test's fake. */
  command?: readonly string[];
  /** How long the child may take to load its model and decode the first silence. */
  startMs?: number;
  /** Tests only; default `BEHIND_SECONDS`. */
  behindSeconds?: number;
}

export interface LiveGpuHooks {
  log(level: "info" | "warn" | "error", msg: string): void;
  /** Tests only: where the child's port comes from. */
  freePort?(): Promise<number>;
  /** Tests only: the command that says whose a port is, in place of the system's `lsof`. */
  lsof?: readonly string[];
}

/** An answer this late means the GPU engine has fallen behind the audio. */
export const BEHIND_SECONDS = 2;
/**
 * The engine must take a burst (the audio that waited for the model to load, a whole clip) at
 * least this many times faster than real time; a burst is late only against that.
 */
const BURST_SPEED = 4;
/** How long the child may take to be ready. The first decode on a machine compiles its shaders. */
const START_MS = 30_000;
/** How often a stream checks that its answers still come. */
const CHECK_MS = 250;
/** How long a closed socket waits for the child's exit to be read. */
const EXIT_GRACE_MS = 300;
/** A stream with nothing to send asks for a sign of life this often. */
const IDLE_PING_MS = 5_000;
/**
 * Audio decoded again before the point a stream recovers from, so the CPU engine starts warm. That
 * point is a little after the last closed word. With 2 s the engine could start in the middle of a
 * repeated word, and then it wrote none of the same words said next.
 */
const CONTEXT_SECONDS = 3;
/**
 * How much earlier than the GPU engine the CPU engine may time the same word: a chunk, since the
 * GPU engine's time is that of its chunk, and this much for the engines themselves. It may be later
 * by half of that: the GPU engine is the late one. Over recorded calls the CPU engine timed a word
 * from about 0.9 s earlier to 0.2 s later, with chunks of 560 and of 1120 ms.
 */
const SAME_WORD_SECONDS = 0.44;
const sameWordSeconds = (tierMs: number) => tierMs / 1000 + SAME_WORD_SECONDS;
/** A word this long after the last closed one is a new word, not that one heard differently. */
const LATER_WORD_SECONDS = 0.3;
/** A word this close to where a second decode starts may be cut there. */
const EDGE_SECONDS = 0.5;
/** The child refuses a stream longer than this many MiB of 16-bit audio: about 37 hours. */
const STREAM_MAX_MB = 4096;

/** The chunk sizes the model was trained at, as the right context the server takes. */
const RIGHT_CONTEXT: Readonly<Record<number, number>> = { 80: 0, 160: 1, 320: 3, 560: 6, 1120: 13 };

/** Whether the GPU engine runs this live engine: Nemotron 3.5 at any chunk size, never the English one. */
export function gpuRuns(id: string): boolean {
  if (!isLiveEngine(id)) return false;
  const e: LiveEngineInfo = LIVE_ENGINES[id];
  return e.multilingual && RIGHT_CONTEXT[e.tierMs] !== undefined;
}

/** The arguments the child starts with: loopback, no web page, one stream at a time per decode. */
export function serveArgs(model: string, port: number, tierMs: number): string[] {
  return [
    "serve",
    "--asr-model",
    model,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    // Two channels, a dictation, the health check, and room for a stream that is just closing.
    "--threads",
    "8",
    "--max-upload-mb",
    String(STREAM_MAX_MB),
    "--no-ui",
    // akou decodes its own silence, through the path a call takes.
    "--no-warmup",
    // The server batches by default and warms a batch of 16; akou has two channels.
    "--asr.batching.enabled=false",
    `--asr.streaming.rnnt_right_context=${RIGHT_CONTEXT[tierMs]}`,
  ];
}

/**
 * Runs a program that cannot outlive akou. The server does not watch its parent, and a hard kill of
 * the app runs none of its code, so a small shell loop holds the read end of a pipe whose other end
 * only akou has. When akou or its live Worker goes, however it goes, the loop reads the end of the file and kills the
 * server. The server replaces the shell (`exec`), so its pid is the one akou knows. The loop is the
 * server's child: it kills only while that is still so, and never a later process with the same pid.
 * Its programs are named by their full paths, so no PATH can stop it.
 */
export const GUARD = [
  "exec 3<&0",
  "p=$$",
  '( while IFS= read -r _; do :; done <&3; me=$(exec /bin/sh -c \'echo $PPID\'); [ "$(echo $(/bin/ps -o ppid= -p "$me"))" = "$p" ] && kill -9 "$p" ) >/dev/null 2>&1 &',
  "exec 3<&-",
  'exec "$@" </dev/null',
].join("\n");

export function guarded(command: readonly string[]): string[] {
  // The GPU engine is a Mac's; Windows runs only the tests' fake, with nothing to guard.
  if (process.platform === "win32") return [...command];
  return ["/bin/sh", "-c", GUARD, "akou-guard", ...command];
}

/** The port akou chose belongs to another program: worth another port. */
class PortTaken extends Error {}
/** What the server writes when its port is taken. */
const BIND_FAILED = "could not bind HTTP";
/** Ports tried before the GPU engine is given up. */
const PORT_TRIES = 3;

/** Who listens on a port: the child, another program, or `unknown` when nothing says. */
type PortOwner = "child" | "other" | "unknown";

/**
 * Whether `pid` listens on a loopback port, asked before the key or any audio goes there: between
 * akou's choice of a free port and the server's bind, another user's program can take it.
 */
async function portOwner(
  pid: number,
  port: number,
  lsof: readonly string[] | undefined,
): Promise<PortOwner> {
  // The GPU engine is a Mac's; elsewhere only the tests' fake runs.
  if (!lsof && process.platform !== "darwin") return "child";
  const ask = async (only: string[]) => {
    const p = Bun.spawn(
      [
        ...(lsof ?? ["/usr/sbin/lsof"]),
        "-nP",
        ...only,
        `-iTCP@127.0.0.1:${port}`,
        "-sTCP:LISTEN",
        "-t",
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5000 },
    );
    return (await new Response(p.stdout).text()).trim();
  };
  try {
    if ((await ask(["-a", "-p", String(pid)])) === String(pid)) return "child";
    // No answer is not proof of another program: lsof may have been refused or too slow.
    return (await ask([])) === "" ? "unknown" : "other";
  } catch {
    return "unknown";
  }
}

/** The one child: started, asked for a first decode, and stopped. */
export class NemoSpeechServer {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private port = 0;
  private stderr: string[] = [];
  /** A key for this run only: another program on the machine, or a web page, cannot use the port. */
  private readonly key = randomBytes(24).toString("hex");
  private stopped = false;

  constructor(
    private readonly spec: LiveGpuSpec,
    private readonly tierMs: number,
    private readonly hooks: LiveGpuHooks,
    /** The child ended without being asked to. */
    private readonly onExit: (why: string) => void,
  ) {}

  /** Starts the child and resolves once it has decoded a first silence. Throws with why not. */
  async start(): Promise<void> {
    const program = this.spec.command ?? [this.unpack()];
    if (!existsSync(this.spec.model)) throw new Error(missing());
    const until = performance.now() + (this.spec.startMs ?? START_MS);
    for (let tries = 1; ; tries++) {
      try {
        return await this.launch(program, until);
      } catch (err) {
        // v0.4.0 cannot pick a port itself, so the free one akou found may be taken by now.
        if (!(err instanceof PortTaken) || tries === PORT_TRIES || this.stopped) throw err;
      }
    }
  }

  private async launch(program: readonly string[], until: number): Promise<void> {
    const began = performance.now();
    this.port = await (this.hooks.freePort ?? freePort)();
    if (this.stopped) throw new Error("stopped while it was starting");
    this.stderr = [];
    const proc = Bun.spawn(
      guarded([...program, ...serveArgs(this.spec.model, this.port, this.tierMs)]),
      {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
        cwd: this.spec.build?.dir ?? tmpdir(),
        // Its settings also come from NEMO_SPEECH_ variables: it gets none of the user's.
        env: {
          PATH: process.env.PATH || "/usr/bin:/bin",
          HOME: process.env.HOME ?? "",
          TMPDIR: process.env.TMPDIR ?? "",
          ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
          NEMO_SPEECH_HTTP_API_KEY: this.key,
        },
      },
    );
    this.proc = proc;
    const drained = this.drain(proc.stderr as ReadableStream<Uint8Array>);
    let started = false;
    void proc.exited.then(async () => {
      // Lets the guard's loop end too.
      void (proc.stdin as { end(): unknown }).end();
      // clock: a bound on reading what the dead child last wrote.
      await Promise.race([drained, Bun.sleep(200)]);
      // An exit before that is `start`'s own error.
      if (started && !this.stopped) this.onExit(this.exitText());
    });
    const exited = proc.exited.then(() => true);
    const died = async () => {
      // clock: a bound on reading what the dead child last wrote.
      await Promise.race([drained, Bun.sleep(200)]);
      const why = this.exitText();
      return why.includes(BIND_FAILED) ? new PortTaken(why) : new Error(why);
    };
    for (;;) {
      if (this.stopped) throw new Error("stopped while it was starting");
      if (performance.now() >= until) throw new Error("it was not ready in time");
      // Without the key: the server asks for none here, and another program may be the one there.
      const up = await fetch(`http://127.0.0.1:${this.port}/health`, {
        signal: AbortSignal.timeout(2000),
      }).then(
        (r) => r.ok,
        () => false,
      );
      if (up) {
        const owner = await this.portOwner();
        if (owner === "child") break;
        proc.kill("SIGKILL");
        await exited;
        // Another port would not make the check answer.
        if (owner === "unknown") throw new Error(`akou could not check whose port ${this.port} is`);
        throw new PortTaken(`another program answers on port ${this.port}`);
      }
      // clock: the health check's poll while the model loads, bounded by `until`.
      if (await Promise.race([exited, Bun.sleep(50).then(() => false)])) throw await died();
    }
    const loaded = performance.now() - began;
    try {
      await this.firstDecode(until - performance.now());
    } catch (err) {
      // clock: a child that died says why a moment after its socket closed.
      if (await Promise.race([exited, Bun.sleep(EXIT_GRACE_MS).then(() => false)]))
        throw await died();
      throw err;
    }
    started = true;
    this.hooks.log(
      "info",
      `the GPU engine is ready: loaded in ${Math.round(loaded)} ms, first decode ${Math.round(performance.now() - began - loaded)} ms`,
    );
  }

  /**
   * Who listens on the child's port now. The child never listens a second time, so when it is the
   * child after a socket opened, the child is the one that took it. When it has died and its exit is
   * not read yet, another program may have the port.
   */
  async portOwner(): Promise<PortOwner> {
    return this.proc ? await portOwner(this.proc.pid, this.port, this.hooks.lsof) : "unknown";
  }

  /** A stream's socket, not open yet. */
  open(): WebSocket {
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}/v1/audio/transcriptions/realtime`, {
      headers: { Authorization: `Bearer ${this.key}` },
    } as unknown as string[]);
    ws.binaryType = "arraybuffer";
    return ws;
  }

  /** Ends the child at once: it holds nothing that needs saving. */
  stop(): void {
    this.stopped = true;
    this.proc?.kill("SIGKILL");
  }

  private unpack(): string {
    const b = this.spec.build;
    if (!b) throw new Error("there is no NeMo-Speech.cpp to run");
    if (!b.archives.every((a) => existsSync(a))) throw new Error(missing());
    return extractBuild(b.dir, b.archives, b.platform, NEMO_SPEECH_NAME);
  }

  /** Two seconds of silence through a stream: the first decode compiles the GPU's shaders. */
  private firstDecode(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = this.open();
      const end = (err?: Error) => {
        clearTimeout(timer);
        ws.onclose = null;
        ws.close();
        if (err) reject(err);
        else resolve();
      };
      // clock: a bound on a real decode.
      const timer = setTimeout(
        () => end(new Error("its first decode did not finish in time")),
        Math.max(1, ms),
      );
      ws.onopen = () => {
        ws.send(new Int16Array(2 * ASR_RATE));
        ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      };
      ws.onmessage = (e) => {
        const m = parse(e.data);
        if (m?.type === "input_audio_buffer.committed") end();
        else if (m?.type === "error") end(new Error(`its first decode failed: ${errorText(m)}`));
      };
      ws.onclose = () => end(new Error("it closed the stream of its first decode"));
    });
  }

  private exitText(): string {
    const p = this.proc;
    const tail = this.stderr.slice(-3).join(" | ");
    return `it exited with ${p?.signalCode ?? p?.exitCode}${tail ? `: ${tail}` : ""}`;
  }

  private async drain(stream: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    let rest = "";
    try {
      for await (const chunk of stream) {
        const lines = (rest + dec.decode(chunk, { stream: true })).split("\n");
        rest = (lines.pop() ?? "").slice(-1000);
        for (const l of lines) if (l.trim()) this.stderr.push(l.trim().slice(0, 300));
        this.stderr = this.stderr.slice(-20);
      }
    } catch {
      // The child went away.
    }
  }
}

function missing(): string {
  return `its files are not downloaded: run \`akou models pull ${NEMO_SPEECH_BUILD}\` and \`akou models pull ${NEMOTRON_GGUF}\``;
}

interface ServerEvent {
  type?: string;
  delta?: string;
  transcript?: string;
  audio_processed?: number;
  error?: { message?: string };
}

function parse(data: unknown): ServerEvent | null {
  if (typeof data !== "string") return null;
  try {
    return JSON.parse(data) as ServerEvent;
  } catch {
    return null;
  }
}

function errorText(m: ServerEvent): string {
  return String(m.error?.message ?? "no reason given").slice(0, 200);
}

/** A 16 kHz float buffer as the 16-bit samples the server takes. */
export function pcm16(x: Float32Array): Int16Array<ArrayBuffer> {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i] as number));
    out[i] = Math.round(v * 32767);
  }
  return out;
}

/** Longer than one chunk of speech can be, in letters: such a delta is a whole transcript. */
const CHUNK_LETTERS = 100;
/** Letters compared one by one; a longer change is cut by its length. */
const COMPARED_LETTERS = 2000;

/**
 * The part of a transcript not sent before. The server sends the end that a decode added when the
 * new transcript starts with all of the last one, and else (a late full stop) the whole transcript,
 * with nothing to say which. A word shown is never taken back, so of a whole transcript only what
 * is past the known words counts. `last` is the transcript as the server has it.
 */
export function appended(last: string, delta: string): string {
  return isWhole(last, delta) ? beyond(last, delta) : delta;
}

function isWhole(last: string, delta: string): boolean {
  // An added end starts with a space, a mark or the rest of a cut word. A transcript starts with
  // none of the first two, and with all of the last one it would have come as its end.
  if (last === "" || /^[\s.,;:!?…。、，？！'’)\]%-]/u.test(delta) || delta.startsWith(last))
    return false;
  const a = letters(last);
  const b = letters(delta);
  if (b.length < a.length * 0.75) return false;
  if (b.length > CHUNK_LETTERS) return true;
  return match(a, b).cost <= a.length / 4;
}

interface Letter {
  key: string;
  /** Where the letter ends in its text. */
  end: number;
}

/** The letters and digits of a text, without case. */
function letters(text: string): Letter[] {
  const out: Letter[] = [];
  let at = 0;
  for (const c of text) {
    at += c.length;
    if (/[\p{L}\p{N}]/u.test(c)) out.push({ key: c.toLowerCase(), end: at });
  }
  return out;
}

/** How many of `b`'s letters say what `a` says, as an edit distance, and at what cost. */
function match(a: readonly Letter[], b: readonly Letter[]): { upTo: number; cost: number } {
  let same = 0;
  while (same < a.length && same < b.length && a[same]?.key === b[same]?.key) same++;
  const n = a.length - same;
  if (n === 0) return { upTo: same, cost: 0 };
  if (n > COMPARED_LETTERS) return { upTo: Math.min(a.length, b.length), cost: n };
  // No more of `b` than `a` can stand for: past twice its length another end is never closer.
  const m = Math.min(b.length - same, 2 * n);
  let cost = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= n; i++) {
    const row = [i];
    const key = a[same + i - 1]?.key;
    for (let k = 1; k <= m; k++)
      row.push(
        Math.min(
          (cost[k - 1] as number) + (b[same + k - 1]?.key === key ? 0 : 1),
          (cost[k] as number) + 1,
          (row[k - 1] as number) + 1,
        ),
      );
    cost = row;
  }
  let best = 0;
  cost.forEach((c, k) => {
    if (c <= (cost[best] as number)) best = k;
  });
  return { upTo: same + best, cost: cost[best] as number };
}

/** What a whole transcript has beyond the last one. */
function beyond(last: string, whole: string): string {
  if (whole.startsWith(last)) return whole.slice(last.length);
  const a = letters(last);
  const b = letters(whole);
  const { upTo } = match(a, b);
  const rest = whole.slice(b[upTo - 1]?.end ?? 0);
  // The last word came out differently: the shown one stays, and no half of the new one follows.
  return a.at(-1)?.key === b[upTo - 1]?.key ? rest : rest.replace(/^[\p{L}\p{N}]+/u, "");
}

/**
 * Text decoded over `(from, to]` seconds as tokens, one per word (per letter in Chinese, Japanese
 * and Thai, as the CPU engine times them), spread evenly over that time: the server gives a word's
 * own time only when the stream ends. The span is one chunk, so a time is off by less than the chunk.
 */
export function spread(text: string, from: number, to: number): LiveToken[] {
  const parts = (text.match(/\s*\S+/g) ?? []).flatMap(spacelessPieces);
  const step = (to - from) / Math.max(1, parts.length);
  return parts.map((p, i) => ({ text: p, t: from + step * (i + 0.5), conf: 1 }));
}

interface Word {
  tokens: LiveToken[];
  t: number;
  key: string;
}

/**
 * Tokens as words: a leading space starts one, and so does each letter of a script written without
 * spaces, also inside a token, since the two engines cut such text into tokens differently. The CPU
 * engine also writes tokens of a space alone, which belong to the word after them. The key leaves
 * accents out: an engine can write "sì" for "sí".
 */
function words(tokens: readonly LiveToken[]): Word[] {
  const out: Word[] = [];
  const pieces = tokens.flatMap((t) => spacelessPieces(t.text).map((text) => ({ ...t, text })));
  for (const t of pieces) {
    const last = out.at(-1);
    const blank = last?.tokens.every((k) => k.text.trim() === "");
    if (last && (blank || !startsWord(t.text))) last.tokens.push(t);
    else out.push({ tokens: [t], t: t.t, key: "" });
    if (last && blank) last.t = t.t;
  }
  for (const w of out) {
    w.key = w.tokens
      .map((t) => t.text)
      .join("")
      .normalize("NFD")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }
  return out;
}

/**
 * The tokens of a second decode that come after the words already closed. The second decode started
 * before those words' end, for context, so it holds some of them again, and it must have got past
 * the last one. The closed words are matched against the start of the second decode, as an edit
 * distance, and the best match says where the new words begin. So as many repeats of a word go as
 * were closed, and one said again stays. The two engines time a word up to a chunk apart: the same
 * word further apart than that was said twice. Times also break a tie, and say which
 * word is too late to be a closed one heard differently. A closed word before `edge` may have been
 * cut by the start of the second decode, which can miss it.
 */
export function afterClosed(
  closed: readonly LiveToken[],
  again: readonly LiveToken[],
  edge: number,
  tierMs = 560,
): LiveToken[] {
  const near = sameWordSeconds(tierMs);
  const had = words(closed).filter((w) => w.key !== "");
  const got = words(again);
  const last = had.at(-1);
  if (!last) return [...again];
  const late = (w: Word) => (w.t > last.t + LATER_WORD_SECONDS ? 2 : 1);
  const same = (w: Word, h: Word) => w.key === h.key && w.t - h.t <= near / 2 && h.t - w.t <= near;
  // `cost[c]`: turning the closed words so far into the first `c` words of the second decode.
  let cost = [0];
  for (const w of got) cost.push((cost.at(-1) as number) + late(w));
  for (const h of had) {
    const miss = h.t < edge ? 0 : 1;
    const row = [(cost[0] as number) + miss];
    got.forEach((w, i) => {
      row.push(
        Math.min(
          (cost[i] as number) + (same(w, h) ? 0 : late(w)),
          (cost[i + 1] as number) + miss,
          (row[i] as number) + late(w),
        ),
      );
    });
    cost = row;
  }
  const off = (c: number) => (c === 0 ? 1 : Math.abs((got[c - 1] as Word).t - last.t));
  let best = 0;
  cost.forEach((c, i) => {
    const b = cost[best] as number;
    // At the same time too (the letters of one token), the later one has more closed words found.
    if (c < b || (c === b && off(i) <= off(best))) best = i;
  });
  return got.slice(best).flatMap((w) => w.tokens);
}

/** One stream on the child's model, and on the CPU engine once the child is lost. */
class GpuStream implements LiveStream {
  private ws: WebSocket | null = null;
  /** Sent once the socket is open and known to be the child's. */
  private queue: (() => void)[] | null = [];
  /** Tokens that came back and were not returned yet. */
  private ready: LiveToken[] = [];
  /** Tokens returned, as far back as a recovery can need them. */
  private returned: LiveToken[] = [];
  /** Samples pushed, and those the child has answered for. */
  private pushed = 0;
  private answered = 0;
  /** Samples pushed at the last commit: the child's timeline starts again there. */
  private base = 0;
  /** The child's transcript since then, as the child has it. */
  private known = "";
  /** Where the last answer's words ended, seconds. */
  private heardTo = 0;
  /** Answers still to come, in order: how much audio each covers and when it is late. */
  private readonly waiting: { samples: number; due: number }[] = [];
  private lateTicks = 0;
  private lastSent = performance.now();
  private commits: (() => void)[] = [];
  /** The audio a recovery may decode again, and where on the stream it starts. */
  private kept: Float32Array[] = [];
  private keptFrom = 0;
  private lost = false;
  private cpu: { stream: LiveStream; at: number } | null = null;
  /** Why no engine is left for this stream. */
  private over: string | null = null;
  /**
   * After a loss, until the CPU engine is surely past the last closed word: its words so far, held
   * back, since only then can they be told from the closed ones. It answers later than the audio,
   * by its chunk and by its wait for the other channel.
   */
  private held: { closed: LiveToken[]; got: LiveToken[]; edge: number; from: number } | null = null;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly engine: GpuLiveEngine,
    server: NemoSpeechServer | null,
    private readonly lang: string,
    private readonly tierMs: number,
    private readonly behindMs: number,
  ) {
    // clock: a real process answers in real time.
    this.timer = setInterval(() => this.check(), CHECK_MS);
    if (server) this.connect(server);
    else this.lose();
  }

  private connect(server: NemoSpeechServer): void {
    const ws = server.open();
    this.ws = ws;
    // A socket is never opened again, so this one check covers all of the stream's audio.
    ws.onopen = async () => {
      const owner = await server.portOwner();
      if (this.lost) return;
      if (owner !== "child") {
        this.engine.fail(
          owner === "other"
            ? "it no longer holds its port"
            : "akou could not check whose port it is",
        );
        return;
      }
      const q = this.queue ?? [];
      this.queue = null;
      for (const send of q) send();
    };
    ws.onmessage = (e) => this.message(e.data);
    ws.addEventListener("pong" as "message", () => this.answer());
    // A child that died says why a moment later, which is the better reason to log.
    ws.onclose = () => {
      // clock: a bound on a real process's exit.
      setTimeout(() => {
        if (!this.lost) this.engine.fail("it closed a stream");
      }, EXIT_GRACE_MS);
    };
    this.send(() =>
      ws.send(
        JSON.stringify({
          type: "session.update",
          session: { sample_rate: ASR_RATE, language: this.lang, verbatim: true },
        }),
      ),
    );
  }

  private send(f: () => void): void {
    if (this.queue) this.queue.push(f);
    else f();
  }

  /** Asks the child to answer once it has done everything sent so far: pings are read in order. */
  private mark(samples: number): void {
    const ws = this.ws as unknown as { ping(): void };
    const now = performance.now();
    const free = Math.max(this.waiting.at(-1)?.due ?? 0, now);
    this.waiting.push({ samples, due: free + (samples / ASR_RATE / BURST_SPEED) * 1000 });
    this.lastSent = now;
    this.send(() => ws.ping());
  }

  private answer(): void {
    const w = this.waiting.shift();
    if (w) this.answered += w.samples;
  }

  private check(): void {
    if (this.lost) return;
    const now = performance.now();
    const head = this.waiting[0];
    if (!head) {
      this.lateTicks = 0;
      if (now - this.lastSent >= IDLE_PING_MS) this.mark(0);
      return;
    }
    // Two checks in a row: after this thread was busy itself, the first one may run before the
    // answers that waited meanwhile are read.
    this.lateTicks = now - head.due > this.behindMs ? this.lateTicks + 1 : 0;
    if (this.lateTicks >= 2)
      this.engine.fail(`it fell more than ${this.behindMs / 1000} s behind the audio`);
  }

  private message(data: unknown): void {
    if (this.lost) return;
    const m = parse(data);
    if (!m) return;
    if (m.type === "error") {
      this.engine.fail(`it refused a stream: ${errorText(m)}`);
    } else if (m.type === "input_audio_buffer.committed") {
      this.commits.shift()?.();
    } else if (m.type?.endsWith(".delta")) {
      const delta = m.delta ?? "";
      const whole = isWhole(this.known, delta);
      this.take(whole ? beyond(this.known, delta) : delta, m.audio_processed);
      this.known = whole ? delta : this.known + delta;
    } else if (m.type?.endsWith(".completed")) {
      this.take(beyond(this.known, m.transcript ?? ""), m.audio_processed);
      this.known = "";
    }
  }

  private take(text: string, processed: number | undefined): void {
    const base = this.base / ASR_RATE;
    const to = Math.max(this.heardTo, base + (processed ?? 0));
    const from = Math.min(to, Math.max(this.heardTo, to - this.tierMs / 1000));
    this.heardTo = to;
    if (text.trim() === "") return;
    // The transcript's first word has no space before it, and it starts a word all the same.
    const fresh = this.known === "" && !/^\s/.test(text);
    this.ready.push(...spread(fresh ? ` ${text}` : text, from, to));
  }

  push(samples: Float32Array): LiveToken[] {
    this.pushed += samples.length;
    if (this.cpu) return this.fromCpu(this.cpu.stream.push(samples));
    this.kept.push(samples.slice());
    if (!this.lost) {
      const ws = this.ws as WebSocket;
      // At most one chunk at a time, so each answer's words belong to one chunk of audio.
      const step = Math.round((this.tierMs / 1000) * ASR_RATE);
      for (let at = 0; at < samples.length; at += step) {
        const part = pcm16(samples.subarray(at, at + step));
        this.send(() => ws.send(part));
        this.mark(part.length);
      }
    }
    return this.collect();
  }

  /** Resolves once everything pushed is decoded, or the child is lost. */
  async drain(): Promise<void> {
    if (this.lost || this.cpu || this.pushed === this.base) return;
    const ws = this.ws as WebSocket;
    const done = new Promise<void>((resolve) => this.commits.push(resolve));
    this.send(() => ws.send(JSON.stringify({ type: "input_audio_buffer.commit" })));
    this.mark(0);
    await done;
    this.base = this.pushed;
    this.heardTo = this.pushed / ASR_RATE;
  }

  flush(): LiveToken[] {
    if (this.cpu) return this.fromCpu(this.cpu.stream.flush(), true);
    if (!this.lost && this.pushed === this.base) {
      // Everything said so far is written, and both engines start again from here.
      const out = this.collect();
      this.returned = [];
      this.kept = [];
      this.keptFrom = this.pushed;
      return out;
    }
    return this.collect();
  }

  behind(): number {
    return this.cpu ? 0 : this.pushed - this.answered;
  }

  /**
   * Null while the child runs, and the audio before `from` is let go. Once it is lost: the tokens of
   * the CPU engine for everything since `from`, in place of all this stream returned since then.
   */
  recover(from: number): LiveToken[] | null {
    if (this.cpu) return null;
    this.returned = this.returned.filter((t) => t.t >= from - CONTEXT_SECONDS);
    this.trim(Math.round((from - CONTEXT_SECONDS) * ASR_RATE));
    if (!this.lost) return null;
    this.ready = [];
    const at = this.keptFrom / ASR_RATE;
    // A stream that lost nothing yet: its first audio goes straight to the CPU engine.
    const stream = this.engine.cpu(this.lang, (why) => {
      this.over = why;
    });
    this.cpu = { stream, at };
    const closed = this.returned.filter((t) => t.t < from);
    this.held = closed.length > 0 ? { closed, got: [], edge: at + EDGE_SECONDS, from } : null;
    const again = this.kept.flatMap((k) => stream.push(k));
    const out = this.fromCpu(again);
    this.kept = [];
    this.returned = [];
    return out;
  }

  failure(): string | null {
    return this.over;
  }

  /** The child is gone: what waits on it goes on, and the next push or flush recovers. */
  lose(): void {
    if (this.lost) return;
    this.lost = true;
    clearInterval(this.timer);
    this.drop();
    for (const done of this.commits.splice(0)) done();
  }

  close(): void {
    clearInterval(this.timer);
    this.lost = true;
    this.drop();
    for (const done of this.commits.splice(0)) done();
    this.kept = [];
    this.cpu?.stream.close();
    this.engine.forget(this);
  }

  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    this.queue = null;
    if (!ws) return;
    ws.onclose = null;
    ws.onmessage = null;
    ws.onopen = null;
    ws.close();
  }

  private collect(): LiveToken[] {
    const out = this.ready;
    this.ready = [];
    this.returned.push(...out);
    return out;
  }

  /** The CPU engine's tokens on this stream's time, without the words closed before the loss. */
  private fromCpu(tokens: LiveToken[], flushed = false): LiveToken[] {
    const at = this.cpu?.at ?? 0;
    const out = at === 0 ? tokens : tokens.map((t) => ({ ...t, t: t.t + at }));
    const h = this.held;
    if (!h) return out;
    h.got.push(...out);
    const sure = h.from + sameWordSeconds(this.tierMs);
    const past =
      flushed ||
      (h.got.at(-1)?.t ?? 0) >= sure ||
      this.pushed / ASR_RATE >= sure + (2 * this.tierMs) / 1000;
    if (!past) return [];
    this.held = null;
    return afterClosed(h.closed, h.got, h.edge, this.tierMs);
  }

  private trim(before: number): void {
    let first = this.kept[0];
    while (first && this.keptFrom + first.length <= before) {
      this.keptFrom += first.length;
      this.kept.shift();
      first = this.kept[0];
    }
  }
}

/** The GPU engine under the id of the CPU engine it stands in for. */
export class GpuLiveEngine implements LiveEngine {
  readonly tierMs: number;
  readonly languages: readonly string[];
  private server: NemoSpeechServer | null = null;
  private starting: Promise<void> | null = null;
  /** Why the child does not run: it stays on the CPU from there. */
  private down: string | null = null;
  private up = false;
  private readonly streams = new Set<GpuStream>();
  private cpuTold = false;

  constructor(
    readonly id: string,
    private readonly spec: LiveGpuSpec,
    private readonly own: (id: string) => LiveEngine,
    private readonly hooks: LiveGpuHooks,
    /** The child loaded its model. */
    private readonly onLoad: () => void,
  ) {
    const info: LiveEngineInfo = LIVE_ENGINES[id as keyof typeof LIVE_ENGINES];
    this.tierMs = info.tierMs;
    this.languages = info.languages;
  }

  /** The child did not start, or was lost: a new stream has nothing to gain from this engine. */
  get gone(): boolean {
    return this.down !== null;
  }

  /** Resolves once the child is ready or will not run. Never rejects. */
  async start(): Promise<void> {
    if (this.up || this.down !== null) return;
    this.starting ??= (async () => {
      const server = new NemoSpeechServer(this.spec, this.tierMs, this.hooks, (why) =>
        this.fail(why),
      );
      this.server = server;
      try {
        await server.start();
        if (this.down !== null) return;
        this.up = true;
        this.onLoad();
      } catch (err) {
        this.fail(`it did not start: ${(err as Error).message}`);
      }
    })();
    await this.starting;
  }

  open(lang: string): LiveStream {
    const s = new GpuStream(
      this,
      this.up ? this.server : null,
      lang,
      this.tierMs,
      (this.spec.behindSeconds ?? BEHIND_SECONDS) * 1000,
    );
    this.streams.add(s);
    return s;
  }

  forget(s: GpuStream): void {
    this.streams.delete(s);
  }

  /** The child is of no more use: it is ended and every stream goes on with the CPU engine. */
  fail(why: string): void {
    if (this.down !== null) return;
    this.down = why;
    this.up = false;
    this.hooks.log(
      "warn",
      `the GPU engine stopped (${why}); live words go on with ${this.id} on the CPU`,
    );
    this.server?.stop();
    for (const s of this.streams) s.lose();
  }

  /** Lets go of the child, for good: a stream still open goes on with the CPU engine. */
  stop(): void {
    this.down ??= "stopped";
    this.up = false;
    this.server?.stop();
    for (const s of this.streams) s.lose();
  }

  /**
   * A CPU stream in place of a lost one. Without the CPU engine's files it says so, once, and gives
   * a stream with no words: the recording goes on and the final pass covers the call.
   */
  cpu(lang: string, onNone: (why: string) => void): LiveStream {
    try {
      return this.own(this.id).open(lang);
    } catch (err) {
      onNone((err as Error).message);
      if (!this.cpuTold)
        this.hooks.log(
          "error",
          `there are no more live words: the GPU engine stopped, and the CPU model ${this.id} did not load (${(err as Error).message}). The recording goes on and the final transcript covers it. \`akou models pull ${this.id}\` downloads the CPU model`,
        );
      this.cpuTold = true;
      return { push: () => [], flush: () => [], close: () => {} };
    }
  }
}

/**
 * Puts the GPU engine in front of a set's streaming engines. An engine it cannot run (the English
 * Nemotron) stays the set's own, and so does everything else of the set.
 */
export function withLiveGpu(models: ModelSet, spec: LiveGpuSpec, hooks: LiveGpuHooks): ModelSet {
  const own = models.liveEngine?.bind(models);
  if (!own) return models;
  const release = models.release?.bind(models);
  const loads = models.loads as Record<string, number>;
  let gpu: GpuLiveEngine | null = null;
  const told = new Set<string>();
  const engine = (id: string): LiveEngine => {
    // Without the child, the set's own engine: when that does not load either, it throws, and the
    // caller goes on with the recognizer.
    if (gpu?.id === id) return gpu.gone ? own(id) : gpu;
    gpu?.stop();
    gpu = null;
    if (!gpuRuns(id)) {
      if (!told.has(id)) hooks.log("info", `${id} has no GPU version, so it runs on the CPU`);
      told.add(id);
      return own(id);
    }
    gpu = new GpuLiveEngine(id, spec, own, hooks, () => {
      loads[NEMOTRON_GGUF] = (loads[NEMOTRON_GGUF] ?? 0) + 1;
    });
    return gpu;
  };
  models.liveEngine = engine;
  models.liveReady = async (id) => {
    if (!gpuRuns(id) || (gpu?.id === id && gpu.gone)) return;
    await (engine(id) as GpuLiveEngine).start();
  };
  models.release = async () => {
    gpu?.stop();
    gpu = null;
    await release?.();
  };
  return models;
}
