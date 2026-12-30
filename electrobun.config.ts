/**
 * The desktop build (docs/DESIGN.md sections 1.2 and 9): ElectroBun 2.0.8, pinned by the
 * `electrobun` dev dependency, which pairs it with Hutch 0.31.0, with the real Bun main process
 * (`build.mainProcess: "bun"`), because sherpa-onnx-node and the capture addon were measured to load
 * there and not in Cottontail's Workers. `scripts/build-app.ts` is the one way to build it.
 *
 * - The main process is `src/main/window/main.ts` (the app plus the tray, hotkey and window); the
 *   window's view is `src/ui/window.ts` with the same `index.html` and `theme.css` the browser
 *   loads, and the floating indicator's is `src/ui/indicator-window.ts` with `indicator.html`.
 *   Dictation's pill and draft box are two more small views, `dictation-pill-window.ts` and
 *   `dictation-draft-window.ts`, with `pill.html` and `draft.html` (docs/ux/DICTATION.md).
 * - Hutch bundles the main process into `Resources/app/bun/index.js` and copies nothing else the
 *   app reads at run time, so everything it loads by path is listed in `build.copy`, beside that
 *   file (TRAPS "Native libraries missing from the bundle"):
 *   - sherpa-onnx-node and its platform package under `bun/node_modules`, where the app's
 *     `createRequire` finds them; the `.node` file links its two libraries through `@rpath` with an
 *     `@loader_path` rpath, so they sit beside it in the platform package;
 *   - transcribe-cpp, koffi and their two platform packages beside them, the same way;
 *   - the two recognition Workers, the browser pages and the `akou` command line (a
 *     `bun build --compile` binary the akou menu links into PATH), which `build-app.ts` builds
 *     first;
 *   - the shipped note templates and ask presets;
 *   - the tray icons (`scripts/tray-icons.ts`), which the tray loads by path;
 *   - the capture helper from `native/akou-capture` and the diarization helper from
 *     `native/akou-diarize` (Nemotron on a statically linked ONNX Runtime; no library beside it).
 *   Built pieces are listed only once built; `build-app.ts` builds them and the smoke check proves
 *   each is in the bundle.
 * - Hutch writes `Info.plist` from a fixed table without `NSAudioCaptureUsageDescription`. The app
 *   that runs is the inner bundle the stable wrapper extracts, so `postBuild` patches the inner
 *   plist before Hutch signs and packs it, and `postWrap` patches the wrapper's before Hutch signs
 *   it (TRAPS "Info.plist cannot carry the system-audio usage string").
 * - Hutch signs every Mach-O file in both bundles (the helper, the `.node` file and sherpa's
 *   libraries included), then each bundle, with the hardened runtime and the entitlements below,
 *   using the identity in `ELECTROBUN_DEVELOPER_ID`. A release passes the Developer ID and Apple
 *   credentials, so Hutch signs and notarizes (scripts/release-checklist.md, "Signing").
 *   `build-app.ts` sets it to `-`, an ad-hoc signature, when no Developer ID is given (a local
 *   build, a pull request's dry run): unsigned but sealed, so `codesign --verify --deep --strict`
 *   holds and macOS offers "Open Anyway" rather than calling the app damaged.
 * - The bundle id is stable, so with the Developer ID signature grants survive updates (an ad-hoc
 *   signed build may ask again: docs/getting-started.md, "Permissions"); the capture helper
 *   excludes every process it is responsible for, the WebKit GPU helper that plays the window's
 *   audio included.
 * - No CEF: the system webview on every OS.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ElectrobunConfig } from "electrobun";
import pkg from "./package.json" with { type: "json" };
import { BUNDLE_ID } from "./src/main/app-info.ts";

/** Where Hutch puts the bundled main process, and so everything it loads by path. */
export const MAIN_OUT = "bun";

/** The libraries sherpa-onnx's addon loads, per platform package (`otool -L`, `ldd`, the DLLs beside it). */
export const SHERPA_LIBS: Readonly<Record<string, readonly string[]>> = {
  darwin: ["libsherpa-onnx-c-api.dylib", "libonnxruntime.dylib"],
  linux: ["libsherpa-onnx-c-api.so", "libonnxruntime.so"],
  // ONNX Runtime loads its shared provider library from beside itself on Windows.
  win32: ["sherpa-onnx-c-api.dll", "onnxruntime.dll", "onnxruntime_providers_shared.dll"],
};

