/**
 * ROADMAP G2, the engine in a process of its own, inside the packaged app. `g2-worker.ts` bundles
 * this file twice into an unpacked copy of the app: as `g2-child.js`, and over the app's own
 * `index.js`, then opens the app with its own launcher. Three roles in one file:
 *
 * - **host**: the app's `index.js`, so it runs where akou's code runs, in the Worker ElectroBun
 *   starts while the main thread sits in the window toolkit's loop. It starts the engine with the
 *   Bun the app runs on, sends it the clip over Bun's IPC, and writes what happens to `out`, one
 *   JSON line per event.
 * - **engine**: the child. It loads the recognizer (`SherpaModels`, Parakeet), answers with the
 *   clip's text, then decodes without a pause until it is killed: a busy engine's event loop never
 *   turns, so it cannot see its channel close.
 * - **watch**: a Worker of the engine that waits on the child's stdin, a pipe only the app holds.
 *   The pipe ends when the app does, however it died, and the watch ends the engine.
 *
 * With `broken` (the control) the clip is silence and the engine starts no watch, so the gate's
 * checks of the text and of the exit must both fail. Its decode ends by itself after a while, so a
 * gate that is cut short leaves nothing behind.
 */

import { appendFileSync, readFileSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { workerData } from "node:worker_threads";
import { RECOGNIZER } from "../../src/main/asr/models.ts";
import { SherpaModels } from "../../src/main/asr/sherpa.ts";

/** What the gate asks of the host, as JSON in `AKOU_G2_CHILD`. */
export interface ChildPlan {
  models: string;
  /** The clip: 32-bit floats at 16 kHz. */
  clip: string;
  /** Where the host writes its events. */
  out: string;
  broken: boolean;
}

type ToEngine = {
  models: string;
  cacheDir: string;
  samples: Float32Array;
  broken: boolean;
  /** The host's event file: a busy engine cannot count on its messages leaving. */
  out: string;
};
type FromEngine =
  | { event: "ready"; pid: number; execPath: string; bun: string }
  | { event: "text"; text: string; loadMs: number; decodeMs: number }
  | { event: "error"; error: string };

const WATCH = "akou-g2-watch";

/** How long the engine stays busy when nothing ends it. */
const BUSY_MS = 180_000;

/** Returns once stdin ends. */
function untilStdinEnds(): void {
  const b = Buffer.alloc(1);
  for (;;) {
    try {
      if (readSync(0, b, 0, 1, null) === 0) return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      // Windows answers a pipe whose writer is gone with EOF or EPIPE.
      if (code !== "EAGAIN") return;
      Bun.sleepSync(50);
    }
  }
}

function engine(): void {
  const send = (m: FromEngine) => process.send?.(m);
  process.on("message", (m: ToEngine) => {
    try {
      if (!m.broken) {
        new Worker(new URL(import.meta.url).href, { workerData: WATCH } as WorkerOptions);
      }
      const t0 = performance.now();
      const sherpa = new SherpaModels({ dir: m.models, cacheDir: m.cacheDir });
      const prepared = sherpa.prepare({
        model: RECOGNIZER,
        entries: [],
        dropped: [],
        warnings: [],
      });
      const t1 = performance.now();
      const { text } = prepared.recognizer.decode(m.samples, prepared.arg);
      const ms = (x: number) => Math.round(x);
      send({ event: "text", text, loadMs: ms(t1 - t0), decodeMs: ms(performance.now() - t1) });
      // Time for the answer to leave, then busy until it is killed.
      setTimeout(() => {
        const end = performance.now() + BUSY_MS;
        prepared.recognizer.decode(m.samples, prepared.arg);
        appendFileSync(m.out, `${JSON.stringify({ event: "busy" })}\n`);
        while (performance.now() < end) prepared.recognizer.decode(m.samples, prepared.arg);
        process.exit(1);
      }, 500);
    } catch (err) {
      send({ event: "error", error: (err as Error).message });
    }
  });
  send({ event: "ready", pid: process.pid, execPath: process.execPath, bun: Bun.version });
}

function host(plan: ChildPlan): void {
  const write = (m: object) => appendFileSync(plan.out, `${JSON.stringify(m)}\n`);
  const isWorker = !Bun.isMainThread;
  write({ event: "host", pid: process.pid, execPath: process.execPath, worker: isWorker });
  const b = readFileSync(plan.clip);
  const samples = plan.broken
    ? new Float32Array(b.byteLength / 4)
    : new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4).slice();
  try {
    Bun.spawn([process.execPath, join(import.meta.dir, "g2-child.js"), "engine"], {
      // Held open and never written to: the engine's watch reads its end.
      stdin: "pipe",
      stdout: "ignore",
      stderr: "inherit",
      // Its own group on macOS and Linux, so a kill of the group takes what the engine started.
      // On Windows a child that is not detached is in a job object that ends with the app, watch or
      // no watch, so the control leaves it.
      detached: process.platform !== "win32" || plan.broken,
      windowsHide: true,
      ipc(m: FromEngine, child) {
        write(m);
        if (m.event === "ready") {
          const { models, broken, out } = plan;
          // The cache goes with the gate's own work folder.
          const cacheDir = dirname(plan.out);
          child.send({ models, cacheDir, samples, broken, out } satisfies ToEngine);
        }
      },
      onExit(_child, code, signal) {
        write({ event: "exit", code, signal });
      },
    });
  } catch (err) {
    write({ event: "error", error: `the engine did not start: ${(err as Error).message}` });
  }
}

if (!Bun.isMainThread && workerData === WATCH) {
  untilStdinEnds();
  process.kill(process.pid, "SIGKILL");
} else if (process.argv[2] === "engine") engine();
else if (process.env.AKOU_G2_CHILD) host(JSON.parse(process.env.AKOU_G2_CHILD) as ChildPlan);
