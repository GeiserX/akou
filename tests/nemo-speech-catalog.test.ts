/**
 * The pinned files of the experimental GPU live engine (nemo-speech-catalog.ts): what they are,
 * that a file with other bytes is refused, and that no machine downloads them by default. Nothing
 * here touches the network: the downloader reads from a loopback server.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  type CatalogEntry,
  ChecksumError,
  catalogProblems,
  downloadModels,
  MODELS,
  modelFile,
  modelsFor,
  PLATFORMS,
} from "../src/main/asr/models.ts";
import {
  NEMO_SPEECH_BUILD,
  NEMO_SPEECH_RELEASE,
  NEMOTRON_GGUF,
  NEMOTRON_GGUF_FILE,
} from "../src/main/asr/nemo-speech-catalog.ts";
import { tempDir } from "./helpers.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const entry = (id: string) => MODELS.find((m) => m.id === id) as CatalogEntry;

/** The entry as pinned, its files served from a loopback server that answers `size` zero bytes. */
function served(id: string, size: (pinned: number) => number): CatalogEntry {
  const m = entry(id);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(new Uint8Array(size(m.files[0]?.size as number))),
  });
  cleanups.push(() => server.stop(true));
  return {
    ...m,
    files: m.files.map((f) => ({ ...f, url: `http://127.0.0.1:${server.port}/${f.name}` })),
  };
}

function dir(): string {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
}

describe("the GPU live engine's files", () => {
  test("the program and the weights are pinned to a release and a revision, for a Mac's Metal only", () => {
    const build = entry(NEMO_SPEECH_BUILD);
    const gguf = entry(NEMOTRON_GGUF);
    expect(build.files).toEqual([
      {
        name: "nemo-speech-0.4.0-macos-aarch64-metal.tar.gz",
        url: `https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/${NEMO_SPEECH_RELEASE}/nemo-speech-0.4.0-macos-aarch64-metal.tar.gz`,
        sha256: "0062fde374788ef9dd723154d8f07c4e208520678e8273adaf562d4682887a09",
        size: 7201714,
      },
    ]);
    expect(gguf.files).toEqual([
      {
        name: NEMOTRON_GGUF_FILE,
        url: expect.stringMatching(/\/resolve\/[0-9a-f]{40}\/[^/]+\.gguf$/),
        sha256: "a5c435f294eea8f88ce68dd27b8c3bfea7f777cb2fbba04fcd30eaa555f429ae",
        size: 741548352,
      },
    ]);
    expect([build.licence, gguf.licence]).toEqual(["Apache-2.0", "OpenMDW-1.1"]);
    for (const m of [build, gguf]) {
      expect(m.platforms).toEqual(["darwin-arm64"]);
      expect(m.accelerators).toEqual(["metal"]);
      expect(m.runtime).toBe("nemo-speech");
    }
    expect(catalogProblems(MODELS)).toEqual([]);
  });

  test("a program of the right size whose SHA-256 is wrong is refused, and nothing is kept", async () => {
    const m = served(NEMO_SPEECH_BUILD, (n) => n);
    const d = dir();
    const err = await downloadModels(d, [m.id], { registry: [m] }).catch((e) => e);
    expect(err).toBeInstanceOf(ChecksumError);
    expect(String(err.message)).toContain("does not match the pinned");
    const path = modelFile(d, m.id, m.files[0]?.name as string);
    expect([existsSync(path), existsSync(`${path}.part`)]).toEqual([false, false]);
  });

  test("weights cut short are refused, and nothing is kept", async () => {
    const m = served(NEMOTRON_GGUF, () => 1000);
    const d = dir();
    const err = await downloadModels(d, [m.id], { registry: [m] }).catch((e) => e);
    expect(err).toBeInstanceOf(ChecksumError);
    const path = modelFile(d, m.id, NEMOTRON_GGUF_FILE);
    expect([existsSync(path), existsSync(`${path}.part`)]).toEqual([false, false]);
  });

  test("no platform's default download has them, whatever the diarizer", () => {
    const has = (registry: readonly CatalogEntry[]) =>
      PLATFORMS.flatMap((p) =>
        ["nemotron", "embeddings"].flatMap((d) => modelsFor({ "asr.diarizer": d }, p, registry)),
      ).filter((m) => (m as CatalogEntry).runtime === "nemo-speech").length;
    expect(has(MODELS)).toBe(0);
    // Positive control: without the flag they would be.
    expect(has(MODELS.map((m) => ({ ...m, onDemand: undefined })))).toBeGreaterThan(0);
  });
});
