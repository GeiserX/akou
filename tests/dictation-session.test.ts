/**
 * The dictation session over the fake helper (scripts/fake-helper.ts `dictate`, DC-T1): scripted
 * keys, a WAV as the mic, the fake inserter, the live Worker's `decode` on the fake engine. No
 * device, no key, no clipboard: the fake records what it would have inserted.
 */

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KeyInput } from "../src/core/dictation/activation.ts";
import type { Decoded } from "../src/main/asr/live-worker.ts";
import { LiveAsr } from "../src/main/asr/live-worker.ts";
import type { Packet } from "../src/main/capture/protocol.ts";
import type { AppToHelper, EndReason } from "../src/main/dictation/protocol.ts";
import { DictationService, type DictationServiceOptions } from "../src/main/dictation/service.ts";
import {
  AUDIO_DRAIN_MS,
  type DictationEngine,
  DictationSession,
} from "../src/main/dictation/session.ts";
import { DictationLog } from "../src/main/dictation/store.ts";
import { FAKE_HELPER, FAKE_MODELS } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { concat, silence, speak } from "./fixtures/asr-fake.ts";
import { monoWav } from "./fixtures/audio.ts";
import { tempDir } from "./helpers.ts";

// Many tests here run the fake helper in real time; a loaded runner passes bun's 5 s default.
setDefaultTimeout(30_000);

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const RC = "RightCommand";
const lines = (path: string) =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

function fastEngine(): DictationEngine {
  const asr = new LiveAsr(
    {
      models: { kind: "module", path: FAKE_MODELS, model: "fake-parakeet", options: {} },
      inThread: true,
    },
    () => undefined,
  );
  cleanups.push(() => asr.close());
  return { name: "fast", decode: (s, o) => asr.decode(s, o) };
}

/** The mic: "hello" from 1.0 s, "world" from 2.2 s. */
function micWav(dir: string): string {
  const path = join(dir, "mic.wav");
  writeFileSync(
    path,
    monoWav(concat(silence(1), speak(["hello"]), silence(0.95), speak(["world"]), silence(4))),
  );
  return path;
}

interface Rig {
  dir: string;
  svc: DictationService;
  tap: string;
  inserted: string;
  /** Waits until the fake has played every scripted key. */
  played(): Promise<void>;
}

function rig(
  keys: [number, string, boolean][],
  switches: string[] = [],
  extra: Partial<DictationServiceOptions> = {},
  hotkey = RC,
): Rig {
  const t = tempDir("akou-dict-session-");
  cleanups.push(t.cleanup);
  const keyFile = join(t.dir, "keys.jsonl");
  writeFileSync(
    keyFile,
    keys.map(([at, key, down]) => JSON.stringify({ at, key, down } satisfies KeyInput)).join("\n"),
  );
  const tap = join(t.dir, "tap.jsonl");
  const inserted = join(t.dir, "inserted.jsonl");
  const svc = new DictationService({
    configDir: t.dir,
    engine: fastEngine,
    now: () => Date.now(),
    ...extra,
  });
  cleanups.push(() => svc.close());
  svc.start(
    [
      process.execPath,
      FAKE_HELPER,
      "dictate",
      "--wav",
      micWav(t.dir),
      "--keys",
      keyFile,
      "--tap-log",
      tap,
      "--inserter-log",
      inserted,
      ...switches,
    ],
    () => ({ hotkey, draft: "", fixLast: "", pasteLast: "", activation: "hold-or-toggle" }),
  );
  return {
    dir: t.dir,
    svc,
    tap,
    inserted,
    played: () =>
      until(() => lines(tap).length >= keys.length, 10_000, "the fake to play the keys"),
  };
}

/** Waits for the helper's messages to be read and every decode and insert to settle. */
async function settle(r: Rig): Promise<void> {
  await r.played();
  await new Promise((res) => setTimeout(res, 150));
  await r.svc.session()?.settled();
}

