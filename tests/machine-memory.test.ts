/**
 * The memory akou may use: the computer's, or the least limit a container or a service sets on it
 * (cgroup v2 and v1), whichever is smaller.
 */

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as accelerator from "../src/main/asr/accelerator.ts";
import { QWEN_ASR } from "../src/main/asr/llama-catalog.ts";
import { chosenModelsHere } from "../src/main/asr/model-set.ts";
import { MODELS } from "../src/main/asr/models.ts";
import { memoryCheck } from "../src/main/cli/commands/doctor.ts";
import { loadConfig } from "../src/main/config/schema.ts";
import * as machine from "../src/main/machine-memory.ts";
import { machineMemory, memoryGb } from "../src/main/machine-memory.ts";
import { appRig } from "./api-helpers.ts";
import { tempDir } from "./helpers.ts";

const GB = 1024 ** 3;
const read = (files: Record<string, string>) => (path: string) => {
  const text = files[path];
  if (text === undefined) throw new Error(`ENOENT: ${path}`);
  return text;
};
const on = (files: Record<string, string>, platform = "linux") =>
  memoryGb({ total: 64 * GB, platform, read: read(files) });

describe("the memory akou may use", () => {
  test("cgroup v2: the limit of the container counts, not the memory of its host", () => {
    expect(on({ "/proc/self/cgroup": "0::/\n", "/sys/fs/cgroup/memory.max": `${2 * GB}\n` })).toBe(
      2,
    );
  });

  test("cgroup v2: the least of the limits above the process counts", () => {
    const files = {
      "/proc/self/cgroup": "0::/user.slice/app.slice/akou.service\n",
      "/sys/fs/cgroup/user.slice/memory.max": `${4 * GB}\n`,
      "/sys/fs/cgroup/user.slice/app.slice/memory.max": "max\n",
      "/sys/fs/cgroup/user.slice/app.slice/akou.service/memory.max": `${8 * GB}\n`,
    };
    expect(on(files)).toBe(4);
  });

  test("cgroup v1: the limit is read from the memory controller", () => {
    const line = "12:pids:/x\n5:memory:/docker/abc\n1:name=systemd:/x\n";
    // Outside a container the path is the process's own; inside one only the root is there.
    expect(
      on({
        "/proc/self/cgroup": line,
        "/sys/fs/cgroup/memory/docker/abc/memory.limit_in_bytes": `${3 * GB}\n`,
      }),
    ).toBe(3);
    expect(
      on({
        "/proc/self/cgroup": line,
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": `${3 * GB}\n`,
      }),
    ).toBe(3);
  });

  test("no limit, a limit over the memory there is, and other systems: the computer's memory", () => {
    expect(on({})).toBe(64);
    expect(on({ "/proc/self/cgroup": "0::/\n", "/sys/fs/cgroup/memory.max": "max\n" })).toBe(64);
    // What v1 writes for no limit.
    expect(
      on({
        "/proc/self/cgroup": "5:memory:/\n",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712\n",
      }),
    ).toBe(64);
    expect(on({ "/sys/fs/cgroup/memory.max": `${2 * GB}\n` }, "darwin")).toBe(64);
  });
});

describe("a limit is exact, the memory fitted is not", () => {
  const limited = (bytes: number) =>
    machineMemory({
      total: 64 * GB,
      platform: "linux",
      read: read({ "/proc/self/cgroup": "0::/\n", "/sys/fs/cgroup/memory.max": `${bytes}\n` }),
    });

  test("which of the two it is goes with the number", () => {
    expect(limited(5.5 * GB)).toEqual({ memoryGb: 5.5, memoryLimited: true });
    expect(limited(64 * GB)).toEqual({ memoryGb: 64, memoryLimited: false });
    expect(machineMemory({ total: 5.7 * GB, platform: "darwin" }).memoryLimited).toBe(false);
  });

  test("akou doctor warns at a limit of 5.5 GB, not on a computer that reads as 5.7", () => {
    const check = (bytes: number) => {
      const m = limited(bytes);
      return memoryCheck(m.memoryGb, m.memoryLimited);
    };
    expect(check(5.5 * GB)).toMatchObject({ state: "warn" });
    expect(check(5.5 * GB).detail).toContain("has 5.5 GB of memory");
    expect(check(256 * 2 ** 20).detail).toContain("has 256 MB of memory");
    expect(check(6 * GB)).toMatchObject({ state: "ok", detail: "6 GB" });
    expect(memoryCheck(5.7)).toMatchObject({ state: "ok", detail: "6 GB" });
  });
});

describe("what akou decides by memory, it decides by the memory it may use", () => {
  const spies: { mockRestore(): void }[] = [];
  afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore();
  });
  /** A container of `gb`, whatever this computer has. */
  const container = (gb: number) => {
    const all = { memoryGb: gb, memoryLimited: true };
    spies.push(spyOn(machine, "memoryGb").mockReturnValue(gb));
    spies.push(spyOn(machine, "machineMemory").mockReturnValue(all));
  };

  test("only machine-memory.ts asks the system for the memory of the whole computer", () => {
    const src = join(import.meta.dir, "..", "src");
    const asking = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts") && /\btotalmem\(/.test(readFileSync(join(src, f), "utf8")))
      .map((f) => f.replaceAll("\\", "/"));
    // start-warm.ts: macOS's own percentage of the whole, and macOS has no such limits.
    expect(asking.sort()).toEqual(["main/asr/start-warm.ts", "main/machine-memory.ts"]);
  }, 30_000);

  test("the models chosen with no app running: Qwen where its 16 GB are, never by the host's", () => {
    const t = tempDir();
    try {
      const gpu = { exists: () => false, read: () => null, list: () => [], usable: () => true };
      const probe = { platform: "darwin-arm64", env: {}, ...gpu };
      spies.push(spyOn(accelerator, "hostProbe").mockReturnValue(probe));
      const settings = {
        ...loadConfig({ AKOU_HOME: t.dir }).settings,
        "asr.modelsDir": join(t.dir, "none"),
      };
      const chosen = () => chosenModelsHere(settings, MODELS, "darwin-arm64", {});
      container(64);
      expect(chosen()).toContain(QWEN_ASR);
      container(8);
      expect(chosen()).not.toContain(QWEN_ASR);
    } finally {
      t.cleanup();
    }
  });

  test("the running app: the live choice, room for the final pass and the fusion budget", async () => {
    const rig = await appRig({});
    try {
      type Inside = {
        liveContext(): { machine: { memoryGb: number } };
        needsRoom(m: object): boolean;
        fusionModels(f: string, ids: string[]): { fusion: { memoryBudgetMb: number } };
      };
      const app = rig.app as unknown as Inside;
      // A pass that runs no Parakeet needs room by the memory alone.
      const pass = { final: { kind: "other" } };
      for (const [gb, room] of [
        [8, true],
        [64, false],
      ] as const) {
        container(gb);
        expect([gb, app.liveContext().machine.memoryGb]).toEqual([gb, gb]);
        expect([gb, app.needsRoom(pass)]).toEqual([gb, room]);
        expect(app.fusionModels("rover-conf", [QWEN_ASR]).fusion.memoryBudgetMb).toBe(
          Math.floor(0.6 * gb * 1024),
        );
      }
    } finally {
      await rig.close();
    }
  });
});
