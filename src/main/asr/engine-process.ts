/**
 * The speech engines in processes of their own, instead of Workers of the app: one for the final pass
 * and file jobs, one for live words and dictation. A native crash then ends that process and not the
 * app, and ending it always gives its memory back, whatever it was doing. The process runs the same
 * module on the same Bun (`finalize-worker.ts`, `live-worker.ts`), and the messages are the Worker's,
 * over Bun's IPC. Two, because a job is cancelled by killing its process.
 *
 * Behind an internal switch, `AKOU_ENGINE_HOST=child`, and off: the default is `worker`. It is not a
 * setting, and the user documentation does not name it.
 *
 * - **Stopping is a kill.** Nothing is asked of the engine, so a cancel never waits for a model load
 *   or a decode. On macOS and Linux the engine leads a process group of its own and the kill takes
 *   the group, so its llama-server, diarizer or decoder go with it, reported or not. On Windows the
 *   engine alone is killed, through the handle Bun holds and never by a pid: Windows gives a pid to
 *   another program as soon as the first has gone. Bun keeps the programs it starts in a job object
 *   that ends with it, so the engine's own helpers go too, and what a helper that is itself a Bun
 *   program started. What any other helper started is in no such job, and lives on.
 * - **The engine never outlives the app.** Its stdin is a pipe only the app holds and nobody writes
 *   to. A thread of the engine waits for that pipe's end and kills the group: the engine's own event
 *   loop does not turn while a model loads or decodes, so it could not see the app go.
 * - **What a killed engine leaves on disk is removed here**: it runs no `finally`. It gets a temporary
 *   folder of its own (a call's audio passes through it), and a build it was unpacking is under its pid.
 *   When the app was killed with it, the next start of the app or of an engine removes the folder.
 * - **Long audio goes in pieces** of 4 MiB, each sent when the one before has arrived, so the
 *   channel never holds more. Near the end of the sending the app and the engine both hold the audio
 *   (230 MB for an hour); the app then lets go of its copy.
 */

import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelSpec } from "./engine.ts";

/** Where an engine runs: a Worker of this process, or a process of its own. */
export type EngineHost = "worker" | "child";

export function engineHost(env: Record<string, string | undefined> = process.env): EngineHost {
  return env.AKOU_ENGINE_HOST === "child" ? "child" : "worker";
}

/** Set for an engine process, to its temporary folder: it makes a Worker's module serve as one. */
const ENGINE_CHILD = "AKOU_ENGINE_CHILD";

/** Start of an engine's temporary folder; the pid of the app it belongs to follows. */
const TMP_PREFIX = "akou-engine-";

/** Samples in one piece of audio: 4 MiB, about 65 s. */
export const PIECE_SAMPLES = (4 << 20) / Float32Array.BYTES_PER_ELEMENT;

/**
 * How long an engine may take to confirm a piece. A copy of 4 MiB takes milliseconds, and the first
 * piece also waits for the process to start; the rest is for a machine that is slow and busy.
 */
const PIECE_MS = 60_000;

/** How long a quit waits for its live engine to be gone: under the quit's own limit for a step. */
const STOP_MS = 2_000;

const WIN = process.platform === "win32";

type ToChild =
  | { k: "audio"; at: number; total: number; samples: Float32Array }
  /** `audio`: the pieces sent before are this message's `samples`. */
  | { k: "message"; m: Record<string, unknown>; audio: boolean };
type FromChild = { k: "took" } | { k: "message"; m: unknown };

/**
 * Removes a folder that could not be removed: a program that is ending holds its files a moment
 * longer on Windows. 20 tries, 250 ms apart; nothing waits for them, and they keep no process alive.
 * Bun's `rm` takes `maxRetries` and does not retry.
 */
function removeLater(path: string, tries = 20): void {
  // clock: the pause between two tries.
  setTimeout(() => {
    void rm(path, { recursive: true, force: true }).catch(() => {
      if (tries > 1) removeLater(path, tries - 1);
    });
  }, 250).unref();
}

// ---------------------------------------------------------------------------
// The app's side

/** An engine process, with the part of a Worker's face its hosts use. */
export class EngineChild {
  onmessage: ((e: MessageEvent) => void) | null = null;
  /** The process ended without being asked to, or never started. */
  onerror: ((e: ErrorEvent) => void) | null = null;
  /** The folders its llama-server or aligner builds unpack into (`unpackDirs`). */
  unpacks: string[] = [];
  private readonly proc: Bun.Subprocess<"pipe", "inherit", "inherit"> | null = null;
  private tmp = "";
  private over = false;
  private took: (() => void) | null = null;
  private sending: Promise<void> = Promise.resolve();

