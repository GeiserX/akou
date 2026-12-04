/**
 * The GPU akou's llama-server runs on (bead akou-5an.94; docs/ux/SERVER.md SV-P2, SV-R2, SV-R3):
 * `asr.accelerator`, what the machine has, which pinned llama.cpp build runs where, and the check
 * that asks that build which devices it can really use. Nothing here touches the network or a GPU:
 * the machine is a fake probe, the build's answer is text captured from real runs, and the fetch is
 * pointed at a loopback server.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCELERATOR_SETTINGS,
  type AcceleratorState,
  availableBuilds,
  chooseAccelerator,
  confirmAccelerator,
  DEVICE_CHECK_MS,
  DEVICE_CHECK_TRIES,
  type Device,
  detectAccelerator,
  findDevices,
  listDevices,
  llamaServerBin,
  type Probe,
  parseDevices,
  verifyAccelerator,
} from "../src/main/asr/accelerator.ts";
import {
  fetchForHost,
  fetchLlamaBuild,
  llamaAccelerators,
  llamaBuild,
  llamaBuildProblems,
} from "../src/main/asr/llama-builds.ts";
import {
  LLAMA_BUILDS,
  LLAMA_RELEASE,
  llamaBuildId,
  llamaUrl,
  QWEN_ASR,
} from "../src/main/asr/llama-catalog.ts";
import { llamaPlan } from "../src/main/asr/llama-server.ts";
import {
  ACCELERATORS,
  CANARY_1B_V2,
  MODELS,
  PLATFORMS,
  WHISPER_LARGE_V3,
} from "../src/main/asr/models.ts";
import { validateSetting } from "../src/main/config/schema.ts";
import { type AppRig, appRig } from "./api-helpers.ts";
import { tempDir } from "./helpers.ts";

/** A machine as the probe sees it: files that exist, their text, folder listings, and the nodes this user cannot open. */
function machine(
  platform: string,
  o: {
    files?: Record<string, string>;
    dirs?: Record<string, string[]>;
    denied?: string[];
    env?: Record<string, string>;
  } = {},
): Probe {
  const files = o.files ?? {};
  return {
    platform,
    env: o.env ?? {},
    exists: (p) => p in files || p in (o.dirs ?? {}),
    read: (p) => files[p] ?? null,
    list: (d) => o.dirs?.[d] ?? [],
    usable: (p) => !(o.denied ?? []).includes(p),
  };
}

/** A Linux box with one render node of the given PCI vendor. */
function renderNode(vendor: string, o: { denied?: boolean; env?: Record<string, string> } = {}) {
  return machine("linux-x64", {
    files: {
      "/dev/dri/renderD128": "",
      "/sys/class/drm/renderD128/device/vendor": `${vendor}\n`,
    },
    dirs: { "/dev/dri": ["card0", "renderD128"] },
    denied: o.denied ? ["/dev/dri/renderD128"] : [],
    env: o.env,
  });
}

// What llama-server --list-devices printed on real machines (b11200).
const LIST_METAL =
  "Available devices:\n  MTL0: Apple M4 Pro (18186 MiB, 18185 MiB free)\n  BLAS: Accelerate (0 MiB, 0 MiB free)\n";
const LIST_NONE = "Available devices:\n  (none)\n";
// Debian's Mesa software renderer, listed when GGML_VK_VISIBLE_DEVICES names it: a CPU, not a GPU.
const LIST_LLVMPIPE =
  "Available devices:\n  Vulkan0: llvmpipe (LLVM 19.1.7, 128 bits) (3905 MiB, 3214 MiB free)\n";
// Written in the same format for hardware no runner has; the names are the ggml backends' own.
const LIST_UHD770 =
  "Available devices:\n  Vulkan0: Intel(R) UHD Graphics 770 (RPL-S) (31859 MiB, 28000 MiB free)\n";
const LIST_CUDA =
  "Available devices:\n  CUDA0: NVIDIA GeForce RTX 3060 (12044 MiB, 11800 MiB free)\n";
const LIST_ROCM =
  "Available devices:\n  ROCm0: AMD Radeon RX 7900 XTX (24560 MiB, 24000 MiB free)\n";
const LIST_SYCL =
  "Available devices:\n  SYCL0: Intel(R) Arc(TM) A770 Graphics (15473 MiB, 15473 MiB free)\n";

describe("asr.accelerator, the setting", () => {
  test("takes auto and every llama.cpp backend akou ships, and nothing else", () => {
    expect([...ACCELERATOR_SETTINGS]).toEqual([
      "auto",
      "cpu",
      "metal",
      "vulkan",
      "cuda",
      "sycl",
      "rocm",
    ]);
    for (const v of ACCELERATOR_SETTINGS)
      expect(validateSetting("asr.accelerator", v)).toMatchObject({ ok: true, value: v });
    // OpenVINO's llama.cpp backend runs no audio encoder yet, so it is not a choice.
    expect(validateSetting("asr.accelerator", "openvino").ok).toBe(false);
    expect(validateSetting("asr.accelerator", "").ok).toBe(false);
  });
});

