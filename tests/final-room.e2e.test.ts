/**
 * The live models give way to a call's final pass (`needsRoom`, `makeRoom` in index.ts). On a
 * machine of 16 GB or less, or when the pass and the live Worker would each hold a copy of
 * Parakeet, the Worker lets its models go as the pass starts, and dictation's load again only once
 * the pass is over, however it ended. A call or a dictation in use keeps its models, and a machine
 * with room does what it did before.
 *
 * Each case reads one timeline: the calls' final events with every release and warm-up asked of the
 * live Worker between them. Qwen is the fake llama-server, slow to load, so a pass lasts long
 * enough for something to start in the middle of it.
 */

import { afterAll, afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LiveAsr } from "../src/main/asr/live-worker.ts";
import { QWEN_ASR } from "../src/main/asr/llama-catalog.ts";
import type { ModelSpecEntry } from "../src/main/asr/models.ts";
import { NEMOTRON, RECOGNIZER } from "../src/main/asr/models.ts";
import { type AppRig, appRig, FAKE_MODELS, speechWav } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { modelRegistry } from "./fixtures/model-registry.ts";
import { tempDir } from "./helpers.ts";

setDefaultTimeout(60_000);

const STREAM = "nemotron-en-560";
const FAKE_LLAMA = join(import.meta.dir, "fixtures", "fake-llama-server.ts");
/** How long Qwen takes to load: a pass on it lasts at least this long. */
const PASS_MS = 2500;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** `start` is the load `asr.warmAtStart` `on` asks for: Parakeet, and no streaming model. */
type Step =
  "release" | "refused" | "warm" | "start" | "final.started" | "final.done" | "final.failed";

/** What the newest app was asked, in order; `room` starts a list of its own. */
let asked: Step[] = [];
/** Whether each `start` counts as a use, so that the idle time lets it go. */
let uses: boolean[] = [];
const letGo = LiveAsr.prototype.releaseNow;
const loadAhead = LiveAsr.prototype.warmDictation;
const spies = [
  spyOn(LiveAsr.prototype, "releaseNow").mockImplementation(function (this: LiveAsr, why) {
    const ok = letGo.call(this, why);
    asked.push(ok ? "release" : "refused");
    return ok;
  }),
  spyOn(LiveAsr.prototype, "warmDictation").mockImplementation(function (this: LiveAsr, ...a) {
    const start = a[1] === true && a[0] === null;
    asked.push(start ? "start" : "warm");
    if (start) uses.push(a[2] !== false);
    return loadAhead.apply(this, a);
  }),
];
afterAll(() => {
  for (const s of spies) s.mockRestore();
});

interface Room {
  r: AppRig;
  steps: Step[];
  home: string;
}

/** An app with dictation on, its streaming model, Parakeet and Qwen on disk, on `gb` of memory. */
async function room(o: {
  gb: number;
  settings?: Record<string, unknown>;
  /** The pass's audio: readable (the default), a file that is not there, or none at all. */
  audio?: "ok" | "gone" | "none";
  home?: string;
  /** The live Worker runs on its own thread, and its recognizer takes this long to load, ms. */
  loadMs?: number;
}): Promise<Room> {
  const files = tempDir("akou-room-");
  cleanups.push(files.cleanup);
  const reg = modelRegistry();
  cleanups.push(() => reg.stop());
  const catalog: ModelSpecEntry[] = [
    reg.entry(RECOGNIZER, ["a.onnx"]),
    reg.entry("silero-vad", ["vad.onnx"]),
    reg.entry(NEMOTRON, ["diar.onnx"]),
    { ...reg.entry(STREAM, ["s.onnx"]), onDemand: true } as ModelSpecEntry,
    { ...reg.entry(QWEN_ASR, ["q.gguf"]), onDemand: true } as ModelSpecEntry,
  ];
  const models = join(files.dir, "models");
  mkdirSync(models, { recursive: true });
  for (const m of catalog) reg.install(models, m);
  const wav = speechWav(files.dir);
  const steps: Step[] = [];
  asked = steps;
  uses = [];
  const home = o.home ?? files.dir;
  const r = await appRig({
    home,
    modelRegistry: catalog,
    helperArgs: ["--wav", wav],
    memoryGb: o.gb,
    ...(o.loadMs
      ? {
          asrInThread: false,
          models: {
            kind: "module" as const,
            path: FAKE_MODELS,
            model: "fake-parakeet",
            options: { loadMs: o.loadMs },
          },
        }
      : {}),
    finalAudio: ({ parts }) =>
      o.audio === "none"
        ? null
        : {
            kind: "wav",
            files: Object.fromEntries(
              parts.map((p) => [p, o.audio === "gone" ? join(files.dir, "gone.wav") : wav]),
            ),
          },
    settings: {
      "asr.modelsDir": models,
      "asr.languages": ["en"],
      "asr.live": "nemotron",
      "dictation.enabled": true,
      "asr.llamaServer": [process.execPath, FAKE_LLAMA, "--fake-loading-ms", String(PASS_MS)],
      ...o.settings,
    },
  });
  cleanups.push(() => r.close());
  cleanups.push(
    r.app.watch((_id, e) => {
      if (e.type === "final.started" || e.type === "final.done" || e.type === "final.failed")
        steps.push(e.type);
    }),
  );
  await until(() => r.app.dictation()?.status().state === "idle", 10_000, "the helper ready");
  await warmed(r);
  return { r, steps, home };
}

