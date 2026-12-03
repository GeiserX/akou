/**
 * akou's side of `akou-diarize/1` (nemotron.ts) against a fake helper (tests/fixtures/
 * fake-diarize.ts) that speaks the protocol with no model: framing, the final pass's turns, the
 * live stream's steps, the reset fence, and a helper that fails in each way it can.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LogEvent } from "../src/core/log/events.ts";
import type { SpeakerTurn } from "../src/main/asr/engine.ts";
import { finalBudgetMs } from "../src/main/asr/finalize-worker.ts";
import {
  type DiarizeHelperSpec,
  diarizeDeadlineMs,
  frame,
  NemotronDiarizer,
  NemotronStream,
  parseLine,
} from "../src/main/asr/nemotron.ts";
import { until } from "./capture-helpers.ts";
import { tempDir } from "./helpers.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-diarize.ts");
const RATE = 16000;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function spec(extra: string[] = [], model?: string): Omit<DiarizeHelperSpec, "mode"> {
  const t = tempDir();
  cleanups.push(t.cleanup);
  const file = model ?? join(t.dir, "model.onnx");
  if (!model) writeFileSync(file, "");
  return { command: [process.execPath, FAKE, ...extra], model: file, threads: 1 };
}

/** `seconds` at a level: 0.1 is speaker 0 to the fake, 0.5 speaker 1, 0 nobody. */
function tone(seconds: number, level: number): Float32Array {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++)
    out[i] = level * Math.sin((2 * Math.PI * 440 * i) / RATE) * Math.SQRT2;
  return out;
}

