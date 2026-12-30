/**
 * Builds the desktop app, ad-hoc signed unless a Developer ID is given, into `dist/release/` (docs/DESIGN.md section 9, docs/getting-started.md),
 * on macOS arm64, Windows x64, Linux x64 or Linux arm64, each on its own machine (ElectroBun cannot cross-compile):
 *
 *   bun scripts/build-app.ts [--allow-missing-helper]
 *
 * 1. Every version string equals `package.json`'s (`stamp-version.ts`).
 * 2. The capture helper is built from `native/akou-capture` with `cargo build --locked --release`.
 *    Without that folder the build stops: an app without its helper cannot record.
 *    `--allow-missing-helper` builds anyway, for checking the rest of the bundle before the helper
 *    is merged; the smoke check still reports the helper missing.
 * 3. The browser pages (`dist/ui`) and the two recognition Workers (`dist/workers`), which the
 *    ElectroBun bundler does not produce, are built with Bun's, and the `akou` command line is
 *    compiled into `dist/app-cli` for the app to carry (the akou menu links it into PATH, DK-M6).
 * 4. ElectroBun builds the stable app with the Hutch release its npm package pairs with it, checked
 *    against `PINS` before and after. Proxy variables are removed for Hutch (TRAPS "Hutch cannot
 *    fetch behind a proxy"). The `postBuild` and `postWrap` hooks patch both `Info.plist` files;
 *    Hutch then signs both bundles with `ELECTROBUN_DEVELOPER_ID`, which is `-` (ad-hoc) unless a
 *    Developer ID is given, and notarizes only with a real one and Apple credentials.
 * 5. A DMG of the app and an Applications link, made here as Hutch made it up to 0.24.3 but with
 *    its size given (`dmgSteps`, TRAPS "A DMG too small for the app"), signed like Hutch signed it
 *    and notarized and stapled with a Developer ID, and a zip of the same app are written to
 *    `dist/release/akou-<version>-macos-arm64.{dmg,zip}`, the update feed Hutch makes
 *    (`stable-macos-arm64-update.json` and the bundle it names) beside them, under its own names,
 *    and the diarization helper alone to `dist/release/akou-diarize-<version>-darwin-arm64.tar.gz`,
 *    for a source checkout, signed like the CLI and notarized with a Developer ID (`diarizeSteps`).
 *
 * Nothing here opens the app. `scripts/smoke-app.ts` checks what was built.
 */

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { BUILT, cliBuildPath } from "../electrobun.config.ts";
import pkg from "../package.json" with { type: "json" };
import { writeUi, writeViewCss } from "../src/main/window/bundle.ts";
import {
  compileCli,
  developerId,
  type Env,
  helperSignArgs,
  hostTarget,
  notarizeCli,
} from "./build-cli.ts";
import { bundleName, checkDir, MANIFEST } from "./check-feed.ts";
import { drift, sourceVersion } from "./stamp-version.ts";

/** The toolchain the release is built with (DESIGN 9, ROADMAP M0). */
export const PINS = {
  /** The `electrobun` npm package, which pins the runtime and pairs the Hutch release. */
  electrobun: "2.0.8",
  /** The Hutch release ElectroBun 2.0.8's npm bootstrap pairs with it (`PAIRED_HUTCH_VERSION`). */
  hutch: "0.31.0",
  /** The Bun ElectroBun 2.0.8 bundles as the app's runtime (`Resources/build.json`). */
  appBun: "1.4.4",
} as const;

/**
 * The oldest macOS the app runs on (DESIGN section 9, "Targets": the process tap the helper records
 * the call with, tested from 14.4). `patch-plist.sh` writes it as `LSMinimumSystemVersion`, so an older Mac refuses
 * the app with its own dialog instead of opening it and failing at the first recording.
 */
export const MIN_MACOS = "14.4";

/**
 * The variable ElectroBun's release wrapper reads to exit once it has opened the unpacked app,
 * instead of waiting on its "Installation complete" panel for a click (TRAPS "Minutes to start").
 * `patch-plist.sh … wrapper` writes it into the wrapper's `LSEnvironment`.
 */
