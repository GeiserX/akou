/**
 * The cloud engine outside a file job, through a whole app over a fake `codex app-server`
 * (tests/fixtures/fake-codex-app-server.ts): no Codex, no account, no network.
 *
 * - `GET /v1/cloud`: the standing the Settings card shows, with no audio sent.
 * - `POST /v1/cloud/test`: one second of quiet as a real request.
 * - A dictation clip on `engine=cloud` (`POST /v1/dictations`, `akou dictate FILE --engine cloud`):
 *   the finished clip sent once, its fallback to `fast`, and the refusal while the cloud is off.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CODEX_AUDIO_MODEL } from "../src/main/asr/codex-app-server.ts";
import { ASR_RATE } from "../src/main/asr/engine.ts";
import { type ApiResult, type AppRig, appRig } from "./api-helpers.ts";
import { rigCli } from "./cli-helpers.ts";
import { concat, silence, speak } from "./fixtures/asr-fake.ts";
import { monoWav } from "./fixtures/audio.ts";
import { tempDir } from "./helpers.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-codex-app-server.ts");

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function scratch(): string {
  const t = tempDir("akou-cloud-dict-");
  cleanups.push(t.cleanup);
  return t.dir;
}

/** An app whose Codex is the fake in `mode`, and the fake's request log. */
async function rig(mode: string, settings: Record<string, unknown> = {}) {
  const dir = scratch();
  const log = join(dir, "codex.jsonl");
  const r = await appRig({
    cloudCodex: [process.execPath, FAKE, `--mode=${mode}`, `--log=${log}`],
    settings,
  });
  cleanups.push(() => r.close());
  // biome-ignore lint/suspicious/noExplicitAny: log lines are read field by field.
  const lines = (): any[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return { r, lines, dir };
}

function clip(dir: string): string {
  const path = join(dir, "clip.wav");
  writeFileSync(path, monoWav(concat(silence(0.6), speak(["hello"]), silence(1))));
  return path;
}

async function upload(
  r: AppRig,
  path: string,
  fields: Record<string, string> = {},
): Promise<Pick<ApiResult, "status" | "body">> {
  const form = new FormData();
  form.append("file", new Blob([readFileSync(path)]), "clip.wav");
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await fetch(`http://127.0.0.1:${r.port}/v1/dictations`, {
    method: "POST",
    headers: { authorization: `Bearer ${r.token}`, "x-akou-client": "test" },
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

describe("GET /v1/cloud and POST /v1/cloud/test: the Settings card's standing and Test", () => {
  test("signed in: Codex is asked for its account, and no audio is sent until the Test", async () => {
    const { r, lines } = await rig("ok");
    const st = await r.api("GET", "/cloud");
    expect(st.status).toBe(200);
    expect(st.body).toEqual({
      route: "codex",
      refusal: null,
      sends_to: "OpenAI",
      codex: { installed: true, signed_in: true, account: "chatgpt", error: null },
    });
    expect(lines().filter((l) => l.method === "turn/start")).toHaveLength(0);
    const t = await r.api("POST", "/cloud/test");
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ ok: true, error: null });
    expect(t.body.summary).toStartWith("works: answered in");
    const turns = lines().filter((l) => l.method === "turn/start");
    // One second of 16-bit audio after its 44-byte header.
    expect(turns.map((l) => l.audio)).toEqual([44 + ASR_RATE * 2]);
    expect(lines().find((l) => l.method === "thread/start").params.model).toBe(CODEX_AUDIO_MODEL);
  });

  test("signed out or missing: the standing says what to do, and the Test fails with it", async () => {
    const out = await rig("signed-out");
    const st = await out.r.api("GET", "/cloud");
    expect(st.body.codex).toEqual({
      installed: true,
      signed_in: false,
      account: null,
      error: null,
    });
    expect(st.body.refusal).toContain("codex login");
    const t = await out.r.api("POST", "/cloud/test");
    expect(t.body).toMatchObject({ ok: false });
    expect(t.body.summary).toContain("not signed in");
    const none = await appRig({ cloudCodex: [join(out.dir, "no-such-codex")] });
    cleanups.push(() => none.close());
    expect((await none.api("GET", "/cloud")).body.codex).toMatchObject({
      installed: false,
      signed_in: false,
    });
  });

  test("the API route names the host the audio goes to, and never the key", async () => {
    const { r, lines } = await rig("ok", {
      "asr.cloud.route": "api",
      "asr.cloud.url": "https://audio.example/v1",
      "asr.cloud.model": "m",
      "asr.cloud.apiKey": "sk-cloud-secret-1",
    });
    const st = await r.api("GET", "/cloud");
    expect(st.body).toEqual({
      route: "api",
      refusal: null,
      sends_to: "audio.example",
      codex: null,
    });
    expect(JSON.stringify(st.body)).not.toContain("sk-cloud-secret-1");
    // Codex is never started on the API route.
    expect(lines()).toHaveLength(0);
  });
});

describe("a dictation on the cloud engine: the finished clip, sent once", () => {
  test("POST /v1/dictations engine=cloud and akou dictate --engine cloud print the cloud's text", async () => {
    const { r, lines, dir } = await rig("ok");
    const path = clip(dir);
    const res = await upload(r, path, { engine: "cloud", language: "es" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ text: "Hola, mundo.", engine: "cloud", state: "done" });
    const turns = lines().filter((l) => l.method === "turn/start");
    expect(turns).toHaveLength(1);
    expect(turns[0].params.input[0].type).toBe("localAudio");
    expect(lines().find((l) => l.method === "thread/start").params.baseInstructions).toContain(
      "Spanish",
    );
    const run = await rigCli(r)(["dictate", path, "--engine", "cloud"]);
    expect([run.code, run.out]).toEqual([0, "Hola, mundo."]);
    // Positive control: the same clip on fast never reaches Codex.
    const fast = await upload(r, path, { engine: "fast" });
    expect(fast.body).toMatchObject({ text: "hello", engine: "fast" });
    expect(lines().filter((l) => l.method === "turn/start")).toHaveLength(2);
  });

  test("a cloud that fails falls back to fast under fallback local, and errors under error", async () => {
    const { r, dir } = await rig("signed-out");
    const path = clip(dir);
    const local = await upload(r, path, { engine: "cloud" });
    expect(local.status).toBe(200);
    expect(local.body).toMatchObject({ text: "hello", engine: "fast" });
    expect(r.logs.some((l) => l.msg.includes("dictation: the cloud failed"))).toBe(true);
    expect((await r.api("PATCH", "/config", { "asr.cloud.fallback": "error" })).status).toBe(200);
    const failed = await upload(r, path, { engine: "cloud" });
    expect(failed.body.text ?? "").toBe("");
    expect(JSON.stringify(failed.body)).toContain("not signed in");
  });

  test("engine=cloud while the cloud is off is refused 422, saying what to set", async () => {
    const { r, dir, lines } = await rig("ok", { "asr.cloud.route": "api" });
    const res = await upload(r, clip(dir), { engine: "cloud" });
    expect([res.status, res.body.error]).toEqual([422, "bad_field"]);
    expect(res.body.message).toContain("engine cloud");
    expect(res.body.message).toContain("asr.cloud.url");
    expect(lines()).toHaveLength(0);
  });
});

describe("dictation.engine cloud is the owner's choice", () => {
  test("PATCH /config cannot make cloud dictation's engine, and a per-app rule cannot name it", async () => {
    const { r } = await rig("ok");
    const set = await r.api("PATCH", "/config", { "dictation.engine": "cloud" });
    expect(set.status).toBe(400);
    expect(set.body.message).toContain("not writable over the API");
    const rule = await r.api("PATCH", "/config", {
      "dictation.apps": [{ app: "com.example.chat", engine: "cloud" }],
    });
    expect(rule.status).toBe(400);
    // Positive control: the same request for a local engine is taken.
    expect((await r.api("PATCH", "/config", { "dictation.engine": "fast" })).status).toBe(200);
  });
});