function cat(...xs: Float32Array[]): Float32Array {
  const out = new Float32Array(xs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const x of xs) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

describe("the wire", () => {
  test("a frame is kind, u32 little-endian length, then f32 little-endian samples", () => {
    const f = frame("a", Float32Array.from([1, -0.5]));
    expect([...f.subarray(0, 5)]).toEqual([0x61, 8, 0, 0, 0]);
    const v = new DataView(f.buffer);
    expect(v.getFloat32(5, true)).toBe(1);
    expect(v.getFloat32(9, true)).toBe(-0.5);
    expect([...frame("f")]).toEqual([0x66, 0, 0, 0, 0]);
    expect([...frame("r")]).toEqual([0x72, 0, 0, 0, 0]);
  });

  test("only protocol lines parse; anything else is refused", () => {
    expect(parseLine('{"type":"turn","spk":1,"start":0,"end":160}')).toEqual({
      type: "turn",
      spk: 1,
      start: 0,
      end: 160,
    });
    expect(parseLine('{"type":"decided","at":26880}')).toEqual({ type: "decided", at: 26880 });
    expect(parseLine('{"type":"reset"}')).toEqual({ type: "reset" });
    expect(parseLine('{"type":"turn","spk":"1","start":0,"end":1}')).toBeNull();
    expect(parseLine('{"type":"decided"}')).toBeNull();
    expect(parseLine("not json")).toBeNull();
    expect(parseLine('{"type":"surprise"}')).toBeNull();
  });
});

describe("the final pass's diarizer", () => {
  test("the whole stream in, smoothed turns in seconds out, one helper per pass", async () => {
    let loads = 0;
    const d = new NemotronDiarizer(spec(), () => loads++);
    const audio = cat(tone(2, 0.1), tone(1, 0), tone(1.5, 0.5), tone(0.3, 0), tone(1, 0.5));
    const turns = await d.process(audio);
    expect(loads).toBe(1);
    expect(turns.map((t) => t.speaker)).toEqual([0, 1]);
    expect(turns[0]?.start).toBeCloseTo(0, 2);
    expect(turns[0]?.end).toBeCloseTo(2, 2);
    // The 0.3 s gap inside speaker 1 is joined (smoothTurns), as the pass will cut there.
    expect(turns[1]?.start).toBeCloseTo(3, 2);
    expect(turns[1]?.end).toBeCloseTo(5.8, 2);
  });

  test("more than one frame of audio (over 65 s) arrives whole", async () => {
    const d = new NemotronDiarizer(spec());
    const turns = await d.process(cat(tone(70, 0.1), tone(1, 0), tone(2, 0.5)));
    expect(turns.map((t) => [t.speaker, Math.round(t.start), Math.round(t.end)])).toEqual([
      [0, 0, 70],
      [1, 71, 73],
    ]);
  }, 30_000);

  test("a model that will not load rejects with the helper's own words", async () => {
    const d = new NemotronDiarizer(spec([], join("/nonexistent", "model.onnx")));
    await expect(d.process(tone(1, 0.1))).rejects.toThrow(/cannot load/);
  });

  // POSIX only: the fake leaves a child behind to write after it exits, and on Windows that child
  // never writes (CI saw the exit, and no line, 24 ms in). The fix itself is not platform-specific.
  test.skipIf(process.platform === "win32")(
    "the helper's own words are read to the end of its output, even when its exit is seen first (POSIX only)",
    async () => {
      const d = new NemotronDiarizer(spec(["--late-error"], join("/nonexistent", "model.onnx")));
      await expect(d.process(tone(1, 0.1))).rejects.toThrow(/cannot load/);
    },
  );
  test.skipIf(process.platform === "win32")(
    "a helper that exits while its audio is still being sent is judged by its own words, not the broken pipe (POSIX only)",
    async () => {
      // 70 s is more than the pipe holds, so the write is still pending when the helper exits.
      const d = new NemotronDiarizer(spec(["--late-error"], join("/nonexistent", "model.onnx")));
      await expect(d.process(tone(70, 0.1))).rejects.toThrow(/cannot load/);
    },
    30_000,
  );

  test("a helper that has exited, not yet reaped, when its audio is written is judged by its own words, not the broken pipe", async () => {
    // The race behind the CI flake, made certain. onLoad runs in the turn that writes the first
    // frame: holding that turn until the helper has exited means the event loop has not seen the
    // exit when the write starts. 70 s is more than the pipe takes at once, so the write answers
    // with a promise that rejects with EPIPE while flush() answers 0; dropped, it failed the test
    // as an unhandled error.
    const t = tempDir();
    cleanups.push(t.cleanup);
    const mark = join(t.dir, "exited");
    const d = new NemotronDiarizer(
      spec(["--exit-mark", mark], join("/nonexistent", "model.onnx")),
      () => {
        const deadline = Date.now() + 10_000;
        while (!existsSync(mark) && Date.now() < deadline) Bun.sleepSync(5);
        Bun.sleepSync(200);
      },
    );
    await expect(d.process(tone(70, 0.1))).rejects.toThrow(/cannot load/);
  }, 30_000);

  test("a helper that crashes mid-pass rejects; it never hangs the pass", async () => {
    const d = new NemotronDiarizer(spec(["--die-after", "1"]));
    await expect(d.process(tone(3, 0.1))).rejects.toThrow(/exited with code 70/);
  });

  test("a helper that speaks another protocol version is refused, not trusted", async () => {
    const d = new NemotronDiarizer(spec(["--protocol", "akou-diarize/2"]));
    await expect(d.process(tone(1, 0.1))).rejects.toThrow(
      /speaks akou-diarize\/2, akou needs akou-diarize\/1/,
    );
    // Positive control: the same helper saying akou-diarize/1 is used.
    const ok = new NemotronDiarizer(spec(["--protocol", "akou-diarize/1"]));
    expect((await ok.process(tone(1, 0.1))).map((t) => t.speaker)).toEqual([0]);
  });

  test("a helper that never answers is killed at its deadline; the pass never waits on it", async () => {
    const d = new NemotronDiarizer(spec(["--hang"]), () => {}, 300);
    const t0 = performance.now();
    await expect(d.process(tone(1, 0.1))).rejects.toThrow(/gave no answer within 300 ms/);
    expect(performance.now() - t0).toBeLessThan(5000);
  }, 10_000);

  test("[DZ-1] a model that loads slowly costs nothing: the answer's deadline counts from ready, not from the start", async () => {
    // akou2 on 2026-12-02: the helper took longer than the whole deadline to load its model on a
    // busy machine, then would have answered in under a second, and the labels were dropped.
    const d = new NemotronDiarizer(spec(["--ready-delay", "1500"]), () => {}, 1000);
    expect((await d.process(tone(1, 0.1))).map((t) => t.speaker)).toEqual([0]);
  }, 10_000);

  test("[DZ-1] a helper that never says ready is killed at its load deadline, with a message that says so", async () => {
    const d = new NemotronDiarizer(spec(["--ready-delay", "60000"]), () => {}, 60_000, 300);
    const t0 = performance.now();
    await expect(d.process(tone(1, 0.1))).rejects.toThrow(/did not load its model within 300 ms/);
    expect(performance.now() - t0).toBeLessThan(5000);
    // Once ready, the load deadline is gone: a helper that then hangs is cut at the answer's
    // deadline (2500 ms), not killed at the load's (1000 ms) while it works on the answer.
    const hang = new NemotronDiarizer(spec(["--hang"]), () => {}, 2500, 1000);
    await expect(hang.process(tone(1, 0.1))).rejects.toThrow(/gave no answer within 2500 ms/);
  }, 10_000);

  test("[DZ-1] withinMs caps the whole wait, model load included: a call's pass keeps time to decode", async () => {
    const slow = new NemotronDiarizer(spec(["--ready-delay", "60000"]));
    const t0 = performance.now();
    await expect(slow.process(tone(1, 0.1), 400)).rejects.toThrow(
      /did not load its model within 400 ms/,
    );
    expect(performance.now() - t0).toBeLessThan(5000);
    // After ready, the cap still holds over the answer's own deadline. The cap leaves the fake
    // 1.8 s to start and say ready, so a loaded runner does not hit the load deadline instead.
    const hang = new NemotronDiarizer(spec(["--hang", "--ready-delay", "200"]));
    await expect(hang.process(tone(1, 0.1), 2000)).rejects.toThrow(/gave no answer within 2000 ms/);
    // Positive control: a cap the helper fits in changes nothing.
    const ok = new NemotronDiarizer(spec(["--ready-delay", "200"]));
    expect((await ok.process(tone(1, 0.1), 5000)).map((t) => t.speaker)).toEqual([0]);
  }, 10_000);

  test("the deadline leaves the final pass time to decode: under half its budget, however long the call", () => {
    for (const seconds of [1, 60, 119, 600, 3 * 3600]) {
      const budget = finalBudgetMs([{ type: "part.ended", fileSeconds: seconds } as LogEvent]);
      expect(diarizeDeadlineMs(seconds * RATE)).toBeLessThanOrEqual(budget / 2);
    }
    // And it grows with the audio: a long call is not cut at the short call's deadline.
    expect(diarizeDeadlineMs(3 * 3600 * RATE)).toBeGreaterThan(diarizeDeadlineMs(60 * RATE));
  });

  test("a program that does not exist is an error, not a hang", async () => {
    const d = new NemotronDiarizer({
      command: ["/nonexistent/akou-diarize"],
      model: "m",
      threads: 1,
    });
    await expect(d.process(tone(1, 0.1))).rejects.toThrow();
  });
});

describe("the live stream", () => {
  function listen() {
    const got: { turns: SpeakerTurn[]; decided: number[]; dead: string[] } = {
      turns: [],
      decided: [],
      dead: [],
    };
    return {
      got,
      listener: {
        turns: (t: readonly SpeakerTurn[], at: number) => {
          got.turns.push(...t);
          got.decided.push(at);
        },
        dead: (e: string) => got.dead.push(e),
      },
    };
  }

  test("steps are decided as their look-ahead arrives; a flush decides the rest", async () => {
    const { got, listener } = listen();
    const s = new NemotronStream(spec(), listener);
    cleanups.push(() => s.close());
    s.push(tone(1.5, 0.1));
    s.push(tone(1, 0.5));
    await until(async () => got.decided.length > 0, 5000, "a decided step");
    expect(got.decided[0]).toBe(Math.round(1.68 * RATE));
    await s.flush();
    expect(got.decided.at(-1)).toBe(2.5 * RATE);
    expect(got.turns.map((t) => t.speaker)).toEqual([0, 1, 1]);
    // The stream goes on after a flush: positions keep counting.
    s.push(tone(2.5, 0.1));
    await s.flush();
    expect(got.decided.at(-1)).toBe(5 * RATE);
  });

  test("a reset is fenced: turns about the old stream never reach the new one", async () => {
    const { got, listener } = listen();
    const s = new NemotronStream(spec(), listener);
    cleanups.push(() => s.close());
    // Enough for a step, and the reset sent before any answer can be read.
    s.push(tone(3, 0.5));
    s.reset();
    s.push(tone(3, 0.1));
    await s.flush();
    expect(got.turns.every((t) => t.speaker === 0)).toBe(true);
    expect(got.turns[0]?.start).toBe(0);
    // Positions are fenced too: the old stream's step (decided at 1.68 s) never reaches the
    // listener, which would move the new stream's decided position with no turns behind it.
    expect(got.decided).toEqual([Math.round(1.68 * RATE), 3 * RATE]);
    expect(got.decided.every((at) => at <= 3 * RATE)).toBe(true);

    // Positive control: without the reset, the old stream's speaker-1 step is reported.
    const c = listen();
    const s2 = new NemotronStream(spec(), c.listener);
    cleanups.push(() => s2.close());
    s2.push(tone(3, 0.5));
    s2.push(tone(3, 0.1));
    await s2.flush();
    expect(c.got.turns.some((t) => t.speaker === 1)).toBe(true);
  });

  test("a helper that dies tells the listener once, and a later flush rejects", async () => {
    const { got, listener } = listen();
    const s = new NemotronStream(spec(["--die-after", "1"]), listener);
    s.push(tone(2, 0.1));
    await until(async () => got.dead.length > 0, 5000, "the death");
    s.push(tone(1, 0.1));
    await expect(s.flush()).rejects.toThrow(/exited with code 70/);
    expect(got.dead.length).toBe(1);
  });

  test("a helper that writes something else is stopped as dead", async () => {
    const { got, listener } = listen();
    const s = new NemotronStream(spec(["--garbage"]), listener);
    s.push(tone(1, 0.1));
    await until(async () => got.dead.length > 0, 5000, "the refusal");
    expect(got.dead[0]).toMatch(/not akou-diarize\/1/);
  });

  test("closing ends the helper without calling it dead", async () => {
    const { got, listener } = listen();
    const s = new NemotronStream(spec(), listener);
    s.push(tone(1, 0.1));
    await s.flush();
    s.close();
    await Bun.sleep(300);
    expect(got.dead).toEqual([]);
  });
});