describe("what the machine has", () => {
  test("an Apple silicon Mac has Metal, nothing to probe", () => {
    expect(findDevices(machine("darwin-arm64"))).toEqual([
      { vendor: "apple", node: "metal", usable: true },
    ]);
  });

  test("Linux: render nodes by PCI vendor, and the NVIDIA device node", () => {
    const p = machine("linux-x64", {
      files: {
        "/dev/dri/renderD128": "",
        "/dev/dri/renderD129": "",
        "/sys/class/drm/renderD128/device/vendor": "0x8086\n",
        "/sys/class/drm/renderD129/device/vendor": "0x1002\n",
        "/dev/nvidia0": "",
      },
      dirs: { "/dev/dri": ["card0", "card1", "renderD129", "renderD128", "by-path"] },
    });
    expect(findDevices(p)).toEqual([
      { vendor: "nvidia", node: "/dev/nvidia0", usable: true },
      { vendor: "intel", node: "/dev/dri/renderD128", usable: true },
      { vendor: "amd", node: "/dev/dri/renderD129", usable: true },
    ]);
  });

  test("a render node this user cannot open is found but not usable", () => {
    expect(findDevices(renderNode("0x8086", { denied: true }))).toEqual([
      { vendor: "intel", node: "/dev/dri/renderD128", usable: false },
    ]);
  });

  test("a Linux box with no /dev/dri and no NVIDIA node has nothing", () => {
    expect(findDevices(machine("linux-arm64"))).toEqual([]);
  });

  /** auto on this WSL2 machine finds the NVIDIA GPU at /dev/dxg and picks CUDA. */
  function picksCudaOnDxg(dirs: Record<string, string[]>) {
    const devices = findDevices(machine("linux-x64", { files: { "/dev/dxg": "" }, dirs }));
    expect(devices).toEqual([{ vendor: "nvidia", node: "/dev/dxg", usable: true }]);
    expect(chooseAccelerator("auto", devices, ["cpu", "cuda"])).toEqual({
      active: "cuda",
      reason: "an NVIDIA GPU at /dev/dxg",
    });
  }

  test("[#447] WSL2 distro: /dev/dxg with the driver's libcuda in /usr/lib/wsl/lib is an NVIDIA GPU, and auto picks CUDA", () => {
    picksCudaOnDxg({
      "/usr/lib/wsl/lib": ["libcuda.so", "libcuda.so.1", "libcuda.so.1.1", "libdxcore.so"],
    });
  });

  test("[#447] WSL2 --gpus all container, legacy hook: libcuda is in the image's libs dir and there is no /usr/lib/wsl/lib", () => {
    picksCudaOnDxg({
      "/usr/lib/x86_64-linux-gnu": ["libc.so.6", "libcuda.so.1", "libcuda.so.1.1", "libdxcore.so"],
      "/usr/lib/wsl/drivers": ["nvdm.inf_amd64_0123456789abcdef"],
      "/usr/lib/wsl/drivers/nvdm.inf_amd64_0123456789abcdef": ["libcuda.so.1.1", "nvidia-smi"],
    });
    // The same on an arm64 image, with only the libs dir mounted.
    picksCudaOnDxg({ "/usr/lib/aarch64-linux-gnu": ["libcuda.so.1"] });
  });

  test("[#447] WSL2 --gpus all container, CDI: /usr/lib/wsl/lib has only libdxcore, libcuda is in the driver store", () => {
    picksCudaOnDxg({
      "/usr/lib/wsl/lib": ["libdxcore.so"],
      "/usr/lib/wsl/drivers": ["nvdm.inf_amd64_0123456789abcdef"],
      "/usr/lib/wsl/drivers/nvdm.inf_amd64_0123456789abcdef": [
        "libcuda.so.1.1",
        "libnvdxgdmal.so.1",
      ],
    });
  });

  test("[#447] positive control: /dev/dxg with no libcuda anywhere (an Intel or AMD GPU under WSL2) is not NVIDIA", () => {
    const p = machine("linux-x64", {
      files: { "/dev/dxg": "" },
      dirs: {
        "/usr/lib/wsl/lib": ["libdxcore.so", "libd3d12.so"],
        "/usr/lib/x86_64-linux-gnu": ["libc.so.6", "libdxcore.so"],
        "/usr/lib/wsl/drivers": ["iigd_dch.inf_amd64_0123456789abcdef"],
        "/usr/lib/wsl/drivers/iigd_dch.inf_amd64_0123456789abcdef": ["libigd12umd64.so"],
      },
    });
    expect(findDevices(p)).toEqual([]);
    expect(findDevices(machine("linux-x64", { files: { "/dev/dxg": "" } }))).toEqual([]);
    // libcuda with no /dev/dxg is not a GPU either: a plain Linux box with a CUDA library and no device.
    expect(
      findDevices(
        machine("linux-x64", { dirs: { "/usr/lib/x86_64-linux-gnu": ["libcuda.so.1"] } }),
      ),
    ).toEqual([]);
  });

  test("[#447] WSL2: /dev/nvidia0 wins over /dev/dxg, and a /dev/dxg this user cannot open is not usable", () => {
    const wsl = { "/usr/lib/wsl/lib": ["libcuda.so.1"] };
    const both = machine("linux-x64", { files: { "/dev/dxg": "", "/dev/nvidia0": "" }, dirs: wsl });
    expect(findDevices(both)).toEqual([{ vendor: "nvidia", node: "/dev/nvidia0", usable: true }]);
    const locked = machine("linux-x64", {
      files: { "/dev/dxg": "" },
      dirs: wsl,
      denied: ["/dev/dxg"],
    });
    expect(findDevices(locked)).toEqual([{ vendor: "nvidia", node: "/dev/dxg", usable: false }]);
  });

  test("Windows: the NVIDIA driver's nvcuda.dll, and the Vulkan loader any GPU driver installs", () => {
    const sys = join("C:\\Windows", "System32");
    const p = machine("win32-x64", {
      env: { SystemRoot: "C:\\Windows" },
      files: { [join(sys, "nvcuda.dll")]: "", [join(sys, "vulkan-1.dll")]: "" },
    });
    expect(findDevices(p)).toEqual([
      { vendor: "nvidia", node: join(sys, "nvcuda.dll"), usable: true },
      { vendor: "other", node: join(sys, "vulkan-1.dll"), usable: true },
    ]);
  });
});

describe("[akou-5an.94] several render nodes open to llama-server", () => {
  /** An Intel iGPU and its two SR-IOV virtual functions, as the UHD 770 box showed them. */
  const sriov = (o: { denied?: string[]; env?: Record<string, string> } = {}) =>
    machine("linux-x64", {
      files: Object.fromEntries(
        [128, 129, 130].flatMap((n) => [
          [`/dev/dri/renderD${n}`, ""],
          [`/sys/class/drm/renderD${n}/device/vendor`, "0x8086\n"],
        ]),
      ),
      dirs: { "/dev/dri": ["card0", "renderD128", "renderD129", "renderD130"] },
      denied: o.denied,
      env: o.env ?? { AKOU_ACCELERATORS: "vulkan,cpu" },
    });

  test("the reason says llama-server may open another, and to pass only the detected one", () => {
    const s = detectAccelerator("auto", sriov());
    expect(s.active).toBe("vulkan");
    expect(s.reason).toBe(
      "an Intel GPU at /dev/dri/renderD128; llama-server can open 3 render nodes here (/dev/dri/renderD128, /dev/dri/renderD129, /dev/dri/renderD130) and picks by its own order, which may not be /dev/dri/renderD128: pass only that node (docker run --device /dev/dri/renderD128)",
    );
    // asr.accelerator vulkan runs on the same nodes, so it says the same, naming the node.
    expect(detectAccelerator("vulkan", sriov()).reason).toBe(
      "asr.accelerator is vulkan; llama-server can open 3 render nodes here (/dev/dri/renderD128, /dev/dri/renderD129, /dev/dri/renderD130) and picks by its own order, which may not be /dev/dri/renderD128: pass only that node (docker run --device /dev/dri/renderD128)",
    );
  });

  test("a native install is told which nodes llama-server may open, with no docker advice", () => {
    const s = detectAccelerator("auto", sriov({ env: {} }));
    expect(s.active).toBe("vulkan");
    expect(s.reason).toBe(
      "an Intel GPU at /dev/dri/renderD128; llama-server can open 3 render nodes here (/dev/dri/renderD128, /dev/dri/renderD129, /dev/dri/renderD130) and picks by its own order, which may not be /dev/dri/renderD128",
    );
  });

  test("positive control: one node open, or the CPU, says nothing of it", () => {
    const one = sriov({ denied: ["/dev/dri/renderD129", "/dev/dri/renderD130"] });
    expect(detectAccelerator("auto", one).reason).toBe("an Intel GPU at /dev/dri/renderD128");
    expect(detectAccelerator("cpu", sriov()).reason).toBe("asr.accelerator is cpu");
    expect(
      detectAccelerator("auto", renderNode("0x8086", { env: { AKOU_ACCELERATORS: "vulkan,cpu" } }))
        .reason,
    ).not.toContain("render nodes");
  });
});

