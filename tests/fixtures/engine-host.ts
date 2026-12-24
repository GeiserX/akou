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
  // The engines, and the program each of them started, until each is seen gone. Asking for all the
  // pids at the end would count strangers: Windows gives a pid out again within seconds.
  let running: string[] = [];
  let read = 0;
  const look = () => {
    const all = lines();
    for (const l of all.slice(read)) {
      const [what, pid, , kid] = l.split(" ");
      if (what === "engine") running.push(pid as string, kid as string);
    }
    read = all.length;
    running = running.filter((pid) => {
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch {
        return false;
      }
    });
  };
  const watch = setInterval(look, 50);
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
  const folders = () =>
    lines().filter((l) => l.startsWith("engine ") && existsSync(l.split(" ").slice(4).join(" ")))
      .length;
  // Read before it is asked: the last engine, killed just now, may not have been seen yet.
  look();
  for (let i = 0; i < 100 && running.length + folders() > 0; i++) {
    await Bun.sleep(50);
    look();
  }
  clearInterval(watch);
  const left = running.length;
  for (const pid of running) process.kill(Number(pid), "SIGKILL");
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
