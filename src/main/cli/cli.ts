#!/usr/bin/env bun
/**
 * The `akou` command line (docs/DESIGN.md section 6.1): every command is a thin client of the
 * app's local API (`client.ts`), except the few that touch only akou's own folders (`token`,
 * `models`, `skill`, `doctor`). Human output by default, the API's JSON with `--json`, and the
 * design's exit codes:
 *
 *   0 ok · 3 nothing live · 64 usage · 65 a vocabulary term fails validation · 69 unavailable
 *   (app, model, provider, or not built yet) · 70 software · 75 already recording · 77 permission
 *   · 78 the settings refuse it (`akou serve`) · 124 `akou wait` timed out
 *
 * If the app is not running, a command that needs it launches it headless and waits up to 3 s.
 *
 * This is the one file that reads `process.argv`: the arguments are the CLI's interface. The app
 * never reads them (TRAPS "Command-line arguments dropped by the launcher"); it takes headless mode
 * from `AKOU_HEADLESS`, which is what this CLI sets when it launches it.
 */

import { APP_VERSION } from "../app-info.ts";
import type { ModelSpecEntry } from "../asr/models.ts";
import { installTrust } from "../tls-trust.ts";
import { parseArgs, SecretFlagError, UsageError } from "./args.ts";
import { ApiClient, EXIT, isCompiled, TargetError, Unreachable } from "./client.ts";
import type { Command, Ctx, GrantChecker, Io, Keys } from "./context.ts";
import { commandHelp } from "./help.ts";
import { execve, largeCacheReexec } from "./large-cache.ts";

/**
 * The module of each command, loaded when that command runs: loading them all costs more than most
 * commands do. Each path is a string literal, so `bun build --compile` puts every command into the
 * one binary. `tests/cli-lazy.test.ts` holds this to `registry.ts`, names and order.
 */
export const COMMAND_MODULES: readonly {
  names: readonly string[];
  load(): Promise<Command | readonly Command[]>;
}[] = [
  {
    names: [
      "start",
      "stop",
      "pause",
      "resume",
      "mute",
      "unmute",
      "restart",
      "status",
      "open",
      "calls",
      "workspaces",
      "workspace",
      "show",
      "finalize",
      "enhance",
      "templates",
      "quit",
    ],
    load: async () => (await import("./commands/calls.ts")).callCommands,
  },
  {
    names: ["tail", "events", "context", "ask", "answer", "presets", "search"],
    load: async () => (await import("./commands/follow.ts")).followCommands,
  },
  { names: ["wait"], load: async () => (await import("./commands/wait.ts")).waitCommand },
  { names: ["watch"], load: async () => (await import("./commands/watch.ts")).watch },
  {
    names: ["name", "note", "remember"],
    load: async () => (await import("./commands/notes.ts")).noteCommands,
  },
  { names: ["voices"], load: async () => (await import("./commands/voices.ts")).voicesCommand },
  {
    names: ["export", "hooks", "import"],
    load: async () => (await import("./commands/handoff.ts")).handoffCommands,
  },
  { names: ["jobs"], load: async () => (await import("./commands/jobs.ts")).jobsCommand },
  { names: ["vocab"], load: async () => (await import("./commands/vocab.ts")).vocab },
  { names: ["doctor"], load: async () => (await import("./commands/doctor.ts")).doctorCommand },
  {
    names: ["config", "token", "models", "share", "devices", "apps", "self-update"],
    load: async () => (await import("./commands/setup.ts")).setupCommands,
  },
  {
    names: ["keys", "admin"],
    load: async () => (await import("./commands/server.ts")).serverCommands,
  },
  {
    names: ["transcribe"],
    load: async () => (await import("./commands/transcribe.ts")).transcribeCommand,
  },
  { names: ["dictate"], load: async () => (await import("./commands/dictate.ts")).dictateCommand },
  {
    names: ["dictations"],
    load: async () => (await import("./commands/dictate.ts")).dictationsCommand,
  },
  { names: ["skill"], load: async () => (await import("./commands/skill.ts")).skillCommand },
  { names: ["mcp"], load: async () => (await import("./commands/mcp.ts")).mcpCommand },
  { names: ["serve"], load: async () => (await import("./commands/serve.ts")).serveCommand },
];

