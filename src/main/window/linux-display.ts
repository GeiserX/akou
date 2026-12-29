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

import { dlopen, FFIType } from "bun:ffi";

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