export const WRAPPER_AUTOCLOSE = "ELECTROBUN_INSTALLER_UI_AUTOCLOSE";

export const ROOT = join(import.meta.dir, "..");

/** Hutch's name for each machine the desktop app is built on. */
export const DESKTOP_PLATFORMS: Readonly<Record<string, string>> = {
  "darwin-arm64": "macos-arm64",
  "win32-x64": "windows-x64",
  "linux-x64": "linux-x64",
  "linux-arm64": "linux-arm64",
};

/** Hutch's name for this machine, or null where no desktop app is built. */
export function desktopPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
): string | null {
  return DESKTOP_PLATFORMS[`${platform}-${arch}`] ?? null;
}

export const PLATFORM = desktopPlatform() ?? "macos-arm64";
/** Hutch's output for this machine, the app (on macOS the wrapper bundle); Windows is `win-x64` there. */
export const BUILD_DIR = join(
  ROOT,
  "build",
  `stable-${PLATFORM === "windows-x64" ? "win-x64" : PLATFORM}`,
);
/** The app folder Hutch builds on Windows and Linux: a launcher and the packed app. */
export const APP_DIR = join(BUILD_DIR, "akou");
export const ARTIFACTS_DIR = join(ROOT, "artifacts");
export const WRAPPER_APP = join(BUILD_DIR, "akou.app");
export const RELEASE_DIR = join(ROOT, "dist", "release");

/**
 * The release name of `platform`'s app: this machine's by default, since the app is built where it
 * runs. The cask's DMG is always macOS's, whatever builds or tests it (`bump-cask.ts dmgName`).
 */
export function releaseName(version: string, platform: string = PLATFORM): string {
  return `akou-${version}-${platform}`;
}

/** The release name of a Windows or Linux installer Hutch named `<platform>-akou-Setup.<ext>`. */
export function setupName(version: string, hutchName: string): string {
  return `${releaseName(version)}-setup${hutchName.slice(hutchName.indexOf("-Setup.") + 6)}`;
}

/** The release file holding the diarization helper alone. */
export function diarizeArchive(version: string): string {
  return `akou-diarize-${version}-darwin-arm64.tar.gz`;
}

/**
 * The commands that make the diarization helper's release archive from `bin`, a copy of the built
 * helper: sign it the way the CLI is signed (`helperSignArgs`: with a Developer ID, the hardened
 * runtime and a timestamp), verify the signature, then, after notarization when signed, pack it
 * alone at the archive's top. Cargo leaves only the linker's ad-hoc signature, which Gatekeeper
 * refuses on a binary downloaded in a browser (#448); Hutch signs only the app's own copy.
 */
export function diarizeSteps(
  bin: string,
  tgz: string,
  env: Record<string, string | undefined> = process.env,
): { sign: string[][]; pack: string[] } {
  return {
    sign: [
      ["/usr/bin/codesign", ...helperSignArgs(env), bin],
      ["/usr/bin/codesign", "--verify", "--strict", bin],
    ],
    pack: ["tar", "-czf", tgz, "-C", dirname(bin), basename(bin)],
  };
}

/** The DMG's volume name: the app's, as Hutch named it. */
export const DMG_VOLUME = "akou";

/** The DMG's size in MiB for an app of `bytes`: a fifth more, and 32 MiB for the file system. */
export function dmgSizeMb(bytes: number): number {
  return Math.ceil((bytes * 1.2) / 2 ** 20) + 32;
}

/**
 * The commands that make the DMG from `staging` (the app and an Applications link) and sign it.
 * Hutch 0.31.0's `hdiutil create -srcfolder` lets hdiutil size the image, and for akou's wrapper
 * the image came out too small ("No space left on device" copying the packed app), so the size is
 * given here and the file system is HFS+, whose room for a given size is known. The compressed
 * image does not grow with the free room. Signed as Hutch signed it: the Developer ID with a
 * timestamp, ad-hoc without one; no hardened runtime, which is for code.
 */
