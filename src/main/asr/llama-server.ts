/**
 * The llama-server runtime (docs/research/asr-architecture.md section 2.3, ASR-5): llama.cpp's HTTP
 * server as a child process that runs Qwen3-ASR.
 *
 * - **Which build** (`llamaPlan`). accelerator.ts's choice picks one of the pinned builds of
 *   `llama-catalog.ts` for this platform: the GPU it found on `auto` (Metal on Apple silicon, CUDA
 *   for NVIDIA, Vulkan for Intel or AMD), the backend `asr.accelerator` names, or the CPU once the
 *   build itself listed no such device. It chooses among the same table, so the build exists; only
 *   a platform with no build at all falls back, with a note the app folds into what it reports. An
 *   image runs the build it carries (`AKOU_LLAMA_SERVER`) and downloads none; `asr.llamaServer`
 *   names an own llama-server instead (one compiled on the host).
 * - **The download is an archive**, verified like every model file, then unpacked once beside
 *   itself into `bin/` (`extractBuild`); a marker file records which archives it came from. A
 *   CUDA build's second archive, the CUDA runtime, lands beside llama-server, as in the `-cuda`
 *   image, so the host needs only the NVIDIA driver.
 * - **The supervisor** (`LlamaServer`) starts it on a free loopback port with `--cache-ram 0` (its
 *   default prompt cache grows with every request until the machine runs out of memory), waits for
 *   `GET /health`, and starts it again when it has exited. The engine asks for a restart when a
 *   request finds the connection dropped or gets a 500, which is how a Metal out-of-memory shows.
 * - **One Metal engine at a time.** Two Metal engines together ran out of GPU memory and left a
 *   llama-server that answered 500 until it was restarted. Starting a Metal server stops any other
 *   Metal server this thread started, and, through a pid file in `lockDir`, one another thread or a
 *   crashed akou left running.
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, relative, sep } from "node:path";
import { confirmAccelerator, listDevices } from "./accelerator.ts";
import { Aligner } from "./aligner.ts";
import { crispasrName } from "./aligner-catalog.ts";
import type { LlamaEngineSpec } from "./engine.ts";
import { llamaBuildId } from "./llama-catalog.ts";
import { type Accelerator, type CatalogEntry, MODELS } from "./models.ts";
import { QwenEngine } from "./qwen.ts";

/** The catalog's build for a platform and accelerator, if llama.cpp publishes one. */
export function llamaBuild(
  platform: string,
  accelerator: string,
  catalog: readonly CatalogEntry[] = MODELS,
): CatalogEntry | undefined {
  return catalog.find((m) => m.id === llamaBuildId(platform, accelerator));
}

/** A backend on this platform: the build that runs, and why it is not the one asked for. */
export function resolveAccelerator(
  setting: string,
  platform: string,
  catalog: readonly CatalogEntry[] = MODELS,
): { accelerator: Accelerator; note?: string } {
  if (setting === "auto") {
    return { accelerator: llamaBuild(platform, "metal", catalog) ? "metal" : "cpu" };
  }
  if (llamaBuild(platform, setting, catalog)) return { accelerator: setting as Accelerator };
  return {
    accelerator: "cpu",
    note: `there is no ${setting} build of llama-server for ${platform}, so Qwen runs on the CPU`,
  };
}

/** What `llamaPlan` reads of accelerator.ts's choice: the backend, and the GPU when it is one. */
export interface DetectedAccelerator {
  active: string;
  gpu: string | null;
}

/** Where Qwen's llama-server comes from and what it runs on. */
export interface LlamaPlan {
  /** The backend llama-server runs: the one-Metal-server rule and the default `-ngl` follow it. */
  accelerator: Accelerator;
  /** What `GET /v1/server` lists as Qwen's provider; `custom` for an own build left on `auto`. */
  provider: string;
  /** An own llama-server or the image's, program first; then no build is downloaded. */
  command?: readonly string[];
  gpuLayers?: number;
  /** The pinned build to download and unpack. */
  build?: CatalogEntry;
  /** Why the build is not the one detection chose: the platform has none. */
  note?: string;
}

/**
 * Qwen's llama-server on this machine (akou-5an.94): `asr.llamaServer` first, then the build an
 * image carries, then a pinned build to download, for what detection chose (the setting without it).
 */
