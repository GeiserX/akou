/**
 * The experimental GPU live engine (`asr.live.gpu`, src/main/asr/nemo-speech.ts) against a fake
 * `nemo-speech` child: its words reach a call's lines and a dictation, and when the child does not
 * start, dies or falls behind, the CPU engine goes on with no word lost and none written twice.
 * No model is loaded here.
 */

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveToken } from "../src/main/asr/engine.ts";
import { tokenText } from "../src/main/asr/live-stream.ts";
import { LiveAsr, type LiveOut, LivePipeline } from "../src/main/asr/live-worker.ts";
import { freePort } from "../src/main/asr/llama-server.ts";
import type { LiveGpuHooks, LiveGpuSpec } from "../src/main/asr/nemo-speech.ts";
import {
  appended,
  gpuRuns,
  guarded,
  serveArgs,
  spread,
  withLiveGpu,
} from "../src/main/asr/nemo-speech.ts";
import {
  liveGpuSpec,
  NEMO_SPEECH_BUILD,
  NEMOTRON_GGUF,
  NEMOTRON_GGUF_FILE,
} from "../src/main/asr/nemo-speech-catalog.ts";
import { afterClosed } from "../src/main/asr/rejoin.ts";
import { LiveWords, liveDecode } from "../src/main/dictation/live.ts";
import { concat, FakeModels, type FakeOptions, RATE, silence, speak } from "./fixtures/asr-fake.ts";
import { tempDir } from "./helpers.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-nemo-speech.ts");
const FAKE_MODELS = join(import.meta.dir, "fixtures", "asr-fake.ts");
const ENGINE = "nemotron-3.5-560";
/** How a killed child's end is reported: Windows has no signals, only an exit code. */
const KILLED = process.platform === "win32" ? "1" : "SIGKILL";
const noSpeakers = { centroids: [], merges: [], unmerged: [], ids: [] };

/** Real child processes, which a busy CI machine starts slowly. */
setDefaultTimeout(30_000);
/** How many times faster than it was spoken a call is played. */
const SPEED = 14;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A fake child with these faults, and what it wrote about itself. */
function fakeGpu(faults: string[] = [], o: Partial<LiveGpuSpec> = {}) {
  const t = tempDir();
  cleanups.push(t.cleanup);
  const model = join(t.dir, "model.gguf");
  writeFileSync(model, "");
  const file = join(t.dir, "log");
  const spec: LiveGpuSpec = {
    model,
    command: [process.execPath, FAKE, "--fake-log", file, ...faults],
    ...o,
  };
  const wrote = () =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map(
            (l) =>
              JSON.parse(l) as { pid?: number; argv?: string[]; session?: unknown; whole?: string },
          )
      : [];
  const pids = () => wrote().flatMap((l) => (l.pid === undefined ? [] : [l.pid]));
  return { spec, wrote, pids };
}

/** Running: a process that has ended but that nobody waited for still answers a signal. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform === "win32") return true;
  const stat = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString();
  return stat.trim() !== "" && !stat.trim().startsWith("Z");
};

async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) throw new Error(`never: ${what}`);
    await Bun.sleep(10);
  }
}

/** A pipeline whose streaming engine is the fake child in front of the fake CPU engine. */
function rig(
  gpu: LiveGpuSpec | null,
  o: FakeOptions = {},
  port?: () => Promise<number>,
  lsof?: string[],
) {
  const models = new FakeModels(o);
  const logs: string[] = [];
  const hooks: LiveGpuHooks = {
    log: (level, msg) => logs.push(`${level} ${msg}`),
    ...(port ? { freePort: port } : {}),
    ...(lsof ? { lsof } : {}),
  };
  const set = gpu ? withLiveGpu(models, gpu, hooks) : models;
  const out: LiveOut[] = [];
  const p = new LivePipeline(
    set,
    {},
    (x) => out.push(x),
    () => 0,
  );
  cleanups.push(async () => {
    p.stop();
    await set.release?.();
  });
  const lines = (ch: "mic" | "call") =>
    out
      .filter((x): x is Extract<LiveOut, { type: "seg" }> => x.type === "seg" && x.ch === ch)
      .map((s) => ({ text: s.text, a0: s.a0, a1: s.a1 }));
  return { p, set, models, out, logs, lines };
}

/** Audio on both channels, 0.1 s at a time, `speed` times faster than it was spoken. */
async function call(
  p: LivePipeline,
  mic: Float32Array,
  far: Float32Array,
  speed: number,
  at?: { seconds: number; run: () => void },
): Promise<void> {
  const step = RATE / 10;
  const began = performance.now();
  let done = false;
  for (let i = 0; i < Math.max(mic.length, far.length); i += step) {
    if (at && !done && i / RATE >= at.seconds) {
      at.run();
      done = true;
    }
    if (i < mic.length) p.audio(1, "mic", i, mic.subarray(i, i + step));
    if (i < far.length) p.audio(1, "call", i, far.subarray(i, i + step));
    const wait = began + ((i + step) / RATE / speed) * 1000 - performance.now();
    if (wait > 0) await Bun.sleep(wait);
  }
}

