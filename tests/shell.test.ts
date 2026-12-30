/**
 * The desktop shell's pieces that need no ElectroBun (docs/DESIGN.md sections 1.5, 7 and 9): the
 * window's RPC handlers, the shell over a fake `NativeUi`, the login item, the ElectroBun config and
 * the Info.plist patch. Nothing here opens a window: the SDK exists only inside a Hutch build.
 */

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import config, {
  BUILT,
  MAIN_OUT,
  SHERPA_LIBS,
  sherpaCopies,
  transcribeCppCopies,
} from "../electrobun.config.ts";
import { ICONSET, ICONSET_FILES } from "../scripts/app-icon.ts";
import { MIN_MACOS, WRAPPER_AUTOCLOSE } from "../scripts/build-app.ts";
import { png, trayIconFiles } from "../scripts/tray-icons.ts";
import type { LogEvent } from "../src/core/log/events.ts";
import { BUNDLE_ID } from "../src/main/app-info.ts";
import { Bridge } from "../src/main/window/bridge.ts";
import { TOGGLE_COMMAND, waylandSession } from "../src/main/window/hotkey.ts";
import {
  autostartDesktop,
  isLoginItem,
  LOGIN_LABEL,
  launchAgentPlist,
  loginItemPath,
  loginProgram,
  setLoginItem,
} from "../src/main/window/login-item.ts";
import { type WindowSend, windowRpc } from "../src/main/window/rpc.ts";
import {
  type AppMenuItem,
  DOCS_URL,
  hotkeyFor,
  Shell,
  type ShellApp,
  TRAY_DIR,
  trayImage,
  trayMenu,
  trayRecording,
  trayTitle,
  WINDOW_URL,
} from "../src/main/window/shell.ts";
import { appRig } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { tempDir } from "./helpers.ts";
import { fakeMachoDylib, machoLinkedLibs } from "./macho-helpers.ts";
import { fakeUi } from "./shell-helpers.ts";

const ROOT = join(import.meta.dir, "..");
const LONG = 30_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Why a tray item would show nothing, or null when its image would show (DK-T1). Every macOS image
 * is a template, the recording one too, so the menu bar inks it on any bar (DK-T2).
 */
function trayImageFault(
  o: { title?: string; image?: string; template?: boolean },
  platform: string,
): string | null {
  if (!o.image) return "no image";
  if (!existsSync(o.image)) return "no file";
  const b = readFileSync(o.image);
  if (platform === "win32") {
    if (b.readUInt32BE(0) !== 0x00000100 || b.readUInt16LE(4) < 1) return "not an ICO";
    return o.template ? "a template image off macOS" : null;
  }
  if (!b.subarray(0, 8).equals(PNG_SIGNATURE)) return "not a PNG";
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  if (w !== h || w < 16) return `a ${w}x${h} image`;
  // Colour type 6: RGBA. A template image is its alpha channel.
  if (b[25] !== 6) return "no alpha channel";
  if ((platform === "darwin") !== (o.template === true)) {
    return "the template flag is wrong";
  }
  return null;
}

/** The RGBA pixels of each PNG in a tray file: the file itself, or each frame of an ICO. */
function trayPixels(file: string): Uint8Array[] {
  const b = readFileSync(file);
  const pngs = b.subarray(0, 8).equals(PNG_SIGNATURE)
    ? [b]
    : Array.from({ length: b.readUInt16LE(4) }, (_, i) => {
        const e = 6 + 16 * i;
        const at = b.readUInt32LE(e + 12);
        return b.subarray(at, at + b.readUInt32LE(e + 8));
      });
  return pngs.map((p) => {
    const size = p.readUInt32BE(16);
    let idat = Buffer.alloc(0);
    for (let at = 8; at < p.length; ) {
      const len = p.readUInt32BE(at);
      if (p.toString("ascii", at + 4, at + 8) === "IDAT") {
        idat = Buffer.concat([idat, p.subarray(at + 8, at + 8 + len)]);
      }
      at += 12 + len;
    }
    // `scripts/tray-icons.ts` leaves every row unfiltered: a filter byte, then the row.
    const rows = inflateSync(idat);
    const px = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      px.set(rows.subarray(y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1)), y * size * 4);
    }
    return px;
  });
}

/** How many pixels of an image are more opaque than not: the shape a template image draws. */
function inked(px: Uint8Array): number {
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if ((px[i] as number) > 128) n++;
  return n;
}

/** The alpha of the pixel at (x, y) of a square RGBA image. */
function alphaAt(px: Uint8Array, x: number, y: number): number {
  const size = Math.sqrt(px.length / 4);
  return px[(y * size + x) * 4 + 3] as number;
}

/** How many opaque pixels of an image are red: the recording dot. */
function redPixels(px: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    const [r = 0, g = 0, b = 0, a = 0] = px.subarray(i, i + 4);
    if (a > 128 && r > 200 && g < 100 && b < 100) n++;
  }
  return n;
}

/** What `iconutil` would refuse in an iconset: a missing file, or one that is not a PNG of its size. */
function iconsetFaults(dir: string): string[] {
  const faults: string[] = [];
  for (const [name, px] of Object.entries(ICONSET_FILES)) {
    const file = join(dir, name);
    if (!existsSync(file)) {
      faults.push(`${name}: missing`);
      continue;
    }
    const b = readFileSync(file);
    if (!b.subarray(0, 8).equals(PNG_SIGNATURE)) faults.push(`${name}: not a PNG`);
    else if (b.readUInt32BE(16) !== px || b.readUInt32BE(20) !== px)
      faults.push(`${name}: ${b.readUInt32BE(16)} px, not ${px}`);
  }
  return faults;
}

const EDIT_ROLES = ["undo", "redo", "cut", "copy", "paste", "selectAll"];

function roles(items: readonly AppMenuItem[] | null, into = new Set<string>()): Set<string> {
  for (const i of items ?? []) {
    if ("role" in i && i.role) into.add(i.role);
    if ("submenu" in i && i.submenu) roles(i.submenu, into);
  }
  return into;
}

function missingRoles(menu: readonly AppMenuItem[] | null, want: string[]): string[] {
  const have = roles(menu);
  return want.filter((r) => !have.has(r));
}

