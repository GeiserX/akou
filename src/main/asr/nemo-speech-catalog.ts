/**
 * The pinned files of the experimental GPU live engine: NVIDIA's NeMo-Speech.cpp, which runs a
 * streaming Nemotron on Metal, and Nemotron 3.5's weights as its Q8_0 GGUF. Every file is pinned by
 * SHA-256 and size, and both entries are `onDemand`: nothing here is part of any default download.
 * Like llama-catalog.ts this file imports only types.
 *
 * The program: release v0.4.0 (published 2026-12-24), the macOS arm64 build with Metal. Not v0.3.1:
 * there, a WebSocket whose frames queue up behind a busy server can be dropped without a close
 * frame (its pull request 73), and a live call is exactly such a socket.
 *
 * The weights: the file and revision the release's own `models/index.json` names. The repository's
 * newest revision holds a later conversion under the same name with other bytes, which no release's
 * index lists, so the URL names the revision.
 *
 * How the program may run on macOS (checked 2026-12-24 on the unpacked archive): the program is a
 * separate arm64 Mach-O for macOS 13.3 and newer with an ad-hoc signature that verifies strictly.
 * akou writes the archive itself, so it carries no `com.apple.quarantine`, and Gatekeeper, which
 * looks only at quarantined files, never asks about it. It is started as a process of its own, as
 * llama-server is: loading its libraries into akou's process would need akou to give up the
 * hardened runtime's library validation.
 */

import { join } from "node:path";
import { MODEL_TEXT } from "./model-text.ts";
import type { CatalogEntry } from "./models.ts";
import type { LiveGpuSpec } from "./nemo-speech.ts";

/** The NeMo-Speech.cpp release the program comes from. */
export const NEMO_SPEECH_RELEASE = "v0.4.0";
/** The program's file name in the archive. */
export const NEMO_SPEECH_NAME = "nemo-speech";
/** The one platform with a build here: Metal exists only on a Mac, and akou's Macs are arm64. */
export const NEMO_SPEECH_PLATFORM = "darwin-arm64";

/** The catalog id of the program. */
export const NEMO_SPEECH_BUILD = `nemo-speech-${NEMO_SPEECH_RELEASE}-${NEMO_SPEECH_PLATFORM}-metal`;
/** The catalog id of the weights. */
export const NEMOTRON_GGUF = "nemotron-3.5-gguf";
export const NEMOTRON_GGUF_FILE = "nemotron-3.5-asr-streaming-0.6b.q8_0.gguf";

const HF_NEMOTRON_GGUF =
  "https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b/resolve/1c8deaecc64b91f034d73e08dd8b64625eb3395d";

/** `languages` comes from models.ts, which imports this file. */
export const nemoSpeechCatalog = (languages: readonly string[]): readonly CatalogEntry[] => [
  {
    id: NEMOTRON_GGUF,
    ...MODEL_TEXT[NEMOTRON_GGUF],
    job: "live recognition on the GPU of an Apple silicon Mac, 35 languages, every chunk size in one file (experimental)",
    licence: "OpenMDW-1.1",
    source: "https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b",
    serves: ["live"],
    runtime: "nemo-speech",
    platforms: [NEMO_SPEECH_PLATFORM],
    accelerators: ["metal"],
    languages,
    onDemand: true,
    files: [
      {
        // Size and digest from the release's models/index.json; Hugging Face lists the same LFS
        // digest for the file at this revision. Read 2026-12-24.
        name: NEMOTRON_GGUF_FILE,
        url: `${HF_NEMOTRON_GGUF}/${NEMOTRON_GGUF_FILE}`,
        sha256: "a5c435f294eea8f88ce68dd27b8c3bfea7f777cb2fbba04fcd30eaa555f429ae",
        size: 741548352,
      },
    ],
  },
  {
    id: NEMO_SPEECH_BUILD,
    job: `NeMo-Speech.cpp ${NEMO_SPEECH_RELEASE} for ${NEMO_SPEECH_PLATFORM} on metal, which runs Nemotron 3.5 on the GPU`,
    licence: "Apache-2.0",
    source: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/tag/${NEMO_SPEECH_RELEASE}`,
    serves: ["runtime"],
    runtime: "nemo-speech",
    platforms: [NEMO_SPEECH_PLATFORM],
    accelerators: ["metal"],
    languages: "any",
    onDemand: true,
    files: [
      {
        // Size and digest from the release's asset list (GitHub API `digest`), and from the
        // downloaded file itself. Read 2026-12-24.
        name: "nemo-speech-0.4.0-macos-aarch64-metal.tar.gz",
        url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/${NEMO_SPEECH_RELEASE}/nemo-speech-0.4.0-macos-aarch64-metal.tar.gz`,
        sha256: "0062fde374788ef9dd723154d8f07c4e208520678e8273adaf562d4682887a09",
        size: 7201714,
      },
    ],
  },
];

/**
 * What the live Worker needs for the GPU engine (`asr.live.gpu`), or undefined where it does not
 * run: switched off, server mode, or a machine that is no Apple silicon Mac.
 */
export function liveGpuSpec(o: {
  on: boolean;
  platform: string;
  server: boolean;
  modelsDir: string;
}): LiveGpuSpec | undefined {
  if (!o.on || o.server || o.platform !== NEMO_SPEECH_PLATFORM) return undefined;
  const dir = join(o.modelsDir, NEMO_SPEECH_BUILD);
  const build = nemoSpeechCatalog([]).find((m) => m.id === NEMO_SPEECH_BUILD);
  return {
    model: join(o.modelsDir, NEMOTRON_GGUF, NEMOTRON_GGUF_FILE),
    build: {
      dir,
      archives: (build?.files ?? []).map((f) => join(dir, f.name)),
      platform: o.platform,
    },
  };
}