const SAID = [
  ["we", "should", "move", "the", "build", "to", "the", "new", "box"],
  ["yes", "yes", "the", "meeting", "today"],
  ["hello", "world", "we", "move", "to", "the", "box", "the", "build", "ok"],
  ["thanks", "great"],
];
const ANSWERED = [["ok", "great"], ["no", "no", "no"], ["the", "deploy", "today"], ["yes"]];
const audioOf = (sentences: string[][], first: number) =>
  concat(silence(first), ...sentences.flatMap((s) => [speak(s), silence(1.6)]));
const MIC = audioOf(SAID, 0.5);
const FAR = audioOf(ANSWERED, 2);
const texts = (s: string[][]) => s.map((w) => w.join(" "));

/** Every line as said, each once, in order and never over the one before it. */
function expectWhole(r: ReturnType<typeof rig>): void {
  expect(r.lines("mic").map((l) => l.text)).toEqual(texts(SAID));
  expect(r.lines("call").map((l) => l.text)).toEqual(texts(ANSWERED));
  for (const ch of ["mic", "call"] as const) {
    const ls = r.lines(ch);
    ls.slice(1).forEach((l, i) => {
      expect(l.a0).toBeGreaterThanOrEqual(ls[i]?.a1 as number);
    });
  }
}

const cpuLoads = (r: ReturnType<typeof rig>) => r.models.loads[ENGINE] ?? 0;
const live = { engine: ENGINE, lang: "auto" };

