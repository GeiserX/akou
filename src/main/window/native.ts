/**
 * ElectroBun 2.0.8 behind `NativeUi` (`shell.ts`): the one module that imports the SDK's main
 * process API. It is loaded only by the app's ElectroBun entry (`main.ts`), never by a test and
 * never by the headless app, because the SDK exists only inside a Hutch build.
 */

import { dlopen, FFIType, type Pointer } from "bun:ffi";
import Electrobun, {
  ApplicationMenu,
  BrowserView,
  BrowserWindow,
  GlobalShortcut,
  Screen,
  Tray,
  Utils,
} from "electrobun/main";
import type { DraftRpc } from "../../ui/dictation-protocol.ts";
import type { IndicatorRpc } from "../../ui/indicator-protocol.ts";
import type { PillRpc } from "../../ui/pill-protocol.ts";
import type { AkouRpc } from "../../ui/protocol.ts";
import {
  type NativeTray,
  type NativeUi,
  type NativeWindow,
  raiseSteps,
  type TrayMenuItem,
} from "./shell.ts";

/** A streamed answer or a long follow can outlive the SDK's default request timeout. */
const MAX_REQUEST_MS = 600_000;

/** `GetWindowLongPtrW`'s index of the extended style, and the style that refuses activation. */
const GWL_EXSTYLE = -20;
const WS_EX_NOACTIVATE = 0x08000000n;

/**
 * Sets `WS_EX_NOACTIVATE` on a window (DC-O1, Windows): a click on it then never takes the
 * keyboard from the app in front. The SDK has no option for it, so through user32 directly.
 */
function noActivate(hwnd: Pointer | null): void {
  if (!hwnd) throw new Error("the pill's window has no handle");
  const user32 = dlopen("user32.dll", {
    GetWindowLongPtrW: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i64 },
    SetWindowLongPtrW: { args: [FFIType.ptr, FFIType.i32, FFIType.i64], returns: FFIType.i64 },
  });
  try {
    const style = BigInt(user32.symbols.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
    user32.symbols.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | WS_EX_NOACTIVATE);
  } finally {
    user32.close();
  }
}

/** `ShowWindow`'s command that restores a minimized window without activating it. */
const SW_SHOWNOACTIVATE = 4;

/**
 * Restores a minimized window without taking the keyboard (DK-M9, Windows). The SDK's
 * `unminimize` is `SW_RESTORE`, which activates the window, so through user32 directly.
 */
function restoreNoActivate(hwnd: Pointer | null): void {
  if (!hwnd) return;
  const user32 = dlopen("user32.dll", {
    ShowWindow: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  });
  try {
    user32.symbols.ShowWindow(hwnd, SW_SHOWNOACTIVATE);
  } finally {
    user32.close();
  }
}

/**
 * Makes a click on an akou page that is not in the key window act at once (DC-S1, macOS), as it
 * does in a Chromium app. WKWebView answers `acceptsFirstMouse:` with NO, so the first click on a
 * window shown without the keyboard (`showInactive`, the draft box after the focus guard or a
 * refused insert) only activates akou and never reaches the page: the draft box's Discard and
 * Insert each needed two clicks after every reopen (TRAPS "A draft box nothing closes"). The SDK
 * has no option for it and a page cannot change it, so through the Objective-C runtime:
 * `acceptsFirstMouse:` on WKWebView gets the implementation of `+[NSObject
 * accessInstanceVariablesDirectly]`, documented to answer YES and reading no argument. It is set
 * on the class, so it holds for every akou window; ElectroBun's KVO subclass of each web view
 * inherits it. Done once; false when the runtime has no WKWebView yet. The pill's
 * `NonactivatingPanel` style does not help: the SDK sets it on an `NSWindow`, where a click still
 * activates akou, and even a real `NSPanel` takes the click to become key and drops it.
 */
let firstMouse = false;
function acceptFirstMouse(): boolean {
  if (firstMouse) return true;
  try {
    firstMouse = replaceFirstMouse();
  } catch {
    firstMouse = false;
  }
  return firstMouse;
}

function replaceFirstMouse(): boolean {
  const objc = dlopen("/usr/lib/libobjc.A.dylib", {
    objc_getClass: { args: [FFIType.ptr], returns: FFIType.ptr },
    sel_registerName: { args: [FFIType.ptr], returns: FFIType.ptr },
    class_getClassMethod: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    method_getImplementation: { args: [FFIType.ptr], returns: FFIType.ptr },
    class_replaceMethod: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
  });
  try {
    const c = (s: string) => Buffer.from(`${s}\0`);
    const f = objc.symbols;
    const web = f.objc_getClass(c("WKWebView"));
    const object = f.objc_getClass(c("NSObject"));
    if (!web || !object) return false;
    const yes = f.class_getClassMethod(
      object,
      f.sel_registerName(c("accessInstanceVariablesDirectly")),
    );
    if (!yes) return false;
    const imp = f.method_getImplementation(yes);
    if (!imp) return false;
    f.class_replaceMethod(web, f.sel_registerName(c("acceptsFirstMouse:")), imp, c("c@:@"));
    return true;
  } finally {
    objc.close();
  }
}

