/**
 * Drives the installed Linux app as its user would (docs/CI-CD.md CI-31). `scripts/linux/check.sh`
 * runs it with the app's own Bun, inside a desktop session with virtual sound devices
 * (`scripts/capture-rig.sh pipewire`):
 *
 *   bun scripts/linux/check.ts starts|full|wayland|xwayland <results folder>
 *
 * - `starts`: the launcher starts, `akou status` answers and the window shows, or exit 1 with what
 *   the launcher printed. check.sh also runs it with a library hidden, where it must fail.
 * - `full`: `starts`, a drawn window of the class the desktop entry names, and a call recorded by
 *   the real helper: the mic tone on the left, the call tone on the right, a spoken clip read live
 *   and again by the final pass. Then a clean quit, and the command a desktop shortcut runs, from
 *   a closed app: it records, then stops.
 * - `wayland` and `xwayland`: `starts` under a Wayland compositor, the window on Wayland itself or,
 *   as on GNOME and KDE, through XWayland (DK-W1), where the app must hold no hotkey and say why,
 *   and the same command must record and stop.
 *
 * Everything asserted is written to `<results folder>/<mode>.json`, with the times.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TOGGLE_COMMAND } from "../../src/main/window/hotkey.ts";
import { bursts, CALL_HZ, MIC_HZ, toneRuns } from "../../tests/capture-live.ts";
import { stereoWav } from "../../tests/fixtures/audio.ts";

const PREFIX = "/usr/lib/akou";
const LAUNCHER = `${PREFIX}/bin/launcher`;
const HELPER = `${PREFIX}/Resources/app/bun/akou-capture`;
const CONFIG = join(homedir(), ".config", "akou");
const PHRASE = "ask not what your country can do for you";

const [mode, out] = process.argv.slice(2) as [string, string];
const result: Record<string, unknown> = {};
const problems: string[] = [];
function check(ok: boolean, what: string, detail: unknown = ""): boolean {
  const more =
    detail === "" ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${more}`);
  if (!ok) problems.push(what);
  return ok;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T, ms: number, every = 100): Promise<T | null> {
  const end = performance.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (performance.now() > end) return null;
    await sleep(every);
  }
}
function run(cmd: string, args: string[], input?: { encoding: "buffer" }) {
  return spawnSync(cmd, args, { timeout: 60_000, maxBuffer: 1 << 28, ...input });
}
// biome-ignore lint/suspicious/noExplicitAny: the API's replies, read field by field below
type Json = any;
function akou(...args: string[]): { code: number | null; text: string; json: Json } {
  const r = run("akou", args);
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  let json: Json = null;
  try {
    json = JSON.parse(String(r.stdout));
  } catch {}
  return { code: r.status, text, json };
}
const status = () => {
  const r = akou("status", "--json");
  return r.code === 0 ? r.json : null;
};
const live = () => !!status()?.live;

/** The processes running from the installed folder, but this one: `[pid, resident KB, command]`. */
function running(): { pid: number; rssKb: number; cmd: string }[] {
  return readdirSync("/proc")
    .filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid)
    .flatMap((p) => {
      try {
        if (!readlinkSync(`/proc/${p}/exe`).startsWith(`${PREFIX}/`)) return [];
        const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1] ?? 0;
        const cmd = readFileSync(`/proc/${p}/cmdline`, "utf8").replaceAll("\0", " ").trim();
        return [{ pid: Number(p), rssKb: Number(rss), cmd }];
      } catch {
        return []; // it ended meanwhile
      }
    });
}

const LOG = join(homedir(), "launcher.log");
let app: ChildProcess | null = null;

/** Starts the app as its desktop entry does; true once it answers and its window shows. */
async function starts(label: string): Promise<{ id: string; ms: number; t0: number } | null> {
  const log = openSync(LOG, "w");
  const t0 = performance.now();
  // xdotool sees X11 windows only. For a Wayland one, the app's own protocol log names it (DK-W1).
  const onWayland = mode === "wayland";
  const env = onWayland ? { ...process.env, WAYLAND_DEBUG: "client" } : process.env;
  app = spawn(LAUNCHER, [], { stdio: ["ignore", log, log], env });
  closeSync(log);
  const ended = () => app?.exitCode !== null || app?.signalCode !== null;
  const id = await until(() => {
    if (ended()) return "ended";
    if (onWayland) {
      const said = readFileSync(LOG, "utf8");
      const named = (what: string) =>
        new RegExp(`xdg_toplevel[@#]\\d+\\.${what}\\("akou"\\)`).test(said);
      return named("set_title") && named("set_app_id") ? "wayland" : "";
    }
    const r = run("xdotool", ["search", "--onlyvisible", "--name", "^akou"]);
    return String(r.stdout).trim().split("\n")[0] ?? "";
  }, 60_000);
  const ms = Math.round(performance.now() - t0);
  const answers = id !== "ended" && (await until(status, 30_000));
  if (!id || id === "ended" || !answers) {
    check(
      false,
      `${label}: the app starts`,
      id === "ended" ? `it ended with ${app.exitCode}` : `window ${id}, status ${!!answers}`,
    );
    console.log(readFileSync(LOG, "utf8").split("\n").slice(-40).join("\n"));
    return null;
  }
  check(true, `${label}: the window shows and akou status answers`, `${ms} ms to the window`);
  return { id, ms, t0 };
}

