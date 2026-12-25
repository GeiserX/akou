import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Channel, LogEvent } from "../src/core/log/events.ts";
import type { LiveStream, LiveToken, ModelSpec } from "../src/main/asr/engine.ts";
import { PIECE_SAMPLES } from "../src/main/asr/engine-process.ts";
import type { LiveChoice } from "../src/main/asr/live-engines.ts";
import { StreamChannel } from "../src/main/asr/live-stream.ts";
import {
  type CallAccess,
  LiveAsr,
  type LiveAsrOptions,
  recognizerReviewer,
} from "../src/main/asr/live-worker.ts";
import type { LiveGpuSpec } from "../src/main/asr/nemo-speech.ts";
import { afterClosed, Unwritten } from "../src/main/asr/rejoin.ts";
import { CallManager } from "../src/main/call/manager.ts";
import { LiveWords, liveDecode } from "../src/main/dictation/live.ts";
import { ManualClock, ofType, until as poll, ScriptedEngine } from "./capture-helpers.ts";
import { concat, RATE, silence, speak } from "./fixtures/asr-fake.ts";
import { TZ, tempDir } from "./helpers.ts";

// Live words and dictation in a process of their own (`AKOU_ENGINE_HOST=child`), with the fake
// engines: what the Worker gives, what a killed process still owed, and that nothing is left.

const FIXTURES = join(import.meta.dir, "fixtures");
const FAKE = join(FIXTURES, "asr-fake.ts");
const LIVE_WORKER = join(import.meta.dir, "..", "src", "main", "asr", "live-worker.ts");
const LIVE: LiveChoice = { engine: "nemotron-3.5-560", lang: "auto" };

setDefaultTimeout(120_000);

