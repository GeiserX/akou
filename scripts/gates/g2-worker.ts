/**
 * ROADMAP G2, recognition in the packaged app: sherpa-onnx-node loads in a Bun Worker inside the
 * built bundle and transcribes a fixture, while the main thread's timer never waits 100 ms or more.
 * Run on the machine that built the app, after `scripts/build-app.ts`:
 *
 *   bun scripts/gates/g2-worker.ts --models <models dir> [--out result.json] [--worker-recorded]
 *
 * 1. The pinned recognizer is downloaded into `--models` (each file checked against
 *    src/main/asr/models.ts; an existing copy is only checked), with the same upstream clip
 *    `scripts/models-smoke.ts` uses ("Ask not what your country can do for you, ...").
 * 2. The built app is unpacked the way the smoke check does it (`unpackApp`), and
 *    `scripts/gates/g2-probe.ts` is bundled into its main folder with sherpa-onnx-node left to the
 *    app's own `node_modules`.
 * 3. The app's bundled Bun runs the probe twice. `worker`: the recognizer loads and decodes in a
 *    Worker while the main thread ticks every 1 ms; pass when the clip's words come back and the
 *    longest tick is under 100 ms. `main`, the positive control: the same decode on the main thread
 *    must leave a tick of 100 ms or more, or the measure could not see a blocked thread and the run
 *    fails.
 * 4. `child`: the recognizer in a process of its own (`g2-child.ts`). The app is opened with its own
 *    launcher, with the probe in place of its `index.js`, and starts the engine as a child on its own
 *    bundled Bun. Pass when the clip's words come back over IPC, when the engine runs on the app's
 *    Bun, when it is gone within 5 s of a hard kill of the app that finds it in the middle of a
 *    decode, and, on macOS, when the engine is no application of its own (no Dock icon) and macOS
 *    asked for no permission. `childControl`, the positive control, is the same run with a silent
 *    clip and an engine nothing ends with the app (no watch, and outside the app's job object on
 *    Windows): both checks must fail it.
 *    `childJobs` is akou's own file jobs in engine processes (`src/main/asr/engine-process.ts`), in
 *    the same app: 50 of them cancelled at random moments must leave no engine and under 20 MB in the
 *    app, the next job must be right, and a hard kill of the app must take a job in the middle of it.
 *    Needs a desktop session: on Linux, run the gate under `xvfb-run`.
 *
 * Prints one JSON object with every run and the verdict; exits 1 unless the gate passes. With
 * `--worker-recorded` a problem of the Worker runs (1 to 3) is only recorded, since a busy runner can
 * hold their timer up, and the exit says whether the child runs passed.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { downloadModels, RECOGNIZER } from "../../src/main/asr/models.ts";
import { downloadClip, readClip } from "../clip.ts";
import { type UnpackedApp, unpackApp } from "../smoke-app.ts";
import type { Cancels, ChildPlan } from "./g2-child.ts";

/**
 * About where a wait starts to be noticed. A blocked main thread waits as long as the decode,
 * 2.4 s or more in the control. One that only shares the CPU with the recognizer's two threads
 * waits a scheduler turn or two: up to 72 ms on a 4-core Windows runner (under 10 ms with no
 * recognizer running). The limit was 20 ms until 2026-10-05, which sat below that scheduler noise
 * and failed a third of the Windows runs; from then on it is 100 ms.
 */
const LIMIT_MS = 100;
const PHRASE = "ask not what your country can do for you";

/** How long the engine may outlive the app that was killed. */
const EXIT_MS = 5000;
const MAC = process.platform === "darwin";

/** What one run of the engine in a child process showed. */
interface ChildRun {
  /** The app's process, and whether its code ran in a Worker of it, as akou's does. */
  app?: { pid: number; execPath: string; worker: boolean };
  engine?: { pid: number; execPath: string; bun?: string };
  text?: string;
  loadMs?: number;
  decodeMs?: number;
  /** The engine said it was in its endless decode. */
  busy?: boolean;
  /** The engine was running just before the app was killed. */
  aliveBeforeKill?: boolean;
  /** How long the engine lived after the app was killed; null when it was still there at the end. */
  goneAfterMs?: number | null;
  /** macOS: how LaunchServices lists each process ("Foreground" has a Dock icon), or null. */
  dock?: { app: string | null; engine: string | null };
  /** macOS: the permission system's log lines during the run, and those that are prompts. */
  permissions?: { lines: number; prompts: string[]; error?: string };
  /** Only of akou's own jobs. */
  cancels?: Cancels;
  error?: string;
}

