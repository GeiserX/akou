/**
 * Runs first in the Linux package's `main.js`, before ElectroBun starts GTK on this same thread
 * (`addPrelude` in scripts/package-linux.ts). See `linux-display.ts`.
 */

import { gtkBackends, startGtk } from "./linux-display.ts";

const backends = gtkBackends(process.env);
if (backends) {
  try {
    if (!startGtk(backends)) console.error(`akou: GTK did not start on ${backends}; using X11`);
  } catch (err) {
    console.error(`akou: GTK did not start on ${backends}; using X11 (${err})`);
  }
}
