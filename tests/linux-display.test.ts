/**
 * Which display server akou's Linux window opens on (docs/TRAPS.md DK-W1), and the file the package
 * adds so that the choice is made before ElectroBun starts GTK.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addPrelude, PRELUDE } from "../scripts/package-linux.ts";
import { BAR, barLimits, gtkBackends, startDisplay } from "../src/main/window/linux-display.ts";
import { openLink } from "../src/main/window/open-link.ts";
import {
  INDICATOR_MAX_WIDTH,
  INDICATOR_MIN_WIDTH,
  INDICATOR_SIZE,
} from "../src/main/window/shell.ts";
import { tempDir } from "./helpers.ts";

const session = (desktop: string, more: Record<string, string> = {}) => ({
  WAYLAND_DISPLAY: "wayland-1",
  DISPLAY: ":0",
  XDG_CURRENT_DESKTOP: desktop,
  ...more,
});

describe("[DK-W1] A window the compositor stretches", () => {
  test("the window opens on Wayland where the compositor stretches X11 windows", () => {
    for (const d of ["Hyprland", "sway", "niri", "river", ""])
      expect([d, gtkBackends(session(d))]).toEqual([d, "wayland"]);
  });

  test("it stays on X11 on GNOME and KDE, which draw it sharp and keep the recording bar on top", () => {
    for (const d of ["GNOME", "ubuntu:GNOME", "KDE"])
      expect([d, gtkBackends(session(d))]).toEqual([d, null]);
  });

  test("an X11 session is left alone, and one without XWayland gets Wayland on every desktop", () => {
    expect(gtkBackends({ DISPLAY: ":0", XDG_CURRENT_DESKTOP: "Hyprland" })).toBeNull();
    expect(gtkBackends({ WAYLAND_DISPLAY: "wayland-1", XDG_CURRENT_DESKTOP: "KDE" })).toBe(
      "wayland",
    );
  });

  test("GDK_BACKEND, when set, decides: GTK gets the user's list whole, in its order", () => {
    // ElectroBun's own start is X11 alone, so X11 alone is left to it.
    expect(gtkBackends(session("Hyprland", { GDK_BACKEND: "x11" }))).toBeNull();
    for (const list of ["wayland", "wayland,x11", "x11,wayland", "x11,*", "*"])
      expect(gtkBackends(session("KDE", { GDK_BACKEND: list }))).toBe(list);
    // No X server: the first of the list cannot open, and the second must get its turn.
    expect(gtkBackends({ WAYLAND_DISPLAY: "wayland-1", GDK_BACKEND: "x11,wayland" })).toBe(
      "x11,wayland",
    );
  });
});

describe("the package runs the choice before ElectroBun starts GTK", () => {
  const app = (main: string) => {
    const t = tempDir();
    mkdirSync(join(t.dir, "Resources"));
    writeFileSync(join(t.dir, "Resources", "main.js"), main);
    return t;
  };

  test("main.js imports it first, and keeps the line that tells Bun it is built", async () => {
    const t = app("// @bun\nstart();\n");
    try {
      await addPrelude(t.dir);
      expect(readFileSync(join(t.dir, "Resources", "main.js"), "utf8")).toBe(
        `// @bun\nimport "./${PRELUDE}";\nstart();\n`,
      );
      expect(readFileSync(join(t.dir, "Resources", PRELUDE), "utf8")).toContain("gtk_init_check");
    } finally {
      t.cleanup();
    }
  });

  test("a main.js of another shape stops the build", async () => {
    const t = app("start();\n");
    try {
      await expect(addPrelude(t.dir)).rejects.toThrow("main.js");
    } finally {
      t.cleanup();
    }
  });
});

describe("[DK-W1] what akou starts gets the user's GDK_BACKEND, not the window's", () => {
  // GTK reads the process's own environment, so the prelude and ElectroBun set GDK_BACKEND there.
  const CHILD = `
    import { dlopen } from "bun:ffi";
    import { execFileSync, spawnSync } from "node:child_process";
    import { Worker, isMainThread, parentPort } from "node:worker_threads";
    const c = (s) => Buffer.from(s + "\\0");
    const native = () => {
      if (process.platform === "win32")
        dlopen("ucrtbase.dll", { _putenv_s: { args: ["ptr", "ptr"], returns: "i32" } }).symbols._putenv_s(c("GDK_BACKEND"), c("x11"));
      else
        dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", { setenv: { args: ["ptr", "ptr", "i32"], returns: "i32" } }).symbols.setenv(c("GDK_BACKEND"), c("x11"), 1);
    };
    const say = [process.execPath, "-e", "console.log(process.env.GDK_BACKEND ?? 'none')"];
    const all = () => ({
      "Bun.spawnSync": Bun.spawnSync(say, { env: process.env }).stdout.toString().trim(),
      "Bun.spawnSync with no env": Bun.spawnSync(say).stdout.toString().trim(),
      "node spawn": spawnSync(say[0], say.slice(1)).stdout.toString().trim(),
      "node execFile": execFileSync(say[0], say.slice(1)).toString().trim(),
    });
    if (isMainThread) {
      native();
      const main = all();
      // ElectroBun runs the app in a worker of the process whose environment changed.
      new Worker(new URL(import.meta.url)).on("message", (worker) => {
        console.log(JSON.stringify({ main, worker }));
        process.exit(0);
      });
    } else parentPort.postMessage(all());
  `;

  for (const set of ["wayland,x11", undefined])
    test(`every way akou starts a program, with ${set ?? "nothing"} set by the user`, async () => {
      const t = tempDir();
      try {
        const file = join(t.dir, "child.mjs");
        writeFileSync(file, CHILD);
        const { GDK_BACKEND: _, ...env } = process.env;
        const p = Bun.spawn([process.execPath, file], {
          env: { ...env, ...(set ? { GDK_BACKEND: set } : {}) },
          stdout: "pipe",
          stderr: "inherit",
        });
        const said = JSON.parse(await new Response(p.stdout).text());
        // The control: in the worker, Bun's own default is the changed environment.
        expect(said.worker["Bun.spawnSync with no env"]).toBe("x11");
        for (const from of ["main", "worker"]) {
          delete said[from]["Bun.spawnSync with no env"];
          for (const [how, value] of Object.entries(said[from]))
            expect([from, how, value]).toEqual([from, how, set ?? "none"]);
        }
      } finally {
        t.cleanup();
      }
    });

  /** The `Bun.spawn` calls in `code` that name no environment, or may name none. */
  const bare = (code: string): string[] => {
    const out: string[] = [];
    for (const m of code.matchAll(/Bun\.spawn(?:Sync)?\(/g)) {
      let end = m.index + m[0].length;
      for (let depth = 1; depth > 0 && end < code.length; end++) {
        if ("([{".includes(code[end] as string)) depth++;
        else if (")]}".includes(code[end] as string)) depth--;
      }
      const call = code.slice(m.index, end);
      if (!/\benv\b/.test(call) || /\benv:[^\n]*\bundefined\b/.test(call)) out.push(call);
    }
    return out;
  };

  test("every Bun.spawn in src names the environment it gives", () => {
    const src = join(import.meta.dir, "..", "src");
    const found = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) => bare(readFileSync(join(src, f), "utf8")).map((call) => `${f}: ${call}`));
    expect(found).toEqual([]);
    // Positive control: the two shapes that leave it to Bun.
    expect(bare('Bun.spawn(cmd, { stdin: "ignore" })').length).toBe(1);
    expect(bare("Bun.spawn(cmd, { env: own ? { ...own } : undefined })").length).toBe(1);
    expect(bare("Bun.spawn(cmd, { env: process.env })")).toEqual([]);
  });

  test("a link on Linux is opened by a program akou starts, not from inside ElectroBun", () => {
    const started: string[][] = [];
    const native: string[] = [];
    const open = (platform: string, start: (cmd: string[]) => void) =>
      openLink("https://example.com/a?b=1&c=2", {
        platform,
        start,
        native: (url) => {
          native.push(url);
          return true;
        },
      });
    expect(open("linux", (cmd) => void started.push(cmd))).toBe(true);
    expect(started).toEqual([["xdg-open", "https://example.com/a?b=1&c=2"]]);
    expect(native).toEqual([]);
    // Without xdg-open, and on macOS and Windows, ElectroBun opens it as before.
    const missing = () => {
      throw new Error("ENOENT");
    };
    expect(open("linux", missing)).toBe(true);
    expect(open("darwin", missing)).toBe(true);
    expect(native.length).toBe(2);
  });
});

