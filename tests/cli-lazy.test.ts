/**
 * `akou COMMAND` loads that command's module and no other (src/main/cli/cli.ts `COMMAND_MODULES`):
 * loading them all took longer than most commands run.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { COMMAND_MODULES } from "../src/main/cli/cli.ts";
import { COMMANDS } from "../src/main/cli/registry.ts";

// Each probe starts a Bun of its own; a loaded runner passes bun's 5 s default.
setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");

/** The command modules a fresh process has loaded after running `argv`. */
async function loadedBy(argv: string[]): Promise<string[]> {
  const code = `
    const { runCli } = await import("./src/main/cli/cli.ts");
    const io = { env: { AKOU_HOME: "/nonexistent" }, out() {}, err() {}, write() {}, tty: false };
    await runCli(${JSON.stringify(argv)}, io, { launch: null });
    const files = Object.keys(require.cache).map((k) => k.replaceAll("\\\\", "/"));
    console.log(JSON.stringify(files.filter((k) => /src\\/main\\/(cli\\/(commands|registry)|config|asr|llm|mcp|query)/.test(k))
      .map((k) => k.slice(k.indexOf("src/main/")))));`;
  const p = Bun.spawn([process.execPath, "-e", code], { cwd: ROOT, stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  if ((await p.exited) !== 0) throw new Error(err);
  return JSON.parse(out) as string[];
}

describe("each command's module loads when that command runs", () => {
  test("the table names every command once, in the registry's order, and loads it", async () => {
    expect(COMMAND_MODULES.flatMap((m) => m.names)).toEqual(COMMANDS.map((c) => c.name));
    for (const m of COMMAND_MODULES) {
      const loaded = [await m.load()].flat();
      expect(loaded.map((c) => c.name)).toEqual([...m.names]);
      // The same command, not a copy: help and the run can never differ.
      for (const c of loaded) expect(COMMANDS).toContain(c);
    }
  });

  test("`--version` loads no command; `note` loads its own and not the engines'", async () => {
    const [version, note, help] = await Promise.all([
      loadedBy(["--version"]),
      loadedBy(["note", "--help"]),
      loadedBy(["help"]),
    ]);
    const commands = (l: string[]) => l.filter((f) => /cli\/(commands|registry)/.test(f));
    expect(commands(version)).toEqual([]);
    expect(commands(note)).toContain("src/main/cli/commands/notes.ts");
    for (const other of ["setup", "doctor", "server", "skill", "follow", "serve"])
      expect(note).not.toContain(`src/main/cli/commands/${other}.ts`);
    expect(note).not.toContain("src/main/llm/harness.ts");
    // The client needs the folder akou keeps its files in, not every setting and engine.
    expect(version).toEqual(["src/main/config/paths.ts"]);
    // Positive control: the list `akou help` prints needs them all, and the probe sees them.
    expect(help).toContain("src/main/cli/commands/setup.ts");
    expect(help).toContain("src/main/llm/harness.ts");
  });
});