export function llamaPlan(
  o: {
    setting: string;
    /** `asr.llamaServer`. */
    own: readonly string[];
    /** `AKOU_LLAMA_SERVER`: the build an image carries. */
    image?: string;
    /** accelerator.ts's choice, verified or not: a GPU it found, or the CPU its check fell back to. */
    detected?: DetectedAccelerator | null;
    platform: string;
  },
  catalog: readonly CatalogEntry[] = MODELS,
): LlamaPlan {
  const want = o.detected ? o.detected.active : o.setting;
  if (o.own.length > 0) {
    // An own llama-server is whatever it was built for: the setting says, `custom` when it is auto.
    const auto = o.setting === "auto";
    const provider = auto ? "custom" : o.setting;
    return {
      accelerator: auto
        ? resolveAccelerator(want, o.platform, catalog).accelerator
        : (o.setting as Accelerator),
      provider,
      command: o.own,
      ...(provider === "cpu" ? {} : { gpuLayers: 999 }),
    };
  }
  if (o.image) {
    // The image's build runs what detection chose among the builds it carries, the CPU included.
    const accelerator = (o.detected?.active ?? "cpu") as Accelerator;
    return { accelerator, provider: accelerator, command: [o.image] };
  }
  const r = resolveAccelerator(want, o.platform, catalog);
  const build = llamaBuild(o.platform, r.accelerator, catalog);
  return {
    accelerator: r.accelerator,
    provider: r.accelerator,
    ...(build ? { build } : {}),
    ...(r.note ? { note: r.note } : {}),
  };
}

/**
 * The llama-server build to download for Qwen on this machine, or null when an own one
 * (`asr.llamaServer`) or the image's runs instead, or the catalog has no build here.
 */
export function llamaRuntime(
  settings: { readonly "asr.accelerator": string; readonly "asr.llamaServer": readonly string[] },
  platform: string,
  catalog: readonly CatalogEntry[] = MODELS,
  o: { image?: string; detected?: DetectedAccelerator | null } = {},
): string | null {
  const plan = llamaPlan(
    { setting: settings["asr.accelerator"], own: settings["asr.llamaServer"], platform, ...o },
    catalog,
  );
  return plan.build?.id ?? null;
}

const MARKER = ".unpacked";

/** Windows' own bsdtar reads the builds' `.zip` archives; a GNU tar earlier on PATH does not. */
function tarProgram(platform: string): string {
  if (!platform.startsWith("win32")) return "tar";
  const own = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return existsSync(own) ? own : "tar";
}

function binaryName(platform: string): string {
  return platform.startsWith("win32") ? "llama-server.exe" : "llama-server";
}

