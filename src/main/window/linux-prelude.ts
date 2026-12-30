/**
 * Runs first in the Linux package's `main.js`, before ElectroBun starts GTK on this same thread
 * (`addPrelude` in scripts/package-linux.ts). See `linux-display.ts`.
 */

import { startDisplay } from "./linux-display.ts";

startDisplay(process.env);