describe("which builds can run here", () => {
  test("natively: every build the release has for the platform", () => {
    expect(availableBuilds(machine("darwin-arm64"))).toEqual(["cpu", "metal"]);
    expect(availableBuilds(machine("linux-x64"))).toEqual([
      "cpu",
      "vulkan",
      "cuda",
      "sycl",
      "rocm",
    ]);
    expect(availableBuilds(machine("linux-arm64"))).toEqual(["cpu", "vulkan", "cuda"]);
    expect(availableBuilds(machine("win32-x64"))).toEqual([
      "cpu",
      "vulkan",
      "cuda",
      "sycl",
      "rocm",
    ]);
    expect(availableBuilds(machine("freebsd-x64"))).toEqual([]);
  });

  test("in an image: only what the image carries (AKOU_ACCELERATORS), unknown names dropped", () => {
    const p = machine("linux-x64", { env: { AKOU_ACCELERATORS: "vulkan, cpu,openvino" } });
    expect(availableBuilds(p)).toEqual(["vulkan", "cpu"]);
    // The CPU image's one build is its own fallback.
    expect(
      availableBuilds(machine("linux-x64", { env: { AKOU_ACCELERATORS: "cpu,cpu" } })),
    ).toEqual(["cpu"]);
  });
});

describe("the choice", () => {
  const intel: Device = { vendor: "intel", node: "/dev/dri/renderD128", usable: true };
  const amd: Device = { vendor: "amd", node: "/dev/dri/renderD128", usable: true };
  const nvidia: Device = { vendor: "nvidia", node: "/dev/nvidia0", usable: true };
  const apple: Device = { vendor: "apple", node: "metal", usable: true };
  const ALL = ["cpu", "vulkan", "cuda", "sycl", "rocm"] as const;

  test("auto: Metal on a Mac, CUDA for NVIDIA, Vulkan for Intel and AMD, else the CPU", () => {
    expect(chooseAccelerator("auto", [apple], ["cpu", "metal"]).active).toBe("metal");
    expect(chooseAccelerator("auto", [nvidia], ALL).active).toBe("cuda");
    expect(chooseAccelerator("auto", [intel], ALL).active).toBe("vulkan");
    expect(chooseAccelerator("auto", [amd], ALL).active).toBe("vulkan");
    // NVIDIA beside an iGPU: the discrete card.
    expect(chooseAccelerator("auto", [intel, nvidia], ALL).active).toBe("cuda");
    expect(chooseAccelerator("auto", [], ALL)).toEqual({ active: "cpu", reason: "no GPU found" });
  });

  test("auto never picks SYCL or ROCm: Vulkan runs the same cards from a build a fraction the size", () => {
    expect(chooseAccelerator("auto", [intel], ["cpu", "sycl"]).active).toBe("cpu");
    expect(chooseAccelerator("auto", [amd], ["cpu", "rocm"]).active).toBe("cpu");
  });

  test("an NVIDIA card with no CUDA build here runs on Vulkan", () => {
    expect(chooseAccelerator("auto", [nvidia], ["cpu", "vulkan"]).active).toBe("vulkan");
  });

  test("a GPU the image has no build for says which image to run", () => {
    const c = chooseAccelerator("auto", [intel], ["cpu"]);
    expect(c.active).toBe("cpu");
    expect(c.reason).toContain("/dev/dri/renderD128");
    expect(c.reason).toContain("-vulkan");
    expect(chooseAccelerator("auto", [nvidia], ["cpu"]).reason).toContain("-cuda");
  });

  test("a render node this user cannot open says how to fix it", () => {
    const c = chooseAccelerator("auto", [{ ...intel, usable: false }], ["cpu", "vulkan"]);
    expect(c.active).toBe("cpu");
    expect(c.reason).toContain("--group-add");
    expect(c.reason).toContain("stat -c %g /dev/dri/renderD128");
  });

  test("a setting names the build, when this install has it", () => {
    expect(chooseAccelerator("cpu", [nvidia], ALL).active).toBe("cpu");
    expect(chooseAccelerator("sycl", [intel], ALL)).toEqual({
      active: "sycl",
      reason: "asr.accelerator is sycl",
    });
  });

  test("a setting this install cannot honour falls back to auto's choice and says so", () => {
    const c = chooseAccelerator("cuda", [intel], ["vulkan", "cpu"]);
    expect(c.active).toBe("vulkan");
    expect(c.reason).toContain("asr.accelerator is cuda");
    expect(c.reason).toContain("vulkan, cpu");
  });
});