function findFile(dir: string, name: string): string | null {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Unpacks a build's archives into `<dir>/bin` once and returns the path of `name` in it
 * (llama-server, or CrispASR for the aligner). The marker
 * holds each archive's name, size and modification time; a verified archive replaced by a new one
 * is unpacked again. `tar` reads `.tar.gz` everywhere and `.zip` through Windows' own bsdtar.
 */
export function extractBuild(
  dir: string,
  archives: readonly string[],
  platform: string,
  name = binaryName(platform),
): string {
  const bin = join(dir, "bin");
  const stamp = JSON.stringify(
    archives.map((a) => {
      const st = statSync(a);
      return [basename(a), st.size, st.mtimeMs];
    }),
  );
  if (existsSync(join(bin, MARKER)) && readFileSync(join(bin, MARKER), "utf8") === stamp) {
    const found = findFile(bin, name);
    if (found) return found;
  }
  // clock: a unique name for a temporary folder, not a time.
  const tmp = join(dir, `bin.${process.pid}.${Date.now()}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    for (const a of archives) {
      // Relative paths from the build's folder: GNU tar reads "C:" as a remote host.
      const r = spawnSync(
        tarProgram(platform),
        ["-xf", relative(dir, a), "-C", relative(dir, tmp)],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      if (r.status !== 0) {
        throw new Error(`cannot unpack ${basename(a)}: ${(r.stderr || r.error?.message) ?? ""}`);
      }
    }
    const server = findFile(tmp, name);
    if (!server) {
      throw new Error(
        `no ${name.replace(/\.exe$/, "")} in ${archives.map((a) => basename(a)).join(", ")}`,
      );
    }
    // A CUDA runtime archive unpacks into a folder of its own; llama-server finds its libraries
    // beside itself (RUNPATH $ORIGIN), so they move there. Windows' zips have no top folder.
    const home = dirname(server);
    for (const e of home === tmp ? [] : readdirSync(tmp, { withFileTypes: true })) {
      const from = join(tmp, e.name);
      if (!e.isDirectory() || home === from || home.startsWith(from + sep)) continue;
      for (const f of readdirSync(from)) renameSync(join(from, f), join(home, f));
      rmSync(from, { recursive: true, force: true });
    }
    writeFileSync(join(tmp, MARKER), stamp);
    rmSync(bin, { recursive: true, force: true });
    renameSync(tmp, bin);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const found = findFile(bin, name) as string;
  if (!platform.startsWith("win32")) chmodSync(found, 0o755);
  return found;
}

export interface LlamaServerOptions {
  /** The program and any arguments of its own, or a function that makes it (unpacking a build). */
  command: readonly string[] | (() => readonly string[]);
  /** The GGUF model and its multimodal projector. */
  model: string;
  mmproj: string;
  accelerator: Accelerator;
  /** CPU threads; llama-server's own default when unset. */
  threads?: number;
  /** Layers on the GPU; default every one on a GPU build and none on a CPU build. */
  gpuLayers?: number;
  /** Where the Metal pid file lives (the build's folder). */
  lockDir?: string;
  /** How long the model may take to load before the start fails. Default 5 minutes. */
  healthTimeoutMs?: number;
  /**
   * Give way to another Metal server instead of stopping it: the start fails while one runs. The
   * server kept warm for dictation (DC-E2) sets it, so a dictation never kills a call's final pass.
   */
  yieldMetal?: boolean;
  /**
   * Keeps llama-server's own prompt cache (no `--cache-ram 0`). Only the nightly's failing control
   * sets it, to show that cache still grows with every request (scripts/eval/nightly.ts).
   */
  promptCache?: boolean;
  /**
   * Asked once, before the first start, which accelerator the command really runs. A pinned build
   * unpacked on that first start was never asked by the host, which asks only what is on disk, so
   * a GPU it cannot open runs on the CPU from the first job, not with every layer on that GPU.
   */
  verify?(command: readonly string[]): Promise<Accelerator>;
  /** Told of every process started (`true`) and ended (`false`), so a host can kill orphans. */
  onChild?(pid: number, alive: boolean): void;
  log?(level: "info" | "warn" | "error", msg: string): void;
}

/** The arguments llama-server starts with: loopback only, no prompt cache unless `promptCache` (the nightly's control), one slot, no web UI. */
export function llamaArgs(
  o: Pick<
    LlamaServerOptions,
    "model" | "mmproj" | "accelerator" | "threads" | "gpuLayers" | "promptCache"
  > & {
    command: readonly string[];
  },
  port: number,
): string[] {
  return [
    ...o.command,
    "-m",
    o.model,
    "--mmproj",
    o.mmproj,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    ...(o.promptCache ? [] : ["--cache-ram", "0"]),
    "-c",
    "4096",
    "-np",
    "1",
    "--no-webui",
    "--offline",
    // Every layer on the GPU when the build has one; a CPU build must not look for one.
    "-ngl",
    String(o.gpuLayers ?? (o.accelerator === "cpu" ? 0 : 999)),
    // On the CPU, no device at all: the Mac's one build has Metal, and the audio projector's offload
    // follows --device, not -ngl.
    ...(o.gpuLayers === undefined && o.accelerator === "cpu" ? ["--device", "none"] : []),
    ...(o.threads ? ["-t", String(o.threads)] : []),
  ];
}

export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  // clock: waiting on a process we signalled, bounded by `ms`.
  const end = Date.now() + ms;
  // clock: waiting on a process we signalled, bounded by `ms`.
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    // clock: polling a process we signalled, bounded by `ms`.
    await Bun.sleep(50);
  }
  return !alive(pid);
}

const METAL_PID_FILE = "llama-metal.json";

/** Metal servers this thread runs; a new one stops the others first. */
const metalServers = new Set<LlamaServer>();

/** How long a `ps` answer that the pid file's process is the llama-server stands. */
const HOLDER_CHECK_MS = 60_000;
/** The pid file's process last confirmed as the llama-server on its port, and when. */
let confirmed: { pid: number; port: number; at: number } | null = null;

/**
 * The Metal llama-server the pid file in `lockDir` names, when it is alive, is not `except`, and
 * still listens on the port the file records (a reused pid is someone else's process). A `ps`
 * that said so stands for `HOLDER_CHECK_MS`, so dictation looking every few seconds while another
 * server holds the GPU does not fork `ps` on the main thread each time.
 */
function pidFileHolder(lockDir: string | undefined, except: number | null): number | null {
  if (!lockDir || process.platform === "win32") return null;
  let held: { pid?: number; port?: number } = {};
  try {
    held = JSON.parse(readFileSync(join(lockDir, METAL_PID_FILE), "utf8"));
  } catch {
    return null;
  }
  const pid = held.pid;
  if (!pid || pid === except || !alive(pid)) return null;
  // clock: how old the last `ps` answer is, not a timer.
  const now = Date.now();
  const c = confirmed;
  if (c && c.pid === pid && c.port === held.port && now - c.at < HOLDER_CHECK_MS) return pid;
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  if (!(r.stdout ?? "").includes(`--port ${held.port}`)) return null;
  confirmed = { pid, port: held.port as number, at: now };
  return pid;
}

/**
 * The Metal llama-server running beside `except` (a call's final pass beside dictation's own), or
 * null when none runs: one this thread started, else the one the pid file in `lockDir` names,
 * which another thread (the job Worker) or process wrote. A server that gives way to Metal
 * (`yieldMetal`) asks this before it starts, since its start would fail while one runs.
 */
export function metalHolder(lockDir: string | undefined, except: number | null): number | null {
  for (const s of metalServers) {
    const pid = s.pid();
    if (pid !== null && pid !== except) return pid;
  }
  return pidFileHolder(lockDir, except);
}

export class LlamaServer {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private port = 0;
  private starting: Promise<string> | null = null;
  private ended: Promise<void> | null = null;
  private stderr: string[] = [];
  /** Processes started so far, restarts included. */
  starts = 0;
  /** What `verify` answered, once. */
  private checked: Accelerator | null = null;

  constructor(private readonly o: LlamaServerOptions) {}

  pid(): number | null {
    return this.proc?.pid ?? null;
  }

  private base(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** The server's address once it answers its health check, starting it when it is not running. */
  async url(): Promise<string> {
    if (this.starting) return await this.starting;
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
      return this.base();
    }
    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    return await this.starting;
  }

  /** Stops the process and starts a fresh one. */
  async restart(): Promise<string> {
    if (this.starting) await this.starting.catch(() => {});
    await this.stop();
    return await this.url();
  }

  private async start(): Promise<string> {
    if (this.o.accelerator === "metal") await this.takeMetal();
    const command = typeof this.o.command === "function" ? this.o.command() : this.o.command;
    if (this.o.verify && this.checked === null) this.checked = await this.o.verify(command);
    const accelerator = this.checked ?? this.o.accelerator;
    this.port = await freePort();
    const args = llamaArgs({ ...this.o, accelerator, command }, this.port);
    this.stderr = [];
    const proc = Bun.spawn(args, {
      env: process.env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    this.proc = proc;
    this.starts++;
    const pid = proc.pid;
    this.o.onChild?.(pid, true);
    void this.drain(proc.stderr as ReadableStream<Uint8Array>);
    this.ended = proc.exited.then((code) => {
      this.o.onChild?.(pid, false);
      if (this.proc === proc) this.proc = null;
      metalServers.delete(this);
      this.o.log?.("warn", `llama-server ${pid} exited with ${code}`);
    });
    if (this.o.accelerator === "metal") {
      metalServers.add(this);
      if (this.o.lockDir) {
        mkdirSync(this.o.lockDir, { recursive: true });
        writeFileSync(
          join(this.o.lockDir, METAL_PID_FILE),
          JSON.stringify({ pid, port: this.port }),
        );
      }
    }
    // clock: a deadline on a real server loading its model.
    const deadline = Date.now() + (this.o.healthTimeoutMs ?? 300_000);
    for (;;) {
      if (proc.exitCode !== null || proc.signalCode !== null) {
        await this.ended;
        throw new Error(
          `llama-server exited with ${proc.exitCode ?? proc.signalCode} before it was ready: ${this.stderr.slice(-5).join(" | ")}`,
        );
      }
      try {
        const r = await fetch(`${this.base()}/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) break;
      } catch {
        // Not listening yet.
      }
      // clock: a deadline on a real server loading its model.
      if (Date.now() > deadline) {
        await this.stop();
        throw new Error(
          `llama-server did not load its model within ${this.o.healthTimeoutMs ?? 300_000} ms`,
        );
      }
      // clock: the health check's poll while the model loads, bounded by the deadline.
      await Bun.sleep(100);
    }
    this.o.log?.("info", `llama-server ${pid} ready on port ${this.port} (${accelerator})`);
    return this.base();
  }

  /** Keeps the last lines of stderr for the error a failed start reports. */
  private async drain(stream: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    let rest = "";
    try {
      for await (const chunk of stream) {
        const lines = (rest + dec.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop() ?? "";
        for (const l of lines) if (l.trim()) this.stderr.push(l.trim());
        if (this.stderr.length > 50) this.stderr.splice(0, this.stderr.length - 50);
      }
    } catch {
      // The process went away.
    }
  }

  /**
   * Stops every other Metal server: this thread's, then one a pid file names. With `yieldMetal`,
   * another one running is an error instead, and nothing is stopped.
   */
  private async takeMetal(): Promise<void> {
    const busy =
      "another Metal llama-server is running (a final pass), and only one fits at a time";
    for (const other of [...metalServers]) {
      if (other === this) continue;
      if (this.o.yieldMetal && other.pid() !== null) throw new Error(busy);
      await other.stop();
    }
    const pid = pidFileHolder(this.o.lockDir, this.pid());
    if (pid === null) return;
    if (this.o.yieldMetal) throw new Error(busy);
    this.o.log?.("info", `stopping llama-server ${pid}: one Metal engine at a time`);
    process.kill(pid, "SIGTERM");
    if (!(await waitGone(pid, 5000))) process.kill(pid, "SIGKILL");
  }

  /** Stops the process, if one runs. */
  async stop(): Promise<void> {
    const proc = this.proc;
    const ended = this.ended;
    if (!proc) return;
    proc.kill("SIGTERM");
    const gone = await Promise.race([
      proc.exited.then(() => true),
      Bun.sleep(5000).then(() => false),
    ]);
    if (!gone) proc.kill("SIGKILL");
    await ended;
    if (this.o.lockDir && this.o.accelerator === "metal") {
      const file = join(this.o.lockDir, METAL_PID_FILE);
      try {
        if (JSON.parse(readFileSync(file, "utf8")).pid === proc.pid) rmSync(file, { force: true });
      } catch {}
    }
  }
}

