/**
 * The live transcript (live-worker.ts) against the deterministic fake engines
 * (tests/fixtures/asr-fake.ts): the pipeline on its own, the host writing to a real call's log
 * through a scripted capture session and a manual clock, and once through a real Worker thread.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Channel, LogEvent, Seg } from "../src/core/log/events.ts";
import { fold, PROVISIONAL_TTL_MS } from "../src/core/log/fold.ts";
import type { ModelSpec } from "../src/main/asr/engine.ts";
import type { LiveChoice } from "../src/main/asr/live-engines.ts";
import {
  type CallAccess,
  DEFAULT_LIVE,
  type FromWorker,
  LINE_TIMING,
  LiveAsr,
  type LiveOut,
  LivePipeline,
  type LiveReview,
  LOAD_TIMING,
  STREAM_NO_HOTWORDS,
  type VocabSource,
  WorkerSide,
} from "../src/main/asr/live-worker.ts";
import type { LiveGpuSpec } from "../src/main/asr/nemo-speech.ts";
import { MIN_SPAN_SECONDS, padSpan, prepareSpan } from "../src/main/asr/pad.ts";
import { GREEDY_NO_HOTWORDS } from "../src/main/asr/sherpa.ts";
import {
  StartWarm,
  WARM_CHECK_MS,
  WARM_MIN_FREE,
  type WarmSetting,
} from "../src/main/asr/start-warm.ts";
import { CallManager } from "../src/main/call/manager.ts";
import { buildDecodeList, type DecodeList } from "../src/main/vocab/decode-list.ts";
import type { MergedEntry } from "../src/main/vocab/files.ts";
import {
  flush,
  logOf,
  ManualClock,
  ofType,
  ScriptedEngine,
  types,
  until,
} from "./capture-helpers.ts";
import {
  concat,
  created,
  FakeModels,
  FakeRecognizer,
  RATE,
  silence,
  speak,
} from "./fixtures/asr-fake.ts";
import { TZ, tempDir } from "./helpers.ts";

const FAKE = join(import.meta.dir, "fixtures", "asr-fake.ts");

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

// ---------------------------------------------------------------------------
// The pipeline alone

function pipeline(o: ConstructorParameters<typeof FakeModels>[0] = {}, live = {}) {
  const models = new FakeModels(o);
  const out: LiveOut[] = [];
  const p = new LivePipeline(
    models,
    live,
    (x) => out.push(x),
    () => 0,
  );
  return { models, out, p, segs: () => out.filter((x) => x.type === "seg") };
}

function feed(p: LivePipeline, ch: "mic" | "call", audio: Float32Array, sizes: number[] = [320]) {
  let at = 0;
  let k = 0;
  while (at < audio.length) {
    const n = Math.min(sizes[k++ % sizes.length] as number, audio.length - at);
    p.audio(1, ch, at, audio.subarray(at, at + n));
    at += n;
  }
}

const list = (names: string[], model = "fake-parakeet"): DecodeList =>
  buildDecodeList({ model, callVocab: [], names, files: [] });

describe("segmenting", () => {
  test("AKOU_LINE_TIMING=1 logs each decoded line's timing; without it the Worker logs none", () => {
    const audio = concat(
      silence(0.5),
      speak(["hello", "world", "we", "should", "move", "the", "build"]),
      silence(1),
    );
    const run = () => {
      const { p, out, segs } = pipeline();
      feed(p, "mic", audio);
      p.endPart(1);
      const timings = out.flatMap((x) =>
        x.type === "log" && x.msg.startsWith(LINE_TIMING)
          ? [JSON.parse(x.msg.slice(LINE_TIMING.length)) as Record<string, number | string>]
          : [],
      );
      return { timings, segs: segs() };
    };
    const before = process.env.AKOU_LINE_TIMING;
    try {
      process.env.AKOU_LINE_TIMING = "1";
      const on = run();
      expect(on.segs.length).toBe(1);
      expect(on.timings.length).toBe(1);
      const [t] = on.timings;
      const seg = on.segs[0];
      if (seg?.type !== "seg" || !t) throw new Error("no line");
      expect([t.part, t.ch]).toEqual([1, "mic"]);
      expect(t.a0 as number).toBeCloseTo(seg.a0, 3);
      expect(t.a1 as number).toBeCloseTo(seg.a1, 3);
      // The Worker had taken in the line's audio and the pause that closed it.
      expect(t.pos as number).toBeGreaterThanOrEqual((t.a1 as number) + 0.4);
      expect(t.decodeMs as number).toBeGreaterThanOrEqual(0);
      // Over a second of speech: the open segment was decoded for a provisional line first.
      expect(t.provisionals as number).toBeGreaterThanOrEqual(1);
      expect(t.provisionalMs as number).toBeGreaterThanOrEqual(0);
      // Control: off by default, and the line is the same either way.
      delete process.env.AKOU_LINE_TIMING;
      const off = run();
      expect(off.timings).toEqual([]);
      expect(off.segs).toEqual(on.segs);
    } finally {
      if (before === undefined) delete process.env.AKOU_LINE_TIMING;
      else process.env.AKOU_LINE_TIMING = before;
    }
  });

  test("[#378] AKOU_LINE_TIMING=1 logs each recognizer load, what asked for it and how long it took", () => {
    const run = () => {
      const { p, out } = pipeline({ loadMs: 30 });
      p.setDecodeList(list(["Vercel"]), 1);
      // The same words: the loaded recognizer covers them, nothing loads.
      p.setDecodeList(list(["Vercel"]), 2);
      // A new word needs a new hotword file, so a new recognizer.
      p.setDecodeList(list(["Vercel", "Hetzner"]), 3);
      return out.flatMap((x) =>
        x.type === "log" && x.msg.startsWith(LOAD_TIMING)
          ? [JSON.parse(x.msg.slice(LOAD_TIMING.length)) as Record<string, number | string>]
          : [],
      );
    };
    const before = process.env.AKOU_LINE_TIMING;
    try {
      process.env.AKOU_LINE_TIMING = "1";
      const loads = run();
      expect(loads.map((l) => [l.why, l.terms])).toEqual([
        ["decode-list", 1],
        ["decode-list", 2],
      ]);
      for (const l of loads) {
        expect(l.ms as number).toBeGreaterThanOrEqual(25);
        expect(typeof l.startedAt).toBe("number");
      }
      // Control: off by default.
      delete process.env.AKOU_LINE_TIMING;
      expect(run()).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.AKOU_LINE_TIMING;
      else process.env.AKOU_LINE_TIMING = before;
    }
  });

  test("[#378] the call channel loads its embedder as speech starts, before its first line closes", () => {
    const words = speak(["hello", "world", "we", "should", "move", "the", "build"]);
    const speech = concat(silence(0.5), words);
    const audio = concat(speech, silence(1));
    const { p, models, segs } = pipeline();
    // Up to the end of the speech: the segment is open, nothing written yet.
    feed(p, "call", speech);
    expect(segs()).toEqual([]);
    expect(models.embedders.length).toBe(1);
    // The pause closes it; the line is embedded with the one embedder.
    p.audio(1, "call", speech.length, audio.subarray(speech.length));
    expect(segs().length).toBe(1);
    expect(models.embedders.length).toBe(1);
    // Control: the mic never embeds, so its speech loads none.
    const mic = pipeline();
    feed(mic.p, "mic", audio);
    expect(mic.segs().length).toBe(1);
    expect(mic.models.embedders.length).toBe(0);
  });

  test("provisionalInPause off: no re-decode in the closing pause, and the same line (#379)", () => {
    // Five words: 1.73 s of sound. The re-decodes are due 1 s and 2 s after the speech starts,
    // so the second falls in the 0.7 s pause that closes the segment.
    const audio = concat(
      silence(0.5),
      speak(["hello", "world", "we", "should", "move"]),
      silence(1.5),
    );
    const run = (provisionalInPause: boolean) => {
      const { p, out, models, segs } = pipeline({}, { provisionalInPause });
      feed(p, "mic", audio);
      p.endPart(1);
      const provisionals = out.filter((x) => x.type === "provisional").length;
      return { decodes: models.calls.length, provisionals, segs: segs() };
    };
    const on = run(true);
    const off = run(false);
    // Control: with it on, the pause gets its re-decode.
    expect(on.provisionals).toBe(2);
    expect(on.decodes).toBe(3);
    expect(off.provisionals).toBe(1);
    expect(off.decodes).toBe(2);
    expect(off.segs.length).toBe(1);
    expect(off.segs).toEqual(on.segs);
    // Off on x64 only.
    expect(DEFAULT_LIVE.provisionalInPause).toBe(process.arch !== "x64");
  });

  test("a segment closes after 0.7 s without speech; a shorter pause stays one segment", () => {
    const { p, segs } = pipeline();
    const a = concat(
      silence(0.5),
      speak(["hello", "world"]),
      silence(0.4),
      speak(["we", "should"]),
      silence(1),
      speak(["move", "the", "build"]),
      silence(1),
    );
    feed(p, "call", a);
    p.endPart(1);
    expect(segs().map((s) => (s.type === "seg" ? s.text : ""))).toEqual([
      "hello world we should",
      "move the build",
    ]);
  });

  test("[LV-1] a short segmentPause: the next line never starts inside the line before it", () => {
    const lines = (segmentPause: number, pause: number) => {
      const { p, segs } = pipeline({}, { segmentPause });
      feed(
        p,
        "call",
        concat(
          silence(0.5),
          speak(["hello", "world"]),
          silence(pause),
          speak(["we", "should"]),
          silence(1),
        ),
      );
      p.endPart(1);
      return segs() as Extract<LiveOut, { type: "seg" }>[];
    };
    const short = lines(0.3, 0.45);
    expect(short.map((s) => s.text)).toEqual(["hello world", "we should"]);
    const [a, b] = short as [Extract<LiveOut, { type: "seg" }>, Extract<LiveOut, { type: "seg" }>];
    expect(b.a0).toBeGreaterThanOrEqual(a.a1);
    // The rest of the pre-roll is kept: the line starts where the one before it closed.
    expect(b.a0).toBeCloseTo(a.a1, 2);
    // Control: at the default pause the pre-roll never reaches the line before, and is whole.
    const long = lines(0.7, 0.9);
    expect(long.map((s) => s.text)).toEqual(["hello world", "we should"]);
    const [c, d] = long as [Extract<LiveOut, { type: "seg" }>, Extract<LiveOut, { type: "seg" }>];
    expect(d.a0).toBeGreaterThan(c.a1);
  });

  test("[LV-2] a decode that throws loses only its own line, says so, and never shifts the lines after it", () => {
    const audio = concat(
      silence(0.5),
      speak(["hello", "world"]),
      silence(1),
      speak(["we", "should"]),
      silence(1),
      speak(["move", "the", "build"]),
      silence(1),
    );
    // `live` off: only closing lines decode, so the decode that throws is the first line's.
    // `throwAt`: which decode throws (1-based), as a one-off native error does; 0 for none.
    const run = (throwAt: number, live = false) => {
      // Re-decodes in the pause too, on every machine, so the first decode of a live run is one.
      const { p, models, out, segs } = pipeline({}, { provisionalInPause: true });
      const patched = new WeakSet<object>();
      const prepare = models.prepare.bind(models);
      let decodes = 0;
      models.prepare = (l) => {
        const h = prepare(l);
        if (!patched.has(h.recognizer)) {
          patched.add(h.recognizer);
          const decode = h.recognizer.decode.bind(h.recognizer);
          h.recognizer.decode = (s, hw) => {
            if (++decodes === throwAt) throw new Error("native decode error");
            return decode(s, hw);
          };
        }
        return h;
      };
      const thrown: string[] = [];
      // Large chunks, as a Worker that fell behind takes them.
      for (let at = 0; at < audio.length; at += 4096) {
        try {
          p.audio(1, "mic", at, audio.subarray(at, Math.min(audio.length, at + 4096)), live);
        } catch (err) {
          thrown.push((err as Error).message);
        }
      }
      p.endPart(1);
      const warns = out.filter((x) => x.type === "log" && x.level === "warn");
      return { lines: segs() as Extract<LiveOut, { type: "seg" }>[], thrown, warns };
    };
    const clean = run(0);
    expect(clean.lines.map((s) => s.text)).toEqual(["hello world", "we should", "move the build"]);
    expect(clean.warns).toEqual([]);

    const failed = run(1);
    expect(failed.thrown).toEqual([]);
    expect(failed.lines.map((s) => s.text)).toEqual(["we should", "move the build"]);
    // The lost line is named with its span.
    expect(failed.warns.length).toBe(1);
    const first = clean.lines[0] as Extract<LiveOut, { type: "seg" }>;
    expect(JSON.stringify(failed.warns[0])).toContain(first.a0.toFixed(2));
    // The lines after it are cut from the same audio as without the error.
    for (const [i, s] of failed.lines.entries()) {
      expect(s.a0).toBeCloseTo(clean.lines[i + 1]?.a0 as number, 3);
      expect(s.a1).toBeCloseTo(clean.lines[i + 1]?.a1 as number, 3);
    }

    // A provisional re-decode that throws keeps the timeline too: every line is still there.
    const live = run(0, true);
    const provisional = run(1, true);
    expect(provisional.thrown).toEqual(["native decode error"]);
    expect(provisional.lines.map((s) => [s.text, s.a0, s.a1])).toEqual(
      live.lines.map((s) => [s.text, s.a0, s.a1]),
    );
  });

  test("unbroken speech is cut at the 12 s window, and nothing is lost at the cut", () => {
    const words = Array.from({ length: 40 }, (_, i) => (i % 2 ? "deploy" : "today"));
    const { p, segs } = pipeline();
    feed(p, "call", concat(silence(0.3), speak(words, { gapSeconds: 0.1 }), silence(1)));
    p.endPart(1);
    const s = segs().filter((x) => x.type === "seg") as Extract<LiveOut, { type: "seg" }>[];
    expect(s.length).toBe(2);
    expect((s[0] as { a1: number; a0: number }).a1 - (s[0] as { a0: number }).a0).toBeCloseTo(
      12,
      1,
    );
    const said = s.flatMap((x) => x.text.split(" "));
    // A word cut in half by the forced cut is heard on one side of it, never lost from both.
    expect(said.length).toBeGreaterThanOrEqual(40);
  });

  test("the window must exceed the pause", () => {
    expect(() => pipeline({}, { segmentPause: 2, segmentWindow: 2 })).toThrow(/exceed/);
  });

  test("[T1.11] A chunk fed twice: every sample is fed exactly once, whatever the chunking", () => {
    const a = concat(silence(0.4), speak(["hello", "world", "thanks"]), silence(1));
    const one = pipeline();
    feed(one.p, "call", a, [320]);
    const two = pipeline();
    feed(two.p, "call", a, [7777, 13, 512, 4096]);
    // A chunk sent again at the same position (a retried post) is not fed a second time.
    const three = pipeline();
    three.p.audio(1, "call", 0, a.subarray(0, 16000));
    three.p.audio(1, "call", 0, a.subarray(0, 16000));
    three.p.audio(1, "call", 8000, a.subarray(8000, a.length));
    const texts = (x: ReturnType<typeof pipeline>) =>
      x.out.filter((o) => o.type === "seg").map((o) => (o.type === "seg" ? o.text : ""));
    expect(texts(two)).toEqual(texts(one));
    expect(texts(three)).toEqual(texts(one));
    const last = (x: ReturnType<typeof pipeline>) =>
      x.out.filter((o) => o.type === "progress").at(-1);
    expect(last(two)).toMatchObject({ pos: a.length });
    expect(last(three)).toMatchObject({ pos: a.length });
    // Positive control: the same chunk fed as new audio does double the words.
    const dup = pipeline();
    dup.p.audio(1, "call", 0, a.subarray(0, 16000));
    dup.p.audio(1, "call", 16000, a.subarray(0, 16000));
    dup.p.audio(1, "call", 32000, a.subarray(16000));
    expect(texts(dup)).not.toEqual(texts(one));
  });
});

describe("a channel the pipeline does not have", () => {
  test("a Worker message for channel `__proto__` is refused and Object.prototype is untouched", async () => {
    const replies: FromWorker[] = [];
    const side = new WorkerSide((m) => replies.push(m));
    cleanups.push(() => side.close());
    const before = Object.getOwnPropertyNames(Object.prototype);
    const spec: ModelSpec = { kind: "module", path: FAKE, model: "fake-parakeet", options: {} };
    const audio = (ch: Channel) =>
      side.handle({ type: "audio", part: 1, ch, start: 0, samples: silence(0.1), live: true });
    side.handle({ type: "init", models: spec, live: {} });
    audio("__proto__" as Channel);
    audio("mic");
    side.handle({ type: "flush", token: 1, call: "" });
    await until(() => replies.some((r) => r.type === "flushed"), 5000, "the flush");
    const added = Object.getOwnPropertyNames(Object.prototype).filter((k) => !before.includes(k));
    // A regression must not leak into the tests after this one.
    for (const k of added) delete (Object.prototype as Record<string, unknown>)[k];
    expect(added).toEqual([]);
    expect(replies).toContainEqual(
      expect.objectContaining({
        type: "log",
        level: "error",
        msg: expect.stringContaining("unknown channel"),
      }),
    );
    // Only the real channel moved, and it still works after the bad message.
    expect(
      replies.filter((r) => r.type === "progress").map((r) => r.type === "progress" && r.ch),
    ).toEqual(["mic"]);
  });
});

describe("the second pass's review on the Worker", () => {
  test("a cancel that arrives after its review answered leaves nothing behind; one in time still stops it", async () => {
    const replies: FromWorker[] = [];
    const side = new WorkerSide((m) => replies.push(m));
    cleanups.push(() => side.close());
    const spec: ModelSpec = { kind: "module", path: FAKE, model: "fake-parakeet", options: {} };
    side.handle({ type: "init", models: spec, live: {} });
    const word = concat(silence(0.3), speak(["hello"]), silence(0.5));
    const pending = () => (side as unknown as { cancelled: Set<number> }).cancelled.size;
    const settled = (token: number) =>
      until(() => replies.some((r) => "token" in r && r.token === token), 5000, `review ${token}`);

    // The race: the review answers, and the call ends before the host has read the answer.
    side.handle({ type: "review", token: 5, parts: [word] });
    await settled(5);
    side.handle({ type: "review.cancel", token: 5 });
    side.handle({ type: "flush", token: 6, call: "" });
    await until(() => replies.some((r) => r.type === "flushed"), 5000, "the flush");
    expect(replies.find((r) => "token" in r && r.token === 5)?.type).toBe("decoded");
    expect(pending()).toBe(0);

    // Positive control: a cancel while the review still has utterances to decode stops it there.
    side.handle({ type: "review", token: 7, parts: [word, word, word] });
    side.handle({ type: "review.cancel", token: 7 });
    await settled(7);
    expect(replies.find((r) => "token" in r && r.token === 7)).toMatchObject({
      type: "decode.failed",
      error: "the review was given up",
    });
    expect(pending()).toBe(0);
  });
});

describe("[T1.9, T4.19] Short spans lose their words", () => {
  test("padding adds zeros after the speech up to 0.5 s and never touches the input", () => {
    const yes = speak(["yes"], { wordSeconds: 0.2, gapSeconds: 0 });
    const padded = padSpan(yes);
    expect(padded.length).toBe(MIN_SPAN_SECONDS * RATE);
    expect(Array.from(padded.subarray(0, yes.length))).toEqual(Array.from(yes));
    expect(padded.subarray(yes.length).every((x) => x === 0)).toBe(true);
    const long = silence(1);
    expect(padSpan(long)).toBe(long);
    const quiet = Float32Array.from([0.01, -0.02]);
    const g = prepareSpan(quiet);
    expect(quiet[1]).toBeCloseTo(-0.02, 6);
    // At most +20 dB, never attenuated.
    expect(g[1]).toBeCloseTo(-0.2, 5);
    expect(prepareSpan(Float32Array.from([0.9]))[0]).toBeCloseTo(0.9, 5);
  });

  test("a 0.2 s 'yes' on the live path is transcribed; unpadded, the engine drops it", () => {
    const yes = speak(["yes"], { wordSeconds: 0.2, gapSeconds: 0 });
    // No pre-roll or post-roll, so the span the VAD gives is the short word alone.
    const { p, segs, models } = pipeline({}, { preRoll: 0, postRoll: 0 });
    feed(p, "mic", concat(silence(1), yes, silence(1.5)));
    p.endPart(1);
    expect(segs()).toMatchObject([{ type: "seg", ch: "mic", spk: "you", text: "yes" }]);
    // Positive control: the same span, unpadded, straight to the engine.
    expect(new FakeRecognizer("fake-parakeet", {}).decode(yes).text).toBe("");
    expect(models.calls.every((c) => c.samples >= MIN_SPAN_SECONDS * RATE)).toBe(true);
  });
});

describe("hotwords", () => {
  test("[decision] A mid-call add applies forward: the next stream carries the word", () => {
    const { p, segs, models } = pipeline();
    p.setDecodeList(list([]), 1);
    feed(p, "call", concat(silence(0.3), speak(["deploy", "to", "hetzner"]), silence(1)));
    p.setDecodeList(list(["Hetzner"]), 2);
    const later = concat(speak(["deploy", "to", "hetzner"]), silence(1));
    const start = Math.round(0.3 * RATE) + speak(["deploy", "to", "hetzner"]).length + RATE;
    let at = 0;
    while (at < later.length) {
      p.audio(1, "call", start + at, later.subarray(at, at + 320));
      at += 320;
    }
    p.endPart(1);
    expect(segs().map((s) => (s.type === "seg" ? s.text : ""))).toEqual([
      "deploy to hetzna",
      "deploy to Hetzner",
    ]);
    const last = models.calls.at(-1);
    expect(last?.hotwords).toBe("Hetzner");
    expect(models.calls[0]?.hotwords).toBeUndefined();
  });

  test("[spike] Hotwords to a non-transducer model kill the process: no argument ever reaches it", () => {
    const { p, models, out } = pipeline({ model: "fake-moonshine" });
    // A list built for a transducer reaches a Moonshine pipeline (the workspace switched models):
    // the pipeline itself must keep it from the stream.
    p.setDecodeList(list(["Hetzner", "Kubernetes"]), 1);
    feed(p, "call", concat(silence(0.3), speak(["deploy", "to", "hetzner"]), silence(1)));
    p.endPart(1);
    expect(models.calls.length).toBeGreaterThan(0);
    expect(models.calls.every((c) => c.args === 0)).toBe(true);
    expect(out.filter((o) => o.type === "log" && o.level === "error")).toEqual([]);
    // Positive control: a list reaching this model is exactly the call that kills the process.
    expect(() => new FakeRecognizer("fake-moonshine", {}).decode(silence(1), "Hetzner")).toThrow(
      /Only transducer/,
    );
  });

  test("[T4.18, F1.7] Models loaded twice: once per run across two channels and three parts", () => {
    const { p, models } = pipeline();
    p.setDecodeList(list(["Hetzner"]), 1);
    for (const part of [1, 2, 3]) {
      const a = concat(
        silence(0.3),
        speak(["hello", "world", "we", "should"], { voice: 1 }),
        silence(1),
      );
      for (const ch of ["mic", "call"] as const) {
        for (let at = 0; at < a.length; at += 320) p.audio(part, ch, at, a.subarray(at, at + 320));
      }
      p.endPart(part);
    }
    expect(models.loads).toEqual({ "fake-vad": 2, "fake-parakeet": 1, "fake-embedding": 1 });
  });
});

describe("[T4.32] Relabel wastes a transcription", () => {
  test("an unmerge, like a name or a merge, runs no recognizer", () => {
    const { p, models } = pipeline();
    feed(p, "call", concat(silence(0.3), speak(["hello", "world", "we", "should"]), silence(1)));
    const before = models.calls.length;
    p.unmerge("c2", "c1");
    expect(models.calls.length).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// The host, writing to a real call's log

interface Rig {
  clock: ManualClock;
  engine: ScriptedEngine;
  mgr: CallManager;
  asr: LiveAsr;
  events: LogEvent[];
  logs: { level: string; msg: string }[];
  models: () => FakeModels;
}

function rig(
  o: {
    fake?: ConstructorParameters<typeof FakeModels>[0];
    model?: string;
    vocab?: VocabSource;
    root?: string;
    inThread?: boolean;
    flushMs?: number;
    idleMinutes?: number;
    onRelease?: () => void;
    /** The calls' streaming engine; by default none (VAD windows re-decoded by the recognizer). */
    live?: LiveChoice;
    /** The calls' second pass. */
    review?: LiveReview;
    /** The GPU engine in front of the streaming one. */
    gpu?: LiveGpuSpec;
  } = {},
): Rig {
  const root =
    o.root ??
    (() => {
      const t = tempDir();
      cleanups.push(t.cleanup);
      return t.dir;
    })();
  const clock = new ManualClock();
  const engine = new ScriptedEngine(clock);
  const events: LogEvent[] = [];
  const logs: Rig["logs"] = [];
  const spec: ModelSpec = {
    kind: "module",
    path: FAKE,
    model: o.model ?? "fake-parakeet",
    options: o.fake ?? {},
    ...(o.gpu ? { liveGpu: o.gpu } : {}),
  };
  let asr: LiveAsr | null = null;
  const mgr = new CallManager({
    root,
    engine,
    clock,
    tz: TZ,
    user: "Ana",
    budgets: { stallMs: 1e12, flushMs: o.flushMs ?? 60_000 },
    onEvent: (id, e) => {
      events.push(e);
      asr?.onEvent(id, e);
    },
    onPacket: (id, part, p, ingest) => asr?.onPacket(id, part, p, ingest),
    beforeEnd: (id) => asr?.flush(id) ?? Promise.resolve(),
  });
  asr = new LiveAsr(
    {
      models: spec,
      inThread: o.inThread ?? true,
      clock,
      vocab: o.vocab ? () => o.vocab as VocabSource : undefined,
      onLog: (level, msg) => logs.push({ level, msg }),
      ...(o.idleMinutes !== undefined ? { modelIdleMinutes: () => o.idleMinutes as number } : {}),
      ...(o.onRelease ? { onRelease: o.onRelease } : {}),
      ...(o.live ? { liveEngine: () => o.live as LiveChoice } : {}),
      ...(o.review ? { review: () => o.review as LiveReview } : {}),
    },
    (id) => mgr.controller(id) as CallAccess | undefined,
  );
  const a = asr;
  cleanups.push(async () => {
    await mgr.quit();
    await a.close();
  });
  return { clock, engine, mgr, asr, events, logs, models: () => created.at(-1) as FakeModels };
}

