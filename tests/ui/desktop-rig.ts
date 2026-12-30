/**
 * The desktop shell with real pages (docs/ux/DESKTOP.md DK-F1): the real app, the real `Shell`,
 * and a `NativeUi` whose windows are headless Chromium pages running the ElectroBun entries
 * (`window.ts`, `indicator-window.ts`) over `electroview-shim.ts`. A click in the indicator goes
 * through its RPC to the shell, and from the shell to the main window's page, as in the app.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { Bridge } from "../../src/main/window/bridge.ts";
import { stylesheet } from "../../src/main/window/bundle.ts";
import type { IndicatorRpcHandlers } from "../../src/main/window/indicator.ts";
import type { WindowRpc } from "../../src/main/window/rpc.ts";
import {
  appForShell,
  INDICATOR_URL,
  type IndicatorWindow,
  type NativeUi,
  type NativeWindow,
  type Rect,
  Shell,
  WINDOW_URL,
} from "../../src/main/window/shell.ts";
import { themeScript } from "../../src/main/window/theme.ts";
import type { ThemeId } from "../../src/ui/themes.ts";
import { type AppRig, appRig, type RigOptions } from "../api-helpers.ts";
import { launch } from "./rig.ts";

const UI = join(import.meta.dir, "..", "..", "src", "ui");
const ORIGIN = "http://akou.test";

/** An ElectroBun entry built for the browser, with the shim in place of `electrobun/view`. */
export async function buildEntry(entry: string): Promise<string> {
  const shim = join(import.meta.dir, "electroview-shim.ts");
  const r = await Bun.build({
    entrypoints: [join(UI, entry)],
    target: "browser",
    format: "esm",
    plugins: [
      {
        name: "electroview-shim",
        setup(b) {
          b.onResolve({ filter: /^electrobun\/view$/ }, () => ({ path: shim }));
        },
      },
    ],
  });
  if (!r.success || !r.outputs[0]) throw new Error(`build ${entry}: ${r.logs.join("; ")}`);
  return r.outputs[0].text();
}

/** The files a view folder holds, as ElectroBun lays them out (`electrobun.config.ts`). */
async function views(): Promise<Record<string, Record<string, string>>> {
  const read = (f: string) => readFileSync(join(UI, f), "utf8");
  return {
    main: {
      "index.html": read("index.html"),
      "theme.css": stylesheet("theme.css"),
      "index.js": await buildEntry("window.ts"),
    },
    indicator: {
      "index.html": read("indicator.html"),
      "indicator.css": stylesheet("indicator.css"),
      "index.js": await buildEntry("indicator-window.ts"),
    },
  };
}

const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css" };

export interface DesktopRig extends AppRig {
  shell: Shell;
  /** The main window's page, once the shell opened one. */
  main(): Page | null;
  /** The indicator's page, while one is open. */
  indicator(): Page | null;
  /** Whether the shell has the indicator shown (`showInactive`) or hidden. */
  indicatorShown(): boolean;
  /** The indicator window's frame: where it opened, then each one the shell set. */
  indicatorFrame(): Rect | null;
  /** Pages the rig opened, in order, for the console. */
  pages: Page[];
  /** Cmd+Q: runs the shell's before-quit; true when the shell cancelled it to ask or clean up. */
  quitRequested(): boolean;
  /** How many times the shell asked the process to exit. */
  exits(): number;
  /** Clicks a tray menu item by its action. */
  tray(action: string): void;
  /** External URLs opened via NativeUi.openExternal, in order. */
  openedExternals(): string[];
}

export interface DesktopRigOptions extends RigOptions {
  /**
   * The indicator's page runs no animation frame and no timer shorter than a second, as a webview
   * in a window that never comes to the front may: WebKit runs no `requestAnimationFrame` for a
   * page it does not count as shown and may hold its timers to one a second. Its pushed messages
   * still arrive.
   */
  indicatorWithoutFrames?: boolean;
  /**
   * Answers the indicator's `fit` requests in place of the shell, given the shell's own answer:
   * a test refuses one to see the page ask again.
   */
  indicatorFit?: (width: number, shell: () => Promise<boolean>) => Promise<boolean>;
  /**
   * How much the system zooms the pages inside their windows, as WebKitGTK does by the desktop's
   * text size: the indicator's page gets its window's size divided by this. It also makes the shell
   * a Linux one.
   */
  pageZoom?: number;
  /** The one display's work area; 1440 by 875 by default. */
  workArea?: Rect;
  /** The indicator's page runs on Playwright's clock, so a test can move its time forward. */
  indicatorClock?: boolean;
  /** Nothing on this computer opens a link. */
  noOpener?: boolean;
}

