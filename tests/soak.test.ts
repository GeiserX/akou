/**
 * `scripts/soak.ts` (docs/TESTING.md TS-24): its checks fail on the faults they exist for, and a
 * short soak through the real call manager and the fake helper passes them all.
 */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { continuity, judge, SOAK_BOUNDS, type SoakResult, soak } from "../scripts/soak.ts";
import { CAPTURE_RATE, type Packet, PacketDecoder } from "../src/main/capture/protocol.ts";

function clean(): SoakResult {
  return {
    speed: 10,
    wallSeconds: 3600,
    audioSeconds: 36_000,
    firstAudioAt: 1,
    holes: 0,
    fileSeconds: 36_000.02,
    opusSeconds: null,
    samples: [
      { at: 0, heapMb: 20, rssMb: 150 },
      { at: 400, heapMb: 30, rssMb: 180 },
      { at: 3600, heapMb: 31, rssMb: 190 },
    ],
    maxLateMs: 120,
    worstLate: { at: 1800, cpuMs: 30 },
    events: { "call.created": 1, "part.started": 1, "part.ended": 1, "call.ended": 1 },
    log: { bytes: 40_000, torn: false, invalid: 0, seqErrors: 0 },
  };
}

const failing = (r: SoakResult) =>
  judge(r)
    .filter((v) => !v.ok)
    .map((v) => v.key);

describe("the soak's checks", () => {
  test("a clean ten-hour run passes every check", () => {
    expect(failing(clean())).toEqual([]);
  });

  test("positive controls: each fault fails its own check and no other", () => {
    const leak = clean();
    (leak.samples[2] as { heapMb: number }).heapMb = 30 + SOAK_BOUNDS.heapGrowthMb + 1;
    expect(failing(leak)).toEqual(["memory.heap_growth_mb"]);

    const rss = clean();
    (rss.samples[2] as { rssMb: number }).rssMb = 180 + SOAK_BOUNDS.rssGrowthMb + 1;
    expect(failing(rss)).toEqual(["memory.rss_growth_mb"]);

    expect(failing({ ...clean(), holes: 1 })).toEqual(["audio.holes"]);
    expect(failing({ ...clean(), fileSeconds: 35_999.5 })).toEqual(["audio.file_minus_received_s"]);
    expect(failing({ ...clean(), fileSeconds: null })).toEqual(["audio.file_minus_received_s"]);
    expect(failing({ ...clean(), maxLateMs: SOAK_BOUNDS.lateMs + 1 })).toEqual([
      "loop.max_late_ms",
    ]);
    expect(failing({ ...clean(), events: { ...clean().events, "call.failed": 1 } })).toEqual([
      "events.failed_or_gap",
    ]);
    expect(failing({ ...clean(), events: { ...clean().events, gap: 2 } })).toEqual([
      "events.failed_or_gap",
    ]);
    expect(failing({ ...clean(), log: { ...clean().log, torn: true } })).toEqual([
      "log.unreadable_lines",
    ]);
    expect(failing({ ...clean(), log: { ...clean().log, bytes: 30 * 1024 * 1024 } })).toEqual([
      "log.bytes_per_audio_hour",
    ]);
    expect(failing({ ...clean(), opusSeconds: 36_000.02 })).toEqual([]);
    expect(failing({ ...clean(), opusSeconds: 35_990 })).toEqual(["audio.opus_minus_file_s"]);
  });

  test("growth is measured from the end of the warm-up, not from the first sample", () => {
    // Loading at start-up is not a leak: 99 MB before a tenth of the run, flat after it. Measured
    // from the first sample, the same run grows by more than the bound.
    const r = clean();
    (r.samples[0] as { heapMb: number }).heapMb = 1;
    (r.samples[1] as { heapMb: number }).heapMb = 100;
    (r.samples[2] as { heapMb: number }).heapMb = 101;
    expect(100 - 1).toBeGreaterThan(SOAK_BOUNDS.heapGrowthMb);
    expect(failing(r)).toEqual([]);
  });

  test("the recognizer queue's bounded sawtooth passes, the same sawtooth on a slow leak fails", () => {
    // The queue holds up to twice its cap before it compacts: about 90 MB up, then down, every
    // minute at 10x. Two single samples would read that as growth or shrinkage by chance: here the
    // last one sits near a peak and the first after the warm-up at a trough.
    const saw = (leakMbPerSecond: number): SoakResult => {
      const samples = [];
      for (let at = 0; at < 3600; at += 10)
        samples.push({
          at,
          heapMb: 120 + 90 * ((at % 60) / 60) + leakMbPerSecond * at,
          rssMb: 300 + leakMbPerSecond * at,
        });
      return { ...clean(), samples };
    };
    expect(failing(saw(0))).toEqual([]);
    expect(failing(saw(0.05))).toEqual(["memory.heap_growth_mb"]);
  });
});