let dir = "";
let spy = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "akou-live-child-"));
  spy = join(dir, "spy.ts");
  // The fake engines, which also say where they run and can end their process on a word (`poison`),
  // or miss what a stream starts with, as a real model that starts in speech does (`cold`, seconds).
  writeFileSync(
    spy,
    `import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createModels as fake } from ${JSON.stringify(FAKE)};
export function createModels(options, model) {
  appendFileSync(options.events, JSON.stringify({ pid: process.pid, main: Bun.isMainThread, tmp: tmpdir() }) + "\\n");
  const m = fake(options, model);
  const live = m.liveEngine.bind(m);
  m.liveEngine = (id) => {
    const e = live(id);
    if (!options.poison && !options.cold) return e;
    return { id: e.id, tierMs: e.tierMs, languages: e.languages, open: (lang) => {
      const s = e.open(lang);
      const push = s.push.bind(s);
      s.push = (x) => {
        const t = push(x).filter((k) => k.t >= (options.cold ?? 0));
        if (t.some((k) => k.text.trim() === options.poison)) process.kill(process.pid, "SIGKILL");
        return t;
      };
      return s;
    } };
  };
  return m;
}
`,
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const until = (what: string, ok: () => boolean, ms = 45_000) => poll(ok, ms, what);

/** Running: a process that ended and that nobody waited for still answers a signal. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform === "win32") return true;
  const stat = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)])
    .stdout.toString()
    .trim();
  return stat !== "" && !stat.startsWith("Z");
}

interface Ran {
  pid: number;
  main: boolean;
  tmp: string;
}
let n = 0;
function models(options: Record<string, unknown> = {}, gpu?: LiveGpuSpec) {
  const events = join(dir, `events-${n++}`);
  const spec: ModelSpec = {
    kind: "module",
    path: spy,
    model: "fake-parakeet",
    options: { events, words: true, ...options },
    ...(gpu ? { liveGpu: gpu } : {}),
  };
  const ran = (): Ran[] =>
    existsSync(events)
      ? readFileSync(events, "utf8")
          .split("\n")
          .slice(0, -1)
          .map((l) => JSON.parse(l) as Ran)
      : [];
  return { spec, ran };
}

/** The live engine's process that runs now. */
async function engine(ran: () => Ran[], nth: number): Promise<Ran> {
  await until(`engine ${nth} started`, () => ran().length >= nth);
  return ran()[nth - 1] as Ran;
}

interface RigOptions extends Omit<Partial<LiveAsrOptions>, "live"> {
  fake?: Record<string, unknown>;
  gpu?: LiveGpuSpec;
  live?: LiveChoice | null;
}

/** A real call's manager and log, with a manual clock, and the live engine in `host`. */
function rig(host: "worker" | "child", o: RigOptions = {}) {
  const { fake, gpu, live, ...rest } = o;
  const m = models(fake, gpu);
  const t = tempDir();
  cleanups.push(t.cleanup);
  const clock = new ManualClock();
  const capture = new ScriptedEngine(clock);
  const events: LogEvent[] = [];
  /** The same by call: each call numbers its lines from 1. */
  const calls = new Map<string, LogEvent[]>();
  const logs: string[] = [];
  let asr: LiveAsr | null = null;
  const mgr = new CallManager({
    root: t.dir,
    engine: capture,
    clock,
    tz: TZ,
    user: "Ana",
    budgets: { stallMs: 1e12, flushMs: 1e9 },
    onEvent: (id, e) => {
      events.push(e);
      if (!calls.has(id)) calls.set(id, []);
      calls.get(id)?.push(e);
      asr?.onEvent(id, e);
    },
    onPacket: (id, part, p, ingest) => asr?.onPacket(id, part, p, ingest),
    beforeEnd: (id) => asr?.flush(id) ?? Promise.resolve(),
  });
  asr = new LiveAsr(
    {
      models: m.spec,
      host,
      clock,
      liveEngine: () => (live === undefined ? LIVE : live),
      onLog: (level, msg) => logs.push(`${level} ${msg}`),
      ...rest,
    },
    (id) => mgr.controller(id) as CallAccess | undefined,
  );
  const a = asr;
  cleanups.push(async () => {
    // clock: a call whose flush is never answered ends with the engine, and its test is red.
    await Promise.race([mgr.quit(), Bun.sleep(10_000)]);
    await a.close();
  });
  const start = async () => {
    await a.ready;
    capture.onStart = (s) => s.capturing();
    const res = await mgr.start({ workspace: "work", title: "Sync" });
    if (!res.ok) throw new Error(res.error);
    capture.onStart = null;
  };
  /** The call's lines as its log has them: the latest revision of each. */
  const lines = (ch?: Channel) => {
    const by = new Map<string, { id: string; ch: string; text: string; a0: number; a1: number }>();
    for (const [call, all] of calls) {
      for (const e of ofType(all, "seg")) {
        const id = `${call} ${e.id}`;
        by.set(id, { ...by.get(id), ...JSON.parse(JSON.stringify(e)) });
      }
    }
    return [...by.values()].filter((l) => ch === undefined || l.ch === ch);
  };
  const said = (ch: Channel) =>
    lines(ch)
      .map((l) => l.text)
      .join(" ");
  /** Seconds of channel `ch` the engine has said it took. */
  const done = (ch: Channel, part = 1) => {
    type Part = { acked: Record<Channel, number> };
    const c = (a as unknown as { current: { parts: Map<number, Part> } | null }).current;
    return (c?.parts.get(part)?.acked[ch] ?? 0) / RATE;
  };
  const view = () => mgr.controller([...calls.keys()].at(-1) ?? "")?.view;
  return { ...m, view, asr: a, mgr, capture, clock, events, logs, start, lines, said, done };
}
type Rig = ReturnType<typeof rig>;

/** The open line on screen. */
const shown = (r: Rig, ch: Channel): string =>
  r
    .view()
    ?.provisional.current(r.clock.now())
    .find((p) => p.ch === ch)?.text ?? "";

const seq = (words: readonly string[], count: number) =>
  Array.from({ length: count }, (_, i) => words[i % words.length] as string);
/** 45 words with no pause, so the 12 s window cuts it, then short lines with pauses. */
const RUN = seq(["we", "should", "move", "the", "build", "to", "new", "box", "today"], 45);
const MIC_WORDS = [RUN, ["hello", "world"], ["yes", "yes", "yes"], ["thanks", "great", "meeting"]];
const CALL_WORDS = [
  ["ok", "deploy", "the", "box"],
  ["no", "no"],
  seq(["example", "dot", "com", "at", "sign", "no", "no"], 40),
  ["meeting", "today"],
];
const pcm = (all: readonly (readonly string[])[], voice: number, lead: number) =>
  concat(silence(lead), ...all.flatMap((w) => [speak(w, { voice }), silence(1.4)]));
const padded = (a: Float32Array, b: Float32Array) =>
  concat(a, new Float32Array(Math.max(0, b.length - a.length)));
const M = pcm(MIC_WORDS, 0, 0.4);
const C = pcm(CALL_WORDS, 3, 0.9);
const MIC = padded(M, C);
const CALL = padded(C, M);
const SECONDS = MIC.length / RATE;
const cut = (x: Float32Array, a: number, b: number) =>
  x.subarray(Math.round(a * RATE), Math.round(b * RATE));
const play = (r: Rig, a: number, b: number) =>
  r.capture.last.play(cut(MIC, a, b), cut(CALL, a, b), 0.1);

function expectWhole(r: Rig): void {
  expect(r.said("mic")).toBe(MIC_WORDS.flat().join(" "));
  expect(r.said("call")).toBe(CALL_WORDS.flat().join(" "));
  for (const ch of ["mic", "call"] as const) {
    const l = r.lines(ch);
    for (const [i, x] of l.entries()) {
      expect(x.a1).toBeGreaterThan(x.a0);
      // A line written again would lie over the one before it.
      if (i > 0) expect(x.a0).toBeGreaterThanOrEqual((l[i - 1] as { a1: number }).a1 - 0.001);
    }
  }
}

/** Plays the call, kills the engine once it has taken `at` seconds, and plays the rest. */
async function killedAt(at: number, o: { ahead?: number } & RigOptions = {}): Promise<Rig> {
  const { ahead = 0, ...rest } = o;
  const r = rig("child", rest);
  await r.start();
  const e = await engine(r.ran, 1);
  play(r, 0, at + ahead);
  await until(`${at} s taken`, () => r.done("mic") >= at - 0.11 && r.done("call") >= at - 0.11);
  process.kill(e.pid, "SIGKILL");
  play(r, at + ahead, SECONDS);
  await r.mgr.stop();
  return r;
}

describe("[LIVE-CHILD] the live engine in a process of its own", () => {
  test("starts with the app, with no model, and is gone with its folder when the app has closed it", async () => {
    const spawned = spyOn(Bun, "spawn");
    const r = rig("child");
    const proc = spawned.mock.results[0]?.value as Bun.Subprocess;
    spawned.mockRestore();
    const { loads } = await r.asr.ready;
    expect(Object.keys(loads)).toEqual(["fake-vad"]);
    const e = await engine(r.ran, 1);
    expect(e.main).toBe(true);
    expect(e.pid).not.toBe(process.pid);
    expect(e.tmp).toContain(`akou-engine-${process.pid}-`);
    expect(existsSync(e.tmp)).toBe(true);
    await r.asr.close();
    // At once, not a moment later: the app exits next. Windows keeps a running program's folder.
    expect(proc.signalCode ?? proc.exitCode).not.toBeNull();
    expect(alive(e.pid)).toBe(false);
    expect(existsSync(e.tmp)).toBe(false);
  });

  test("off, it is the Worker, its messages are the ones it always had, and no audio is kept", async () => {
    expect(process.env.AKOU_ENGINE_HOST).toBeUndefined();
    const sent: Record<string, unknown>[] = [];
    const real = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...a: unknown[]) {
      sent.push(a[0] as Record<string, unknown>);
      return (real as (...x: unknown[]) => void).apply(this, a);
    } as typeof real;
    try {
      const r = rig(undefined as unknown as "worker");
      await r.start();
      play(r, 0, 5);
      await until("5 s taken", () => r.done("mic") >= 4.9);
      type Part = { unwritten?: unknown };
      const c = (r.asr as unknown as { current: { parts: Map<number, Part> } }).current;
      expect(Object.hasOwn(c.parts.get(1) as Part, "unwritten")).toBe(false);
      await r.mgr.stop();
      expect(r.ran()).toMatchObject([{ pid: process.pid, main: false }]);
    } finally {
      Worker.prototype.postMessage = real;
    }
    expect(new Set(sent.map((m) => m.type))).toEqual(
      new Set(["init", "call", "decode-list", "audio", "end-part", "flush"]),
    );
    expect(sent.filter((m) => "resumable" in m)).toEqual([]);
  });

  for (const [name, o] of [
    ["the streaming model, embeddings", {}],
    ["the streaming model, the stream diarizer", { fake: { diarizer: "nemotron" } }],
    ["the recognizer over pauses", { live: null }],
  ] as [string, RigOptions][]) {
    test(`writes what the Worker writes on both channels: ${name}`, async () => {
      const run = async (host: "worker" | "child") => {
        const r = rig(host, {
          ...o,
          vocab: () => ({
            entries: [{ term: "Hetzner", from: "work" }] as never,
            files: [{ path: "vocabulary.md", sha256: "0" }],
          }),
        });
        await r.start();
        play(r, 0, SECONDS);
        await r.mgr.stop();
        expect(r.ran()).toHaveLength(1);
        expect(r.ran()[0]?.main).toBe(host === "child");
        const kept = new Set(["seg", "vocab.used", "speaker.centroid", "speaker.merge"]);
        return r.events
          .filter((e) => kept.has(e.type))
          .map(({ seq: _, t: __, ...e }) => JSON.stringify(e))
          .sort();
      };
      const child = await run("child");
      expect(child.length).toBeGreaterThan(8);
      expect(child).toEqual(await run("worker"));
    });
  }

  test("the second pass on its recognizer rewrites the lines, as in the Worker", async () => {
    const run = async (host: "worker" | "child") => {
      let asr: LiveAsr | null = null;
      const r = rig(host, {
        fake: { liveMissesFirst: "ok" },
        reviewEveryMs: 1000,
        review: () => ({
          name: "Parakeet",
          everySeconds: 60,
          onRecognizer: true,
          reviewer: recognizerReviewer((p, s) => (asr as LiveAsr).review(p, s)),
        }),
      });
      asr = r.asr;
      await r.start();
      r.capture.last.play(
        concat(silence(0.4), speak(["hello", "world", "ok"]), silence(3)),
        silence(4),
        0.1,
      );
      await until("the line", () => r.lines().length === 1);
      expect(r.said("mic")).toBe("hello world");
      await until("the utterance", () => {
        const c = (asr as unknown as { current: { upgrade: { closed: unknown[] } } }).current;
        return c.upgrade.closed.length > 0;
      });
      await r.clock.advance(1000);
      await until("the review", () => r.said("mic") === "hello world ok");
      await r.mgr.stop();
      return r.lines().map((l) => ({ ...l, seq: 0, t: 0 }));
    };
    expect(await run("child")).toEqual(await run("worker"));
  });

  test("lets its models go when idle, and loads them again at the next use", async () => {
    const r = rig("child", { modelIdleMinutes: () => 5 });
    await r.asr.ready;
    const clip = () => concat(silence(0.3), speak(["deploy", "today"]), silence(0.5));
    expect((await r.asr.decode(clip())).text).toBe("deploy today");
    await until("the load", () => r.asr.holdsRecognizer());
    await r.clock.advance(5 * 60_000);
    await until("the release", () => !r.asr.holdsRecognizer());
    expect((await r.asr.decode(clip())).text).toBe("deploy today");
    expect(r.asr.loads["fake-parakeet"]).toBe(2);
    expect(r.ran()).toHaveLength(1);
  });

  // On Windows a process's messages wait for its event loop, which a queue of audio never lets turn.
  test("its words come while more audio waits, not after all of it", async () => {
    const r = rig("child", { fake: { livePushMs: 100 } });
    await r.asr.ready;
    let first = 0;
    const s = r.asr.openDictation(LIVE, [], () => {
      first ||= performance.now();
    });
    const x = concat(silence(0.2), speak(["hello", "world"]), silence(5));
    for (let at = 0; at < x.length; at += RATE / 5) s.push(x.subarray(at, at + RATE / 5));
    await s.finish();
    expect(first).toBeGreaterThan(0);
    // 20 pushes of 100 ms and more come after the one that gives the first word.
    expect(performance.now() - first).toBeGreaterThan(1000);
  });
});