describe("what llama-server itself can use", () => {
  test("parses the device list of each backend, and skips the host's BLAS", () => {
    expect(parseDevices(LIST_METAL)).toEqual([{ backend: "metal", name: "Apple M4 Pro" }]);
    expect(parseDevices(LIST_UHD770)).toEqual([
      { backend: "vulkan", name: "Intel(R) UHD Graphics 770 (RPL-S)" },
    ]);
    expect(parseDevices(LIST_CUDA)).toEqual([{ backend: "cuda", name: "NVIDIA GeForce RTX 3060" }]);
    expect(parseDevices(LIST_ROCM)).toEqual([{ backend: "rocm", name: "AMD Radeon RX 7900 XTX" }]);
    expect(parseDevices(LIST_SYCL)).toEqual([
      { backend: "sycl", name: "Intel(R) Arc(TM) A770 Graphics" },
    ]);
    expect(parseDevices(LIST_NONE)).toEqual([]);
  });

  const unverified = (active: AcceleratorState["active"]): AcceleratorState => ({
    setting: "auto",
    active,
    gpu: active === "cpu" ? null : active,
    device: null,
    verified: false,
    available: ["cpu", active],
    reason: "an Intel GPU at /dev/dri/renderD128",
  });

  test("a device the build lists confirms the choice and names the GPU", () => {
    const s = confirmAccelerator(unverified("vulkan"), { output: LIST_UHD770 });
    expect(s).toMatchObject({
      active: "vulkan",
      gpu: "vulkan",
      device: "Intel(R) UHD Graphics 770 (RPL-S)",
      verified: true,
    });
  });

  test("a build that lists no such device falls back to the CPU, and says what it listed", () => {
    const s = confirmAccelerator(unverified("vulkan"), { output: LIST_NONE });
    expect(s).toMatchObject({ active: "cpu", gpu: null, device: null, verified: true });
    expect(s.reason).toContain("llama-server lists no vulkan device");
  });

  test("Mesa's software renderer is the CPU, never a GPU", () => {
    const s = confirmAccelerator(unverified("vulkan"), { output: LIST_LLVMPIPE });
    expect(s).toMatchObject({ active: "cpu", gpu: null, verified: true });
    expect(s.reason).toContain("llvmpipe");
  });

  test("a build that cannot run leaves the choice unverified, with the error", () => {
    const s = confirmAccelerator(unverified("cuda"), { error: "exited 127: libgomp.so.1 missing" });
    expect(s).toMatchObject({ active: "cuda", gpu: "cuda", verified: false });
    expect(s.reason).toContain("libgomp.so.1");
  });

  test("the CPU is confirmed by any list, the GPUs on it ignored", () => {
    expect(confirmAccelerator(unverified("cpu"), { output: LIST_CUDA })).toMatchObject({
      active: "cpu",
      gpu: null,
      device: null,
      verified: true,
    });
  });

  test("positive control: a Metal device does not confirm a Vulkan choice", () => {
    expect(confirmAccelerator(unverified("vulkan"), { output: LIST_METAL }).active).toBe("cpu");
  });
});

describe("detect, then verify with the real binary", () => {
  const t = tempDir("akou-accel-");
  afterAll(() => t.cleanup());

  /**
   * A stand-in llama-server: a Bun script that prints a device list on stdout, as the real one does,
   * run through Bun so it works the same on Windows.
   */
  function fakeLlama(dir: string, listing: string, exit = 0): string {
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, "llama-server.ts");
    writeFileSync(
      bin,
      `if (process.argv[2] !== "--list-devices") process.exit(2);\nprocess.stdout.write(${JSON.stringify(listing)});\nprocess.exit(${exit});\n`,
    );
    return bin;
  }
  const run = (bin: string) => listDevices([process.execPath, bin]);

  test("detect is the setting, the devices and the builds, unverified", () => {
    const s = detectAccelerator(
      "auto",
      renderNode("0x8086", { env: { AKOU_ACCELERATORS: "vulkan,cpu" } }),
    );
    expect(s).toEqual({
      setting: "auto",
      active: "vulkan",
      gpu: "vulkan",
      device: null,
      verified: false,
      available: ["vulkan", "cpu"],
      reason: "an Intel GPU at /dev/dri/renderD128",
    });
  });

  test("the binary: AKOU_LLAMA_SERVER in an image, else the build the best preset unpacked, else none", () => {
    const models = join(t.dir, "models");
    const p = machine("linux-x64", { env: { AKOU_LLAMA_SERVER: "/opt/llama/llama-server" } });
    expect(llamaServerBin(p, models, "vulkan")).toBe("/opt/llama/llama-server");
    const native = machine("linux-x64", { files: {} });
    expect(llamaServerBin(native, models, "vulkan")).toBeNull();
    // Where llama-server.ts unpacks a build: the release's top folder on Linux and macOS.
    const there = join(
      models,
      `llama-server-${LLAMA_RELEASE}-linux-x64-vulkan`,
      "bin",
      `llama-${LLAMA_RELEASE}`,
      "llama-server",
    );
    const withFile = machine("linux-x64", { files: { [there]: "" } });
    expect(llamaServerBin(withFile, models, "vulkan")).toBe(there);
    const mac = join(
      models,
      `llama-server-${LLAMA_RELEASE}-darwin-arm64-metal`,
      "bin",
      `llama-${LLAMA_RELEASE}`,
      "llama-server",
    );
    expect(llamaServerBin(machine("darwin-arm64", { files: { [mac]: "" } }), models, "metal")).toBe(
      mac,
    );
    // Windows' zip has no top folder.
    const win = join(
      models,
      `llama-server-${LLAMA_RELEASE}-win32-x64-cuda`,
      "bin",
      "llama-server.exe",
    );
    expect(llamaServerBin(machine("win32-x64", { files: { [win]: "" } }), models, "cuda")).toBe(
      win,
    );
  });

  test("runs the binary's --list-devices and confirms from its answer", async () => {
    const bin = fakeLlama(join(t.dir, "uhd"), LIST_UHD770);
    expect(await run(bin)).toEqual({ output: LIST_UHD770 });
    const s = await verifyAccelerator(
      detectAccelerator("auto", renderNode("0x8086", { env: { AKOU_ACCELERATORS: "vulkan,cpu" } })),
      bin,
      run,
    );
    expect(s).toMatchObject({
      active: "vulkan",
      device: "Intel(R) UHD Graphics 770 (RPL-S)",
      verified: true,
    });
  });

  test("a binary that fails is an error, not an empty list", async () => {
    const bin = fakeLlama(join(t.dir, "broken"), "", 127);
    const r = await run(bin);
    expect(r.error).toContain("127");
    expect((await listDevices([join(t.dir, "absent", "llama-server")])).error).toBeDefined();
  });

  test("[GPU-1] a binary that hangs is stopped at the deadline, and the error says so", async () => {
    const dir = join(t.dir, "hang");
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, "llama-server.ts");
    writeFileSync(bin, "await Bun.sleep(60_000);\n");
    const r = await listDevices([process.execPath, bin], 500);
    expect(r).toEqual({ error: "llama-server --list-devices gave no answer within 500 ms" });
    // The app's own check: 30 s a try, two tries, 60 s in all.
    expect(DEVICE_CHECK_MS * DEVICE_CHECK_TRIES).toBe(60_000);
  });

  test("[GPU-1] a child of the probe that keeps its stdout open does not hold the answer past the deadline", async () => {
    const dir = join(t.dir, "orphan");
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, "llama-server.ts");
    // The probe starts a child on its own stdout and stderr, then hangs: killing the probe leaves
    // the child holding both pipes open.
    writeFileSync(
      bin,
      `Bun.spawn([process.execPath, "-e", "await Bun.sleep(5_000)"], { stdout: "inherit", stderr: "inherit" });\nawait Bun.sleep(60_000);\n`,
    );
    const start = performance.now();
    const r = await listDevices([process.execPath, bin], 500);
    expect(r).toEqual({ error: "llama-server --list-devices gave no answer within 500 ms" });
    expect(performance.now() - start).toBeLessThan(4_000);
  }, 10_000);

  test("no binary: the state stays as detected", async () => {
    const s = detectAccelerator("auto", machine("darwin-arm64"));
    expect(await verifyAccelerator(s, null)).toEqual(s);
    expect(s).toMatchObject({ active: "metal", gpu: "metal", verified: false });
  });
});