describe("[ASR-GPU] the GPU live engine on a call", () => {
  test("one child writes both channels' lines, its CPU engine never loads, and release ends it", async () => {
    const gpu = fakeGpu();
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, SPEED);
    await r.p.endPart(1);
    expectWhole(r);
    expect(cpuLoads(r)).toBe(0);
    expect(gpu.pids().length).toBe(1);
    expect(gpu.wrote().filter((l) => l.session)).toEqual([
      { session: { sample_rate: RATE, language: "auto", verbatim: true } },
      { session: { sample_rate: RATE, language: "auto", verbatim: true } },
    ]);
    // A line sits where it was said: the first word starts at 0.5 s and the engine's chunk is 0.56 s.
    expect(Math.abs((r.lines("mic")[0]?.a0 as number) - 0.5)).toBeLessThan(1);
    const pid = gpu.pids()[0] as number;
    expect(alive(pid)).toBe(true);
    await r.set.release?.();
    await until("the child ended", () => !alive(pid));
  });

  // At several places: inside a word, between words, inside a pause, and with a line just closed.
  // The CPU engine answers as late as the GPU did, up to 0.25 s later (sherpa-onnx waits that long
  // for the other channel's chunk), or later still.
  for (const [seconds, liveTierMs] of [1.95, 3.1, 4.6, 5.6, 9].flatMap((s) =>
    [560, 810, 1400].map((ms) => [s, ms] as const),
  )) {
    test(`killed ${seconds} s into a call, a CPU engine ${liveTierMs} ms late goes on: every word once`, async () => {
      const gpu = fakeGpu();
      const r = rig(gpu.spec, { liveTierMs });
      await r.p.beginCall({ ...noSpeakers, live });
      await call(r.p, MIC, FAR, SPEED, {
        seconds,
        run: () => process.kill(gpu.pids()[0] as number, "SIGKILL"),
      });
      await r.p.endPart(1);
      expectWhole(r);
      expect(cpuLoads(r)).toBe(1);
      expect(r.logs.filter((l) => l.startsWith("warn"))).toEqual([
        `warn the GPU engine stopped (it exited with ${KILLED}); live words go on with ${ENGINE} on the CPU`,
      ]);
    });
  }

  for (const liveTierMs of [560, 810, 1400]) {
    test(`killed just after a line closed, before a CPU engine ${liveTierMs} ms late has its last word: no word again`, async () => {
      const gpu = fakeGpu();
      const r = rig(gpu.spec, { liveTierMs });
      // Unbroken speech: the line is cut at 12 s, as soon as the next word is there. The cut falls
      // in a run of "no", each of them said.
      const said = [
        ...Array.from({ length: 3 }, () => SAID[2]?.slice(0, 9) as string[]).flat(),
        ...["today", "we", "deploy", "no", "no", "no", "no"],
        ...(SAID[0] as string[]),
      ];
      const mic = concat(silence(0.5), speak(said), silence(1.6));
      await r.p.beginCall({ ...noSpeakers, live });
      let killed = false;
      const step = RATE / 10;
      for (let i = 0; i < mic.length; i += step) {
        r.p.audio(1, "mic", i, mic.subarray(i, i + step));
        r.p.audio(1, "call", i, new Float32Array(step));
        await Bun.sleep(100 / SPEED);
        if (!killed && r.lines("mic").length === 1) {
          process.kill(gpu.pids()[0] as number, "SIGKILL");
          await until("the engine was given up", () => r.logs.some((l) => l.startsWith("warn")));
          killed = true;
        }
      }
      await r.p.endPart(1);
      const got = r.lines("mic").map((l) => l.text);
      expect(got.length).toBeGreaterThan(1);
      expect(got.join(" ")).toBe(said.join(" "));
      expect(cpuLoads(r)).toBe(1);
    });

    test(`killed between two parts, with a CPU engine ${liveTierMs} ms late: both parts are whole`, async () => {
      // The child missed the last word of part 1, which the CPU engine would hear: a part that has
      // ended is not decoded again, or part 2's line would start in part 1.
      const gpu = fakeGpu(["--fake-deaf", "ok"]);
      const r = rig(gpu.spec, { liveTierMs });
      await r.p.beginCall({ ...noSpeakers, live });
      const play = async (part: number, x: Float32Array) => {
        for (let i = 0; i < x.length; i += RATE / 10) {
          r.p.audio(part, "mic", i, x.subarray(i, i + RATE / 10));
          await Bun.sleep(100 / SPEED);
        }
        await r.p.endPart(part);
      };
      await play(1, concat(silence(0.5), speak(["hello", "world", "box", "ok"]), silence(0.05)));
      process.kill(gpu.pids()[0] as number, "SIGKILL");
      await until("the engine was given up", () => r.logs.some((l) => l.startsWith("warn")));
      await play(2, concat(speak(["thanks", "great"]), silence(0.3)));
      const segs = r.out.filter((x): x is Extract<LiveOut, { type: "seg" }> => x.type === "seg");
      expect(segs.map((s) => [s.part, s.text])).toEqual([
        [1, "hello world box"],
        [2, "thanks great"],
      ]);
    });
  }

  test("killed after a line was cut in unbroken speech, no word of the closed line comes again", async () => {
    const gpu = fakeGpu();
    const r = rig(gpu.spec, { liveTierMs: 810 });
    // 16.6 s with no pause: the first line is cut at 12 s, inside the audio the CPU engine reads.
    const said = Array.from({ length: 5 }, () => SAID[2]?.slice(0, 9) as string[]).flat();
    const audio = concat(silence(0.5), speak(said), silence(1.6));
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, audio, silence(1), SPEED, {
      seconds: 14,
      run: () => process.kill(gpu.pids()[0] as number, "SIGKILL"),
    });
    await r.p.endPart(1);
    const got = r.lines("mic").map((l) => l.text);
    expect(got.length).toBeGreaterThan(1);
    expect(got.join(" ")).toBe(said.join(" "));
    expect(cpuLoads(r)).toBe(1);
  });

  test("the control: with the CPU engine deaf, the same kill loses every later word", async () => {
    const gpu = fakeGpu();
    const r = rig(gpu.spec, { liveFails: true });
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, SPEED, {
      seconds: 9,
      run: () => process.kill(gpu.pids()[0] as number, "SIGKILL"),
    });
    await r.p.endPart(1);
    const got = r.lines("mic").map((l) => l.text);
    expect(got.length).toBeLessThan(SAID.length);
    expect(got).toEqual(texts(SAID).slice(0, got.length));
    // The CPU model's files are missing: said once, with what to do.
    const errors = r.logs.filter((l) => l.startsWith("error"));
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain(`akou models pull ${ENGINE}`);
  });

  // Said again, not heard twice: on both sides of the closed line, and of the kill.
  for (const [before, after] of [
    [
      ["no", "no"],
      ["no", "no", "we", "move"],
    ],
    [
      ["we", "move", "yes", "yes", "yes"],
      ["yes", "yes", "yes"],
    ],
    [["yes"], ["yes", "the", "box"]],
  ] as [string[], string[]][]) {
    for (const seconds of [0.9, 1.6, 2.6]) {
      test(`"${before.join(" ")}", then "${after.join(" ")}", killed ${seconds} s after the first: every repeat stays`, async () => {
        const gpu = fakeGpu();
        const r = rig(gpu.spec);
        const first = concat(silence(0.5), speak(before));
        const mic = concat(first, silence(1.2), speak(after), silence(1.6));
        await r.p.beginCall({ ...noSpeakers, live });
        await call(r.p, mic, silence(1), SPEED, {
          seconds: first.length / RATE + seconds,
          run: () => process.kill(gpu.pids()[0] as number, "SIGKILL"),
        });
        await r.p.endPart(1);
        expect(r.lines("mic").map((l) => l.text)).toEqual([before.join(" "), after.join(" ")]);
        expect(cpuLoads(r)).toBe(1);
      });
    }
  }

  test("the CPU engine misses the closed word that is then said again: the new one stays", async () => {
    const gpu = fakeGpu();
    const r = rig(gpu.spec, { liveMissesFirst: "box" });
    const first = concat(silence(0.5), speak(["move", "the", "box"]));
    const mic = concat(first, silence(1.2), speak(["box", "today"]), silence(1.6));
    await r.p.beginCall({ ...noSpeakers, live });
    let killed = false;
    for (let i = 0; i < mic.length; i += RATE / 10) {
      r.p.audio(1, "mic", i, mic.subarray(i, i + RATE / 10));
      r.p.audio(1, "call", i, new Float32Array(RATE / 10));
      await Bun.sleep(100 / SPEED);
      if (killed || r.lines("mic").length === 0) continue;
      killed = true;
      process.kill(gpu.pids()[0] as number, "SIGKILL");
      await until("the engine was given up", () => r.logs.some((l) => l.startsWith("warn")));
    }
    await r.p.endPart(1);
    expect(r.lines("mic").map((l) => l.text)).toEqual(["move the box", "box today"]);
  });

  // The real CPU engine, started in the middle of a repeated "yes", wrote none of the ones said
  // after it. Started 2.5 s or more before the end of the closed words, it wrote the new ones.
  test("the CPU engine starts 3 s before the end of the last closed line", async () => {
    const gpu = fakeGpu();
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    const s = r.set.liveEngine?.(ENGINE).open("auto");
    if (!s) throw new Error("no live engine");
    const said = speak([...(SAID[2] as string[]), ...(SAID[2] as string[])]);
    for (let i = 0; i < said.length; i += RATE / 10) s.push(said.subarray(i, i + RATE / 10));
    const closed = Math.floor(said.length / RATE);
    expect(closed).toBeGreaterThan(3);
    expect(s.recover?.(closed)).toBeNull();
    process.kill(gpu.pids()[0] as number, "SIGKILL");
    await until("the engine was given up", () => r.logs.some((l) => l.startsWith("warn")));
    expect(s.recover?.(closed)).not.toBeNull();
    const cpu = r.models.liveEngines.at(-1)?.streams.at(-1);
    const before = closed - (said.length - (cpu?.pos ?? 0)) / RATE;
    // Audio is kept in the pieces it came in, 0.1 s each.
    expect(before).toBeGreaterThan(2.99);
    expect(before).toBeLessThan(3.11);
    s.close();
  });

  test("neither engine loads: the call's lines come from the recognizer", async () => {
    const r = rig(fakeGpu(["--fake-refuse", "no Metal device"]).spec, { liveFails: true });
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, 1e6);
    await r.p.endPart(1);
    expect(r.lines("mic").map((l) => l.text)).toEqual(texts(SAID));
    expect(r.out).toContainEqual(
      expect.objectContaining({ type: "log", msg: expect.stringContaining("did not load") }),
    );
  });

  for (const [name, o] of [
    ["that the CPU engine does not hear", { liveMissesFirst: "box" }],
    ["with no engine left after it", { liveFails: true }],
  ] as const) {
    test(`words shown by a child that dies, ${name}, are taken off`, async () => {
      const gpu = fakeGpu();
      const r = rig(gpu.spec, o);
      const shown = () =>
        r.out
          .filter((x) => x.type === "provisional" && x.ch === "mic")
          .map((x) => "text" in x && x.text);
      const mic = concat(silence(0.5), speak(["box"]), silence(3));
      await r.p.beginCall({ ...noSpeakers, live });
      let killed = false;
      for (let i = 0; i < mic.length; i += RATE / 10) {
        r.p.audio(1, "mic", i, mic.subarray(i, i + RATE / 10));
        await Bun.sleep(100 / SPEED);
        if (killed || shown().length === 0) continue;
        killed = true;
        process.kill(gpu.pids()[0] as number, "SIGKILL");
        await until("the engine was given up", () => r.logs.some((l) => l.startsWith("warn")));
      }
      await r.p.endPart(1);
      expect(shown()).toEqual(["box", ""]);
      expect(r.lines("mic")).toEqual([]);
    });
  }

  test("a child that dies by itself is named with its own last words", async () => {
    const gpu = fakeGpu(["--fake-die-after", "4"]);
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, SPEED);
    await r.p.endPart(1);
    expectWhole(r);
    expect(r.logs.join("\n")).toContain(
      "it exited with 70: fake-nemo-speech: Metal ran out of memory",
    );
  });

  test("a child that stops answering is given up once it is behind, and ended", async () => {
    const gpu = fakeGpu(["--fake-slow-after", "3"], { behindSeconds: 0.5 });
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, 5);
    await r.p.endPart(1);
    expectWhole(r);
    expect(r.logs.join("\n")).toContain("it fell more than 0.5 s behind the audio");
    await until("the child ended", () => !alive(gpu.pids()[0] as number));
  });

  test("a child lost while the call ends: the last line is still whole", async () => {
    const gpu = fakeGpu(["--fake-slow-after", "10"], { behindSeconds: 0.5 });
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    const far = FAR.subarray(0, 8 * RATE);
    await call(r.p, MIC.subarray(0, Math.round(10.2 * RATE)), far, SPEED);
    await r.p.endPart(1);
    const cpu = rig(null);
    await cpu.p.beginCall({ ...noSpeakers, live });
    await call(cpu.p, MIC.subarray(0, Math.round(10.2 * RATE)), far, 1e6);
    await cpu.p.endPart(1);
    expect(r.lines("mic").map((l) => l.text)).toEqual(cpu.lines("mic").map((l) => l.text));
    expect(cpuLoads(r)).toBe(1);
  });

  test("a child that does not start leaves the call on the CPU engine, and says why", async () => {
    const gpu = fakeGpu(["--fake-refuse", "no Metal device"]);
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, 1e6);
    await r.p.endPart(1);
    expectWhole(r);
    expect(r.logs).toEqual([
      `warn the GPU engine stopped (it did not start: it exited with 3: no Metal device); live words go on with ${ENGINE} on the CPU`,
    ]);
  });

  test("a port another program took in the meantime: a new port is tried, and that program gets no key", async () => {
    const gpu = fakeGpu();
    const seen: (string | null)[] = [];
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        seen.push(req.headers.get("authorization"));
        return new Response("", { status: 404 });
      },
    });
    cleanups.push(() => other.stop(true));
    let asked = 0;
    const r = rig(gpu.spec, {}, async () => (asked++ === 0 ? (other.port as number) : freePort()));
    await r.p.beginCall({ ...noSpeakers, live });
    expect(gpu.pids().length).toBe(2);
    expect(r.logs.some((l) => l.startsWith("warn"))).toBe(false);
    expect(seen.filter((k) => k !== null)).toEqual([]);
    await call(r.p, MIC, FAR, SPEED);
    await r.p.endPart(1);
    expectWhole(r);
    expect(cpuLoads(r)).toBe(0);

    // Always taken: a bounded number of tries, then the CPU engine.
    const stuck = fakeGpu();
    const s = rig(stuck.spec, {}, async () => other.port as number);
    await s.p.beginCall({ ...noSpeakers, live });
    expect(stuck.pids().length).toBe(3);
    expect(s.logs.join("\n")).toContain("could not bind HTTP");
  });

  // Whose port it is can be asked on a Mac, the one place the engine runs.
  test.skipIf(process.platform !== "darwin")(
    "a program that answers like the server on its port gets neither the key nor audio (requires macOS)",
    async () => {
      const gpu = fakeGpu();
      const seen: string[] = [];
      const thief = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          seen.push(`${new URL(req.url).pathname} ${req.headers.get("authorization")}`);
          return Response.json({ status: "ok" });
        },
      });
      cleanups.push(() => thief.stop(true));
      const r = rig(gpu.spec, {}, async () => thief.port as number);
      await r.p.beginCall({ ...noSpeakers, live });
      expect(seen.length).toBeGreaterThan(0);
      expect([...new Set(seen)]).toEqual(["/health null"]);
      await call(r.p, MIC, FAR, 1e6);
      await r.p.endPart(1);
      expectWhole(r);
    },
  );

  for (const [name, says, starts, why] of [
    ["says nothing", () => "", 1, "akou could not check whose port"],
    ["names another program", () => "process.stdout.write('1')", 3, "another program answers"],
  ] as const) {
    test(`an lsof that ${name}: ${starts} start(s), no audio, and the log says which it was`, async () => {
      const gpu = fakeGpu();
      const r = rig(gpu.spec, {}, undefined, [process.execPath, "-e", says(), "--"]);
      await r.p.beginCall({ ...noSpeakers, live });
      expect(gpu.pids().length).toBe(starts);
      expect(gpu.wrote().filter((l) => l.session)).toEqual([]);
      expect(r.logs.join("\n")).toContain(why);
      await call(r.p, MIC, FAR, 1e6);
      await r.p.endPart(1);
      expectWhole(r);
    });
  }

  test.skipIf(process.platform === "win32")(
    "the guard needs nothing from PATH to end the child (requires POSIX)",
    async () => {
      for (const PATH of ["", "/nonexistent"]) {
        const child = Bun.spawn(guarded(["/bin/sleep", "60"]), { stdin: "pipe", env: { PATH } });
        cleanups.push(() => child.kill("SIGKILL"));
        await Bun.sleep(50);
        expect(alive(child.pid)).toBe(true);
        child.stdin.end();
        await until("the child ended", () => !alive(child.pid), 3000);
      }
    },
  );

  test("with its files not downloaded nothing starts, and the log names both downloads", async () => {
    const gpu = fakeGpu([], { model: "/no/such/model.gguf" });
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, 1e6);
    await r.p.endPart(1);
    expectWhole(r);
    expect(gpu.pids()).toEqual([]);
    expect(r.logs[0]).toContain(`akou models pull ${NEMO_SPEECH_BUILD}`);
    expect(r.logs[0]).toContain(`akou models pull ${NEMOTRON_GGUF}`);
  });

  test("a transcript sent whole again adds only its new words", async () => {
    const gpu = fakeGpu(["--fake-rewrite"]);
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, SPEED);
    await r.p.endPart(1);
    // From each channel's third word on, the full stop goes into text that was already sent.
    const whole = gpu.wrote().filter((l) => l.whole !== undefined);
    expect(whole.length).toBeGreaterThan(SAID.flat().length);
    expect(whole[0]?.whole).toMatch(/^\w+\. \w+ \w+$/);
    expectWhole(r);
  });

  test("a full stop that comes with the next word stays in its line, and starts none", async () => {
    const r = rig(fakeGpu(["--fake-late-stops"]).spec);
    await r.p.beginCall({ ...noSpeakers, live });
    await call(r.p, MIC, FAR, SPEED);
    await r.p.endPart(1);
    // Each word's full stop comes with the next word. One that comes after its line has closed is
    // left out: the next line starts with a word.
    const got = r.lines("mic").map((l) => l.text);
    expect(got.map((t) => t.replaceAll(".", ""))).toEqual(texts(SAID));
    expect(got.filter((t) => !/^\p{L}/u.test(t))).toEqual([]);
    expect(got[0]).toContain(". ");
  });

  test("the English engine has no GPU version: no child starts for it", async () => {
    const gpu = fakeGpu();
    const r = rig(gpu.spec);
    await r.p.beginCall({ ...noSpeakers, live: { engine: "nemotron-en-560", lang: "en" } });
    await call(r.p, MIC, FAR, 1e6);
    await r.p.endPart(1);
    expectWhole(r);
    expect(gpu.pids()).toEqual([]);
    expect(r.models.loads["nemotron-en-560"]).toBe(1);
  });
});