export function dmgSteps(
  staging: string,
  dmg: string,
  bytes: number,
  env: Env = process.env,
): { create: string[]; sign: string[][] } {
  const id = developerId(env);
  return {
    create: [
      "hdiutil",
      "create",
      "-volname",
      DMG_VOLUME,
      "-srcfolder",
      staging,
      "-fs",
      "HFS+",
      "-size",
      `${dmgSizeMb(bytes)}m`,
      "-ov",
      "-format",
      "ULFO",
      dmg,
    ],
    sign: [
      [
        "/usr/bin/codesign",
        "--force",
        ...(id === null ? ["-s", "-"] : ["--timestamp", "-s", id]),
        dmg,
      ],
      ["/usr/bin/codesign", "--verify", "--verbose=2", dmg],
    ],
  };
}

/** The bytes of every file under `dir`, links counted as links and never followed. */
export function treeBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    total += st.isDirectory() ? treeBytes(p) : st.size;
  }
  return total;
}

/** `PAIRED_HUTCH_VERSION` in the installed `electrobun` npm bootstrap, or null. */
export function pairedHutch(root: string = ROOT): string | null {
  const file = join(root, "node_modules", "electrobun", "bin", "resolve-hutch.cjs");
  if (!existsSync(file)) return null;
  return /const PAIRED_HUTCH_VERSION = "([^"]+)";/.exec(readFileSync(file, "utf8"))?.[1] ?? null;
}

/** The Hutch release the bootstrap cached and ran, from its `hutch-release.json`, or null. */
export function cachedHutch(env: Record<string, string | undefined> = process.env): string | null {
  const home = env.HUTCH_HOME ?? env.DASH_HOME ?? join(homedir(), ".hutch");
  const file = join(home, "npm", "electrobun", PINS.electrobun, PLATFORM, "hutch-release.json");
  if (!existsSync(file)) return null;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}

/**
 * The environment Hutch runs in: no proxy variables, no update check, and an ad-hoc signing
 * identity unless a Developer ID is given. On Windows, Windows' own `tar` comes first on `PATH`:
 * Hutch unpacks its toolchains with `tar`, and Git's GNU tar, first on a runner's `PATH`, reads a
 * drive letter such as `D:` as a remote host.
 */
export function hutchEnv(
  env: Record<string, string | undefined>,
  platform: string = process.platform,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || /^(https?|all)_proxy$/i.test(k)) continue;
    out[k] = v;
  }
  out.HUTCH_NO_UPDATE_CHECK = "1";
  if (!out.ELECTROBUN_DEVELOPER_ID) out.ELECTROBUN_DEVELOPER_ID = "-";
  if (platform === "win32") {
    const key = Object.keys(out).find((k) => k.toUpperCase() === "PATH") ?? "Path";
    const system32 = `${out.SystemRoot ?? "C:\\Windows"}\\System32`;
    out[key] = out[key] ? `${system32};${out[key]}` : system32;
  }
  return out;
}

function fail(msg: string): never {
  console.error(`build-app: ${msg}`);
  process.exit(1);
}

function run(cmd: string[], env: Record<string, string | undefined> = process.env): void {
  console.log(`build-app: $ ${cmd.join(" ")}`);
  const r = spawnSync(cmd[0] as string, cmd.slice(1), {
    cwd: ROOT,
    env: env as NodeJS.ProcessEnv,
    stdio: "inherit",
  });
  if (r.status !== 0) fail(`${cmd[0]} exited ${r.status ?? r.signal}`);
}

/** Every file under `dir`, with its size, for the build log. */
function listTree(dir: string): void {
  if (!existsSync(dir)) {
    console.log(`build-app: ${dir} does not exist`);
    return;
  }
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const p = join(f.parentPath, f.name);
    console.log(`build-app: ${f.isDirectory() ? "dir " : statSync(p).size} ${p}`);
  }
}