describe("[DK-W2] A recording bar tiled as a window", () => {
  test("the prelude knows the bar by the height and the widths the shell gives it", () => {
    expect(BAR).toEqual({
      height: INDICATOR_SIZE.height,
      minWidth: INDICATOR_MIN_WIDTH,
      maxWidth: INDICATOR_MAX_WIDTH,
    });
  });

  test("the bar is as wide as its words, past 480 px too, and never past the shell's limit", () => {
    // Muted, over an hour, one side silent: 514 px, whose grip a limit of 480 cut off.
    for (const [asked, w] of [
      [440.2, 441],
      [480, 480],
      [514, 514],
      [20, 160],
      [5000, 800],
    ] as const)
      expect(barLimits(asked)).toEqual([w, 40, w, 40]);
  });

  test("once GTK started on the user's display, the prelude keeps the bar out of the tiles", () => {
    const run = (env: Record<string, string>, starts: boolean) => {
      const did: string[] = [];
      startDisplay(env, {
        startGtk: (b) => {
          did.push(`gtk ${b}`);
          return starts;
        },
        floatTheBar: () => void did.push("float"),
        say: () => void did.push("say"),
      });
      return did;
    };
    expect(run(session("Hyprland"), true)).toEqual(["gtk wayland", "float"]);
    expect(run(session("Hyprland"), false)).toEqual(["gtk wayland", "say"]);
    expect(run(session("GNOME"), true)).toEqual([]);
  });
});