/**
 * The engine a `LlamaEngineSpec` names, over its own supervised server. The process starts on the
 * first decode (or `load`) and stops on `unload`.
 */
export function createLlamaEngine(
  spec: LlamaEngineSpec,
  hooks: Pick<LlamaServerOptions, "onChild" | "log"> = {},
): QwenEngine {
  const server = createLlamaServer(spec, hooks);
  return new QwenEngine({
    id: spec.engine,
    server,
    allowed: spec.languages,
    log: hooks.log,
    ...alignerOf(spec, hooks),
  });
}

/** The aligner a spec names (aligner.ts), or why its words keep no times. */
export function alignerOf(
  spec: Pick<LlamaEngineSpec, "aligner" | "untimed">,
  hooks: Pick<LlamaServerOptions, "onChild"> = {},
): { aligner?: Aligner; untimed?: string } {
  const a = spec.aligner;
  if (!a) return spec.untimed ? { untimed: spec.untimed } : {};
  const build = a.build;
  if (!a.command && !build) return { untimed: "there is no CrispASR to run the aligner" };
  return {
    aligner: new Aligner({
      id: a.engine,
      model: a.model,
      command:
        a.command ??
        (() => [
          extractBuild(
            build?.dir as string,
            build?.archives ?? [],
            build?.platform ?? "",
            crispasrName(build?.platform ?? ""),
          ),
        ]),
      onChild: hooks.onChild,
    }),
  };
}

