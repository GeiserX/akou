/**
 * The `cloud` engine's Codex route (src/main/asr/codex-app-server.ts) against a fake `codex
 * app-server` (tests/fixtures/fake-codex-app-server.ts): no Codex, no account, no network. What it
 * sends (one process for many units, a fresh ephemeral thread per unit, akou's instructions in place
 * of Codex's, the lean config, the effort, the audio as a private file deleted after the turn), and
 * how each failure is told: no program, not signed in, a refused model, a usage limit, a program
 * that died (tried once more on a new one), no answer, a cancelled job.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLOUD_ENGINE,
  CloudEngine,
  type CloudSettings,
  CloudUnavailable,
  CODEX_NOT_ON_SERVER,
  cloudRefusal,
  cloudSpec,
} from "../src/main/asr/cloud.ts";
import { CODEX_AUDIO_MODEL, LEAN_CONFIG } from "../src/main/asr/codex-app-server.ts";
import type { CloudEngineSpec, FinalUnit } from "../src/main/asr/engine.ts";
import { ASR_RATE } from "../src/main/asr/engine.ts";
import { tempDir } from "./helpers.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-codex-app-server.ts");

let t: { dir: string; cleanup(): void };
let logFile: string;
const engines: CloudEngine[] = [];

beforeEach(() => {
  t = tempDir("akou-codex-");
  logFile = join(t.dir, "log.jsonl");
});

afterEach(async () => {
  for (const e of engines.splice(0)) await e.unload();
  t.cleanup();
});

// biome-ignore lint/suspicious/noExplicitAny: log lines are read field by field.
function lines(): any[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
}

function spec(mode = "ok", over: Partial<CloudEngineSpec> = {}): CloudEngineSpec {
  return {
    kind: "cloud",
    engine: "cloud",
    route: "codex",
    url: "",
    model: CODEX_AUDIO_MODEL,
    key: "",
    effort: "low",
    annotate: false,
    fallback: "local",
    codex: [process.execPath, FAKE, `--mode=${mode}`, `--log=${logFile}`],
    version: "9.9.9",
    ...over,
  };
}

function engine(s: CloudEngineSpec, o: ConstructorParameters<typeof CloudEngine>[1] = {}) {
  const e = new CloudEngine(s, { retryMs: 1, ...o });
  engines.push(e);
  return e;
}

function unit(over: Partial<FinalUnit> = {}): FinalUnit {
  return { samples: new Float32Array(ASR_RATE * 2).fill(0.1), lang: "es", glossary: [], ...over };
}

describe("the Codex route's requests", () => {
  test("one app-server for every unit, each a fresh ephemeral thread with akou's instructions", async () => {
    const logs: string[] = [];
    const e = engine(spec(), { log: (_l, m) => logs.push(m) });
    const a = await e.decode(unit({ glossary: ["akou"] }));
    const b = await e.decode(unit());
    expect([a.text, b.text]).toEqual(["Hola, mundo.", "Hola, mundo."]);
    expect(a.lang).toBe("es");
    const log = lines();
    // One process, introduced as akou, signed in once.
    expect(log.filter((l) => l.started)).toHaveLength(1);
    expect(log.find((l) => l.started).args).toContain("app-server");
    expect(log.find((l) => l.method === "initialize").params.clientInfo).toMatchObject({
      name: "akou",
      version: "9.9.9",
    });
    expect(log.filter((l) => l.method === "account/read")).toHaveLength(1);
    const starts = log.filter((l) => l.method === "thread/start").map((l) => l.params);
    expect(starts).toHaveLength(2);
    for (const p of starts) {
      expect(p).toMatchObject({
        model: CODEX_AUDIO_MODEL,
        ephemeral: true,
        sandbox: "read-only",
        approvalPolicy: "never",
        config: LEAN_CONFIG,
      });
      // akou's instructions replace Codex's own system prompt.
      expect(p.baseInstructions).toContain("You transcribe audio.");
      expect(p.developerInstructions).toBeUndefined();
    }
    expect(starts[0].baseInstructions).toContain("akou");
    const turns = log.filter((l) => l.method === "turn/start");
    expect(turns.map((l) => l.params.effort)).toEqual(["low", "low"]);
    expect(turns[0].params.input[0].type).toBe("localAudio");
    // The WAV was there during the turn (44-byte header + 2 s of 16-bit samples) and is gone after.
    expect(turns.map((l) => l.audio)).toEqual([44 + ASR_RATE * 2 * 2, 44 + ASR_RATE * 2 * 2]);
    expect(existsSync(turns[0].params.input[0].path)).toBe(false);
    expect(logs.join("\n")).toContain("6800 input tokens (4600 cached), 20 output");
  });

  test("a job's annotate switch reaches the kept engine without a new app-server", async () => {
    const e = engine(spec());
    expect((await e.decode(unit())).text).toBe("Hola, mundo.");
    e.use(spec("ok", { annotate: true }));
    expect((await e.decode(unit())).text).toBe("Hola, mundo. [laughs]");
    expect(lines().filter((l) => l.started)).toHaveLength(1);
  });

  test("the effort setting is the turn's effort", async () => {
    await engine(spec("ok", { effort: "medium" })).decode(unit());
    expect(lines().find((l) => l.method === "turn/start").params.effort).toBe("medium");
  });
});

describe("the Codex route's failures", () => {
  test("no Codex program: cloud_unavailable saying to install it, never retried", async () => {
    for (const codex of [[], [join(t.dir, "no-such-codex")]]) {
      const err = (await engine(spec("ok", { codex }))
        .decode(unit())
        .catch((x) => x)) as Error;
      expect(err).toBeInstanceOf(CloudUnavailable);
      expect(err).toMatchObject({ code: "cloud_unavailable", fatal: true });
      expect(err.message).toContain("Codex is not installed");
    }
  });

  test("a Codex that is not signed in: one start, the message says codex login", async () => {
    const err = (await engine(spec("signed-out"))
      .decode(unit())
      .catch((x) => x)) as Error;
    expect(err).toBeInstanceOf(CloudUnavailable);
    expect(err.message).toContain("not signed in");
    expect(err.message).toContain("codex login");
    expect(lines().filter((l) => l.started)).toHaveLength(1);
    // Positive control: signed in, the same engine settings answer.
    expect((await engine(spec("ok")).decode(unit())).text).toBe("Hola, mundo.");
  });

  test("a refused model and a usage limit end the pass at once, with Codex's words", async () => {
    const model = (await engine(spec("bad-model"))
      .decode(unit())
      .catch((x) => x)) as Error;
    expect(model).toBeInstanceOf(CloudUnavailable);
    expect(model.message).toContain(`refused the model ${CODEX_AUDIO_MODEL}`);
    const limit = (await engine(spec("limit"))
      .decode(unit())
      .catch((x) => x)) as Error;
    expect(limit).toBeInstanceOf(CloudUnavailable);
    expect(limit.message).toContain("usage limit");
    expect(lines().filter((l) => l.method === "turn/start")).toHaveLength(1);
  });

  test("an app-server that dies under a turn is replaced once, and the second answer stands", async () => {
    const h = await engine(spec("die-once")).decode(unit());
    expect(h.text).toBe("Hola, mundo.");
    expect(lines().filter((l) => l.started)).toHaveLength(2);
  });

  test("no answer in time is tried once more, then cloud_unavailable", async () => {
    const err = (await engine(spec("silent"), { timeoutMs: 100 })
      .decode(unit({ samples: new Float32Array(160) }))
      .catch((x) => x)) as Error;
    expect(err).toBeInstanceOf(CloudUnavailable);
    expect(err.message).toContain("no answer within");
    expect(lines().filter((l) => l.method === "turn/start")).toHaveLength(2);
  });

  test("a blank answer is a failure, not an empty transcript", async () => {
    const err = await engine(spec("blank"))
      .decode(unit())
      .catch((x) => x);
    expect(err).toBeInstanceOf(CloudUnavailable);
  });

  test("a job cancelled while Codex starts sends no audio, and ends as cancelled", async () => {
    const stop = new AbortController();
    const e = engine(spec("slow-start"), { signal: () => stop.signal });
    const p = e.decode(unit()).catch((x) => x);
    // clock: cancels inside the fake's one-second start.
    await new Promise((r) => setTimeout(r, 300));
    stop.abort();
    expect(await p).toMatchObject({ code: "cancelled", fatal: true });
    expect(lines().filter((l) => l.method === "turn/start")).toHaveLength(0);
    // Positive control: not cancelled, the same slow start answers.
    expect((await engine(spec("slow-start")).decode(unit())).text).toBe("Hola, mundo.");
  });

  test("the program's pid is reported as it starts and as it ends, for the Worker's host", async () => {
    const seen: [number, boolean][] = [];
    const e = engine(spec(), { onChild: (pid, alive) => seen.push([pid, alive]) });
    await e.decode(unit());
    expect(seen).toHaveLength(1);
    const [pid, alive] = seen[0] as [number, boolean];
    expect(alive).toBe(true);
    expect(lines().find((l) => l.started).started).toBe(pid);
    await e.unload();
    // clock: lets the killed program's exit reach the engine.
    for (let i = 0; i < 50 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(seen[1]).toEqual([pid, false]);
  });

  test("a cancelled job ends the turn as cancelled, never as a failure to fall back from", async () => {
    const stop = new AbortController();
    const e = engine(spec("silent"), { signal: () => stop.signal });
    const p = e.decode(unit()).catch((x) => x);
    // clock: lets the turn start before the job is cancelled.
    await new Promise((r) => setTimeout(r, 500));
    stop.abort();
    expect(await p).toMatchObject({ code: "cancelled", fatal: true });
  });
});

describe("the route settings", () => {
  const base: CloudSettings = {
    "asr.cloud.route": "codex",
    "asr.cloud.effort": "low",
    "asr.cloud.url": "",
    "asr.cloud.model": "",
    "asr.cloud.apiKey": "",
    "asr.cloud.annotate": false,
    "asr.cloud.fallback": "local",
  };

  test("the Codex route needs no URL, model or key, and asks gpt-6.3-astra by default", () => {
    expect(cloudRefusal(base)).toBeNull();
    expect(cloudSpec(base, { codex: ["/x/codex"] })).toMatchObject({
      route: "codex",
      model: CODEX_AUDIO_MODEL,
      effort: "low",
      key: "",
      codex: ["/x/codex"],
    });
    expect(cloudSpec({ ...base, "asr.cloud.model": "other-audio" })?.model).toBe("other-audio");
    // Found no Codex: the spec still runs, and each unit says it is missing.
    expect(cloudSpec(base, { codex: null })?.codex).toEqual([]);
    // Not known yet: the spec names none, so the engine looks it up in the job's Worker.
    expect(cloudSpec(base)).not.toHaveProperty("codex");
    expect(CLOUD_ENGINE).toBe("cloud");
  });

  test("a server never takes the Codex route: OpenAI allows it for local apps only", () => {
    expect(cloudRefusal(base, { server: true })).toBe(CODEX_NOT_ON_SERVER);
    expect(cloudSpec(base, { server: true })).toBeNull();
    // Positive control: the API route on a server runs once its three values are set.
    const api = {
      ...base,
      "asr.cloud.route": "api",
      "asr.cloud.url": "https://api.example/v1",
      "asr.cloud.model": "m",
      "asr.cloud.apiKey": "sk-x",
    };
    expect(cloudRefusal(api, { server: true })).toBeNull();
    expect(cloudSpec(api, { server: true })).toMatchObject({ route: "api", key: "sk-x" });
    expect(cloudRefusal({ ...api, "asr.cloud.apiKey": "" }, { server: true })).toContain(
      "asr.cloud.apiKey",
    );
  });
});