const warmed = (r: AppRig) =>
  until(
    async () => (await r.api("GET", "/dictation")).body.loading === false,
    15_000,
    "dictation's models loaded",
  );

const count = (steps: Step[], s: Step) => steps.filter((x) => x === s).length;
const reach = (steps: Step[], s: Step, n = 1) =>
  until(() => count(steps, s) >= n, 30_000, `${n} ${s}, after ${steps.join(", ")}`);

/** A call that writes a line. */
async function live(r: AppRig): Promise<string> {
  const id = await r.startCall();
  await until(
    async () => (await r.app.events(id, 0)).some((e) => e.type === "seg"),
    15_000,
    "a line",
  );
  return id;
}

async function stop(r: AppRig): Promise<void> {
  expect((await r.api("POST", "/calls/live/stop")).status).toBe(200);
}

/** One whole call; `steps` then holds only what its end and its pass did. */
async function call(x: Room): Promise<string> {
  const id = await live(x.r);
  x.steps.length = 0;
  await stop(x.r);
  return id;
}

async function press(r: AppRig): Promise<void> {
  expect((await r.api("POST", "/dictation/start")).status).toBe(200);
}

async function release(r: AppRig): Promise<void> {
  await Bun.sleep(1500);
  expect((await r.api("POST", "/dictation/stop")).status).toBe(200);
  await until(
    async () => (await r.api("GET", "/dictations")).body.items[0]?.state === "inserted",
    15_000,
    "the insert",
  );
  expect((await r.api("GET", "/dictations")).body.items[0].text).toContain("hello world");
}

describe("the live models give way to the final pass", () => {
  test("on 16 GB they go as the pass starts, and dictation's load again once it is done", async () => {
    const x = await room({ gb: 16 });
    await call(x);
    await reach(x.steps, "warm");
    expect(x.steps).toEqual(["final.started", "release", "final.done", "warm"]);
    await warmed(x.r);
    // The next press finds its model: loaded at start, let go, and loaded again.
    expect(x.r.app.asr?.loads[STREAM]).toBe(2);
    await press(x.r);
    await release(x.r);
    expect(x.r.app.asr?.loads[STREAM]).toBe(2);
  });

  test("positive control: with 32 GB a Qwen pass leaves them loaded, and dictation's warm at once", async () => {
    const x = await room({ gb: 32 });
    await call(x);
    await reach(x.steps, "final.done");
    expect(count(x.steps, "release")).toBe(0);
    // During the pass, not after it.
    expect(x.steps.at(-1)).toBe("final.done");
    expect(count(x.steps, "warm")).toBe(1);
    expect(x.r.app.asr?.loads[STREAM]).toBe(1);
  });

  test("with 32 GB they go when the pass and the live Worker would each hold Parakeet, and only then", async () => {
    const pass = { "asr.final.model": "parakeet" };
    // The call's own lines come from Parakeet; dictation's from the streaming model.
    const both = await room({ gb: 32, settings: { ...pass, "asr.live": "parakeet" } });
    await call(both);
    await reach(both.steps, "warm");
    expect(both.steps).toEqual(["final.started", "release", "final.done", "warm"]);
    // Dictation's text comes from Parakeet.
    const dictation = await room({ gb: 32, settings: { ...pass, "dictation.final": "parakeet" } });
    await call(dictation);
    await reach(dictation.steps, "warm");
    expect(dictation.steps).toEqual(["final.started", "release", "final.done", "warm"]);
    // Control: a Parakeet pass beside a Worker that holds only the streaming model.
    const one = await room({ gb: 32, settings: pass });
    await call(one);
    await reach(one.steps, "final.done");
    expect(count(one.steps, "release")).toBe(0);
    expect(one.steps.at(-1)).toBe("final.done");
  });

  test("a pass that fails, and one that cannot run, still leave dictation's models loaded", async () => {
    const failed = await room({ gb: 16, audio: "gone" });
    await call(failed);
    await reach(failed.steps, "warm");
    expect(failed.steps).toEqual(["final.started", "release", "final.failed", "warm"]);
    const none = await room({ gb: 16, audio: "none" });
    await call(none);
    await reach(none.steps, "warm");
    // Nothing runs, so nothing is let go.
    expect(none.steps).toEqual(["final.failed", "warm"]);
  });
});

