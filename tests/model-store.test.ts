/**
 * Server mode's models on demand (docs/ux/SERVER.md section 12), below the API: which model a job
 * runs (SV-S1), the download a missing model starts and its limits (SV-M1, SV-M2), its retries
 * (SV-M3), the last-used ledger (SV-M4) and the sweep that deletes unused models (SV-M5). The
 * files come from a loopback registry; the clock is injected.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLOUD_ENGINE, cloudRequires } from "../src/main/asr/cloud.ts";
import { QWEN_ASR } from "../src/main/asr/llama-catalog.ts";
import { MODELS, type ModelSpecEntry, NEMOTRON, RECOGNIZER } from "../src/main/asr/models.ts";
import { SETTINGS } from "../src/main/config/schema.ts";
import {
  type AutoContext,
  autoChoice,
  DAY_MS,
  isRecognizer,
  ModelRefused,
  ModelStore,
  type ModelStoreOptions,
  resolveModel,
  USAGE_FILE,
} from "../src/main/server/model-store.ts";
import { PRESETS } from "../src/main/server/presets.ts";
import { until } from "./capture-helpers.ts";
import { type ModelRegistry, modelRegistry } from "./fixtures/model-registry.ts";
import { tempDir } from "./helpers.ts";

const B = "test-recognizer-b";
const T = Date.UTC(2026, 8, 1, 12, 0, 0);

let reg: ModelRegistry;
let catalog: ModelSpecEntry[];

beforeAll(() => {
  reg = modelRegistry();
  catalog = [
    reg.entry(RECOGNIZER, ["a.onnx"]),
    reg.entry(B, ["b.onnx"]),
    reg.entry("silero-vad", ["vad.onnx"]),
    reg.entry(NEMOTRON, ["diar.onnx"]),
  ];
});

afterAll(() => reg.stop());

function entry(id: string): ModelSpecEntry {
  return catalog.find((m) => m.id === id) as ModelSpecEntry;
}

interface Rig {
  store: ModelStore;
  dir: string;
  logs: string[];
  clock: { t: number };
  settings: { autoDownload: boolean; maxGb: number; unusedDays: number; free: number };
  cleanup(): void;
}

function rig(o: Partial<ModelStoreOptions> & { installed?: string[] } = {}): Rig {
  const t = tempDir("akou-models-");
  const dir = join(t.dir, "models");
  mkdirSync(dir, { recursive: true });
  for (const id of o.installed ?? [RECOGNIZER, "silero-vad", NEMOTRON]) reg.install(dir, entry(id));
  const logs: string[] = [];
  const clock = { t: T };
  const settings = { autoDownload: true, maxGb: 40, unusedDays: 30, free: 1e12 };
  const store = new ModelStore({
    dir: () => dir,
    machine: () => catalog,
    catalog: () => catalog,
    autoDownload: () => settings.autoDownload,
    maxGb: () => settings.maxGb,
    unusedDays: () => settings.unusedDays,
    freeBytes: () => settings.free,
    now: () => clock.t,
    retryMs: [5, 5, 5],
    log: (_level, msg) => logs.push(msg),
    ...o,
  });
  return {
    store,
    dir,
    logs,
    clock,
    settings,
    cleanup: () => {
      store.close();
      t.cleanup();
    },
  };
}

function refusal(fn: () => unknown): ModelRefused {
  try {
    fn();
  } catch (err) {
    if (err instanceof ModelRefused) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("[SV-S1] which model a job runs: request, then server default, then hardware", () => {
  const o = (defaultModel: string) => ({ catalog, defaultModel });

  test("the request's model wins, then its preset, then server.default_model, then auto's fast", () => {
    expect(resolveModel({ model: B, preset: "auto" }, o(RECOGNIZER))).toEqual({
      model: B,
      preset: "custom",
      source: "request",
    });
    expect(resolveModel({ preset: "fast" }, o(B))).toEqual({
      model: RECOGNIZER,
      preset: "fast",
      source: "request",
    });
    expect(resolveModel({ preset: "auto" }, o(B))).toEqual({
      model: B,
      preset: "custom",
      source: "server_default",
    });
    expect(resolveModel({ preset: "auto" }, o("fast"))).toEqual({
      model: RECOGNIZER,
      preset: "fast",
      source: "server_default",
    });
    expect(resolveModel({}, o("auto"))).toEqual({
      model: RECOGNIZER,
      preset: "fast",
      source: "hardware",
    });
    // `auto` in the model field is no opinion too.
    expect(resolveModel({ model: "auto" }, o(B)).source).toBe("server_default");
  });

  test("an unknown model is 422 unknown_model naming the field; an unbuilt preset keeps 409", () => {
    const unknown = refusal(() => resolveModel({ model: "nope" }, o("auto")));
    expect([unknown.status, unknown.code, unknown.details.field]).toEqual([
      422,
      "unknown_model",
      "model",
    ]);
    const unbuilt = refusal(() => resolveModel({ model: "lite" }, o("auto")));
    expect([unbuilt.status, unbuilt.code]).toEqual([409, "preset_unavailable"]);
    // An engine this catalog does not have is unknown, whichever preset lists it elsewhere.
    const engine = refusal(() => resolveModel({ model: "canary-1b-v2" }, o("auto")));
    expect([engine.status, engine.code]).toEqual([422, "unknown_model"]);
    // best is built (akou-5an.93): it names Qwen, whatever the catalog holds.
    expect(resolveModel({ model: "best" }, o("auto"))).toEqual({
      model: "qwen3-asr-1.7b",
      preset: "best",
      source: "request",
    });
    // A helper model is in the catalog but is no recognizer.
    expect(refusal(() => resolveModel({ model: "silero-vad" }, o("auto"))).code).toBe(
      "unknown_model",
    );
  });

  test("cloud is never a default: refused as server.default_model even when it is switched on", () => {
    const on = { catalog, cloud: () => null };
    const r = refusal(() => resolveModel({ preset: "auto" }, { ...on, defaultModel: "cloud" }));
    expect([r.status, r.code, r.details.setting]).toEqual([
      409,
      "preset_unavailable",
      "server.default_model",
    ]);
    expect(refusal(() => resolveModel({}, { ...on, defaultModel: "cloud" })).message).toContain(
      "never a default",
    );
    // Positive control: a job that names it runs it.
    expect(resolveModel({ preset: "cloud" }, { ...on, defaultModel: "auto" })).toEqual({
      model: CLOUD_ENGINE,
      preset: "cloud",
      source: "request",
    });
    // The settings refuse it too, so it cannot be saved.
    expect(SETTINGS["server.default_model"].check?.("cloud")).toContain("never a default");
    expect(SETTINGS["server.dictation_engine"].check?.("cloud")).toContain("never a default");
    expect(SETTINGS["server.dictation_engine"].check?.("best")).toBeNull();
  });

  test("a server default this version does not know is the server's problem: 409, never 422", () => {
    const r = refusal(() => resolveModel({ preset: "auto" }, o("gone-model")));
    expect([r.status, r.code, r.details.setting]).toEqual([
      409,
      "preset_unavailable",
      "server.default_model",
    ]);
  });

  test("the OpenAI door: a name akou does not know (whisper-1) is no opinion", () => {
    const lenient = { catalog, defaultModel: B, unknownIsAuto: true };
    expect(resolveModel({ model: "whisper-1" }, lenient)).toMatchObject({
      model: B,
      source: "server_default",
    });
    expect(resolveModel({ model: RECOGNIZER }, lenient)).toMatchObject({
      model: RECOGNIZER,
      preset: "fast",
      source: "request",
    });
    // Positive control: the jobs route refuses the same name.
    expect(refusal(() => resolveModel({ model: "whisper-1" }, o(B))).code).toBe("unknown_model");
  });
});

describe("[SV-R1] the preset table names engines the catalog has", () => {
  test("every engine of a built preset is a catalog model, and the first is a recognizer", () => {
    const built = PRESETS.filter((p) => p.built);
    expect(built.map((p) => p.name)).toEqual(["fast", "best", "fusion", "cloud"]);
    // The cloud preset runs a model of its owner's provider, never one of the catalog: no file
    // to download, so none of its engine ids may be a catalog id either.
    const cloud = built.find((p) => p.name === "cloud") as (typeof built)[number];
    expect(cloud.engines).toEqual(["cloud"]);
    expect(MODELS.some((m) => m.id === "cloud")).toBe(false);
    for (const p of built.filter((x) => x.name !== "cloud")) {
      expect(p.engines.length).toBeGreaterThan(0);
      for (const id of p.engines)
        expect(`${p.name}: ${id} ${MODELS.some((m) => m.id === id)}`).toBe(`${p.name}: ${id} true`);
      const first = MODELS.find((m) => m.id === p.engines[0]) as ModelSpecEntry;
      expect(`${p.name} runs a recognizer: ${isRecognizer(first)}`).toBe(
        `${p.name} runs a recognizer: true`,
      );
    }
  });
});

describe("[SV-R2] what auto runs: the desktop's final-pass rule over what is on disk", () => {
  const BUILD = "llama-server-test-build";
  const ctx = (
    here: string[],
    machine: { gpu: boolean; memoryGb: number },
    o: { runtime?: string | null; qwen?: boolean } = {},
  ): AutoContext => ({
    present: (id) => here.includes(id),
    catalog: [RECOGNIZER, "silero-vad", ...(o.qwen === false ? [] : [QWEN_ASR, BUILD])],
    runtime: o.runtime === undefined ? BUILD : o.runtime,
    machine,
  });
  const GPU = { gpu: true, memoryGb: 32 };
  const CPU = { gpu: false, memoryGb: 64 };

  test("Qwen with its llama-server on disk runs best, on any machine, even beside Parakeet", () => {
    for (const m of [GPU, CPU, { gpu: true, memoryGb: 8 }])
      expect(autoChoice(ctx([QWEN_ASR, BUILD, RECOGNIZER], m))).toEqual({
        model: QWEN_ASR,
        preset: "best",
        reason: "Qwen3-ASR is downloaded here.",
      });
    // An own llama-server (`asr.llamaServer`, an image's): Qwen's files are all it needs.
    expect(autoChoice(ctx([QWEN_ASR], CPU, { runtime: null })).preset).toBe("best");
  });

  test("Parakeet on disk and Qwen not: fast, even on a GPU; Qwen without its build is not here", () => {
    expect(autoChoice(ctx([RECOGNIZER], GPU))).toEqual({
      model: RECOGNIZER,
      preset: "fast",
      reason: "Parakeet is downloaded here and Qwen3-ASR is not.",
    });
    expect(autoChoice(ctx([RECOGNIZER, QWEN_ASR], GPU)).preset).toBe("fast");
  });

  test("nothing on disk: best on a GPU with the memory, fast on a CPU or a small GPU box", () => {
    expect(autoChoice(ctx([], GPU))).toMatchObject({ model: QWEN_ASR, preset: "best" });
    expect(autoChoice(ctx([], GPU)).reason).toContain("has a GPU");
    expect(autoChoice(ctx([], CPU))).toMatchObject({
      model: RECOGNIZER,
      preset: "fast",
      reason: "No speech model is downloaded yet, and this server has no GPU for Qwen3-ASR.",
    });
    expect(autoChoice(ctx([], { gpu: true, memoryGb: 7.6 })).reason).toBe(
      "No speech model is downloaded yet, and this server has 8 GB of memory; Qwen3-ASR needs 16 GB.",
    );
  });

  test("a catalog with no Qwen for this server is fast, whatever the machine", () => {
    expect(autoChoice(ctx([], GPU, { qwen: false }))).toEqual({
      model: RECOGNIZER,
      preset: "fast",
      reason: "This version has no Qwen3-ASR for this server.",
    });
  });

  test("resolveModel takes auto's choice last, after the request and server.default_model", () => {
    const best = () => ({ model: QWEN_ASR, preset: "best" });
    expect(resolveModel({ preset: "auto" }, { catalog, defaultModel: "auto", auto: best })).toEqual(
      { model: QWEN_ASR, preset: "best", source: "hardware" },
    );
    expect(
      resolveModel({ preset: "auto" }, { catalog, defaultModel: B, auto: best }),
    ).toMatchObject({ model: B, source: "server_default" });
    expect(
      resolveModel({ preset: "fast" }, { catalog, defaultModel: "auto", auto: best }),
    ).toMatchObject({ model: RECOGNIZER, source: "request" });
  });
});

describe("[SV-M1] a missing model is fetched once, whoever waits on it", () => {
  test("needs() adds what the recognizer runs on (the llama-server build), and only for it", () => {
    const withRuntime = [...catalog, reg.entry("runtime-x", ["rt.tar.gz"])];
    const r = rig({
      catalog: () => withRuntime,
      requires: (id) => (id === B ? ["runtime-x"] : []),
    });
    try {
      expect(r.store.needs(B)).toEqual([B, "runtime-x", "silero-vad", NEMOTRON]);
      // The runtime is fetched with the model: both are missing until downloaded.
      expect(r.store.missing(r.store.needs(B))).toEqual([B, "runtime-x"]);
      expect(r.store.needs(RECOGNIZER)).not.toContain("runtime-x");
    } finally {
      r.cleanup();
    }
  });

  test("a cloud job needs the recognizer its local fallback runs, and none with fallback error", () => {
    for (const [fallback, want] of [
      ["local", true],
      ["error", false],
    ] as const) {
      const r = rig({
        requires: (id) =>
          id === CLOUD_ENGINE ? cloudRequires({ "asr.cloud.fallback": fallback }) : [],
      });
      try {
        const needs = r.store.needs(CLOUD_ENGINE, { diarize: false });
        expect({ fallback, parakeet: needs.includes(RECOGNIZER) }).toEqual({
          fallback,
          parakeet: want,
        });
        // The VAD is needed either way: the job pass cuts the audio on this machine.
        expect(needs).toContain("silero-vad");
        expect(needs).not.toContain(CLOUD_ENGINE);
      } finally {
        r.cleanup();
      }
    }
  });

  test("a cloud job already queued or running holds its fallback's recognizer whatever the setting says now", () => {
    // As the app's hook: live settings for a new job, the fallback a Worker may still run when held.
    const fallback: "local" | "error" = "error";
    const r = rig({
      requires: (id, held) =>
        id === CLOUD_ENGINE
          ? cloudRequires({ "asr.cloud.fallback": held ? "local" : fallback })
          : [],
    });
    try {
      expect(r.store.needs(CLOUD_ENGINE, { diarize: false }, true)).toContain(RECOGNIZER);
      // Positive control: a new job under fallback error needs no recognizer here.
      expect(r.store.needs(CLOUD_ENGINE, { diarize: false })).not.toContain(RECOGNIZER);
    } finally {
      r.cleanup();
    }
  });

  test("[akou-chp.15] the word-time aligner is an extra: never needed, fetched only under auto_download", async () => {
    const withAligner = [...catalog, reg.entry("aligner-x", ["al.gguf"])];
    const r = rig({
      catalog: () => withAligner,
      extras: (id) => (id === B ? ["aligner-x"] : []),
      installed: [RECOGNIZER, B, "silero-vad", NEMOTRON],
    });
    try {
      expect(r.store.needs(B)).not.toContain("aligner-x");
      expect(r.store.extras(B)).toEqual(["aligner-x"]);
      expect(r.store.extras(RECOGNIZER)).toEqual([]);
      // auto_download off: a job on B is admitted, and the aligner is not fetched for it.
      r.settings.autoDownload = false;
      expect(() => r.store.admit(r.store.needs(B))).not.toThrow();
      r.store.fetchExtras(B);
      expect(r.store.downloading()).toEqual([]);
      // Positive control: were it required, the same job would be refused.
      expect(() => r.store.admit([...r.store.needs(B), "aligner-x"])).toThrow(
        "server.auto_download is off",
      );
      // auto_download on: fetched in the background.
      r.settings.autoDownload = true;
      r.store.fetchExtras(B);
      await until(async () => r.store.state("aligner-x") === "ready", 5000, "the aligner");
    } finally {
      r.cleanup();
    }
  });

  test("needs() is the recognizer with the helpers, never the other recognizer", () => {
    const r = rig();
    try {
      expect(r.store.needs(B).sort()).toEqual([B, NEMOTRON, "silero-vad"].sort());
      expect(r.store.missing(r.store.needs(B))).toEqual([B]);
      expect(r.store.missing(r.store.needs(RECOGNIZER))).toEqual([]);
    } finally {
      r.cleanup();
    }
  });

  test("two fetches of one model make one download; progress grows; the end is announced once", async () => {
    const r = rig();
    const release = reg.hold("b.onnx", 1024);
    const before = reg.hits.get("b.onnx") ?? 0;
    const ends: unknown[] = [];
    r.store.onEnd((e) => ends.push(e));
    try {
      r.store.fetch([B]);
      r.store.fetch([B, RECOGNIZER]);
      await until(async () => (r.store.waiting([B])?.bytes ?? 0) >= 1024, 5000, "first bytes");
      expect(r.store.waiting([B])).toEqual({ model: B, bytes: 1024, total: 4096 });
      expect(r.store.downloading()).toEqual([B]);
      release();
      await until(async () => ends.length === 1, 5000, "download end");
      expect(ends).toEqual([{ model: B, ok: true }]);
      expect(r.store.waiting([B])).toBeNull();
      expect(r.store.missing([B])).toEqual([]);
      expect((reg.hits.get("b.onnx") ?? 0) - before).toBe(1);
      // A finished download counts as a use (SV-M4).
      expect(r.store.ledger()[B]).toBe(T);
    } finally {
      release();
      r.cleanup();
    }
  });

  test("[DK-E2] Cancel stops the download, keeps the partial file for the next pull, and says so once", async () => {
    const r = rig();
    const release = reg.hold("b.onnx", 1024);
    const ends: unknown[] = [];
    r.store.onEnd((e) => ends.push(e));
    try {
      expect(r.store.cancel(B, "admin")).toBe(false);
      r.store.fetch([B]);
      await until(async () => (r.store.waiting([B])?.bytes ?? 0) >= 1024, 5000, "first bytes");
      expect(r.store.cancel(B, "admin")).toBe(true);
      expect(r.store.state(B)).toBe("missing");
      expect(r.store.downloading()).toEqual([]);
      expect(ends).toEqual([{ model: B, ok: false, error: "the download was cancelled" }]);
      expect(r.logs).toContain(`model.download ${B} cancelled key admin`);
      // The partial file stays, so the next pull resumes from it.
      expect(existsSync(join(r.dir, B, "b.onnx.part"))).toBe(true);
      // The aborted try ends quietly, even once the registry would send the rest: no file, no
      // retry, no second end.
      release();
      await Bun.sleep(100);
      expect(ends).toHaveLength(1);
      expect(r.store.state(B)).toBe("missing");
      r.store.fetch([B]);
      await until(async () => r.store.state(B) === "ready", 5000, "the second pull");
    } finally {
      release();
      r.cleanup();
    }
  });

  test("with server.auto_download off a missing model is refused with the pull line", () => {
    const r = rig();
    try {
      r.settings.autoDownload = false;
      const e = refusal(() => r.store.admit([B]));
      expect([e.status, e.code, e.details.model, e.details.run]).toEqual([
        409,
        "preset_unavailable",
        B,
        `akou models pull ${B}`,
      ]);
      // Present models need no download, so nothing refuses them.
      r.store.admit(r.store.needs(RECOGNIZER));
    } finally {
      r.cleanup();
    }
  });
});

describe("[SV-M2] on-demand downloads stop at the size cap and at low free space", () => {
  test("over server.models_max_gb: 409 reason models_max_gb, nothing fetched; raising the cap admits it", () => {
    const r = rig();
    const before = reg.hits.get("b.onnx") ?? 0;
    try {
      // Three 4096-byte models are on disk; B needs 4096 more.
      r.settings.maxGb = (3 * 4096 + 4096 - 1) / 1e9;
      const e = refusal(() => r.store.admit([B]));
      expect([e.status, e.code, e.details.reason, e.details.model, e.details.bytes]).toEqual([
        409,
        "preset_unavailable",
        "models_max_gb",
        B,
        4096,
      ]);
      expect(reg.hits.get("b.onnx") ?? 0).toBe(before);
      r.settings.maxGb = (3 * 4096 + 4096) / 1e9;
      r.store.admit([B]);
      r.settings.maxGb = 0;
      r.store.admit([B]);
    } finally {
      r.cleanup();
    }
  });

  test("too little free space for the download plus 1 GB: 409 reason disk_full", () => {
    const r = rig();
    try {
      r.settings.maxGb = 0;
      r.settings.free = 1e9 + 4095;
      const e = refusal(() => r.store.admit([B]));
      expect([e.code, e.details.reason, e.details.bytes]).toEqual([
        "preset_unavailable",
        "disk_full",
        4096,
      ]);
      r.settings.free = 1e9 + 4096;
      r.store.admit([B]);
    } finally {
      r.cleanup();
    }
  });

  test("[SV-M2] a partial file left by a stopped download counts as had: the resume needs only the rest", () => {
    const r = rig();
    try {
      // B is 4096 bytes and 3000 of them wait in its partial file.
      mkdirSync(join(r.dir, B), { recursive: true });
      writeFileSync(join(r.dir, B, "b.onnx.part"), new Uint8Array(3000));
      r.settings.maxGb = 0;
      r.settings.free = 1e9 + 1095;
      const e = refusal(() => r.store.admit([B]));
      expect([e.details.reason, e.details.bytes]).toEqual(["disk_full", 1096]);
      r.settings.free = 1e9 + 1096;
      r.store.admit([B]);
      expect(r.store.waiting([B])).toEqual({ model: B, bytes: 3000, total: 4096 });
      // The cap counts the partial bytes once: on disk, not again as still to come.
      r.settings.free = 1e12;
      r.settings.maxGb = (3 * 4096 + 4096 - 1) / 1e9;
      expect(refusal(() => r.store.admit([B])).details.reason).toBe("models_max_gb");
      r.settings.maxGb = (3 * 4096 + 4096) / 1e9;
      r.store.admit([B]);
      // A partial file larger than the file is fetched whole, so it counts for nothing.
      writeFileSync(join(r.dir, B, "b.onnx.part"), new Uint8Array(5000));
      r.settings.maxGb = 0;
      r.settings.free = 1e9 + 4095;
      expect(refusal(() => r.store.admit([B])).details.bytes).toBe(4096);
    } finally {
      r.cleanup();
    }
  });
});

describe("[SV-M3] a failed download is retried, then fails for good", () => {
  test("a registry answering 500 every time: four tries, then one failed end naming the model and cause", async () => {
    const r = rig();
    const before = reg.hits.get("b.onnx") ?? 0;
    reg.failNext("b.onnx", Number.POSITIVE_INFINITY);
    const ends: { model: string; ok: boolean; error?: string }[] = [];
    r.store.onEnd((e) => ends.push(e));
    try {
      r.store.fetch([B]);
      await until(async () => ends.length === 1, 5000, "download failed");
      expect(ends[0]).toMatchObject({ model: B, ok: false });
      expect(ends[0]?.error).toContain("HTTP 500");
      expect((reg.hits.get("b.onnx") ?? 0) - before).toBe(4);
      expect(r.store.downloading()).toEqual([]);
      // A later fetch starts afresh.
      reg.failNext("b.onnx", 0);
      r.store.fetch([B]);
      await until(async () => ends.length === 2, 5000, "second download");
      expect(ends[1]).toEqual({ model: B, ok: true });
    } finally {
      reg.failNext("b.onnx", 0);
      r.cleanup();
    }
  });

  test("[SV-M3] a download that gives up keeps its reason on the model's row until the next pull; a Cancel leaves none", async () => {
    const r = rig();
    const held = { defaults: new Set<string>(), inUse: new Set<string>() };
    const row = () => r.store.list(held, () => null).find((m) => m.id === B);
    reg.failNext("b.onnx", Number.POSITIVE_INFINITY);
    const ends: { ok: boolean }[] = [];
    r.store.onEnd((e) => ends.push(e));
    try {
      // Positive control: a model never fetched carries no reason.
      expect(row()).not.toHaveProperty("error");
      r.store.pull(B);
      await until(async () => ends.length === 1, 5000, "download failed");
      expect(row()?.state).toBe("missing");
      expect(row()?.error).toContain("HTTP 500");
      // A new pull clears it while it runs, and a success leaves none.
      const release = reg.hold("b.onnx", 1024);
      reg.failNext("b.onnx", 0);
      r.store.pull(B);
      expect(row()?.state).toBe("downloading");
      expect(row()).not.toHaveProperty("error");
      // A Cancel is on purpose: no failure to show.
      expect(r.store.cancel(B, "admin")).toBe(true);
      release();
      expect(row()?.state).toBe("missing");
      expect(row()).not.toHaveProperty("error");
      r.store.pull(B);
      await until(async () => r.store.state(B) === "ready", 5000, "the last pull");
      expect(row()).not.toHaveProperty("error");
    } finally {
      reg.failNext("b.onnx", 0);
      r.cleanup();
    }
  });

  test("[SV-M3] a model made ready by another door, then deleted or evicted, shows no old reason", async () => {
    const r = rig();
    const held = { defaults: new Set<string>(), inUse: new Set<string>() };
    const row = () => r.store.list(held, () => null).find((m) => m.id === B);
    const ends: { ok: boolean }[] = [];
    r.store.onEnd((e) => ends.push(e));
    const fail = async (n: number) => {
      reg.failNext("b.onnx", Number.POSITIVE_INFINITY);
      r.store.pull(B);
      await until(async () => ends.length === n, 5000, "download failed");
      reg.failNext("b.onnx", 0);
      // Positive control: the reason is on the row.
      expect(row()?.error).toContain("HTTP 500");
    };
    try {
      // Its files arrive by another door (an import), and it is deleted unseen.
      await fail(1);
      reg.install(r.dir, entry(B));
      r.store.remove(B);
      expect(row()?.state).toBe("missing");
      expect(row()).not.toHaveProperty("error");
      // The sweep evicts it unseen.
      await fail(2);
      reg.install(r.dir, entry(B));
      r.store.sweep(new Set());
      r.clock.t += 31 * DAY_MS;
      expect(r.store.sweep(new Set()).map((g) => g.id)).toContain(B);
      expect(row()).not.toHaveProperty("error");
      // Read as ready once, then its folder goes by hand.
      await fail(3);
      reg.install(r.dir, entry(B));
      expect(row()?.state).toBe("ready");
      rmSync(join(r.dir, B), { recursive: true, force: true });
      expect(row()).not.toHaveProperty("error");
    } finally {
      reg.failNext("b.onnx", 0);
      r.cleanup();
    }
  });

  test("a registry failing twice then serving: the download succeeds on the third try", async () => {
    const r = rig();
    const before = reg.hits.get("b.onnx") ?? 0;
    reg.failNext("b.onnx", 2);
    const ends: unknown[] = [];
    r.store.onEnd((e) => ends.push(e));
    try {
      r.store.fetch([B]);
      await until(async () => ends.length === 1, 5000, "download end");
      expect(ends).toEqual([{ model: B, ok: true }]);
      expect((reg.hits.get("b.onnx") ?? 0) - before).toBe(3);
    } finally {
      r.cleanup();
    }
  });

  test("a file whose SHA-256 does not match is never kept", async () => {
    const r = rig();
    const bad = reg.entry("test-recognizer-c", ["c.onnx"]);
    reg.corrupt("c.onnx");
    const withC = [...catalog, bad];
    const store = new ModelStore({
      dir: () => r.dir,
      machine: () => withC,
      catalog: () => withC,
      autoDownload: () => true,
      maxGb: () => 0,
      unusedDays: () => 30,
      freeBytes: () => 1e12,
      retryMs: [1, 1, 1],
      log: () => {},
    });
    const ends: { ok: boolean; error?: string }[] = [];
    store.onEnd((e) => ends.push(e));
    try {
      store.fetch(["test-recognizer-c"]);
      await until(async () => ends.length === 1, 5000, "download end");
      expect(ends[0]?.ok).toBe(false);
      expect(ends[0]?.error).toContain("does not match the pinned");
      expect(existsSync(join(r.dir, "test-recognizer-c", "c.onnx"))).toBe(false);
      expect(existsSync(join(r.dir, "test-recognizer-c", "c.onnx.part"))).toBe(false);
    } finally {
      store.close();
      r.cleanup();
    }
  });
});

describe("[SV-M4] the last-used ledger", () => {
  test("touch writes usage.json atomically; a folder with no entry is dated at the first sweep and kept", () => {
    const r = rig({ installed: [RECOGNIZER, B] });
    try {
      expect(existsSync(join(r.dir, USAGE_FILE))).toBe(false);
      expect(r.store.sweep(new Set())).toEqual([]);
      expect(r.store.ledger()).toEqual({ [RECOGNIZER]: T, [B]: T });
      expect(existsSync(join(r.dir, RECOGNIZER))).toBe(true);
      expect(existsSync(join(r.dir, B))).toBe(true);
      r.clock.t = T + 5_000;
      r.store.touch([B]);
      const file = JSON.parse(readFileSync(join(r.dir, USAGE_FILE), "utf8"));
      expect(file[B]).toBe(new Date(T + 5_000).toISOString());
      expect(file[RECOGNIZER]).toBe(new Date(T).toISOString());
    } finally {
      r.cleanup();
    }
  });

  test("a ledger that is not JSON is started again, never a crash", () => {
    const r = rig({ installed: [B] });
    try {
      writeFileSync(join(r.dir, USAGE_FILE), "{not json");
      expect(r.store.sweep(new Set())).toEqual([]);
      expect(r.store.ledger()[B]).toBe(T);
    } finally {
      r.cleanup();
    }
  });
});

describe("[SV-M5] models unused for server.models_unused_days are deleted", () => {
  test("31 days on: the unused model goes with one model.evicted line; a protected one stays; 0 is never", () => {
    const r = rig({ installed: [RECOGNIZER, B, "silero-vad", NEMOTRON] });
    try {
      r.store.sweep(new Set());
      r.clock.t = T + 31 * DAY_MS;
      r.settings.unusedDays = 0;
      expect(r.store.sweep(new Set())).toEqual([]);
      expect(existsSync(join(r.dir, B))).toBe(true);

      r.settings.unusedDays = 30;
      const protect = new Set(r.store.needs(RECOGNIZER));
      const gone = r.store.sweep(protect);
      expect(gone).toEqual([{ id: B, last_used_at: T, bytes: 4096 }]);
      expect(existsSync(join(r.dir, B))).toBe(false);
      expect(existsSync(join(r.dir, RECOGNIZER, "a.onnx"))).toBe(true);
      expect(r.logs.filter((l) => l.startsWith("model.evicted"))).toEqual([
        `model.evicted ${B} last_used_at ${new Date(T).toISOString()} bytes_freed 4096`,
      ]);
      expect(r.store.ledger()[B]).toBeUndefined();

      // Positive control: without the protected set the default's models go too.
      const unprotected = r.store.sweep(new Set()).map((g) => g.id);
      expect(unprotected.sort()).toEqual([RECOGNIZER, NEMOTRON, "silero-vad"].sort());
      expect(existsSync(join(r.dir, RECOGNIZER))).toBe(false);
    } finally {
      r.cleanup();
    }
  });

  test("a model used 29 days ago stays, and a model still downloading is never deleted", async () => {
    const r = rig({ installed: [RECOGNIZER, "silero-vad", NEMOTRON] });
    const release = reg.hold("b.onnx", 1024);
    try {
      r.store.sweep(new Set());
      r.clock.t = T + 29 * DAY_MS;
      expect(r.store.sweep(new Set(r.store.needs(B)))).toEqual([]);
      // B's folder exists only as a partial download; it is not the sweep's to take.
      r.store.fetch([B]);
      await until(async () => (r.store.waiting([B])?.bytes ?? 0) >= 1024, 5000, "first bytes");
      r.clock.t = T + 400 * DAY_MS;
      const gone = r.store.sweep(new Set()).map((g) => g.id);
      expect(gone).not.toContain(B);
      expect(existsSync(join(r.dir, B))).toBe(true);
    } finally {
      release();
      r.cleanup();
    }
  });
});