/** The command named `name`, its module loaded now, or undefined when there is none. */
async function commandNamed(name: string | undefined): Promise<Command | undefined> {
  const m = COMMAND_MODULES.find((x) => name !== undefined && x.names.includes(name));
  if (!m) return undefined;
  const loaded = await m.load();
  return [loaded].flat().find((c) => c.name === name);
}

async function help(): Promise<string> {
  const { COMMANDS } = await import("./registry.ts");
  const w = Math.max(...COMMANDS.map((c) => c.name.length));
  return [
    `akou ${APP_VERSION}: record calls locally and question them live`,
    "",
    "Usage: akou COMMAND [options] [--json]",
    "",
    ...COMMANDS.map((c) => `  ${c.name.padEnd(w)}  ${c.summary}`),
    "",
    "`akou help COMMAND` shows a command's options. Exit codes: 0 ok, 3 no call to act on,",
    "64 usage, 65 bad vocabulary term, 69 unavailable, 70 software, 75 already recording,",
    "77 permission, 78 settings refuse it (`akou serve`, `akou dictate start`), 124 timed out",
    "(`akou wait`), 130 interrupted by Ctrl-C.",
  ].join("\n");
}

/** Colour on a terminal only, and only when `NO_COLOR` is unset or empty and `TERM` is not dumb. */
export function colorOn(io: Pick<Io, "tty" | "env">): boolean {
  return io.tty === true && (io.env.NO_COLOR ?? "") === "" && io.env.TERM !== "dumb";
}

export interface CliOptions {
  /** The launch command for a cold app (tests pin it); null never launches. */
  launch?: readonly string[] | null;
  launchBudgetMs?: number;
  /** How long the app has to answer before it counts as hung (DK-M8); tests shorten it. */
  answerMs?: number;
  models?: readonly ModelSpecEntry[];
  skillSource?: string;
  self?: readonly string[];
  version?: string;
  grants?: GrantChecker;
}

/** Runs one command. Returns the exit code; never calls `process.exit`. */
export async function runCli(argv: readonly string[], io: Io, o: CliOptions = {}): Promise<number> {
  const [name, ...rest] = argv;
  if (name === "help" && rest.length > 0) {
    // `akou help tail` is `akou tail --help`, byte for byte.
    const cmd = await commandNamed(rest[0]);
    if (!cmd || rest.length > 1) {
      io.err(`akou: unknown command "${rest.join(" ")}"; \`akou help\` lists them`);
      return EXIT.usage;
    }
    io.out(commandHelp(cmd));
    return EXIT.ok;
  }
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    io.out(await help());
    return name === undefined ? EXIT.usage : EXIT.ok;
  }
  if (name === "--version" || name === "-v" || name === "version") {
    io.out(o.version ?? APP_VERSION);
    return EXIT.ok;
  }
  // With --json a usage error is JSON on stdout too, even one found before the flags are parsed
  // (docs/ux/CLI.md rule 2); a `--json` after `--` is a word, not the flag.
  const end = rest.indexOf("--");
  const wantsJson = (end < 0 ? rest : rest.slice(0, end)).includes("--json");
  const usageError = (text: string, message: string): number => {
    if (wantsJson) io.out(JSON.stringify({ error: "usage", message }));
    io.err(text);
    return EXIT.usage;
  };
  const cmd = await commandNamed(name);
  if (!cmd) {
    return usageError(
      `akou: unknown command "${name}"; \`akou help\` lists them`,
      `unknown command "${name}"`,
    );
  }
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(rest, cmd.flags ?? {});
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    if (err instanceof SecretFlagError) {
      const again = ["akou", name, ...err.rest].join(" ");
      return usageError(
        `akou ${name}: ${err.message}\ntry: AKOU_API_KEY_FILE=/path/to/key ${again}`,
        err.message,
      );
    }
    return usageError(`akou ${name}: ${err.message}\nusage: ${cmd.usage}`, err.message);
  }
  if (parsed.flags.help === true) {
    io.out(commandHelp(cmd));
    return EXIT.ok;
  }
  const json = parsed.flags.json === true;
  const ctx: Ctx = {
    io,
    json,
    client: new ApiClient({
      env: io.env,
      client: "cli",
      launch: o.launch,
      launchBudgetMs: o.launchBudgetMs,
      restart: parsed.flags.restart === true,
      note: (line) => io.err(`akou: ${line}`),
      answerMs: o.answerMs,
    }),
    models: o.models,
    skillSource: o.skillSource,
    self: o.self,
    version: o.version ?? APP_VERSION,
    color: !json && colorOn(io),
    grants: o.grants,
    run: (args, sub) => runCli(args, sub, o),
  };
  try {
    return await cmd.run(ctx, parsed);
  } catch (err) {
    if (err instanceof UsageError) {
      return usageError(`akou ${name}: ${err.message}\nusage: ${cmd.usage}`, err.message);
    }
    if (err instanceof TargetError) {
      if (json) io.out(JSON.stringify({ error: "target", message: err.message }));
      else io.err(`akou: ${err.message}`);
      return err.exit;
    }
    if (err instanceof Unreachable) {
      if (json) io.out(JSON.stringify({ error: "unavailable", message: err.message }));
      else io.err(`akou: ${err.message}`);
      return EXIT.unavailable;
    }
    // Ctrl-C ended the command, not akou: the aborted request is no failure (CLI-21).
    if (io.signal?.aborted) return EXIT.interrupted;
    const msg = (err as Error).message ?? String(err);
    if (json) io.out(JSON.stringify({ error: "software", message: msg }));
    else io.err(`akou: ${msg}`);
    return EXIT.software;
  }
}

