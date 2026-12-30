/**
 * The memory akou may use, GB: the computer's, or less in a container or a service with a limit.
 * There `os.totalmem()` still names the whole computer, and the kernel ends akou at the limit.
 */

import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { posix } from "node:path";

interface Machine {
  total?: number;
  platform?: string;
  read?: (path: string) => string;
}

export const memoryGb = (o: Machine = {}): number => machineMemory(o).memoryGb;

/** The same, and whether it is a limit someone set (exact) or the memory fitted (a little less). */
export function machineMemory(o: Machine = {}): { memoryGb: number; memoryLimited: boolean } {
  const total = o.total ?? totalmem();
  const read = o.read ?? ((path: string) => readFileSync(path, "utf8"));
  const limits =
    (o.platform ?? process.platform) === "linux"
      ? cgroupFiles(read).map((f) => bytes(read, f))
      : [];
  const least = Math.min(total, ...limits);
  return { memoryGb: least / 1024 ** 3, memoryLimited: least < total };
}

/** The limit in `path`; none when it is not there or says `max`. */
function bytes(read: (path: string) => string, path: string): number {
  try {
    return Number.parseInt(read(path), 10) || Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * The files that may hold a limit: the process's own group and each one above it, v2 or v1. Not
 * found: a limit in a group mounted elsewhere than its path says, which only `mountinfo` tells.
 */
function cgroupFiles(read: (path: string) => string): string[] {
  let groups: string[];
  try {
    groups = read("/proc/self/cgroup").split("\n");
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const g of groups) {
    const [, controllers = "", path = ""] = /^\d+:([^:]*):(\/.*)$/.exec(g) ?? [];
    const v1 = controllers.split(",").includes("memory");
    if (!path || (controllers !== "" && !v1)) continue;
    const root = v1 ? "/sys/fs/cgroup/memory" : "/sys/fs/cgroup";
    const file = v1 ? "memory.limit_in_bytes" : "memory.max";
    for (let at = path; ; at = posix.dirname(at)) {
      out.push(posix.join(root, at, file));
      if (at === "/") break;
    }
  }
  return out;
}
