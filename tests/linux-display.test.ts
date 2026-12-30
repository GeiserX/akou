/**
 * Which display server akou's Linux window opens on (docs/TRAPS.md DK-W1), and the file the package
 * adds so that the choice is made before ElectroBun starts GTK.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { addPrelude, PRELUDE } from "../scripts/package-linux.ts";
import {
  askedBar,
  askedSize,
  BAR,
  barLimits,
  gtkBackends,
  startDisplay,
} from "../src/main/window/linux-display.ts";
import { openLink, startOpener } from "../src/main/window/open-link.ts";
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

describe("[DK-W1] a Wayland display that WAYLAND_DISPLAY does not name", () => {
  const there =
    (...sockets: (string | number)[]) =>
    (at: string | number) =>
      sockets.includes(at);
  const bareSession = { XDG_SESSION_TYPE: "wayland", XDG_RUNTIME_DIR: "/run/user/1000" };

  test("the compositor's default socket, wayland-0, is used when it is there", () => {
    const listening = there("/run/user/1000/wayland-0");
    for (const d of ["sway", "GNOME"])
      expect(gtkBackends({ ...bareSession, XDG_CURRENT_DESKTOP: d }, listening)).toBe("wayland");
    // Really headless: no socket, or a login over ssh beside someone's desktop.
    expect(gtkBackends(bareSession, there())).toBeNull();
    expect(gtkBackends({ ...bareSession, XDG_SESSION_TYPE: "tty" }, listening)).toBeNull();
    expect(gtkBackends({ XDG_SESSION_TYPE: "wayland" }, listening)).toBeNull();
    // An X server is there: taking WAYLAND_DISPLAY away is how people ask for X11.
    expect(gtkBackends({ ...bareSession, DISPLAY: ":0" }, listening)).toBeNull();
  });

  test("a connection the compositor hands over in WAYLAND_SOCKET is used when it is open", () => {
    expect(gtkBackends({ WAYLAND_SOCKET: "7" }, there(7))).toBe("wayland");
    expect(gtkBackends({ WAYLAND_SOCKET: "7", DISPLAY: ":0" }, there(7))).toBe("wayland");
    expect(gtkBackends(session("GNOME", { WAYLAND_SOCKET: "7" }), there(7))).toBeNull();
    expect(gtkBackends({ WAYLAND_SOCKET: "7" }, there())).toBeNull();
    expect(gtkBackends({ WAYLAND_SOCKET: "" }, there(0))).toBeNull();
  });

  test.skipIf(process.platform === "win32")(
    "the socket is looked for on the disk (not on Windows: Wayland is Linux's)",
    async () => {
      // Short: a socket's path has a limit of about 100 characters.
      const dir = mkdtempSync("/tmp/akou-wl-");
      const env = { XDG_SESSION_TYPE: "wayland", XDG_RUNTIME_DIR: dir };
      const at = join(dir, "wayland-0");
      try {
        expect(gtkBackends(env)).toBeNull();
        writeFileSync(at, "");
        expect(gtkBackends(env)).toBeNull();
        rmSync(at);
        const server = createServer();
        await new Promise<void>((r) => server.listen(at, r));
        expect(gtkBackends(env)).toBe("wayland");
        await new Promise((r) => server.close(r));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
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
        // The control: in the worker, Bun's own default is the changed environment. On Windows the C
        // library's change does not reach a child, so it is the user's there.
        expect(said.worker["Bun.spawnSync with no env"]).toBe(
          process.platform === "win32" ? (set ?? "none") : "x11",
        );
        for (const from of ["main", "worker"]) {
          delete said[from]["Bun.spawnSync with no env"];
          for (const [how, value] of Object.entries(said[from]))
            expect([from, how, value]).toEqual([from, how, set ?? "none"]);
        }
      } finally {
        t.cleanup();
      }
    });

  /** `text` cut at its top-level commas: the arguments of a call, the properties of an object. */
  const parts = (text: string): string[] => {
    const out = [""];
    let depth = 0;
    // Comments go, and a string is one piece, so nothing inside either counts.
    const pieces =
      /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\s\S]/g;
    for (const [p] of text.matchAll(pieces)) {
      if (p.startsWith("//") || p.startsWith("/*")) continue;
      if ("([{".includes(p)) depth++;
      else if (")]}".includes(p) && --depth < 0) break;
      if (p === "," && depth === 0) out.push("");
      else out[out.length - 1] += p;
    }
    return out.map((x) => x.trim()).filter(Boolean);
  };

  /** The environments that are always one: Bun gives its own default for `undefined`. */
  const SURE = /^(?:process\.env|\{[\s\S]*\}|\(?[\w.]+ \?\? process\.env\)?)(?: as [\w<>, ]+)?$/;

  /** The `Bun.spawn` calls in `code` whose options name no environment, or may name none. */
  const bare = (code: string): string[] =>
    [...code.matchAll(/Bun\.spawn(?:Sync)?\(/g)]
      .map((m) => parts(code.slice(m.index + m[0].length)))
      .filter((args) => {
        const options = args.at(-1) ?? "";
        const props = options.startsWith("{") ? parts(options.slice(1)) : [];
        const at = props.findIndex((x) => /^env\s*:/.test(x));
        const env = (props[at] ?? "").replace(/^env\s*:\s*/, "");
        // A spread after it could replace it.
        return !SURE.test(env) || props.slice(at + 1).some((x) => x.startsWith("..."));
      })
      .map((args) => args.join(", "));

  test("every Bun.spawn in src names the environment it gives", () => {
    const src = join(import.meta.dir, "..", "src");
    const found = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) => bare(readFileSync(join(src, f), "utf8")).map((call) => `${f}: ${call}`));
    expect(found).toEqual([]);
  });

  test("the check itself finds a spawn that leaves the environment to Bun, or may", () => {
    for (const call of [
      'Bun.spawn(cmd, { stdin: "ignore" })',
      "Bun.spawn(cmd, { env: own ? { ...own } : undefined })",
      'Bun.spawn([process.env.SHELL, "-c", script], { stdout: "pipe" })',
      'Bun.spawn(["env"])',
      "Bun.spawn(cmd, {env: opts.env})",
      "Bun.spawn(cmd, { env })",
      "Bun.spawn(cmd, { env: process.env, ...options })",
      "Bun.spawn(cmd, { /* env: process.env, */ cwd })",
      'Bun.spawn(["{"], { stdio: ["ignore", { env: process.env }] })',
    ])
      expect([call, bare(call).length]).toEqual([call, 1]);
    for (const call of [
      "Bun.spawn(cmd, { env: process.env })",
      'Bun.spawn(["a", ")"], { ...options, env: { ...process.env, ...opts.env } })',
      "Bun.spawnSync(cmd, { env: (o.env ?? process.env) as Record<string, string>, cwd })",
    ])
      expect([call, bare(call)]).toEqual([call, []]);
  });

  test("a link on Linux is opened by a program akou starts, not from inside ElectroBun", async () => {
    const started: string[][] = [];
    const native: string[] = [];
    const open = (platform: string, start: (cmd: string[]) => void, exits = 0) =>
      openLink("https://example.com/a?b=1&c=2", {
        platform,
        start: async (cmd) => {
          start(cmd);
          return exits;
        },
        native: (url) => {
          native.push(url);
          return true;
        },
      });
    expect(await open("linux", (cmd) => void started.push(cmd))).toBe(true);
    expect(started).toEqual([["xdg-open", "https://example.com/a?b=1&c=2"]]);
    expect(native).toEqual([]);
    // Without xdg-open, GLib's own opener, started the same way.
    const only = (program: string) => (cmd: string[]) => {
      if (cmd[0] !== program) throw new Error("ENOENT");
      started.push(cmd);
    };
    expect(await open("linux", only("gio"))).toBe(true);
    expect(started.slice(1)).toEqual([["gio", "open", "https://example.com/a?b=1&c=2"]]);
    // With neither, nothing opened, and akou says so.
    expect(await open("linux", only("nothing"))).toBe(false);
    expect(native).toEqual([]);
    // On macOS and Windows, ElectroBun opens it as before.
    expect(open("darwin", only("nothing"))).toBe(true);
    expect(native.length).toBe(1);
  });

  test("a program that starts and fails opened nothing: the next is tried, then the answer is false", async () => {
    const codes: Record<string, number | Promise<number>> = {};
    const started: (string | undefined)[] = [];
    const open = () => {
      started.length = 0;
      return openLink("https://example.com", {
        platform: "linux",
        start: async (cmd) => {
          started.push(cmd[0]);
          return codes[cmd[0] as string] as number;
        },
        native: () => true,
        waitMs: 50,
      });
    };
    Object.assign(codes, { "xdg-open": 3, gio: 0 });
    expect([await open(), started]).toEqual([true, ["xdg-open", "gio"]]);
    codes.gio = 2;
    expect([await open(), started]).toEqual([false, ["xdg-open", "gio"]]);
    // One that lives as long as the browser it opened has opened it, and is not waited for.
    codes["xdg-open"] = new Promise<number>(() => {});
    expect([await open(), started]).toEqual([true, ["xdg-open"]]);
  });

  test("a program that opens a link gets no WAYLAND_SOCKET, which GTK has used, and its exit code comes back", async () => {
    const t = tempDir();
    try {
      const out = join(t.dir, "env.json");
      const code = `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.env.WAYLAND_SOCKET ?? null, process.env.WAYLAND_DISPLAY])); process.exit(3)`;
      const env = { ...process.env, WAYLAND_SOCKET: "7", WAYLAND_DISPLAY: "wayland-1" };
      expect(await startOpener([process.execPath, "-e", code], env)).toBe(3);
      expect(JSON.parse(readFileSync(out, "utf8"))).toEqual([null, "wayland-1"]);
    } finally {
      t.cleanup();
    }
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

  test("[DK-W3] a bar made larger for a zoomed page keeps one fixed height, and its limit grows with it", () => {
    expect(barLimits(660, 60)).toEqual([660, 60, 660, 60]);
    expect(barLimits(1100, 60)).toEqual([1100, 60, 1100, 60]);
    expect(barLimits(5000, 80)).toEqual([1600, 80, 1600, 80]);
    // What `askBar` leaves on the window is one number, and both sizes come back out of it.
    for (const [w, h] of [
      [441, 40],
      [1600, 80],
      [3200, 160],
    ] as const)
      expect(askedSize(askedBar(w, h))).toEqual([w, h]);
  });

  test("once GTK started on the user's display, the prelude keeps the bar out of the tiles", () => {
    const run = (
      env: Record<string, string>,
      starts: boolean,
      sockets: (string | number)[] = [],
    ) => {
      const did: string[] = [];
      startDisplay(
        env,
        {
          startGtk: (b) => {
            did.push(`gtk ${b}`);
            return starts;
          },
          floatTheBar: () => void did.push("float"),
          say: () => void did.push("say"),
        },
        (at) => sockets.includes(at),
      );
      return did;
    };
    expect(run(session("Hyprland"), true)).toEqual(["gtk wayland", "float"]);
    expect(run(session("Hyprland"), false)).toEqual(["gtk wayland", "say"]);
    expect(run(session("GNOME"), true)).toEqual([]);
    // X11 asked for on a desktop that tiles: GTK starts on X11, and the bar floats there too.
    const x11 = { GDK_BACKEND: "x11" };
    for (const d of ["sway", "Hyprland"])
      expect([d, run(session(d, x11), true)]).toEqual([d, ["gtk x11", "float"]]);
    // GNOME, Plasma, plain X11 and no X server stay with ElectroBun's own start.
    for (const env of [
      session("GNOME", x11),
      session("KDE", x11),
      { DISPLAY: ":0", ...x11 },
      { WAYLAND_DISPLAY: "wayland-1", ...x11 },
    ])
      expect(run(env, true)).toEqual([]);
    // The same where the session does not name its display, with XWayland's DISPLAY beside it.
    const unnamed = {
      XDG_SESSION_TYPE: "wayland",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DISPLAY: ":0",
      XDG_CURRENT_DESKTOP: "sway",
      ...x11,
    };
    const listening = ["/run/user/1000/wayland-0"];
    expect(run(unnamed, true, listening)).toEqual(["gtk x11", "float"]);
    expect(
      run({ ...session("sway", x11), WAYLAND_DISPLAY: "", WAYLAND_SOCKET: "7" }, true, [7]),
    ).toEqual(["gtk x11", "float"]);
    for (const [env, sockets] of [
      [unnamed, []],
      [{ ...unnamed, XDG_CURRENT_DESKTOP: "GNOME" }, listening],
      [{ ...unnamed, XDG_SESSION_TYPE: "x11" }, listening],
      [{ ...unnamed, DISPLAY: "" }, listening],
    ] as const)
      expect(run(env, true, [...sockets])).toEqual([]);
  });
});
