/**
 * The theme of every akou window (docs/ux/WINDOW.md W15.7): the `app.theme` setting, whose colours
 * are in `src/ui/themes.ts`, and on Linux what the desktop says.
 *
 * On macOS and Windows the web view follows the system by itself. On Linux it follows GTK 3's own
 * settings, which a desktop's dark switch does not reach (docs/TRAPS.md DK-A1), so akou asks the
 * desktop portal, where GNOME, KDE and Hyprland all answer, and marks the pages.
 */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import type { ThemeId } from "../../ui/themes.ts";

export type Scheme = "light" | "dark";

const PORTAL = [
  "--session",
  ...["--dest", "org.freedesktop.portal.Desktop"],
  ...["--object-path", "/org/freedesktop/portal/desktop"],
];

/**
 * The scheme in the portal's answer or in one line of its signals: null when the desktop has no
 * preference, undefined when the line is about something else.
 */
export function portalScheme(line: string): Scheme | null | undefined {
  const m =
    /^\(<+uint32 (\d)>+,\)/.exec(line) ??
    /SettingChanged \('org\.freedesktop\.appearance', 'color-scheme', <+uint32 (\d)>/.exec(line);
  if (!m) return undefined;
  return m[1] === "1" ? "dark" : m[1] === "2" ? "light" : null;
}

/**
 * Calls back with the desktop's scheme now and at each change, through GLib's `gdbus`. Without
 * `gdbus` or a portal it never calls back, and the pages follow GTK as before.
 */
export function watchPortal(fn: (scheme: Scheme | null) => void): () => void {
  let rest = "";
  let changed = false;
  let stopped = false;
  const take = (line: string): boolean => {
    const scheme = portalScheme(line.trim());
    if (scheme !== undefined && !stopped) fn(scheme);
    return scheme !== undefined;
  };
  // The signals first, so a change during the read is not missed.
  const monitor: ChildProcess = spawn("gdbus", ["monitor", ...PORTAL], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  monitor.on("error", () => {});
  monitor.stdout?.setEncoding("utf8").on("data", (d: string) => {
    const lines = (rest + d).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) changed = take(l) || changed;
  });
  const read = ["--method", "org.freedesktop.portal.Settings.Read"];
  const reading = execFile(
    "gdbus",
    ["call", ...PORTAL, ...read, "org.freedesktop.appearance", "color-scheme"],
    { timeout: 10_000 },
    (err, out) => {
      // A change that came first is newer than this answer.
      if (!err && !changed) take(out);
    },
  );
  return () => {
    stopped = true;
    monitor.kill();
    reading.kill();
  };
}

/**
 * The script that marks a page's root `data-theme`, which the stylesheets read, or unmarks it. It
 * also runs before the page is parsed, when there is no root yet: it then waits for it.
 */
export function themeScript(theme: ThemeId | null): string {
  const set = theme ? `r.dataset.theme="${theme}"` : "delete r.dataset.theme";
  return `(()=>{const f=()=>{const r=document.documentElement;if(r)${set};return!!r};if(!f())new MutationObserver((_,o)=>{if(f())o.disconnect()}).observe(document,{childList:true})})();`;
}
