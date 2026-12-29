/**
 * Runs first in the Linux package's `main.js`, before ElectroBun starts GTK on this same thread
 * (`addPrelude` in scripts/package-linux.ts). See `linux-display.ts`.
 */

import { opensOnWayland, startGtkOnWayland } from "./linux-display.ts";

if (opensOnWayland(process.env)) {
  try {
    if (!startGtkOnWayland()) console.error("akou: GTK did not start on Wayland; using X11");
  } catch (err) {
    console.error(`akou: GTK did not start on Wayland; using X11 (${err})`);
  }
}
