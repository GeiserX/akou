/**
 * Whether a Wayland display is there although `WAYLAND_DISPLAY` does not name it. Pure but for one
 * look at the socket: the prelude, the CLI and the shell share it.
 */

import { fstatSync, statSync } from "node:fs";
import { posix } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

const isSocket = (at: string | number): boolean => {
  try {
    return (typeof at === "number" ? fstatSync(at) : statSync(at)).isSocket();
  } catch {
    return false;
  }
};

/** A connection the compositor opened for this process (`WAYLAND_SOCKET`, a file descriptor). */
export function waylandHandedOver(env: Env, socket = isSocket): boolean {
  return /^\d+$/.test(env.WAYLAND_SOCKET ?? "") && socket(Number(env.WAYLAND_SOCKET));
}

/**
 * A Wayland session that names no display, whose compositor listens where Wayland programs look
 * then: `wayland-0`. The session's type must say Wayland, so a login over ssh stays without one.
 */
export function defaultWayland(env: Env, socket = isSocket): boolean {
  return (
    !env.DISPLAY &&
    !env.WAYLAND_DISPLAY &&
    env.XDG_SESSION_TYPE === "wayland" &&
    !!env.XDG_RUNTIME_DIR &&
    socket(posix.join(env.XDG_RUNTIME_DIR, "wayland-0"))
  );
}