describe("nothing in use is let go", () => {
  test("a dictation under way when the pass starts keeps its models, and its words go in", async () => {
    const x = await room({ gb: 16 });
    await live(x.r);
    await press(x.r);
    x.steps.length = 0;
    await stop(x.r);
    await reach(x.steps, "final.started");
    await release(x.r);
    await reach(x.steps, "warm");
    expect(x.steps).toEqual(["final.started", "final.done", "warm"]);
    expect(x.r.app.asr?.loads[STREAM]).toBe(1);
  });

  test("a dictation that starts during the pass loads its model and its words go in", async () => {
    const x = await room({ gb: 16 });
    await call(x);
    await reach(x.steps, "release");
    await press(x.r);
    await release(x.r);
    expect(count(x.steps, "warm")).toBe(0);
    await reach(x.steps, "warm");
    expect(x.steps).toEqual(["final.started", "release", "final.done", "warm"]);
    await warmed(x.r);
    // The press loaded it; the warm-up after the pass found it there.
    expect(x.r.app.asr?.loads[STREAM]).toBe(2);
  });

  test("a call that starts during the pass loads its model, keeps it and writes its lines", async () => {
    const x = await room({ gb: 16 });
    await call(x);
    await reach(x.steps, "release");
    await live(x.r);
    expect(x.r.app.asr?.loads[STREAM]).toBe(2);
    await reach(x.steps, "warm");
    expect(x.steps).toEqual(["final.started", "release", "final.done", "warm"]);
    await warmed(x.r);
    expect(x.r.app.asr?.loads[STREAM]).toBe(2);
  });

  test("a call under way keeps its models through another call's pass, and goes on writing lines", async () => {
    const x = await room({ gb: 16 });
    const first = await call(x);
    await reach(x.steps, "warm");
    const second = await live(x.r);
    x.steps.length = 0;
    const r = await x.r.api("POST", `/calls/${first}/finalize`, { force: true });
    expect(r.status).toBe(202);
    await reach(x.steps, "warm");
    expect(x.steps).toEqual(["final.started", "final.done", "warm"]);
    expect(x.r.app.asr?.loads[STREAM]).toBe(2);
    // Control: the same pass with no call under way lets them go.
    await stop(x.r);
    await until(
      async () => (await x.r.app.events(second, 0)).some((e) => e.type === "final.done"),
      30_000,
      "the second call's pass",
    );
    expect(count(x.steps, "release")).toBe(1);
  });
});

describe("a warm-up still loading", () => {
  test("a pass that starts during dictation's first load gets the room once it is loaded", async () => {
    const home = tempDir("akou-room-home-");
    cleanups.push(home.cleanup);
    const before = await room({ gb: 16, audio: "none", home: home.dir });
    await call(before);
    await reach(before.steps, "warm");
    await before.r.app.quit();

    // The start finds the call without its pass while Parakeet, dictation's text, still loads.
    const settings = { "dictation.final": "parakeet" };
    const after = await room({ gb: 16, home: home.dir, settings, loadMs: 1000 });
    await reach(after.steps, "final.done");
    await until(() => after.steps.at(-1) === "warm", 10_000, "the warm-up after the pass");
    // Refused while the load runs, then let go, all before the pass is over.
    const during = after.steps.slice(0, after.steps.indexOf("final.done"));
    expect(during).toContain("refused");
    expect(during.at(-1)).toBe("release");
    expect(count(after.steps, "release")).toBe(1);
  });
});