async function startCall(r: Rig) {
  await r.asr.ready;
  r.engine.onStart = (s) => s.capturing();
  const res = await r.mgr.start({ workspace: "work", title: "Sync" });
  if (!res.ok) throw new Error(res.error);
  r.engine.onStart = null;
  return res;
}

/** Lets the in-thread Worker side drain its queue. */
async function settle(_r: Rig, what: () => boolean, ms = 5000) {
  await until(
    async () => {
      await flush();
      return what();
    },
    ms,
    "the live pipeline",
  );
}

const segs = (events: LogEvent[]) => ofType(events, "seg") as Seg[];

describe("the host writes the live layer", () => {
  test("segments land with l-ids, seq, both channels, `you` on the mic and wall times from the anchors", async () => {
    const r = rig();
    await startCall(r);
    const started = ofType(r.events, "part.started")[0];
    const mic = concat(silence(0.5), speak(["hello", "world"]), silence(3));
    const call = concat(silence(2), speak(["we", "should", "move"], { voice: 3 }), silence(1.2));
    r.engine.last.play(mic, call);
    await r.mgr.stop();
    const s = segs(r.events);
    expect(s.map((x) => [x.id, x.ch, x.spk, x.text])).toEqual([
      ["l000001", "mic", "you", "hello world"],
      ["l000002", "call", "c1", "we should move"],
    ]);
    const first = s[0] as Seg;
    expect(first.layer).toBe("live");
    expect(first.model).toBe("fake-parakeet");
    expect(first.w0).toBe(Math.round((started?.wallStart as number) + (first.a0 as number) * 1000));
    // Every segment is written before the call ends: flush runs before call.ended.
    const endedSeq = ofType(r.events, "call.ended")[0]?.seq as number;
    expect(s.every((x) => x.seq < endedSeq)).toBe(true);
  });

  test("an utterance still open at Stop is written before call.ended", async () => {
    const r = rig();
    await startCall(r);
    const call = concat(silence(0.3), speak(["deploy", "the", "build"], { voice: 1 }));
    r.engine.last.play(silence(call.length / RATE), call);
    await r.mgr.stop();
    const s = segs(r.events);
    expect(s.map((x) => x.text)).toEqual(["deploy the build"]);
    const types = r.events.map((e) => e.type);
    expect(types.lastIndexOf("seg")).toBeLessThan(types.indexOf("call.ended"));
  });

  test("[T2.52] Clock drifts by paused time: a line after a 5-minute pause has the right w0", async () => {
    const r = rig();
    await startCall(r);
    r.engine.last.play(silence(1), silence(1));
    r.mgr.pause();
    await r.clock.advance(5 * 60_000);
    r.mgr.resume();
    const resume = ofType(r.events, "resume")[0];
    r.engine.last.play(
      silence(3),
      concat(silence(0.5), speak(["great"], { voice: 2 }), silence(1.5)),
    );
    await r.mgr.stop();
    const s = segs(r.events)[0] as Seg;
    expect(s.text).toBe("great");
    // w0 is the resume's wall time plus the audio after it, not the part start plus the file time.
    const expected = (resume?.wall as number) + ((s.a0 as number) - (resume?.a as number)) * 1000;
    expect(s.w0).toBe(Math.round(expected));
    const started = ofType(r.events, "part.started")[0];
    expect(s.w0).toBeGreaterThan((started?.wallStart as number) + 5 * 60_000);
  });

  test("[design] Provisional lines are never in the log and expire after 3 s", async () => {
    const r = rig();
    await startCall(r);
    const words = ["we", "should", "move", "the", "build", "to", "the", "new", "box"];
    const call = concat(silence(0.3), speak(words, { voice: 1 }));
    r.engine.last.play(silence(call.length / RATE), call);
    const view = r.mgr.live()?.view;
    await settle(r, () => (view?.provisional.current(r.clock.now()).length ?? 0) > 0);
    const shown = view?.provisional.current(r.clock.now())[0];
    expect(shown?.ch).toBe("call");
    expect(words.join(" ").startsWith(shown?.text ?? "x")).toBe(true);
    await r.clock.advance(PROVISIONAL_TTL_MS);
    expect(view?.provisional.current(r.clock.now())).toEqual([]);
    await r.mgr.stop();
    // The log holds the committed line only.
    expect(segs(r.events).map((x) => x.text)).toEqual([words.join(" ")]);
    expect(JSON.stringify(r.events)).not.toContain("provisional");
  });

  test("a provisional line the GPU engine showed and the CPU engine does not hear is taken off", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const model = join(t.dir, "model.gguf");
    writeFileSync(model, "");
    const fake = join(import.meta.dir, "fixtures", "fake-nemo-speech.ts");
    const log = join(t.dir, "log");
    const r = rig({
      live: { engine: "nemotron-3.5-560", lang: "auto" },
      fake: { liveMissesFirst: "box" },
      gpu: { model, command: [process.execPath, fake, "--fake-log", log] },
    });
    await startCall(r);
    // The first audio starts the child: a real process, which a busy machine starts slowly.
    r.engine.last.play(silence(0.1), silence(0.1));
    await settle(r, () => r.logs.some((l) => l.msg.includes("the GPU engine is ready")), 40_000);
    const view = r.mgr.live()?.view;
    const shown = () => view?.provisional.current(r.clock.now()).map((p) => p.text);
    // An answer is read with the next audio, so the call goes on in small pieces. The clock stands
    // still, so no line expires.
    const goOn = async (what: () => boolean) => {
      const end = performance.now() + 20_000;
      while (!what()) {
        if (performance.now() > end) throw new Error(`never; shown: ${JSON.stringify(shown())}`);
        r.engine.last.play(silence(0.1), silence(0.1));
        await flush();
        await Bun.sleep(50);
      }
    };
    const said = concat(silence(0.5), speak(["box"]));
    r.engine.last.play(said, silence(said.length / RATE));
    await goOn(() => shown()?.length === 1);
    expect(shown()).toEqual(["box"]);
    process.kill(JSON.parse(readFileSync(log, "utf8").split("\n")[0] as string).pid, "SIGKILL");
    await goOn(() => shown()?.length === 0);
    expect(r.logs.some((l) => l.msg.includes("the GPU engine stopped"))).toBe(true);
    await r.mgr.stop();
    expect(segs(r.events)).toEqual([]);
  }, 60_000);

  test("[T3.8] Capture priority under load: a backlog writes asr.lag, the audio is untouched", async () => {
    const r = rig();
    await startCall(r);
    // 40 s arrive at once: the recognizer falls behind and then catches up.
    const words = concat(
      ...Array.from({ length: 20 }, () => concat(speak(["ok", "great"]), silence(1.3))),
    );
    r.engine.last.play(words, words);
    const ingest = r.mgr.live()?.current?.ingest;
    expect(ingest?.pos.call).toBe(words.length);
    // Written when the backlog crosses 10 s and 30 s, not on every packet.
    const lag = ofType(r.events, "asr.lag").map((e) => e.seconds);
    expect(lag).toHaveLength(2);
    expect(lag[0]).toBeGreaterThanOrEqual(10);
    expect(lag[1]).toBeGreaterThanOrEqual(30);
    // And once more when it recovers.
    await settle(r, () => ofType(r.events, "asr.lag").length >= 3);
    expect(ofType(r.events, "asr.lag").at(-1)?.seconds).toBeLessThanOrEqual(10);
    await r.mgr.stop();
    expect(segs(r.events).length).toBe(40);
  });

  test("a recognizer that keeps up writes no asr.lag", async () => {
    const r = rig();
    await startCall(r);
    for (let i = 0; i < 5; i++) {
      r.engine.last.play(speak(["ok"]), speak(["ok"]));
      await settle(r, () => true);
    }
    await r.mgr.stop();
    expect(ofType(r.events, "asr.lag")).toEqual([]);
  });
});

