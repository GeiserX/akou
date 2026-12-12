/**
 * The `cloud` preset end to end through the real job API (`POST /v1/jobs`, which `akou transcribe`
 * and `akou_transcribe` send), with the fake model set for the VAD and the fallback recognizer and a
 * local mock of an OpenAI-style chat route for the cloud model: no real key, no network.
 *
 * - Off until `asr.cloud.*` is set: the preset is refused before the upload is kept, and listed as
 *   unavailable. `auto` never picks it.
 * - On: the job's text is the model's, the job's keywords reach it, and a file's pieces go as one
 *   long unit instead of one request per pause.
 * - A cloud that fails: with `asr.cloud.fallback` `local` this machine's recognizer writes the text
 *   and `warnings` says so; with `error` the job fails `cloud_unavailable`.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { type AppRig, appRig } from "./api-helpers.ts";
import { concat, silence, speak } from "./fixtures/asr-fake.ts";
import { monoWav } from "./fixtures/audio.ts";
import { tempDir } from "./helpers.ts";
import { asKey, clip, type Key, newKey, SERVER, submit } from "./server-helpers.ts";

const FAKE_CODEX = join(import.meta.dir, "fixtures", "fake-codex-app-server.ts");

setDefaultTimeout(60_000);

const KEY = "sk-test-not-a-real-key-0123456789";
const NOTE = clip(["hello", "world"], 3);
/** Three words a second apart: three pieces for a local engine, one unit for the cloud. */
const PAUSED = monoWav(
  concat(
    silence(0.4),
    speak(["hello"]),
    silence(1),
    speak(["world"]),
    silence(1),
    speak(["thanks"]),
    silence(0.5),
  ),
);

let mode: "ok" | "refuse" = "ok";
// biome-ignore lint/suspicious/noExplicitAny: request bodies are inspected field by field.
const seen: any[] = [];
let mock: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  mock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen.push(await req.json());
      if (mode === "refuse")
        return Response.json({ error: { message: "invalid key" } }, { status: 401 });
      return Response.json({
        choices: [{ message: { role: "assistant", content: "Hola, mundo. [laughs]" } }],
      });
    },
  });
});

afterAll(() => {
  mock.stop(true);
});

async function done(rig: AppRig, key: string, id: string) {
  const r = await asKey(rig, key, "GET", `/jobs/${id}?wait=30`);
  return { job: r.body, result: (await asKey(rig, key, "GET", `/jobs/${id}/result`)).body };
}

async function presetView(rig: AppRig) {
  const r = await asKey(rig, "", "GET", "/server");
  return (r.body.presets as { name: string; available: boolean }[]).find((p) => p.name === "cloud");
}

describe("the cloud preset while it is off", () => {
  let rig: AppRig;
  let key: Key;
  beforeAll(async () => {
    rig = await appRig({ settings: { ...SERVER } });
    key = await newKey(rig, "agent");
  });
  afterAll(async () => {
    await rig.close();
  });

  test("a job naming it is refused 409 preset_unavailable, saying what to set; nothing is sent", async () => {
    const before = seen.length;
    const r = await submit(rig, key.key, NOTE, { preset: "cloud" });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "preset_unavailable", preset: "cloud" });
    expect(r.body.message).toContain("asr.cloud.url");
    // The default route is the Codex sign-in, which a server never uses.
    expect(r.body.message).toContain("runs only in the desktop app");
    expect(seen.length).toBe(before);
    // Positive control: the same upload on a local preset is taken.
    expect((await submit(rig, key.key, NOTE, { preset: "fast" })).status).toBe(202);
  });

  test("GET /v1/server lists it as unavailable, and auto does not run it", async () => {
    expect(await presetView(rig)).toMatchObject({ available: false, engines: ["cloud"] });
    const r = await submit(rig, key.key, NOTE);
    expect(r.body.preset).not.toBe("cloud");
  });
});

