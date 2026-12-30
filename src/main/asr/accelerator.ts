/**
 * Which GPU akou's llama-server runs on (bead akou-5an.94; docs/ux/SERVER.md SV-P2, SV-R2, SV-R3).
 *
 * `asr.accelerator` is `auto` or a llama.cpp backend: `cpu`, `metal`, `vulkan`, `cuda`, `sycl` or
 * `rocm`. `auto` reads the machine once at start: Apple silicon has Metal; on Linux an NVIDIA device
 * node (under WSL2, /dev/dxg with the driver's libcuda) means CUDA and a DRI render node (Intel or
 * AMD, by its PCI vendor) means Vulkan; on Windows the NVIDIA driver's `nvcuda.dll` means CUDA and the Vulkan loader means Vulkan. `auto` never picks
 * SYCL or ROCm: Vulkan runs the same cards from a build a fraction of the size, with no vendor
 * runtime on the host.
 *
 * What can run is the builds this install has: in an image, the ones it carries
 * (`AKOU_ACCELERATORS`, set by the Dockerfile per variant, since the drivers are in the image);
 * natively, every build of the platform in llama-catalog.ts's table, the same table the best
 * preset downloads its build from, so the choice made here is always a build that exists.
 *
 * Then the build itself is asked: `llama-server --list-devices` lists the devices its backend can
 * really open. A GPU it does not list (a render node the container user cannot open, a missing
 * driver) turns the choice into the CPU, with the reason, so `GET /v1/server` never claims a GPU
 * nothing runs on. Mesa's software renderer, llvmpipe, is a CPU and never counts. A native
 * install has no build to ask until the best preset first unpacks one; the app asks it then.
 *
 * Speech engines on ONNX Runtime stay on the CPU: sherpa-onnx's npm packages are CPU builds on
 * Linux and Windows, and the Nemotron diarizer (100M parameters) and Parakeet (0.6B) already run
 * far faster than real time there. The GPU goes where the large model is: Qwen3-ASR on llama-server.
 */

import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { llamaAccelerators, llamaServerName } from "./llama-builds.ts";
import { LLAMA_RELEASE, llamaBuildId } from "./llama-catalog.ts";
import { ACCELERATORS, type Accelerator, hostPlatform } from "./models.ts";

export const ACCELERATOR_SETTINGS = ["auto", ...ACCELERATORS] as const;
export type AcceleratorSetting = (typeof ACCELERATOR_SETTINGS)[number];

export type Vendor = "nvidia" | "intel" | "amd" | "apple" | "other";

/** A GPU the machine shows: who made it, the node it is reached through, and whether this user can open it. */
export interface Device {
  vendor: Vendor;
  node: string;
  usable: boolean;
}

/** What detection reads of the machine; tests pass a fake. */
export interface Probe {
  /** `${process.platform}-${process.arch}`. */
  platform: string;
  env: Record<string, string | undefined>;
  exists(path: string): boolean;
  read(path: string): string | null;
  list(dir: string): string[];
  /** Readable and writable by this process: a render node needs both. */
  usable(path: string): boolean;
}

