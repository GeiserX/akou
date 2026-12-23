/**
 * Every command, in the order `akou help` lists them. This loads every command's module, so only
 * what needs them all imports it: the command list of `akou help`, the generated reference and the
 * tests. `cli.ts` runs a command through `COMMAND_MODULES`, which loads that command's module alone.
 */

import { callCommands } from "./commands/calls.ts";
import { dictateCommand, dictationsCommand } from "./commands/dictate.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { followCommands } from "./commands/follow.ts";
import { handoffCommands } from "./commands/handoff.ts";
import { jobsCommand } from "./commands/jobs.ts";
import { mcpCommand } from "./commands/mcp.ts";
import { noteCommands } from "./commands/notes.ts";
import { serveCommand } from "./commands/serve.ts";
import { serverCommands } from "./commands/server.ts";
import { setupCommands } from "./commands/setup.ts";
import { skillCommand } from "./commands/skill.ts";
import { transcribeCommand } from "./commands/transcribe.ts";
import { vocab } from "./commands/vocab.ts";
import { voicesCommand } from "./commands/voices.ts";
import { waitCommand } from "./commands/wait.ts";
import { watch } from "./commands/watch.ts";
import type { Command } from "./context.ts";

export const COMMANDS: readonly Command[] = [
  ...callCommands,
  ...followCommands,
  waitCommand,
  watch,
  ...noteCommands,
  voicesCommand,
  ...handoffCommands,
  jobsCommand,
  vocab,
  doctorCommand,
  ...setupCommands,
  ...serverCommands,
  transcribeCommand,
  dictateCommand,
  dictationsCommand,
  skillCommand,
  mcpCommand,
  serveCommand,
];
