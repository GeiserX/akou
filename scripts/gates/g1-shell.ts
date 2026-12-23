/**
 * ROADMAP G1, the shell, on Windows x64, Linux x64 and macOS arm64: the packaged app shows a
 * window, a tray item, a global hotkey, registers a login item, and starts headless with
 * `AKOU_HEADLESS=1`. Run on the machine that built the app, after `scripts/build-app.ts`:
 *
 *   bun scripts/gates/g1-shell.ts --models <models dir> [--out result.json] [--shots <dir>]
 *
 * On Linux it needs an X display and a session bus, and the tools named below:
 *
 *   xvfb-run -a -s "-screen 0 1280x800x24" dbus-run-session -- bun scripts/gates/g1-shell.ts ...
 *
 * On macOS it runs in the logged-in user's desktop session (a local Terminal, or ssh as that user
 * while they are logged in), needs `swiftc` (the Command Line Tools) for its probe, and takes a
 * wrapper `akou.app` other than the built one with `--app`, such as a release's copied out of its
 * DMG. Its probe process (the Terminal, or sshd for ssh) needs Accessibility to read the tray and
 * Screen Recording to read window titles; it says in the result what it was allowed to see. The
 * hotkey fires only when the akou bundle itself holds Accessibility (docs/ux/DESKTOP.md DK-K1),
 * which the result records too. No other akou may run: it would answer the same hotkey.
 *
 * What runs:
 *
 * - A scratch `AKOU_HOME`, with the call models in `--models` (the recognizer plus the small
 *   helpers of the `embeddings` speaker-label engine, downloaded and checked against their pins)
 *   and `capture.helper` set to `scripts/fake-helper.ts`, so a call records a generated signal and
 *   opens no audio device. The app itself is the built one: the launcher in
 *   `build/stable-<platform>/akou/bin`, started the way a person starts it. The gate talks to it
 *   only through the `akou` command the bundle carries, which never launches an app off macOS.
 * - **Window**: a visible top-level window titled akou. Linux: `wmctrl -lp` under Openbox.
 *   Windows: `EnumWindows` through PowerShell. macOS: `CGWindowListCopyWindowInfo`, a layer-0
 *   window of the app's process. A screenshot of the screen for each start; on macOS of akou's
 *   window, or of its status item when it has none (`screencapture`), never of the rest of the
 *   desktop.
 * - **Tray**: Linux: the Ayatana AppIndicator ElectroBun uses registers a StatusNotifierItem with
 *   the watcher this gate runs on the session bus (`g1-sni-watcher.py`), and the item answers with
 *   ElectroBun's id and status Active. Windows: the notification-area icon of ElectroBun's
 *   `TrayWindowClass` window exists for the shell (`Shell_NotifyIcon(NIM_MODIFY)` with no flags,
 *   which changes nothing and fails for an icon that is not there). macOS: the app's status item in
 *   its Accessibility tree (`AXExtrasMenuBar`); on macOS 26 the item's window belongs to Control
 *   Center, so the window list cannot say whose it is.
 * - **Hotkey**: the default (`Control+Shift+F9`; `Option+Command+R` on macOS) sent as real key
 *   events (`xdotool`, `keybd_event`, `CGEventPost`): the first press starts a call, the second
 *   stops it, read from `akou status`. On macOS Finder is brought to the front first: ElectroBun's
 *   monitor is global only, so it never sees a key sent to akou itself.
 * - **Login item**: `app.openAtLogin` set through `akou config set`, applied at the next start
 *   (the tray applies it at once; `config set` does not yet, docs/ux/DESKTOP.md DK-L2): the
 *   autostart file, the `Run` value or the LaunchAgent holds `AKOU_HEADLESS=1`; set off, the next
 *   start removes it.
 * - **Headless**: the launcher with `AKOU_HEADLESS=1`, and the login item's own command: the API
 *   answers, `akou status` says headless, the tray is there, and no window shows. On macOS the
 *   app starts through LaunchServices (`open`), as a person starts it, so the bundle is the
 *   process macOS checks grants for; the login item runs as launchd runs it at login, a copy of
 *   the LaunchAgent bootstrapped into the session with the scratch `AKOU_HOME` added.
 *
 * Positive controls, each a check that must come out the other way: no window, tray item, login
 * item or call exists before the first start; a headless start shows no window while the normal
 * start shows one; with no key sent no call starts; a tray probe of an id the app never used
 * (Windows), or of Finder, which has no status item (macOS), fails; the login item is gone once
 * turned off.
 *
 * Prints one JSON object with every phase and the verdict; exits 1 unless the gate passes.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUNDLE_ID } from "../../src/main/app-info.ts";
import {
  downloadModels,
  hostPlatform,
  MODELS,
  modelsFor,
  RECOGNIZER,
} from "../../src/main/asr/models.ts";
import { hotkeyFor } from "../../src/main/window/hotkey.ts";
import { LOGIN_LABEL, loginItemPath } from "../../src/main/window/login-item.ts";
import { APP_DIR, RELEASE_DIR, releaseName } from "../build-app.ts";
import { unpackApp } from "../smoke-app.ts";
import { sourceVersion } from "../stamp-version.ts";

const ROOT = join(import.meta.dir, "..", "..");
const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
const EXE = WIN ? ".exe" : "";
/** The hotkey a fresh config registers on this system. */
const HOTKEY = hotkeyFor("", process.platform);
/** What a window title reads as when macOS hides it from a probe without Screen Recording. */
const HIDDEN_TITLE = "(title hidden: no Screen Recording)";
/** The window's title (`src/main/window/shell.ts` `show`). */
const TITLE = /^akou$/i;
/** ElectroBun's tray indicator id on Linux: `electrobun-tray-<id>-<instance>` (2.0.1 had no instance). */
const SNI_ID = /^electrobun-tray-\d+(-\d+)?$/;
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls `fn` every `every` ms until it returns something truthy or `ms` pass; the last value. */
async function waitFor<T>(fn: () => T | Promise<T>, ms: number, every = 500): Promise<T> {
  const until = performance.now() + ms;
  let v = await fn();
  while (!v && performance.now() < until) {
    await sleep(every);
    v = await fn();
  }
  return v;
}

