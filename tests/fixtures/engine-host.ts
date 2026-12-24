/**
 * An app of its own, for the tests that kill or measure one (tests/engine-child.test.ts). It runs
 * file jobs in engine processes (`JobWorker`, host `child`) and prints JSON lines.
 *
 *   bun tests/fixtures/engine-host.ts hold <spec JSON>      one long job, until it is killed
 *   bun tests/fixtures/engine-host.ts cancels <spec JSON>   55 jobs cancelled at random moments
 */

import { existsSync, readFileSync } from "node:fs";
import type { ModelSpec } from "../../src/main/asr/engine.ts";
import { JobWorker } from "../../src/main/asr/finalize-worker.ts";
import { concat, silence, speak } from "./asr-fake.ts";

const [mode, json] = process.argv.slice(2) as [string, string];
const spec = JSON.parse(json) as ModelSpec & { options: { events: string } };
const say = (m: object) => console.log(JSON.stringify(m));
const w = new JobWorker(spec, undefined, undefined, "child");
const clip = () => concat(silence(0.3), speak(["deploy", "today"]), silence(0.5));
const job = () => w.run({ samples: clip(), diarize: false, decode: null });
const rss = () => {
  Bun.gc(true);
  return process.memoryUsage.rss();
};
const lines = () =>
  existsSync(spec.options.events)
    ? readFileSync(spec.options.events, "utf8").split("\n").slice(0, -1)
    : [];

if (mode === "hold") {
  say({ host: process.pid });
  await job();
} else {
  // Where each cancel landed, read from what the cancelled engine wrote before it went.
  const landed = { start: 0, load: 0, decode: 0 };
  let before = 0;
  for (let i = 0; i < 55; i++) {
    // The first five settle the process; the growth is counted from there.
    if (i === 5) before = rss();
    const from = lines().length;
    const run = job().then(
      () => "done",
      (e: Error) => e.message,
    );
    await Bun.sleep(Math.random() * 400);
    w.cancel("cancelled at random");
    const said = await run;
    if (said !== "cancelled at random") say({ unexpected: said });
    const wrote = lines().slice(from);
    const at = wrote.some((l) => l.startsWith("loaded"))
      ? "decode"
      : wrote.some((l) => l.startsWith("load "))
        ? "load"
        : "start";
    if (i >= 5) landed[at]++;
  }
  const after = rss();
  // The engines, and the program each of them started.
  const alive = () =>
    lines()
      .filter((l) => l.startsWith("engine "))
      .flatMap((l) => [l.split(" ")[1], l.split(" ")[3]])
      .filter((pid) => {
        try {
          process.kill(Number(pid), 0);
          return true;
        } catch {
          return false;
        }
      }).length;
  const folders = () =>
    lines().filter((l) => l.startsWith("engine ") && existsSync(l.split(" ").slice(4).join(" ")))
      .length;
  for (let i = 0; i < 100 && alive() + folders() > 0; i++) await Bun.sleep(50);
  const left = alive();
  const kept = folders();
  const next = await job();
  w.close();
  say({
    landed,
    left,
    kept,
    grewMb: (after - before) / 1e6,
    next: next.segments.map((s) => s.text),
  });
  process.exit(0);
}