describe("[LIVE-CHILD] an engine that dies in a call", () => {
  // The points fall in the long run and on both sides of its cuts, in pauses, and in the repeats.
  const points = [1.1, 4.7, 12.3, 13.1, 14.9, 17.6, 19.4, 21.2, 23.5];
  for (const [name, o] of [
    ["the streaming model", { fake: { cold: 0.4 } }],
    ["the recognizer over pauses", { live: null }],
  ] as [string, RigOptions][]) {
    for (const ahead of [0, 1.5]) {
      test(`${name}: every word once, killed ${ahead ? "with audio on its way" : "between two packets"}`, async () => {
        // Its 12 s window cuts a word in two, killed or not.
        const whole = rig("child", o);
        await whole.start();
        play(whole, 0, SECONDS);
        await whole.mgr.stop();
        const said = (r: Rig) => (["mic", "call"] as const).map((ch) => r.said(ch));
        if (o.live !== null) expectWhole(whole);
        for (let i = 0; i < points.length; i += 3) {
          const runs = points.slice(i, i + 3).map((at) => killedAt(at, { ...o, ahead }));
          for (const r of await Promise.all(runs)) {
            expect(said(r)).toEqual(said(whole));
            if (o.live !== null) expectWhole(r);
            expect(r.ran()).toHaveLength(2);
            // The recording never noticed.
            expect(ofType(r.events, "part.ended")).toHaveLength(1);
            expect(ofType(r.events, "gap")).toEqual([]);
            expect(ofType(r.events, "call.ended")).toHaveLength(1);
          }
        }
      });
    }
  }

  test("the open line starts again on screen and goes on, before any line closes", async () => {
    const r = rig("child");
    await r.start();
    // A second at a time: no open line is written for audio that is long past.
    const follow = async (a: number, b: number) => {
      for (let t = a; t < b; t++) {
        play(r, t, t + 1);
        await until(`${t + 1} s taken`, () => r.done("mic") >= t + 0.89);
      }
    };
    await follow(0, 5);
    await until("the open line", () => shown(r, "mic").split(" ").length >= 6);
    process.kill((await engine(r.ran, 1)).pid, "SIGKILL");
    await until("it is taken off", () => shown(r, "mic") === "");
    await follow(5, 8);
    await until("a longer one", () => shown(r, "mic").split(" ").length > 8);
    const text = shown(r, "mic");
    expect(RUN.join(" ")).toStartWith(text);
    expect(r.lines("mic")).toEqual([]);
  });

  test("three times in one call", async () => {
    const r = rig("child");
    await r.start();
    let from = 0;
    for (const [i, to] of [5.2, 14.1, 19.9].entries()) {
      const e = await engine(r.ran, i + 1);
      play(r, from, to);
      await until(`${to} s taken`, () => r.done("mic") >= to - 0.11);
      process.kill(e.pid, "SIGKILL");
      await until("it is gone", () => !alive(e.pid));
      from = to;
    }
    play(r, from, SECONDS);
    await r.mgr.stop();
    expectWhole(r);
    expect(r.ran()).toHaveLength(4);
  });

  test("twice, the second time before the new engine is past the audio it was given again", async () => {
    const again = async (at: number) => {
      const r = rig("child", { fake: { livePushMs: 4 } });
      await r.start();
      play(r, 0, at);
      await until(`${at} s taken`, () => r.done("mic") >= at - 0.11 && r.done("call") >= at - 0.11);
      process.kill((await engine(r.ran, 1)).pid, "SIGKILL");
      await until("the audio goes again", () => r.ran().length === 2 && r.done("mic") < at - 0.11);
      const from = r.done("mic");
      await until("some of it is taken", () => r.done("mic") > from + 2.5);
      expect(r.done("mic")).toBeLessThan(at - 0.11);
      process.kill((await engine(r.ran, 2)).pid, "SIGKILL");
      play(r, at, SECONDS);
      await r.mgr.stop();
      return r;
    };
    // In the long run, and right after its cut.
    for (const r of await Promise.all([again(11.6), again(17)])) {
      expect(r.ran()).toHaveLength(3);
      expectWhole(r);
    }
  });

  test("while the call stops: its last line still comes before the call's end", async () => {
    // Slow enough that the kill falls inside the flush.
    const r = rig("child", { fake: { livePushMs: 6 } });
    await r.start();
    const e = await engine(r.ran, 1);
    play(r, 0, SECONDS);
    const stopped = r.mgr.stop();
    type Host = { flushes: Map<number, unknown> };
    await until("the flush", () => (r.asr as unknown as Host).flushes.size > 0);
    process.kill(e.pid, "SIGKILL");
    let over = false;
    void stopped.then(() => {
      over = true;
    });
    await until("the call's end", () => over);
    expect(r.ran()).toHaveLength(2);
    expectWhole(r);
    const types = r.events.map((x) => x.type);
    expect(types.lastIndexOf("seg")).toBeLessThan(types.indexOf("call.ended"));
  });

  test("a line of a pause before it is not written again, and a pause's length is kept", async () => {
    const r = rig("child");
    await r.start();
    const e = await engine(r.ran, 1);
    const say = (w: string[]) => {
      const x = concat(silence(0.4), speak(w), silence(3));
      r.capture.last.play(x, silence(x.length / RATE), 0.1);
    };
    say(["hello", "world"]);
    r.mgr.pause();
    await r.clock.advance(60_000);
    r.mgr.resume();
    say(["thanks", "great"]);
    await until("both lines", () => r.lines("mic").length === 2);
    process.kill(e.pid, "SIGKILL");
    say(["ok", "today"]);
    await r.mgr.stop();
    expect(r.said("mic")).toBe("hello world thanks great ok today");
  });

  test("after a recording broke off: its last line is written then, not with the next recording", async () => {
    const r = rig("child", { fake: { livePushMs: 10 } });
    await r.start();
    const x = concat(silence(0.4), speak(["hello", "world"]), silence(0.3));
    r.capture.last.play(x, silence(x.length / RATE), 0.1);
    // The recorder dies, and the next one waits for the manual clock.
    r.capture.last.exit(null, "SIGSEGV");
    await until("the part's end", () => ofType(r.events, "part.ended").length === 1);
    expect(r.lines()).toEqual([]);
    process.kill((await engine(r.ran, 1)).pid, "SIGKILL");
    await until("the line", () => r.said("mic") === "hello world");
    expect(r.ran()).toHaveLength(2);
    await r.mgr.stop();
    expect(r.said("mic")).toBe("hello world");
  });

  test("a call that is still stopping gets its lines, and so does the one that began after it", async () => {
    const r = rig("child", { fake: { livePushMs: 6 } });
    await r.start();
    const e = await engine(r.ran, 1);
    play(r, 0, SECONDS);
    const stopped = r.mgr.stop();
    type Host = { flushes: Map<number, unknown> };
    await until("the flush", () => (r.asr as unknown as Host).flushes.size > 0);
    r.capture.onStart = (s) => s.capturing();
    const next = await r.mgr.start({ workspace: "work", title: "Next" });
    if (!next.ok) throw new Error(next.error);
    const x = concat(silence(0.4), speak(["great", "today"]), silence(1.6));
    r.capture.last.play(x, silence(x.length / RATE), 0.1);
    process.kill(e.pid, "SIGKILL");
    await stopped;
    await r.mgr.stop();
    expect(r.said("mic")).toBe(`${MIC_WORDS.flat().join(" ")} great today`);
    expect(r.said("call")).toBe(CALL_WORDS.flat().join(" "));
    expect(r.ran()).toHaveLength(2);
  });

  test("audio that kills every engine is left out in the end, and the words after it come", async () => {
    const r = rig("child", { fake: { poison: "deploy" } });
    await r.start();
    const x = concat(
      silence(0.4),
      speak(["hello", "world"]),
      silence(1.4),
      speak(["great", "meeting", "deploy"]),
      silence(1.4),
    );
    r.capture.last.play(x, silence(x.length / RATE), 0.1);
    await until("the last engine", () => r.logs.some((l) => l.includes("on the same audio")));
    // The words before it are lost with it, and do not stay on screen as an open line.
    expect(shown(r, "mic")).toBe("");
    const after = concat(silence(0.5), speak(["thanks", "great"]), silence(1.5));
    r.capture.last.play(after, silence(after.length / RATE), 0.1);
    await r.mgr.stop();
    expect(r.said("mic")).toBe("hello world thanks great");
    expect(r.ran()).toHaveLength(4);
    expect(ofType(r.events, "call.ended")).toHaveLength(1);
  });

  test("the app keeps seconds of a call's audio, not all of it", async () => {
    const r = rig("child");
    await r.start();
    let most = 0;
    type Part = { unwritten: Record<Channel, Unwritten> };
    const parts = () =>
      (r.asr as unknown as { current: { parts: Map<number, Part> } }).current.parts;
    for (let round = 0; round < 6; round++) {
      play(r, 0, SECONDS);
      await until("taken", () => r.done("mic") >= (round + 1) * SECONDS - 0.2);
      for (const ch of ["mic", "call"] as const)
        most = Math.max(most, (parts().get(1) as Part).unwritten[ch].size / RATE);
    }
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThan(25);
    r.capture.last.play(silence(40), silence(40), 0.1);
    await until("the silence", () => r.done("mic") >= 6 * SECONDS + 39.8);
    for (const ch of ["mic", "call"] as const)
      expect((parts().get(1) as Part).unwritten[ch].size / RATE).toBeLessThan(8);
    const last = parts().get(1) as Part;
    await r.mgr.stop();
    // An ended part's lines are all here.
    expect([last.unwritten.mic.size, last.unwritten.call.size]).toEqual([0, 0]);
  });
});