describe("[ECHO-1] Mic hears the call", () => {
  const remote = ["we", "should", "move", "the", "build", "to", "new", "box"];
  /** Plays `mic` and `call` from 1 s and 1.1 s, and returns the call's segs and folded view. */
  async function play(micWords: string[], callWords: string[], micGap?: number) {
    const r = rig();
    await startCall(r);
    const call = concat(silence(1), speak(callWords, { voice: 3 }), silence(3));
    const mic = concat(silence(1.1), speak(micWords, { gapSeconds: micGap }), silence(3));
    // The host sends each channel's queued audio in turn, so to let the call line be written
    // before a mic line that is still open, the audio goes in two halves: the call line's first.
    const cut = call.length;
    r.engine.last.play(mic.subarray(0, cut), call);
    await settle(r, () => segs(r.events).some((x) => x.ch === "call"));
    const rest = mic.subarray(cut);
    if (rest.length > 0) r.engine.last.play(rest, silence(rest.length / RATE));
    await r.mgr.stop();
    return { s: segs(r.events), view: fold(r.events) };
  }

  for (const [name, micWords, micGap, micFirst] of [
    ["the mic line is written first", remote.slice(0, 4), undefined, true],
    // The mic's copy drawn out (0.5 s between words) closes seconds after the call line.
    ["the call line is written first", remote, 0.5, false],
  ] as const) {
    test(`${name}: the mic line gets an echo revision, stays in the log and leaves the view`, async () => {
      const { s, view } = await play([...micWords], remote, micGap);
      const micLine = s.find((x) => x.ch === "mic" && x.rev === 1) as Seg;
      const callLine = s.find((x) => x.ch === "call" && x.rev === 1) as Seg;
      expect(micLine.text).toBe(micWords.join(" "));
      // The order the case is about: which line was written first.
      expect(micLine.seq < callLine.seq).toBe(micFirst);
      expect(s.filter((x) => x.echo !== undefined)).toMatchObject([
        { id: micLine.id, rev: 2, echo: true },
      ]);
      // Only `echo` in the revision: the text, speaker and times stay revision 1's.
      const rev2 = s.find((x) => x.echo !== undefined) as Seg;
      expect(Object.keys(rev2).sort()).toEqual(["echo", "id", "rev", "seq", "t", "type"]);
      expect(view.lines("live").map((l) => l.ch)).toEqual(["call"]);
      const all = view.lines("live", { includeEcho: true });
      expect(all.map((l) => [l.ch, l.echo, l.text])).toContainEqual([
        "mic",
        true,
        micWords.join(" "),
      ]);
    });
  }

  test("a pause cuts the call line where the mic's copy runs on: the mic line is still echo", async () => {
    const r = rig();
    await startCall(r);
    const a = remote.slice(0, 4);
    const b = remote.slice(4);
    const call = concat(silence(1), speak(a, { voice: 3 }), silence(1.2), speak(b, { voice: 3 }));
    const mic = concat(silence(1.1), speak(remote), silence(1.1));
    r.engine.last.play(mic, call);
    r.engine.last.play(silence(3), silence(3));
    await r.mgr.stop();
    const s = segs(r.events);
    // The case the test is about: two call lines, one mic line.
    expect(s.filter((x) => x.ch === "call" && x.rev === 1).map((x) => x.text)).toEqual([
      a.join(" "),
      b.join(" "),
    ]);
    const micLine = s.find((x) => x.ch === "mic" && x.rev === 1) as Seg;
    expect(micLine.text).toBe(remote.join(" "));
    expect(s.filter((x) => x.echo !== undefined)).toMatchObject([
      { id: micLine.id, rev: 2, echo: true },
    ]);
  });

  test("positive control: the user's own words at the same time get no echo revision", async () => {
    const { s, view } = await play(["hello", "world", "thanks", "meeting", "today"], remote);
    expect(s.filter((x) => x.echo !== undefined)).toEqual([]);
    expect(view.lines("live").map((l) => l.ch)).toEqual(["call", "mic"]);
  });
});

