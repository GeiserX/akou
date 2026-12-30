/**
 * The app's entry inside ElectroBun (`build.bun.entrypoint` in `electrobun.config.ts`): the same
 * app as `src/main/index.ts`, plus the desktop shell (window, tray, hotkey, login item).
 *
 * - Started normally, it opens the window. Started by the login item (`AKOU_HEADLESS=1`), it has
 *   the tray and the hotkey and no window until one is asked for.
 * - A second launch finds the first through the single-instance lock, asks it to show its window
 *   over the local API (`POST /v1/window`, with the token file), and exits.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TOKEN_FILE } from "../api/guard.ts";
import { BUNDLE_ID } from "../app-info.ts";
import { systemActivity } from "../app-nap.ts";
import { loadConfig } from "../config/schema.ts";
import { systemSecrets } from "../config/secrets.ts";
import { type AkouApp, AlreadyRunningError, startApp } from "../index.ts";
import { installTrust } from "../tls-trust.ts";
import { Bridge } from "./bridge.ts";
import { waylandSession } from "./hotkey.ts";
import { BUNDLED_CLI, installCli, nodeOps } from "./install-cli.ts";
import { loginProgram, setLoginItem } from "./login-item.ts";
import { electrobunUi } from "./native.ts";
import { appForShell, Shell } from "./shell.ts";
import { reportStartFailure } from "./start-failure.ts";
import { fileState } from "./state.ts";
import { watchPortal } from "./theme.ts";

installTrust();
const ui = electrobunUi();
let shell: Shell | null = null;

async function ensureShell(app: AkouApp): Promise<Shell> {
  if (shell) return shell;
  const s = new Shell(appForShell(app), new Bridge(app), ui, {
    platform: process.platform,
    wayland: waylandSession(process.platform, process.env),
    setLoginItem: (enabled) =>
      setLoginItem(enabled, {
        platform: process.platform,
        home: homedir(),
        // The launcher, not the bundled Bun `process.execPath` names (G1).
        program: loginProgram(process.execPath),
      }),
    ...(process.platform === "linux" ? { watchScheme: watchPortal } : {}),
    onLog: (level, msg) => app.logLine(level, `window: ${msg}`),
    state: fileState(loadConfig(process.env).paths.configDir),
    installCli: () => installCli(BUNDLED_CLI, nodeOps),
  });
  shell = s;
  await s.start();
  return s;
}

try {
  const app = await startApp({
    // The API key lives in the Keychain on macOS, never in the config file.
    secrets: systemSecrets(),
    // `app.log` and the watchdog (DK-M8): LaunchServices reads nothing this process prints.
    supervise: true,
    // macOS naps apps, not commands: the plain entry, a server and a test ask for nothing.
    activity: systemActivity(),
    excludeResponsible:
      process.platform === "darwin"
        ? BUNDLE_ID
        : process.platform === "win32"
          ? String(process.pid)
          : undefined,
    window: async (a) => {
      const s = await ensureShell(a);
      s.show();
      return s;
    },
  });
  // Headless (the login item): the tray and the hotkey still, and no window until asked.
  const desktop = await ensureShell(app);
  // The window and the tray are up: the recognizer a call runs loads now, off this thread.
  app.warmAtStart();
  await app.closed;
  desktop.exit();
} catch (err) {
  if (err instanceof AlreadyRunningError && err.runtime?.port) {
    const dir = loadConfig(process.env).paths.configDir;
    try {
      const token = readFileSync(join(dir, TOKEN_FILE), "utf8").trim();
      await fetch(`http://127.0.0.1:${err.runtime.port}/v1/window`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
      });
    } catch {}
    ui.quit();
  } else {
    // The shell may be up already, and watching the desktop.
    await (shell as Shell | null)?.close();
    console.error(`akou: cannot start: ${(err as Error).message}`);
    // Nobody reads this process's stderr: the reason goes to app.log and a notification.
    reportStartFailure(err, {
      configDir: () => loadConfig(process.env).paths.configDir,
      notify: (n) => ui.showNotification(n),
    });
    ui.quit();
  }
}
