/** Reading the recognizer's test clips, for the scripts that decode one (models-smoke, G2). */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASR_RATE } from "../src/main/asr/engine.ts";
import { downloadFile } from "../src/main/asr/models.ts";

/** "Ask not what your country can do for you, …", in a models folder; downloaded when absent. */
export async function downloadClip(dir: string): Promise<string> {
  const wav = join(dir, "smoke", "en.wav");
  await downloadFile(
    "smoke",
    {
      name: "en.wav",
      url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3/resolve/1a468a35cbba69418f126de829e75261dea4a4e4/test_wavs/en.wav",
      sha256: "148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6",
      size: 184608,
    },
    wav,
    // The download guard is off only here: `env` replaces the process environment, which has CI set.
    { env: {} },
  );
  return wav;
}

/** A 16-bit mono WAV as 32-bit floats at the recognizer's 16 kHz (linear resampling). */
export function readClip(path: string): Float32Array {
  const b = readFileSync(path);
  const rate = b.readUInt32LE(24);
  let at = 12;
  while (b.toString("ascii", at, at + 4) !== "data") at += 8 + b.readUInt32LE(at + 4);
  const n = b.readUInt32LE(at + 4) / 2;
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = b.readInt16LE(at + 8 + 2 * i) / 32768;
  const out = new Float32Array(Math.floor((n * ASR_RATE) / rate));
  for (let i = 0; i < out.length; i++) {
    const x = (i * rate) / ASR_RATE;
    const j = Math.floor(x);
    out[i] = (pcm[j] ?? 0) + ((pcm[j + 1] ?? pcm[j] ?? 0) - (pcm[j] ?? 0)) * (x - j);
  }
  return out;
}
