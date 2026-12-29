/**
 * Light and dark (docs/ux/WINDOW.md W15.7, docs/TRAPS.md DK-A1): the setting, what the Linux
 * desktop says, and the stylesheets that follow both.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS } from "../src/main/config/schema.ts";
import type { Bridge } from "../src/main/window/bridge.ts";
import { Shell, type ShellApp } from "../src/main/window/shell.ts";
import { portalScheme, themeScript, watchPortal } from "../src/main/window/theme.ts";
import { tempDir } from "./helpers.ts";
import { fakeUi } from "./shell-helpers.ts";

const UI = join(import.meta.dir, "..", "src", "ui");

describe("[DK-A1] A dark desktop and a light window", () => {
  test("the portal's answer and its change signal are read; anything else is not about the scheme", () => {
    expect(portalScheme("(<<uint32 1>>,)")).toBe("dark");
    expect(portalScheme("(<<uint32 2>>,)")).toBe("light");
    expect(portalScheme("(<<uint32 0>>,)")).toBeNull();
    const signal = (key: string, v: string) =>
      `/org/freedesktop/portal/desktop: org.freedesktop.portal.Settings.SettingChanged ('org.freedesktop.appearance', '${key}', <${v}>)`;
    expect(portalScheme(signal("color-scheme", "uint32 1"))).toBe("dark");
    expect(portalScheme(signal("contrast", "uint32 1"))).toBeUndefined();
    expect(
      portalScheme("The name org.freedesktop.portal.Desktop is owned by :1.9"),
    ).toBeUndefined();
  });

  test("System follows the desktop as it changes; Light and Dark win over it", async () => {
    const f = fakeUi();
    let say: (s: "light" | "dark" | null) => void = () => {};
    const settings: Record<string, unknown> = {};
    let saved: () => void = () => {};
    /** What a saved setting causes. */
    const refresh = async () => {
      saved();
      await Bun.sleep(5);
    };
    const app = {
      status: async () => ({}),
      config: () => ({ settings }),
      onAnnounce: () => () => {},
    };
    const bridge = {
      watchLifecycle: (fn: () => void) => {
        saved = fn;
        return () => {};
      },
      app: { watch: () => () => {}, onStatusChange: () => () => {} },
    };
    const shell = new Shell(app as unknown as ShellApp, bridge as unknown as Bridge, f.ui, {
      platform: "linux",
      setLoginItem: async () => {},
      watchScheme: (fn) => {
        say = fn;
        return () => {};
      },
    });
    await shell.start();
    expect(f.themes).toEqual([null]);
    say("dark");
    expect(f.themes.at(-1)).toBe("dark");
    settings["app.theme"] = "light";
    await refresh();
    expect(f.themes.at(-1)).toBe("light");
    say("dark");
    expect(f.themes.at(-1)).toBe("light");
    settings["app.theme"] = "system";
    await refresh();
    expect(f.themes.at(-1)).toBe("dark");
  });
});

describe("the setting", () => {
  test("System, Light and Dark, following the system until changed", () => {
    expect(SETTINGS["app.theme"]).toMatchObject({
      values: ["system", "light", "dark"],
      default: "system",
    });
  });

  test("the script marks the page, and System unmarks it", () => {
    const root = { dataset: {} as Record<string, string> };
    const run = (scheme: "light" | "dark" | null) =>
      new Function("document", themeScript(scheme))({ documentElement: root });
    run("dark");
    expect(root.dataset.theme).toBe("dark");
    run(null);
    expect(root.dataset.theme).toBeUndefined();
  });
});

describe("every stylesheet: the override says what the system's scheme says", () => {
  const body = (css: string, open: string) => {
    const at = css.indexOf(open);
    if (at < 0) return null;
    const from = at + open.length;
    return css
      .slice(from, css.indexOf("}", from))
      .replace(/\/\*.*?\*\//gs, "")
      .split(";")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("color-scheme"));
  };
  for (const [file, scheme, other] of [
    ["theme.css", "light", "dark"],
    ["indicator.css", "dark", "light"],
    ["pill.css", "dark", "light"],
    ["draft.css", "dark", "light"],
  ] as const)
    test(file, () => {
      const css = readFileSync(join(UI, file), "utf8");
      const system = body(css, `:root:not([data-theme="${other}"]) {`);
      expect(system?.length).toBeGreaterThan(3);
      expect(body(css, `:root[data-theme="${scheme}"] {`)).toEqual(system);
      // One block for the system's scheme: a rule in another would not follow the setting.
      expect(css.split("@media (prefers-color-scheme").length - 1).toBe(1);
    });
});

test.skipIf(process.platform === "win32")(
  "[DK-A1] a change that arrives before the first read's answer is kept",
  async () => {
    const t = tempDir("akou-portal-");
    // A `gdbus` whose monitor says light at once, and whose read answers the older dark after it.
    writeFileSync(
      join(t.dir, "gdbus"),
      `#!/bin/sh
if [ "$1" = monitor ]; then
  echo "/org/freedesktop/portal/desktop: org.freedesktop.portal.Settings.SettingChanged ('org.freedesktop.appearance', 'color-scheme', <uint32 2>)"
  exec sleep 5
fi
sleep 0.5
echo "(<<uint32 1>>,)"
`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${t.dir}:${path}`;
    const said: unknown[] = [];
    const stop = watchPortal((s) => said.push(s));
    process.env.PATH = path;
    await Bun.sleep(1200);
    stop();
    t.cleanup();
    expect(said).toEqual(["light"]);
  },
);
