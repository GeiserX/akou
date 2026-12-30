/**
 * Which display server the Linux window opens on (docs/TRAPS.md DK-W1).
 *
 * ElectroBun 2.0.8 always sets `GDK_BACKEND=x11` before it starts GTK, so on Wayland its windows go
 * through XWayland. GNOME and KDE let an X11 window draw at the screen's real scale. Hyprland, sway
 * and the like draw it at 1x and stretch it, which leaves ragged text at 125% or 150%.
 *
 * GTK keeps the display of the first `gtk_init`. So `linux-prelude.ts`, which the package runs
 * before ElectroBun on the same thread, starts GTK on Wayland there.
 *
 * GNOME and KDE stay on XWayland because a Wayland window can neither place itself nor stay on top:
 * the recording bar would open behind the meeting.
 */

import { dlopen, FFIType, JSCallback, type Pointer, ptr } from "bun:ffi";

import { defaultWayland, waylandHandedOver } from "./wayland.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The desktops that draw an X11 window at the screen's real scale. */
const SHARP_X11 = new Set(["gnome", "kde"]);

/**
 * The displays GTK tries, in order, or null to leave the start to ElectroBun, which is X11 alone. A
 * `GDK_BACKEND` the user set decides: GTK gets their list whole, and tries the next when one fails.
 */
export function gtkBackends(env: Env, socket?: (at: string | number) => boolean): string | null {
  if (env.GDK_BACKEND) return env.GDK_BACKEND === "x11" ? null : env.GDK_BACKEND;
  if (!env.WAYLAND_DISPLAY && !waylandHandedOver(env, socket))
    return defaultWayland(env, socket) ? "wayland" : null;
  if (!env.DISPLAY) return "wayland";
  return sharpX11(env) ? null : "wayland";
}

const sharpX11 = (env: Env) =>
  (env.XDG_CURRENT_DESKTOP ?? "")
    .toLowerCase()
    .split(":")
    .some((d) => SHARP_X11.has(d));

/**
 * Whether the user asked for X11 where the compositor may tile it (sway, Hyprland). The bar needs
 * its limits there too (`floatTheBar`), so the prelude starts GTK, on the X11 they asked for.
 */
const x11OnTiles = (env: Env, socket?: (at: string | number) => boolean) =>
  env.GDK_BACKEND === "x11" && !!env.DISPLAY && onWayland(env, socket) && !sharpX11(env);

/** `DISPLAY` is XWayland's here, so it does not say that the session has no Wayland. */
const onWayland = (env: Env, socket?: (at: string | number) => boolean) =>
  !!env.WAYLAND_DISPLAY ||
  waylandHandedOver(env, socket) ||
  defaultWayland({ ...env, DISPLAY: undefined }, socket);

/**
 * Starts GTK on the first of `backends` that opens, under the name the desktop entry has (its icon).
 * False when none does: ElectroBun's own start then opens the window on X11, as before.
 *
 * `GDK_BACKEND` changes in the process alone. What akou starts through Bun gets the environment Bun
 * read before this, so the user's own value; a link opens that way too (`open-link.ts`).
 */