describe("the soak's hole counter", () => {
  const packet = (ch: "mic" | "call", fileSeconds: number): Packet => ({
    ch,
    zeroFilled: false,
    captureNs: 0n,
    fileSeconds,
    samples: new Float32Array(CAPTURE_RATE / 10),
  });

  test("packets that join pass, one that skips or overlaps is a hole, per channel", () => {
    const c = continuity();
    for (const at of [0, 0.1, 0.2]) {
      c.add(packet("mic", at));
      c.add(packet("call", at));
    }
    expect(c.holes).toBe(0);
    expect(c.audioSeconds).toBeCloseTo(0.3, 6);
    c.add(packet("mic", 0.4)); // 0.1 s of mic audio never arrived
    expect(c.holes).toBe(1);
    c.add(packet("call", 0.25)); // the call channel overlaps itself
    expect(c.holes).toBe(2);
  });
});

// The shell holds the pipe unread: a pipe Bun itself reads is read ahead, so it never fills.
test.skipIf(process.platform === "win32")(
  "the fake helper delivers all the audio it counts to a reader that fell behind (needs sh, skipped on Windows)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "akou-slow-reader-"));
    const fake = join(import.meta.dir, "..", "scripts", "fake-helper.ts");
    const args = ["run", "--out", join(dir, "a.opus"), "--mic", "default", "--call", "system"];
    const helper = [process.execPath, fake, ...args, "--speed", "20"];
    const p = Bun.spawn(["sh", "-c", '"$@" | (sleep 2; cat)', "sh", ...helper], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const err = new Response(p.stderr).text();
      // The stop comes while the pipe is full and nobody reads.
      await Bun.sleep(1200);
      p.stdin.write("stop\n");
      p.stdin.end();
      const got = { mic: 0, call: 0 };
      const dec = new PacketDecoder();
      for await (const chunk of p.stdout)
        for (const k of dec.push(chunk)) got[k.ch] += k.samples.length;
      const counted = Number(/"file_seconds":([\d.]+)/.exec(await err)?.[1]);
      expect(counted).toBeGreaterThan(2);
      const all = Math.round(counted * CAPTURE_RATE);
      expect({ ...got, pending: dec.pending }).toEqual({ mic: all, call: all, pending: 0 });
    } finally {
      p.kill();
      await p.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  },
  20_000,
);

describe("a short soak through the call manager and the fake helper", () => {
  // What this proves is that audio flows through the call manager faster than real time with no
  // hole, and that the helper's file length matches what arrived (judge). How much audio a 3 s
  // window holds is the runner's business: the helper's start-up sits inside the window and
  // carries no audio, and its loop waits one timer tick per 20 ms packet, so 20x tops out near 15x
  // on an idle Mac and fell to about 4x with three busy processes per core. A loaded macos-latest
  // runner got 29.62 s against the old "more than 30 s". So the rate is measured from the first
  // packet, and the bound is twice real time: a helper that ignores --speed runs at 1x.
  test("three seconds at 20x: faster than real time from the first packet, no hole, every check passes", async () => {
    const r = await soak({ speed: 20, seconds: 3 });
    const flowed = r.wallSeconds - (r.firstAudioAt ?? r.wallSeconds);
    expect(flowed).toBeGreaterThan(0);
    expect(r.audioSeconds).toBeGreaterThan(2 * flowed);
    expect(r.events["part.started"]).toBe(1);
    expect(r.events["call.ended"]).toBe(1);
    expect(judge(r).filter((v) => !v.ok)).toEqual([]);
  }, 30_000);

  // The nightly of 2026-11-02 read one tick 3017 ms late and nothing else: no time, no cause. The
  // soak now says when, and whether this process was running meanwhile.
  test("[T3.8] the worst tick says whether this process held the loop or was not running", async () => {
    const held = (ms: number, how: "busy" | "asleep") =>
      setTimeout(() => {
        const end = performance.now() + ms;
        if (how === "asleep") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
        else while (performance.now() < end);
      }, 1000);
    held(600, "busy");
    const busy = await soak({ speed: 20, seconds: 2 });
    held(600, "asleep");
    const asleep = await soak({ speed: 20, seconds: 2 });
    for (const r of [busy, asleep]) {
      expect(r.maxLateMs).toBeGreaterThan(500);
      expect(r.worstLate?.at).toBeGreaterThan(0.9);
      expect(r.worstLate?.at).toBeLessThan(1.9);
    }
    // Relative, so a loaded machine that pre-empts the busy loop for a while still passes.
    const busyCpu = busy.worstLate?.cpuMs ?? 0;
    const asleepCpu = asleep.worstLate?.cpuMs ?? 0;
    expect(busyCpu).toBeGreaterThan(asleepCpu + 250);
    expect(busyCpu).toBeGreaterThan(300);
  }, 30_000);
});
