/**
 * Downloads what the check of the Linux packages needs into a folder, on the machine that then
 * mounts it into each distribution's container: the models a call uses and the smoke clip.
 *
 *   bun scripts/linux/models.ts <folder>
 */

import {
  downloadModels,
  hostPlatform,
  MODELS,
  modelsFor,
  RECOGNIZER,
} from "../../src/main/asr/models.ts";
import { downloadClip } from "../clip.ts";

const dir = process.argv[2];
if (!dir) throw new Error("usage: bun scripts/linux/models.ts <folder>");
// `env` replaces the process environment, whose CI variable forbids downloads.
const need = modelsFor({ "asr.diarizer": "embeddings" }, hostPlatform(), MODELS, [RECOGNIZER]);
await downloadModels(
  dir,
  need.map((m) => m.id),
  { env: {} },
);
console.log(await downloadClip(dir));
