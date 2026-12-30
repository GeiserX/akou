/**
 * Test support for the app and its local API: a whole app in a temporary `AKOU_HOME`, capturing
 * from `scripts/fake-helper.ts` and transcribing with the fake recognizer, plus a raw HTTP client
 * that sends exactly the bytes a browser (or an attacker) would, Host header included.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import type { Guard } from "../src/main/api/guard.ts";
import { DRAIN_BODY_BYTES } from "../src/main/api/http.ts";
import type { ModelSpec } from "../src/main/asr/engine.ts";
import type { FinalAudioSpec } from "../src/main/asr/finalize-worker.ts";
import type { ModelSpecEntry } from "../src/main/asr/models.ts";
import type { CaptureEngine, Clock } from "../src/main/capture/engine.ts";
import { type AkouApp, type AppOptions, startApp } from "../src/main/index.ts";
import type { Discovery } from "../src/main/llm/harness.ts";
import type { Provider } from "../src/main/llm/provider.ts";
import { until } from "./capture-helpers.ts";
import { concat, silence, speak } from "./fixtures/asr-fake.ts";
import { stereoWav } from "./fixtures/audio.ts";
import { tempDir } from "./helpers.ts";

export const FAKE_HELPER = join(import.meta.dir, "..", "scripts", "fake-helper.ts");
export const FAKE_MODELS = join(import.meta.dir, "fixtures", "asr-fake.ts");

// Loopback requests must never go through a proxy (DESIGN 6.3 rule 6).
process.env.NO_PROXY = "127.0.0.1,localhost";

export interface ApiResult {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: test bodies are inspected field by field.
  body: any;
  headers: Headers;
  text: string;
}

export interface AppRig {
  app: AkouApp;
  home: string;
  env: Record<string, string>;
  port: number;
  token: string;
  logs: { level: string; msg: string }[];
  api(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult>;
  /** Starts a call and returns its id, failing the test on anything but 201. */
  startCall(body?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

export interface RigOptions {
  /** The system the app takes itself to be on; this computer's own by default. */
  platform?: string;
  guard?: Guard;
  /** Extra switches for the fake helper. */
  helperArgs?: string[];
  settings?: Record<string, unknown>;
  models?: ModelSpec | null;
  /**
   * The model files a start requires (tests/first-run); the fake recognizer waits for them, as
   * sherpa waits for the real ones.
   */
  modelRegistry?: readonly ModelSpecEntry[];
  /** CrispASR for the word-time aligner (a fake), run whatever the accelerator. */
  aligner?: readonly string[];
  finalAudio?: (call: { id: string; dir: string; parts: number[] }) => FinalAudioSpec | null;
  home?: string;
  provider?: Provider;
  /** Where the API key is saved instead of the config file; tests pass a fake Keychain. */
  secrets?: AppOptions["secrets"];
  discover?: (env: Record<string, string | undefined>) => Promise<Discovery>;
  /** The Codex program the cloud preset's Codex route runs; tests pass a fake app-server. */
  cloudCodex?: AppOptions["cloudCodex"];
  openExternal?: (url: string) => Promise<boolean>;
  /** The app's clock; tests that need minutes to pass move a real clock forward. */
  clock?: Clock;
  /**
   * False: the recognizer runs on its own Worker, as in the app, so a slow model load holds only
   * that thread. Default true: in the test's thread.
   */
  asrInThread?: boolean;
  /** The file jobs' seams (server mode): the webhook schedule and network. */
  jobs?: AppOptions["jobs"];
  /** The capture engine, instead of the helper `capture.helper` names. */
  engine?: CaptureEngine;
  /** The machine `asr.accelerator` reads; by default a Linux box with no GPU, whatever runs the test. */
  accelerator?: AppOptions["accelerator"];
  /** The Metal llama-server beside dictation's own; by default the build's pid file. */
  metalHolder?: AppOptions["metalHolder"];
  /** How often the in-call upgrade reviews a call's closed utterances, ms; a minute by default. */
  liveReviewEveryMs?: number;
  /** The machine's memory in GB, which the second pass's Qwen is offered by; the test machine's by default. */
  memoryGb?: number;
  /** Memory available now, bytes, for `asr.warmAtStart`. */
  availableMemory?: () => number;
  /** `app.log` and the watchdog, as the entry points run the app (DK-M8). */
  supervise?: boolean;
  /** The window the app opens on `openWindow`; none by default (the rig is headless). */
  window?: AppOptions["window"];
  /** How long one step of the quit may take before the quit goes on without it (#351). */
  quitStepMs?: number;
  /** How long a quit that names its live call waits for a start under way. */
  quitStartWaitMs?: number;
  /** The macOS bundle the app takes itself to run from; none by default (a test runs from source). */
  bundle?: string | null;
  /** The machine's network interfaces, for a share's or the network listener's address. */
  interfaces?: AppOptions["interfaces"];
  /**
   * The real models in `asr.modelsDir` and this machine's own GPU, as an install runs them: no fake
   * recognizer and no stand-in for the accelerator probe. Only model-gated tests set it.
   */
  realModels?: boolean;
  /** The single-file CLI's server: no speech engine, with this reason (#436). */
  noEngine?: string;
  /** What keeps the system from napping the app while a call works (app-nap.ts). */
  activity?: AppOptions["activity"];
  /** The voice thresholds, instead of the measured ones in `docs/gates/voices.json`. */
  voiceThresholds?: AppOptions["voiceThresholds"];
}

/** A Linux box with no GPU and no llama-server, so no rig reports the test machine's own GPU. */
export const NO_GPU: NonNullable<AppOptions["accelerator"]> = {
  probe: {
    platform: "linux-x64",
    env: {},
    exists: () => false,
    read: () => null,
    list: () => [],
    usable: () => false,
  },
};

/** A WAV the fake recognizer reads as words: "hello world" on the mic, "ok great" on the call. */
export function speechWav(dir: string): string {
  const mic = concat(silence(0.4), speak(["hello", "world"]), silence(1.6));
  const call = concat(silence(1.2), speak(["ok", "great"], { voice: 2 }), silence(0.8));
  const n = Math.max(mic.length, call.length);
  const pad = (x: Float32Array) => concat(x, silence((n - x.length) / 16000));
  const path = join(dir, "speech.wav");
  writeFileSync(path, stereoWav(pad(mic), pad(call)));
  return path;
}

export function writeSettings(home: string, settings: Record<string, unknown>): void {
  const dir = join(home, ".config", "akou");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify(settings));
}