describe("calls that overlap or outlive their end", () => {
  test("[T0.9] a call started while the last one is still stopping: the last one's open line lands before its call.ended", async () => {
    const r = rig();
    const a = await startCall(r);
    const said = concat(silence(0.3), speak(["deploy", "the", "build"], { voice: 1 }));
    r.engine.last.play(silence(said.length / RATE), said);
    // A hung teardown: A's stop takes the whole 5 s budget.
    r.engine.last.hangOnStop = true;
    const stopA = r.mgr.stop(a.call);
    await r.clock.advance(1_000);
    const b = await startCall(r);
    const other = concat(silence(0.3), speak(["new", "box"], { voice: 2 }), silence(1));
    r.engine.last.play(silence(other.length / RATE), other);
    await r.clock.advance(4_000);
    expect((await stopA).ok).toBe(true);
    await r.mgr.stop(b.call);
    const aLog = await logOf(a.folder);
    const aTypes = aLog.map((e) => e.type);
    expect(segs(aLog).map((x) => x.text)).toEqual(["deploy the build"]);
    expect(aTypes.lastIndexOf("seg")).toBeLessThan(aTypes.indexOf("call.ended"));
    // B is untouched: its own line, its own speaker numbering.
    const bLog = await logOf(b.folder);
    expect(segs(bLog).map((x) => [x.id, x.text])).toEqual([["l000001", "new box"]]);
  });

  test("a live result that arrives after call.ended is dropped, never written after the end", async () => {
    const r = rig({ inThread: false, fake: { slowMs: 300 }, flushMs: 100 });
    const a = await startCall(r);
    const said = concat(silence(0.3), speak(["deploy", "the", "build"], { voice: 1 }), silence(1));
    r.engine.last.play(silence(said.length / RATE), said);
    // The final pass holds the writer from the moment of Stop.
    const release = r.mgr.live()?.holdWriter();
    const stop = r.mgr.stop();
    // The flush budget runs out while the slow recognizer is still working.
    await r.clock.advance(100);
    expect((await stop).ok).toBe(true);
    await until(
      async () => {
        await flush();
        return (
          r.logs.some((l) => /call has ended/.test(l.msg)) ||
          r.events.findLast((e) => e.type !== "call.ended")?.type === "seg" ||
          types(r.events).indexOf("call.ended") < types(r.events).length - 1
        );
      },
      15_000,
      "the late live result",
    );
    release?.();
    const t = types(await logOf(a.folder));
    expect(t.at(-1)).toBe("call.ended");
  }, 30_000);
});