describe("[ASR-GPU] the GPU live engine through the host", () => {
  function host(gpu: LiveGpuSpec | undefined, options: FakeOptions = {}) {
    const logs: string[] = [];
    const asr = new LiveAsr(
      {
        models: {
          kind: "module",
          path: FAKE_MODELS,
          model: "fake-parakeet",
          options,
          ...(gpu ? { liveGpu: gpu } : {}),
        },
        onLog: (_level, msg) => logs.push(msg),
      },
      () => undefined,
    );
    cleanups.push(() => asr.close());
    return { asr, logs };
  }
  const WORDS = ["hello", "world", "we", "should", "move", "the", "build", "today"];
  const spoken = concat(
    silence(0.2),
    speak(WORDS.slice(0, 3)),
    silence(1),
    speak(WORDS.slice(3)),
    silence(0.3),
  );

  for (const [name, faults] of [
    ["on the child", []],
    ["with the child dying in the middle", ["--fake-die-after", "2.6"]],
  ] as const) {
    test(`a dictation's text is whole ${name}, and close ends the child`, async () => {
      const gpu = fakeGpu([...faults]);
      const { asr, logs } = host(gpu.spec);
      await asr.ready;
      // Nothing runs until something needs live words.
      expect(gpu.pids()).toEqual([]);
      const d = await liveDecode((on) => asr.openDictation(live, ["en"], on), spoken);
      expect(d.text).toBe(WORDS.join(" "));
      expect(logs.some((l) => l.includes("the GPU engine stopped"))).toBe(faults.length > 0);
      const pid = gpu.pids()[0] as number;
      await asr.close();
      await until("the child ended", () => !alive(pid));
    });
  }

  test("words already shown are replaced, not repeated, when the child dies under a dictation", async () => {
    const gpu = fakeGpu();
    const { asr } = host(gpu.spec);
    await asr.ready;
    const shown: string[] = [];
    const words = new LiveWords(
      (on) => asr.openDictation(live, ["en"], on),
      (text) => shown.push(text),
    );
    const say = async (audio: Float32Array) => {
      for (let at = 0; at < audio.length; at += RATE / 10) {
        words.push(audio.subarray(at, at + RATE / 10));
        await Bun.sleep(100 / SPEED);
      }
    };
    await say(concat(silence(0.2), speak(WORDS.slice(0, 3)), silence(1), speak(WORDS.slice(3, 4))));
    // The child dies once its words past the pause are shown, so there is something to replace.
    const past = WORDS.slice(0, 4).join(" ");
    for (let i = 0; i < 300 && !shown.includes(past); i++) await say(silence(0.1));
    expect(shown).toContain(past);
    process.kill(gpu.pids()[0] as number, "SIGKILL");
    await say(concat(speak(WORDS.slice(4)), silence(0.3)));
    expect((await words.finish()).text).toBe(WORDS.join(" "));
  });

  test("a dictation neither engine can finish fails, so another engine decodes its audio", async () => {
    const open = async (faults: string[]) => {
      const { asr } = host(fakeGpu(faults).spec, { liveFails: true });
      await asr.ready;
      return liveDecode((on) => asr.openDictation(live, ["en"], on), spoken).then(
        (d) => d.text,
        (err: Error) => err,
      );
    };
    // The control: a child that lives needs no CPU engine.
    expect(await open([])).toBe(WORDS.join(" "));
    expect(await open(["--fake-die-after", "2.6"])).toBeInstanceOf(Error);
    expect(await open(["--fake-refuse", "no Metal device"])).toBeInstanceOf(Error);
  });

  // Whose port it is can be asked on a Mac, the one place the engine runs.
  test.skipIf(process.platform !== "darwin")(
    "a program that takes the port after the start gets no audio from a new stream (requires macOS)",
    async () => {
      const t = tempDir();
      cleanups.push(t.cleanup);
      const leave = join(t.dir, "leave");
      const gpu = fakeGpu(["--fake-leave-port", leave]);
      const { asr, logs } = host(gpu.spec);
      await asr.ready;
      await asr.warmDictation(live);
      const port = Number(
        gpu.wrote()[0]?.argv?.[(gpu.wrote()[0]?.argv?.indexOf("--port") ?? 0) + 1],
      );
      writeFileSync(leave, "");
      await until("the port is free", () => !existsSync(leave));
      let opened = 0;
      const got: unknown[] = [];
      const thief = Bun.serve({
        hostname: "127.0.0.1",
        port,
        fetch: (req, server) => (server.upgrade(req) ? undefined : Response.json({ status: "ok" })),
        websocket: {
          open: () => {
            opened++;
          },
          message: (ws, m) => {
            got.push(m);
            ws.close();
          },
        },
      });
      cleanups.push(() => thief.stop(true));
      const d = await liveDecode((on) => asr.openDictation(live, ["en"], on), spoken);
      expect(opened).toBe(1);
      expect(got).toEqual([]);
      expect(d.text).toBe(WORDS.join(" "));
      expect(logs.join("\n")).toContain("it no longer holds its port");
    },
  );

  test("switched off, no child ever starts", async () => {
    const { asr } = host(undefined);
    await asr.ready;
    const d = await liveDecode((on) => asr.openDictation(live, ["en"], on), spoken);
    expect(d.text).toBe(WORDS.join(" "));
  });

  test.skipIf(process.platform === "win32")(
    "a hard kill of the app leaves no child behind (requires POSIX)",
    async () => {
      const gpu = fakeGpu();
      const script = `
        const { LiveAsr } = await import(${JSON.stringify(join(import.meta.dir, "../src/main/asr/live-worker.ts"))});
        const asr = new LiveAsr({ models: ${JSON.stringify({
          kind: "module",
          path: FAKE_MODELS,
          model: "fake-parakeet",
          options: {},
          liveGpu: gpu.spec,
        })} }, () => undefined);
        await asr.ready;
        await asr.warmDictation(${JSON.stringify(live)});
        console.log("warm");
        setInterval(() => {}, 1000);
      `;
      const app = Bun.spawn([process.execPath, "-e", script], {
        stdout: "pipe",
        stderr: "inherit",
      });
      cleanups.push(() => app.kill("SIGKILL"));
      const first = await app.stdout.getReader().read();
      expect(new TextDecoder().decode(first.value)).toContain("warm");
      const pid = gpu.pids()[0] as number;
      expect(alive(pid)).toBe(true);
      app.kill("SIGKILL");
      await app.exited;
      await until("the child ended", () => !alive(pid));
    },
  );
});