/** `akou quit`: the launcher ends with 0 and nothing of akou's stays, running or on disk. */
async function quits(label: string): Promise<void> {
  // Not `run`, which blocks: the launcher is this process's child, and until it is reaped here
  // `akou quit` still sees it and waits for it.
  const child = spawn("akou", ["quit"], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (said += d));
  const code = await new Promise((done) => child.on("close", done));
  check(code === 0, `${label}: akou quit`, said.trim());
  const gone = await until(() => running().length === 0, 20_000);
  check(!!gone, `${label}: no process is left`, gone ? "" : running());
  check(!existsSync(join(CONFIG, "runtime.json")), `${label}: runtime.json is gone`);
  if (app) {
    const mine = app;
    await until(() => mine.exitCode !== null || mine.signalCode !== null, 5000);
    check(
      mine.exitCode === 0,
      `${label}: the launcher exits 0`,
      String(mine.exitCode ?? mine.signalCode),
    );
    app = null;
  }
}

/** The command a desktop's own shortcut runs, twice: it records, then stops. */
async function toggles(label: string): Promise<void> {
  const press = () => run("sh", ["-c", TOGGLE_COMMAND]);
  const t0 = performance.now();
  const first = press();
  const ms = Math.round(performance.now() - t0);
  if (!check(live(), `${label}: the shortcut's command starts a recording`, `${ms} ms`))
    console.log(`${first.stdout}${first.stderr}`);
  await sleep(1500);
  const second = press();
  const after = status();
  const idle = second.status === 0 && !!after && after.live === null;
  if (!check(idle, `${label}: the same command stops it`, idle ? "" : `exit ${second.status}`))
    console.log(`${second.stdout}${second.stderr}`);
  result[`${label} toggle ms`] = ms;
}

/** A real call through the virtual devices: which tone is on which side, and the words. */
async function records(): Promise<void> {
  const started = akou("start", "-t", "Linux check", "--json");
  if (!check(started.code === 0, "akou start records", started.code === 0 ? "" : started.text))
    return;
  const t0 = performance.now();
  const stim = join(homedir(), "stim.wav");
  writeFileSync(stim, stereoWav(bursts(MIC_HZ, 48_000), bursts(CALL_HZ, 48_000), 48_000));
  const tones = run("paplay", ["--device=akou_stim", stim]);
  check(tones.status === 0, "the tones play", String(tones.stderr));
  await sleep(500);
  const toneEnd = (performance.now() - t0) / 1000;
  const clip = join(process.env.AKOU_MODELS_DIR as string, "smoke", "en.wav");
  run("paplay", ["--device=akou_call", clip]);
  const words = (layer: string) =>
    akou("show", "last", "--layer", layer, "--format", "txt")
      .text.toLowerCase()
      .replace(/[^a-z\s]/g, "")
      .replace(/\s+/g, " ");
  const heard = await until(() => words("live").includes(PHRASE), 60_000, 500);
  result.liveMs = Math.round(performance.now() - t0 - toneEnd * 1000);
  check(
    !!heard,
    "the live transcript has the clip's words",
    heard ? "" : akou("show", "last").text,
  );
  result.rssRecordingKb = running().reduce((n, p) => n + p.rssKb, 0);
  const stopped = akou("stop");
  check(stopped.code === 0, "akou stop", stopped.text);

  const file = [
    ...new Bun.Glob("**/audio/part-001.opus").scanSync({ cwd: homedir(), absolute: true }),
  ][0];
  if (!check(!!file, "the recording is on disk", file ?? "none")) return;
  const pcm = run(HELPER, ["decode", "--in", file as string], { encoding: "buffer" })
    .stdout as unknown as Buffer;
  const both = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  const n = Math.min(both.length / 2, Math.round((toneEnd + 1) * 16_000));
  const side = (ch: 0 | 1) =>
    Float32Array.from({ length: n }, (_, i) => both[2 * i + ch] as number);
  const [left, right] = [side(0), side(1)];
  /** Each side holds its own five bursts and none of the other's. */
  const placed = (mic: Float32Array, call: Float32Array) => ({
    micOnMic: toneRuns(mic, MIC_HZ, CALL_HZ, 20, 16_000).length,
    callOnMic: toneRuns(mic, CALL_HZ, MIC_HZ, 20, 16_000).length,
    callOnCall: toneRuns(call, CALL_HZ, MIC_HZ, 20, 16_000).length,
    micOnCall: toneRuns(call, MIC_HZ, CALL_HZ, 20, 16_000).length,
  });
  const right5 = (p: ReturnType<typeof placed>) =>
    p.micOnMic === 5 && p.callOnCall === 5 && p.callOnMic === 0 && p.micOnCall === 0;
  const tone = placed(left, right);
  result.tones = tone;
  check(right5(tone), "the mic tone is on the left and the call tone on the right", tone);
  check(
    !right5(placed(right, left)),
    "control: the same audio with its sides swapped fails that check",
  );

  const done = await until(
    () => {
      const f = status()?.last?.final;
      return f && f.state !== "running" && f.state !== "waiting" ? f : null;
    },
    120_000,
    500,
  );
  check(done?.state === "done", "the final pass ends", done ?? "no answer");
  check(words("final").includes(PHRASE), "the final transcript has the clip's words");
}