/** Where the build steps before Hutch leave their output (`scripts/build-app.ts`). */
export const BUILT = {
  ui: "dist/ui",
  /** The windows' stylesheets, with the themes' colours put before each. */
  css: "dist/css",
  workers: ["dist/workers/live-worker.js", "dist/workers/finalize-worker.js"],
  /** The `akou` command the app carries, for "Install Command-Line Tool…" (DK-M6). */
  cli: "dist/app-cli/akou",
} as const;

/**
 * Where the app's updater reads `stable-macos-arm64-update.json` and the bundle it names
 * (docs/CI-CD.md CI-23): the assets of one fixed release, `update-feed`, which every tagged release
 * replaces. Not `releases/latest/download`: GitHub's latest release skips prereleases, and every
 * 0.x release is one.
 */
export const FEED_TAG = "update-feed";
export const UPDATE_FEED = `https://github.com/GeiserX/akou/releases/download/${FEED_TAG}`;

type Exists = (path: string) => boolean;

/**
 * Is a project file there? Hutch evaluates this config from a temporary folder, so a relative
 * path is resolved against the config's own place, never the working directory.
 */
const projectFileExists: Exists = (path) =>
  existsSync(fileURLToPath(new URL(path, import.meta.url)));

/** The Rust helpers the app runs, each its own crate under `native/`. */
export const HELPERS = ["akou-capture", "akou-diarize"] as const;

/** Where `cargo build --release` puts a helper. */
export function helperBuildPath(
  platform: string = process.platform,
  name: (typeof HELPERS)[number] = "akou-capture",
): string {
  return `native/${name}/target/release/${name}${platform === "win32" ? ".exe" : ""}`;
}

/** The helpers beside the main process, each once it has been built. */
export function helperCopies(
  platform: string = process.platform,
  exists: Exists = projectFileExists,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of HELPERS) {
    const src = helperBuildPath(platform, name);
    if (exists(src)) out[src] = `${MAIN_OUT}/${src.split("/").pop()}`;
  }
  return out;
}

/** Where `build-app.ts` compiles the command line the app carries: `akou.exe` on Windows. */
export function cliBuildPath(platform: string = process.platform): string {
  return `${BUILT.cli}${platform === "win32" ? ".exe" : ""}`;
}

/** The Workers, the browser pages and the command line beside the main process, once built. */
export function builtCopies(
  exists: Exists = projectFileExists,
  platform: string = process.platform,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (exists(`${BUILT.ui}/index.js`)) out[BUILT.ui] = `${MAIN_OUT}/ui`;
  const cli = cliBuildPath(platform);
  if (exists(cli)) out[cli] = `${MAIN_OUT}/${cli.split("/").pop()}`;
  for (const w of BUILT.workers) {
    if (exists(w)) out[w] = `${MAIN_OUT}/${w.split("/").pop()}`;
  }
  return out;
}

/** sherpa-onnx-node and the platform package whose `.node` file and libraries it loads. */
export function sherpaCopies(platform: string, arch: string): Record<string, string> {
  const libs = SHERPA_LIBS[platform];
  if (!libs) return {};
  const pkgName = `sherpa-onnx-${platform === "win32" ? "win" : platform}-${arch}`;
  const out: Record<string, string> = {
    "node_modules/sherpa-onnx-node": `${MAIN_OUT}/node_modules/sherpa-onnx-node`,
  };
  for (const f of ["package.json", "sherpa-onnx.node", ...libs]) {
    out[`node_modules/${pkgName}/${f}`] = `${MAIN_OUT}/node_modules/${pkgName}/${f}`;
  }
  return out;
}

/** transcribe-cpp's native package per platform (its loader's `<platform>-<arch>` tuple). */
export const TRANSCRIBE_CPP_PACKAGES: Readonly<Record<string, string>> = {
  "darwin-arm64": "darwin-arm64-metal",
};

/**
 * transcribe-cpp (Whisper and Canary, src/main/asr/transcribe-cpp.ts) and what it loads at run
 * time, whole, under `bun/node_modules`: the binding, koffi and koffi's platform package (the
 * `.node` file), and the platform package whose library and ggml backends sit side by side, where
 * the binding's `artifactDir()` finds them.
 */