export function startGtk(backends: string): boolean {
  const text = (s: string) => Buffer.from(`${s}\0`);
  const glib = dlopen("libglib-2.0.so.0", {
    g_setenv: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    g_set_prgname: { args: [FFIType.ptr], returns: FFIType.void },
  }).symbols;
  const gtk = dlopen("libgtk-3.so.0", {
    gtk_disable_setlocale: { args: [], returns: FFIType.void },
    gtk_init_check: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
  glib.g_setenv(text("GDK_BACKEND"), text(backends), 1);
  glib.g_set_prgname(text("akou"));
  gtk.gtk_disable_setlocale();
  return gtk.gtk_init_check(null, null) !== 0;
}

/**
 * What the prelude runs: GTK on the user's display, and the recording bar kept out of the tiles
 * there, also on XWayland where `GDK_BACKEND` asks for it. Any failure leaves the window to ElectroBun's own start, on X11.
 */
export function startDisplay(
  env: Env,
  o = { startGtk, floatTheBar, say: console.error },
  socket?: (at: string | number) => boolean,
): void {
  const backends = gtkBackends(env, socket) ?? (x11OnTiles(env, socket) ? "x11" : null);
  if (!backends) return;
  try {
    if (o.startGtk(backends)) o.floatTheBar();
    else o.say(`akou: GTK did not start on ${backends}; using X11`);
  } catch (err) {
    o.say(`akou: GTK did not start on ${backends}; using X11 (${err})`);
  }
}

/** GdkGeometry: eight ints, two doubles and an int. */
const GEOMETRY_BYTES = 56;
const MIN_AND_MAX_SIZE = 2 | 4;
/**
 * The recording bar's height as it opens and the limits of its width, as the shell has them (`INDICATOR_SIZE`,
 * `INDICATOR_MIN_WIDTH`, `INDICATOR_MAX_WIDTH` in shell.ts, which is too much to load before
 * ElectroBun). No other window with no title bar is this low.
 */
export const BAR = { height: 40, minWidth: 160, maxWidth: 800 } as const;

/**
 * The lowest and highest size of a bar this large, as GdkGeometry has them: both the same. A bar
 * made higher for a page the system zooms (DK-W3) may be as much wider.
 */
export function barLimits(
  width: number,
  height: number = BAR.height,
): [number, number, number, number] {
  const most = Math.ceil((BAR.maxWidth * height) / BAR.height);
  const w = Math.min(most, Math.max(BAR.minWidth, Math.ceil(width)));
  return [w, height, w, height];
}

/** A bar's size as the one number GObject keeps for a window, and back. */
export const askedBar = (width: number, height: number): number => height * 0x10000 + width;
export const askedSize = (asked: number): [number, number] => [
  asked % 0x10000,
  Math.floor(asked / 0x10000),
];

/** Where `askBarSize` leaves the next size on the window, and the last one the limits had. */
const ASKED = Buffer.from("akou-bar-asked\0");
const APPLIED = Buffer.from("akou-bar-applied\0");

/**
 * Names the bar's next size, just before the window is resized to it. Where the prelude did not
 * fix the bar's size, nothing reads it. It may run on any thread:
 * GObject locks what it stores, and `floatTheBar` reads it on GTK's.
 */
export function askBarSize(window: Pointer, width: number, height: number): void {
  const { symbols } = dlopen("libgobject-2.0.so.0", {
    g_object_set_data: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  });
  const [w, h] = barLimits(width, height);
  symbols.g_object_set_data(window, ptr(ASKED), askedBar(w, h) as unknown as Pointer);
}

/** GTK calls these for as long as akou runs, so nothing may collect them. */
const hooks: JSCallback[] = [];

/**
 * Keeps the recording bar out of a tiling layout (docs/TRAPS.md DK-W2). Hyprland and sway float a
 * window whose lowest and highest height are the same, and tile every other: the bar took half the
 * screen. ElectroBun has no call for it, so this sets it as GTK makes a window with no title bar.
 *
 * The width is fixed the same way, to what the page measured, or the bar would keep the width of
 * the tile Hyprland offers first. It changes with the bar's words, and both sizes with the page's
 * zoom: `askBarSize` names them, and the limits move just before GTK works out the new size.
 *
 * It runs on GTK's own thread, where the prelude runs too.
 */
export function floatTheBar(): void {
  const gobject = dlopen("libgobject-2.0.so.0", {
    g_signal_lookup: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.u32 },
    g_signal_add_emission_hook: {
      args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.u64,
    },
    g_type_check_instance_is_a: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
    g_value_get_object: { args: [FFIType.ptr], returns: FFIType.ptr },
    g_object_get_data: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    g_object_set_data: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  }).symbols;
  const gtk = dlopen("libgtk-3.so.0", {
    gtk_window_get_type: { args: [], returns: FFIType.u64 },
    gtk_window_get_decorated: { args: [FFIType.ptr], returns: FFIType.i32 },
    gtk_window_get_default_size: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.void,
    },
    gtk_window_set_geometry_hints: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32],
      returns: FFIType.void,
    },
  }).symbols;
  const windowType = gtk.gtk_window_get_type();
  const limit = (w: Pointer, asked: number) => {
    const geometry = new Int32Array(GEOMETRY_BYTES / 4);
    geometry.set(barLimits(...askedSize(asked)));
    gobject.g_object_set_data(w, ptr(APPLIED), asked as unknown as Pointer);
    gtk.gtk_window_set_geometry_hints(w, null, ptr(geometry), MIN_AND_MAX_SIZE);
  };
  const on = (signal: string, fn: (window: Pointer) => void) => {
    const hook = new JSCallback(
      (_hint: Pointer, _n: number, values: Pointer) => {
        const w = gobject.g_value_get_object(values);
        if (w && gobject.g_type_check_instance_is_a(w, windowType)) fn(w as Pointer);
        return 1; // keep the hook
      },
      { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    );
    hooks.push(hook);
    const id = gobject.g_signal_lookup(Buffer.from(`${signal}\0`), windowType);
    gobject.g_signal_add_emission_hook(id, 0, hook.ptr, null, null);
  };
  on("realize", (w) => {
    if (gtk.gtk_window_get_decorated(w)) return;
    const size = new Int32Array(2);
    gtk.gtk_window_get_default_size(w, ptr(size), ptr(size, 4));
    if (size[1] === BAR.height) limit(w, askedBar(size[0] as number, BAR.height));
  });
  // Emitted for a resize, before GTK works out the size the limits allow.
  on("check-resize", (w) => {
    const asked = Number(gobject.g_object_get_data(w, ptr(ASKED)) ?? 0);
    if (asked && asked !== Number(gobject.g_object_get_data(w, ptr(APPLIED)) ?? 0)) limit(w, asked);
  });
}