mkdirSync(CONFIG, { recursive: true });
writeFileSync(join(CONFIG, "config.json"), JSON.stringify({ "asr.diarizer": "embeddings" }));

if (mode === "starts") {
  await starts("start");
  (app as ChildProcess | null)?.kill();
} else if (mode === "full") {
  const first = await starts("first start");
  if (first) {
    result.firstStartMs = first.ms;
    const cls = String(run("xprop", ["-id", first.id, "WM_CLASS"]).stdout).trim();
    const entry = readFileSync("/usr/share/applications/akou.desktop", "utf8");
    const want = /^StartupWMClass=(.*)$/m.exec(entry)?.[1];
    check(cls.includes(`"${want}"`), "the window has the class the desktop entry names", cls);
    // A window that never drew is one flat colour.
    const shot = join(out, "window.png");
    const colours = await until(
      () => {
        run("import", ["-window", first.id, shot]);
        const n = Number(run("convert", [shot, "-format", "%k", "info:"]).stdout);
        return n > 64 ? n : null;
      },
      90_000,
      250,
    );
    result.firstPageMs = Math.round(performance.now() - first.t0);
    check(
      !!colours,
      "the page is drawn",
      `${colours} colours, ${result.firstPageMs} ms from start`,
    );
    const st = status();
    check(st.app.hotkey === "Control+Shift+F9", "the hotkey is held on X11", String(st.app.hotkey));
    await sleep(3000);
    result.rssIdleKb = running().reduce((n, p) => n + p.rssKb, 0);
    await records();
    await quits("first start");
    const second = await starts("second start");
    result.secondStartMs = second?.ms;
    if (second) await quits("second start");
    // From a closed app, as a desktop shortcut finds it: the CLI starts the installed app.
    await toggles("X11");
    await quits("after the shortcut");
  }
} else if (mode === "wayland" || mode === "xwayland") {
  const label = mode === "wayland" ? "Wayland" : "XWayland";
  check(!!process.env.WAYLAND_DISPLAY, "the session is Wayland", process.env.WAYLAND_DISPLAY);
  const s = await starts(label);
  if (s) {
    result.startMs = s.ms;
    const st = status();
    check(
      st.app.hotkey === null && st.app.hotkeyBlocked === "wayland",
      "akou holds no hotkey and says why",
      { hotkey: st.app.hotkey, hotkeyBlocked: st.app.hotkeyBlocked },
    );
    await toggles(label);
    await quits(label);
  }
} else throw new Error(`unknown mode ${mode}`);

if (problems.length > 0) {
  try {
    console.log(readFileSync(join(CONFIG, "app.log"), "utf8").split("\n").slice(-40).join("\n"));
  } catch {}
}
writeFileSync(join(out, `${mode}.json`), `${JSON.stringify({ ...result, problems }, null, 2)}\n`);
console.log(JSON.stringify(result));
process.exit(problems.length > 0 ? 1 : 0);