/** What is wrong with 50 cancelled jobs; empty when nothing is. */
function cancelProblems(c: Cancels | undefined): string[] {
  if (!c) return ["the cancelled jobs gave no answer"];
  const problems: string[] = [];
  if (c.cancelled !== 50) problems.push(`${c.cancelled} of 50 jobs ended as cancelled`);
  if (c.left > 0) problems.push(`${c.left} engines outlived their cancel`);
  if (!(c.grewMb < 20)) problems.push(`the app grew ${c.grewMb} MB over 50 cancels`);
  if (!heard(c)) problems.push(`the job after the cancels did not hear the clip: ${c.text}`);
  return problems;
}

/** What is wrong with a run of the engine in a child process; empty when it passes. */
function childProblems(r: ChildRun, bun: string): string[] {
  if (r.error || !r.app || !r.engine) return [`the child run failed: ${r.error ?? "no engine"}`];
  const problems: string[] = [];
  if (!r.app.worker) problems.push("the app's code did not run in a Worker, as akou's does");
  for (const [who, path] of [
    ["app", r.app.execPath],
    ["engine", r.engine.execPath],
  ] as const) {
    // `native`, since a Windows runner's temporary folder has a short name (`RUNNER~1`) too.
    if (!existsSync(path) || realpathSync.native(path) !== realpathSync.native(bun)) {
      problems.push(`the ${who} ran on ${path}, not on the packaged app's Bun`);
    }
  }
  if (!heard(r)) problems.push(`the child did not hear the clip: ${r.text}`);
  if (!r.busy) problems.push("the engine was not decoding when the app was killed");
  if (!r.aliveBeforeKill) problems.push("the engine was gone before the app was killed");
  if (typeof r.goneAfterMs !== "number" || r.goneAfterMs > EXIT_MS) {
    problems.push(`the engine was still running ${EXIT_MS} ms after the app was killed`);
  }
  if (r.dock) {
    if (r.dock.app !== "Foreground") {
      problems.push(
        `LaunchServices lists the app as ${r.dock.app}, so the Dock check sees nothing`,
      );
    }
    if (r.dock.engine !== null) problems.push(`the engine is an application: ${r.dock.engine}`);
  }
  if (r.permissions) {
    if (r.permissions.error || r.permissions.lines === 0) {
      problems.push(
        `the permission system's log could not be read: ${r.permissions.error ?? "no lines"}`,
      );
    }
    if (r.permissions.prompts.length > 0) {
      problems.push(`macOS asked for a permission: ${r.permissions.prompts.join("; ")}`);
    }
  }
  return problems;
}

const heard = (r: { text?: string }) =>
  (r.text ?? "")
    .toLowerCase()
    .replace(/[^a-z ]/g, "")
    .includes(PHRASE);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The program `pid` runs, asked of the system; empty when it cannot say. */
function programOf(pid: number): string {
  const [cmd, ...args] = MAC
    ? ["ps", "-o", "comm=", "-p", String(pid)]
    : process.platform === "win32"
      ? ["powershell", "-NoProfile", "-Command", `(Get-Process -Id ${pid}).Path`]
      : ["readlink", `/proc/${pid}/exe`];
  return spawnSync(cmd as string, args, { encoding: "utf8" }).stdout?.trim() ?? "";
}

async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) return false;
    await Bun.sleep(20);
  }
  return true;
}

/** How LaunchServices lists `pid`: "Foreground" for an app in the Dock, null when it does not list it. */
function launchServicesType(pid: number): string | null {
  const r = spawnSync("lsappinfo", ["info", "-only", "ApplicationType", String(pid)], {
    encoding: "utf8",
  });
  if (r.status !== 0) return `unknown: ${r.error?.message ?? r.stderr.trim()}`;
  return /"ApplicationType"="([^"]+)"/.exec(r.stdout)?.[1] ?? null;
}

/**
 * Who signed the app's Bun: the Developer ID's team on a release, "not set" on an ad-hoc build. It
 * says which program ran. The bundle around it holds the probe, so its own seal is broken.
 */
function signedBy(bun: string): string | null {
  const r = spawnSync("/usr/bin/codesign", ["-dv", bun], { encoding: "utf8" });
  return /^TeamIdentifier=(.*)$/m.exec(r.stderr)?.[1] ?? null;
}

/**
 * The permission system's log since `start`: how many lines, and the ones that put up a prompt. The
 * prompts are those of the whole machine, so another program's prompt fails the gate too.
 */