describe("[LIVE-CHILD] a dictation", () => {
  const WORDS = ["hello", "world", "we", "should", "move", "the", "build", "today"];
  const spoken = concat(
    silence(0.2),
    speak(WORDS.slice(0, 3)),
    silence(1),
    speak(WORDS.slice(3)),
    silence(0.3),
  );
  const open = (r: Rig) => (on: (t: LiveToken[], from?: number) => void) =>
    r.asr.openDictation(LIVE, ["en"], on);

  test("whose engine dies fails, and the same audio asked for again at once comes whole", async () => {
    const r = rig("child", { fake: { livePushMs: 5 } });
    await r.asr.ready;
    const shown: string[] = [];
    const words = new LiveWords(open(r), (t) => shown.push(t));
    words.push(spoken.subarray(0, 2.5 * RATE));
    await until("its first words", () => shown.length > 0);
    process.kill((await engine(r.ran, 1)).pid, "SIGKILL");
    words.push(spoken.subarray(2.5 * RATE));
    // As a session does at the release: its stream's words, or the whole recording again.
    const d = await words.finish().then(
      () => "half of it",
      () => liveDecode(open(r), spoken).then((x) => x.text),
    );
    expect(d).toBe(WORDS.join(" "));
    expect(words.ok()).toBe(false);
  });

  test("a decode asked for in the moment its engine dies is answered", async () => {
    const r = rig("child", { fake: { slowMs: 60_000 } });
    await r.asr.ready;
    const first = r.asr.decode(spoken);
    await until("the decode", () => r.ran().length === 1);
    let again: Promise<string> | null = null;
    const failed = first.catch((err: Error) => {
      // The very next thing after the failure, before anything else runs.
      again = r.asr.speech(spoken).then(String);
      return err;
    });
    process.kill((await engine(r.ran, 1)).pid, "SIGKILL");
    expect(await failed).toBeInstanceOf(Error);
    expect(String(await failed)).toContain("the recognizer stopped");
    expect(await Promise.race([again, Bun.sleep(15_000).then(() => "no answer")])).toBe("true");
  });

  test("longer than one piece of audio is whole and in order, with a call's audio around it", async () => {
    const r = rig("child");
    await r.start();
    play(r, 0, 3);
    const long = concat(speak(["hello"]), silence(PIECE_SAMPLES / RATE + 2), speak(["world"]));
    const d = r.asr.decode(concat(silence(0.3), long, silence(0.5)));
    play(r, 3, SECONDS);
    expect((await d).text).toBe("hello world");
    await r.mgr.stop();
    expectWhole(r);
  });

  test("words during a call do not touch the call's", async () => {
    const r = rig("child");
    await r.start();
    play(r, 0, 6);
    const d = liveDecode(open(r), spoken);
    play(r, 6, SECONDS);
    expect((await d).text).toBe(WORDS.join(" "));
    await r.mgr.stop();
    expectWhole(r);
  });
});