/** The terminal's keyboard in raw mode, for `akou watch`. */
function stdinKeys(): Keys {
  let closed = false;
  let wake: (() => void) | null = null;
  return {
    columns: () => process.stdout.columns || 80,
    close: () => {
      if (closed) return;
      closed = true;
      process.stdin.setRawMode(false);
      process.stdin.pause();
      wake?.();
    },
    read: async function* () {
      process.stdin.setRawMode(true);
      process.stdin.setEncoding("utf8");
      process.stdin.resume();
      const queue: string[] = [];
      const onData = (d: string) => {
        queue.push(d);
        wake?.();
      };
      process.stdin.on("data", onData);
      try {
        while (!closed) {
          const next = queue.shift();
          if (next !== undefined) {
            yield next;
            continue;
          }
          await new Promise<void>((r) => {
            wake = r;
          });
          wake = null;
        }
      } finally {
        process.stdin.off("data", onData);
      }
    },
  };
}

if (import.meta.main) {
  // A macOS server started without MallocLargeCache=0 starts itself again with it, before it
  // opens anything (`large-cache.ts`). Should that fail, it runs on as it is.
  const again = largeCacheReexec({
    platform: process.platform,
    env: process.env,
    argv: process.argv,
    execArgv: process.execArgv,
    execPath: process.execPath,
    compiled: isCompiled(),
  });
  if (again) execve(again.path, again.args, again.env);
  installTrust();
  // A reader that closed stdout (`akou events -f | head -3`) has what it wanted: stop, exit 0.
  process.stdout.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EPIPE") process.exit(EXIT.ok);
  });
  const ac = new AbortController();
  process.on("SIGINT", () => {
    if (ac.signal.aborted) process.exit(130);
    ac.abort();
  });
  const code = await runCli(process.argv.slice(2), {
    env: process.env,
    out: (t) => process.stdout.write(`${t}\n`),
    err: (t) => process.stderr.write(`${t}\n`),
    write: (t) => process.stdout.write(t),
    signal: ac.signal,
    tty: process.stdout.isTTY === true,
    readStdin: () => Bun.stdin.text(),
    stdinIsTTY: process.stdin.isTTY === true,
    keys: process.stdin.isTTY ? stdinKeys() : undefined,
  });
  // A pipe holds about 64 KiB, and `process.exit` drops whatever is still queued for a slow reader
  // (`akou show | (sleep 1; jq)`). Bun calls an empty write back at once, so only `end` waits until
  // everything before it is written (TRAPS akou-3vx.1).
  const drained = (s: NodeJS.WriteStream) => new Promise<void>((r) => s.end(() => r()));
  await Promise.all([drained(process.stdout), drained(process.stderr)]);
  process.exit(code);
}
