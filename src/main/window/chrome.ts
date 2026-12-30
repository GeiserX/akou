/**
 * The native part of a themed window (docs/ux/WINDOW.md W15.7): what the web view does not paint.
 * ElectroBun 2.0.8 has no option for any of it, so it is set through the system's own calls.
 *
 * - macOS: the window's appearance, which the web view's first blank frame, its native menus and its
 *   scrollbars follow, and the colour behind the page, seen while the window grows. AppKit takes both
 *   on its main thread alone, and Bun does not run there, so each goes through
 *   `performSelectorOnMainThread:`.
 * - Windows: the title bar. A Windows older than 11 has no colour for it and refuses that call; it
 *   then has the plain dark or light one.
 * - Linux: nothing. The title bar is the desktop's own.
 *
 * With no theme everything goes back to the system's.
 */

import { dlopen, FFIType, type Pointer } from "bun:ffi";
import { execFileSync } from "node:child_process";
import { THEMES, type Theme, type ThemeId } from "../../ui/themes.ts";

/** `#rrggbb` as three numbers from 0 to 255. */
export const rgb = (hex: string): [number, number, number] =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Windows' `COLORREF`: blue in the high byte, red in the low one. */
export const colorref = (hex: string): number => {
  const [r, g, b] = rgb(hex);
  return (b << 16) | (g << 8) | r;
};

const DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
const DWMWA_CAPTION_COLOR = 35;
const DWMWA_TEXT_COLOR = 36;
const DWMWA_COLOR_DEFAULT = 0xffffffff;

const APP_MODE = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";

/** Whether Windows shows apps dark, in `reg.exe`'s answer; with no such value it is light. */
export const darkApps = (answer: string): boolean =>
  /AppsUseLightTheme\s+REG_DWORD\s+0x0\s/.test(answer);

function desktopIsDark(): boolean {
  try {
    return darkApps(
      execFileSync("reg.exe", ["query", APP_MODE, "/v", "AppsUseLightTheme"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2000,
        windowsHide: true,
      }),
    );
  } catch {
    return false;
  }
}

/**
 * Whether a new window is dressed at once. Under System it is the system's already, but for the
 * title bar of Windows, which is light until told otherwise.
 */
export const dressedAtOpen = (id: ThemeId | null, platform: string): boolean =>
  id !== null || platform === "win32";

/** The title bar's attributes under a theme, or the system's own, dark on a dark desktop. */
export function captionAttributes(
  t: Theme | null,
  desktopDark = false,
): [attribute: number, value: number][] {
  return [
    [DWMWA_USE_IMMERSIVE_DARK_MODE, (t ? t.scheme === "dark" : desktopDark) ? 1 : 0],
    [DWMWA_CAPTION_COLOR, t ? colorref(t.colours.panel) : DWMWA_COLOR_DEFAULT],
    [DWMWA_TEXT_COLOR, t ? colorref(t.colours.fg) : DWMWA_COLOR_DEFAULT],
  ];
}

function openDwm() {
  return dlopen("dwmapi.dll", {
    DwmSetWindowAttribute: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  }).symbols;
}

function openObjc() {
  type Obj = Pointer | null;
  // Passed as buffers, not addresses, so none is collected before its call ends.
  const cstr = (s: string) => Buffer.from(`${s}\0`);
  const lib = "/usr/lib/libobjc.A.dylib";
  const { p, u8 } = { p: FFIType.ptr, u8: FFIType.bool };
  const c = dlopen(lib, {
    objc_getClass: { args: [p], returns: p },
    sel_registerName: { args: [p], returns: p },
  }).symbols;
  // One C function under each argument list it is called with.
  const send = dlopen(lib, { objc_msgSend: { args: [p, p, p], returns: p } }).symbols
    .objc_msgSend as (target: Obj, sel: Obj, arg: Obj | Buffer) => Obj;
  const colour = dlopen(lib, {
    objc_msgSend: {
      args: [p, p, FFIType.f64, FFIType.f64, FFIType.f64, FFIType.f64],
      returns: p,
    },
  }).symbols.objc_msgSend as (target: Obj, sel: Obj, ...rgba: number[]) => Obj;
  const main = dlopen(lib, { objc_msgSend: { args: [p, p, p, p, u8], returns: FFIType.void } })
    .symbols.objc_msgSend;
  const cls = (s: string) => c.objc_getClass(cstr(s)) as Obj;
  const sel = (s: string) => c.sel_registerName(cstr(s)) as Obj;
  return {
    string: (s: string) => send(cls("NSString"), sel("stringWithUTF8String:"), cstr(s)),
    appearance: (name: Obj) => send(cls("NSAppearance"), sel("appearanceNamed:"), name),
    colour: ([r, g, b]: [number, number, number]) =>
      colour(
        cls("NSColor"),
        sel("colorWithSRGBRed:green:blue:alpha:"),
        ...([r / 255, g / 255, b / 255, 1] as [number, number, number, number]),
      ),
    systemColour: () => send(cls("NSColor"), sel("windowBackgroundColor"), null),
    /** `[target setter:value]` on the main thread, when it is next free. */
    set: (target: Pointer, setter: string, value: Obj) =>
      main(
        target,
        sel("performSelectorOnMainThread:withObject:waitUntilDone:"),
        sel(setter),
        value,
        false,
      ),
  };
}

let dwm: ReturnType<typeof openDwm> | undefined;
let objc: ReturnType<typeof openObjc> | undefined;

/**
 * Dresses a native window (`NSWindow*`, `HWND`) in a theme. `backed`: the window has a ground of its
 * own; the small ones are transparent around what they paint, and must stay so.
 */
export function dressWindow(
  win: Pointer | null,
  id: ThemeId | null,
  o: { backed: boolean; platform?: string },
): void {
  if (!win) return;
  const t: Theme | null = id ? THEMES[id] : null;
  const platform = o.platform ?? process.platform;
  if (platform === "darwin") {
    objc ??= openObjc();
    const name =
      t && objc.string(t.scheme === "dark" ? "NSAppearanceNameDarkAqua" : "NSAppearanceNameAqua");
    objc.set(win, "setAppearance:", name && objc.appearance(name));
    if (o.backed)
      objc.set(
        win,
        "setBackgroundColor:",
        t ? objc.colour(rgb(t.colours.bg)) : objc.systemColour(),
      );
  } else if (platform === "win32" && o.backed) {
    dwm ??= openDwm();
    for (const [attribute, value] of captionAttributes(t, !t && desktopIsDark()))
      dwm.DwmSetWindowAttribute(win, attribute, new Uint32Array([value]), 4);
  }
}

/**
 * Runs steps now, or once the page is painted: a window shown before that is a white one. `fallback`
 * ms after the first held step they run anyway, so a page that never loads still gets a window.
 */
export function whenPainted(fallback: number): {
  painted(): void;
  run(step: () => void): void;
  /** The window closed: nothing held runs. */
  drop(): void;
} {
  let ready = false;
  let held: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const painted = () => {
    ready = true;
    clearTimeout(timer);
    const steps = held;
    held = [];
    for (const step of steps) step();
  };
  return {
    painted,
    drop() {
      held = [];
      clearTimeout(timer);
    },
    run(step) {
      if (ready) return step();
      held.push(step);
      // clock: a real page that never says it is ready must not keep the window hidden
      timer ??= setTimeout(painted, fallback);
    },
  };
}