describe("[LIVE-CHILD] the GPU engine's own program", () => {
  function fakeGpu(faults: string[] = []) {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const model = join(t.dir, "model.gguf");
    writeFileSync(model, "");
    const log = join(t.dir, "log");
    const spec: LiveGpuSpec = {
      model,
      // A busy machine is not what these tests are about.
      behindSeconds: 600,
      command: [
        process.execPath,
        join(FIXTURES, "fake-nemo-speech.ts"),
        "--fake-log",
        log,
        ...faults,
      ],
    };
    const pids = () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .flatMap((l) => (JSON.parse(l) as { pid?: number }).pid ?? [])
        : [];
    return { spec, pids };
  }

  test("ends with the engine that started it, killed or closed, and the call's words stay whole", async () => {
    const gpu = fakeGpu();
    const r = rig("child", { gpu: gpu.spec });
    await r.start();
    play(r, 0, 14);
    await until("14 s taken", () => r.done("mic") >= 13.8);
    const [first] = gpu.pids() as [number];
    expect(alive(first)).toBe(true);
    process.kill((await engine(r.ran, 1)).pid, "SIGKILL");
    await until("the first program ended", () => !alive(first));
    play(r, 14, SECONDS);
    await r.mgr.stop();
    expectWhole(r);
    const second = gpu.pids().at(-1) as number;
    expect(second).not.toBe(first);
    expect(alive(second)).toBe(true);
    await r.asr.close();
    await until("the second program ended", () => !alive(second));
  });

  test("lost while the new engine still tells old words from new ones: every word once", async () => {
    // Seconds of a stream's audio: the new one starts 3 s back, and is sure 2 s after the last line.
    // The first engine lost its program too, so the CPU engine wrote the old words.
    for (const s of ["1.5", "3.2", "4.4", "30"]) {
      const gpu = fakeGpu(["--fake-die-after", s]);
      const runs = [12.3, 13.1, 14.9, 19.4].map((at) => killedAt(at, { gpu: gpu.spec }));
      for (const r of await Promise.all(runs)) expectWhole(r);
    }
  });

  for (const how of ["is killed", "quits", "crashes"] as const) {
    test(`nothing is left of an app that ${how}`, async () => {
      const gpu = fakeGpu();
      const m = models({}, gpu.spec);
      const go = join(dir, `go-${n++}`);
      const app = join(dir, `app-${n++}.ts`);
      writeFileSync(
        app,
        `import { existsSync } from "node:fs";
import { LiveAsr } from ${JSON.stringify(LIVE_WORKER)};
const asr = new LiveAsr({ models: ${JSON.stringify(m.spec)} }, () => undefined);
await asr.ready;
await asr.warmDictation(${JSON.stringify(LIVE)});
console.log("warm");
while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(10);
if (${how === "crashes"}) setTimeout(() => { throw new Error("the app crashes on purpose"); }, 0);
else { await asr.close(); process.exit(0); }
`,
      );
      const p = Bun.spawn([process.execPath, app], {
        env: { ...process.env, AKOU_ENGINE_HOST: "child" },
        stdout: "pipe",
        stderr: "ignore",
      });
      cleanups.push(() => p.kill("SIGKILL"));
      const { value } = await p.stdout.getReader().read();
      expect(new TextDecoder().decode(value)).toContain("warm");
      const e = m.ran()[0] as Ran;
      const program = gpu.pids()[0] as number;
      expect([e.main, alive(e.pid), alive(program), existsSync(e.tmp)]).toEqual([
        true,
        true,
        true,
        true,
      ]);
      if (how === "is killed") p.kill("SIGKILL");
      else writeFileSync(go, "");
      await p.exited;
      await until("both programs ended", () => !alive(e.pid) && !alive(program));
      // Windows ends the engine at one moment with a killed app: the next start removes the folder.
      if (process.platform === "win32" && how !== "quits") await rig("child").asr.ready;
      await until("its folder is gone", () => !existsSync(e.tmp));
    });
  }
});

