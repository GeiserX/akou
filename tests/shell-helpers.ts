/**
 * Test support for the desktop shell: a fake `NativeUi` that records what the shell asks of
 * ElectroBun (the tray and its image, the application menu, notifications, the window and its
 * focus), and a shell over a whole app from `appRig`. Nothing here opens a window.
 */

import { Bridge } from "../src/main/window/bridge.ts";
import type { IndicatorRpcHandlers } from "../src/main/window/indicator.ts";
import type { WindowRpc } from "../src/main/window/rpc.ts";
import {
  type AppMenuItem,
  appForShell,
  type NativeUi,
  type Rect,
  raiseSteps,
  Shell,
  type ShellOptions,
} from "../src/main/window/shell.ts";
import type { QuitQuestion } from "../src/ui/protocol.ts";
import type { AppRig } from "./api-helpers.ts";

export interface FakeUi {
  ui: NativeUi;
  log: string[];
  shortcuts: Map<string, () => void>;
  /** What `createTray` was given, once per call. */
  trays: { title: string; image?: string; template?: boolean }[];
  /** Every image the shell set on the tray after creating it, in order. */
  trayImages: { image: string; template: boolean }[];
  /** Every notification shown, in order. */
  notices: { title: string; body: string }[];
  /** The application menu, or null when none was set. */
  appMenu: () => AppMenuItem[] | null;
  /** Clicks an application menu item by its action. */
  menu: (action: string) => void;
  trayMenu: () => unknown[];
  title: () => string;
  tray: (action: string) => void;
  /** The window gains (true) or loses (false) focus. */
  focus: (focused: boolean) => void;
  /** The page finishes loading and pulls the status, as `src/ui/app.ts` does at boot. */
  boot: () => Promise<unknown>;
  quitRequested: () => boolean;
  /** Clicks the Dock icon (`reopen`). */
  reopen: () => void;
  /** Every quit question the booted page was shown, in order (DK-M3). */
  questions: QuitQuestion[];
  /** How the page answers a question: true quits, false is Cancel (the default), undefined leaves it up. */
  answer: (q: QuitQuestion) => boolean | undefined;
  /** The page answers the last question shown, or question `id`. */
  answerQuit: (go: boolean, id?: number) => Promise<unknown>;
  /** Runs when the shell asks the process to exit, before `quit` is logged. */
  onQuit: () => void;
  /** Every frame a window was opened at, in order. */
  frames: (Rect | undefined)[];
  /** Every main window's title bar style, in order (DK-M7). */
  titleBars: string[];
  /** The OS moved or resized the window. */
  moveWindow: (r: Rect) => void;
  /** The main window's size in points, as the native window reports it. */
  windowSize: { width: number; height: number };
  /** The booted page reports its viewport (TRAPS "A webview left at its old size"). */
  viewport: (v: { width: number; height: number; dpr: number }) => Promise<unknown>;
  /** The user closed the window (its close button). */
  closeWindow: () => void;
  /** The user minimized (true) the main window or restored it (false); no event, as in the SDK. */
  minimize: (on: boolean) => void;
  /** How many times the shell asked whether the main window is minimized. */
  minimizedReads: () => number;
  /** For each main window opened, whether it was opened hidden (DK-M9 shows it itself). */
  hiddenOpens: boolean[];
  /** The displays' work areas, the primary first. */
  areas: Rect[];
  /** The floating indicator: what it was opened with and whether it shows; null before the first. */
  indicator: () => {
    frame: Rect;
    rpc: IndicatorRpcHandlers;
    visible: boolean;
    closed: boolean;
    opened: number;
  } | null;
  /** The user dragged the indicator. */
  moveIndicator: (r: Rect) => void;
  /** What the shell pushed to the indicator page. */
  indicatorPushes: unknown[];
  /** Each theme the windows were told (W15.7). */
  themes: (string | null)[];
}

/**
 * `focusOnShow: false` is a window the OS shows without focusing (another app is active), so no
 * focus event follows `show`. Messages sent to a page before it booted are lost, as ElectroBun's
 * are when the page has not registered its handlers yet.
 */