export function transcribeCppCopies(platform: string, arch: string): Record<string, string> {
  const pkg = TRANSCRIBE_CPP_PACKAGES[`${platform}-${arch}`];
  if (!pkg) return {};
  const out: Record<string, string> = {};
  for (const dir of [
    "transcribe-cpp",
    "koffi",
    `@koromix/koffi-${platform}-${arch}`,
    `@transcribe-cpp/${pkg}`,
  ]) {
    out[`node_modules/${dir}`] = `${MAIN_OUT}/node_modules/${dir}`;
  }
  return out;
}

/**
 * Signing needs an identity (`-` is ad-hoc); notarization needs a real Developer ID and Apple
 * credentials.
 */
export function signing(env: Record<string, string | undefined> = process.env): {
  codesign: boolean;
  notarize: boolean;
} {
  const id = env.ELECTROBUN_DEVELOPER_ID ?? "";
  const codesign = id !== "";
  const apple =
    (!!env.ELECTROBUN_APPLEAPIKEY && !!env.ELECTROBUN_APPLEAPIISSUER) ||
    (!!env.ELECTROBUN_APPLEID && !!env.ELECTROBUN_APPLEIDPASS && !!env.ELECTROBUN_TEAMID);
  return { codesign, notarize: codesign && id !== "-" && apple };
}

export default {
  app: {
    name: "akou",
    identifier: BUNDLE_ID,
    version: pkg.version,
    description: "Record your calls locally, see them live, and question them while they run.",
  },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/main/window/main.ts" },
    views: {
      main: { entrypoint: "src/ui/window.ts", format: "esm" },
      // The floating indicator (DK-F1): its own small page, no transcript.
      indicator: { entrypoint: "src/ui/indicator-window.ts", format: "esm" },
      // The dictation pill (DC-O1) and the draft box (DC-S1): no text in the pill (DC-D2).
      pill: { entrypoint: "src/ui/dictation-pill-window.ts", format: "esm" },
      draft: { entrypoint: "src/ui/dictation-draft-window.ts", format: "esm" },
    },
    copy: {
      "src/ui/index.html": "views/main/index.html",
      [`${BUILT.css}/theme.css`]: "views/main/theme.css",
      "src/ui/indicator.html": "views/indicator/index.html",
      [`${BUILT.css}/indicator.css`]: "views/indicator/indicator.css",
      "src/ui/pill.html": "views/pill/index.html",
      [`${BUILT.css}/pill.css`]: "views/pill/pill.css",
      "src/ui/draft.html": "views/draft/index.html",
      [`${BUILT.css}/draft.css`]: "views/draft/draft.css",
      "src/main/notes/templates": `${MAIN_OUT}/templates`,
      "src/main/notes/presets": `${MAIN_OUT}/presets`,
      "src/main/vocab/dictionaries": `${MAIN_OUT}/dictionaries`,
      "src/main/window/tray": `${MAIN_OUT}/tray`,
      // The licence and the third-party credits, which the bundled word lists' CC BY-SA 4.0 and
      // the linked crates want to travel with the app.
      NOTICE: `${MAIN_OUT}/NOTICE`,
      LICENSE: `${MAIN_OUT}/LICENSE`,
      ...sherpaCopies(process.platform, process.arch),
      ...transcribeCppCopies(process.platform, process.arch),
      ...builtCopies(),
      ...helperCopies(),
    },
    mac: {
      ...signing(),
      bundleCEF: false,
      defaultRenderer: "native",
      // The app icon, rendered from assets/brand/akou-app-icon.svg by scripts/app-icon.ts; Hutch
      // turns the iconset into AppIcon.icns with iconutil.
      icons: "assets/brand/akou.iconset",
      entitlements: { "com.apple.security.device.audio-input": true },
      // `build-app.ts` makes the DMG: Hutch 0.31.0's sizes its image too small for the wrapper and
      // fails with "No space left on device" (TRAPS "A DMG too small for the app").
      createDmg: false,
    },
    win: { bundleCEF: false, defaultRenderer: "native" },
    linux: { bundleCEF: false, defaultRenderer: "native" },
  },
  // No delta patches: the updater falls back to the full bundle, and a patch would make every
  // packaging dry run download the previous bundle to diff against.
  release: { baseUrl: UPDATE_FEED, generatePatch: false },
  // A tray app: closing the window never quits it.
  runtime: { exitOnLastWindowClosed: false },
  scripts: { postBuild: "./scripts/post-build.ts", postWrap: "./scripts/post-wrap.ts" },
} satisfies ElectrobunConfig;
