/**
 * Opens a link in the user's browser.
 *
 * On Linux ElectroBun opens it from inside its own process, whose `GDK_BACKEND` names the display
 * akou's window is on (docs/TRAPS.md DK-W1). A browser started that way would open on the same one.
 * So akou starts `xdg-open` itself, or `gio open` where that is missing, with the environment the
 * user started akou with. With neither there, nothing opens and the answer is false.
 */
export function openLink(
  url: string,
  o: {
    platform: string;
    /** Starts a program and does not wait for it; throws when it is not there. */
    start: (cmd: string[]) => void;
    native: (url: string) => boolean;
  },
): boolean {
  if (o.platform === "linux") {
    for (const cmd of [
      ["xdg-open", url],
      ["gio", "open", url],
    ])
      try {
        o.start(cmd);
        return true;
      } catch {
        // Not installed: the next one.
      }
    return false;
  }
  return o.native(url);
}
