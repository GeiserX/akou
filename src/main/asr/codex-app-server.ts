/**
 * The `cloud` engine's Codex route (docs/DESIGN.md section 3.6): the audio goes to the model through
 * the user's own Codex sign-in (a ChatGPT plan or Codex's own API key), by way of `codex
 * app-server`, the JSON-RPC program the Codex CLI ships for apps that build on it. No key is kept
 * in akou.
 *
 * - **One process, many units.** One `codex app-server` runs for as long as the engine is loaded,
 *   and every unit is one fresh `ephemeral` thread on it with one turn: nothing is saved in the
 *   user's Codex history, and no unit hears another's audio.
 * - **Little else in the prompt.** Codex's own system prompt is replaced by akou's transcription
 *   instructions (`baseInstructions`), and the thread's config switches off web search, the user's
 *   MCP servers, skills, apps and plugins. Measured on one account, that cut a turn's input from
 *   about 13.1k tokens to about 6.6k, plus about 20 tokens per second of audio. The model's own
 *   tool list stays: no setting removes it.
 * - **The audio** is a 16 kHz 16-bit WAV written to a private temporary folder (mode 700), sent as
 *   a `localAudio` input, and deleted once the turn ends. The process runs in that folder, so no
 *   project instructions load, with a read-only sandbox and no approvals: a request the server
 *   sends back (an approval) is declined.
 * - **Failures** are told apart: no `codex` program, a Codex that is not signed in, a refused model,
 *   a usage limit, a turn that failed, no answer in time. Each is an `CodexError` with a `retry`
 *   flag, and stderr never reaches a message raw.
 *
 * OpenAI allows this sign-in for local and open-source apps, not for hosted or commercial services,
 * so the route runs only in the desktop app (`cloudRefusal`).
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The model the Codex route asks when `asr.cloud.model` is empty: it takes audio input. */
export const CODEX_AUDIO_MODEL = "gpt-6.3-astra";

/** The thread config that keeps a unit's prompt small (see the header). */
export const LEAN_CONFIG = {
  web_search: "disabled",
  mcp_servers: {},
  features: {
    apps: false,
    plugins: false,
    skills: false,
    memories: false,
    browser_use_external: false,
    code_mode_host: false,
  },
} as const;

/** How long the program may take to start and answer `initialize`. */
export const CODEX_START_MS = 30_000;

/** What a message keeps of the program's stderr. */
const STDERR_CHARS = 300;

/** A failure of the Codex route. `retry`: a second try may work (no answer, the program died). */
export class CodexError extends Error {
  override name = "CodexError";
  constructor(
    message: string,
    readonly retry: boolean,
  ) {
    super(message);
  }
}

/** What one turn used, from `thread/tokenUsage/updated`. */
export interface CodexUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface CodexTurn {
  text: string;
  usage: CodexUsage | null;
}

export interface CodexServerOptions {
  /** The program and its first arguments: `[path to codex]`; tests pass a fake. */
  command: readonly string[];
  /** akou's version, for `clientInfo`. */
  version: string;
  env?: Record<string, string | undefined>;
  /** The start's budget; tests shorten it. */
  startMs?: number;
  /** The program's pid when it starts and when it ends, so a Worker's host can kill an orphan. */
  onChild?(pid: number, alive: boolean): void;
}

type Json = Record<string, unknown>;

/** How the server answered one request. */
interface Pending {
  resolve(v: Json): void;
  reject(e: Error): void;
}

/** A running `codex app-server`, initialized and signed in. */
export class CodexAppServer {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(m: Json) => void>();
  private nextId = 1;
  private stderr = "";
  private gone: Error | null = null;
  /** The private folder the program runs in and the audio is written to. */
  readonly dir: string;

  private constructor(private readonly o: CodexServerOptions) {
    this.dir = mkdtempSync(join(tmpdir(), "akou-codex-"));
    chmodSync(this.dir, 0o700);
  }

  /** Starts the program, introduces akou, and checks the sign-in. Throws `CodexError`. */
  static async start(o: CodexServerOptions): Promise<CodexAppServer> {
    const s = new CodexAppServer(o);
    try {
      await s.open();
      return s;
    } catch (err) {
      // `close` never throws, so the start's own error is the one the caller sees.
      s.close();
      throw err;
    }
  }