function permissionLog(start: Date): NonNullable<ChildRun["permissions"]> {
  const p = (n: number) => String(n).padStart(2, "0");
  const at = `${start.getFullYear()}-${p(start.getMonth() + 1)}-${p(start.getDate())} ${p(start.getHours())}:${p(start.getMinutes())}:${p(start.getSeconds())}`;
  const r = spawnSync(
    "/usr/bin/log",
    ["show", "--start", at, "--style", "compact", "--predicate", 'subsystem == "com.apple.TCC"'],
    { encoding: "utf8", maxBuffer: 1 << 28 },
  );
  const lines = (r.stdout ?? "").split("\n").filter((l) => l.includes("com.apple.TCC"));
  // A query that broke off can lack the very line with the prompt.
  const failed = r.error?.message ?? (r.status === 0 ? "" : `exit ${r.status}: ${r.stderr.trim()}`);
  return {
    ...(failed ? { error: failed.slice(0, 300) } : {}),
    lines: lines.length,
    prompts: lines.filter((l) => l.includes("AUTHREQ_PROMPTING")).map((l) => l.slice(0, 300)),
  };
}

/** Opens the unpacked app, whose `index.js` is the probe, and kills it under a busy engine. */
async function runChild(app: UnpackedApp, plan: ChildPlan, log: string): Promise<ChildRun> {
  const out: ChildRun = {};
  const env = { ...process.env, AKOU_G2_CHILD: JSON.stringify(plan) };
  const started = new Date();
  const events = () =>
    existsSync(plan.out)
      ? readFileSync(plan.out, "utf8")
          .split("\n")
          .slice(0, -1)
          .map((l) => JSON.parse(l) as { event: string } & Record<string, unknown>)
      : [];
  const seen = (event: string) => events().find((e) => e.event === event);
  let launcher: ChildProcess | undefined;
  const stop = () => {
    const ours = [seen("host")?.pid, seen("ready")?.pid].filter((pid) => typeof pid === "number");
    for (const pid of ours) if (alive(pid)) process.kill(pid, "SIGKILL");
    launcher?.kill("SIGKILL");
    return ours;
  };
  // A cancelled gate skips `finally`, and nothing else ends an app that was opened on its own.
  const cancelled = () => {
    stop();
    process.exit(1);
  };
  process.on("SIGINT", cancelled).on("SIGTERM", cancelled);
  try {
    if (MAC) {
      // Through LaunchServices, as a person opens it: the app is what macOS checks grants for.
      const bundle = join(app.app, "..");
      const r = spawnSync(
        "open",
        ["-n", "-g", "-a", bundle, "--env", `AKOU_G2_CHILD=${env.AKOU_G2_CHILD}`],
        { encoding: "utf8" },
      );
      if (r.status !== 0) return { error: `the app does not open: ${r.stderr.trim()}` };
    } else {
      const exe = process.platform === "win32" ? ".exe" : "";
      const fd = openSync(log, "a");
      launcher = spawn(join(app.app, "bin", `launcher${exe}`), [], {
        env,
        stdio: ["ignore", fd, fd],
      });
      closeSync(fd);
    }
    const ended = () => !!(seen("text") ?? seen("error") ?? seen("exit"));
    const answered = await until(ended, 420_000);
    const said = <T>(event: string) => {
      const e = seen(event);
      if (!e) return undefined;
      const { event: _, ...rest } = e;
      return rest as T;
    };
    out.app = said("host");
    out.engine = said("ready");
    Object.assign(out, said("text"), said("error"));
    if (plan.jobs) out.cancels = said("cancels");
    if (plan.jobs && out.engine) out.engine.execPath = programOf(out.engine.pid);
    if (!answered) out.error = "the engine gave no answer in 420 s";
    else if (!seen("text")) out.error ??= `the engine ended: ${JSON.stringify(said("exit"))}`;
    if (!out.app || !out.engine) {
      const tail = existsSync(log) ? readFileSync(log, "utf8").trim().slice(-800) : "";
      out.error = `${out.error ?? "the app did not start"} ${tail}`.trim();
      return out;
    }
    // Into the engine's endless decode, 500 ms after its answer.
    out.busy = await until(() => !!seen("busy"), 120_000);
    const { pid } = out.engine;
    if (MAC) {
      out.dock = { app: launchServicesType(out.app.pid), engine: launchServicesType(pid) };
      out.permissions = permissionLog(started);
    }
    // akou's long job ended before the kill, so its engine sat idle.
    if (seen("done")) out.busy = false;
    out.aliveBeforeKill = alive(pid);
    const t = performance.now();
    process.kill(out.app.pid, "SIGKILL");
    const gone = await until(() => !alive(pid), EXIT_MS);
    out.goneAfterMs = gone ? Math.round(performance.now() - t) : null;
    return out;
  } finally {
    const ours = stop();
    await until(() => !ours.some(alive), EXIT_MS);
    process.off("SIGINT", cancelled).off("SIGTERM", cancelled);
  }
}

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const dir = opt("--models");
if (!dir)
  throw new Error("usage: bun scripts/gates/g2-worker.ts --models <dir> [--out result.json]");

