/**
 * The OS grants akou needs, as `akou doctor` reads them and `doctor --grant` asks for them
 * (docs/ux/CLI.md CLI-38, REQUIREMENTS F0.26).
 *
 * - macOS: the microphone and system-audio grants belong to the akou app, which macOS asks the
 *   first time it records; the Accessibility grant is dictation's, for its key and its paste (the
 *   global hotkey needs none since ElectroBun 2.0.8, DK-K2). A command line is another process and
 *   cannot read another app's grants, so each reads `unknown` here, and asking opens its pane in
 *   System Settings. `doctor` fills the microphone and Accessibility from
 *   the running app's dictation helper when one answers (T4.36).
 * - Windows: three registry switches can turn the microphone off: the device-wide one (HKLM), the
 *   user's, and the user's desktop apps (HKCU); asking opens its Settings page. System audio
 *   (loopback) needs no grant.
 * - Linux: no grants; PipeWire or PulseAudio has to be running, which `doctor` cannot ask for.
 */

import { spawnSync } from "node:child_process";
import type { Grant, GrantChecker } from "./context.ts";

const MAC_PANES: Readonly<Record<string, string>> = {
  mic: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  "system audio": "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

const CONSENT_MIC =
  "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";

/** The Windows microphone switches, each a `Value` of `Allow` or `Deny`. */
export const WINDOWS_MIC_KEYS = {
  /** Settings, Privacy & security, Microphone, "Microphone access": the whole device. */
  device: `HKLM\\${CONSENT_MIC}`,
  /** "Let apps access your microphone", for this user. */
  user: `HKCU\\${CONSENT_MIC}`,
  /** "Let desktop apps access your microphone", for this user: akou is a desktop app. */
  desktop: `HKCU\\${CONSENT_MIC}\\NonPackaged`,
} as const;

/** The microphone grant from the three switches: any `Deny` is missing. */
export function windowsMicState(read: (key: string) => string | null): Grant["state"] {
  const device = read(WINDOWS_MIC_KEYS.device);
  const user = read(WINDOWS_MIC_KEYS.user);
  const desktop = read(WINDOWS_MIC_KEYS.desktop);
  if (device === "Deny" || user === "Deny" || desktop === "Deny") return "missing";
  return user === "Allow" && desktop !== null ? "granted" : "unknown";
}

/** `Allow` or `Deny` from one registry value, or null when it cannot be read. */
function regValue(key: string): string | null {
  const r = spawnSync("reg", ["query", key, "/v", "Value"], { encoding: "utf8", timeout: 5000 });
  if (r.status !== 0) return null;
  return /Value\s+REG_SZ\s+(\w+)/.exec(r.stdout)?.[1] ?? null;
}

/** Opens a settings URL; false when the opener failed, timed out or this OS has none. */
function openPane(url: string): boolean {
  const r =
    process.platform === "darwin"
      ? spawnSync("/usr/bin/open", [url], { timeout: 5000 })
      : process.platform === "win32"
        ? spawnSync("cmd", ["/c", "start", "", url], { timeout: 5000, windowsHide: true })
        : null;
  return r !== null && r.error === undefined && r.status === 0;
}

/**
 * Opens the settings pane for one grant, and says whether it opened: a terminal with no desktop
 * session, or an opener that timed out, must not read as a pane the user can answer.
 */
export async function requestGrant(
  name: string,
  platform: NodeJS.Platform = process.platform,
  open: (url: string) => boolean = openPane,
): Promise<"settings opened" | "not opened"> {
  const pane =
    platform === "darwin"
      ? MAC_PANES[name]
      : platform === "win32" && name === "mic"
        ? "ms-settings:privacy-microphone"
        : undefined;
  return pane !== undefined && open(pane) ? "settings opened" : "not opened";
}

export const systemGrants: GrantChecker = {
  async check(): Promise<Grant[]> {
    if (process.platform === "darwin") {
      const unread =
        "it belongs to the akou app, which this command line cannot read; the app asks the first time it records";
      return [
        { name: "mic", state: "unknown", detail: unread },
        { name: "system audio", state: "unknown", detail: unread },
        {
          name: "accessibility",
          state: "unknown",
          detail:
            "dictation needs it for its key and its paste (System Settings, Privacy & Security, Accessibility)",
        },
      ];
    }
    if (process.platform === "win32") {
      return [
        {
          name: "mic",
          state: windowsMicState(regValue),
          detail: "Settings, Privacy & security, Microphone, for desktop apps",
        },
        { name: "system audio", state: "n/a", detail: "Windows asks for no grant to record it" },
      ];
    }
    const none = "Linux asks for no grant; PipeWire or PulseAudio has to be running";
    return [
      { name: "mic", state: "n/a", detail: none },
      { name: "system audio", state: "n/a", detail: none },
    ];
  },
  request: (name) => requestGrant(name),
};