/** The supervised llama-server a `LlamaEngineSpec` names; nothing starts until `url()`. */
export function createLlamaServer(
  spec: LlamaEngineSpec,
  hooks: Pick<LlamaServerOptions, "onChild" | "log" | "yieldMetal"> = {},
): LlamaServer {
  const build = spec.build;
  if (!spec.command && !build) throw new Error(`${spec.engine}: no llama-server to run`);
  return new LlamaServer({
    command:
      spec.command ??
      (() => [extractBuild(build?.dir as string, build?.archives ?? [], build?.platform ?? "")]),
    model: spec.model,
    mmproj: spec.mmproj,
    accelerator: spec.accelerator,
    threads: spec.threads,
    gpuLayers: spec.gpuLayers,
    lockDir: build?.dir,
    // The pinned build on a GPU is asked after it is unpacked; an own or an image's runs as set.
    ...(!spec.command && spec.accelerator !== "cpu"
      ? { verify: (command: readonly string[]) => buildRuns(command, spec.accelerator, hooks.log) }
      : {}),
    ...hooks,
  });
}

/**
 * The accelerator an unpacked build runs: the planned GPU when its `--list-devices` lists one, the
 * CPU when it lists none (or only a software renderer), the plan when it cannot answer.
 */
async function buildRuns(
  command: readonly string[],
  planned: Accelerator,
  log?: LlamaServerOptions["log"],
): Promise<Accelerator> {
  const gpu = planned === "cpu" ? null : planned;
  const st = confirmAccelerator(
    {
      setting: planned,
      active: planned,
      gpu,
      device: null,
      verified: false,
      available: [planned],
      reason: `the ${planned} build`,
    },
    await listDevices(command),
  );
  if (st.verified && st.active !== planned) log?.("warn", st.reason);
  return st.verified ? st.active : planned;
}