describe("the cloud preset once its owner set it", () => {
  let rig: AppRig;
  let key: Key;
  /** Harness discoveries started: the `api` route never looks for Codex. */
  let discovered = 0;
  beforeAll(async () => {
    rig = await appRig({
      discover: async () => {
        discovered++;
        return { claude: null, codex: null };
      },
      settings: {
        ...SERVER,
        "asr.cloud.route": "api",
        "asr.cloud.url": `http://127.0.0.1:${mock.port}/v1`,
        "asr.cloud.model": "audio-model-1",
        "asr.cloud.apiKey": KEY,
        "asr.cloud.annotate": true,
      },
    });
    key = await newKey(rig, "agent");
  });
  afterAll(async () => {
    await rig.close();
  });

  test("the model's text is the job's, with its keywords and the language in the instructions", async () => {
    mode = "ok";
    seen.length = 0;
    expect(await presetView(rig)).toMatchObject({ available: true });
    const r = await submit(rig, key.key, NOTE, {
      preset: "cloud",
      language: "es",
      "keywords[]": "Hetzner",
    });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ preset: "cloud", model: "cloud" });
    const { job, result } = await done(rig, key.key, r.body.id);
    expect(job.status).toBe("done");
    expect(result.text).toBe("Hola, mundo. [laughs]");
    expect(result.engine.preset).toBe("cloud");
    expect(result.warnings).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    const system = seen[0].messages[0].content as string;
    expect(system).toContain("Hetzner");
    expect(system).toContain("Spanish (es)");
    expect(discovered).toBe(0);
    expect(system).toContain("[laughs]");
    expect(seen[0].model).toBe("audio-model-1");
  });

  test("a file's pieces go as one long unit: one request, where fast decodes three pieces", async () => {
    mode = "ok";
    seen.length = 0;
    const cloud = await done(
      rig,
      key.key,
      (await submit(rig, key.key, PAUSED, { preset: "cloud" })).body.id,
    );
    expect(cloud.result.segments).toHaveLength(1);
    expect(seen).toHaveLength(1);
    // Positive control: the same file on the local engine is cut at its pauses.
    const fast = await done(
      rig,
      key.key,
      (await submit(rig, key.key, PAUSED, { preset: "fast" })).body.id,
    );
    expect(fast.result.segments.length).toBeGreaterThan(1);
  });

  test("a cloud that refuses falls back to this machine's model, and warnings says why", async () => {
    mode = "refuse";
    const r = await submit(rig, key.key, NOTE, { preset: "cloud" });
    const { job, result } = await done(rig, key.key, r.body.id);
    expect(job.status).toBe("done");
    expect(result.text).toBe("hello world");
    expect(result.warnings.join(" ")).toContain("the cloud engine failed");
    expect(result.warnings.join(" ")).toContain("HTTP 401");
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  test("with asr.cloud.fallback error the job fails cloud_unavailable instead", async () => {
    mode = "refuse";
    const set = await rig.api("PATCH", "/config", { "asr.cloud.fallback": "error" });
    expect(set.status).toBe(200);
    try {
      const r = await submit(rig, key.key, NOTE, { preset: "cloud" });
      const { job } = await done(rig, key.key, r.body.id);
      expect(job.status).toBe("failed");
      expect(job.error.code).toBe("cloud_unavailable");
      expect(JSON.stringify(job)).not.toContain(KEY);
    } finally {
      await rig.api("PATCH", "/config", { "asr.cloud.fallback": "local" });
      mode = "ok";
    }
  });

  test("the URL is not writable over the API: the token cannot send the audio elsewhere", async () => {
    const r = await rig.api("PATCH", "/config", {
      "asr.cloud.url": "https://elsewhere.example/v1",
    });
    expect(r.status).not.toBe(200);
    // Positive control: a setting the API may write is taken.
    expect((await rig.api("PATCH", "/config", { "asr.cloud.annotate": false })).status).toBe(200);
  });
});

describe("the cloud preset over the Codex sign-in, in the desktop app", () => {
  const t = tempDir("akou-cloud-codex-");
  const rigs: AppRig[] = [];
  afterAll(async () => {
    for (const r of rigs) await r.close();
    t.cleanup();
  });

  async function codexRig(mode: string, settings: Record<string, unknown> = {}) {
    const rig = await appRig({
      settings,
      cloudCodex: [process.execPath, FAKE_CODEX, `--mode=${mode}`],
    });
    rigs.push(rig);
    return rig;
  }

  async function run(rig: AppRig, fields: Record<string, string>) {
    const r = await submit(rig, rig.token, NOTE, { preset: "cloud", ...fields });
    expect(r.status).toBe(202);
    return done(rig, rig.token, r.body.id);
  }

  test("with no setting at all, a job naming cloud is the model's text over Codex", async () => {
    const rig = await codexRig("ok");
    expect(await presetView(rig)).toMatchObject({ available: true });
    const { job, result } = await run(rig, { language: "es" });
    expect(job.status).toBe("done");
    expect(result.text).toBe("Hola, mundo.");
    expect(result.engine.preset).toBe("cloud");
    expect(result.warnings).toEqual([]);
  });

  test("a job's annotate wins over asr.cloud.annotate, both ways; another preset refuses it", async () => {
    const rig = await codexRig("ok", { "asr.cloud.annotate": false });
    expect((await run(rig, { annotate: "true" })).result.text).toBe("Hola, mundo. [laughs]");
    expect((await run(rig, {})).result.text).toBe("Hola, mundo.");
    const on = await codexRig("ok", { "asr.cloud.annotate": true });
    expect((await run(on, {})).result.text).toBe("Hola, mundo. [laughs]");
    expect((await run(on, { annotate: "false" })).result.text).toBe("Hola, mundo.");
    const wrong = await submit(rig, rig.token, NOTE, { preset: "fast", annotate: "true" });
    expect(wrong.status).toBe(422);
    expect(wrong.body).toMatchObject({ error: "bad_field", field: "annotate" });
  });

  test("a Codex that is not signed in falls back to this machine's model, and warnings says why", async () => {
    const rig = await codexRig("signed-out");
    const { job, result } = await run(rig, {});
    expect(job.status).toBe("done");
    expect(result.text).toBe("hello world");
    expect(result.warnings.join(" ")).toContain("not signed in");
    expect(result.warnings.join(" ")).toContain("codex login");
  });

  test("with asr.cloud.fallback error, no Codex fails the job cloud_unavailable", async () => {
    const rig = await appRig({
      settings: { "asr.cloud.fallback": "error" },
      cloudCodex: [join(t.dir, "no-such-codex")],
    });
    rigs.push(rig);
    const r = await submit(rig, rig.token, NOTE, { preset: "cloud" });
    const { job } = await done(rig, rig.token, r.body.id);
    expect(job.status).toBe("failed");
    expect(job.error.code).toBe("cloud_unavailable");
    expect(job.error.message).toContain("Codex is not installed");
  });

  test("the route is not writable over the API", async () => {
    const rig = await codexRig("ok");
    expect((await rig.api("PATCH", "/config", { "asr.cloud.route": "api" })).status).not.toBe(200);
    // Positive control: the effort, which sends nothing elsewhere, is.
    expect((await rig.api("PATCH", "/config", { "asr.cloud.effort": "medium" })).status).toBe(200);
  });
});