  /** The account Codex is signed in with: `chatgpt` (a plan) or `apiKey`. */
  account = "";

  private async open(): Promise<void> {
    const [cmd, ...args] = this.o.command;
    if (!cmd) throw new CodexError(NOT_INSTALLED, false);
    try {
      this.proc = Bun.spawn([cmd, ...args, "app-server"], {
        cwd: this.dir,
        env: (this.o.env ?? process.env) as Record<string, string>,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch {
      throw new CodexError(NOT_INSTALLED, false);
    }
    const pid = this.proc.pid;
    this.o.onChild?.(pid, true);
    void this.readOut(this.proc.stdout as ReadableStream<Uint8Array>);
    void this.readErr(this.proc.stderr as ReadableStream<Uint8Array>);
    void this.proc.exited.then((code) => {
      this.o.onChild?.(pid, false);
      this.fail(new CodexError(`Codex stopped (exit ${code})${this.errTail()}`, true));
    });
    const budget = this.o.startMs ?? CODEX_START_MS;
    await this.request(
      "initialize",
      { clientInfo: { name: "akou", title: "akou", version: this.o.version }, capabilities: null },
      budget,
    );
    this.notify("initialized");
    const r = await this.request("account/read", {}, budget);
    const account = (r.account ?? null) as { type?: string } | null;
    if (!account?.type) throw new CodexError(NOT_SIGNED_IN, false);
    this.account = account.type;
  }

  /**
   * One unit: a fresh ephemeral thread, one turn with the audio file and the prompt, the last
   * agent message as the answer. Throws `CodexError`.
   */
  async transcribe(o: {
    model: string;
    effort: string;
    instructions: string;
    wav: Uint8Array;
    prompt: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<CodexTurn> {
    // Cancelled before the unit started: nothing is written or sent.
    if (o.signal?.aborted) throw cancelledTurn();
    const file = join(this.dir, `unit-${this.nextId}.wav`);
    writeFileSync(file, o.wav, { mode: 0o600 });
    try {
      const started = await this.request(
        "thread/start",
        {
          model: o.model,
          cwd: this.dir,
          approvalPolicy: "never",
          sandbox: "read-only",
          ephemeral: true,
          baseInstructions: o.instructions,
          config: LEAN_CONFIG,
          serviceName: "akou",
        },
        CODEX_START_MS,
      ).catch((err: Error) => {
        throw err instanceof CodexError && err.retry
          ? err
          : new CodexError(`Codex refused the model ${o.model}: ${err.message}`, false);
      });
      const thread = (started.thread as { id?: string } | undefined)?.id;
      if (!thread) throw new CodexError("Codex started no thread", true);
      return await this.turn(thread, o, file);
    } finally {
      rmSync(file, { force: true });
    }
  }

  private turn(
    thread: string,
    o: { effort: string; prompt: string; timeoutMs: number; signal?: AbortSignal },
    file: string,
  ): Promise<CodexTurn> {
    return new Promise<CodexTurn>((resolve, reject) => {
      let text = "";
      let usage: CodexUsage | null = null;
      let said = "";
      const done = (err: Error | null) => {
        clearTimeout(timer);
        off();
        o.signal?.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else resolve({ text, usage });
      };
      // clock: a deadline on a turn across the network.
      const timer = setTimeout(
        () => done(new CodexError(`no answer within ${Math.round(o.timeoutMs / 1000)} s`, true)),
        o.timeoutMs,
      );
      const onAbort = () => done(cancelledTurn());
      o.signal?.addEventListener("abort", onAbort, { once: true });
      // Cancelled while the thread started: the audio is never sent.
      if (o.signal?.aborted) return onAbort();
      const off = this.listen((m) => {
        const p = (m.params ?? {}) as Json;
        if (p.threadId !== undefined && p.threadId !== thread) return;
        if (m.method === "item/completed") {
          const item = (p.item ?? {}) as { type?: string; text?: unknown };
          if (item.type === "agentMessage" && typeof item.text === "string") text = item.text;
        } else if (m.method === "thread/tokenUsage/updated") {
          usage = usageOf(p.tokenUsage);
        } else if (m.method === "error") {
          said = errorText(p.error ?? p) || said;
        } else if (m.method === "turn/completed") {
          const t = (p.turn ?? {}) as { status?: string; error?: unknown };
          if (t.status === "completed") return done(null);
          const why =
            errorText(t.error) || said || `the turn ended ${t.status ?? "without a status"}`;
          // The program died under the turn: that failure, which a retry on a new one may fix.
          done(this.gone ?? new CodexError(why, false));
        }
      });
      if (this.gone) return done(this.gone);
      this.request(
        "turn/start",
        {
          threadId: thread,
          effort: o.effort,
          input: [
            { type: "localAudio", path: file },
            { type: "text", text: o.prompt, text_elements: [] },
          ],
        },
        o.timeoutMs,
      ).catch((err: Error) =>
        done(err instanceof CodexError ? err : new CodexError(err.message, false)),
      );
    });
  }

  /** Stops the program and removes its folder. */
  close(): void {
    this.fail(new CodexError("Codex was closed", true));
    try {
      this.proc?.kill();
    } catch {}
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // Windows may still hold the folder for the killed program; the system's temp sweep has it.
    }
  }

  /** Whether the program is still running and usable. */
  get alive(): boolean {
    return this.gone === null;
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<Json> {
    if (this.gone) return Promise.reject(this.gone);
    const id = this.nextId++;
    return new Promise<Json>((resolve, reject) => {
      // clock: a deadline on a request to a local program.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new CodexError(
            `Codex did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`,
            true,
          ),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.write({ id, method, params });
    });
  }

  private notify(method: string): void {
    this.write({ method });
  }

  private write(m: Json): void {
    try {
      const sink = this.proc?.stdin as import("bun").FileSink | undefined;
      sink?.write(`${JSON.stringify(m)}\n`);
      sink?.flush();
    } catch {
      this.fail(new CodexError(`Codex stopped${this.errTail()}`, true));
    }
  }

  private listen(fn: (m: Json) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private onMessage(m: Json): void {
    const id = typeof m.id === "number" ? m.id : null;
    if (id !== null && typeof m.method === "string") {
      // A request from the server (an approval): declined, since akou runs nothing.
      this.write(
        /approval/i.test(m.method)
          ? { id, result: { decision: "decline" } }
          : { id, error: { code: -32601, message: "akou does not handle this request" } },
      );
      return;
    }
    if (id !== null) {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (m.error)
        p.reject(new CodexError(errorText(m.error) || "Codex refused the request", false));
      else p.resolve((m.result ?? {}) as Json);
      return;
    }
    for (const fn of [...this.listeners]) fn(m);
  }

  private fail(err: Error): void {
    if (this.gone) return;
    this.gone = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    for (const fn of [...this.listeners])
      fn({
        method: "turn/completed",
        params: { turn: { status: "failed", error: { message: err.message } } },
      });
  }

  private errTail(): string {
    const t = this.stderr.trim().split("\n").at(-1)?.trim() ?? "";
    return t ? `: ${t.slice(0, STDERR_CHARS)}` : "";
  }

  private async readOut(s: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of s) {
        buf += dec.decode(chunk, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            try {
              this.onMessage(JSON.parse(line) as Json);
            } catch {}
          }
          nl = buf.indexOf("\n");
        }
      }
    } catch {}
  }

  private async readErr(s: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    try {
      for await (const chunk of s) this.stderr = (this.stderr + dec.decode(chunk)).slice(-4000);
    } catch {}
  }
}

export const NOT_INSTALLED =
  "Codex is not installed on this computer: install the Codex CLI and sign in with codex login, or set asr.cloud.route to api with a key";

export const NOT_SIGNED_IN =
  "Codex is not signed in on this computer: run codex login, or set asr.cloud.route to api with a key";

/** A turn given up because its job was cancelled. */
function cancelledTurn(): Error {
  return Object.assign(new Error("the request was given up"), { code: "cancelled" });
}

/** A JSON-RPC error's or a turn error's words. */
function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const m = (e as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return "";
}

function usageOf(u: unknown): CodexUsage | null {
  const last = (u as { last?: Record<string, unknown> } | null)?.last;
  if (!last) return null;
  const n = (k: string) => (typeof last[k] === "number" ? (last[k] as number) : 0);
  return {
    inputTokens: n("inputTokens"),
    cachedInputTokens: n("cachedInputTokens"),
    outputTokens: n("outputTokens"),
  };
}