export function hostProbe(env: Record<string, string | undefined> = process.env): Probe {
  return {
    platform: hostPlatform(),
    env,
    exists: (p) => existsSync(p),
    read: (p) => {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
    list: (d) => {
      try {
        return readdirSync(d);
      } catch {
        return [];
      }
    },
    usable: (p) => {
      try {
        accessSync(p, constants.R_OK | constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
  };
}

const PCI_VENDORS: Readonly<Record<string, Vendor>> = {
  "0x8086": "intel",
  "0x1002": "amd",
  "0x10de": "nvidia",
};

/**
 * WSL2 has no /dev/nvidia0: every GPU is /dev/dxg, and only the Windows NVIDIA driver brings a
 * libcuda. Where it lands depends on how the distro got it. A bare WSL2 distro sees it in
 * /usr/lib/wsl/lib. A `--gpus all` container never has it there: the toolkit's legacy hook
 * bind-mounts it into the image's own libs dir, and both the hook and CDI mount the driver store at
 * /usr/lib/wsl/drivers/<store>/. An Intel or AMD GPU under WSL2 has /dev/dxg and no libcuda.
 */
function hasWslLibcuda(p: Probe): boolean {
  const cuda = (d: string) => p.list(d).some((n) => n.startsWith("libcuda.so"));
  const stores = "/usr/lib/wsl/drivers";
  return (
    ["/usr/lib/wsl/lib", "/usr/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu"].some(cuda) ||
    p.list(stores).some((s) => cuda(`${stores}/${s}`))
  );
}

/** The GPUs the machine shows, NVIDIA's device node first, then render nodes in order. */
export function findDevices(p: Probe): Device[] {
  if (p.platform === "darwin-arm64") return [{ vendor: "apple", node: "metal", usable: true }];
  if (p.platform.startsWith("win32")) {
    const sys = join(p.env.SystemRoot ?? "C:\\Windows", "System32");
    const out: Device[] = [];
    const nv = join(sys, "nvcuda.dll");
    const vk = join(sys, "vulkan-1.dll");
    if (p.exists(nv)) out.push({ vendor: "nvidia", node: nv, usable: true });
    if (p.exists(vk)) out.push({ vendor: "other", node: vk, usable: true });
    return out;
  }
  if (!p.platform.startsWith("linux")) return [];
  const out: Device[] = [];
  // The NVIDIA Container Toolkit (`--gpus all`) and the host driver both create /dev/nvidia0.
  if (p.exists("/dev/nvidia0")) {
    out.push({ vendor: "nvidia", node: "/dev/nvidia0", usable: p.usable("/dev/nvidia0") });
  } else if (p.exists("/dev/dxg") && hasWslLibcuda(p)) {
    out.push({ vendor: "nvidia", node: "/dev/dxg", usable: p.usable("/dev/dxg") });
  }
  const renders = p
    .list("/dev/dri")
    .filter((n) => /^renderD\d+$/.test(n))
    .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));
  for (const r of renders) {
    const id = (p.read(`/sys/class/drm/${r}/device/vendor`) ?? "").trim().toLowerCase();
    const node = `/dev/dri/${r}`;
    out.push({ vendor: PCI_VENDORS[id] ?? "other", node, usable: p.usable(node) });
  }
  return out;
}

/** The backends this install can run: an image's own list, else every build for the platform. */
export function availableBuilds(p: Probe): Accelerator[] {
  const image = p.env.AKOU_ACCELERATORS;
  if (image !== undefined) {
    const listed = image
      .split(",")
      .map((x) => x.trim())
      .filter((x): x is Accelerator => (ACCELERATORS as readonly string[]).includes(x));
    // The CPU image says `cpu,cpu`: its one build is also its fallback.
    return [...new Set(listed)];
  }
  return llamaAccelerators(p.platform);
}

const LABEL: Readonly<Record<Vendor, string>> = {
  nvidia: "an NVIDIA GPU",
  intel: "an Intel GPU",
  amd: "an AMD GPU",
  apple: "Apple silicon",
  other: "a GPU",
};

/** The backend to run and why. A setting this install cannot honour falls back to `auto`'s choice. */
export function chooseAccelerator(
  setting: AcceleratorSetting,
  devices: readonly Device[],
  available: readonly Accelerator[],
): { active: Accelerator; reason: string } {
  const has = (a: Accelerator) => available.includes(a);
  if (setting !== "auto") {
    if (has(setting)) return { active: setting, reason: `asr.accelerator is ${setting}` };
    const auto = chooseAccelerator("auto", devices, available);
    return {
      active: auto.active,
      reason: `asr.accelerator is ${setting}, but this install has builds for ${available.join(", ") || "nothing"} only; ${auto.reason}`,
    };
  }
  const usable = devices.filter((d) => d.usable);
  const at = (d: Device) =>
    d.vendor === "apple" ? LABEL.apple : `${LABEL[d.vendor]} at ${d.node}`;
  const apple = usable.find((d) => d.vendor === "apple");
  if (apple && has("metal")) return { active: "metal", reason: at(apple) };
  const nvidia = usable.find((d) => d.vendor === "nvidia");
  if (nvidia && has("cuda")) return { active: "cuda", reason: at(nvidia) };
  const vk = usable.find((d) => d.vendor !== "apple" && d.vendor !== "nvidia") ?? nvidia;
  if (vk && has("vulkan")) return { active: "vulkan", reason: at(vk) };
  // Nothing to run on: say what was seen and what would make it run.
  const locked = devices.find((d) => !d.usable);
  if (locked) {
    return {
      active: "cpu",
      reason: `${LABEL[locked.vendor]} is at ${locked.node}, but this user cannot open it: add --group-add $(stat -c %g ${locked.node}) to docker run, or its number under group_add in compose`,
    };
  }
  const seen = usable[0];
  if (seen) {
    const image = seen.vendor === "nvidia" ? "-cuda" : "-vulkan";
    return {
      active: "cpu",
      reason: `${at(seen)} is here, but this install has no build for it: run the drumsergio/akou:<version>${image} image`,
    };
  }
  return { active: "cpu", reason: "no GPU found" };
}

/** What `GET /v1/server` reports and llama-server is started with. */
export interface AcceleratorState {
  setting: AcceleratorSetting;
  /** The llama-server build akou runs. */
  active: Accelerator;
  /** `active` when it is a GPU, else null. */
  gpu: Exclude<Accelerator, "cpu"> | null;
  /** The GPU's name as llama-server lists it, once verified. */
  device: string | null;
  /** llama-server was run and confirmed the choice. */
  verified: boolean;
  available: readonly Accelerator[];
  reason: string;
}

const gpuOf = (a: Accelerator): AcceleratorState["gpu"] => (a === "cpu" ? null : a);

/** The choice from the setting and the machine, before llama-server is asked. */
export function detectAccelerator(setting: AcceleratorSetting, p: Probe): AcceleratorState {
  const available = availableBuilds(p);
  const devices = findDevices(p);
  const { active, reason } = chooseAccelerator(setting, devices, available);
  return {
    setting,
    active,
    gpu: gpuOf(active),
    device: null,
    verified: false,
    available,
    reason: reason + severalNodes(active, devices, imageBuild(p)),
  };
}

/** An image's install: its builds and llama-server are set by the Dockerfile. */
const imageBuild = (p: Probe): boolean =>
  p.env.AKOU_ACCELERATORS !== undefined || p.env.AKOU_LLAMA_SERVER !== undefined;

/**
 * llama.cpp picks among the render nodes it can open by its own device order, never by a DRI
 * path, so with several open (an SR-IOV iGPU's virtual functions beside it) it may run on one
 * detection did not choose: on an Intel UHD 770 it opened a virtual function, which hung. Mesa's
 * device-select layer could pin the chosen node by its PCI bus address (`DRI_PRIME=pci-<bus>!`),
 * which a virtual function does not share, but that is not built: it needs a run on a box with
 * virtual functions. Until then, an image is told to see one node; a native install, which cannot
 * hide nodes that way, is told which ones llama-server may open. Empty when one node or none is
 * open, or the build is not on one.
 */
function severalNodes(active: Accelerator, devices: readonly Device[], image: boolean): string {
  if (active !== "vulkan" && active !== "sycl" && active !== "rocm") return "";
  const nodes = devices.filter((d) => d.usable && d.node.startsWith("/dev/dri/"));
  const one = nodes.find((d) => d.vendor !== "nvidia") ?? nodes[0];
  if (!one || nodes.length < 2) return "";
  const seen = `; llama-server can open ${nodes.length} render nodes here (${nodes.map((d) => d.node).join(", ")}) and picks by its own order, which may not be ${one.node}`;
  return image ? `${seen}: pass only that node (docker run --device ${one.node})` : seen;
}

/** ggml's device name prefixes, per backend. */
const BACKENDS: Readonly<Record<string, Accelerator>> = {
  MTL: "metal",
  Vulkan: "vulkan",
  CUDA: "cuda",
  SYCL: "sycl",
  ROCm: "rocm",
};

/** The GPU devices in `llama-server --list-devices` output; the host's BLAS entry is not one. */
export function parseDevices(output: string): { backend: Accelerator; name: string }[] {
  const out: { backend: Accelerator; name: string }[] = [];
  for (const line of output.split("\n")) {
    const m = /^\s*(MTL|Vulkan|CUDA|SYCL|ROCm)\d+: (.*?)(?: \(\d+ MiB, \d+ MiB free\))?\s*$/.exec(
      line,
    );
    const backend = m ? BACKENDS[m[1] as string] : undefined;
    if (m && backend) out.push({ backend, name: m[2] as string });
  }
  return out;
}

/** A Vulkan device that is the CPU: Mesa's llvmpipe (lavapipe) and Google's SwiftShader. */
const SOFTWARE = /\b(llvmpipe|lavapipe|swiftshader)\b/i;

/** The state after llama-server answered: its device list, or the error that kept it from running. */
export function confirmAccelerator(
  state: AcceleratorState,
  answer: { output?: string; error?: string },
): AcceleratorState {
  if (answer.output === undefined) {
    return { ...state, verified: false, reason: `${state.reason}; not verified: ${answer.error}` };
  }
  if (state.active === "cpu") return { ...state, device: null, verified: true };
  const listed = parseDevices(answer.output).filter((d) => d.backend === state.active);
  const gpu = listed.find((d) => !SOFTWARE.test(d.name));
  if (gpu) return { ...state, device: gpu.name, verified: true };
  const what = listed.length
    ? `only ${listed.map((d) => d.name).join(", ")}, a software renderer on the CPU`
    : "nothing";
  return {
    ...state,
    active: "cpu",
    gpu: null,
    device: null,
    verified: true,
    reason: `${state.reason}, but llama-server lists no ${state.active} device (it lists ${what}), so the CPU runs it`,
  };
}

/**
 * The waits, ms, before asking llama-server again when a GPU the setting names came back with no
 * device at all (#456), about 15 minutes in all. An empty list, unlike one without that device, is
 * a driver still starting: under WSL2 the GPU showed up minutes after the container did.
 */
export const DRIVER_RETRY_MS: readonly number[] = [
  5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000,
];

/** The setting named this GPU and the build answered with no GPU device at all, so asking again may find it. */
export function driverNotUp(
  detected: AcceleratorState,
  answer: { output?: string; error?: string },
): boolean {
  return (
    detected.setting !== "auto" &&
    detected.active === detected.setting &&
    detected.active !== "cpu" &&
    answer.output !== undefined &&
    parseDevices(answer.output).length === 0
  );
}

/**
 * llama-server for the active backend: the image's (`AKOU_LLAMA_SERVER`), else the build the best
 * preset downloaded and unpacked (llama-server.ts: `<models>/<build id>/bin`, inside the release's
 * top folder on Linux and macOS, at the top on Windows), else none yet.
 */
export function llamaServerBin(p: Probe, modelsDir: string, active: Accelerator): string | null {
  if (p.env.AKOU_LLAMA_SERVER) return p.env.AKOU_LLAMA_SERVER;
  const bin = join(modelsDir, llamaBuildId(p.platform, active), "bin");
  const name = llamaServerName(p.platform);
  return (
    [join(bin, `llama-${LLAMA_RELEASE}`, name), join(bin, name)].find((f) => p.exists(f)) ?? null
  );
}

/**
 * How long the app's own check gives `--list-devices` per try, and how many tries it makes. The
 * first Metal start of a new launchd job took 21 s on a loaded Mac mini where the same command
 * from a shell took 0.1 s, and the next run in that job took 2 s: one slow cold start must not
 * leave a GPU that runs reported as unverified. The check runs behind the API, so its 60 s in all
 * hold up nothing.
 */
export const DEVICE_CHECK_MS = 30_000;
export const DEVICE_CHECK_TRIES = 2;

/**
 * Runs `<cmd> --list-devices` for at most `timeoutMs`: its stdout, or why it failed. At the
 * deadline it answers at once and kills the process, without waiting for its pipes to close: a
 * child of the probe that keeps them open must not hold the answer past the deadline.
 */
export async function listDevices(
  cmd: readonly string[],
  timeoutMs = 15_000,
): Promise<{ output?: string; error?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = Bun.spawn([...cmd, "--list-devices"], {
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const done = Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const late = new Promise<"late">((resolve) => {
      // clock: a deadline on a probe process that may hang.
      timer = setTimeout(() => resolve("late"), timeoutMs);
    });
    const first = await Promise.race([done, late]);
    if (first === "late") {
      proc.kill("SIGKILL");
      // Nobody reads the pipes any more; a rejection there must not go unhandled.
      done.catch(() => {});
      return { error: `llama-server --list-devices gave no answer within ${timeoutMs} ms` };
    }
    const [output, err, code] = first;
    if (code !== 0) {
      const last = err.trim().split("\n").at(-1) ?? "";
      return { error: `llama-server --list-devices exited ${code}${last ? `: ${last}` : ""}` };
    }
    return { output };
  } catch (err) {
    return { error: `llama-server could not start: ${(err as Error).message}` };
  } finally {
    clearTimeout(timer);
  }
}

/** Asks the build which devices it can use, when there is a build to ask. */
export async function verifyAccelerator(
  state: AcceleratorState,
  bin: string | null,
  run: (bin: string) => Promise<{ output?: string; error?: string }> = (b) => listDevices([b]),
): Promise<AcceleratorState> {
  if (bin === null) return state;
  return confirmAccelerator(state, await run(bin));
}
