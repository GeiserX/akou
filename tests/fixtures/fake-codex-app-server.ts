/**
 * A stand-in for `codex app-server` (src/main/asr/codex-app-server.ts): the JSON-RPC lines on stdin
 * and stdout, with no network and no model. Run as `bun fake-codex-app-server.ts app-server`.
 *
 * - `--mode=` or `FAKE_CODEX_MODE`: `ok` (the default), `signed-out` (no account), `bad-model` (`thread/start`
 *   refused), `limit` (the turn fails with a usage limit), `die-once` (the first process to get a
 *   turn exits under it; the next answers), `silent` (never answers a turn), `blank` (an empty
 *   answer), `slow-start` (answers `initialize` after 1 s), `slow-turn` (answers each turn after
 *   300 ms, and logs `{"answered": threadId}` as it does).
 * - `--log=` or `FAKE_CODEX_LOG`: a file each request is appended to as one JSON line, with `audio` set to the
 *   size of the `localAudio` file at the time of the turn (-1 when it was not there), and one
 *   `{"started": pid}` line per process.
 * - `--text=` or `FAKE_CODEX_TEXT`: the answer, default `Hola, mundo.`; ` [laughs]` is added when the
 *   instructions ask for cues.
 *
 * It answers the way Codex 0.177 does: `item/completed` with an `agentMessage`, then
 * `thread/tokenUsage/updated`, then `turn/completed`.
 */

import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";

/** `--mode=…`, `--log=…` and `--text=…` before `app-server` win over the environment. */
function arg(name: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a?.slice(name.length + 3);
}

const mode = arg("mode") ?? process.env.FAKE_CODEX_MODE ?? "ok";
const log = arg("log") ?? process.env.FAKE_CODEX_LOG;
const text = arg("text") ?? process.env.FAKE_CODEX_TEXT ?? "Hola, mundo.";
const threads = new Map<string, { instructions: string }>();
let n = 0;

function out(m: unknown): void {
  process.stdout.write(`${JSON.stringify(m)}\n`);
}

function record(m: unknown): void {
  if (log) appendFileSync(log, `${JSON.stringify(m)}\n`);
}

record({ started: process.pid, args: process.argv.slice(2) });

// biome-ignore lint/suspicious/noExplicitAny: requests are read field by field.
function handle(m: any): void {
  const { id, method, params } = m;
  if (method === "turn/start") {
    const audio = params.input?.find((i: { type: string }) => i.type === "localAudio")?.path;
    record({ method, params, audio: audio && existsSync(audio) ? statSync(audio).size : -1 });
  } else {
    record({ method, params });
  }
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      if (mode === "slow-start") {
        setTimeout(() => out({ id, result: { userAgent: "fake-codex/0.177.1" } }), 1000);
        return;
      }
      out({ id, result: { userAgent: "fake-codex/0.177.1" } });
      return;
    case "account/read":
      out({
        id,
        result:
          mode === "signed-out"
            ? { account: null, requiresOpenaiAuth: true }
            : {
                account: { type: "chatgpt", email: null, planType: "plus" },
                requiresOpenaiAuth: true,
              },
      });
      return;
    case "thread/start": {
      if (mode === "bad-model") {
        out({ id, error: { code: -32600, message: `model ${params.model} is not available` } });
        return;
      }
      const tid = `thr_${++n}`;
      threads.set(tid, { instructions: params.baseInstructions ?? "" });
      out({ id, result: { thread: { id: tid } } });
      return;
    }
    case "turn/start": {
      const threadId = params.threadId;
      out({ id, result: { turn: { id: `turn_${n}`, status: "inProgress" } } });
      if (mode === "silent") return;
      if (mode === "die-once" && log) {
        const flag = `${log}.died`;
        if (!existsSync(flag)) {
          writeFileSync(flag, "1");
          process.exit(3);
        }
      }
      if (mode === "limit") {
        out({
          method: "error",
          params: { threadId, error: { message: "You've hit your usage limit." } },
        });
        out({
          method: "turn/completed",
          params: {
            threadId,
            turn: { status: "failed", error: { message: "You've hit your usage limit." } },
          },
        });
        return;
      }
      if (mode === "slow-turn") {
        setTimeout(() => {
          record({ answered: threadId });
          answer(threadId);
        }, 300);
        return;
      }
      answer(threadId);
      return;
    }
    default:
      out({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

/** A turn's answer, the way Codex 0.177 sends it. */
function answer(threadId: string): void {
  const cues = threads.get(threadId)?.instructions.includes("[laughs]") ?? false;
  const said = mode === "blank" ? "  " : cues ? `${text} [laughs]` : text;
  out({
    method: "item/completed",
    params: { threadId, item: { type: "agentMessage", text: said } },
  });
  out({
    method: "thread/tokenUsage/updated",
    params: {
      threadId,
      tokenUsage: { last: { inputTokens: 6800, cachedInputTokens: 4600, outputTokens: 20 } },
    },
  });
  out({ method: "turn/completed", params: { threadId, turn: { status: "completed" } } });
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let nl = buf.indexOf("\n");
  while (nl >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) handle(JSON.parse(line));
    nl = buf.indexOf("\n");
  }
});
process.stdin.on("end", () => process.exit(0));