describe("[ASR-GPU] where it runs", () => {
  test("only switched on, on an Apple silicon Mac, in the app", () => {
    const o = { on: true, platform: "darwin-arm64", server: false, modelsDir: "/m" };
    const spec = liveGpuSpec(o);
    expect(spec?.model).toBe(join("/m", NEMOTRON_GGUF, NEMOTRON_GGUF_FILE));
    expect(spec?.build?.archives).toHaveLength(1);
    expect(liveGpuSpec({ ...o, on: false })).toBeUndefined();
    expect(liveGpuSpec({ ...o, server: true })).toBeUndefined();
    for (const platform of ["darwin-x64", "linux-x64", "linux-arm64", "win32-x64"])
      expect(liveGpuSpec({ ...o, platform })).toBeUndefined();
  });

  test("every chunk size of Nemotron 3.5 maps to one the model was trained at; English has none", () => {
    const contexts = [80, 160, 320, 560, 1120].map((ms) => {
      expect(gpuRuns(`nemotron-3.5-${ms}`)).toBe(true);
      return serveArgs("m", 1, ms).at(-1);
    });
    expect(contexts).toEqual(
      [0, 1, 3, 6, 13].map((n) => `--asr.streaming.rnnt_right_context=${n}`),
    );
    expect(gpuRuns("nemotron-en-560")).toBe(false);
    expect(gpuRuns("parakeet-tdt-0.6b-v3-fp32")).toBe(false);
    expect(serveArgs("m", 1, 560).join(" ")).toContain("--host 127.0.0.1");
  });
});

