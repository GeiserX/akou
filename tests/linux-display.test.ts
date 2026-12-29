/**
 * Which display server akou's Linux window opens on (docs/TRAPS.md DK-W1), and the file the package
 * adds so that the choice is made before ElectroBun starts GTK.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addPrelude, PRELUDE } from "../scripts/package-linux.ts";
import { BAR, opensOnWayland } from "../src/main/window/linux-display.ts";
import { INDICATOR_MIN_WIDTH, INDICATOR_SIZE } from "../src/main/window/shell.ts";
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
      expect([d, opensOnWayland(session(d))]).toEqual([d, true]);
  });

  test("it stays on X11 on GNOME and KDE, which draw it sharp and keep the recording bar on top", () => {
    for (const d of ["GNOME", "ubuntu:GNOME", "KDE"])
      expect([d, opensOnWayland(session(d))]).toEqual([d, false]);
  });

  test("an X11 session is left alone, and one without XWayland gets Wayland on every desktop", () => {
    expect(opensOnWayland({ DISPLAY: ":0", XDG_CURRENT_DESKTOP: "Hyprland" })).toBe(false);
    expect(opensOnWayland({ WAYLAND_DISPLAY: "wayland-1", XDG_CURRENT_DESKTOP: "KDE" })).toBe(true);
  });

  test("GDK_BACKEND, when set, decides", () => {
    expect(opensOnWayland(session("Hyprland", { GDK_BACKEND: "x11" }))).toBe(false);
    expect(opensOnWayland(session("KDE", { GDK_BACKEND: "wayland" }))).toBe(true);
    expect(opensOnWayland(session("KDE", { GDK_BACKEND: "wayland,x11" }))).toBe(true);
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

describe("[DK-W2] A recording bar tiled as a window", () => {
  test("the prelude knows the bar by the size the shell opens it at", () => {
    expect(BAR).toEqual({ minWidth: INDICATOR_MIN_WIDTH, ...INDICATOR_SIZE });
  });
});
