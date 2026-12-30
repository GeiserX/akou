/**
 * The memory akou may use: the computer's, or the least limit a container or a service sets on it
 * (cgroup v2 and v1), whichever is smaller.
 */

import { describe, expect, test } from "bun:test";
import { memoryGb } from "../src/main/machine-memory.ts";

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
