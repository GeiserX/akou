/**
 * A fake `nemo-speech serve`, for tests: the part of NeMo-Speech.cpp's HTTP server akou uses
 * (`GET /health`, the WebSocket at `/v1/audio/transcriptions/realtime`), with no model. It hears
 * the tone-coded words of `asr-fake.ts` and answers as v0.4.0 does:
 *
 * - a decode's new words are a `delta` with `audio_processed`, the seconds decoded since the last
 *   commit, and no time of any word;
 * - the transcript's first word has no space before it;
 * - `input_audio_buffer.commit` decodes what is left, sends `completed` with the whole transcript,
 *   then `committed`, and the stream's time starts again at 0;
 * - messages are handled in order, so a ping is answered once the audio before it is decoded;
 * - without the key of `NEMO_SPEECH_HTTP_API_KEY`, everything but `/health` is refused;
 * - a port already taken ends it with "could not bind HTTP".
 *
 *   bun tests/fixtures/fake-nemo-speech.ts [--fake-log FILE] [--fake-refuse TEXT]
 *     [--fake-die-after S] [--fake-slow-after S] [--fake-rewrite] [--fake-deaf WORD] <nemo-speech args>
 *
 * `--fake-log FILE` appends one JSON line per start (`{pid, argv}`), per `session.update` (`{session}`);
 * `--fake-refuse TEXT` writes TEXT to stderr and exits 3 before it listens; `--fake-die-after S` exits
 * 70 once a stream's audio passes S seconds; `--fake-slow-after S` holds the thread for a minute there, as a
 * GPU that hangs; `--fake-rewrite` puts a full stop after a word once the next one comes, and so
 * sends the whole transcript each time, as the real server does when it does not start with the last one; `--fake-deaf WORD` never hears WORD.
 */

import { appendFileSync } from "node:fs";
import { FakeLiveStream, RATE } from "./asr-fake.ts";

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const logFile = opt("--fake-log");
const log = (o: unknown) => {
  if (logFile) appendFileSync(logFile, `${JSON.stringify(o)}\n`);
};
log({ pid: process.pid, argv });
const refuse = opt("--fake-refuse");
if (refuse !== undefined) {
  process.stderr.write(`${refuse}\n`);
  process.exit(3);
}
const dieAfter = Number(opt("--fake-die-after") ?? Number.POSITIVE_INFINITY);
const slowAfter = Number(opt("--fake-slow-after") ?? Number.POSITIVE_INFINITY);
const deaf = opt("--fake-deaf");
const rewrite = argv.includes("--fake-rewrite");
const key = process.env.NEMO_SPEECH_HTTP_API_KEY ?? "";
const context = argv
  .find((a) => a.startsWith("--asr.streaming.rnnt_right_context="))
  ?.split("=")[1];
const tier = { "0": 0.08, "1": 0.16, "3": 0.32, "6": 0.56, "13": 1.12 }[context ?? ""] ?? 0.56;

const heard = (tokens: { text: string }[]) =>
  tokens.map((t) => t.text.trim()).filter((w) => w !== deaf);

interface Session {
  stream: FakeLiveStream;
  samples: number;
  /** Of the whole socket, for the faults. */
  total: number;
  transcript: string;
}

const EVENT = "conversation.item.input_audio_transcription";

const serve = () =>
  Bun.serve<Session>({
    hostname: opt("--host") ?? "127.0.0.1",
    port: Number(opt("--port")),
    fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (path === "/health") return Response.json({ status: "ok" });
      if (req.headers.get("authorization") !== `Bearer ${key}`)
        return new Response("invalid api key", { status: 401 });
      if (path !== "/v1/audio/transcriptions/realtime") return new Response("", { status: 404 });
      const data = {
        stream: new FakeLiveStream(tier, "auto"),
        samples: 0,
        total: 0,
        transcript: "",
      };
      return server.upgrade(req, { data }) ? undefined : new Response("", { status: 400 });
    },
    websocket: {
      message(ws, m) {
        const s = ws.data;
        const say = (words: string[]) => {
          for (const w of words) {
            const before = s.transcript;
            s.transcript = before === "" ? w : `${before}${rewrite ? "." : ""} ${w}`;
            ws.send(
              JSON.stringify({
                type: `${EVENT}.delta`,
                delta: s.transcript.startsWith(before)
                  ? s.transcript.slice(before.length)
                  : s.transcript,
                audio_processed: s.samples / RATE,
              }),
            );
          }
        };
        if (typeof m === "string") {
          const e = JSON.parse(m) as { type: string; session?: unknown };
          if (e.type === "session.update") log({ session: e.session });
          if (e.type !== "input_audio_buffer.commit") return;
          const last = heard(s.stream.flush());
          s.transcript = [s.transcript, ...last].filter((w) => w !== "").join(rewrite ? ". " : " ");
          ws.send(
            JSON.stringify({
              type: `${EVENT}.completed`,
              transcript: s.transcript,
              audio_processed: s.samples / RATE,
            }),
          );
          ws.send(JSON.stringify({ type: "input_audio_buffer.committed" }));
          ws.data = { ...s, stream: new FakeLiveStream(tier, "auto"), samples: 0, transcript: "" };
          return;
        }
        const pcm = new Int16Array(m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength));
        s.samples += pcm.length;
        s.total += pcm.length;
        if (s.total / RATE > dieAfter) {
          process.stderr.write("fake-nemo-speech: Metal ran out of memory\n");
          process.exit(70);
        }
        if (s.total / RATE > slowAfter) Bun.sleepSync(60_000);
        say(heard(s.stream.push(Float32Array.from(pcm, (v) => v / 32768))));
      },
    },
  });
try {
  serve();
} catch {
  process.stderr.write(`error: could not bind HTTP to 127.0.0.1:${opt("--port")}\n`);
  process.exit(1);
}

// The guard that ends the child with the app is a shell's (`GUARD`), and Windows has none: there the
// fake watches the pipe itself, so a test leaves nothing running.
if (process.platform === "win32") {
  for await (const _ of Bun.stdin.stream()) {
    // Nothing is ever sent.
  }
  process.exit(0);
}