// The download guard is off only here: `env` replaces the process environment, which has CI set.
const allow = { env: {} };
// akou's own jobs cut the clip at its silences.
await downloadModels(dir, [RECOGNIZER, "silero-vad"], allow);
const wav = await downloadClip(dir);

const work = mkdtempSync(join(tmpdir(), "akou-g2-"));
try {
  const clip = join(work, "clip.f32");
  writeFileSync(clip, readClip(wav));

  const app = unpackApp(work);
  if (typeof app === "string") throw new Error(app);
  const bundle = async (name: string) => {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, `${name}.ts`)],
      target: "bun",
      format: "esm",
      // Loaded from the app's own node_modules, beside the probe, as the app's Workers load it.
      external: ["sherpa-onnx-node", "transcribe-cpp"],
    });
    if (!built.success || !built.outputs[0])
      throw new Error(`the probe does not build: ${built.logs}`);
    const js = join(app.main, `${name}.js`);
    await Bun.write(js, built.outputs[0]);
    return js;
  };
  const probe = await bundle("g2-probe");

  // Each takes seconds. A stalled one must leave the child runs their time in the CI step.
  const run = (mode: "worker" | "main") => {
    const r = spawnSync(app.bun, [probe, dir, clip, mode], { encoding: "utf8", timeout: 120_000 });
    try {
      return JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      return { mode, error: `exit ${r.status}: ${(r.stderr || r.stdout).trim().slice(-800)}` };
    }
  };
  const inWorker = run("worker");
  const onMain = run("main");

  // The app's own main process from here on: this unpacked copy is no longer akou.
  copyFileSync(await bundle("g2-child"), join(app.main, "index.js"));
  const child = (name: string, broken: boolean, jobs = false) =>
    runChild(
      app,
      { models: resolve(dir), clip, out: join(work, `${name}.jsonl`), broken, jobs },
      join(work, `${name}.log`),
    );
  const inChild = await child("child", false);
  const childControl = await child("child-control", true);
  const childJobs = await child("child-jobs", false, true);

  const inWorkers: string[] = [];
  if (inWorker.error) inWorkers.push(`the Worker run failed: ${inWorker.error}`);
  else {
    if (!heard(inWorker)) inWorkers.push(`the Worker did not hear the clip: ${inWorker.text}`);
    if (!(inWorker.tickMsMax < LIMIT_MS)) {
      inWorkers.push(`the main thread waited ${inWorker.tickMsMax} ms, not under ${LIMIT_MS}`);
    }
  }
  if (onMain.error) inWorkers.push(`the control run failed: ${onMain.error}`);
  else if (!(onMain.tickMsMax >= LIMIT_MS)) {
    inWorkers.push(
      `control: a decode on the main thread left a longest tick of ${onMain.tickMsMax} ms, so the measure cannot see a blocked thread`,
    );
  }

  const inChildren = [
    ...childProblems(inChild, app.bun),
    ...[...childProblems(childJobs, app.bun), ...cancelProblems(childJobs.cancels)].map(
      (p) => `akou's jobs: ${p}`,
    ),
  ];
  const caught = childProblems(childControl, app.bun);
  for (const what of ["did not hear the clip", "was still running"]) {
    if (!caught.some((p) => p.includes(what))) {
      inChildren.push(
        `control: a child with a silent clip and no watch was not caught by "${what}": ${caught.join("; ") || "no problem found"}`,
      );
    }
  }

  // An engine that sits idle outlives its app too, so the control only counts in the middle of a decode.
  if (!childControl.busy || !childControl.aliveBeforeKill) {
    inChildren.push("control: the engine was not decoding when the app was killed");
  }

  const problems = [...inWorkers, ...inChildren];
  const result = {
    gate: "G2",
    platform: `${process.platform}-${process.arch}`,
    ...(MAC ? { signedBy: signedBy(app.bun) } : {}),
    model: RECOGNIZER,
    limitMs: LIMIT_MS,
    worker: inWorker,
    control: onMain,
    child: inChild,
    childJobs,
    childControl: { ...childControl, problems: caught },
    verdict: problems.length === 0 ? "pass" : "fail",
    childVerdict: inChildren.length === 0 ? "pass" : "fail",
    problems,
  };
  const text = JSON.stringify(result, null, 2);
  const out = opt("--out");
  if (out) writeFileSync(out, `${text}\n`);
  console.log(text);
  const failing = argv.includes("--worker-recorded") ? inChildren : problems;
  if (failing.length > 0) process.exitCode = 1;
} finally {
  // Windows holds a program's files for a moment after it was killed.
  for (let tries = 0; tries < 40 && existsSync(work); tries++) {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      await Bun.sleep(250);
    }
  }
  if (existsSync(work)) console.error(`left behind: ${work}`);
}
