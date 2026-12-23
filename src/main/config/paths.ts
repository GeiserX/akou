/**
 * Where akou's own files are. Apart from the settings (`schema.ts`), which bring in every engine's
 * catalog: each `akou` command needs the folder, and few need a setting.
 */

import { homedir } from "node:os";
import { join } from "node:path";

/** `~/.config/akou` on macOS and Linux, `%APPDATA%\akou` on Windows. */
export function defaultConfigDir(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  home: string = homedir(),
): string {
  if (platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "akou");
  return join(home, ".config", "akou");
}

/** Where akou keeps its own files. `AKOU_HOME` moves all of them, for tests. */
export interface Paths {
  home: string;
  configDir: string;
  configFile: string;
}

export function resolvePaths(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Paths {
  const akouHome = env.AKOU_HOME;
  const h = akouHome ?? homedir();
  // With AKOU_HOME the config folder is inside it on every OS, never in %APPDATA%.
  const configDir = akouHome
    ? join(akouHome, ".config", "akou")
    : defaultConfigDir(env, platform, h);
  return { home: h, configDir, configFile: join(configDir, "config.json") };
}