export async function appRig(o: RigOptions = {}): Promise<AppRig> {
  const t = o.home ? { dir: o.home, cleanup: () => {} } : tempDir("akou-app-");
  const env = { AKOU_HOME: t.dir, AKOU_HEADLESS: "1" };
  writeSettings(t.dir, {
    "api.port": 0,
    "capture.helper": [process.execPath, FAKE_HELPER, ...(o.helperArgs ?? [])],
    "capture.coldStartSeconds": 10,
    "capture.stopSeconds": 3,
    "user.name": "Ana",
    // No test runs the user's real harness; harness tests pass a fake provider or discovery.
    "provider.kind": "none",
    ...o.settings,
  });
  const logs: AppRig["logs"] = [];
  const app = await startApp({
    env,
    models: o.realModels
      ? undefined
      : o.models !== undefined
        ? o.models
        : { kind: "module", path: FAKE_MODELS, model: "fake-parakeet", options: {} },
    modelRegistry: o.modelRegistry,
    ...(o.aligner ? { aligner: o.aligner } : {}),
    asrInThread: o.asrInThread ?? true,
    finalAudio: o.finalAudio,
    guard: o.guard,
    provider: o.provider,
    secrets: o.secrets,
    discover: o.discover,
    ...(o.cloudCodex ? { cloudCodex: o.cloudCodex } : {}),
    ...(o.platform ? { platform: o.platform } : {}),
    openExternal: o.openExternal,
    clock: o.clock,
    jobs: o.jobs,
    engine: o.engine,
    accelerator: o.realModels ? undefined : (o.accelerator ?? NO_GPU),
    ...(o.metalHolder ? { metalHolder: o.metalHolder } : {}),
    ...(o.liveReviewEveryMs ? { liveReviewEveryMs: o.liveReviewEveryMs } : {}),
    ...(o.memoryGb ? { memoryGb: o.memoryGb } : {}),
    ...(o.availableMemory ? { availableMemory: o.availableMemory } : {}),
    ...(o.supervise ? { supervise: true } : {}),
    ...(o.window ? { window: o.window } : {}),
    ...(o.quitStepMs ? { quitStepMs: o.quitStepMs } : {}),
    ...(o.quitStartWaitMs ? { quitStartWaitMs: o.quitStartWaitMs } : {}),
    ...(o.bundle !== undefined ? { bundle: o.bundle } : {}),
    ...(o.interfaces ? { interfaces: o.interfaces } : {}),
    ...(o.noEngine ? { noEngine: o.noEngine } : {}),
    ...(o.activity ? { activity: o.activity } : {}),
    ...(o.voiceThresholds ? { voiceThresholds: o.voiceThresholds } : {}),
    onLog: (level, msg) => logs.push({ level, msg }),
  });
  const port = app.server?.port as number;
  const token = readFileSync(app.tokenPath, "utf8").trim();
  const api: AppRig["api"] = async (method, path, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${rig.token}`,
        "x-akou-client": "test",
        ...(method !== "GET" ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { status: res.status, body: parsed, headers: res.headers, text };
  };
  const rig: AppRig = {
    app,
    home: t.dir,
    env,
    port,
    token,
    logs,
    api,
    startCall: async (body = {}) => {
      const r = await api("POST", "/calls", { workspace: "work", title: "Sync", ...body });
      if (r.status !== 201) throw new Error(`start answered ${r.status}: ${r.text}`);
      return r.body.call as string;
    },
    close: async () => {
      await app.quit();
      t.cleanup();
    },
  };
  return rig;
}

/** Waits until the call is live and has written at least one packet's worth of state. */
export async function waitState(rig: AppRig, id: string, state: string, ms = 5000): Promise<void> {
  await until(
    async () => (await rig.api("GET", `/calls/${id}`)).body?.state === state,
    ms,
    `call ${id} to be ${state}`,
  );
}

// ---------------------------------------------------------------------------
// A raw HTTP/1.1 client: exact request bytes, any Host header.

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export function rawRequest(
  port: number,
  o: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: string;
    host?: string;
    /** Send the body as `Transfer-Encoding: chunked` in 8 KB chunks, with no `Content-Length`. */
    chunked?: boolean;
  },
): Promise<RawResponse> {
  const body = o.body ?? "";
  const lines = [
    `${o.method} ${o.path} HTTP/1.1`,
    `Host: ${o.host ?? `127.0.0.1:${port}`}`,
    "Connection: close",
    ...Object.entries(o.headers).map(([k, v]) => `${k}: ${v}`),
    o.chunked ? "Transfer-Encoding: chunked" : `Content-Length: ${Buffer.byteLength(body)}`,
    "",
    o.chunked ? chunkEncode(body) : body,
  ];
  return new Promise((resolve, reject) => {
    const sock = connect({ host: "127.0.0.1", port });
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = (r: RawResponse) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(r);
    };
    // Resolves as soon as the whole answer is in; a server may keep the connection open.
    const tryParse = (closed: boolean) => {
      const text = buf.toString("latin1");
      const at = text.indexOf("\r\n\r\n");
      if (at < 0) {
        if (closed) finish({ status: 0, headers: {}, body: "" });
        return;
      }
      const [statusLine = "", ...hs] = text.slice(0, at).split("\r\n");
      const headers: Record<string, string> = {};
      for (const h of hs) {
        const i = h.indexOf(":");
        if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim();
      }
      const rest = buf.subarray(Buffer.byteLength(text.slice(0, at + 4), "latin1"));
      const status = Number(statusLine.split(" ")[1]);
      const len = headers["content-length"];
      if (len !== undefined) {
        if (rest.length >= Number(len)) {
          finish({ status, headers, body: rest.subarray(0, Number(len)).toString("utf8") });
        } else if (closed) finish({ status, headers, body: rest.toString("utf8") });
        return;
      }
      if (headers["transfer-encoding"] === "chunked") {
        if (!rest.toString("latin1").endsWith("0\r\n\r\n") && !closed) return;
        let body = "";
        let r = rest.toString("latin1");
        for (;;) {
          const nl = r.indexOf("\r\n");
          const n = Number.parseInt(r.slice(0, nl), 16);
          if (!(n > 0)) break;
          body += r.slice(nl + 2, nl + 2 + n);
          r = r.slice(nl + 2 + n + 2);
        }
        finish({ status, headers, body: Buffer.from(body, "latin1").toString("utf8") });
        return;
      }
      if (closed || status === 204 || status === 304) {
        finish({ status, headers, body: rest.toString("utf8") });
      }
    };
    // A chunked body is already bytes spelled as Latin-1; UTF-8 would widen them past the lengths.
    sock.on("connect", () => sock.write(lines.join("\r\n"), o.chunked ? "latin1" : "utf8"));
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, Buffer.from(d)]);
      tryParse(false);
    });
    sock.on("error", (e) => (done ? undefined : reject(e)));
    sock.on("close", () => tryParse(true));
  });
}

/** A body as HTTP/1.1 chunks of at most 8 KB, ending with the empty chunk. */
function chunkEncode(body: string): string {
  const bytes = Buffer.from(body);
  let out = "";
  for (let at = 0; at < bytes.length; at += 8192) {
    const chunk = bytes.subarray(at, at + 8192);
    out += `${chunk.length.toString(16)}\r\n${chunk.toString("latin1")}\r\n`;
  }
  return `${out}0\r\n\r\n`;
}

/**
 * Headers declaring a body of `length` bytes, then `sent` bytes of it: the answer comes from the
 * headers. The default is the whole of a small body and, of a large one, one byte past the
 * server's drain cap (`DRAIN_BODY_BYTES`): the drain stops at that byte and answers at once with
 * nothing left unread. A byte more and the server closes on unread bytes, and the reset can reach
 * this socket before the answer. A length past Bun's own limit (`maxRequestBodySize`) is refused by
 * Bun at the headers, before any drain: send 0 then, or the write races the close.
 */
export function declare(
  port: number,
  path: string,
  headers: Record<string, string>,
  length: number,
  sent = Math.min(length, DRAIN_BODY_BYTES + 1),
): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: "127.0.0.1", port });
    let buf = "";
    sock.on("connect", () => {
      const lines = [
        `POST ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        "Connection: close",
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        `Content-Length: ${length}`,
        "",
        "",
      ];
      sock.write(lines.join("\r\n"));
      if (sent > 0) sock.write("x".repeat(sent));
    });
    sock.on("data", (d) => {
      buf += d.toString("latin1");
      const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
      if (m) {
        sock.destroy();
        resolve(Number(m[1]));
      }
    });
    sock.on("error", reject);
  });
}