describe("the decode list and vocab.used", () => {
  const entry = (term: string, confirmed = true): MergedEntry => ({
    term,
    heard: [],
    source: "user",
    confirmed,
    added_at: "2026-09-01",
    scope: "workspace",
    file: "work.yaml",
  });

  test("[spike] The decode list is long: 100 file entries give 24 in vocab.used; unconfirmed never", async () => {
    const entries = [
      entry("Unconfirmedword", false),
      ...Array.from({ length: 100 }, (_, i) => entry(`Term${i}`)),
    ];
    const r = rig({ vocab: { entries, files: [{ path: "work.yaml", sha256: "ab".repeat(32) }] } });
    await startCall(r);
    r.engine.last.play(silence(1), silence(1));
    await settle(r, () => ofType(r.events, "vocab.used").length > 0);
    const used = ofType(r.events, "vocab.used")[0];
    expect(used?.entries.length).toBe(24);
    expect(used?.entries).not.toContain("Unconfirmedword");
    expect(used?.files).toEqual(["work.yaml"]);
    expect(r.logs.some((l) => /kept the first 24/.test(l.msg))).toBe(true);
  });

  test("[spike] Hotwords that silently do nothing: an unencodable word is logged and absent from vocab.used", async () => {
    const r = rig({
      fake: { unencodable: ["Kubernetes"] },
      vocab: { entries: [entry("Kubernetes"), entry("Hetzner")], files: [] },
    });
    await startCall(r);
    r.engine.last.play(silence(1), silence(1));
    await settle(r, () => ofType(r.events, "vocab.used").length > 0);
    expect(ofType(r.events, "vocab.used")[0]?.entries).toEqual(["Hetzner"]);
    expect(r.logs).toContainEqual({
      level: "error",
      msg: 'hotword "Kubernetes" dropped: pieces not in the model: <unk>',
    });
  });

  test("under greedy decoding a non-empty decode list is logged at warn, and vocab.used is empty", async () => {
    const r = rig({
      fake: { greedy: true },
      vocab: { entries: [entry("Hetzner")], files: [] },
    });
    await startCall(r);
    r.engine.last.play(silence(1), silence(1));
    await settle(r, () => ofType(r.events, "vocab.used").length > 0);
    expect(ofType(r.events, "vocab.used")[0]?.entries).toEqual([]);
    expect(r.logs).toContainEqual({ level: "warn", msg: GREEDY_NO_HOTWORDS });
  });

  test("a vocab.add mid-call writes a new vocab.used and biases the next segment", async () => {
    const r = rig();
    await startCall(r);
    const say = concat(silence(0.3), speak(["deploy", "to", "hetzner"], { voice: 1 }), silence(1));
    r.engine.last.play(silence(say.length / RATE), say);
    await settle(r, () => segs(r.events).length === 1);
    r.mgr.live()?.record({
      type: "vocab.add",
      id: "v1",
      rev: 1,
      term: "Hetzner",
      heard: ["hetzna"],
      by: "user",
    });
    r.engine.last.play(silence(say.length / RATE), say);
    await r.mgr.stop();
    expect(segs(r.events).map((s) => s.text)).toEqual(["deploy to hetzna", "deploy to Hetzner"]);
    expect(ofType(r.events, "vocab.used").map((v) => v.entries)).toEqual([[], ["Hetzner"]]);
  });
});

