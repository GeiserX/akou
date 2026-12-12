/**
 * The `cloud` engine (src/main/asr/cloud.ts) against a local mock of an OpenAI-style chat route:
 * no real key and no network. What it sends (the route, the bearer, the model, the audio as a WAV
 * part, the instructions), what it makes of the answer, which failures end the pass and which the
 * pass may halve, the URL rule, and how a job's pieces are joined into its long units.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  CLOUD_ENGINE,
  CloudEngine,
  CloudUnavailable,
  cloudBase,
  cloudInstructions,
  cloudRefusal,
  cloudSpec,
  NO_SPEECH,
  redact,
} from "../src/main/asr/cloud.ts";
import type { CloudEngineSpec, FinalUnit } from "../src/main/asr/engine.ts";
import { ASR_RATE } from "../src/main/asr/engine.ts";
import { joinPieces } from "../src/main/asr/finalize-worker.ts";

const KEY = "sk-test-not-a-real-key-0123456789";

interface Seen {
  path: string;
  auth: string | null;
  // biome-ignore lint/suspicious/noExplicitAny: the request body is inspected field by field.
  body: any;
}

/** The mock's answers, in order; the last one repeats. */
let script: { status: number; body: unknown }[] = [];
const seen: Seen[] = [];
let server: ReturnType<typeof Bun.serve>;

function answer(content: unknown) {
  return { status: 200, body: { choices: [{ message: { role: "assistant", content } }] } };
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen.push({
        path: new URL(req.url).pathname,
        auth: req.headers.get("authorization"),
        body: await req.json(),
      });
      const next = (script.length > 1 ? script.shift() : script[0]) ?? answer("");
      return Response.json(next.body, { status: next.status });
    },
  });
});

afterAll(() => {
  server.stop(true);
});

function spec(over: Partial<CloudEngineSpec> = {}): CloudEngineSpec {
  return {
    kind: "cloud",
    engine: "cloud",
    route: "api",
    effort: "low",
    url: `http://127.0.0.1:${server.port}/v1`,
    model: "audio-model-1",
    key: KEY,
    annotate: false,
    fallback: "local",
    ...over,
  };
}

function unit(over: Partial<FinalUnit> = {}): FinalUnit {
  return { samples: new Float32Array(ASR_RATE * 2).fill(0.1), lang: "auto", glossary: [], ...over };
}

function fresh(s: { status: number; body: unknown }[]) {
  script = s;
  seen.length = 0;
}

describe("the cloud engine's request", () => {
  test("one POST to <url>/chat/completions with the bearer, the model and the audio as a WAV part", async () => {
    fresh([answer("Hello, world.")]);
    const h = await new CloudEngine(spec()).decode(unit());
    expect(h).toMatchObject({ engine: CLOUD_ENGINE, text: "Hello, world." });
    expect(h.words.map((w) => w.w)).toEqual(["Hello,", "world."]);
    expect(seen).toHaveLength(1);
    const r = seen[0] as Seen;
    expect(r.path).toBe("/v1/chat/completions");
    expect(r.auth).toBe(`Bearer ${KEY}`);
    expect(r.body.model).toBe("audio-model-1");
    // Reasoning models refuse both: neither is sent.
    expect(r.body.temperature).toBeUndefined();
    expect(r.body.max_tokens).toBeUndefined();
    const [system, user] = r.body.messages;
    expect(system.role).toBe("system");
    expect(system.content).toContain("Never translate");
    const audio = user.content.find((p: { type: string }) => p.type === "input_audio");
    expect(audio.input_audio.format).toBe("wav");
    const wav = Buffer.from(audio.input_audio.data, "base64");
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    // 16 kHz 16-bit mono: the header and two bytes per sample.
    expect(wav.length).toBe(44 + ASR_RATE * 2 * 2);
  });

  test("a named language and the glossary go into the instructions; auto names none", async () => {
    fresh([answer("Hola.")]);
    const h = await new CloudEngine(spec()).decode(
      unit({ lang: "es-ES", glossary: ["Hetzner", "Kubernetes"] }),
    );
    const system = (seen[0] as Seen).body.messages[0].content as string;
    expect(system).toContain("Spanish (es-ES)");
    expect(system).toContain("Hetzner, Kubernetes");
    expect(h.lang).toBe("es");
    const plain = cloudInstructions({ lang: "auto", glossary: [], annotate: false });
    expect(plain).not.toContain("expected in");
    expect(plain).not.toContain("spell them");
  });

  test("annotate asks for delivery cues in square brackets; off asks for none", () => {
    const on = cloudInstructions({ lang: "auto", glossary: [], annotate: true });
    const off = cloudInstructions({ lang: "auto", glossary: [], annotate: false });
    expect(on).toContain("[laughs]");
    expect(on).toContain("[emphasis]");
    expect(off).not.toContain("[laughs]");
  });

  test("the no-speech answer is empty text with no words; a list of text parts is joined", async () => {
    fresh([answer(` ${NO_SPEECH.toUpperCase()} `)]);
    const none = await new CloudEngine(spec()).decode(unit({ lang: "en" }));
    expect([none.text, none.words.length, none.lang]).toEqual(["", 0, undefined]);
    fresh([
      answer([
        { type: "text", text: "Hello " },
        { type: "text", text: "there." },
      ]),
    ]);
    expect((await new CloudEngine(spec()).decode(unit())).text).toBe("Hello there.");
  });
});