describe("the pinned llama.cpp builds", () => {
  test("every entry is whole: a known platform and backend, pinned by SHA-256 and size, of this release", () => {
    expect(llamaBuildProblems(LLAMA_BUILDS)).toEqual([]);
    for (const b of LLAMA_BUILDS) {
      expect(PLATFORMS).toContain(b.platform);
      expect(ACCELERATORS).toContain(b.accelerator);
      for (const a of b.assets)
        expect(llamaUrl(a)).toStartWith(
          `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RELEASE}/`,
        );
    }
  });

  test("positive control: a bad digest, a duplicate and another release's asset are caught", () => {
    const b = LLAMA_BUILDS[0];
    if (!b) throw new Error("no builds");
    const bad = [
      b,
      b,
      { ...b, accelerator: "vulkan" as const, assets: [{ ...b.assets[0], sha256: "abc" }] },
      {
        ...b,
        accelerator: "cuda" as const,
        assets: [{ ...b.assets[0], name: "llama-b1-bin-ubuntu-x64.tar.gz" }],
      },
    ];
    const problems = llamaBuildProblems(bad as typeof LLAMA_BUILDS).join("\n");
    expect(problems).toContain("duplicate");
    expect(problems).toContain("sha256");
    expect(problems).toContain("release");
  });

  test("every released platform has a CPU build; CUDA builds carry their runtime libraries", () => {
    for (const p of PLATFORMS) expect(llamaBuild(p, "cpu")).not.toBeNull();
    for (const b of LLAMA_BUILDS.filter((x) => x.accelerator === "cuda")) {
      expect(b.assets.map((a) => a.name.startsWith("cudart-"))).toEqual([false, true]);
    }
    // One download serves a Mac both ways: Metal, and the CPU with no layers offloaded.
    expect(llamaBuild("darwin-arm64", "cpu")?.assets).toEqual(
      llamaBuild("darwin-arm64", "metal")?.assets,
    );
    expect(llamaBuild("linux-arm64", "sycl")).toBeNull();
  });
});

describe("one table: what detection offers is what the best preset downloads", () => {
  const runtimes = MODELS.filter(
    (m) => m.serves.includes("runtime") && m.runtime === "llama-server",
  );

  test("every build is a catalog entry with the same files, and every catalog build is in the table", () => {
    for (const b of LLAMA_BUILDS) {
      const entry = runtimes.find((m) => m.id === llamaBuildId(b.platform, b.accelerator));
      expect(entry?.platforms).toEqual([b.platform]);
      expect(entry?.accelerators).toEqual([b.accelerator]);
      expect(entry?.files).toEqual(
        b.assets.map((a) => ({ name: a.name, url: llamaUrl(a), sha256: a.sha256, size: a.size })),
      );
    }
    for (const m of runtimes) {
      const [platform, accelerator] = [m.platforms[0] ?? "", m.accelerators[0] ?? ""];
      expect(llamaBuild(platform, accelerator)).not.toBeNull();
    }
    expect(runtimes).toHaveLength(LLAMA_BUILDS.length);
  });

  test("natively, every backend detection can choose plans that backend's build, with no fallback", () => {
    for (const platform of PLATFORMS) {
      const offered = availableBuilds(machine(platform));
      expect(offered).toEqual(llamaAccelerators(platform));
      for (const a of offered) {
        const plan = llamaPlan({
          setting: a,
          own: [],
          platform,
          detected: detectAccelerator(a, machine(platform)),
        });
        expect({ platform, a, plan: plan.accelerator, note: plan.note }).toEqual({
          platform,
          a,
          plan: a,
          note: undefined,
        });
        expect(plan.build?.id).toBe(llamaBuildId(platform, a));
      }
    }
  });
});

describe("fetching a build", () => {
  let server: ReturnType<typeof Bun.serve> | null = null;
  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  test("downloads each asset, checks it, and unpacks it flat beside llama-server", async () => {
    const t = tempDir("akou-llama-fetch-");
    // Two tarballs, each with one top folder, as the release's are.
    const tar = async (name: string, files: Record<string, string>) => {
      const out = join(t.dir, name);
      await Bun.Archive.write(out, files, { compress: "gzip" });
      const bytes = new Uint8Array(await Bun.file(out).arrayBuffer());
      return {
        name,
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.length,
      };
    };
    const a = await tar("llama.tar.gz", {
      "llama-b0/llama-server": "#!/bin/sh\n",
      "llama-b0/sub/x.txt": "x",
    });
    const c = await tar("cudart.tar.gz", { "cudart-b0/libcudart.so.12": "lib" });
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const name = new URL(req.url).pathname.slice(1);
        const hit = [a, c].find((x) => x.name === name);
        return hit ? new Response(hit.bytes) : new Response("no", { status: 404 });
      },
    });
    const base = `http://127.0.0.1:${server.port}`;
    const dir = join(t.dir, "out");
    const bin = await fetchLlamaBuild(
      {
        platform: "linux-x64",
        accelerator: "cuda",
        assets: [a, c].map(({ name, sha256, size }) => ({ name, sha256, size })),
      },
      dir,
      { base },
    );
    expect(bin).toBe(join(dir, "llama-server"));
    expect(existsSync(join(dir, "sub", "x.txt"))).toBe(true);
    expect(existsSync(join(dir, "libcudart.so.12"))).toBe(true);
    // Nothing of the download is left beside the build.
    expect(existsSync(join(dir, ".download"))).toBe(false);
    t.cleanup();
  });

  test("a digest that does not match leaves nothing unpacked", async () => {
    const t = tempDir("akou-llama-bad-");
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("tampered") });
    const dir = join(t.dir, "out");
    const build = {
      platform: "linux-x64" as const,
      accelerator: "cpu" as const,
      assets: [{ name: "llama.tar.gz", sha256: "0".repeat(64), size: 8 }],
    };
    await expect(
      fetchLlamaBuild(build, dir, { base: `http://127.0.0.1:${server.port}` }),
    ).rejects.toThrow();
    expect(existsSync(join(dir, "llama-server"))).toBe(false);
    t.cleanup();
  });

  test("a backend this platform has no build of is refused by name", async () => {
    await expect(fetchForHost("openvino", "/nonexistent")).rejects.toThrow(
      /no llama-server build for openvino/,
    );
  });

  test("tests and CI never fetch the real release", async () => {
    const b = llamaBuild("linux-x64", "cpu");
    if (!b) throw new Error("no build");
    const t = tempDir("akou-llama-guard-");
    await expect(fetchLlamaBuild(b, join(t.dir, "out"), { env: { CI: "1" } })).rejects.toThrow(
      /downloads are off/,
    );
    t.cleanup();
  });
});