  /**
   * `pieceMs` null is the live engine's: audio of one piece or less goes in its message, and nothing
   * bounds the wait for a longer one, since a model may be loading, as a Worker's host waits too.
   */
  constructor(
    module: URL,
    private readonly pieceMs: number | null = PIECE_MS,
  ) {
    void removeOrphans();
    try {
      this.tmp = mkdtempSync(join(tmpdir(), `${TMP_PREFIX}${process.pid}-`));
      this.proc = Bun.spawn([process.execPath, fileURLToPath(module)], {
        // Held open and never written to: its end tells the engine that the app is gone.
        stdin: "pipe",
        stdout: "inherit",
        stderr: "inherit",
        env: {
          ...process.env,
          TMPDIR: this.tmp,
          TMP: this.tmp,
          TEMP: this.tmp,
          [ENGINE_CHILD]: this.tmp,
        },
        serialization: "advanced",
        // A process group of its own. On Windows it would take the console away, and each program
        // the engine starts would then open one.
        detached: !WIN,
        windowsHide: true,
        ipc: (m: FromChild) => {
          if (m.k === "took") this.took?.();
          // The kill below takes the helpers. The host would signal this pid after it, when it may be
          // another program's.
          else if ((m.m as { type?: string }).type === "child") return;
          else this.onmessage?.({ data: m.m } as MessageEvent);
        },
        onExit: (_proc, code, signal) => {
          // It died by itself: what it started may live on in its group. After a kill of ours nothing
          // does, and the group's id may be another program's by now. Accepted on macOS and Linux: an
          // engine that left no helper has freed the id a moment before this one signal.
          if (!this.over) this.killTree();
          this.clean();
          this.end(`the speech engine's process ended (${signal ?? `exit ${code}`})`);
        },
      });
    } catch (err) {
      const why = `the speech engine's process did not start: ${(err as Error).message}`;
      queueMicrotask(() => {
        this.clean();
        this.end(why);
      });
    }
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** Whether it is gone, or was told to go. */
  get ended(): boolean {
    return this.over;
  }

  /** Sends `m`; a `samples` in it goes in pieces, and its buffer is emptied here, as a transfer does. */
  postMessage(m: object): void {
    this.sending = this.sending
      .then(() => this.send(m as Record<string, unknown>))
      .catch((err) => this.fail(`the speech engine's process took no job: ${err.message}`));
  }

  private async send(m: Record<string, unknown>): Promise<void> {
    const { samples, ...rest } = m;
    const audio =
      samples instanceof Float32Array && (this.pieceMs !== null || samples.length > PIECE_SAMPLES);
    if (audio) {
      try {
        for (let at = 0; at < samples.length && !this.over; at += PIECE_SAMPLES) {
          // A copy: a view is sent with the whole of its buffer.
          const piece = samples.slice(at, at + PIECE_SAMPLES);
          await this.confirmed({ k: "audio", at, total: samples.length, samples: piece });
        }
      } finally {
        // A buffer that was emptied before throws here, as a transfer to a Worker does.
        (samples.buffer as ArrayBuffer).transfer(0);
      }
    }
    if (!this.over) this.write({ k: "message", m: audio ? rest : m, audio });
  }

  /** Writes one piece and waits until the engine has it, or is over. */
  private confirmed(m: ToChild): Promise<void> {
    const ms = this.pieceMs;
    return new Promise((resolve, reject) => {
      const timer =
        ms === null
          ? undefined
          : // clock: bounds the wait for a process that lives and does not answer.
            setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms);
      this.took = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        this.write(m);
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  private write(m: ToChild): void {
    this.proc?.send(m);
  }

  /** Kills the engine and everything it started, wherever it is. No message or error follows. */
  terminate(): void {
    this.onmessage = null;
    this.onerror = null;
    this.fail("");
  }

  /**
   * `terminate`, and waits until the engine is gone and its temporary folder with it, at most `ms`:
   * on Windows the folder cannot go before the engine, and a quitting app would leave it.
   */
  async stop(ms = STOP_MS): Promise<void> {
    this.terminate();
    // clock: bounds the wait for the system to end a process.
    const end = performance.now() + ms;
    await Promise.race([this.proc?.exited, Bun.sleep(ms)]);
    while (this.tmp && existsSync(this.tmp) && performance.now() < end) {
      await rm(this.tmp, { recursive: true, force: true }).catch(() => Bun.sleep(50));
    }
  }

  /** Kills the engine and everything it started, and says `why` to `onerror`, once. */
  private fail(why: string): void {
    if (this.over) return;
    this.killTree();
    // Again when it has exited; now, since a quitting app does not wait for that.
    if (!WIN) this.clean();
    this.end(why);
  }

  private end(why: string): void {
    if (this.over) return;
    this.over = true;
    this.took?.();
    this.onerror?.({ message: why } as ErrorEvent);
  }

  private removeTmp(): void {
    if (!this.tmp) return;
    try {
      rmSync(this.tmp, { recursive: true, force: true });
    } catch {
      removeLater(this.tmp);
    }
  }

  private killTree(): void {
    const proc = this.proc;
    if (!proc) return;
    try {
      if (!WIN) return void process.kill(-proc.pid, "SIGKILL");
    } catch {
      // No such group: the engine alone, below.
    }
    try {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    } catch {
      // Windows can refuse this for a process that is ending already. The rest of the stop goes on.
    }
  }

  private clean(): void {
    this.removeTmp();
    const mine = `bin.${this.pid}.`;
    for (const dir of this.unpacks) {
      try {
        for (const f of readdirSync(dir)) {
          // Hundreds of megabytes, so not on this thread.
          if (f.startsWith(mine) && f.endsWith(".tmp")) {
            const build = join(dir, f);
            void rm(build, { recursive: true, force: true }).catch(() => removeLater(build));
          }
        }
      } catch {
        // Nothing was unpacked there.
      }
    }
  }
}

/** An engine's temporary folder: the pid of its app, then what `mkdtemp` adds. */
const TMP_NAME = new RegExp(`^${TMP_PREFIX}([1-9][0-9]*)-[A-Za-z0-9]{6}$`);

/**
 * Removes the temporary folders of engines whose app is gone, since a call's audio may be in one:
 * Windows ends an engine at one moment with its app. Never fails, and never holds this thread.
 */
export async function removeOrphans(): Promise<void> {
  try {
    const dir = tmpdir();
    for (const f of await readdir(dir, { withFileTypes: true })) {
      const pid = Number(TMP_NAME.exec(f.name)?.[1]);
      // A link by that name is not a folder of ours.
      if (!pid || !f.isDirectory()) continue;
      try {
        process.kill(pid, 0);
      } catch (err) {
        if ((err as { code?: string }).code !== "ESRCH") continue;
        const left = join(dir, f.name);
        await rm(left, { recursive: true, force: true }).catch(() => removeLater(left));
      }
    }
  } catch {
    // No temporary folder to read, so nothing of ours is in it.
  }
}

/** The folders the builds `spec` names are unpacked into on their first use (`extractBuild`). */
export function unpackDirs(spec: ModelSpec): string[] {
  const llama = [spec.final, ...(spec.fusion?.engines ?? [])];
  const dirs = llama.flatMap((e) =>
    e?.kind === "llama-server"
      ? [e.build?.dir, e.aligner?.build?.dir].filter((d) => d !== undefined)
      : [],
  );
  return spec.liveGpu?.build ? [...dirs, spec.liveGpu.build.dir] : dirs;
}

// ---------------------------------------------------------------------------
// The engine's side

/**
 * Waits for the end of stdin, then removes the engine's temporary folder and kills its process group
 * (on Windows the engine alone; its own helpers end with it, as above). Plain JavaScript in a string: the
 * packaged app ships no file for it.
 */
const WATCH = `
import { readSync, rmSync } from "node:fs";
import { workerData } from "node:worker_threads";
const b = Buffer.alloc(1);
for (;;) {
  try {
    if (readSync(0, b, 0, 1, null) === 0) break;
  } catch (err) {
    if (err.code !== "EAGAIN") break;
    Bun.sleepSync(50);
  }
}
try { rmSync(workerData.tmp, { recursive: true, force: true }); } catch {}
if (process.platform !== "win32") {
  try { process.kill(-process.pid, "SIGKILL"); } catch {}
}
process.kill(process.pid, "SIGKILL");
`;

/** Whether this process was started as an engine process on the module that asks. */
export function isEngineChild(main: boolean): boolean {
  return main && process.env[ENGINE_CHILD] !== undefined;
}

let queues = false;

/**
 * Called after each decoded piece, and after each message of the live engine. On Windows a message to
 * the app waits for the engine's event loop, and a pass that decodes piece after piece never lets it
 * turn: the progress would all come at the end. So the loop turns once here. Anywhere else messages
 * leave at once, and this does nothing.
 */
export function letMessagesLeave(): Promise<void> | undefined {
  return queues ? Bun.sleep(0) : undefined;
}

/** Serves the host's messages to `handle`; the function it returns answers them. */
export function serveEngineChild(handle: (m: unknown) => void): (m: unknown) => void {
  queues = WIN;
  const url = URL.createObjectURL(new Blob([WATCH], { type: "application/javascript" }));
  new Worker(url, { workerData: { tmp: process.env[ENGINE_CHILD] } } as WorkerOptions);
  const reply = (m: FromChild) => process.send?.(m);
  let samples: Float32Array | null = null;
  process.on("message", (x: ToChild) => {
    if (x.k === "audio") {
      samples ??= new Float32Array(x.total);
      samples.set(x.samples, x.at);
      reply({ k: "took" });
      return;
    }
    const m = x.audio ? { ...x.m, samples: samples ?? new Float32Array(0) } : x.m;
    samples = null;
    handle(m);
  });
  return (m) => reply({ k: "message", m });
}