async function main(argv: string[]): Promise<void> {
  if (desktopPlatform() === null) {
    fail(
      `the app is built on ${Object.keys(DESKTOP_PLATFORMS).join(", ")} only (ElectroBun cannot cross-compile); this is ${process.platform}-${process.arch}`,
    );
  }
  const allowMissingHelper = argv.includes("--allow-missing-helper");
  const version = sourceVersion(ROOT);

  // 1. One version.
  const drifted = drift(ROOT, version);
  if (drifted.length > 0) {
    fail(
      `version drift: ${drifted.map((d) => `${d.file} says ${d.version}`).join("; ")}; run bun scripts/stamp-version.ts`,
    );
  }

  // The toolchain pins, before anything is fetched.
  if (pkg.devDependencies.electrobun !== PINS.electrobun) {
    fail(
      `package.json pins electrobun ${pkg.devDependencies.electrobun}, the release pins ${PINS.electrobun}`,
    );
  }
  const paired = pairedHutch();
  if (paired !== PINS.hutch) {
    fail(
      `the electrobun bootstrap pairs Hutch ${paired ?? "(not installed: run bun install)"}, the release pins ${PINS.hutch}`,
    );
  }

  // 2. The capture helper.
  const manifest = join(ROOT, "native", "akou-capture", "Cargo.toml");
  if (existsSync(manifest)) {
    run(["cargo", "build", "--locked", "--release", "--manifest-path", manifest]);
  } else if (allowMissingHelper) {
    console.warn("build-app: native/akou-capture is absent; building WITHOUT the capture helper");
  } else {
    fail(
      "native/akou-capture is not in this tree, so there is no capture helper to ship. Merge the helper first, or pass --allow-missing-helper to check the rest of the bundle",
    );
  }

  // The diarization helper (Nemotron on ONNX Runtime). cargo fetches ONNX Runtime's prebuilt
  // static library for the target the first time.
  const diarize = join(ROOT, "native", "akou-diarize", "Cargo.toml");
  if (existsSync(diarize))
    run(["cargo", "build", "--locked", "--release", "--manifest-path", diarize]);

  // 3. The pieces Hutch's bundler does not make.
  rmSync(join(ROOT, "dist", "ui"), { recursive: true, force: true });
  await writeUi(join(ROOT, BUILT.ui));
  writeViewCss(join(ROOT, BUILT.css));
  for (const out of BUILT.workers) {
    const name = out.split("/").pop()?.replace(/\.js$/, "") as string;
    const r = await Bun.build({
      entrypoints: [join(ROOT, "src", "main", "asr", `${name}.ts`)],
      target: "bun",
      format: "esm",
      // Loaded at run time from the bundle's own node_modules, beside the Workers.
      external: ["sherpa-onnx-node", "transcribe-cpp"],
    });
    if (!r.success || !r.outputs[0]) fail(`the ${name} bundle failed: ${r.logs.join("; ")}`);
    await Bun.write(join(ROOT, out), r.outputs[0]);
  }

  rmSync(join(ROOT, "dist", "app-cli"), { recursive: true, force: true });
  mkdirSync(join(ROOT, "dist", "app-cli"), { recursive: true });
  compileCli(join(ROOT, cliBuildPath()), hostTarget() as string, version);

  // 4. ElectroBun, through the paired Hutch.
  rmSync(join(ROOT, "build"), { recursive: true, force: true });
  rmSync(join(ROOT, "artifacts"), { recursive: true, force: true });
  run(
    [
      process.execPath,
      join(ROOT, "node_modules", "electrobun", "bin", "electrobun.cjs"),
      "build",
      "--env=stable",
    ],
    hutchEnv(process.env),
  );
  const ran = cachedHutch();
  if (ran !== PINS.hutch)
    fail(`the build ran Hutch ${ran ?? "(unknown)"}, the release pins ${PINS.hutch}`);
  if (process.platform !== "darwin") {
    for (const dir of [BUILD_DIR, ARTIFACTS_DIR]) listTree(dir);
    // The installer Hutch makes, under the release's name. Not published (release.yml): Linux
    // ships the packages `package-linux.ts` makes from the same build, Windows nothing yet.
    const setup = existsSync(ARTIFACTS_DIR)
      ? readdirSync(ARTIFACTS_DIR).filter((f) => f.includes("-Setup."))
      : [];
    if (setup.length !== 1) {
      fail(`expected one installer in ${ARTIFACTS_DIR}, found ${setup.join(", ") || "none"}`);
    }
    const from = setup[0] as string;
    const to = setupName(version, from);
    mkdirSync(RELEASE_DIR, { recursive: true });
    copyFileSync(join(ARTIFACTS_DIR, from), join(RELEASE_DIR, to));
    console.log(`build-app: ${to} is in ${RELEASE_DIR} (Hutch ${ran}, unsigned)`);
    return;
  }
  if (!existsSync(WRAPPER_APP)) fail(`no app at ${WRAPPER_APP}`);

  // 5. The release files. The DMG first: the app and an Applications link, as Hutch laid it out.
  mkdirSync(RELEASE_DIR, { recursive: true });
  const name = releaseName(version);
  const stagingDir = join(BUILD_DIR, ".dmg-staging");
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });
  run(["/usr/bin/ditto", WRAPPER_APP, join(stagingDir, basename(WRAPPER_APP))]);
  symlinkSync("/Applications", join(stagingDir, "Applications"));
  const dmg = join(RELEASE_DIR, `${name}.dmg`);
  rmSync(dmg, { force: true });
  const dmgCmds = dmgSteps(stagingDir, dmg, treeBytes(stagingDir));
  run(dmgCmds.create);
  rmSync(stagingDir, { recursive: true, force: true });
  for (const cmd of dmgCmds.sign) run(cmd);
  if (developerId() !== null) {
    notarizeCli(dmg, process.env, "the DMG");
    run(["xcrun", "stapler", "staple", dmg]);
    run(["xcrun", "stapler", "validate", dmg]);
  }
  rmSync(join(RELEASE_DIR, `${name}.zip`), { force: true });
  run([
    "/usr/bin/ditto",
    "-c",
    "-k",
    "--sequesterRsrc",
    "--keepParent",
    WRAPPER_APP,
    join(RELEASE_DIR, `${name}.zip`),
  ]);
  // The update feed (docs/CI-CD.md CI-23): the manifest the updater reads and the bundle it names,
  // under Hutch's own names, since the manifest and the updater use them.
  const feed = checkDir(join(ROOT, "artifacts"), version);
  if (feed.length > 0) fail(`the update feed: ${feed.join("; ")}`);
  const feedManifest = join(ROOT, "artifacts", MANIFEST);
  const bundle = bundleName(JSON.parse(readFileSync(feedManifest, "utf8"))) as string;
  copyFileSync(feedManifest, join(RELEASE_DIR, MANIFEST));
  copyFileSync(join(ROOT, "artifacts", bundle), join(RELEASE_DIR, bundle));
  // The diarization helper on its own, the binary at the archive's top: a server run from a source
  // checkout has no app to carry it (akou-5an.110). Signed and notarized like the CLI (#448). No
  // AppleDouble files beside it.
  const helper = join(ROOT, "native", "akou-diarize", "target", "release", "akou-diarize");
  if (existsSync(helper)) {
    const stage = join(ROOT, "dist", "diarize");
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    const bin = join(stage, "akou-diarize");
    copyFileSync(helper, bin);
    const tgz = join(RELEASE_DIR, diarizeArchive(version));
    rmSync(tgz, { force: true });
    const steps = diarizeSteps(bin, tgz);
    for (const cmd of steps.sign) run(cmd);
    if (developerId() !== null) notarizeCli(bin, process.env, "the diarization helper");
    run(steps.pack, { ...process.env, COPYFILE_DISABLE: "1" });
  }
  const id = hutchEnv(process.env).ELECTROBUN_DEVELOPER_ID;
  const signed = id === "-" ? "ad-hoc signed, not notarized" : `signed by ${id}`;
  console.log(
    `build-app: ${name}.dmg and ${name}.zip are in ${RELEASE_DIR} (Hutch ${ran}, ${signed})`,
  );
}

if (import.meta.main) await main(process.argv.slice(2));
