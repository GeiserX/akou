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

type Env = Readonly<Record<string, string | undefined>>;

/** The desktops that draw an X11 window at the screen's real scale. */
const SHARP_X11 = new Set(["gnome", "kde"]);

/** Whether the window opens on Wayland. A `GDK_BACKEND` the user set decides. */
export function opensOnWayland(env: Env): boolean {
  if (!env.WAYLAND_DISPLAY) return false;
  if (env.GDK_BACKEND) return env.GDK_BACKEND.split(",")[0] === "wayland";
  if (!env.DISPLAY) return true;
  const desktops = (env.XDG_CURRENT_DESKTOP ?? "").toLowerCase().split(":");
  return !desktops.some((d) => SHARP_X11.has(d));
}

/**
 * Starts GTK on Wayland, under the name the desktop entry has (its icon). False when it cannot:
 * ElectroBun's own start then opens the window on X11, as before.
 */
export function startGtkOnWayland(): boolean {
  const text = (s: string) => Buffer.from(`${s}\0`);
  const glib = dlopen("libglib-2.0.so.0", {
    g_setenv: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    g_set_prgname: { args: [FFIType.ptr], returns: FFIType.void },
  }).symbols;
  const gtk = dlopen("libgtk-3.so.0", {
    gtk_disable_setlocale: { args: [], returns: FFIType.void },
    gtk_init_check: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
  glib.g_setenv(text("GDK_BACKEND"), text("wayland"), 1);
  glib.g_set_prgname(text("akou"));
  gtk.gtk_disable_setlocale();
  return gtk.gtk_init_check(null, null) !== 0;
}

/** GdkGeometry: eight ints, two doubles and an int. */
const GEOMETRY_BYTES = 56;
const MIN_AND_MAX_SIZE = 2 | 4;
/**
 * The recording bar as the shell opens it (`INDICATOR_SIZE` and its least width in shell.ts, which
 * is too much to load before ElectroBun). No other window with no title bar is this low.
 */
export const BAR = { minWidth: 160, width: 480, height: 40 } as const;

/**
 * Keeps the recording bar out of a tiling layout (docs/TRAPS.md DK-W2). Hyprland and sway float a
 * window whose lowest and highest height are the same, and tile every other: the bar took half the
 * screen. ElectroBun has no call for it, so this sets it as GTK makes a window with no title bar.
 * The width can only shrink, as the bar fits its words: without a limit it would keep the tile's
 * width that Hyprland offers first.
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
  const onRealize = new JSCallback(
    (_hint: Pointer, _n: number, values: Pointer) => {
      const w = gobject.g_value_get_object(values);
      if (
        w &&
        gobject.g_type_check_instance_is_a(w, windowType) &&
        !gtk.gtk_window_get_decorated(w)
      ) {
        const size = new Int32Array(2);
        gtk.gtk_window_get_default_size(w, ptr(size), ptr(size, 4));
        if (size[1] === BAR.height) {
          const geometry = new Int32Array(GEOMETRY_BYTES / 4);
          geometry.set([BAR.minWidth, BAR.height, BAR.width, BAR.height]);
          gtk.gtk_window_set_geometry_hints(w, null, ptr(geometry), MIN_AND_MAX_SIZE);
        }
      }
      return 1; // keep the hook
    },
    { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  );
  const realize = gobject.g_signal_lookup(Buffer.from("realize\0"), windowType);
  gobject.g_signal_add_emission_hook(realize, 0, onRealize.ptr, null, null);
}