describe("the cloud engine's failures", () => {
  const fast = { retryMs: 1 };

  test("a 5xx is tried once more, and the second answer stands", async () => {
    fresh([{ status: 503, body: { error: "busy" } }, answer("Second try.")]);
    const h = await new CloudEngine(spec(), fast).decode(unit());
    expect(h.text).toBe("Second try.");
    expect(seen).toHaveLength(2);
  });

  test("a 429 twice is cloud_unavailable and fatal, so the pass stops instead of halving", async () => {
    fresh([{ status: 429, body: { error: "slow down" } }]);
    const err = await new CloudEngine(spec(), fast).decode(unit()).catch((e) => e);
    expect(err).toBeInstanceOf(CloudUnavailable);
    expect(err).toMatchObject({ code: "cloud_unavailable", fatal: true });
    expect(seen).toHaveLength(2);
  });

  test("a refused key (401) is fatal at once, with no retry, and the message never holds the key", async () => {
    fresh([{ status: 401, body: { error: { message: "bad key" } } }]);
    const err = (await new CloudEngine(spec(), fast).decode(unit()).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(CloudUnavailable);
    expect(seen).toHaveLength(1);
    expect(err.message).toContain("HTTP 401");
    expect(err.message).toContain(`127.0.0.1:${server.port}`);
    expect(err.message).not.toContain(KEY);
  });

  test("an answer that echoes the bearer never carries it into the error", async () => {
    fresh([
      {
        status: 401,
        body: {
          error: { message: `Incorrect API key provided: ${KEY}. Authorization: Bearer ${KEY}` },
        },
      },
    ]);
    const err = (await new CloudEngine(spec(), fast).decode(unit()).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(CloudUnavailable);
    expect(err.message).toContain("[redacted]");
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain(KEY.slice(0, 12));
    // Positive control: the body the mock sent does hold the key, which redact cuts out.
    const raw = `Incorrect API key provided: ${KEY}`;
    expect(raw).toContain(KEY);
    expect(redact(raw, KEY)).toBe("Incorrect API key provided: [redacted]");
    expect(redact(`a Bearer abc.def-123 b`, "zzzz")).toBe("a Bearer [redacted] b");
  });

  test("a blank answer is a cloud failure, not an empty transcript; only the no-speech answer is", async () => {
    for (const content of ["", "  \n ", [{ type: "text", text: " " }]]) {
      fresh([answer(content)]);
      const err = await new CloudEngine(spec(), fast).decode(unit()).catch((e) => e);
      expect(err).toBeInstanceOf(CloudUnavailable);
      expect(err).toMatchObject({ code: "cloud_unavailable", fatal: true });
    }
    // Positive control: the no-speech answer stays a successful empty one.
    fresh([answer(NO_SPEECH)]);
    expect((await new CloudEngine(spec(), fast).decode(unit())).text).toBe("");
  });

  test("a malformed part in a list answer is a cloud failure, never a TypeError the pass would halve", async () => {
    for (const content of [[null], [{ type: "text", text: "Hi" }, 7], [{ type: "image" }], 42]) {
      fresh([answer(content)]);
      const err = await new CloudEngine(spec(), fast).decode(unit()).catch((e) => e);
      expect(err).toBeInstanceOf(CloudUnavailable);
    }
  });

  test("413 refuses this unit only: not fatal, so the pass can halve it", async () => {
    fresh([{ status: 413, body: { error: "too large" } }]);
    const err = await new CloudEngine(spec(), fast).decode(unit()).catch((e) => e);
    expect(err).not.toBeInstanceOf(CloudUnavailable);
    expect((err as { fatal?: boolean }).fatal).toBeUndefined();
    // At the split floor the pass throws this instead of skipping the piece.
    expect((err as { atFloor?: Error }).atFloor).toBeInstanceOf(CloudUnavailable);
  });

  test("no answer within the budget is tried again, then fatal", async () => {
    const slow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Promise<Response>((r) => setTimeout(() => r(Response.json({})), 2_000)),
    });
    try {
      const e = new CloudEngine(spec({ url: `http://127.0.0.1:${slow.port}/v1` }), {
        retryMs: 1,
        timeoutMs: 50,
      });
      const err = (await e
        .decode(unit({ samples: new Float32Array(160) }))
        .catch((x) => x)) as Error;
      expect(err).toBeInstanceOf(CloudUnavailable);
      expect(err.message).toContain("no answer within");
    } finally {
      slow.stop(true);
    }
  });

  test("a cancelled job ends the request as fatal, never as a refusal the pass would halve", async () => {
    const stop = new AbortController();
    stop.abort();
    fresh([answer("never read")]);
    const err = await new CloudEngine(spec(), { signal: () => stop.signal })
      .decode(unit())
      .catch((e) => e);
    expect(err).toMatchObject({ code: "cancelled", fatal: true });
  });
});