// ---------------------------------------------------------------------------------------------
// Parsers, exported for tests/g1-shell.test.ts.

export interface ShownWindow {
  pid: number;
  title: string;
}

/** `wmctrl -lp` lines: `0x00a00003  0 4242 host akou`. The title may hold spaces. */
export function parseWmctrl(out: string): ShownWindow[] {
  const rows: ShownWindow[] = [];
  for (const line of out.split("\n")) {
    const m = /^0x[0-9a-f]+\s+-?\d+\s+(\d+)\s+\S+\s?(.*)$/i.exec(line.trim());
    if (m) rows.push({ pid: Number(m[1]), title: (m[2] ?? "").trim() });
  }
  return rows;
}

/** Tab-separated `pid<TAB>class<TAB>title` lines, as the PowerShell probe prints them. */
export function parseWinWindows(out: string): ShownWindow[] {
  const rows: ShownWindow[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [pid, , title] = line.split("\t");
    if (pid && /^\d+$/.test(pid)) rows.push({ pid: Number(pid), title: (title ?? "").trim() });
  }
  return rows;
}

/** Strings out of a `gdbus call ... GetAll` answer: `{'Id': <'electrobun-tray-1'>, ...}`. */
export function gvariantStrings(out: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const m of out.matchAll(/'([A-Za-z]+)':\s*<'((?:[^'\\]|\\.)*)'>/g)) {
    props[m[1] as string] = (m[2] as string).replace(/\\(.)/g, "$1");
  }
  return props;
}

/** The command of an autostart file's `Exec=` line, unquoted as a shell reads it. */
export function desktopExec(text: string): string | null {
  const line = text.split("\n").find((l) => l.startsWith("Exec="));
  return line ? line.slice("Exec=".length) : null;
}

/** The data of `reg query <key> /v akou`: `    akou    REG_SZ    <data>`. */
export function regValue(out: string): string | null {
  const m = /^\s*akou\s+REG_(?:EXPAND_)?SZ\s+(.*)$/m.exec(out);
  return m ? (m[1] as string).trim() : null;
}

/** A window as the macOS probe lists it; `title` is null when macOS hides it. */
export interface MacWindow {
  id?: number;
  pid: number;
  layer: number;
  owner: string | null;
  title: string | null;
  bounds?: Frame | null;
}

/** A rectangle in screen points, top-left origin. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The window that draws a status item: a status-bar window (layer 25) holding the item's centre
 * and of the item's size within 4 points (a runner's 34x32 item sits in a 32x30 window). On macOS 26 it belongs to Control Center, not to the app, so
 * it is found by place, never by owner. None found is null: the caller takes no shot rather than a
 * screen rectangle, which would hold whatever covers the item.
 */
export function statusItemWindow(rows: MacWindow[], item: Frame): MacWindow | null {
  const cx = item.x + item.w / 2;
  const cy = item.y + item.h / 2;
  return (
    rows.find(
      (w) =>
        w.layer === 25 &&
        w.id !== undefined &&
        !!w.bounds &&
        cx >= w.bounds.x &&
        cx <= w.bounds.x + w.bounds.w &&
        cy >= w.bounds.y &&
        cy <= w.bounds.y + w.bounds.h &&
        Math.abs(w.bounds.w - item.w) <= 4 &&
        Math.abs(w.bounds.h - item.h) <= 4,
    ) ?? null
  );
}

/**
 * The app's windows a person sees on macOS: layer 0 (a normal window), owned by one of `pids`,
 * titled akou. A title macOS hides from the probe counts, and says it was hidden.
 */
export function macWindows(rows: MacWindow[], pids: number[]): ShownWindow[] {
  return rows
    .filter(
      (w) => w.layer === 0 && pids.includes(w.pid) && (w.title === null || TITLE.test(w.title)),
    )
    .map((w) => ({ pid: w.pid, title: w.title ?? HIDDEN_TITLE }));
}

/** One app's status items as the macOS probe reads them, or why it could not. */
export interface MacExtras {
  pid: number;
  items?: {
    role: string | null;
    title: string | null;
    description: string | null;
    frame?: Frame | null;
  }[];
  error?: string;
}

/** The apps with a status item, and the probe's errors (no Accessibility reads as an error). */
export function macTray(rows: MacExtras[]): { items: TrayItem[]; errors: string[] } {
  const items: TrayItem[] = [];
  const errors: string[] = [];
  for (const r of rows) {
    if (r.error) errors.push(`pid ${r.pid}: ${r.error}`);
    else if (r.items && r.items.length > 0)
      items.push({
        pid: r.pid,
        props: { items: String(r.items.length), role: r.items[0]?.role ?? "" },
      });
  }
  return { items, errors };
}

/**
 * A LaunchAgent (as `plutil -convert json` prints it) as the command launchd runs: its program and
 * its environment, written the way the Linux autostart line is, `env AKOU_HEADLESS=1 "<program>"`.
 */
export function launchAgentCommand(plist: unknown): string | null {
  const p = plist as { ProgramArguments?: unknown; EnvironmentVariables?: unknown } | null;
  if (!Array.isArray(p?.ProgramArguments) || p.ProgramArguments.length === 0) return null;
  const quote = (v: string) => (/^[\w./=-]+$/.test(v) ? v : `"${v.replace(/(["`$\\])/g, "\\$1")}"`);
  const env = Object.entries((p.EnvironmentVariables ?? {}) as Record<string, unknown>).map(
    ([k, v]) => `${k}=${quote(String(v))}`,
  );
  return [
    "env",
    ...env,
    ...p.ProgramArguments.map((a) => `"${String(a).replace(/(["`$\\])/g, "\\$1")}"`),
  ].join(" ");
}

// ---------------------------------------------------------------------------------------------
// The machine: windows, tray, keys, screenshots, login item.