describe("speakers through the log", () => {
  test("[T2.48, T3.10] a name given in part 1 renders for the same voice in the next app run", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const r1 = rig({ root: t.dir });
    const res = await startCall(r1);
    const voice = concat(
      silence(0.3),
      speak(["we", "should", "move", "the", "build"], { voice: 4 }),
      silence(1),
    );
    r1.engine.last.play(silence(voice.length / RATE), voice);
    await settle(r1, () => segs(r1.events).length === 1);
    expect(segs(r1.events)[0]?.spk).toBe("c1");
    r1.mgr.live()?.record({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
    await r1.mgr.stop();
    expect(ofType(r1.events, "speaker.centroid").map((c) => c.spk)).toContain("c1");
    // The Worker's centroid reaches the log with its speech and consistency.
    const c1 = ofType(r1.events, "speaker.centroid").findLast((c) => c.spk === "c1");
    expect(c1?.secs).toBeGreaterThanOrEqual(1);
    expect(c1?.cons).toBeCloseTo(1, 3);
    await r1.asr.close();

    // A new app run (new manager, new Worker) restarts the call as part 2.
    const r2 = rig({ root: t.dir });
    await r2.asr.ready;
    r2.engine.onStart = (s) => s.capturing();
    const again = await r2.mgr.restart(res.call);
    expect(again.ok).toBe(true);
    const other = concat(silence(0.3), speak(["new", "box", "today"], { voice: 6 }), silence(1));
    r2.engine.last.play(silence(voice.length / RATE), voice);
    r2.engine.last.play(silence(other.length / RATE), other);
    await r2.mgr.stop();
    const s2 = segs(r2.events);
    expect(s2.map((s) => s.spk)).toEqual(["c1", "c2"]);
    const view = r2.mgr.controller(res.call)?.view;
    expect(view?.speakerLabel("c1")).toBe("Ben");
    expect(view?.speakerLabel("c2")).toBe("Speaker 2");
  });

  test("a result for another call is dropped, never written into the current one", async () => {
    const r = rig();
    await startCall(r);
    r.engine.last.play(silence(0.5), silence(0.5));
    await settle(r, () => true);
    const before = r.events.length;
    (r.asr as unknown as { onWorker(m: unknown): void }).onWorker({
      type: "seg",
      call: "01OLDCALL",
      part: 1,
      ch: "call",
      a0: 0,
      a1: 1,
      text: "late",
      spk: "c1",
      model: "fake-parakeet",
    });
    expect(r.events.length).toBe(before);
  });
});

describe("[#378] the recognizer loads as the call starts, not on its first audio", () => {
  test("it loads for the call's words while the helper is still starting, and only once", async () => {
    const r = rig();
    await r.asr.ready;
    const started = r.mgr.start({ workspace: "work", title: "Sync", vocab: [{ term: "Vercel" }] });
    // The helper has not reported `capturing`: no part, no audio, and the recognizer is loaded.
    await settle(r, () => (r.models().loads["fake-parakeet"] ?? 0) >= 1);
    expect(ofType(r.events, "part.started")).toEqual([]);
    const used = ofType(r.events, "vocab.used");
    expect(used.length).toBe(1);
    expect(used[0]?.entries.some((e) => e.startsWith("Vercel"))).toBe(true);
    r.engine.last.capturing();
    const res = await started;
    if (!res.ok) throw new Error(res.error);
    r.engine.last.play(concat(silence(0.3), speak(["hello", "world"]), silence(1)), silence(1.6));
    await settle(r, () => segs(r.events).length >= 1);
    // The first audio found the call's recognizer loaded: no second load.
    expect(r.models().loads["fake-parakeet"]).toBe(1);
    expect(ofType(r.events, "vocab.used").length).toBe(1);
  });

  test("a call whose capture never starts lets go of the Worker, so the models it loaded still unload", async () => {
    let told = 0;
    const r = rig({ idleMinutes: 5, onRelease: () => told++ });
    await r.asr.ready;
    const started = r.mgr.start({ workspace: "work", title: "Sync" });
    await settle(r, () => (r.models().loads["fake-parakeet"] ?? 0) >= 1);
    // The helper dies before `capturing`: the call fails without a part.
    r.engine.last.exit(77);
    const res = await started;
    expect(res.ok).toBe(false);
    expect(ofType(r.events, "call.failed").length).toBe(1);
    await r.clock.advance(5 * 60_000 + 1000);
    expect(told).toBe(1);
  });
});

describe("asr.modelIdleMinutes: an idle Worker lets go of its models", () => {
  const UNLOADED = "models unloaded after 5 min with no call or dictation";
  const MIN = 60_000;

  /** A call with a few words on the mic, stopped: the Worker loaded the recognizer for it. */
  async function oneCall(r: Rig): Promise<void> {
    await startCall(r);
    r.engine.last.play(concat(silence(0.3), speak(["hello", "world"]), silence(1)), silence(1.6));
    await r.mgr.stop();
    await settle(r, () => (r.asr.loads["fake-parakeet"] ?? 0) >= 1);
  }

  test("five minutes after a call ends the models go, the host is told, and the next call loads them again", async () => {
    let told = 0;
    const r = rig({ idleMinutes: 5, onRelease: () => told++ });
    await oneCall(r);
    await r.clock.advance(4 * MIN);
    expect(told).toBe(0);
    expect(r.models().releases).toBe(0);
    await r.clock.advance(1 * MIN + 1000);
    expect(told).toBe(1);
    await settle(r, () => r.models().releases === 1);
    expect(r.logs.some((l) => l.msg === UNLOADED)).toBe(true);
    // Nothing used them since: no second release however long the app sits.
    await r.clock.advance(60 * MIN);
    expect(told).toBe(1);
    await oneCall(r);
    await settle(r, () => r.asr.loads["fake-parakeet"] === 2);
  });

  test("a call on the Worker keeps them however long it runs; the idle time counts from its end", async () => {
    let told = 0;
    const r = rig({ idleMinutes: 5, onRelease: () => told++ });
    await startCall(r);
    r.engine.last.play(concat(silence(0.3), speak(["hello", "world"]), silence(1)), silence(1.6));
    await r.clock.advance(30 * MIN);
    expect(told).toBe(0);
    await r.mgr.stop();
    await r.clock.advance(4 * MIN);
    expect(told).toBe(0);
    await r.clock.advance(1 * MIN + 1000);
    expect(told).toBe(1);
  });

  test("an open dictation keeps them; the idle time counts from its end", async () => {
    let told = 0;
    const r = rig({ idleMinutes: 5, onRelease: () => told++ });
    await r.asr.ready;
    const s = r.asr.openDictation({ engine: "nemotron-en-560", lang: "en" }, ["en"], () => {});
    await s.opened;
    await r.clock.advance(12 * MIN);
    expect(told).toBe(0);
    await s.finish();
    await r.clock.advance(4 * MIN);
    expect(told).toBe(0);
    await r.clock.advance(1 * MIN + 1000);
    expect(told).toBe(1);
  });

  // On the real Worker, a slow model load holds its thread while the host's clock runs on: the
  // request is in flight when the idle time is up, and only it keeps the models.
  const CLIP = concat(silence(0.3), speak(["hello"]), silence(0.5));
  const HOLD = { inThread: false, idleMinutes: 5 } as const;

  test("a dictation decode in flight when the time is up keeps them", async () => {
    let told = 0;
    const r = rig({ ...HOLD, fake: { loadMs: 3000 }, onRelease: () => told++ });
    await r.asr.ready;
    const decoded = r.asr.decode(CLIP);
    await r.clock.advance(6 * MIN);
    expect(told).toBe(0);
    await decoded;
    await r.clock.advance(5 * MIN + 1000);
    expect(told).toBe(1);
  }, 20_000);

  test("a speech check in flight when the time is up keeps them", async () => {
    let told = 0;
    const r = rig({ ...HOLD, fake: { liveLoadMs: 3000 }, onRelease: () => told++ });
    await r.asr.ready;
    // A stream that loads its model holds the Worker; dropped at once, it keeps nothing itself.
    r.asr.openDictation({ engine: "nemotron-en-560", lang: "en" }, ["en"], () => {}).cancel();
    const heard = r.asr.speech(CLIP);
    await r.clock.advance(6 * MIN);
    expect(told).toBe(0);
    await heard;
    await r.clock.advance(5 * MIN + 1000);
    expect(told).toBe(1);
  }, 20_000);

  test("a dictation warm-up in flight when the time is up keeps them, so the release never undoes it", async () => {
    let told = 0;
    const r = rig({ ...HOLD, fake: { liveLoadMs: 3000 }, onRelease: () => told++ });
    await r.asr.ready;
    // A use starts the idle time; the warm-up itself is not one.
    await r.asr.decode(CLIP);
    const warmed = r.asr.warmDictation({ engine: "nemotron-en-560", lang: "en" });
    await r.clock.advance(6 * MIN);
    expect(told).toBe(0);
    await warmed;
    await r.clock.advance(5 * MIN + 1000);
    expect(told).toBe(1);
  }, 20_000);

  test("what a dictation warm-up loaded goes after the idle time, with no use, and stays gone", async () => {
    let told = 0;
    const r = rig({ idleMinutes: 5, onRelease: () => told++ });
    await r.asr.ready;
    // The app warms dictation at start and after a call: no press follows here.
    await r.asr.warmDictation({ engine: "nemotron-en-560", lang: "en" });
    await r.clock.advance(4 * MIN);
    expect(told).toBe(0);
    await r.clock.advance(1 * MIN + 1000);
    expect(told).toBe(1);
    await settle(r, () => r.models().releases === 1);
    expect(r.logs.some((l) => l.msg === UNLOADED)).toBe(true);
    await r.clock.advance(60 * MIN);
    await flush();
    expect(told).toBe(1);
    expect(r.models().releases).toBe(1);
  });

  test("positive control: without the setting nothing is let go", async () => {
    const r = rig();
    await oneCall(r);
    await r.clock.advance(24 * 60 * MIN);
    await flush();
    expect(r.models().releases).toBe(0);
    expect(r.logs.some((l) => l.msg === UNLOADED)).toBe(false);
  });
});

describe("#378: a streaming call loads no recognizer it does not decode on", () => {
  const LIVE: LiveChoice = { engine: "fake-nemotron", lang: "en" };
  const HELLO = concat(silence(0.3), speak(["hello", "world"]), silence(1));
  /** A second pass that never answers: only whether the call loads its recognizer matters here. */
  const REVIEW: LiveReview = {
    name: "Parakeet",
    reviewer: { decode: () => new Promise(() => {}) },
    everySeconds: 60,
    onRecognizer: true,
  };
  /** The same on Qwen, which runs in a process of its own. */
  const QWEN: LiveReview = { ...REVIEW, name: "Qwen", onRecognizer: false };
  /** A workspace whose files hold `terms`. */
  const entries = (terms: string[]): VocabSource => ({
    entries: terms.map((term) => ({
      term,
      heard: [],
      source: "user",
      confirmed: true,
      added_at: "2026-09-01",
      scope: "workspace",
      file: "work.yaml",
    })),
    files: [],
  });

  test("a default call (stream engine, no second pass, greedy) never loads Parakeet, and still writes vocab.used", async () => {
    const r = rig({ fake: { greedy: true }, live: LIVE });
    await startCall(r);
    r.engine.last.play(HELLO, silence(1.6));
    await r.mgr.stop();
    expect(segs(r.events).map((x) => [x.text, x.model])).toEqual([
      ["hello world", "fake-nemotron"],
    ]);
    expect(r.models().loads["fake-nemotron"]).toBe(1);
    expect(r.models().loads["fake-parakeet"]).toBeUndefined();
    const used = ofType(r.events, "vocab.used");
    expect(used.map((v) => [v.entries, v.model])).toEqual([[[], "fake-parakeet"]]);
  });

  test("control: the same call with Parakeet's second pass loads Parakeet as it starts", async () => {
    const r = rig({ fake: { greedy: true }, live: LIVE, review: REVIEW });
    await startCall(r);
    r.engine.last.play(HELLO, silence(1.6));
    await settle(r, () => r.models().loads["fake-parakeet"] === 1);
    await r.mgr.stop();
    expect(ofType(r.events, "vocab.used")).toHaveLength(1);
  });

  test("a call Qwen reviews never loads Parakeet, greedy or beam, and still writes vocab.used", async () => {
    for (const greedy of [true, false]) {
      const r = rig({ fake: { greedy }, live: LIVE, review: QWEN });
      await startCall(r);
      r.engine.last.play(HELLO, silence(1.6));
      await r.mgr.stop();
      expect(segs(r.events).map((x) => x.text)).toEqual(["hello world"]);
      expect(r.models().loads["fake-parakeet"]).toBeUndefined();
      const used = ofType(r.events, "vocab.used");
      expect(used.map((v) => [v.entries, v.model])).toEqual([[[], "fake-parakeet"]]);
    }
  });

  test("under beam search a streaming call loads no Parakeet: vocab.used lists no word, since none biases a line", async () => {
    const r = rig({ live: LIVE, vocab: entries(["Hetzner"]) });
    await startCall(r);
    r.engine.last.play(HELLO, silence(1.6));
    await r.mgr.stop();
    expect(r.models().loads["fake-parakeet"]).toBeUndefined();
    expect(ofType(r.events, "vocab.used").map((v) => v.entries)).toEqual([[]]);
    expect(r.logs).toContainEqual({ level: "warn", msg: STREAM_NO_HOTWORDS });
  });

  test("control: under beam search the calls that decode on Parakeet load it, and vocab.used lists the word", async () => {
    // Its own lines, then its second pass.
    for (const o of [{}, { live: LIVE, review: REVIEW }]) {
      const r = rig({ ...o, vocab: entries(["Hetzner"]) });
      await startCall(r);
      r.engine.last.play(HELLO, silence(1.6));
      await r.mgr.stop();
      expect(r.models().loads["fake-parakeet"]).toBe(1);
      expect(ofType(r.events, "vocab.used").map((v) => v.entries)).toEqual([["Hetzner"]]);
    }
  });

  test("a call whose streaming engine does not load falls back to Parakeet, with its words in force", async () => {
    const r = rig({
      fake: { liveFails: true },
      live: LIVE,
      review: QWEN,
      vocab: entries(["Hetzner"]),
    });
    await startCall(r);
    r.engine.last.play(HELLO, silence(1.6));
    await r.mgr.stop();
    expect(r.models().loads["fake-parakeet"]).toBe(1);
    expect(ofType(r.events, "vocab.used").map((v) => v.entries)).toEqual([["Hetzner"]]);
  });

  test("a word added mid-call writes a new vocab.used, still with no recognizer", async () => {
    const r = rig({ fake: { greedy: true }, live: LIVE });
    await startCall(r);
    r.engine.last.play(silence(1), silence(1));
    await settle(r, () => ofType(r.events, "vocab.used").length === 1);
    r.mgr.live()?.record({
      type: "vocab.add",
      id: "v1",
      rev: 1,
      term: "Hetzner",
      heard: [],
      by: "user",
    });
    await settle(r, () => ofType(r.events, "vocab.used").length === 2);
    await r.mgr.stop();
    expect(r.models().loads["fake-parakeet"]).toBeUndefined();
    expect(r.logs.some((l) => l.level === "warn" && l.msg === STREAM_NO_HOTWORDS)).toBe(true);
  });
});

describe("asr.warmAtStart: the live models loaded at start, let go when memory runs short", () => {
  const GB = 1024 ** 3;
  const STREAM: LiveChoice = { engine: "fake-nemotron", lang: "en" };
  const SHORT = "models unloaded with 1.0 GB of memory available, under 1.5 GB";

  /** A rig whose `StartWarm` loads what the app's does, with `free` bytes available. */
  function warmRig(o: {
    setting?: WarmSetting;
    free: number;
    inThread?: boolean;
    liveLoadMs?: number;
  }) {
    let warm: StartWarm | null = null;
    const mem = { free: o.free };
    const r = rig({
      fake: { greedy: true, ...(o.liveLoadMs ? { liveLoadMs: o.liveLoadMs } : {}) },
      ...(o.inThread === false ? { inThread: false } : {}),
      live: STREAM,
      idleMinutes: 5,
      onRelease: () => warm?.released(),
    });
    warm = new StartWarm({
      setting: () => o.setting ?? "auto",
      available: () => mem.free,
      load: async (recognizer) => {
        await r.asr.warmDictation(STREAM, recognizer, false);
        return true;
      },
      release: (why) => r.asr.releaseNow(`with ${why}`),
      clock: r.clock,
      log: (level, msg) => r.logs.push({ level, msg }),
    });
    return { r, warm, mem };
  }
  const loads = (r: Rig) => r.models().loads;

  test("auto loads the streaming model, never Parakeet, with 4 GB available, and nothing with less", async () => {
    const at = warmRig({ free: WARM_MIN_FREE });
    await at.r.asr.ready;
    expect(at.warm.start()).toBe(true);
    await settle(at.r, () => loads(at.r)["fake-nemotron"] === 1);
    expect(loads(at.r)["fake-parakeet"]).toBeUndefined();

    const under = warmRig({ free: WARM_MIN_FREE - 1 });
    await under.r.asr.ready;
    expect(under.warm.start()).toBe(false);
    await flush();
    expect(loads(under.r)["fake-nemotron"]).toBeUndefined();
    expect(under.r.logs.map((l) => l.msg)).toContain(
      "the live models are not loaded at start: 4.0 GB of memory available, under 4.0 GB",
    );
  });

  test("off never loads, however much memory is available; on loads Parakeet too, with little", async () => {
    const off = warmRig({ setting: "off", free: 64 * GB });
    await off.r.asr.ready;
    expect(off.warm.start()).toBe(false);
    await flush();
    expect(loads(off.r)).not.toHaveProperty("fake-nemotron");

    const on = warmRig({ setting: "on", free: 1 * GB });
    await on.r.asr.ready;
    expect(on.warm.start()).toBe(true);
    await settle(on.r, () => loads(on.r)["fake-parakeet"] === 1);
    expect(loads(on.r)["fake-nemotron"]).toBe(1);
  });

  test("idle with memory under 1.5 GB, the minute check lets the models go; above it, never", async () => {
    const { r, warm, mem } = warmRig({ free: 8 * GB });
    await r.asr.ready;
    warm.start();
    await settle(r, () => loads(r)["fake-nemotron"] === 1);
    // Memory to spare: an hour of checks keeps them.
    await r.clock.advance(60 * WARM_CHECK_MS);
    await flush();
    expect(r.models().releases).toBe(0);
    mem.free = 1 * GB;
    await r.clock.advance(WARM_CHECK_MS + 1);
    await settle(r, () => r.models().releases === 1);
    expect(r.logs.map((l) => l.msg)).toContain(SHORT);
    // Let go once: no further release however long memory stays short.
    await r.clock.advance(60 * WARM_CHECK_MS);
    await flush();
    expect(r.models().releases).toBe(1);
  });

  test("a call keeps the models however short memory runs; the next check after its end lets them go", async () => {
    const { r, warm, mem } = warmRig({ free: 8 * GB });
    await r.asr.ready;
    warm.start();
    await settle(r, () => loads(r)["fake-nemotron"] === 1);
    await startCall(r);
    r.engine.last.play(concat(silence(0.3), speak(["hello", "world"]), silence(1)), silence(1.6));
    mem.free = 1 * GB;
    await r.clock.advance(10 * WARM_CHECK_MS);
    await flush();
    expect(r.models().releases).toBe(0);
    await r.mgr.stop();
    await r.clock.advance(WARM_CHECK_MS + 1);
    await settle(r, () => r.models().releases === 1);
    expect(r.logs.map((l) => l.msg)).toContain(SHORT);
    // The call ran on what was warm: one load.
    expect(loads(r)["fake-nemotron"]).toBe(1);
  });

  // On the real Worker the load holds the Worker's thread, so the call's messages queue behind it.
  test("a call that starts while the load is in flight waits for it and loads nothing again", async () => {
    const { r, warm } = warmRig({ free: 8 * GB, inThread: false, liveLoadMs: 1500 });
    await r.asr.ready;
    warm.start();
    await startCall(r);
    r.engine.last.play(concat(silence(0.3), speak(["hello", "world"]), silence(1)), silence(1.6));
    await r.mgr.stop();
    expect(segs(r.events).map((x) => x.text)).toEqual(["hello world"]);
    expect(r.asr.loads["fake-nemotron"]).toBe(1);
    expect(r.asr.loads["fake-parakeet"]).toBeUndefined();
  }, 20_000);
});

describe("the real Worker thread", () => {
  test("a live-asr Worker that dies is replaced: the call still restarts its helper and later lines are transcribed", async () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const r = rig({ inThread: false, fake: { crashOnceFile: join(t.dir, "crashed") } });
    const a = await startCall(r);
    const first = concat(silence(0.3), speak(["hello", "world"], { voice: 1 }), silence(1));
    r.engine.last.play(silence(first.length / RATE), first);
    await until(
      async () => {
        await flush();
        return r.logs.some((l) => l.msg.includes("simulated worker crash"));
      },
      10_000,
      "the Worker crash in the app log",
    );
    // Audio keeps arriving while the Worker is dead or being replaced; nothing throws into the call.
    r.engine.last.play(silence(1), silence(1));
    // The helper exits: the automatic restart still happens.
    r.engine.onStart = (s) => s.capturing();
    r.engine.last.exit(70);
    await r.mgr.controller(a.call)?.idle();
    expect(ofType(r.events, "part.started").map((e) => e.part)).toEqual([1, 2]);
    expect(r.mgr.live()?.id).toBe(a.call);
    // The replacement Worker transcribes what comes next.
    const next = concat(silence(0.3), speak(["new", "box", "today"], { voice: 2 }), silence(1));
    r.engine.last.play(silence(next.length / RATE), next);
    await until(
      async () => {
        await flush();
        return segs(r.events).some((x) => x.text === "new box today");
      },
      10_000,
      "a line from the replacement Worker",
    );
    await r.mgr.stop();
    expect(r.logs.some((l) => l.level === "error" && /live ASR worker/.test(l.msg))).toBe(true);
    // A later call in the same app run is transcribed too.
    const b = await startCall(r);
    r.engine.last.play(silence(first.length / RATE), first);
    await r.mgr.stop(b.call);
    expect(segs(await logOf(b.folder)).map((x) => x.text)).toEqual(["hello world"]);
  }, 40_000);

  test("[T1.45] Harmless engine noise on stderr goes to the app log, and segments reach the log", async () => {
    const r = rig({ inThread: false, fake: { noisy: true } });
    await startCall(r);
    const call = concat(silence(0.3), speak(["hello", "world"], { voice: 1 }), silence(1));
    r.engine.last.play(silence(call.length / RATE), call);
    await until(
      async () => {
        await flush();
        return r.logs.some((l) => l.msg.includes("fake-engine: harmless warning"));
      },
      10_000,
      "the engine warning in the app log",
    );
    await r.mgr.stop();
    expect(segs(r.events).map((s) => s.text)).toEqual(["hello world"]);
    expect(r.logs.find((l) => l.msg.includes("fake-engine"))?.level).toBe("warn");
    expect(r.asr.loads["fake-parakeet"]).toBe(1);
  }, 20_000);
});