describe("the models asr.warmAtStart loads", () => {
  const on = { "asr.warmAtStart": "on" };
  const parakeet = (x: Room) => x.r.app.asr?.loads["fake-parakeet"] ?? 0;

  test("asked for during a pass, they load once it is over, with the memory read then", async () => {
    const x = await room({ gb: 16, settings: on });
    await call(x);
    await reach(x.steps, "release");
    x.r.app.warmAtStart();
    await reach(x.steps, "start");
    expect(x.steps).toEqual(["final.started", "release", "final.done", "warm", "start"]);
    await until(() => parakeet(x) === 1, 10_000, "Parakeet");
    // Nothing used them: the idle time leaves them alone, as at any other start.
    expect(uses).toEqual([false]);
  });

  test("still loading as a pass starts, they go once loaded and load again after it", async () => {
    const x = await room({ gb: 16, settings: on, loadMs: 1000 });
    const id = await call(x);
    await reach(x.steps, "warm");
    await warmed(x.r);
    x.steps.length = 0;
    x.r.app.warmAtStart();
    expect((await x.r.api("POST", `/calls/${id}/finalize`, { force: true })).status).toBe(202);
    await reach(x.steps, "start", 2);
    expect(x.steps.filter((s) => s !== "final.started")).toEqual([
      "start",
      "refused",
      "release",
      "final.done",
      "warm",
      "start",
    ]);
    await until(() => parakeet(x) === 2, 10_000, "Parakeet again");
  });

  test("with 32 GB, asked for during a Parakeet pass, the second copy waits for its end", async () => {
    const x = await room({
      gb: 32,
      settings: { ...on, "asr.final.model": "parakeet" },
      loadMs: 1000,
    });
    await call(x);
    await reach(x.steps, "final.started");
    x.r.app.warmAtStart();
    await reach(x.steps, "start");
    expect(x.steps.slice(0, x.steps.indexOf("start"))).toContain("final.done");
  });

  test("with 32 GB a Parakeet pass that starts while the second copy loads has it let go", async () => {
    const x = await room({
      gb: 32,
      settings: { ...on, "asr.final.model": "parakeet" },
      loadMs: 1000,
    });
    const id = await call(x);
    await reach(x.steps, "final.done");
    await reach(x.steps, "warm");
    await warmed(x.r);
    x.steps.length = 0;
    x.r.app.warmAtStart();
    expect((await x.r.api("POST", `/calls/${id}/finalize`, { force: true })).status).toBe(202);
    // It loads again after the pass.
    await reach(x.steps, "start", 2);
    const pass = x.steps.slice(0, x.steps.indexOf("final.done"));
    expect(pass.filter((s) => s !== "final.started")).toEqual(["start", "refused", "release"]);
  });

  test("loaded before a call, they go for its pass and load again after it, as models in use", async () => {
    const x = await room({ gb: 16, settings: on });
    x.r.app.warmAtStart();
    await until(() => parakeet(x) === 1, 10_000, "Parakeet");
    await call(x);
    await reach(x.steps, "start");
    expect(x.steps).toEqual(["final.started", "release", "final.done", "warm", "start"]);
    await until(() => parakeet(x) === 2, 10_000, "Parakeet again");
    // The call used them, so `asr.modelIdleMinutes` lets them go.
    expect(uses).toEqual([false, true]);
  });
});

describe("one pass after another", () => {
  test("dictation's models stay away between a pass and the one waiting for it", async () => {
    const x = await room({ gb: 16 });
    const first = await call(x);
    await reach(x.steps, "warm");
    const second = await call(x);
    await reach(x.steps, "warm");
    x.steps.length = 0;
    for (const id of [first, second])
      expect((await x.r.api("POST", `/calls/${id}/finalize`, { force: true })).status).toBe(202);
    await reach(x.steps, "warm");
    expect(count(x.steps, "final.done")).toBe(2);
    expect(count(x.steps, "warm")).toBe(1);
    expect(x.steps.at(-1)).toBe("warm");
  });

  test("the calls left from an earlier run are finished one by one, with one warm-up after the last", async () => {
    const home = tempDir("akou-room-home-");
    cleanups.push(home.cleanup);
    const before = await room({ gb: 16, audio: "none", home: home.dir });
    await call(before);
    await reach(before.steps, "warm");
    await call(before);
    await reach(before.steps, "warm");
    await before.r.app.quit();

    const after = await room({ gb: 16, home: home.dir });
    await reach(after.steps, "final.done", 2);
    await until(() => after.steps.at(-1) === "warm", 10_000, "the warm-up after the last pass");
    // From the first pass's end on: nothing loads until the second is over.
    expect(after.steps.slice(after.steps.indexOf("final.done"))).toEqual([
      "final.done",
      "final.started",
      "release",
      "final.done",
      "warm",
    ]);
  });
});

describe("quitting in the middle", () => {
  test("a quit during the pass ends, and nothing is let go or loaded on the way out", async () => {
    const x = await room({ gb: 16 });
    await call(x);
    await reach(x.steps, "release");
    x.steps.length = 0;
    await x.r.app.quit();
    expect(x.steps.filter((s) => s === "warm" || s === "release")).toEqual([]);
    expect(existsSync(join(x.home, ".config", "akou", "runtime.json"))).toBe(false);
  });

  test("a quit during a call ends it without letting go of or loading anything", async () => {
    const x = await room({ gb: 16 });
    await live(x.r);
    x.steps.length = 0;
    await x.r.app.quit();
    expect(x.steps.filter((s) => s === "warm" || s === "release")).toEqual([]);
  });
});