export function electrobunUi(): NativeUi {
  return {
    openWindow({ hidden, title, url, rpc, frame, titleBarStyle }) {
      const defined = BrowserView.defineRPC<AkouRpc>({
        maxRequestTime: MAX_REQUEST_MS,
        handlers: { requests: rpc.handlers, messages: {} },
      });
      const win = new BrowserWindow({
        title,
        url,
        rpc: defined,
        frame: frame ?? { width: 1280, height: 820 },
        titleBarStyle,
        // Hidden until `raise` shows it (DK-M9): created shown, it would take the focus.
        ...(hidden ? { hidden: true, activate: false } : {}),
      });
      const window: NativeWindow = {
        show: () => {
          win.show();
          win.focus();
        },
        // DK-M9: each OS's steps are `raiseSteps` in shell.ts, which says why.
        raise: () => {
          for (const step of raiseSteps(process.platform, win.isMinimized())) {
            if (step === "restore") win.unminimize();
            else if (step === "restoreNoActivate") restoreNoActivate(win.ptr);
            else if (step === "joinAllSpaces") win.setVisibleOnAllWorkspaces(true);
            else if (step === "showInactive") win.showInactive();
            else if (step === "leaveAllSpaces") win.setVisibleOnAllWorkspaces(false);
          }
        },
        isMinimized: () => win.isMinimized(),
        close: () => win.close(),
        size: () => {
          const f = win.getFrame();
          return { width: f.width, height: f.height };
        },
        setSize: (width, height) => win.setSize(width, height),
        onClose: (fn) => win.on("close", fn),
        onFocus: (fn) => {
          win.on("focus", () => fn(true));
          win.on("blur", () => fn(false));
        },
        onFrame: (fn) => {
          win.on("move", () => fn(win.getFrame()));
          win.on("resize", () => fn(win.getFrame()));
        },
      };
      return {
        window,
        send: {
          followed: (m) => defined.send.followed(m),
          asked: (m) => defined.send.asked(m),
          status: (s) => defined.send.status(s),
          showCall: (m) => defined.send.showCall(m),
          showSettings: (m) => defined.send.showSettings(m),
          askQuit: (m) => defined.send.askQuit(m),
          dictationKey: (m) => defined.send.dictationKey(m),
          dictationLevel: (m) => defined.send.dictationLevel(m),
          measure: (m) => defined.send.measure(m),
        },
      };
    },

    openIndicator({ url, rpc, frame }) {
      const defined = BrowserView.defineRPC<IndicatorRpc>({
        maxRequestTime: MAX_REQUEST_MS,
        handlers: { requests: rpc.handlers, messages: {} },
      });
      // Hidden until the shell shows it, and never activated: it must not take the focus from
      // the meeting app. The page paints only its rounded pill (indicator.css) and the shell sizes
      // the window to it; the corners around it show what is behind.
      const win = new BrowserWindow({
        title: "akou",
        url,
        rpc: defined,
        frame,
        titleBarStyle: "hidden",
        transparent: true,
        hidden: true,
        activate: false,
      });
      win.setAlwaysOnTop(true);
      win.setVisibleOnAllWorkspaces(true);
      return {
        window: {
          setFrame: (f) => win.setFrame(f.x, f.y, f.width, f.height),
          showInactive: () => win.showInactive(),
          hide: () => win.hide(),
          close: () => win.close(),
          onClose: (fn) => win.on("close", fn),
          onFrame: (fn) => win.on("move", () => fn(win.getFrame())),
        },
        send: {
          followed: (m) => defined.send.followed(m),
          status: (s) => defined.send.status(s),
        },
      };
    },

    openPill({ url, rpc, frame, style }) {
      const defined = BrowserView.defineRPC<PillRpc>({
        maxRequestTime: MAX_REQUEST_MS,
        handlers: { requests: rpc.handlers, messages: {} },
      });
      // Hidden until a session, never activated, and on macOS a non-activating panel, so neither
      // showing it nor clicking Stop takes the keyboard from the app the text goes to.
      const win = new BrowserWindow({
        title: "akou dictation",
        url,
        rpc: defined,
        frame,
        titleBarStyle: "hidden",
        // Only the card is painted (pill.css): the rest of the window, kept for the chip, shows
        // what is behind it.
        transparent: true,
        hidden: true,
        activate: false,
        ...(style.styleMask ? { styleMask: { ...style.styleMask, Resizable: false } } : {}),
      });
      if (style.noActivate) {
        try {
          noActivate(win.ptr);
        } catch (err) {
          // A pill that a click activates would take the keyboard from the target: none at all.
          win.close();
          throw err;
        }
      }
      win.setAlwaysOnTop(true);
      win.setVisibleOnAllWorkspaces(true);
      return {
        window: {
          setFrame: (f) => win.setFrame(f.x, f.y, f.width, f.height),
          showInactive: () => win.showInactive(),
          hide: () => win.hide(),
          close: () => win.close(),
          onClose: (fn) => win.on("close", fn),
          onFrame: (fn) => win.on("move", () => fn(win.getFrame())),
        },
        send: {
          state: (s) => defined.send.state(s),
          level: (l) => defined.send.level(l),
          preview: (p) => defined.send.preview(p),
          chip: (c) => defined.send.chip(c),
        },
      };
    },

    openDraft({ url, handlers, frame }) {
      const defined = BrowserView.defineRPC<DraftRpc>({
        maxRequestTime: MAX_REQUEST_MS,
        handlers: { requests: handlers, messages: {} },
      });
      // Hidden until a draft opens, and never activated by being shown: an automatic open must
      // not take the keyboard from the app the user is typing in. The page draws its own island
      // and sheet (drag regions) and Discard; the rest of the window is transparent.
      const win = new BrowserWindow({
        title: "akou draft",
        url,
        rpc: defined,
        frame,
        titleBarStyle: "hidden",
        transparent: true,
        hidden: true,
        activate: false,
      });
      win.setAlwaysOnTop(true);
      // A box that takes two clicks to close looks dead; one that cannot take the first click
      // still works on the second, so a runtime that refuses this leaves the box as it was.
      if (process.platform === "darwin" && !acceptFirstMouse())
        console.warn("akou: the draft box takes a click only once akou is active");
      return {
        window: {
          show: () => {
            win.show();
            win.focus();
          },
          showInactive: () => win.showInactive(),
          hide: () => win.hide(),
          close: () => win.close(),
          onClose: (fn) => win.on("close", fn),
        },
        send: {
          open: (d) => defined.send.open(d),
          chip: (c) => defined.send.chip(c),
          append: (text) => defined.send.append({ text }),
        },
      };
    },

    createTray(o): NativeTray {
      let title = o.title;
      let menu: TrayMenuItem[] | null = null;
      let onAction: ((action: string) => void) | null = null;
      const listen = (t: Tray, fn: (action: string) => void) =>
        t.on("tray-clicked", (e) => {
          const action = (e as { data?: { action?: string } }).data?.action;
          if (action) fn(action);
        });
      const make = (image: string, template: boolean) => {
        const t = new Tray({ title, image, template, width: 16, height: 16 });
        if (menu) t.setMenu(menu);
        if (onAction) listen(t, onAction);
        return t;
      };
      let tray = make(o.image, o.template);
      return {
        setMenu: (items) => {
          menu = items;
          tray.setMenu(items);
        },
        setTitle: (t) => {
          title = t;
          tray.setTitle(t);
        },
        setImage: ({ image, template }) => {
          // On macOS the SDK's `setImage` loads a plain image at its pixel size: a template turns
          // black on a dark menu bar and a 32 px file draws at 32 pt. A new item gets both right.
          if (process.platform !== "darwin") return tray.setImage(image);
          tray.remove();
          tray = make(image, template);
        },
        onAction: (fn) => {
          onAction = fn;
          listen(tray, fn);
        },
        remove: () => tray.remove(),
      };
    },

    setApplicationMenu(items, onAction) {
      ApplicationMenu.setApplicationMenu(items);
      ApplicationMenu.on("application-menu-clicked", (e) => {
        const action = (e as { data?: { action?: string } }).data?.action;
        if (action) onAction(action);
      });
    },

    // As in 2.0.1: no banner while akou is in front, where the window already shows the news.
    showNotification: ({ title, body }) => {
      Utils.showNotification({ title, body, showWhenFocused: false });
    },

    registerShortcut: (accelerator, fn) => GlobalShortcut.register(accelerator, fn),
    unregisterShortcut: (accelerator) => GlobalShortcut.unregister(accelerator),

    onBeforeQuit(fn) {
      Electrobun.events.on("before-quit", (e) => {
        fn({
          cancel: () => {
            e.response = { allow: false };
          },
        });
      });
    },

    quit: () => Utils.quit(0),
    openExternal: (url) => Utils.openExternal(url),

    onReopen: (fn) => Electrobun.events.on("reopen", () => fn()),

    workAreas: () => {
      const all = Screen.getAllDisplays();
      return [...all.filter((d) => d.isPrimary), ...all.filter((d) => !d.isPrimary)].map(
        (d) => d.workArea,
      );
    },
  };
}