export function fakeUi(opts: { focusOnShow?: boolean; platform?: string } = {}): FakeUi {
  const focusOnShow = opts.focusOnShow ?? true;
  const platform = opts.platform ?? "darwin";
  let reopenFn: () => void = () => {};
  let frameFn: (r: Rect) => void = () => {};
  let closeFn: () => void = () => {};
  let minimized = false;
  let minimizedReads = 0;
  let ind: ReturnType<FakeUi["indicator"]> = null;
  let indFrame: (r: Rect) => void = () => {};
  const log: string[] = [];
  let action: (a: string) => void = () => {};
  let beforeQuit: (e: { cancel(): void }) => void = () => {};
  let menuAction: (a: string) => void = () => {};
  let focusFn: (focused: boolean) => void = () => {};
  let rpc: WindowRpc | null = null;
  let booted = false;
  let trayItems: unknown[] = [];
  let title = "";
  let appMenu: AppMenuItem[] | null = null;
  const shortcuts = new Map<string, () => void>();
  const trays: FakeUi["trays"] = [];
  const notices: FakeUi["notices"] = [];
  const ui: NativeUi = {
    openWindow: (o) => {
      log.push(`window ${o.url}`);
      f.frames.push(o.frame);
      f.titleBars.push(o.titleBarStyle);
      f.hiddenOpens.push(o.hidden === true);
      minimized = false;
      rpc = o.rpc;
      booted = false;
      const page = (line: string) => {
        if (booted) log.push(line);
      };
      return {
        window: {
          show: () => {
            log.push("show");
            minimized = false;
            if (focusOnShow) focusFn(true);
          },
          // In front on the user's Space without the focus: no focus event follows. It restores a
          // minimized window only where the OS's steps do (`raiseSteps`).
          raise: () => {
            log.push("raise");
            const steps = raiseSteps(platform, minimized);
            if (steps.includes("restore") || steps.includes("restoreNoActivate")) minimized = false;
          },
          isMinimized: () => {
            minimizedReads++;
            return minimized;
          },
          close: () => log.push("close"),
          size: () => ({ ...f.windowSize }),
          setSize: (width, height) => log.push(`size ${width}x${height}`),
          onClose: (fn) => {
            closeFn = fn;
          },
          onFrame: (fn) => {
            frameFn = fn;
          },
          onFocus: (fn) => {
            focusFn = fn;
          },
        },
        send: {
          followed: () => {},
          asked: () => {},
          status: () => {},
          showCall: (m) => page(`call ${m.call}${m.ask ? " ask" : ""}`),
          showSettings: () => page("settings"),
          measure: () => page("measure"),
          askQuit: (q) => {
            if (!booted) return;
            f.questions.push(q);
            const go = f.answer(q);
            if (go !== undefined) void rpc?.handlers.answerQuit({ id: q.id, go });
          },
        },
      };
    },
    createTray: (o) => {
      trays.push({ ...o });
      return {
        setMenu: (m) => {
          trayItems = m;
        },
        setTitle: (t) => {
          title = t;
        },
        setImage: (o) => {
          f.trayImages.push({ ...o });
        },
        onAction: (fn) => {
          action = fn;
        },
        remove: () => log.push("tray removed"),
      };
    },
    setApplicationMenu: (items, onAction) => {
      appMenu = items;
      menuAction = onAction;
    },
    showNotification: (n) => {
      notices.push({ title: n.title, body: n.body });
    },
    registerShortcut: (a, fn) => {
      shortcuts.set(a, fn);
      return true;
    },
    unregisterShortcut: (a) => shortcuts.delete(a),
    onBeforeQuit: (fn) => {
      beforeQuit = fn;
    },
    quit: () => {
      f.onQuit();
      log.push("quit");
    },
    onReopen: (fn) => {
      reopenFn = fn;
    },
    workAreas: () => f.areas,
    setTheme: (scheme) => {
      f.themes.push(scheme);
    },
    openIndicator: (o) => {
      log.push("indicator open");
      const opened = (ind?.opened ?? 0) + 1;
      const me = { frame: o.frame, rpc: o.rpc, visible: false, closed: false, opened };
      ind = me;
      return {
        window: {
          setFrame: (r) => {
            // GTK takes the size of a window it has not shown, and drops where it is moved to.
            const lost = platform === "linux" && !me.visible;
            me.frame = lost ? { ...r, x: me.frame.x, y: me.frame.y } : r;
          },
          showInactive: () => {
            me.visible = true;
          },
          hide: () => {
            me.visible = false;
          },
          close: () => {
            me.visible = false;
            me.closed = true;
            log.push("indicator close");
          },
          onClose: () => {},
          onFrame: (fn) => {
            indFrame = fn;
          },
        },
        send: {
          followed: (m) => f.indicatorPushes.push(m),
          status: (m) => f.indicatorPushes.push(m),
        },
      };
    },
    openExternal: (url) => {
      log.push(`open ${url}`);
      return true;
    },
  };
  const f: FakeUi = {
    ui,
    log,
    shortcuts,
    trays,
    trayImages: [],
    notices,
    appMenu: () => appMenu,
    menu: (a) => menuAction(a),
    trayMenu: () => trayItems,
    title: () => title,
    tray: (a) => action(a),
    focus: (f) => focusFn(f),
    boot: async () => {
      booted = true;
      return rpc?.handlers.status({});
    },
    quitRequested: () => {
      let cancelled = false;
      beforeQuit({ cancel: () => (cancelled = true) });
      return cancelled;
    },
    reopen: () => reopenFn(),
    questions: [],
    answer: () => false,
    answerQuit: async (go, id) => {
      const q = f.questions.at(-1);
      if (!q || !rpc) throw new Error("no question is up");
      return rpc.handlers.answerQuit({ id: id ?? q.id, go });
    },
    onQuit: () => {},
    frames: [],
    titleBars: [],
    moveWindow: (r) => {
      frameFn(r);
    },
    windowSize: { width: 1280, height: 820 },
    viewport: async (v) => {
      if (!rpc) throw new Error("no window is open");
      return rpc.handlers.viewport(v);
    },
    closeWindow: () => {
      log.push("closed by the user");
      closeFn();
    },
    // No event either way: the SDK has none for a minimize. A test sends the focus change itself.
    minimize: (on) => {
      minimized = on;
    },
    minimizedReads: () => minimizedReads,
    hiddenOpens: [],
    areas: [{ x: 0, y: 0, width: 1440, height: 875 }],
    indicator: () => ind,
    moveIndicator: (r) => {
      indFrame(r);
    },
    indicatorPushes: [],
    themes: [],
  };
  return f;
}

/** The real shell over a whole app, with the fake `NativeUi`. */
export async function shellOn(
  rig: AppRig,
  o: Partial<ShellOptions> = {},
): Promise<{ shell: Shell; f: FakeUi; bridge: Bridge }> {
  const f = fakeUi();
  const bridge = new Bridge(rig.app);
  const shell = new Shell(appForShell(rig.app), bridge, f.ui, {
    platform: "darwin",
    setLoginItem: async () => {},
    ...o,
  });
  // `openWindow` goes through the app, as the ElectroBun entry wires it.
  rig.app.window = shell;
  await shell.start();
  return { shell, f, bridge };
}