describe("[LIVE-CHILD] an engine that goes on after another's lines", () => {
  const words = (...w: [string, number][]): LiveToken[] =>
    w.map(([text, t]) => ({ text: ` ${text}`, t, conf: 1 }));
  /** The GPU engine as a script: a second of audio at a time, and its loss when `lost` is set. */
  function scripted(answers: Record<number, LiveToken[]>) {
    let s = 0;
    const o = {
      behind: 0,
      lost: null as LiveToken[] | null,
      stream: {
        push: () => answers[++s] ?? [],
        flush: () => [],
        close: () => {},
        behind: () => o.behind * RATE,
        // What `LiveStream.recover` promises: everything since `from`, once.
        recover: (from: number) => {
          const all = o.lost;
          o.lost = null;
          return all?.filter((t) => t.t >= from) ?? null;
        },
      } as unknown as LiveStream,
    };
    const c = new StreamChannel(o.stream, { pause: 1, window: 12, tierMs: 560 });
    c.resume(0, { from: 3 * RATE, closed: words(["move", 1], ["the", 2.9]) });
    let at = 0;
    const push = () => c.push(1, at++ * RATE, silence(1)).map((l) => l.text);
    return { o, c, push };
  }

  test("its late answers are waited for, and its late times allowed", () => {
    const { o, c, push } = scripted({
      8: words(["move", 1.7], ["the", 3.6], ["build", 5]),
    });
    for (o.behind = 1; o.behind < 8; o.behind++) expect(push()).toEqual([]);
    o.behind = 0;
    expect([...push(), ...c.flush().map((l) => l.text)]).toEqual(["build"]);
  });

  test("lost while its words are held back, it leaves none of them twice", () => {
    const { o, c, push } = scripted({ 4: words(["move", 1], ["the", 3.3]) });
    for (let i = 0; i < 4; i++) expect(push()).toEqual([]);
    o.lost = words(["the", 3], ["build", 3.6], ["today", 4.4]);
    expect([...push(), ...push(), ...c.flush().map((l) => l.text)]).toEqual(["build today"]);
  });

  test("lost later, a closed word it timed after that line's end is not written again", () => {
    const { o, c, push } = scripted({
      6: words(["move", 1], ["the", 3.3], ["build", 5.4]),
    });
    for (let i = 0; i < 6; i++) expect(push()).toEqual([]);
    expect(c.open()?.text).toBe("build");
    o.lost = words(["the", 3.3], ["build", 5.4], ["today", 6]);
    expect([...push(), ...c.flush().map((l) => l.text)]).toEqual(["build today"]);
  });

  test("lost again while its words are held back, with a long chunk and a short pause: from the same place", () => {
    const stream: LiveStream = { push: () => [], flush: () => [], close: () => {} };
    const c = new StreamChannel(stream, { pause: 0.3, window: 12, tierMs: 1120 });
    c.resume(0, { from: 2 * RATE, closed: [{ text: " one", t: 1.5, conf: 1 }] });
    for (let at = 0; at < 5.6 * RATE; at += RATE / 10) {
      c.push(1, at, silence(0.1));
      expect(c.unwritten()).toBe(2 * RATE);
    }
  });

  test("a word may be timed a chunk later than its line has it, when the CPU engine wrote that", () => {
    const closed = words(["move", 1], ["the", 2]);
    const again = words(["move", 1.8], ["the", 2.8], ["build", 3.2]);
    expect(afterClosed(closed, again, 0.5, 560, true)).toEqual(words(["build", 3.2]));
  });
});

describe("[LIVE-CHILD] the audio kept for another engine", () => {
  const chunk = (at: number, s: number) => ({ start: at * RATE, samples: silence(s) });
  const tok = (t: number): LiveToken => ({ text: " x", t, conf: 1 });
  const kept = (u: Unwritten) => {
    const { chunks, resume } = u.again();
    return [chunks.map((c) => c.start / RATE), resume.from / RATE, resume.closed.map((t) => t.t)];
  };

  test("goes back three seconds from the last line, and never over a gap", () => {
    const u = new Unwritten();
    for (let s = 0; s < 10; s++) u.push(chunk(s, 1));
    u.written(8 * RATE, [tok(1), tok(5.5), tok(7.2)]);
    expect(kept(u)).toEqual([[5, 6, 7, 8, 9], 8, [5.5, 7.2]]);
    // Positions only move on.
    u.keep(2 * RATE);
    expect(kept(u)[1]).toBe(8);
    u.push(chunk(20, 1));
    u.push(chunk(21, 1));
    u.keep(21 * RATE);
    expect(kept(u)).toEqual([[20, 21], 21, []]);
    u.clear();
    expect(u.size).toBe(0);
  });
});