describe("[ASR-GPU] the words of the child as tokens", () => {
  const tok = (text: string, t: number): LiveToken => ({ text, t, conf: 1 });

  test("a delta is taken as it is, whatever it starts with", () => {
    expect(appended("", "hello")).toBe("hello");
    expect(appended("hello world", " again")).toBe(" again");
    expect(appended("hello world", "s")).toBe("s");
    // As the real server sent it: five words after six known ones, and no space before the comma.
    const said = "Plants make oxygen which humans breathe";
    expect(appended(said, ", and they take in")).toBe(", and they take in");
    expect(appended("no", ", no")).toBe(", no");
    // The rest of a word cut by the chunk, and more words.
    expect(appended("Plants make oxygen which hu", "mans breathe and they take")).toBe(
      "mans breathe and they take",
    );
    expect(appended("we should move the new box", "es to")).toBe("es to");
    // The same piece again goes on with the text: a whole transcript that starts with all of the
    // last one would have come as its end only.
    expect(appended("谢", "谢")).toBe("谢");
  });

  test("a transcript sent whole again gives only what is past the known words", () => {
    // An earlier word changed: it stays as shown, and only the new word comes.
    expect(appended("hello world we", "hello world. We should")).toBe(" should");
    expect(appended("hello world", "Hello world.")).toBe(".");
    expect(appended("¿que hora es", "¿Qué hora es ya?")).toBe(" ya?");
    // The start itself changed.
    expect(appended("hello world", "Hello, world again")).toBe(" again");
    expect(appended("we should move the new box", "He should move the new box today")).toBe(
      " today",
    );
    // A word split in two, or two joined, does not shift the words after it.
    expect(appended("we need a car pool for the box", "We need a carpool for the box today")).toBe(
      " today",
    );
    expect(appended("we need a carpool for the box", "We need a car pool for the box today")).toBe(
      " today",
    );
    // The last word changed: the shown one stays, and no half of the new one comes.
    expect(
      appended("we should move it and then he sat", "We should move it and then he said it"),
    ).toBe(" it");
    // An hour of words with an early change is cut at once.
    const hour = Array.from({ length: 9000 }, (_, i) => `word${i}`).join(" ");
    const t = performance.now();
    expect(appended(hour, `W${hour.slice(1)}. Now`)).toBe(". Now");
    expect(appended(hour, `The ${hour} now`).endsWith(" now")).toBe(true);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  test("a chunk's words are spread over its time", () => {
    expect(spread(" a b", 1, 2)).toEqual([tok(" a", 1.25), tok(" b", 1.75)]);
    expect(spread("", 1, 2)).toEqual([]);
    // Scripts written without spaces: a time for each letter, and a mark stays with its letter.
    expect(spread(" 你好。 ok", 1, 4)).toEqual([
      tok(" 你", 1.5),
      tok("好。", 2.5),
      tok(" ok", 3.5),
    ]);
    expect(spread("ที่นี่", 0, 2)).toEqual([tok("ที่", 0.5), tok("นี่", 1.5)]);
  });

  test("a second decode starts after the last closed word, repeats and case included", () => {
    const again = [tok(" Yes,", 9.1), tok(" yes", 9.5), tok(" the", 9.9), tok(" box", 10.6)];
    const text = (closed: LiveToken[], got = again, edge = 0) =>
      tokenText(afterClosed(closed, got, edge));
    expect(text([tok(" no", 8), tok(" yes", 9.3), tok(" yes", 9.7)])).toBe("the box");
    expect(text([tok(" yes", 9.7), tok(" the", 10.1)])).toBe("box");
    // Heard differently by the two engines: the words around it and the time decide.
    expect(text([tok(" yes", 9.3), tok(" yes", 9.7), tok(" they", 10)])).toBe("box");
    expect(text([])).toBe("Yes, yes the box");
    // "No. No." said again after the closed "no": only as many go as were closed.
    const no = [tok(" no", 5), tok(" no", 5.9), tok(" no", 6.3)];
    expect(text([tok(" no", 5.5)], no)).toBe("no no");
    expect(text([tok(" no", 5.4), tok(" no", 6.2)], no)).toBe("no");
    // The second decode started inside the first closed word and missed it.
    expect(text([tok(" no", 5.1), tok(" no", 5.5)], no.slice(1), 5.3)).toBe("no");
    // It missed the closed word, and the same word was said again later: that one is new.
    expect(text([tok(" box", 7.2)], [tok(" box", 8.5)], 6.5)).toBe("box");
    // After the shortest pause that closes a line, with the closed word timed late by its chunk.
    expect(text([tok(" box", 7.2)], [tok(" box", 7.8)])).toBe("box");
    expect(text([tok(" the", 6.8), tok(" box", 7.2)], [tok(" the", 6.7), tok(" box", 8.5)])).toBe(
      "box",
    );
    expect(text([tok(" no", 5), tok(" no", 5.4)], [tok(" no", 5), tok(" no", 6.6)])).toBe("no");
    const yes = [5, 5.3, 5.6, 7, 7.3, 7.6].map((t) => tok(" yes", t));
    expect(
      text(
        [5.4, 5.6, 5.8].map((t) => tok(" yes", t)),
        yes,
      ),
    ).toBe("yes yes yes");
    // The control: the same word, timed up to a chunk apart, is still the closed one.
    expect(text([tok(" box", 7.2)], [tok(" box", 7.6)])).toBe("");
    expect(text([tok(" box", 7.2)], [tok(" box", 6.3)])).toBe("");
    // A chunk twice as long times a word up to twice as far off.
    const long = (t: number) =>
      tokenText(afterClosed([tok(" box", 7.2)], [tok(" box", t)], 0, 1120));
    expect([long(5.8), long(7.9), long(8.2)]).toEqual(["", "", "box"]);
    expect(text([tok(" box", 7.2)], [tok(" box", 7.9)])).toBe("box");
    // A closed word it did not hear at all takes no later word with it.
    expect(text([tok(" box", 5)], [tok(" thanks", 6)])).toBe("thanks");
  });

  test("a second decode in a script without spaces: no closed word again, and no new one lost", () => {
    for (const [a, b, c, d] of ["你好再见", "はいまた"].map((s) => [...s]) as string[][]) {
      const closed = spread(` ${a}${b}`, 4.8, 5.3);
      // The CPU engine can give a token per letter, or one for several.
      for (const again of [
        [tok(` ${a}`, 5), tok(`${b}`, 5.1), tok(`${c}`, 6.5), tok(`${d}`, 6.6)],
        [tok(` ${a}${b}`, 5), tok(`${c}${d}`, 6.5)],
      ])
        for (const edge of [0, 5.5])
          expect(tokenText(afterClosed(closed, again, edge))).toBe(`${c}${d}`);
    }
  });

  test("a second decode with an empty token, or another accent, takes no closed word twice", () => {
    // The real engine's tokens for "sí, sí, sí" closed and "sí, sí" said after it.
    const closed = [tok(" sí,", 20.28), tok(" sí,", 20.65), tok(" sí", 21.02)];
    const said = [tok(" sí", 22.98), tok(",", 23.06), tok(" sí", 23.22)];
    const again = (first: string, blank: LiveToken[]) => [
      ...blank,
      tok(first, 20.18),
      tok(",", 20.42),
      tok(" sí", 20.82),
      tok(",", 20.98),
      tok(" sí", 21.3),
      ...said,
    ];
    const blank = [tok(" ", 20.18), tok(" ", 20.18)];
    const text = (got: LiveToken[]) => tokenText(afterClosed(closed, got, 19, 1120));
    expect(text(again(" sí", []))).toBe("sí, sí");
    expect(text(again(" Sì", blank))).toBe("sí, sí");
    // "sí" and "sì" are one word: with one closed, one goes, however the times fall.
    expect(
      tokenText(afterClosed([tok(" sí", 21)], [tok(" Sì", 20.5), tok(" sí", 21.2)], 19, 1120)),
    ).toBe("sí");
  });
});