describe("the cloud settings", () => {
  const on = {
    "asr.cloud.route": "api",
    "asr.cloud.effort": "low",
    "asr.cloud.url": "https://api.example.com/v1/",
    "asr.cloud.model": "audio-model-1",
    "asr.cloud.apiKey": KEY,
    "asr.cloud.annotate": true,
    "asr.cloud.fallback": "error",
  };

  test("the api route is off until url, model and key are all set; the refusal names what is missing", () => {
    expect(cloudRefusal(on)).toBeNull();
    const off = cloudRefusal({ ...on, "asr.cloud.apiKey": "", "asr.cloud.model": " " });
    expect(off).toContain("asr.cloud.model, asr.cloud.apiKey are set");
    expect(cloudSpec({ ...on, "asr.cloud.url": "" })).toBeNull();
    expect(cloudSpec(on)).toEqual({
      kind: "cloud",
      engine: "cloud",
      route: "api",
      effort: "low",
      url: "https://api.example.com/v1",
      model: "audio-model-1",
      key: KEY,
      annotate: true,
      fallback: "error",
    });
  });

  test("the URL is https, or http to this machine only, with no credentials, query or fragment", () => {
    expect(cloudBase("https://api.example.com/v1")).toBe("https://api.example.com/v1");
    expect(cloudBase("http://127.0.0.1:8080/v1/")).toBe("http://127.0.0.1:8080/v1");
    expect(cloudBase("http://localhost:11434/v1")).toBe("http://localhost:11434/v1");
    // Positive control: audio that leaves the machine never goes in clear.
    expect(cloudBase("http://api.example.com/v1")).toHaveProperty("error");
    expect(cloudBase("http://192.168.1.5/v1")).toHaveProperty("error");
    expect(cloudBase("https://u:p@api.example.com/v1")).toHaveProperty("error");
    expect(cloudBase("https://api.example.com/v1?key=x")).toHaveProperty("error");
    expect(cloudBase("ftp://api.example.com")).toHaveProperty("error");
  });
});

describe("joinPieces: the cloud engine's long units", () => {
  const s = ASR_RATE;
  const pieces = [
    { from: 0, to: 4 * s },
    { from: 5 * s, to: 9 * s },
    { from: 10 * s, to: 14 * s },
  ];

  test("pieces join in order while the span stays within the limit", () => {
    expect(joinPieces(pieces, 10 * s)).toEqual([
      { from: 0, to: 9 * s },
      { from: 10 * s, to: 14 * s },
    ]);
    expect(joinPieces(pieces, 60 * s)).toEqual([{ from: 0, to: 14 * s }]);
  });

  test("a change of speaker always starts a new unit", () => {
    const who = ["s0", "s1", "s1"];
    expect(joinPieces(pieces, 60 * s, (p) => who[pieces.indexOf(p)] as string)).toEqual([
      { from: 0, to: 4 * s },
      { from: 5 * s, to: 14 * s },
    ]);
  });

  test("positive control: a limit under every gap joins nothing", () => {
    expect(joinPieces(pieces, 4 * s)).toEqual(pieces);
  });
});