/** The Windows half: one PowerShell script with a small C# class, run per probe. */
const PS1 = String.raw`
param([string]$what, [string]$arg)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class G1 {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct NOTIFYICONDATAW {
    public int cbSize; public IntPtr hWnd; public int uID; public int uFlags; public int uCallbackMessage; public IntPtr hIcon;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
    public int dwState; public int dwStateMask;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
    public int uVersion;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
    public int dwInfoFlags; public Guid guidItem; public IntPtr hBalloonIcon;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIconW(int msg, ref NOTIFYICONDATAW d);
  const int NIM_MODIFY = 1;

  public static string Windows() {
    var sb = new StringBuilder();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var t = new StringBuilder(512); GetWindowTextW(h, t, 512);
      var c = new StringBuilder(256); GetClassNameW(h, c, 256);
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (t.Length > 0) sb.Append(pid).Append('\t').Append(c).Append('\t').Append(t).Append('\n');
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }

  // Each TrayWindowClass window (ElectroBun's tray, message-only), and which icon ids answer a
  // NIM_MODIFY with no flags: it changes nothing, and fails for an icon that does not exist.
  // 4242 is an id no tray uses: it must fail, or the probe cannot say no.
  public static string Tray() {
    var sb = new StringBuilder();
    IntPtr after = IntPtr.Zero;
    IntPtr HWND_MESSAGE = new IntPtr(-3);
    while (true) {
      after = FindWindowExW(HWND_MESSAGE, after, "TrayWindowClass", null);
      if (after == IntPtr.Zero) break;
      uint pid; GetWindowThreadProcessId(after, out pid);
      var ids = new List<string>();
      for (int id = 0; id <= 64; id++) if (Probe(after, id)) ids.Add(id.ToString());
      sb.Append(pid).Append('\t').Append(string.Join(",", ids)).Append('\t').Append(Probe(after, 4242) ? "control-answered" : "control-refused").Append('\n');
    }
    return sb.ToString();
  }

  static bool Probe(IntPtr h, int id) {
    var d = new NOTIFYICONDATAW();
    d.cbSize = Marshal.SizeOf(typeof(NOTIFYICONDATAW));
    d.hWnd = h; d.uID = id; d.uFlags = 0;
    return Shell_NotifyIconW(NIM_MODIFY, ref d);
  }

  // Control+Shift+F9 as real key events, released in reverse order.
  public static void Hotkey() {
    byte[] keys = { 0x11, 0x10, 0x78 };
    foreach (var k in keys) keybd_event(k, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(80);
    for (int i = keys.Length - 1; i >= 0; i--) keybd_event(keys[i], 0, 2, UIntPtr.Zero);
  }
}
"@
switch ($what) {
  "windows" { [Console]::Out.Write([G1]::Windows()) }
  "tray" { [Console]::Out.Write([G1]::Tray()) }
  "hotkey" { [G1]::Hotkey() }
  "shot" {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
    $bmp.Save($arg, [System.Drawing.Imaging.ImageFormat]::Png)
  }
}
`;

/** A StatusNotifierItem as the watcher saw it register, and what it answers. */
interface TrayItem {
  pid: number | null;
  props: Record<string, string>;
}

class Machine {
  private watcher: ChildProcess | null = null;
  private wm: ChildProcess | null = null;
  private readonly ps1: string;
  private readonly sniLog: string;
  private readonly probe: string;
  /** macOS: what was frontmost at each hotkey press, which decides who receives the key. */
  readonly presses: unknown[] = [];

  /** `bundle` is, on macOS, the akou.app the gate starts: its processes are the ones probed. */
  constructor(
    work: string,
    private readonly bundle = "",
  ) {
    this.ps1 = join(work, "g1.ps1");
    this.sniLog = join(work, "sni.jsonl");
    this.probe = join(work, "g1-macos-probe");
  }

