/**
 * Settings, "Open config file", on Linux (docs/TRAPS.md DK-W1): the same programs as a link.
 */

import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appRig } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { tempDir } from "./helpers.ts";

test.skipIf(process.platform === "win32")(
  "[DK-W1] the config file opens through gio where xdg-open is missing, without GTK's used socket, and says when nothing opened it (POSIX shell; skipped on Windows)",
  async () => {
    const t = tempDir();
    const rig = await appRig({ platform: "linux" });
    const was = { PATH: process.env.PATH, WAYLAND_SOCKET: process.env.WAYLAND_SOCKET };
    try {
      const bin = join(t.dir, "bin");
      const out = join(t.dir, "opened");
      mkdirSync(bin);
      process.env.PATH = bin;
      process.env.WAYLAND_SOCKET = "7";
      // Neither program is there.
      expect(await rig.app.openSettingsPane("config")).toBe(false);
      const program = (name: string, code: number) => {
        const at = join(bin, name);
        writeFileSync(
          at,
          `#!/bin/sh\necho "${name} $* [\${WAYLAND_SOCKET-none}]" >> "${out}"\nexit ${code}\n`,
        );
        chmodSync(at, 0o755);
      };
      program("gio", 0);
      expect(await rig.app.openSettingsPane("config")).toBe(true);
      await until(() => existsSync(out), 2000, "gio to run");
      const file = join(rig.home, ".config", "akou", "config.json");
      expect(readFileSync(out, "utf8")).toBe(`gio open ${file} [none]\n`);
      // An xdg-open that fails is followed by gio, and both failing is an answer too.
      program("xdg-open", 3);
      expect(await rig.app.openSettingsPane("config")).toBe(true);
      program("gio", 2);
      expect(await rig.app.openSettingsPane("config")).toBe(false);
    } finally {
      for (const [k, v] of Object.entries(was))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      await rig.close();
      t.cleanup();
    }
  },
);
