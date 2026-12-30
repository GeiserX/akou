/**
 * Which theme the windows wear (docs/ux/WINDOW.md W15.7, docs/TRAPS.md DK-A1): the setting and what
 * the Linux desktop says. The themes themselves are tests/themes.test.ts's.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePaths } from "../src/main/config/paths.ts";
import { buildSettings, SETTINGS } from "../src/main/config/schema.ts";
import type { Bridge } from "../src/main/window/bridge.ts";
import { Shell, type ShellApp } from "../src/main/window/shell.ts";
import { portalScheme, themeScript, watchPortal } from "../src/main/window/theme.ts";
import { THEME_IDS, type ThemeId } from "../src/ui/themes.ts";
import { tempDir } from "./helpers.ts";
import { fakeUi } from "./shell-helpers.ts";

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
    settings["app.theme"] = "nord";
    await refresh();
    expect(f.themes.at(-1)).toBe("nord");
    settings["app.theme"] = "system";
    await refresh();
    expect(f.themes.at(-1)).toBe("dark");
    // A name no theme has never reaches a window: the desktop's scheme does.
    settings["app.theme"] = "nrod";
    await refresh();
    expect(f.themes.at(-1)).toBe("dark");
  });

  for (const out of ["close", "exit"] as const)
    test(`started with no window, akou stops watching the desktop on ${out}`, async () => {
      const f = fakeUi();
      let say: (s: "light" | "dark" | null) => void = () => {};
      let watching = 0;
      const app = {
        status: async () => ({}),
        config: () => ({ settings: {} }),
        onAnnounce: () => () => {},
      };
      const bridge = {
        watchLifecycle: () => () => {},
        app: { watch: () => () => {}, onStatusChange: () => () => {} },
      };
      const shell = new Shell(app as unknown as ShellApp, bridge as unknown as Bridge, f.ui, {
        platform: "linux",
        setLoginItem: async () => {},
        watchScheme: (fn) => {
          say = fn;
          watching++;
          return () => void watching--;
        },
      });
      // The login item: the shell starts and no window is ever shown.
      await shell.start();
      expect(watching).toBe(1);
      await shell[out]();
      expect(watching).toBe(0);
      const told = f.themes.length;
      say("dark");
      expect(f.themes.length).toBe(told);
    });
});

describe("the setting", () => {
  test("System first, akou's own light and dark, then the others; System until changed", () => {
    const spec = SETTINGS["app.theme"];
    expect(spec.default).toBe("system");
    expect(spec.values.slice(0, 3)).toEqual(["system", "light", "dark"]);
    expect(spec.values.slice(1)).toEqual(THEME_IDS);
    expect(THEME_IDS.length).toBeGreaterThanOrEqual(12);
    for (const id of THEME_IDS) expect(spec.doc).toContain(`\`${id}\``);
  });

  test("a theme this akou does not have is System, with a message that names the ones it has", () => {
    const load = (theme: unknown) =>
      buildSettings(
        resolvePaths({ AKOU_HOME: "/tmp/akou-theme" }, "linux"),
        { "app.theme": theme },
        {},
      );
    const known = load("nord");
    expect(known.issues).toEqual([]);
    expect(known.settings["app.theme"]).toBe("nord");
    for (const bad of ["nrod", "Nord", "", 3, null]) {
      const r = load(bad);
      expect(r.settings["app.theme"]).toBe("system");
      expect(r.issues.map((i) => i.key)).toEqual(["app.theme"]);
    }
    expect(load("nrod").issues[0]?.message).toBe(
      `app.theme: must be one of system, ${THEME_IDS.join(", ")}; using the default`,
    );
  });

  test("the script marks the page, and System unmarks it", () => {
    const root = { dataset: {} as Record<string, string> };
    const run = (scheme: ThemeId | null) =>
      new Function("document", themeScript(scheme))({ documentElement: root });
    run("dark");
    expect(root.dataset.theme).toBe("dark");
    run("rose-pine");
    expect(root.dataset.theme).toBe("rose-pine");
    run(null);
    expect(root.dataset.theme).toBeUndefined();
  });
});

test.skipIf(process.platform === "win32")(
  "[DK-A1] a change that arrives before the first read's answer is kept (skipped on Windows: the stand-in gdbus is a shell script)",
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

test.skipIf(process.platform === "win32")(
  "[DK-A1] once stopped, the watch says nothing more and leaves no program running (skipped on Windows: the stand-in gdbus is a shell script)",
  async () => {
    const t = tempDir("akou-portal-");
    // Both programs answer after the stop, and note when they are still there to answer.
    writeFileSync(
      join(t.dir, "gdbus"),
      `#!/bin/sh
echo $$ >> "${t.dir}/pids"
sleep 0.6
echo "(<<uint32 1>>,)"
echo "$1" >> "${t.dir}/answered"
`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${t.dir}:${path}`;
    const said: unknown[] = [];
    const stop = watchPortal((s) => said.push(s));
    process.env.PATH = path;
    const pids = () =>
      existsSync(join(t.dir, "pids")) ? readFileSync(join(t.dir, "pids"), "utf8").split("\n") : [];
    for (let i = 0; i < 100 && pids().length < 3; i++) await Bun.sleep(10);
    expect(pids().length).toBe(3);
    stop();
    await Bun.sleep(900);
    expect(said).toEqual([]);
    expect(existsSync(join(t.dir, "answered"))).toBe(false);
    t.cleanup();
  },
);