  /**
   * Linux: a window manager and the StatusNotifierWatcher. Windows: the probe script. macOS: the
   * probe, built from its Swift source.
   */
  async setUp(): Promise<string | null> {
    if (WIN) {
      writeFileSync(this.ps1, PS1);
      return null;
    }
    if (MAC) {
      const r = spawnSync(
        "xcrun",
        ["swiftc", "-O", "-o", this.probe, join(import.meta.dir, "g1-macos-probe.swift")],
        { encoding: "utf8", timeout: 300_000 },
      );
      return r.status === 0
        ? null
        : `swiftc could not build the probe (install the Command Line Tools): ${(r.stderr || r.error?.message || "").trim().slice(-400)}`;
    }
    if (!process.env.DISPLAY) return "no DISPLAY: run under xvfb-run";
    if (!process.env.DBUS_SESSION_BUS_ADDRESS) return "no session bus: run under dbus-run-session";
    this.wm = spawn("openbox", ["--sm-disable"], { stdio: "ignore" });
    writeFileSync(this.sniLog, "");
    this.watcher = spawn("python3", [join(import.meta.dir, "g1-sni-watcher.py"), this.sniLog], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const ready = await new Promise<boolean>((done) => {
      const t = setTimeout(() => done(false), 15_000);
      this.watcher?.stdout?.on("data", (d: Buffer) => {
        if (d.toString().includes("ready")) {
          clearTimeout(t);
          done(true);
        }
      });
      this.watcher?.on("exit", () => done(false));
    });
    if (!ready) return "the StatusNotifierWatcher did not take its name on the session bus";
    const wmUp = await waitFor(() => spawnSync("wmctrl", ["-m"]).status === 0, 10_000);
    return wmUp ? null : "the window manager did not start";
  }

  tearDown(): void {
    this.watcher?.kill();
    this.wm?.kill();
  }

  /** macOS: one probe subcommand, its JSON answer. */
  mac<T>(...args: string[]): T {
    const r = spawnSync(this.probe, args, { encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0)
      throw new Error(`g1-macos-probe ${args[0]}: ${(r.stderr || r.stdout).trim()}`);
    return JSON.parse(r.stdout) as T;
  }

  /** macOS: the running apps with akou's bundle id, and whether each is the gate's copy. */
  akouApps(): { pid: number; path: string | null; ours: boolean }[] {
    const real = (path: string | null) => {
      try {
        return path ? realpathSync(path) : null;
      } catch {
        return path;
      }
    };
    return this.mac<{ pid: number; path: string | null }[]>("apps", BUNDLE_ID).map((a) => ({
      ...a,
      ours: real(a.path) === this.bundle,
    }));
  }

  private ours(): number[] {
    return this.akouApps()
      .filter((a) => a.ours)
      .map((a) => a.pid);
  }

  private ps(what: string, arg = ""): string {
    const r = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", this.ps1, what, arg],
      { encoding: "utf8", timeout: 60_000 },
    );
    if (r.status !== 0) throw new Error(`powershell ${what}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout;
  }

  /** Visible top-level windows titled akou. */
  windows(): ShownWindow[] {
    if (MAC) return macWindows(this.mac<MacWindow[]>("windows"), this.ours());
    const all = WIN
      ? parseWinWindows(this.ps("windows"))
      : parseWmctrl(spawnSync("wmctrl", ["-lp"], { encoding: "utf8" }).stdout ?? "");
    return all.filter((w) => TITLE.test(w.title));
  }

  /** How many StatusNotifierItems registered so far (Linux), to read only the new ones later. */
  trayMark(): number {
    return WIN ? 0 : this.registrations().length;
  }

  private registrations(): { sender: string; service: string }[] {
    if (!existsSync(this.sniLog)) return [];
    return readFileSync(this.sniLog, "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l));
  }

  /**
   * The tray items present now. Linux: items registered since `mark` that still answer with
   * ElectroBun's id. Windows: the tray windows with an icon that answers, and the control id.
   */
  tray(mark: number): { items: TrayItem[]; control?: string[]; errors?: string[] } {
    if (MAC) {
      const pids = this.ours();
      const { items, errors } = pids.length
        ? macTray(this.mac<MacExtras[]>("extras", ...pids.map(String)))
        : { items: [], errors: [] };
      // Finder has no status item: the probe must come back with none for it, and no error.
      const finder = this.mac<{ pid: number }[]>("apps", "com.apple.finder")[0];
      const ctl = finder ? this.mac<MacExtras[]>("extras", String(finder.pid))[0] : undefined;
      const control = [
        !ctl
          ? "no Finder"
          : ctl.error
            ? ctl.error
            : ctl.items?.length
              ? "control-answered"
              : "control-refused",
      ];
      return { items, control, errors };
    }
    if (WIN) {
      const items: TrayItem[] = [];
      const control: string[] = [];
      for (const line of this.ps("tray").split(/\r?\n/)) {
        const [pid, ids, ctl] = line.split("\t");
        if (!pid || !/^\d+$/.test(pid)) continue;
        control.push(ctl ?? "");
        if (ids) items.push({ pid: Number(pid), props: { iconIds: ids } });
      }
      return { items, control };
    }
    const items: TrayItem[] = [];
    const seen = new Set<string>();
    for (const r of this.registrations().slice(mark)) {
      // The indicator registers again when the watcher answers; one item, read once.
      if (seen.has(r.sender + r.service)) continue;
      seen.add(r.sender + r.service);
      const dest = r.service.startsWith("/") ? r.sender : r.service;
      const path = r.service.startsWith("/") ? r.service : "/StatusNotifierItem";
      const all = spawnSync(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          dest,
          "--object-path",
          path,
          "--method",
          "org.freedesktop.DBus.Properties.GetAll",
          "org.kde.StatusNotifierItem",
        ],
        { encoding: "utf8", timeout: 10_000 },
      );
      if (all.status !== 0) continue;
      const pidOut = spawnSync(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.DBus",
          "--object-path",
          "/org/freedesktop/DBus",
          "--method",
          "org.freedesktop.DBus.GetConnectionUnixProcessID",
          dest,
        ],
        { encoding: "utf8", timeout: 10_000 },
      ).stdout;
      const pid = /\(uint32 (\d+),\)/.exec(pidOut ?? "")?.[1];
      const props = gvariantStrings(all.stdout);
      if (SNI_ID.test(props.Id ?? "")) items.push({ pid: pid ? Number(pid) : null, props });
    }
    return { items };
  }

  hotkey(): void {
    if (MAC) {
      // ElectroBun's macOS monitor is global only: it sees keys sent to other apps, never to akou.
      spawnSync("open", ["-a", "Finder"]);
      Bun.sleepSync(1500);
      const front = this.mac<{ pid: number; bundleId: string | null }>("front");
      this.presses.push({ front: front.bundleId, ...this.mac<object>("hotkey") });
      return;
    }
    if (WIN) this.ps("hotkey");
    else {
      const r = spawnSync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+F9"]);
      if (r.status !== 0) throw new Error(`xdotool: ${r.stderr}`);
    }
  }

  screenshot(path: string): boolean {
    try {
      // A shot left by an earlier run must not pass for this one.
      rmSync(path, { force: true });
      if (WIN) this.ps("shot", path);
      else if (MAC) {
        // akou's own pixels only, never the rest of a person's desktop: its window when it has
        // one, else its status item in the menu bar.
        // Each by its own window (`-l`), so nothing drawn over it can land in the shot.
        const pids = this.ours();
        const all = this.mac<MacWindow[]>("windows");
        const item = pids.length
          ? this.mac<MacExtras[]>("extras", ...pids.map(String)).flatMap((r) => r.items ?? [])[0]
          : undefined;
        const win =
          all.find((w) => w.layer === 0 && pids.includes(w.pid) && w.id !== undefined) ??
          (item?.frame ? statusItemWindow(all, item.frame) : null);
        if (
          !win ||
          spawnSync("screencapture", ["-x", "-o", "-l", String(win.id), path]).status !== 0
        )
          return false;
      } else spawnSync("import", ["-window", "root", path]);
      return existsSync(path);
    } catch {
      return false;
    }
  }

  /** The login item now: the autostart file's command, the `Run` value, or the LaunchAgent's. */
  loginItem(): { present: boolean; command: string | null } {
    if (MAC) {
      const path = loginItemPath(process.platform, homedir()) as string;
      if (!existsSync(path)) return { present: false, command: null };
      const r = spawnSync("plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" });
      let json: unknown = null;
      try {
        json = JSON.parse(r.stdout);
      } catch {}
      return { present: true, command: launchAgentCommand(json) };
    }
    if (WIN) {
      const r = spawnSync("reg", ["query", RUN_KEY, "/v", "akou"], { encoding: "utf8" });
      const v = r.status === 0 ? regValue(r.stdout) : null;
      return { present: v !== null, command: v };
    }
    const path = loginItemPath(process.platform, homedir()) as string;
    if (!existsSync(path)) return { present: false, command: null };
    return { present: true, command: desktopExec(readFileSync(path, "utf8")) };
  }
}

// ---------------------------------------------------------------------------------------------
// The app.

class App {
  private child: ChildProcess | null = null;
  /** What was there when a quit did not finish (#351): the CLI's answer, the processes, the log. */
  readonly quitFailures: Record<string, unknown>[] = [];

  constructor(
    private readonly cli: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly logFile: string,
  ) {}

  /** The bundled `akou` command with `--json`: exit code and the parsed answer. */
  akou(...args: string[]): {
    code: number | null;
    json: Record<string, unknown> | null;
    out: string;
  } {
    const r = spawnSync(this.cli, [...args, "--json"], {
      env: this.env,
      encoding: "utf8",
      timeout: 60_000,
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {}
    return { code: r.status, json, out: (r.stdout + r.stderr).trim().slice(-600) };
  }

  /** Starts the launcher, or a login item's command line through the system shell. */
  start(how: { launcher: string; headless: boolean } | { command: string }): void {
    const out = openSync(this.logFile, "a");
    const env = { ...this.env };
    if ("command" in how) {
      this.child = spawn(how.command, [], { env, shell: true, stdio: ["ignore", out, out] });
    } else {
      if (how.headless) env.AKOU_HEADLESS = "1";
      else delete env.AKOU_HEADLESS;
      if (MAC) {
        // macOS: the bundle through LaunchServices, as a person opens it. `open` hands the app
        // only the variables named with `--env`; `-W` keeps it running until the app quits.
        const args = ["-n", "-W", "-a", how.launcher];
        for (const [k, v] of Object.entries(env))
          if (k.startsWith("AKOU_") && v !== undefined) args.push("--env", `${k}=${v}`);
        this.child = spawn("open", args, { env, stdio: ["ignore", out, out] });
      } else this.child = spawn(how.launcher, [], { env, stdio: ["ignore", out, out] });
    }
    // The child holds its own copy; this one would keep the file locked on Windows.
    closeSync(out);
  }

  /** `akou status` once the app answers, or null after `ms`. */
  async answering(ms: number): Promise<Record<string, unknown> | null> {
    return waitFor(
      () => {
        const r = this.akou("status");
        return r.code === 0 ? r.json : null;
      },
      ms,
      1000,
    );
  }

  /** Whether a call is live; null when the app does not answer, which is neither. */
  live(): boolean | null {
    const r = this.akou("status");
    return r.code === 0 && r.json ? !!r.json.live : null;
  }

  /** `akou quit`, then waits for the app's `runtime.json` to go. */
  async quit(configDir: string): Promise<boolean> {
    const asked = this.akou("quit");
    const gone = await waitFor(() => !existsSync(join(configDir, "runtime.json")), 30_000);
    if (!gone) {
      const ps = WIN
        ? null
        : spawnSync("ps", ["-eo", "pid,ppid,stat,etime,args"], { encoding: "utf8" })
            .stdout.split("\n")
            .filter((l) => /akou|launcher|bun|webkit/i.test(l));
      this.quitFailures.push({
        quit: asked.out,
        launcherRunning: this.child?.exitCode === null && this.child?.signalCode === null,
        processes: ps,
        launcherTail: this.tail(),
      });
    }
    // The launcher that started it ends with it; one that does not is ended here.
    await waitFor(() => this.child?.exitCode !== null || this.child?.signalCode !== null, 10_000);
    if (this.child && this.child.exitCode === null) this.child.kill();
    this.child = null;
    await sleep(1000);
    return gone;
  }

  tail(): string {
    try {
      return readFileSync(this.logFile, "utf8").split("\n").slice(-30).join("\n");
    } catch {
      return "";
    }
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * Windows: the release's installer, as a person runs it. `akou-<version>-setup` holds
 * `akou-Setup.exe` with the packed app beside it; ElectroBun's installer installs into
 * `%LOCALAPPDATA%\\<identifier>\\stable` and closes its final dialog itself with
 * `ELECTROBUN_INSTALLER_UI_AUTOCLOSE=1`. The built launcher alone is the self-extractor, which
 * refuses to run without its archive.
 */
function installWindows(work: string): { launcher: string; detail: string } {
  const version = sourceVersion(ROOT);
  const name = readdirSync(RELEASE_DIR).find((f) => f.startsWith(`${releaseName(version)}-setup.`));
  if (!name) return { launcher: "", detail: `no ${releaseName(version)}-setup in ${RELEASE_DIR}` };
  const dir = join(work, "setup");
  mkdirSync(dir);
  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  const untar = spawnSync(tar, ["-x", "-f", join(RELEASE_DIR, name), "-C", dir], {
    encoding: "utf8",
  });
  // A stale install from an earlier run would otherwise pass for this one.
  if (untar.status !== 0)
    return {
      launcher: "",
      detail: `${name} does not unpack: ${(untar.stderr || untar.error?.message || "").trim()}`,
    };
  // The installer starts the installed app when it is done, and that app inherits the
  // installer's output. Into a file, not a pipe: a pipe stays open while the app runs, and the
  // wait would last until the timeout.
  const logFile = join(work, "setup.log");
  const log = openSync(logFile, "w");
  const r = spawnSync(join(dir, "akou-Setup.exe"), [], {
    cwd: dir,
    env: { ...process.env, ELECTROBUN_INSTALLER_UI_AUTOCLOSE: "1" },
    stdio: ["ignore", log, log],
    timeout: 300_000,
  });
  closeSync(log);
  let out = "";
  try {
    out = readFileSync(logFile, "utf8");
  } catch {}
  const root = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), BUNDLE_ID);
  return {
    launcher: join(root, "stable", "app", "bin", "launcher.exe"),
    detail: `${name}: akou-Setup.exe exit ${r.status}${r.error ? ` (${r.error.message})` : ""}; ${out.trim().slice(-400)}`,
  };
}

/**
 * Windows: ends the app the installer started when it finished. It runs with the user's own
 * home, outside the gate's scratch one, and while it runs a second start exits at once. First
 * `akou quit` against that home, then, for what still shows, the process tree ended.
 */
async function endInstallerStart(
  machine: Machine,
  cliPath: string,
  env: NodeJS.ProcessEnv,
): Promise<Record<string, unknown>> {
  const realEnv = { ...env };
  delete realEnv.AKOU_HOME;
  delete realEnv.AKOU_MODELS_DIR;
  const pids = () =>
    new Set([
      ...machine.windows().map((w) => w.pid),
      ...machine.tray(0).items.flatMap((t) => (t.pid === null ? [] : [t.pid])),
    ]);
  const found = [...pids()];
  if (found.length === 0) return { found };
  const quit = spawnSync(cliPath, ["quit", "--json"], {
    env: realEnv,
    encoding: "utf8",
    timeout: 60_000,
  });
  const quitGone = await waitFor(() => pids().size === 0, 30_000, 1000);
  const killed: number[] = [];
  if (!quitGone)
    for (const pid of pids()) {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)]);
      killed.push(pid);
    }
  const gone = quitGone || (await waitFor(() => pids().size === 0, 15_000, 1000));
  return {
    found,
    quit: `exit ${quit.status}: ${((quit.stdout ?? "") + (quit.stderr ?? "")).trim().slice(-300)}`,
    killed,
    gone,
  };
}

/** A loopback port nothing listens on now, for the scratch app's API. */
function freePort(): Promise<number> {
  return new Promise((done, failed) => {
    const srv = createServer();
    srv.on("error", failed);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => done(port));
    });
  });
}

/**
 * macOS: akou's own Accessibility grant, read from the system TCC database: `granted`, `denied`,
 * `no row`, or `unreadable` (reading it needs Full Disk Access for the probe's process).
 */
function akouAccessibility(): string {
  const r = spawnSync(
    "sqlite3",
    [
      "/Library/Application Support/com.apple.TCC/TCC.db",
      `select auth_value from access where service = 'kTCCServiceAccessibility' and client = '${BUNDLE_ID}'`,
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) return "unreadable";
  const v = r.stdout.trim();
  return v === "2" ? "granted" : v === "" ? "no row" : v === "0" ? "denied" : `auth_value ${v}`;
}

async function main(): Promise<void> {
  const models = opt("--models");
  if (!models)
    throw new Error("usage: bun scripts/gates/g1-shell.ts --models <dir> [--out f] [--shots d]");
  const modelsDir = resolve(models);
  const appOpt = opt("--app");
  if (appOpt && !MAC)
    throw new Error("--app takes a macOS wrapper akou.app; elsewhere the built app runs");
  const shots = resolve(opt("--shots") ?? "g1-shots");
  mkdirSync(shots, { recursive: true });

  // The call models: the recognizer and the embeddings engine's helpers (VAD, segmentation,
  // TitaNet), a few tens of MB beyond the recognizer G2 already fetched into the same folder.
  const need = modelsFor({ "asr.diarizer": "embeddings" }, hostPlatform(), MODELS, [RECOGNIZER]);
  await downloadModels(
    modelsDir,
    need.map((m) => m.id),
    { env: {} },
  );

  const work = mkdtempSync(join(tmpdir(), "akou-g1-"));
  const installed = WIN ? installWindows(work) : null;
  mkdirSync(join(work, "unpacked"));
  const unpacked = unpackApp(join(work, "unpacked"), appOpt ? resolve(appOpt) : undefined);
  if (typeof unpacked === "string") throw new Error(unpacked);
  // Linux: the built launcher, which unpacks the app into ~/.local/share on its first start, as
  // the installed one does. Windows: the launcher the installer put in %LOCALAPPDATA%. macOS: the
  // inner akou.app, which the wrapper unpacks in place on its first start; starting it from here
  // leaves the records an installed akou keeps in ~/Library/Application Support alone.
  const launcher = MAC
    ? join(unpacked.app, "..")
    : (installed?.launcher ?? join(APP_DIR, "bin", `launcher${EXE}`));
  if (!existsSync(launcher))
    throw new Error(
      `no launcher at ${launcher}; ${installed?.detail ?? "run scripts/build-app.ts"}`,
    );
  const home = join(work, "home");
  const configDir = join(home, ".config", "akou");
  mkdirSync(configDir, { recursive: true });
  const cliPath = join(unpacked.main, `akou${EXE}`);
  writeFileSync(
    join(configDir, "config.json"),
    `${JSON.stringify(
      {
        "asr.diarizer": "embeddings",
        "capture.helper": [process.execPath, join(ROOT, "scripts", "fake-helper.ts")],
        "app.openAtLogin": false,
        // Its own port: an akou server already on the default one would stop the app starting.
        "api.port": await freePort(),
      },
      null,
      2,
    )}\n`,
  );
  const env: NodeJS.ProcessEnv = { ...process.env, AKOU_HOME: home, AKOU_MODELS_DIR: modelsDir };
  delete env.AKOU_HEADLESS;
  const app = new App(cliPath, env, join(work, "app-stdout.log"));
  /** macOS: this user's GUI launchd domain, where login items run. */
  const gui = `gui/${process.getuid?.() ?? 0}`;
  const machine = new Machine(work, MAC ? realpathSync(launcher) : "");
  const problems: string[] = [];
  const fail = (what: string) => problems.push(what);
  const phases: Record<string, unknown> = { install: installed };
  /** macOS: what the probe may see, and akou's own grant, which the hotkey depends on. */
  const macos: Record<string, unknown> = {};
  const axHint = () =>
    MAC && macos.akouAccessibility !== "granted"
      ? ` (akou's Accessibility grant: ${macos.akouAccessibility}; the macOS hotkey needs it, docs/ux/DESKTOP.md DK-K1)`
      : "";
  const appLog = () => {
    try {
      return readFileSync(join(configDir, "app.log"), "utf8").split("\n").slice(-25);
    } catch {
      return [];
    }
  };

  /** Two presses of the hotkey: the first starts a call, the second stops it. */
  const hotkeyToggles = async (p: Record<string, unknown>, label: string) => {
    machine.hotkey();
    const started = await waitFor(() => app.live() === true, 30_000);
    p.liveAfterFirstPress = started;
    if (!started) fail(`${label}: the first ${HOTKEY} started no call within 30 s${axHint()}`);
    await sleep(3000);
    return () => {
      machine.hotkey();
      return waitFor(() => app.live() === false, 30_000).then((stopped) => {
        const after = stopped ? false : app.live();
        p.liveAfterSecondPress = after;
        if (after === null)
          fail(`${label}: after the second ${HOTKEY} the app stopped answering \`akou status\``);
        else if (after)
          fail(`${label}: the second ${HOTKEY} did not stop the call within 30 s${axHint()}`);
      });
    };
  };

  try {
    const setUp = await machine.setUp();
    if (setUp) throw new Error(setUp);
    if (MAC) {
      macos.probe = machine.mac<object>("trust");
      macos.akouAccessibility = akouAccessibility();
      // Another akou would answer the same hotkey, and its tray item would read as this one's.
      const others = machine.akouApps().filter((a) => !a.ours);
      if (others.length > 0)
        throw new Error(
          `control: another akou is running (pid ${others.map((a) => a.pid).join(", ")}); quit it first`,
        );
    }
    if (installed) {
      const ended = await endInstallerStart(machine, cliPath, env);
      phases.install = { ...installed, installerStart: ended };
      if (ended.gone === false) throw new Error("the app the installer started does not end");
    }

    // Controls before any start: nothing of akou's exists, and no call is live.
    const before = {
      windows: machine.windows(),
      tray: machine.tray(0).items,
      loginItem: machine.loginItem(),
    };
    phases.before = before;
    if (before.windows.length > 0) fail("control: an akou window exists before the first start");
    if (before.tray.length > 0) fail("control: a tray item exists before the first start");
    // The login item lives in the user's real home: a run that went on would remove it.
    if (before.loginItem.present)
      throw new Error("control: a login item exists before the first start; remove it first");

    // 1. Normal start: window, tray, hotkey; the login item off.
    {
      const mark = machine.trayMark();
      app.start({ launcher, headless: false });
      const status = await app.answering(240_000);
      const p: Record<string, unknown> = { status: status?.app ?? null };
      phases.normal = p;
      if (!status) {
        fail(`normal start: the API never answered; launcher output: ${app.tail()}`);
        throw new Error("the app did not start");
      }
      const shown = await waitFor(() => machine.windows(), 60_000);
      p.windows = shown;
      if (shown.length === 0) fail("normal start: no window titled akou showed within 60 s");
      const tray = await waitFor(() => machine.tray(mark).items, 30_000);
      p.tray = tray;
      if (tray.length === 0) fail("normal start: no tray item");
      const t = machine.tray(mark);
      if ((WIN || MAC) && t.control?.some((c) => c !== "control-refused"))
        fail(
          `control: the tray probe answered for ${MAC ? "Finder, which has no status item" : "an icon id the app never used"}: ${t.control}`,
        );
      if (t.errors?.length) p.trayErrors = t.errors;
      p.hotkeyRegistered = (status.app as { hotkey?: unknown }).hotkey ?? null;
      if (p.hotkeyRegistered !== HOTKEY)
        fail(`normal start: the registered hotkey is ${p.hotkeyRegistered}, not ${HOTKEY}`);
      // Control, and time for the page to draw before the screenshot: no key sent, no call.
      await sleep(5000);
      p.screenshot = machine.screenshot(join(shots, "1-normal.png")) ? "1-normal.png" : null;
      const unsent = app.live();
      p.liveWithNoKeySent = unsent;
      if (unsent !== false)
        fail(
          `control: with no key sent, akou status says ${unsent === null ? "nothing" : "a call is live"}`,
        );
      const stop = await hotkeyToggles(p, "hotkey");
      p.screenshotRecording = machine.screenshot(join(shots, "2-recording.png"))
        ? "2-recording.png"
        : null;
      await stop();

      p.loginItem = machine.loginItem();
      if ((p.loginItem as { present: boolean }).present)
        fail("normal start: a login item exists with app.openAtLogin off");
      const set = app.akou("config", "set", "app.openAtLogin", "true");
      if (set.code !== 0) fail(`config set app.openAtLogin true failed: ${set.out}`);
      // DK-L2: `config set` does not apply the login item at once; recorded, not judged.
      p.loginItemRightAfterConfigSet = machine.loginItem().present;
      p.appLog = appLog();
      if (!(await app.quit(configDir))) fail("normal start: the app did not quit within 30 s");
    }

    // 2. Headless start with AKOU_HEADLESS=1: the API, the tray, no window; the login item on.
    {
      const mark = machine.trayMark();
      app.start({ launcher, headless: true });
      const status = await app.answering(120_000);
      const p: Record<string, unknown> = { status: status?.app ?? null };
      phases.headless = p;
      if (!status) fail(`headless start: the API never answered; launcher output: ${app.tail()}`);
      else {
        if ((status.app as { headless?: unknown }).headless !== true)
          fail("headless start: akou status does not say headless");
        const tray = await waitFor(() => machine.tray(mark).items, 30_000);
        p.tray = tray;
        if (tray.length === 0) fail("headless start: no tray item");
        // The window, were there one, would have shown by now: the normal start's showed in
        // the time the tray took. Ten more seconds to be sure.
        await sleep(10_000);
        p.windows = machine.windows();
        if ((p.windows as ShownWindow[]).length > 0) fail("headless start: a window showed");
        p.screenshot = machine.screenshot(join(shots, "3-headless.png")) ? "3-headless.png" : null;
        // The tray and the hotkey are ready with no window (DK-L1).
        await (await hotkeyToggles(p, "headless hotkey"))();
        const item = machine.loginItem();
        p.loginItem = item;
        if (!item.present) fail("login item: not written at the start after app.openAtLogin true");
        else if (!item.command?.includes("AKOU_HEADLESS=1"))
          fail(`login item: its command does not set AKOU_HEADLESS=1: ${item.command}`);
        p.appLog = appLog();
      }
      if (!(await app.quit(configDir))) fail("headless start: the app did not quit within 30 s");
    }

    // 3. The login item's own command: what the session runs at the next login.
    {
      const item = machine.loginItem();
      const p: Record<string, unknown> = { command: item.command };
      phases.loginCommand = p;
      if (item.command) {
        const mark = machine.trayMark();
        if (MAC) {
          // As launchd runs it at login: a copy of the LaunchAgent, its label and the scratch
          // AKOU_HOME and AKOU_MODELS_DIR added, bootstrapped into this user's session.
          const copy = join(work, `${LOGIN_LABEL}.g1.plist`);
          copyFileSync(loginItemPath(process.platform, homedir()) as string, copy);
          const edits = [
            ["Label", `${LOGIN_LABEL}.g1`],
            ["EnvironmentVariables.AKOU_HOME", home],
            ["EnvironmentVariables.AKOU_MODELS_DIR", modelsDir],
          ];
          for (const [key, value] of edits)
            spawnSync("plutil", ["-replace", key as string, "-string", value as string, copy]);
          const boot = spawnSync("launchctl", ["bootstrap", gui, copy], { encoding: "utf8" });
          p.via = `launchctl bootstrap ${gui.replace(/\d+$/, "<uid>")}: exit ${boot.status} ${(boot.stderr ?? "").trim()}`;
          if (boot.status !== 0) fail(`login item: launchd did not load its copy: ${boot.stderr}`);
        } else app.start({ command: item.command });
        const status = await app.answering(120_000);
        p.status = status?.app ?? null;
        if (!status)
          fail(`login item: its command did not start akou; launcher output: ${app.tail()}`);
        else {
          if ((status.app as { headless?: unknown }).headless !== true)
            fail("login item: the app it started is not headless");
          const tray = await waitFor(() => machine.tray(mark).items, 30_000);
          p.tray = tray;
          if (tray.length === 0) fail("login item: the app it started has no tray item");
          await sleep(10_000);
          p.windows = machine.windows();
          if ((p.windows as ShownWindow[]).length > 0)
            fail("login item: the app it started showed a window");
          p.screenshot = machine.screenshot(join(shots, "4-login-item.png"))
            ? "4-login-item.png"
            : null;
          await (await hotkeyToggles(p, "login item hotkey"))();
          const off = app.akou("config", "set", "app.openAtLogin", "false");
          if (off.code !== 0) fail(`config set app.openAtLogin false failed: ${off.out}`);
          p.appLog = appLog();
        }
        if (!(await app.quit(configDir)))
          fail("login item start: the app did not quit within 30 s");
        if (MAC) spawnSync("launchctl", ["bootout", `${gui}/${LOGIN_LABEL}.g1`]);
      }
    }

    // 4. The login item off: the next start removes it, and shows the window again.
    {
      // Set off through `akou config set` in step 3; when step 3 could not run, in the file.
      const cfgFile = join(configDir, "config.json");
      const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
      const offBy = cfg["app.openAtLogin"] === false ? "akou config set" : "config.json";
      writeFileSync(cfgFile, `${JSON.stringify({ ...cfg, "app.openAtLogin": false }, null, 2)}\n`);
      app.start({ launcher, headless: false });
      const status = await app.answering(120_000);
      const p: Record<string, unknown> = { status: status?.app ?? null };
      phases.loginOff = p;
      p.setOffBy = offBy;
      if (!status) fail(`last start: the API never answered; launcher output: ${app.tail()}`);
      else {
        p.windows = await waitFor(() => machine.windows(), 60_000);
        if ((p.windows as ShownWindow[]).length === 0) fail("last start: no window showed");
        p.loginItem = machine.loginItem();
        if ((p.loginItem as { present: boolean }).present)
          fail("login item: still there after app.openAtLogin false and a start");
      }
      if (!(await app.quit(configDir))) fail("last start: the app did not quit within 30 s");
    }
  } catch (err) {
    fail(`the run stopped: ${(err as Error).message}`);
    await app.quit(configDir).catch(() => false);
  } finally {
    machine.tearDown();
    if (MAC) {
      spawnSync("launchctl", ["bootout", `${gui}/${LOGIN_LABEL}.g1`]);
      // A run that stopped early must not leave a LaunchAgent that starts this scratch app at the
      // next login; one that names anything else is not the gate's to remove.
      const agent = loginItemPath(process.platform, homedir()) as string;
      if (existsSync(agent) && readFileSync(agent, "utf8").includes(work)) {
        rmSync(agent);
        phases.cleanup = "removed the LaunchAgent this run left";
      }
    }
    // Windows keeps a file open a moment after its process ends; a leftover temp folder is no
    // finding.
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
    } catch {}
  }

  const result = {
    gate: "G1",
    platform: hostPlatform(),
    display: WIN
      ? "Windows desktop session"
      : MAC
        ? `macOS ${spawnSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).stdout.trim()} desktop session`
        : "X11: Xvfb with Openbox (Wayland not covered)",
    hotkey: HOTKEY,
    ...(MAC ? { macos: { ...macos, presses: machine.presses } } : {}),
    phases,
    quitFailures: app.quitFailures,
    verdict: problems.length === 0 ? "pass" : "fail",
    problems,
  };
  const text = JSON.stringify(result, null, 2);
  const out = opt("--out");
  if (out) writeFileSync(out, `${text}\n`);
  console.log(text);
  if (problems.length > 0) process.exitCode = 1;
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    // A run that stops before its phases still leaves a result to read.
    const result = {
      gate: "G1",
      platform: hostPlatform(),
      verdict: "fail",
      problems: [`the run stopped: ${(err as Error).stack ?? err}`],
    };
    const out = opt("--out");
    if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = 1;
  }
}