describe("GET /v1/server reports the accelerator", () => {
  const t = tempDir("akou-accel-e2e-");
  const rigs: AppRig[] = [];
  afterAll(async () => {
    for (const r of rigs) await r.close();
    t.cleanup();
  });

  /** A rig on a fake machine whose llama-server prints `listing`. */
  async function rig(
    listing: string,
    o: { settings?: Record<string, unknown>; vendor?: string } = {},
  ) {
    mkdirSync(t.dir, { recursive: true });
    const bin = join(t.dir, `llama-${rigs.length}.ts`);
    writeFileSync(bin, `process.stdout.write(${JSON.stringify(listing)});\n`);
    const r = await appRig({
      settings: o.settings,
      accelerator: {
        probe: renderNode(o.vendor ?? "0x8086", {
          env: { AKOU_ACCELERATORS: "vulkan,cpu", AKOU_LLAMA_SERVER: bin },
        }),
        run: (b) => listDevices([process.execPath, b]),
      },
    });
    rigs.push(r);
    return r;
  }

  /** `/v1/server` once llama-server has answered. */
  async function server(
    r: AppRig,
  ): Promise<Record<string, unknown> & { accelerator: Omit<AcceleratorState, "gpu"> }> {
    for (let i = 0; i < 100; i++) {
      const b = (await r.api("GET", "/server")).body;
      if (b.accelerator?.verified) return b;
      await Bun.sleep(50);
    }
    throw new Error("the accelerator was never verified");
  }

  test("an Intel iGPU the Vulkan build opens: gpu vulkan, with its name", async () => {
    const b = await server(await rig(LIST_UHD770));
    expect(b.gpu).toBe("vulkan");
    expect(b.accelerator).toEqual({
      setting: "auto",
      active: "vulkan",
      device: "Intel(R) UHD Graphics 770 (RPL-S)",
      verified: true,
      available: ["vulkan", "cpu"],
      reason: "an Intel GPU at /dev/dri/renderD128",
    });
    // The best preset's Qwen runs there too: on the image's llama-server, on the Vulkan GPU.
    const engines = b.engines as { id: string; provider: string }[];
    expect(engines.find((e) => e.id === QWEN_ASR)?.provider).toBe("vulkan");
  });

  test("[translate] a translate engine loads on the CPU where Qwen's GPU is Vulkan, auto on Metal", async () => {
    /** The backend the translate spec of a Canary or Whisper job carries. */
    const backend = (r: AppRig, id: string) =>
      (
        r.app as unknown as { jobModels(id: string): { translate?: { backend?: string } } }
      ).jobModels(id).translate?.backend;
    // On an Intel iGPU Vulkan was slower than the CPU for both (asr-architecture.md §4.1).
    const intel = await rig(LIST_UHD770);
    await server(intel);
    expect(backend(intel, CANARY_1B_V2)).toBe("cpu");
    expect(backend(intel, WHISPER_LARGE_V3)).toBe("cpu");
    // asr.accelerator cpu keeps it off a Vulkan device transcribe-cpp's auto would pick.
    expect((await intel.api("PATCH", "/config", { "asr.accelerator": "cpu" })).status).toBe(200);
    expect(backend(intel, WHISPER_LARGE_V3)).toBe("cpu");
    // Apple silicon: transcribe-cpp's auto, which is Metal.
    const mac = await appRig({ accelerator: { probe: machine("darwin-arm64") } });
    rigs.push(mac);
    expect(backend(mac, CANARY_1B_V2)).toBeUndefined();
    expect(mac.app.accelerator()?.active).toBe("metal");
  });

  test("the same box whose build opens nothing: the CPU, and why", async () => {
    const b = await server(await rig(LIST_NONE));
    expect(b.gpu).toBeNull();
    expect(b.accelerator.active).toBe("cpu");
    expect(b.accelerator.reason).toContain("llama-server lists no vulkan device");
    const engines = b.engines as { id: string; provider: string }[];
    expect(engines.find((e) => e.id === QWEN_ASR)?.provider).toBe("cpu");
  });

  /** A rig on an NVIDIA box with the CUDA image, whose llama-server answers `answers` in turn, the last one from then on. */
  async function lateGpu(
    answers: string[],
    o: { setting?: string; retryMs?: number[]; wsl?: boolean } = {},
  ): Promise<{ r: AppRig; asked: () => number }> {
    let asked = 0;
    const r = await appRig({
      settings: { "asr.accelerator": o.setting ?? "cuda" },
      accelerator: {
        // Under WSL2 (#447) the GPU is /dev/dxg with the driver's libcuda, and no /dev/nvidia0; a
        // `--gpus all` container (legacy hook) has that libcuda in the image's libs dir.
        probe: machine("linux-x64", {
          files: o.wsl ? { "/dev/dxg": "" } : { "/dev/nvidia0": "" },
          ...(o.wsl ? { dirs: { "/usr/lib/x86_64-linux-gnu": ["libcuda.so.1"] } } : {}),
          env: { AKOU_ACCELERATORS: "cuda,cpu", AKOU_LLAMA_SERVER: "/opt/llama/llama-server" },
        }),
        run: async () => ({ output: answers[Math.min(asked++, answers.length - 1)] }),
        retryMs: o.retryMs ?? [20, 20, 20],
      },
    });
    rigs.push(r);
    return { r, asked: () => asked };
  }

  /** `/v1/server` once `ok` holds of its accelerator, polled. */
  async function until(r: AppRig, ok: (a: AcceleratorState) => boolean) {
    for (let i = 0; i < 100; i++) {
      const b = (await r.api("GET", "/server")).body;
      if (b.accelerator && ok(b.accelerator)) return b;
      await Bun.sleep(20);
    }
    throw new Error(`never: ${JSON.stringify((await r.api("GET", "/server")).body.accelerator)}`);
  }

  test("[#456] an explicit cuda whose build lists nothing at start is asked again, and switches to the GPU once it appears", async () => {
    const { r, asked } = await lateGpu([LIST_NONE, LIST_NONE, LIST_CUDA]);
    const waiting = await until(r, (a) => a.verified);
    expect(waiting.accelerator.active).toBe("cpu");
    expect(waiting.accelerator.reason).toContain(
      "llama-server lists no cuda device (it lists nothing)",
    );
    expect(waiting.accelerator.reason).toContain("asking again in");
    const b = await until(r, (a) => a.active === "cuda");
    expect(b.gpu).toBe("cuda");
    expect(b.accelerator).toEqual({
      setting: "cuda",
      active: "cuda",
      device: "NVIDIA GeForce RTX 3060",
      verified: true,
      available: ["cuda", "cpu"],
      reason: "asr.accelerator is cuda",
    });
    expect(asked()).toBe(3);
    const engines = b.engines as { id: string; provider: string }[];
    expect(engines.find((e) => e.id === QWEN_ASR)?.provider).toBe("cuda");
    expect(r.logs.some((l) => l.msg.startsWith("accelerator cuda (NVIDIA GeForce RTX 3060)"))).toBe(
      true,
    );
  });

  test("[#456] the checks stop after the last wait, and the reason says the CPU stays", async () => {
    const { r, asked } = await lateGpu([LIST_NONE], { retryMs: [10, 10] });
    const b = await until(r, (a) => a.reason.includes("stays on the CPU"));
    expect(b.accelerator).toMatchObject({ active: "cpu", verified: true });
    expect(asked()).toBe(3);
    await Bun.sleep(80);
    expect(asked()).toBe(3);
  });

  test("[#456] positive control: a build that lists other devices, or auto, is asked once", async () => {
    // A list with devices, none of them CUDA, is a real answer, not a driver still starting.
    const other = await lateGpu([LIST_UHD770, LIST_CUDA]);
    const b = await until(other.r, (a) => a.verified);
    expect(b.accelerator.reason).not.toContain("asking again");
    await Bun.sleep(80);
    expect(other.asked()).toBe(1);
    expect((await other.r.api("GET", "/server")).body.accelerator.active).toBe("cpu");
    // auto read the machine itself; an empty list there is not asked again either.
    const auto = await lateGpu([LIST_NONE, LIST_CUDA], { setting: "auto" });
    await until(auto.r, (a) => a.verified);
    await Bun.sleep(80);
    expect(auto.asked()).toBe(1);
    expect((await auto.r.api("GET", "/server")).body.accelerator.active).toBe("cpu");
  });

  test("[#447] [#456] WSL2: auto finds /dev/dxg and runs CUDA, and an explicit cuda there whose driver is late is asked again", async () => {
    // auto on /dev/dxg alone: CUDA, confirmed by the build, asked once.
    const auto = await lateGpu([LIST_CUDA], { setting: "auto", wsl: true });
    const a = await until(auto.r, (s) => s.verified);
    expect(a.accelerator).toMatchObject({
      setting: "auto",
      active: "cuda",
      device: "NVIDIA GeForce RTX 3060",
      reason: "an NVIDIA GPU at /dev/dxg",
    });
    expect(auto.asked()).toBe(1);
    // An explicit cuda under WSL2 whose driver lists nothing at first gets the #456 retries.
    const late = await lateGpu([LIST_NONE, LIST_CUDA], { wsl: true });
    const b = await until(late.r, (s) => s.active === "cuda");
    expect(b.accelerator.device).toBe("NVIDIA GeForce RTX 3060");
    expect(late.asked()).toBe(2);
  });

  /**
   * A Mac whose llama-server hangs on its first `hangs` runs and then lists its Metal GPU: a cold
   * Metal start under launchd. The test picks which fake runs each time, so a slow runner cannot
   * turn an answer into a hang; a hang is cut by the real `listDevices` deadline.
   */
  async function coldMetal(hangs: number): Promise<{ r: AppRig; asked: () => number }> {
    mkdirSync(t.dir, { recursive: true });
    const n = rigs.length;
    const hang = join(t.dir, `llama-hang-${n}.ts`);
    writeFileSync(hang, "await Bun.sleep(60_000);\n");
    const answer = join(t.dir, `llama-answer-${n}.ts`);
    writeFileSync(answer, `process.stdout.write(${JSON.stringify(LIST_METAL)});\n`);
    let asked = 0;
    const r = await appRig({
      accelerator: {
        probe: machine("darwin-arm64", { env: { AKOU_LLAMA_SERVER: answer } }),
        run: (b) =>
          asked++ < hangs
            ? listDevices([process.execPath, hang], 1_000)
            : listDevices([process.execPath, b], 20_000),
      },
    });
    rigs.push(r);
    return { r, asked: () => asked };
  }

  /** `/v1/server` once the check has written its answer to the log, polled for up to 30 s. */
  async function settled(r: AppRig) {
    for (let i = 0; i < 600; i++) {
      if (r.logs.some((l) => l.msg.startsWith("accelerator metal"))) break;
      await Bun.sleep(50);
    }
    return (await r.api("GET", "/server")).body;
  }

  test("[GPU-1] a check that gives no answer once is made again, and the GPU is verified", async () => {
    const { r, asked } = await coldMetal(1);
    const b = await settled(r);
    expect(b.gpu).toBe("metal");
    expect(b.accelerator).toMatchObject({
      active: "metal",
      device: "Apple M4 Pro",
      verified: true,
    });
    expect(asked()).toBe(2);
    expect(
      r.logs.some((l) =>
        l.msg.includes(
          "accelerator check again: llama-server --list-devices gave no answer within 1000 ms",
        ),
      ),
    ).toBe(true);
  }, 40_000);

  test("[GPU-1] a check that fails once, not by its deadline, is made again too", async () => {
    let asked = 0;
    const r = await appRig({
      accelerator: {
        probe: machine("darwin-arm64", { env: { AKOU_LLAMA_SERVER: "/opt/llama/llama-server" } }),
        run: async () =>
          asked++ === 0
            ? { error: "llama-server --list-devices exited 134: ggml_metal_init failed" }
            : { output: LIST_METAL },
      },
    });
    rigs.push(r);
    const b = await settled(r);
    expect(b.accelerator).toMatchObject({ active: "metal", verified: true });
    expect(asked).toBe(2);
  });

  test("[GPU-1] positive control: a check that never answers stays unverified after two tries, with why", async () => {
    const { r, asked } = await coldMetal(99);
    const b = await settled(r);
    expect(b.accelerator).toMatchObject({ active: "metal", device: null, verified: false });
    expect(b.accelerator.reason).toContain(
      "not verified: llama-server --list-devices gave no answer within 1000 ms",
    );
    expect(asked()).toBe(2);
    await Bun.sleep(200);
    expect(asked()).toBe(2);
  }, 40_000);

  test("[GPU-1] a check that answers at once is made once", async () => {
    const { r, asked } = await coldMetal(0);
    const b = await settled(r);
    expect(b.accelerator).toMatchObject({ active: "metal", verified: true });
    expect(asked()).toBe(1);
  }, 40_000);

  test("[GPU-1] a check whose setting changed while it ran is not made again", async () => {
    let asked = 0;
    let fail: (a: { error: string }) => void = () => {};
    const r = await appRig({
      accelerator: {
        probe: machine("darwin-arm64", { env: { AKOU_LLAMA_SERVER: "/opt/llama/llama-server" } }),
        run: () => {
          asked++;
          // The first Metal check hangs until the test fails it; the CPU check answers at once.
          return asked === 1
            ? new Promise((resolve) => {
                fail = resolve;
              })
            : Promise.resolve({ output: LIST_METAL });
        },
      },
    });
    rigs.push(r);
    expect(asked).toBe(1);
    expect((await r.api("PATCH", "/config", { "asr.accelerator": "cpu" })).status).toBe(200);
    // GET /v1/server plans llama-server, which detects the new setting and asks the build again.
    const cpu = await until(r, (a) => a.setting === "cpu" && a.verified);
    expect(cpu.accelerator.active).toBe("cpu");
    const before = asked;
    fail({ error: "llama-server --list-devices gave no answer within 30000 ms" });
    await Bun.sleep(100);
    // The superseded Metal check ends there: no second try, and the CPU state stays.
    expect(asked).toBe(before);
    expect((await r.api("GET", "/server")).body.accelerator).toMatchObject({
      setting: "cpu",
      verified: true,
    });
  });

  test("a changed asr.accelerator applies to the next Qwen job, with no restart", async () => {
    const r = await rig(LIST_UHD770);
    await server(r);
    const qwen = async () =>
      ((await r.api("GET", "/server")).body.engines as { id: string; provider: string }[]).find(
        (e) => e.id === QWEN_ASR,
      )?.provider;
    expect(await qwen()).toBe("vulkan");
    expect((await r.api("PATCH", "/config", { "asr.accelerator": "cpu" })).status).toBe(200);
    expect(await qwen()).toBe("cpu");
    expect((await r.api("GET", "/server")).body.accelerator.setting).toBe("cpu");
  });

  test("[akou-5an.94.1] a changed asr.accelerator asks the build again, though it is the same binary", async () => {
    mkdirSync(t.dir, { recursive: true });
    const bin = join(t.dir, `llama-asked-${rigs.length}.ts`);
    writeFileSync(bin, `process.stdout.write(${JSON.stringify(LIST_UHD770)});\n`);
    let asked = 0;
    const r = await appRig({
      accelerator: {
        probe: renderNode("0x8086", {
          env: { AKOU_ACCELERATORS: "vulkan,cpu", AKOU_LLAMA_SERVER: bin },
        }),
        run: (b) => {
          asked++;
          return listDevices([process.execPath, b]);
        },
      },
    });
    rigs.push(r);
    await server(r);
    expect(asked).toBe(1);
    // Asked once per binary: the plan that GET /v1/server makes does not ask again.
    await r.api("GET", "/server");
    expect(asked).toBe(1);
    // The image runs one binary for both choices; the new choice is asked about all the same.
    expect((await r.api("PATCH", "/config", { "asr.accelerator": "cpu" })).status).toBe(200);
    const b = await server(r);
    expect(b.accelerator).toMatchObject({ setting: "cpu", active: "cpu", verified: true });
    expect(asked).toBe(2);
  });

  test("asr.accelerator cpu keeps the GPU out of it", async () => {
    const b = await server(await rig(LIST_UHD770, { settings: { "asr.accelerator": "cpu" } }));
    expect(b.gpu).toBeNull();
    expect(b.accelerator).toMatchObject({ setting: "cpu", active: "cpu", device: null });
  });

  test("natively, the build is asked once the best preset has unpacked it, and a GPU it cannot open is the CPU", async () => {
    const models = join(t.dir, "native-models");
    const intel = renderNode("0x8086");
    const r = await appRig({
      settings: { "asr.modelsDir": models },
      accelerator: {
        // The fake machine, plus the real disk for the build the best preset unpacks.
        probe: { ...intel, exists: (p) => intel.exists(p) || existsSync(p) },
        run: (b) => listDevices([process.execPath, b]),
      },
    });
    rigs.push(r);
    const before = (await r.api("GET", "/server")).body;
    expect(before.accelerator).toMatchObject({ active: "vulkan", verified: false });
    // Where extractBuild leaves the Linux build, printing what a box with no Vulkan device prints.
    const bin = join(
      models,
      llamaBuildId("linux-x64", "vulkan"),
      "bin",
      `llama-${LLAMA_RELEASE}`,
      "llama-server",
    );
    mkdirSync(join(bin, ".."), { recursive: true });
    writeFileSync(bin, `process.stdout.write(${JSON.stringify(LIST_NONE)});\n`);
    const b = await server(r);
    expect(b.gpu).toBeNull();
    expect(b.accelerator.active).toBe("cpu");
    expect(b.accelerator.reason).toContain("llama-server lists no vulkan device");
    const engines = b.engines as { id: string; provider: string }[];
    expect(engines.find((e) => e.id === QWEN_ASR)?.provider).toBe("cpu");
  });

  test("a platform with no llama-server build reports why Qwen runs on the CPU", async () => {
    const r = await appRig({ accelerator: { probe: machine("freebsd-x64") } });
    rigs.push(r);
    const b = (await r.api("GET", "/server")).body;
    expect(b.gpu).toBeNull();
    expect(b.accelerator.active).toBe("cpu");
    expect(b.accelerator.reason).toBe(
      "no GPU found; there is no cpu build of llama-server for freebsd-x64, so Qwen runs on the CPU",
    );
  });

  test("the default rig reports no GPU, whatever machine runs the tests", async () => {
    const r = await appRig();
    rigs.push(r);
    const b = (await r.api("GET", "/server")).body;
    expect(b.gpu).toBeNull();
    expect(b.accelerator).toMatchObject({ active: "cpu", verified: false, reason: "no GPU found" });
  });
});
