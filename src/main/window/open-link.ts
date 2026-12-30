/**
 * Opens a link in the user's browser, and on Linux the config file in the user's editor.
 *
 * On Linux ElectroBun opens it from inside its own process, whose `GDK_BACKEND` names the display
 * akou's window is on (docs/TRAPS.md DK-W1). A browser started that way would open on the same one.
 * So akou starts `xdg-open` itself, or `gio open` where that is missing, with the environment the
 * user started akou with. With neither there, or when both fail, the answer is false.
 */

/** An opener still running after this has opened the link: some live as long as the browser does. */
export const OPENER_MS = 2000;

export function openLink(
  url: string,
  o: {
    platform: string;
    /** Starts a program, and gives its exit code when it ends; throws when it is not there. */
    start: (cmd: string[]) => Promise<number>;
    native: (url: string) => boolean;
    waitMs?: number;
  },
): boolean | Promise<boolean> {
  return o.platform === "linux" ? openOnLinux(url, o.start, o.waitMs ?? OPENER_MS) : o.native(url);
}

async function openOnLinux(
  url: string,
  start: (cmd: string[]) => Promise<number>,
  waitMs: number,
): Promise<boolean> {
  for (const cmd of [
    ["xdg-open", url],
    ["gio", "open", url],
  ]) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const running = new Promise<number>((done) => {
        // clock: how long an opener has to say that it failed.
        timer = setTimeout(done, waitMs, 0);
      });
      if ((await Promise.race([start(cmd), running])) === 0) return true;
    } catch {
      // Not installed: the next one.
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

/** Starts `cmd` with the user's environment, less the connection GTK has used up in this process. */
export function startOpener(cmd: string[], env = process.env): Promise<number> {
  const p = Bun.spawn(cmd, {
    env: { ...env, WAYLAND_SOCKET: undefined },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  p.unref();
  return p.exited;
}