describe("DC-E4: a spoken dictation's language", () => {
  const hold: [number, string, boolean][] = [
    [800, RC, true],
    [1600, RC, false],
  ];

  /** An engine named `name` that answers "hola" and records the language it was given. */
  function engine(name: string, asked: (string | undefined)[]): () => DictationEngine {
    return () => ({
      name,
      decode: async (_s, o) => {
        asked.push(o.language);
        return { text: "hola", words: [], language: "es", model: "stub", ms: 1, spans: 1 };
      },
    });
  }

  test("dictation.language reaches the engine, and the item says it was forced", async () => {
    const asked: (string | undefined)[] = [];
    const r = rig(hold, [], { engine: engine("best", asked), language: () => "es" });
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(asked).toEqual(["es"]);
    expect(r.svc.log.items()[0]).toMatchObject({ language: "es", language_forced: true });
  });

  test("on fast the item says the tag was not used; with auto, nothing is sent", async () => {
    const asked: (string | undefined)[] = [];
    const r = rig(hold, [], { engine: engine("fast", asked), language: () => "es" });
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(r.svc.log.items()[0]?.language_forced).toBe(false);
    const auto = rig(hold, [], { engine: engine("best", asked), language: () => undefined });
    await until(() => auto.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(asked).toEqual(["es", undefined]);
    expect(auto.svc.log.items()[0]?.language_forced).toBeNull();
    // Two real-time runs of the fake helper: past bun's 5 s default on a slow Windows runner.
  }, 30_000);
});

describe("DC-A6 over the fake helper", () => {
  test("Mouse4 as the dictation key: a button-down and button-up runs a session", async () => {
    const r = rig(
      [
        [800, "Mouse4", true],
        [1600, "Mouse4", false],
      ],
      [],
      {},
      "Mouse4",
    );
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(r.svc.log.items()[0]).toMatchObject({ by: "user", text: "hello" });
    // The button is the binding's key: swallowed down and up, so it is not also a page back.
    expect(lines(r.tap)).toEqual([
      { key: "Mouse4", down: true, swallowed: true },
      { key: "Mouse4", down: false, swallowed: true },
    ]);
  });
});

describe("DC-A1 over the fake helper", () => {
  test("a push-to-talk hold is transcribed and sent to the fake inserter", async () => {
    const r = rig([
      [800, RC, true],
      [1600, RC, false],
    ]);
    await until(() => lines(r.inserted).length === 1, 10_000, "the insert");
    expect(lines(r.inserted)[0]).toMatchObject({
      type: "insert",
      text: "hello",
      method: "paste",
      send_key: "none",
      target: { app: "com.example.editor", field: "editable" },
    });
    await until(() => r.svc.log.items()[0]?.state === "inserted", 5000, "the receipt");
    const it = r.svc.log.items()[0];
    expect(it).toMatchObject({ by: "user", text: "hello", raw: "hello", engine: "fast" });
    expect(r.svc.status()).toMatchObject({ enabled: true, state: "idle", backend: "fake" });
  });

  test("a tap latches and a tap at 3 s ends one session of about 3 s", async () => {
    const r = rig([
      [0, RC, true],
      [120, RC, false],
      [3000, RC, true],
      [3100, RC, false],
    ]);
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    const items = r.svc.log.items();
    expect(items.length).toBe(1);
    expect(items[0]?.text).toBe("hello world");
    // The key-down to the tap, plus the ring before and the post-roll after.
    expect(items[0]?.seconds as number).toBeGreaterThan(3);
    expect(items[0]?.seconds as number).toBeLessThan(3.6);
    // A 3 s real-time run of the fake helper: close to bun's 5 s default on a Windows runner.
  }, 30_000);

  test("Right Command+C is a copy: nothing is kept, and C reaches the app", async () => {
    const r = rig([
      [800, RC, true],
      [840, "C", true],
      [880, "C", false],
      [920, RC, false],
    ]);
    await settle(r);
    expect(r.svc.log.events()).toEqual([]);
    expect(lines(r.inserted)).toEqual([]);
    expect(lines(r.tap).filter((k) => k.key === "C")).toEqual([
      { key: "C", down: true, swallowed: false },
      { key: "C", down: false, swallowed: false },
    ]);
    expect(r.svc.status().state).toBe("idle");
  });

  test("positive control: the same presses without C latch listening on", async () => {
    const r = rig([
      [800, RC, true],
      [920, RC, false],
    ]);
    await settle(r);
    expect(r.svc.status().state).toBe("listening");
  });

  test("a 1 s hold with C at 800 ms ends as cancelled with no text, and C passes through", async () => {
    const r = rig([
      [0, RC, true],
      [800, "C", true],
      [850, "C", false],
      [1000, RC, false],
    ]);
    await settle(r);
    expect(r.svc.log.items()).toMatchObject([{ state: "cancelled", text: null }]);
    expect(lines(r.inserted)).toEqual([]);
    expect(lines(r.tap)).toContainEqual({ key: "C", down: true, swallowed: false });
  });
});

describe("DC-L6: the vocabulary between the decode and the insert", () => {
  const hold: [number, string, boolean][] = [
    [800, RC, true],
    [1600, RC, false],
  ];

  test("the inserted text is the corrected one, and the log keeps the raw beside it", async () => {
    const r = rig(hold, [], {
      correct: async (raw) => raw.replace("hello", "Hallo"),
    });
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(lines(r.inserted)[0]).toMatchObject({ type: "insert", text: "Hallo" });
    expect(r.svc.log.items()[0]).toMatchObject({ raw: "hello", text: "Hallo" });
  });

  test("a vocabulary that cannot be read inserts the decoded text and says why", async () => {
    const logs: string[] = [];
    const r = rig(hold, [], {
      correct: async () => {
        throw new Error("vocabulary.yaml: permission denied");
      },
      onLog: (_level, msg) => logs.push(msg),
    });
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(lines(r.inserted)[0]).toMatchObject({ type: "insert", text: "hello" });
    expect(logs).toContain("dictation vocabulary not applied: vocabulary.yaml: permission denied");
  });
});

describe("the insert", () => {
  test("into a password field only the clipboard is written, and the log keeps no text (DC-N8)", async () => {
    const r = rig(
      [
        [800, RC, true],
        [1600, RC, false],
      ],
      ["--field", "secure"],
      // A learned rewrite that would change the text: a password gets what was heard.
      { correct: async (raw) => raw.replace("hello", "Hallo") },
    );
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the receipt");
    expect(lines(r.inserted)[0]).toMatchObject({ method: "clipboard", text: "hello" });
    expect(r.svc.log.items()[0]).toMatchObject({ target: { field: "secure" }, text: null });
    expect(r.svc.log.events().map((e) => e.type)).not.toContain("dictation.text");
    const onDisk = readFileSync(join(r.dir, "dictation", "events.jsonl"), "utf8");
    expect(onDisk).not.toContain("hello");
  });

  test("a target that lost focus fails the insert, and the log says so (--focus-change)", async () => {
    const r = rig(
      [
        [800, RC, true],
        [1600, RC, false],
      ],
      ["--focus-change"],
    );
    await until(() => r.svc.log.items()[0]?.state === "failed", 10_000, "the failure");
    expect(r.svc.log.items()[0]?.error).toBe("insert: focus-changed");
    expect(r.svc.log.items()[0]?.text).toBe("hello");
  });
});

describe("DC-T1: the scripted accessibility tree (--ax)", () => {
  const hold: [number, string, boolean][] = [
    [800, RC, true],
    [1600, RC, false],
  ];
  const NOTES = { app: "com.example.notes", pid: 7, window: "n1", field: "editable" };

  /** A rig whose tree is `lines`: `[ms, target]`, in the real helper's `<ms> {json}` form. */
  function treeRig(tree: [number, Record<string, unknown>][]): Rig {
    const t = tempDir("akou-dict-ax-");
    cleanups.push(t.cleanup);
    const ax = join(t.dir, "ax.txt");
    writeFileSync(ax, tree.map(([ms, o]) => `${ms} ${JSON.stringify(o)}`).join("\n"));
    return rig(hold, ["--ax", ax]);
  }

  test("the session's target is what had the keyboard at the key-down", async () => {
    const r = treeRig([[0, NOTES]]);
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the dictation");
    expect(r.svc.log.items()[0]).toMatchObject({ target: NOTES, text: "hello" });
    expect(lines(r.inserted)[0]).toMatchObject({ method: "paste", target: NOTES });
  });

  test("another window before the insert fails it focus-changed, and nothing is inserted", async () => {
    const r = treeRig([
      [0, NOTES],
      [1200, { ...NOTES, window: "n2" }],
    ]);
    await until(() => r.svc.log.items()[0]?.state === "failed", 10_000, "the failure");
    expect(r.svc.log.items()[0]).toMatchObject({
      target: NOTES,
      text: "hello",
      error: "insert: focus-changed",
    });
  });

  test("a field that stopped being editable fails not-editable", async () => {
    const r = treeRig([
      [0, NOTES],
      [1200, { ...NOTES, field: "not-editable" }],
    ]);
    await until(() => r.svc.log.items()[0]?.state === "failed", 10_000, "the failure");
    expect(r.svc.log.items()[0]?.error).toBe("insert: not-editable");
  });

  test("a password field at the key-down gets the clipboard only and no text in the log", async () => {
    const r = treeRig([[0, { ...NOTES, field: "secure" }]]);
    await until(() => r.svc.log.items()[0]?.state === "inserted", 10_000, "the receipt");
    expect(lines(r.inserted)[0]).toMatchObject({ method: "clipboard", text: "hello" });
    expect(r.svc.log.items()[0]).toMatchObject({ state: "inserted", text: null });
  });
});

describe("the helper's stdout and stderr are two pipes", () => {
  const TARGET = { app: "a", pid: 1, window: "w", field: "editable" as const };
  const packet = (n: number, fileSeconds = 0): Packet => ({
    ch: "mic",
    zeroFilled: false,
    captureNs: 0n,
    fileSeconds,
    samples: new Float32Array(n),
  });

  function session(text = "ok") {
    const t = tempDir("akou-dict-pipes-");
    cleanups.push(t.cleanup);
    const log = new DictationLog(t.dir);
    cleanups.push(() => log.close());
    const got: number[] = [];
    const sent: AppToHelper[] = [];
    const engine: DictationEngine = {
      name: "fast",
      decode: async (s): Promise<Decoded> => {
        got.push(s.length);
        return { text, words: [], language: null, model: "m", ms: 1, spans: 1 };
      },
    };
    const s = new DictationSession({
      log,
      engine: () => engine,
      send: (c) => sent.push(c),
      bindings: () => ({ hotkey: RC, draft: "", fixLast: "", pasteLast: "", activation: "hold" }),
      now: () => Date.now(),
    });
    return { s, got, sent, log };
  }

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("`session.ended` read before the last packets waits for the pipe to drain", async () => {
    const { s, got } = session();
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    expect(s.state).toBe("listening");
    // Packets still in the stdout pipe, read after the end but within the quiet window.
    await wait(AUDIO_DRAIN_MS / 2);
    s.onPacket(packet(320, 0.02));
    await wait(AUDIO_DRAIN_MS / 2);
    s.onPacket(packet(320, 0.04));
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([960]);
  });

  /** Waits for the decode and says how long it took from `t0`, ms. */
  const decodedIn = async (got: number[], t0: number): Promise<number> => {
    await until(() => got.length === 1, 2000, "the decode");
    return performance.now() - t0;
  };
  const started = (s: DictationSession, id = "1") =>
    s.onMessage({ type: "session.started", id, target: TARGET, capture_ns: "0" });
  const ended = (s: DictationSession, samples?: number, id = "1", reason: EndReason = "release") =>
    s.onMessage({
      type: "session.ended",
      id,
      reason,
      ...(samples === undefined ? {} : { samples }),
    });

  test("a counted end read after the last packet is transcribed at once", () => {
    const { s } = session();
    started(s);
    s.onPacket(packet(320, 0));
    s.onPacket(packet(320, 0.02));
    ended(s, 640);
    // No timer ran: the state moved on inside the call.
    expect(s.state).toBe("transcribing");
  });

  test("a counted end read before the last packets waits for them, and no longer", async () => {
    const { s, got } = session();
    started(s);
    s.onPacket(packet(320, 0));
    ended(s, 960);
    expect(s.state).toBe("listening");
    await wait(AUDIO_DRAIN_MS / 2);
    s.onPacket(packet(320, 0.02));
    expect(s.state).toBe("listening");
    await wait(AUDIO_DRAIN_MS / 2);
    s.onPacket(packet(320, 0.04));
    expect(s.state).toBe("transcribing");
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([960]);
  });

  test("a counted end with a packet missing falls back to the quiet window and keeps the rest", async () => {
    const { s, got } = session();
    started(s);
    s.onPacket(packet(320, 0));
    // The packet at 0.02 is lost; the last one still arrives.
    const t0 = performance.now();
    ended(s, 960);
    s.onPacket(packet(320, 0.04));
    expect(s.state).toBe("listening");
    expect(await decodedIn(got, t0)).toBeGreaterThanOrEqual(AUDIO_DRAIN_MS - 5);
    expect(got).toEqual([640]);
  });

  test("a stray packet of the last session never makes up the count of this one", async () => {
    const { s, got } = session();
    started(s, "2");
    // 320 samples left from a session that lost a packet, then this session's own 640.
    s.onPacket(packet(320, 1.5));
    s.onPacket(packet(320, 0));
    ended(s, 640, "2");
    expect(s.state).toBe("listening");
    s.onPacket(packet(320, 0.02));
    expect(s.state).toBe("transcribing");
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([960]);
  });

  test("a cancelled session's audio, read after the next one has ended, is not the next one's", async () => {
    // The app was busy: both sessions' lines are read before the rest of their packets.
    for (const early of [1, 0]) {
      const { s, got } = session();
      started(s);
      if (early) s.onPacket(packet(320, 0));
      ended(s, 960, "1", "cancel");
      started(s, "2");
      ended(s, 640, "2");
      for (let i = early; i < 3; i++) s.onPacket(packet(320, i * 0.02));
      expect([early, s.state]).toEqual([early, "listening"]);
      s.onPacket(packet(320, 0));
      expect([early, s.state]).toEqual([early, "listening"]);
      s.onPacket(packet(320, 0.02));
      expect([early, s.state]).toEqual([early, "transcribing"]);
      await until(() => got.length === 1, 2000, "the decode");
      expect(got).toEqual([640]);
    }
  });

  test("audio a cancelled session lost takes nothing from the next one", async () => {
    const { s, got } = session();
    started(s);
    s.onPacket(packet(320, 0));
    ended(s, 960, "1", "cancel");
    started(s, "2");
    // The first one's last packets never come.
    s.onPacket(packet(320, 0));
    s.onPacket(packet(320, 0.02));
    ended(s, 640, "2");
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([640]);
  });

  test("a session cut short by the next one's first packet takes nothing from it", async () => {
    const { s, got } = session();
    started(s);
    s.onPacket(packet(320, 0));
    ended(s, 960, "1", "cancel");
    // The first one's last packets never come, and the next one's audio is read before its lines.
    s.onPacket(packet(320, 0));
    s.onPacket(packet(320, 0.02));
    started(s, "2");
    ended(s, 640, "2");
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([640]);
  });

  test("a counted session whose audio all came before its `session.started` ends at once", async () => {
    const { s, got } = session();
    s.onPacket(packet(320, 0));
    s.onPacket(packet(320, 0.02));
    started(s);
    ended(s, 640);
    expect(s.state).toBe("transcribing");
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([640]);
  });

  test("a counted end of zero samples ends at once, and the next session is its own", async () => {
    const { s, got } = session();
    started(s);
    ended(s, 0);
    expect(s.state).not.toBe("listening");
    s.onPacket(packet(160, 0));
    started(s, "2");
    ended(s, 160, "2");
    await until(() => got.includes(160), 2000, "the second decode");
    expect(got.filter((n) => n > 0)).toEqual([160]);
  });

  test("a cancelled counted session waits for its audio, decodes nothing and keeps it all", async () => {
    const { s, got, log } = session();
    started(s);
    s.onPacket(packet(320, 0));
    ended(s, 640, "1", "cancel");
    expect(s.state).toBe("listening");
    s.onPacket(packet(320, 0.02));
    expect(s.state).toBe("idle");
    await s.settled();
    expect(got).toEqual([]);
    expect(log.items()[0]).toMatchObject({ state: "cancelled", seconds: 0.04 });
  });

  test("an end with no count, from an older helper, waits the quiet window", async () => {
    const { s, got } = session();
    started(s);
    s.onPacket(packet(320, 0));
    const t0 = performance.now();
    ended(s);
    expect(s.state).toBe("listening");
    expect(await decodedIn(got, t0)).toBeGreaterThanOrEqual(AUDIO_DRAIN_MS - 5);
    expect(got).toEqual([320]);
  });

  test("packets read before `session.started` are the session's first audio", async () => {
    const { s, got } = session();
    // stdout ran ahead of stderr: the ring is read before the line that opens the session.
    s.onPacket(packet(320, 0));
    s.onPacket(packet(320, 0.02));
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320, 0.04));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([960]);
  });

  test("a packet left from a transcribed session is never the next session's", async () => {
    const { s, got } = session();
    s.onPacket(packet(320, 1.5));
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(160, 0));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([160]);
  });

  test("a session that starts while the last one drains transcribes both", async () => {
    const { s, got } = session();
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    // Within the quiet window: the next session's line, then its first packet.
    s.onMessage({ type: "session.started", id: "2", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(160, 0));
    s.onMessage({ type: "session.ended", id: "2", reason: "release" });
    await until(() => got.length === 2, 2000, "both decodes");
    expect(got).toEqual([320, 160]);
  });

  test("the last session's decode settling never takes the state from the session listening", async () => {
    const t = tempDir("akou-dict-overlap-");
    cleanups.push(t.cleanup);
    const log = new DictationLog(t.dir);
    cleanups.push(() => log.close());
    const states: string[] = [];
    const sent: AppToHelper[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let decodes = 0;
    const s = new DictationSession({
      log,
      engine: () => ({
        name: "fast",
        decode: async (): Promise<Decoded> => {
          // The first decode waits until the test lets it go; the next ones answer at once.
          if (decodes++ === 0) await held;
          return { text: "ok", words: [], language: null, model: "m", ms: 1, spans: 1 };
        },
      }),
      send: (c) => sent.push(c),
      bindings: () => ({ hotkey: RC, draft: "", fixLast: "", pasteLast: "", activation: "hold" }),
      now: () => Date.now(),
      onState: (st) => states.push(st),
    });
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    // The next session starts while the first drains, and is still listening when its decode ends.
    s.onMessage({ type: "session.started", id: "2", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(160, 0));
    await until(() => decodes === 1, 2000, "the first decode to start");
    release();
    await until(() => sent.some((c) => c.type === "insert"), 2000, "the first insert");
    s.onMessage({ type: "inserted", id: "1", method: "paste", receipt_ms: 1 });
    expect(s.state).toBe("listening");
    // The second one ends: its decode and insert own the state now, then idle.
    s.onMessage({ type: "session.ended", id: "2", reason: "release" });
    await until(() => sent.filter((c) => c.type === "insert").length === 2, 2000, "the 2nd insert");
    expect(s.state).toBe("inserting");
    s.onMessage({ type: "inserted", id: "2", method: "paste", receipt_ms: 1 });
    expect(states).toEqual([
      "listening",
      "transcribing",
      "listening",
      "transcribing",
      "inserting",
      "idle",
    ]);
  });

  test("the next session's first packet, read while the last one drains, starts the next", async () => {
    const { s, got } = session();
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    // stdout ran ahead: the next session's audio from 0, before its line.
    s.onPacket(packet(160, 0));
    s.onMessage({ type: "session.started", id: "2", target: TARGET, capture_ns: "0" });
    s.onMessage({ type: "session.ended", id: "2", reason: "release" });
    await until(() => got.length === 2, 2000, "both decodes");
    expect(got).toEqual([320, 160]);
  });

  test("a session's whole audio read after its end is still its own", async () => {
    const { s, got } = session();
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    s.onPacket(packet(320, 0));
    s.onPacket(packet(320, 0.02));
    await until(() => got.length === 1, 2000, "the decode");
    expect(got).toEqual([640]);
  });

  test("an engine's notice reaches the pill's hook for that dictation, before its insert", async () => {
    const t = tempDir("akou-dict-notice-");
    cleanups.push(t.cleanup);
    const log = new DictationLog(t.dir);
    cleanups.push(() => log.close());
    const seen: string[] = [];
    const s = new DictationSession({
      log,
      engine: () => ({
        name: "best",
        decode: async () => ({
          text: "ok",
          words: [],
          language: null,
          model: "m",
          ms: 1,
          spans: 1,
          engine: "fast",
          fallback_from: "best",
          notice: "best failed, used fast",
        }),
      }),
      send: (c) => seen.push(`send ${c.type}`),
      bindings: () => ({ hotkey: RC, draft: "", fixLast: "", pasteLast: "", activation: "hold" }),
      now: () => Date.now(),
      onNotice: (id, notice) => seen.push(`notice ${id === log.items()[0]?.id} ${notice}`),
    });
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    await until(() => seen.includes("send insert"), 2000, "the insert");
    expect(seen).toEqual(["notice true best failed, used fast", "send insert"]);
  });

  test("an empty dictation is settled back to the helper at once (DC-A4)", async () => {
    const { s, sent, log } = session("");
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    await until(() => log.items()[0]?.state === "empty", 2000, "the empty dictation");
    expect(sent).toContainEqual({ type: "settled", id: "1" });
    expect(sent.some((c) => c.type === "insert")).toBe(false);
  });

  test("Secure Input on at the start makes the session a password field's (DC-N8)", async () => {
    const { s, sent, log } = session("secret");
    s.onMessage({ type: "secure_input", on: true });
    s.onMessage({ type: "session.started", id: "1", target: TARGET, capture_ns: "0" });
    s.onPacket(packet(320));
    s.onMessage({ type: "session.ended", id: "1", reason: "release" });
    await until(() => sent.some((c) => c.type === "insert"), 2000, "the insert");
    expect(sent.find((c) => c.type === "insert")).toMatchObject({ method: "clipboard" });
    expect(log.events().map((e) => e.type)).not.toContain("dictation.text");
  });

  test("[T4.39] the helper's mic.failed reaches the pill's hook and the log, and writes no dictation", () => {
    const t = tempDir("akou-dict-micfail-");
    cleanups.push(t.cleanup);
    const log = new DictationLog(t.dir);
    cleanups.push(() => log.close());
    const seen: string[] = [];
    const s = new DictationSession({
      log,
      engine: () => null,
      send: () => {},
      bindings: () => ({ hotkey: RC, draft: "", fixLast: "", pasteLast: "", activation: "hold" }),
      now: () => Date.now(),
      onMicFailed: () => seen.push("pill"),
      onLog: (level, msg) => seen.push(`${level} ${msg}`),
    });
    s.onMessage({ type: "mic.failed" });
    expect(seen).toEqual([
      "warn dictation: the microphone did not open for the dictation key",
      "pill",
    ]);
    expect(log.items()).toEqual([]);
    // Positive control: a plain warn from the helper is only logged, never the pill's.
    seen.length = 0;
    s.onMessage({ type: "warn", code: "mic-open", msg: "the microphone did not open in time" });
    expect(seen).toEqual(["warn dictation helper: mic-open: the microphone did not open in time"]);
  });
});

describe("the master switch", () => {
  function service() {
    const t = tempDir("akou-dict-switch-");
    cleanups.push(t.cleanup);
    const svc = new DictationService({
      configDir: t.dir,
      engine: () => null,
      now: () => Date.now(),
    });
    cleanups.push(() => svc.close());
    const argv = [process.execPath, FAKE_HELPER, "dictate"];
    const bindings = () =>
      ({ hotkey: RC, draft: "", fixLast: "", pasteLast: "", activation: "hold" }) as const;
    return { svc, start: () => svc.start(argv, bindings) };
  }

  test("off then on at once: the new helper waits for the old one to exit", async () => {
    const { svc, start } = service();
    start();
    await until(() => svc.status().state === "idle", 10_000, "the helper's ready");
    const stopped = svc.stop();
    start();
    // Two helpers would hold the key at once; the second is started only after the first exits.
    expect(svc.session()).toBeNull();
    await stopped;
    await until(() => svc.status().state === "idle", 10_000, "the new helper's ready");
  });

  test("off, on and off again at once leaves no helper running", async () => {
    const { svc, start } = service();
    start();
    await until(() => svc.status().state === "idle", 10_000, "the helper's ready");
    const first = svc.stop();
    start();
    await svc.stop();
    await first;
    await new Promise((r) => setTimeout(r, 200));
    expect(svc.session()).toBeNull();
  });
});