/** What a page zoomed by the system reads: its window's own size, and the zoom in the pixel ratio. */
const zoomed = ([width, height, z]: readonly [number, number, number]) => {
  for (const [name, value] of [
    ["outerWidth", width],
    ["outerHeight", height],
    ["devicePixelRatio", z],
  ] as const)
    Object.defineProperty(window, name, { configurable: true, value });
};

export async function desktopRig(o: DesktopRigOptions = {}): Promise<DesktopRig> {
  // The rig starts its calls through the API, as an agent: off, so the main window stays closed
  // and the indicator shows (DK-M9 and DK-F1 have their own shell tests).
  const rig = (await appRig({
    ...o,
    settings: { "app.showOnAgentStart": false, ...o.settings },
  })) as DesktopRig;
  const browser = await launch();
  const files = await views();
  const pages: Page[] = [];
  let main: Page | null = null;
  let indicator: Page | null = null;
  let shown = false;
  let theme: ThemeId | null = null;
  let indicatorFrame: Rect | null = null;
  /** The indicator's last resize: a close waits for it, or the resize lands on a closed page. */
  let sizing: Promise<unknown> = Promise.resolve();
  let beforeQuit: (e: { cancel(): void }) => void = () => {};
  let exits = 0;
  let trayAction: (action: string) => void = () => {};
  const openedExternals: string[] = [];

  /** A page on a view, with `handlers` answering its requests; `send` pushes a message. */
  const open = (view: "main" | "indicator", handlers: object) => {
    const ready = (async () => {
      const page = await browser.newPage();
      if (theme) await page.addInitScript(themeScript(theme));
      pages.push(page);
      page.on("pageerror", (err) => console.error(`${view} page error: ${err.message}`));
      if (view === "indicator" && o.indicatorClock) await page.clock.install();
      if (view === "indicator" && o.indicatorWithoutFrames)
        await page.addInitScript(() => {
          window.requestAnimationFrame = () => 0;
          const never = () => 0 as unknown as ReturnType<typeof setTimeout>;
          const { setTimeout: later, setInterval: every } = window;
          window.setTimeout = ((fn: TimerHandler, ms = 0, ...a: unknown[]) =>
            ms < 1000 ? never() : later(fn, ms, ...a)) as typeof setTimeout;
          window.setInterval = ((fn: TimerHandler, ms = 0, ...a: unknown[]) =>
            ms < 1000 ? never() : every(fn, ms, ...a)) as typeof setInterval;
        });
      await page.route(`${ORIGIN}/**`, (route) => {
        const name = new URL(route.request().url()).pathname.slice(1) || "index.html";
        const body = files[view]?.[name];
        if (body === undefined) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({
          status: 200,
          contentType: TYPES[name.split(".").pop() as string],
          body,
        });
      });
      await page.exposeFunction("__akouRequest", (name: string, params: unknown) =>
        (handlers as Record<string, (p: unknown) => unknown>)[name]?.(params),
      );
      await page.goto(`${ORIGIN}/index.html`);
      return page;
    })();
    const send = (name: string) => (payload: unknown) =>
      void ready.then((p) =>
        p.isClosed()
          ? undefined
          : p
              .evaluate(([n, m]) => window.__akouMessage?.(n as string, m), [name, payload])
              .catch(() => {}),
      );
    return { ready, send };
  };

  const ui: NativeUi = {
    openWindow: (w: { url: string; rpc: WindowRpc; frame?: Rect }) => {
      if (w.url !== WINDOW_URL) throw new Error(`unknown window ${w.url}`);
      const p = open("main", w.rpc.handlers);
      void p.ready.then((page) => {
        main = page;
      });
      let focusFn: (f: boolean) => void = () => {};
      const window: NativeWindow = {
        show: () => {
          void p.ready.then((page) => page.bringToFront());
          focusFn(true);
        },
        close: () => void p.ready.then((page) => page.close()),
        onClose: () => {},
        onFocus: (fn) => {
          focusFn = fn;
        },
        onFrame: () => {},
      };
      const s = p.send;
      return {
        window,
        send: {
          followed: s("followed"),
          asked: s("asked"),
          status: s("status"),
          showCall: s("showCall"),
          showSettings: s("showSettings"),
          askQuit: s("askQuit"),
        },
      };
    },
    openIndicator: (w: { url: string; rpc: IndicatorRpcHandlers; frame: Rect }) => {
      if (w.url !== INDICATOR_URL) throw new Error(`unknown window ${w.url}`);
      const shellFit = w.rpc.handlers.fit;
      const gate = o.indicatorFit;
      const handlers = gate
        ? {
            ...w.rpc.handlers,
            fit: (p: { width: number; scale: number }) => gate(p.width, () => shellFit(p)),
          }
        : w.rpc.handlers;
      const p = open("indicator", handlers);
      // The page is as big as the window, as a webview fills its window. One resize at a time: sent
      // together, an earlier one can finish last and leave the page at its size.
      const size = (f: Rect) => {
        sizing = sizing
          .then(() => p.ready)
          .then(async (page) => {
            const z = o.pageZoom ?? 1;
            if (z !== 1) await page.evaluate(zoomed, [f.width, f.height, z] as const);
            await page.setViewportSize({
              width: Math.floor(f.width / z),
              height: Math.floor(f.height / z),
            });
          })
          .catch(() => {});
      };
      indicatorFrame = w.frame;
      size(w.frame);
      void p.ready.then((page) => {
        indicator = page;
      });
      const window: IndicatorWindow = {
        setFrame: (f) => {
          indicatorFrame = f;
          size(f);
        },
        showInactive: () => {
          shown = true;
        },
        hide: () => {
          shown = false;
        },
        close: () => {
          shown = false;
          void sizing
            .then(() => p.ready)
            .then((page) => {
              if (indicator === page) indicator = null;
              return page.close();
            });
        },
        onClose: () => {},
        onFrame: () => {},
      };
      return { window, send: { followed: p.send("followed"), status: p.send("status") } };
    },
    createTray: () => ({
      setMenu: () => {},
      setTitle: () => {},
      setImage: () => {},
      onAction: (fn) => {
        trayAction = fn;
      },
      remove: () => {},
    }),
    setApplicationMenu: () => {},
    showNotification: () => {},
    registerShortcut: () => true,
    unregisterShortcut: () => {},
    onBeforeQuit: (fn) => {
      beforeQuit = fn;
    },
    quit: () => {
      exits++;
    },
    openExternal: (url) => {
      if (o.noOpener) return false;
      openedExternals.push(url);
      return true;
    },
    onReopen: () => {},
    workAreas: () => [o.workArea ?? { x: 0, y: 0, width: 1440, height: 875 }],
    // As native.ts does: the open pages now, and each later one before its first paint.
    setTheme: (next) => {
      theme = next;
      for (const p of pages) if (!p.isClosed()) void p.evaluate(themeScript(next)).catch(() => {});
    },
  };

  const shell = new Shell(appForShell(rig.app), new Bridge(rig.app), ui, {
    platform: o.pageZoom ? "linux" : "darwin",
    setLoginItem: async () => {},
  });
  rig.app.window = shell;
  await shell.start();
  rig.shell = shell;
  rig.main = () => main;
  rig.indicator = () => indicator;
  rig.indicatorShown = () => shown;
  rig.indicatorFrame = () => indicatorFrame;
  rig.pages = pages;
  rig.exits = () => exits;
  rig.tray = (action) => trayAction(action);
  rig.openedExternals = () => [...openedExternals];
  rig.quitRequested = () => {
    let cancelled = false;
    beforeQuit({ cancel: () => (cancelled = true) });
    return cancelled;
  };
  const close = rig.close;
  rig.close = async () => {
    await shell.close();
    await sizing;
    for (const p of pages) await p.close().catch(() => {});
    await close();
  };
  return rig;
}