function findItem(items: readonly AppMenuItem[] | null, action: string): AppMenuItem | undefined {
  for (const i of items ?? []) {
    if ("action" in i && i.action === action) return i;
    const inner = "submenu" in i && i.submenu ? findItem(i.submenu, action) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

describe("the window's RPC handlers (main side)", () => {
  test(
    "follow pushes the backlog and live events once each; unfollow stops it",
    async () => {
      const rig = await appRig();
      const id = await rig.startCall();
      const pushed: { stream: string; kind: string; data?: unknown }[] = [];
      const send: WindowSend = {
        followed: (m) => pushed.push(m),
        asked: () => {},
        status: () => {},
        showCall: () => {},
        showSettings: () => {},
        askQuit: () => {},
      };
      const rpc = windowRpc(
        new Bridge(rig.app),
        () => send,
        async () => false,
      );
      expect((await rpc.handlers.follow({ stream: "s1", call: id, after: 0 })).ok).toBe(true);
      const events = () =>
        pushed.flatMap((m) =>
          m.kind === "events"
            ? (m.data as LogEvent[])
            : m.kind === "event"
              ? [m.data as LogEvent]
              : [],
        );
      await until(() => events().length >= 3, 5000, "backlog");
      const seqs = events().map((e) => e.seq);
      expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
      expect(seqs[0]).toBe(1);
      const api = await rpc.handlers.api({ method: "GET", path: `/calls/${id}` });
      expect(api.status).toBe(200);
      await rpc.handlers.unfollow({ stream: "s1" });
      const before = pushed.length;
      await rig.api("POST", `/calls/${id}/notes`, { text: "after unfollow" });
      await Bun.sleep(300);
      expect(pushed.filter((m, i) => i >= before && m.kind === "event").length).toBe(0);
      await rig.api("POST", "/calls/live/stop");
      rpc.close();
      await rig.close();
    },
    LONG,
  );

  test(
    "audio comes back as base64 of the part's bytes",
    async () => {
      const rig = await appRig();
      const id = await rig.startCall();
      await rig.api("POST", "/calls/live/stop");
      const folder = (await rig.api("GET", `/calls/${id}`)).body.folder as string;
      writeFileSync(join(folder, "audio", "part-001.opus"), new Uint8Array([1, 2, 3, 250]));
      const rpc = windowRpc(
        new Bridge(rig.app),
        () => ({}) as WindowSend,
        async () => false,
      );
      const a = await rpc.handlers.audio({ call: id, part: 1 });
      expect([...Buffer.from(a.base64, "base64")]).toEqual([1, 2, 3, 250]);
      expect(a.type).toBe("audio/ogg");
      rpc.close();
      await rig.close();
    },
    LONG,
  );
});

describe("the desktop shell over a fake NativeUi", () => {
  function fakeApp() {
    const state = {
      live: false,
      paused: false,
      login: false,
      quits: 0,
      starts: 0,
      windows: 0,
      /** How many times the shell read the status: one per refresh. */
      reads: 0,
    };
    let shell: Shell | null = null;
    const app: ShellApp = {
      status: async () => {
        state.reads++;
        return {
          live: state.live
            ? {
                call: "c1",
                title: "Weekly sync",
                workspace: "work",
                state: state.paused ? "paused" : "recording",
                startedAt: 1_000_000,
                lost: [],
              }
            : null,
          share: { active: false },
        };
      },
      start: async () => {
        state.starts++;
        state.live = true;
        return { ok: true, call: "c1" };
      },
      stopLive: async () => {
        state.live = false;
      },
      pauseLive: async () => {
        state.paused = true;
      },
      resumeLive: async () => {
        state.paused = false;
      },
      config: () => ({ settings: { "app.hotkey": "", "app.openAtLogin": state.login } }),
      quit: async () => {
        state.quits++;
      },
      quitUnlessLive: async () => null,
      openSettingsPane: async () => false,
      openWindow: async (call) => {
        state.windows++;
        shell?.show(call);
      },
      onAnnounce: () => () => {},
    };
    return { app, state, bind: (s: Shell) => (shell = s) };
  }

  const bridgeStub = {
    watchLifecycle: () => () => {},
    app: { status: async () => ({}), watch: () => () => {} },
  } as unknown as Bridge;

  test("the hotkey is the platform default unless set", () => {
    expect(hotkeyFor("", "darwin")).toBe("Alt+Command+R");
    expect(hotkeyFor("", "linux")).toBe("Control+Shift+F9");
    expect(hotkeyFor(" Control+Shift+K ", "win32")).toBe("Control+Shift+K");
  });

  test("[DK-K8] A hotkey Wayland never delivers: none is registered or shown, and the log names the way that works", async () => {
    expect(waylandSession("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
    expect(waylandSession("linux", { XDG_SESSION_TYPE: "wayland", DISPLAY: ":0" })).toBe(true);
    expect(waylandSession("linux", { WAYLAND_SOCKET: "7" })).toBe(true);
    expect(waylandSession("linux", { XDG_SESSION_TYPE: "x11", DISPLAY: ":0" })).toBe(false);
    expect(waylandSession("darwin", { WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
    for (const wayland of [true, false]) {
      const f = fakeUi({ platform: "linux" });
      const a = fakeApp();
      const lines: string[] = [];
      const shell = new Shell(a.app, bridgeStub, f.ui, {
        platform: "linux",
        wayland,
        setLoginItem: async () => {},
        onLog: (_level, msg) => lines.push(msg),
      });
      a.bind(shell);
      await shell.start();
      // The fake's grab always succeeds, as the SDK's does: X11 is the control that takes it.
      expect([...f.shortcuts.keys()]).toEqual(wayland ? [] : ["Control+Shift+F9"]);
      expect(shell.registeredHotkey()).toBe(wayland ? null : "Control+Shift+F9");
      expect(shell.hotkeyBlocked()).toBe(wayland ? "wayland" : null);
      expect(lines.some((l) => l.includes(TOGGLE_COMMAND))).toBe(wayland);
      await shell.close();
    }
  });

  test.skipIf(process.platform === "win32")(
    "[DK-K8] the shortcut's command starts a recording only when akou says that none is live (skipped on Windows: needs a POSIX shell)",
    () => {
      const t = tempDir();
      const said = join(t.dir, "said");
      writeFileSync(
        join(t.dir, "akou"),
        `#!/bin/sh\necho "$1$AKOU_URL" >> "${said}"\n[ "$1" = start ] || exit "$STOP"\n`,
        { mode: 0o755 },
      );
      // 0 stopped it, 3 nothing is live; any other code leaves open whether a call records.
      for (const [stop, ran, code] of [
        [0, "stop\n", 0],
        [3, "stop\nstart\n", 0],
        [69, "stop\n", 1],
        [70, "stop\n", 1],
      ] as const) {
        rmSync(said, { force: true });
        // As typed in a terminal: another shell reads the whole command first.
        const r = spawnSync("sh", ["-c", TOGGLE_COMMAND], {
          env: {
            PATH: `${t.dir}:${process.env.PATH}`,
            STOP: String(stop),
            AKOU_URL: "https://akou.example",
          },
        });
        expect([stop, readFileSync(said, "utf8"), r.status]).toEqual([stop, ran, code]);
      }
      t.cleanup();
    },
  );

  test("[T3.6] Minutes to start: the hotkey and the tray start a call directly, and stop it", async () => {
    const f = fakeUi();
    const a = fakeApp();
    const logins: boolean[] = [];
    const shell = new Shell(a.app, bridgeStub, f.ui, {
      platform: "darwin",
      setLoginItem: async (on) => logins.push(on),
    });
    a.bind(shell);
    await shell.start();
    expect([...f.shortcuts.keys()]).toEqual(["Alt+Command+R"]);
    expect(logins).toEqual([false]);
    // No window was opened to start: the shell opens it only when asked.
    expect(f.log.filter((l) => l.startsWith("window"))).toEqual([]);
    await (f.shortcuts.get("Alt+Command+R") as () => Promise<void>)();
    expect(a.state).toMatchObject({ starts: 1, live: true });
    await shell.toggle();
    expect(a.state.live).toBe(false);
    f.tray("record");
    await until(() => a.state.live, 1000, "tray record");
    expect(a.state.starts).toBe(2);
    await shell.close();
  });

  test("[DK-M7] A webview left at its old size: a report while a move is still settling nudges nothing; the same report once it settled does", async () => {
    const f = fakeUi();
    const a = fakeApp();
    const shell = new Shell(a.app, bridgeStub, f.ui, {
      platform: "darwin",
      setLoginItem: async () => {},
    });
    a.bind(shell);
    await shell.start();
    shell.show();
    await f.boot();
    const asked = () => f.log.filter((l) => l === "measure").length;
    await until(() => asked() === 1, 2000, "the first measure");
    const sizes = () => f.log.filter((l) => l.startsWith("size "));
    // Mid-drag: the page's size lags the window's, and the report races the move.
    f.moveWindow({ x: 10, y: 10, width: 1280, height: 820 });
    await f.viewport({ width: 1280, height: 540, dpr: 2 });
    await Bun.sleep(100);
    expect(sizes()).toEqual([]);
    // Settled: the shell asks, and the same report nudges.
    await until(() => asked() === 2, 2000, "the settled measure");
    await f.viewport({ width: 1280, height: 540, dpr: 2 });
    await until(() => sizes().length === 2, 2000, "the nudge");
    expect(sizes()).toEqual(["size 1281x820", "size 1280x820"]);
    await shell.close();
  });

  test("[DK-M7] A webview left at its old size: on macOS a move asks the page for its viewport, and a short page re-fits the window; elsewhere nothing", async () => {
    for (const platform of ["darwin", "linux"]) {
      const f = fakeUi();
      const a = fakeApp();
      const shell = new Shell(a.app, bridgeStub, f.ui, {
        platform,
        setLoginItem: async () => {},
      });
      a.bind(shell);
      await shell.start();
      shell.show();
      await f.boot();
      f.moveWindow({ x: 10, y: 10, width: 1280, height: 820 });
      const asked = () => f.log.filter((l) => l === "measure").length;
      if (platform === "darwin") await until(() => asked() === 1, 2000, "the page asked");
      else {
        await Bun.sleep(400);
        expect(asked()).toBe(0);
      }
      await f.viewport({ width: 1280, height: 540, dpr: 2 });
      const sizes = () => f.log.filter((l) => l.startsWith("size "));
      if (platform === "darwin") {
        await until(() => sizes().length === 2, 2000, "the nudge");
        expect(sizes()).toEqual(["size 1281x820", "size 1280x820"]);
      } else {
        await Bun.sleep(200);
        expect(sizes()).toEqual([]);
      }
      await shell.close();
    }
  });

  test("the tray menu follows the state, and has no Open at login item", () => {
    expect(trayMenu({ live: null })[0]).toMatchObject({ action: "record" });
    const live = { call: "c1", title: "Sync", workspace: "work", state: "recording" } as never;
    expect(trayMenu({ live }).find((i) => i.type === "normal" && i.action === "stop")).toBeTruthy();
    for (const m of [trayMenu({ live: null }), trayMenu({ live })]) {
      expect(m.some((i) => i.type === "normal" && i.action === "login")).toBe(false);
    }
    expect(trayTitle({ live: null, share: { active: false } })).toBe("");
    expect(trayTitle({ live: { state: "recording" } as never, share: { active: false } })).toBe("");
    expect(trayTitle({ live: { state: "paused" } as never, share: { active: false } })).toBe("❚❚");
    expect(trayTitle({ live: null, share: { active: true } })).toBe("● shared");
  });

  test("[DK-L2] a changed app.openAtLogin applies the login item at the next refresh, once", async () => {
    const f = fakeUi();
    const a = fakeApp();
    let lifecycle = () => {};
    const bridge = {
      ...bridgeStub,
      watchLifecycle: (fn: () => void) => {
        lifecycle = fn;
        return () => {};
      },
    } as unknown as Bridge;
    const logins: boolean[] = [];
    const shell = new Shell(a.app, bridge, f.ui, {
      platform: "linux",
      setLoginItem: async (on) => logins.push(on),
    });
    await shell.start();
    expect(logins).toEqual([false]);
    // Settings saved it: the save asks for a refresh, which applies it.
    a.state.login = true;
    lifecycle();
    await until(() => logins.length === 2, 1000, "the login item on");
    // A refresh with the same setting applies nothing again.
    const reads = a.state.reads;
    lifecycle();
    await until(() => a.state.reads > reads, 1000, "a refresh");
    await Bun.sleep(20);
    expect(logins).toEqual([false, true]);
    a.state.login = false;
    lifecycle();
    await until(() => logins.length === 3, 1000, "the login item off");
    expect(logins).toEqual([false, true, false]);
    await shell.close();
  });

  test("show opens one window on the page, reuses it, and passes the call to the page", async () => {
    const f = fakeUi();
    const a = fakeApp();
    const shell = new Shell(a.app, bridgeStub, f.ui, {
      platform: "darwin",
      setLoginItem: async () => {},
    });
    await shell.start();
    shell.show();
    shell.show("c9");
    expect(f.log.filter((l) => l.startsWith("window"))).toEqual([`window ${WINDOW_URL}`]);
    // A new page is still loading and would drop the message: it waits for the page's boot.
    expect(f.log).not.toContain("call c9");
    await f.boot();
    expect(f.log.filter((l) => l === "call c9")).toEqual(["call c9"]);
    // The booted page gets the next one at once.
    shell.show("c8");
    expect(f.log).toContain("call c8");
    await shell.close();
    expect(f.log).toContain("close");
    expect(f.log).toContain("tray removed");
    expect(f.shortcuts.size).toBe(0);
  });

  test("[DK-T1] An invisible tray: the tray always gets the platform's icon, idle included", async () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const f = fakeUi();
      const a = fakeApp();
      const shell = new Shell(a.app, bridgeStub, f.ui, { platform, setLoginItem: async () => {} });
      await shell.start();
      expect(f.trays).toHaveLength(1);
      expect(trayImageFault(f.trays[0] ?? {}, platform)).toBeNull();
      // Idle has no text title, so the image is all the menu bar shows.
      expect(f.title()).toBe("");
      await shell.close();
    }
    // Positive controls: no image, a missing file and the wrong format all fail the same check.
    expect(trayImageFault({ title: "" }, "darwin")).toBe("no image");
    expect(trayImageFault({ image: join(TRAY_DIR, "none.png"), template: true }, "darwin")).toBe(
      "no file",
    );
    expect(trayImageFault({ ...trayImage("darwin"), template: false }, "win32")).toBe("not an ICO");
    expect(trayImageFault({ ...trayImage("win32") }, "linux")).toBe("not a PNG");
  });

  test("[DK-T2] A recording call: a distinct mark, a template on macOS, the dot red elsewhere", async () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const f = fakeUi();
      const a = fakeApp();
      // The app's lifecycle events, as the bridge sends one when a call starts or ends.
      let lifecycle = () => {};
      const bridge = {
        ...bridgeStub,
        watchLifecycle: (fn: () => void) => {
          lifecycle = fn;
          return () => {};
        },
      } as unknown as Bridge;
      const shell = new Shell(a.app, bridge, f.ui, { platform, setLoginItem: async () => {} });
      await shell.start();
      // Idle: no red anywhere, so the idle icon never reads as recording.
      for (const px of trayPixels(f.trays[0]?.image ?? "")) expect(redPixels(px)).toBe(0);
      f.tray("record");
      await until(() => a.state.live, 1000, "tray record");
      lifecycle();
      await until(() => f.trayImages.length === 1, 1000, "the recording image");
      const rec = f.trayImages[0] ?? { image: "", template: false };
      expect(rec).toEqual(trayImage(platform, true));
      expect(trayImageFault(rec, platform)).toBeNull();
      for (const px of trayPixels(rec.image)) {
        // A template has no colour to show: the macOS mark is its own shape (the next test).
        if (platform === "darwin") expect(redPixels(px)).toBe(0);
        else expect(redPixels(px)).toBeGreaterThan(0);
      }
      // A refresh in the same state sets no image: on macOS each one is a new status item.
      const reads = a.state.reads;
      lifecycle();
      await until(() => a.state.reads > reads, 1000, "a refresh");
      await Bun.sleep(20);
      expect(f.trayImages).toHaveLength(1);
      f.tray("stop");
      await until(() => !a.state.live, 1000, "tray stop");
      lifecycle();
      await until(() => f.trayImages.length === 2, 1000, "the idle image");
      expect(f.trayImages[1]).toEqual(trayImage(platform));
      expect(trayImageFault(f.trayImages[1] ?? {}, platform)).toBeNull();
      expect(f.title()).toBe("");
      await shell.close();
    }
    // A paused call is not recording: the idle mark, and its title says paused.
    expect(trayRecording({ live: { state: "paused" } as never })).toBe(false);
    expect(trayRecording({ live: { state: "recording" } as never })).toBe(true);
    expect(trayRecording({ live: null })).toBe(false);
    // Positive control: the macOS recording image given as a plain image fails.
    expect(trayImageFault({ ...trayImage("darwin", true), template: false }, "darwin")).toBe(
      "the template flag is wrong",
    );
  });

  test("[DK-T2] An invisible recording mark: on macOS it is a template whose shape differs from idle", () => {
    const idle = trayImage("darwin");
    const rec = trayImage("darwin", true);
    // Both templates: the menu bar inks them for its own colour, translucent, dark, light or open.
    expect(idle.template).toBe(true);
    expect(rec.template).toBe(true);
    const [i] = trayPixels(idle.image);
    const [r] = trayPixels(rec.image);
    if (!i || !r) throw new Error("no pixels");
    // A filled disc with the mark cut out: more ink than the idle mark's ring and stem.
    expect(inked(r)).toBeGreaterThan(inked(i));
    // The dot (the centre) and the ring (8 units out) are cut out; the disc between ring and edge
    // (13 units out) and the counter between dot and ring (5 units out) are ink. Idle is the reverse.
    expect(alphaAt(r, 16, 16)).toBe(0);
    expect(alphaAt(r, 16, 8)).toBe(0);
    expect(alphaAt(r, 16, 3)).toBe(255);
    expect(alphaAt(r, 11, 16)).toBe(255);
    expect(alphaAt(i, 16, 16)).toBe(255);
    expect(alphaAt(i, 16, 0)).toBe(0);
    // The stem is cut out too, with ink beyond it.
    expect(alphaAt(r, 24, 16)).toBe(0);
    expect(alphaAt(r, 28, 16)).toBe(255);
    // The disc sits inside the image: the corners are clear.
    expect(alphaAt(r, 0, 0)).toBe(0);
  });

  test("[DK-T1] A wide tray item: each macOS template loads at 16 pt, so the item is no wider than it", () => {
    // The SDK gives the status item the file's image and shrinks it to 16 pt after; the item keeps
    // the first width. A file only loads at 16 pt when its pHYs says 144 dpi.
    const points = (p: Buffer): number => {
      const px = p.readUInt32BE(16);
      for (let at = 8; at < p.length; ) {
        const len = p.readUInt32BE(at);
        if (p.toString("ascii", at + 4, at + 8) === "pHYs" && p[at + 16] === 1) {
          return (px * 72) / (p.readUInt32BE(at + 8) * 0.0254);
        }
        at += 12 + len;
      }
      return px; // no pHYs: 72 dpi, one point per pixel
    };
    for (const recording of [false, true]) {
      const file = readFileSync(trayImage("darwin", recording).image);
      expect(Math.round(points(file))).toBe(16);
    }
    // The positive control: the same mark with no pHYs, as shipped until 1.7.4, loads at 32 pt.
    expect(points(png(32, new Uint8Array(32 * 32 * 4)))).toBe(32);
  });

  test("[DK-T1] A small mark: the macOS idle glyph is 14 pt tall, like its neighbours, with sharp edges", () => {
    // The inked extent of an image, in pixels, along x and along y.
    const extent = (px: Uint8Array): [number, number] => {
      const size = Math.sqrt(px.length / 4);
      const xs: number[] = [];
      const ys: number[] = [];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (alphaAt(px, x, y) > 128) {
            xs.push(x);
            ys.push(y);
          }
        }
      }
      return [Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1];
    };
    const [idle] = trayPixels(trayImage("darwin").image);
    if (!idle) throw new Error("no pixels");
    // 28 of 32 px at 144 dpi: 14 pt, where the brand mark filled 10.
    expect(extent(idle)).toEqual([28, 28]);
    // The stem's straight edges land on whole pixels: full ink beside clear, no grey column.
    expect(alphaAt(idle, 25, 16)).toBe(255);
    expect(alphaAt(idle, 24, 16)).toBe(0);
    expect(alphaAt(idle, 29, 16)).toBe(255);
    expect(alphaAt(idle, 30, 16)).toBe(0);
    // The positive control: the brand mark, still the Linux icon, fills 20 px of its 32.
    const [brand] = trayPixels(trayImage("linux").image);
    if (!brand) throw new Error("no pixels");
    expect(extent(brand)).toEqual([20, 20]);
  });

  test("[DK-T2] With no display the tray keeps its item: the mark changes once a display is back", async () => {
    const f = fakeUi();
    const a = fakeApp();
    let lifecycle = () => {};
    const bridge = {
      ...bridgeStub,
      watchLifecycle: (fn: () => void) => {
        lifecycle = fn;
        return () => {};
      },
    } as unknown as Bridge;
    // A Mac with no display: on macOS a new mark is a new status item, which crashed the SDK there.
    const display = f.areas;
    f.areas = [];
    const shell = new Shell(a.app, bridge, f.ui, {
      platform: "darwin",
      setLoginItem: async () => {},
    });
    await shell.start();
    f.tray("record");
    await until(() => a.state.live, 1000, "tray record");
    const reads = a.state.reads;
    lifecycle();
    // A status read proves a refresh ran after the call started.
    await until(() => a.state.reads > reads, 1000, "a refresh");
    await Bun.sleep(20);
    expect(f.trayImages).toEqual([]);
    expect(f.trays).toHaveLength(1);
    // A display again: the next refresh shows the recording mark.
    f.areas = display;
    lifecycle();
    await until(() => f.trayImages.length === 1, 1000, "the recording image");
    expect(f.trayImages[0]).toEqual(trayImage("darwin", true));
    await shell.close();
  });

  test("the tray icons on disk are the ones scripts/tray-icons.ts draws", () => {
    const files = trayIconFiles();
    expect(Object.keys(files).sort()).toEqual([
      "akou-recording-template.png",
      "akou-recording.ico",
      "akou-recording.png",
      "akou-template.png",
      "akou.ico",
      "akou.png",
    ]);
    for (const [name, bytes] of Object.entries(files)) {
      expect(Buffer.from(readFileSync(join(TRAY_DIR, name))).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  test("[DK-M1] the application menu carries the Edit roles, so copy and paste work in the notepad and the ask box", async () => {
    const f = fakeUi();
    const a = fakeApp();
    const shell = new Shell(a.app, bridgeStub, f.ui, {
      platform: "darwin",
      setLoginItem: async () => {},
    });
    a.bind(shell);
    await shell.start();
    const menu = f.appMenu();
    expect(missingRoles(menu, EDIT_ROLES)).toEqual([]);
    expect(missingRoles(menu, ["about", "hide", "quit", "minimize", "zoom", "close"])).toEqual([]);
    // Positive control: the same check on a menu without Copy, and on no menu at all.
    const noCopy = (menu ?? []).map((m) =>
      "submenu" in m && m.submenu
        ? { ...m, submenu: m.submenu.filter((i) => !("role" in i && i.role === "copy")) }
        : m,
    );
    expect(missingRoles(noCopy, EDIT_ROLES)).toEqual(["copy"]);
    expect(missingRoles(null, EDIT_ROLES)).toEqual(EDIT_ROLES);
    // Settings… with no window opens the window on Settings once its page has booted; the Help
    // item opens the docs.
    expect(findItem(menu, "settings")).toMatchObject({ label: "Settings…", accelerator: "," });
    f.menu("settings");
    await until(() => a.state.windows === 1, 1000, "the window");
    expect(f.log).not.toContain("settings");
    await f.boot();
    await until(() => f.log.includes("settings"), 1000, "the settings pane");
    // With the page up, Settings… reaches it directly.
    f.menu("settings");
    await until(() => f.log.filter((l) => l === "settings").length === 2, 1000, "again");
    expect(findItem(menu, "docs")).toMatchObject({ label: "Open the docs" });
    f.menu("docs");
    expect(f.log).toContain(`open ${DOCS_URL}`);
    await shell.close();
  });

  /** A shell whose bridge hands the test the app's event watcher, to feed it health events. */
  async function healthShell(f: ReturnType<typeof fakeUi>) {
    let watcher: (call: string, e: LogEvent) => void = () => {};
    const bridge = {
      watchLifecycle: () => () => {},
      app: {
        status: async () => ({}),
        watch: (fn: typeof watcher) => {
          watcher = fn;
          return () => {};
        },
      },
    } as unknown as Bridge;
    const shell = new Shell(fakeApp().app, bridge, f.ui, {
      platform: "darwin",
      setLoginItem: async () => {},
    });
    await shell.start();
    const health = (ch: "mic" | "call", state: string) =>
      watcher("c1", { type: "health", ch, state } as unknown as LogEvent);
    return { shell, health };
  }

  test("[DK-N2] a window shown without the focus leaves the capture notices on", async () => {
    const f = fakeUi({ focusOnShow: false });
    const { shell, health } = await healthShell(f);
    // An agent or `akou open` shows the window while the user stays in the meeting app.
    shell.show();
    health("call", "dead");
    expect(f.notices.map((n) => n.title)).toEqual(["Call side silent"]);
    // Positive control: once the OS says the window has the focus, its banner says it instead.
    f.focus(true);
    health("mic", "dead");
    expect(f.notices).toHaveLength(1);
    f.focus(false);
    health("mic", "dead");
    expect(f.notices.map((n) => n.title)).toEqual(["Call side silent", "Microphone silent"]);
    await shell.close();
  });

  test("[DK-N2] a new capture state on the same channel within the minute still notifies", async () => {
    const f = fakeUi();
    const { shell, health } = await healthShell(f);
    health("call", "dead");
    health("call", "dead");
    expect(f.notices).toHaveLength(1);
    // The helper's `permission-suspect` names the fix; a `dead` a moment earlier must not hide it.
    health("call", "permission-suspect");
    expect(f.notices.map((n) => n.body)).toEqual([
      "akou is rebuilding the capture.",
      "Check that akou is allowed in System Settings > Privacy & Security > System Audio Recording.",
    ]);
    await shell.close();
  });

  test("off macOS the webview handles the clipboard keys itself: no application menu is set", async () => {
    for (const platform of ["win32", "linux"]) {
      const f = fakeUi();
      const shell = new Shell(fakeApp().app, bridgeStub, f.ui, {
        platform,
        setLoginItem: async () => {},
      });
      await shell.start();
      expect(f.appMenu()).toBeNull();
      await shell.close();
    }
  });

  test("[spike] Signals swallowed by the shell: the first quit is held until the app has quit", async () => {
    const f = fakeUi();
    const a = fakeApp();
    const shell = new Shell(a.app, bridgeStub, f.ui, {
      platform: "darwin",
      setLoginItem: async () => {},
    });
    await shell.start();
    expect(f.quitRequested()).toBe(true);
    await until(() => f.log.includes("quit"), 1000, "the quit after the app's");
    expect(a.state.quits).toBe(1);
    // The second before-quit (from ui.quit) is let through.
    expect(f.quitRequested()).toBe(false);
    await shell.close();
  });
});

describe("the login item", () => {
  test("macOS: a LaunchAgent that starts the app headless, and removing it removes it", async () => {
    const t = tempDir();
    const o = {
      platform: "darwin",
      home: t.dir,
      program: "/Applications/akou & co.app/Contents/MacOS/launcher",
    };
    expect(await isLoginItem(o)).toBe(false);
    await setLoginItem(true, o);
    const path = loginItemPath("darwin", t.dir) as string;
    const plist = readFileSync(path, "utf8");
    expect(plist).toContain(`<string>${LOGIN_LABEL}</string>`);
    expect(plist).toContain("akou &amp; co.app");
    expect(plist).toContain("<key>AKOU_HEADLESS</key>");
    // launchd skips LaunchServices, so the bundle's LSEnvironment never reaches a login launch (#433).
    expect(plist).toContain("<key>MallocLargeCache</key>\n    <string>0</string>");
    expect(plist).toBe(launchAgentPlist(o.program));
    expect(await isLoginItem(o)).toBe(true);
    if (process.platform === "darwin") {
      const lint = spawnSync("/usr/bin/plutil", ["-lint", path]);
      expect(lint.status).toBe(0);
    }
    await setLoginItem(false, o);
    expect(existsSync(path)).toBe(false);
    t.cleanup();
  });

  test("Linux: an XDG autostart entry with the program quoted", async () => {
    const t = tempDir();
    const o = { platform: "linux", home: t.dir, program: '/opt/akou/bin/a"k$ou' };
    await setLoginItem(true, o);
    const text = readFileSync(loginItemPath("linux", t.dir) as string, "utf8");
    expect(text).toBe(autostartDesktop(o.program));
    expect(text).toContain('Exec=env AKOU_HEADLESS=1 "/opt/akou/bin/a\\"k\\$ou"');
    await setLoginItem(false, o);
    expect(await isLoginItem(o)).toBe(false);
    t.cleanup();
  });

  // G1 found it: the main process runs on the bundled Bun, so `process.execPath` is that Bun, and
  // a login item that starts it alone prints Bun's help and no akou.
  test("the program is the launcher beside the bundled Bun, never the Bun alone", () => {
    const has = (paths: string[]) => (p: string) => paths.includes(p);
    const linux = "/home/a/.local/share/io.github.geiserx.akou/stable/app/bin";
    expect(loginProgram(`${linux}/bun`, has([`${linux}/launcher`]))).toBe(`${linux}/launcher`);
    const win = "C:\\Users\\a\\AppData\\Local\\io.github.geiserx.akou\\stable\\app\\bin";
    expect(loginProgram(`${win}\\bun.exe`, has([`${win}\\launcher.exe`]))).toBe(
      `${win}\\launcher.exe`,
    );
    const mac = "/Applications/akou.app/Contents/MacOS";
    expect(loginProgram(`${mac}/bun`, has([`${mac}/launcher`]))).toBe(`${mac}/launcher`);
    // No launcher beside it (a checkout run by a Bun on PATH): the program stays what runs.
    expect(loginProgram("/usr/local/bin/bun", has([]))).toBe("/usr/local/bin/bun");
    // Already a launcher, or any other program: unchanged.
    expect(loginProgram(`${linux}/launcher`, has([`${linux}/launcher`]))).toBe(`${linux}/launcher`);
  });

  test("Windows: the current user's Run key, added and deleted through reg.exe", async () => {
    const calls: string[][] = [];
    const o = {
      platform: "win32",
      home: "C:\\Users\\a",
      program: "C:\\Program Files\\akou\\akou.exe",
      run: async (cmd: readonly string[]) => {
        calls.push([...cmd]);
        return { code: 0, stdout: "akou REG_SZ x" };
      },
    };
    expect(loginItemPath("win32", o.home)).toBeNull();
    await setLoginItem(true, o);
    await setLoginItem(false, o);
    expect(calls[0]?.slice(0, 3)).toEqual([
      "reg",
      "add",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
    ]);
    expect(calls[0]?.join(" ")).toContain("AKOU_HEADLESS=1");
    expect(calls[1]?.slice(0, 2)).toEqual(["reg", "delete"]);
  });
});

describe("the ElectroBun build", () => {
  test("ElectroBun 2.0.8 pinned, with the real Bun main process and the window's view", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(pkg.devDependencies.electrobun).toBe("2.0.8");
    expect(config.build?.mainProcess).toBe("bun");
    expect(config.app.identifier).toBe(BUNDLE_ID);
    expect(config.app.version).toBe(pkg.version);
    expect(config.runtime?.exitOnLastWindowClosed).toBe(false);
    for (const p of [
      config.build?.bun?.entrypoint,
      config.build?.views?.main?.entrypoint,
      config.scripts?.postWrap,
    ]) {
      expect(existsSync(join(ROOT, p as string))).toBe(true);
    }
    for (const src of Object.keys(config.build?.copy ?? {})) {
      // The stylesheets are copied as the build writes them, each from its own file in src/ui.
      const from = src.replace(`${BUILT.css}/`, "src/ui/");
      if (!src.startsWith("node_modules/")) expect(existsSync(join(ROOT, from))).toBe(true);
    }
    expect(config.build?.mac?.bundleCEF).toBe(false);
    expect(config.build?.mac?.entitlements?.["com.apple.security.device.audio-input"]).toBe(true);
  });

  test("the app icon is an iconset with every size iconutil reads, drawn by scripts/app-icon.ts", () => {
    expect(join(ROOT, config.build?.mac?.icons as string)).toBe(ICONSET);
    expect(iconsetFaults(ICONSET)).toEqual([]);
    // Positive control: an iconset missing a file, and one with a file at the wrong size.
    const t = tempDir();
    const bad = t.dir;
    for (const name of Object.keys(ICONSET_FILES)) {
      writeFileSync(join(bad, name), readFileSync(join(ICONSET, name)));
    }
    rmSync(join(bad, "icon_16x16.png"));
    writeFileSync(join(bad, "icon_32x32.png"), readFileSync(join(ICONSET, "icon_128x128.png")));
    expect(iconsetFaults(bad)).toEqual([
      "icon_16x16.png: missing",
      "icon_32x32.png: 128 px, not 32",
    ]);
    t.cleanup();
  });

  test("[spike] Native libraries missing from the bundle: sherpa-onnx-node, its .node file and both libraries are in build.copy beside the main process", () => {
    const copies = sherpaCopies("darwin", "arm64");
    const nm = `${MAIN_OUT}/node_modules`;
    expect(copies).toEqual({
      "node_modules/sherpa-onnx-node": `${nm}/sherpa-onnx-node`,
      "node_modules/sherpa-onnx-darwin-arm64/package.json": `${nm}/sherpa-onnx-darwin-arm64/package.json`,
      "node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node": `${nm}/sherpa-onnx-darwin-arm64/sherpa-onnx.node`,
      "node_modules/sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib": `${nm}/sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib`,
      "node_modules/sherpa-onnx-darwin-arm64/libonnxruntime.dylib": `${nm}/sherpa-onnx-darwin-arm64/libonnxruntime.dylib`,
    });
    // The .node file finds its libraries beside itself (@loader_path), so they travel together.
    for (const lib of SHERPA_LIBS.darwin ?? []) {
      expect(copies[`node_modules/sherpa-onnx-darwin-arm64/${lib}`]).toBe(
        `${nm}/sherpa-onnx-darwin-arm64/${lib}`,
      );
    }
    // The two names are the ones the addon links, read from its load commands. The install puts the
    // package on every darwin-arm64 machine, so there a missing file fails instead of skipping.
    const node = join(ROOT, "node_modules", "sherpa-onnx-darwin-arm64", "sherpa-onnx.node");
    if (`${process.platform}-${process.arch}` === "darwin-arm64")
      expect(existsSync(node)).toBe(true);
    if (existsSync(node)) {
      const linked = machoLinkedLibs(readFileSync(node));
      for (const lib of SHERPA_LIBS.darwin ?? []) expect(linked).toContain(`@rpath/${lib}`);
    }
  });

  test("[spike] Native libraries missing from the bundle: the linked names come from the file's load commands, with no otool to outlive the test", () => {
    const libs = (SHERPA_LIBS.darwin ?? []).map((lib) => `@rpath/${lib}`);
    const full = fakeMachoDylib("@rpath/sherpa-onnx.node", [...libs, "/usr/lib/libSystem.B.dylib"]);
    // The file's own id is not a library it links.
    expect(machoLinkedLibs(full)).toEqual([...libs, "/usr/lib/libSystem.B.dylib"]);
    // Positive control: an addon that dropped one of its libraries is caught.
    const short = machoLinkedLibs(fakeMachoDylib("@rpath/sherpa-onnx.node", [libs[0] as string]));
    expect(short).not.toContain(libs[1]);
    // A file that is not a Mach-O throws, so it can never read as "links nothing" (the empty
    // output a killed otool gave).
    expect(() =>
      machoLinkedLibs(
        new TextEncoder().encode("#!/bin/sh\necho this is a shell script, not an addon\n"),
      ),
    ).toThrow(/not a thin Mach-O/);
    expect(() => machoLinkedLibs(full.subarray(0, 40))).toThrow(/load command/);
  });

  test("[spike] Native libraries missing from the bundle: transcribe-cpp, koffi and both platform packages are in build.copy beside the main process", () => {
    const copies = transcribeCppCopies("darwin", "arm64");
    const nm = `${MAIN_OUT}/node_modules`;
    expect(copies).toEqual({
      "node_modules/transcribe-cpp": `${nm}/transcribe-cpp`,
      "node_modules/koffi": `${nm}/koffi`,
      "node_modules/@koromix/koffi-darwin-arm64": `${nm}/@koromix/koffi-darwin-arm64`,
      "node_modules/@transcribe-cpp/darwin-arm64-metal": `${nm}/@transcribe-cpp/darwin-arm64-metal`,
    });
    // Every copied folder is where the install put it, on the machine that builds the app.
    if (`${process.platform}-${process.arch}` === "darwin-arm64") {
      for (const src of Object.keys(copies))
        expect([src, existsSync(join(ROOT, src))]).toEqual([src, true]);
      // The library the binding loads is in the platform package that is copied.
      expect(
        existsSync(
          join(ROOT, "node_modules/@transcribe-cpp/darwin-arm64-metal/libtranscribe.dylib"),
        ),
      ).toBe(true);
    }
    // A platform with no app build copies nothing.
    expect(transcribeCppCopies("linux", "x64")).toEqual({});
  });

  test("[spike] Info.plist cannot carry the system-audio usage string: the patch writes both keys", () => {
    if (process.platform !== "darwin") {
      console.log(
        "patch-plist: skipped, plutil exists on macOS only; the release job runs it there",
      );
      return;
    }
    const t = tempDir();
    const plist = join(t.dir, "Info.plist");
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string><key>CFBundleVersion</key><string>1.2.3</string></dict></plist>\n`,
    );
    // Positive control: before the patch the key is missing.
    expect(
      spawnSync("/usr/bin/plutil", ["-extract", "NSAudioCaptureUsageDescription", "raw", plist])
        .status,
    ).not.toBe(0);
    const r = spawnSync("/bin/sh", [join(ROOT, "scripts", "patch-plist.sh"), plist]);
    expect(r.status).toBe(0);
    for (const key of ["NSMicrophoneUsageDescription", "NSAudioCaptureUsageDescription"]) {
      const v = spawnSync("/usr/bin/plutil", ["-extract", key, "raw", plist]);
      expect(v.status).toBe(0);
      expect(v.stdout.toString()).toContain("akou records");
    }
    expect(
      spawnSync("/bin/sh", [join(ROOT, "scripts", "patch-plist.sh"), join(t.dir, "none")]).status,
    ).toBe(66);
    t.cleanup();
  });

  test("the patch gives Finder the version and macOS the 14.4 floor Hutch's table leaves out", () => {
    if (process.platform !== "darwin") {
      console.log(
        "patch-plist: skipped, plutil exists on macOS only; the release job runs it there",
      );
      return;
    }
    const t = tempDir();
    const plist = join(t.dir, "Info.plist");
    const head = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>`;
    const value = (key: string) => {
      const r = spawnSync("/usr/bin/plutil", ["-extract", key, "raw", plist]);
      return r.status === 0 ? r.stdout.toString().trim() : null;
    };
    // Hutch writes CFBundleVersion only.
    writeFileSync(
      plist,
      `${head}<key>CFBundleVersion</key><string>1.2.3</string></dict></plist>\n`,
    );
    expect(value("CFBundleShortVersionString")).toBeNull();
    expect(value("LSMinimumSystemVersion")).toBeNull();
    expect(spawnSync("/bin/sh", [join(ROOT, "scripts", "patch-plist.sh"), plist]).status).toBe(0);
    expect(value("CFBundleShortVersionString")).toBe("1.2.3");
    expect(value("LSMinimumSystemVersion")).toBe(MIN_MACOS);
    // Without a CFBundleVersion there is no version to show: the patch refuses.
    writeFileSync(plist, `${head}</dict></plist>\n`);
    expect(spawnSync("/bin/sh", [join(ROOT, "scripts", "patch-plist.sh"), plist]).status).toBe(70);
    t.cleanup();
  });

  test("[T3.6] the release wrapper is told to exit once it has opened the unpacked app; the app itself is not", () => {
    // The variable's name is written once in the script and once in the build, and they agree.
    const script = readFileSync(join(ROOT, "scripts", "patch-plist.sh"), "utf8");
    expect(script).toContain(`'{"${WRAPPER_AUTOCLOSE}":"1"}'`);
    expect(readFileSync(join(ROOT, "scripts", "post-wrap.ts"), "utf8")).toContain(
      '[script, bundle, "wrapper"]',
    );
    expect(readFileSync(join(ROOT, "scripts", "post-build.ts"), "utf8")).not.toContain('"wrapper"');
    if (process.platform !== "darwin") {
      console.log(
        "patch-plist: skipped, plutil exists on macOS only; the release job runs it there",
      );
      return;
    }
    const t = tempDir();
    const plist = join(t.dir, "Info.plist");
    const write = () =>
      writeFileSync(
        plist,
        `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string><key>CFBundleVersion</key><string>1.2.3</string></dict></plist>\n`,
      );
    const value = () => {
      const r = spawnSync("/usr/bin/plutil", [
        "-extract",
        `LSEnvironment.${WRAPPER_AUTOCLOSE}`,
        "raw",
        plist,
      ]);
      return r.status === 0 ? r.stdout.toString().trim() : null;
    };
    // Positive control: the unpacked app's own plist, patched without the word, has no such key.
    write();
    expect(spawnSync("/bin/sh", [join(ROOT, "scripts", "patch-plist.sh"), plist]).status).toBe(0);
    expect(value()).toBeNull();
    write();
    expect(
      spawnSync("/bin/sh", [join(ROOT, "scripts", "patch-plist.sh"), plist, "wrapper"]).status,
    ).toBe(0);
    expect(value()).toBe("1");
    t.cleanup();
  });
});
