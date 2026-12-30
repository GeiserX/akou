/**
 * Packs the built Linux app into the two files a desktop opens, a `.deb` and an `.rpm`
 * (docs/DESIGN.md section 9), on the machine that built it, after `scripts/build-app.ts`:
 *
 *   bun scripts/package-linux.ts        # needs dpkg-deb and rpmbuild
 *
 * Both hold the same tree: the app Hutch built, unpacked, in `/usr/lib/akou`; the `akou` command as
 * a link into it; a desktop entry; the icons; the licence and the credits.
 *
 * Why these two and no AppImage: ElectroBun's window library links WebKitGTK 4.1, GTK 3 and
 * Ayatana AppIndicator, and every distribution akou supports packages all three. The package
 * manager brings them and keeps them patched, the app starts with nothing to unpack or mount, and
 * no FUSE is needed. An AppImage would carry its own copy of a browser engine, or stop on the first
 * machine without one.
 *
 * The files only Hutch's own updater and uninstaller use are left out: the package manager does
 * both jobs, and the installed folder belongs to root.
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RELEASE_DIR, ROOT, releaseName } from "./build-app.ts";
import { unpackApp } from "./smoke-app.ts";
import { sourceVersion } from "./stamp-version.ts";

export const PREFIX = "/usr/lib/akou";
export const LAUNCHER = `${PREFIX}/bin/launcher`;
export const SUMMARY = "Record calls on this computer, read them live and ask about them";
const DESCRIPTION = [
  "akou records a call's microphone and system audio, transcribes both on this",
  "computer while the call runs, and answers questions about it. Nothing leaves the",
  "computer unless you choose a cloud provider.",
];
export const HOMEPAGE = "https://geiserx.github.io/akou/";
export const MAINTAINER = "GeiserX <9169332+GeiserX@users.noreply.github.com>";

/** What Hutch's self-updater and self-uninstaller use, and its own desktop entry. */
export const LEFT_OUT = [
  "Resources/uninstall",
  "bin/bspatch",
  "bin/zig-zstd",
  "akou.desktop",
] as const;

/** Each architecture's name in a Debian and an RPM package. */
export const ARCHES: Readonly<Record<string, { deb: string; rpm: string }>> = {
  x64: { deb: "amd64", rpm: "x86_64" },
  arm64: { deb: "arm64", rpm: "aarch64" },
};

/**
 * What the app's binaries link (`ldd`, checked on every distribution by scripts/linux/check.sh).
 * The C library floor is the capture helper's, built on Ubuntu 24.04.
 */
export const DEB_DEPENDS = [
  "libc6 (>= 2.39)",
  "libstdc++6 (>= 13.2)",
  "libgcc-s1",
  "libgtk-3-0t64 | libgtk-3-0",
  "libwebkit2gtk-4.1-0",
  "libayatana-appindicator3-1",
] as const;
/** By library name, not package name, so one file fits every RPM distribution that has them. */
export const RPM_REQUIRES = [
  "libc.so.6(GLIBC_2.39)(64bit)",
  "libstdc++.so.6(GLIBCXX_3.4.32)(64bit)",
  "libgcc_s.so.1()(64bit)",
  "libgtk-3.so.0()(64bit)",
  "libwebkit2gtk-4.1.so.0()(64bit)",
  "libayatana-appindicator3.so.1()(64bit)",
] as const;
/**
 * A sound server to record from, XWayland for the window on Wayland, links in the browser, and
 * `gdbus`, which reads the desktop's light or dark (Fedora and Arch ship it in glib2 itself).
 */
export const DEB_RECOMMENDS = [
  "pipewire-pulse | pulseaudio",
  "xwayland",
  "xdg-utils",
  "libglib2.0-bin",
] as const;
export const RPM_RECOMMENDS = [
  "pulseaudio-daemon",
  "xorg-x11-server-Xwayland",
  "xdg-utils",
] as const;

/**
 * `1.9.0-rc.1` as both package managers order it: `1.9.0~rc.1`, before `1.9.0`. Any later hyphen
 * becomes a dot, since a hyphen starts the revision in a Debian version and is refused in an RPM one.
 */
export function packageVersion(version: string): string {
  return version.replace("-", "~").replaceAll("-", ".");
}

export function debName(version: string): string {
  return `${releaseName(version, `linux-${process.arch}`)}.deb`;
}
export function rpmName(version: string): string {
  return `${releaseName(version, `linux-${process.arch}`)}.rpm`;
}

/** The entry in the applications menu. `StartupWMClass` is the class ElectroBun gives the window. */
export function desktopEntry(): string {
  return `[Desktop Entry]
Type=Application
Version=1.0
Name=akou
GenericName=Call recorder
Comment=${SUMMARY}
Exec=${LAUNCHER}
Icon=akou
Terminal=false
StartupWMClass=akou
Categories=AudioVideo;Audio;Recorder;
Keywords=call;meeting;record;transcript;transcribe;dictation;
`;
}

export function debControl(version: string, arch: string, installedKb: number): string {
  return `Package: akou
Version: ${packageVersion(version)}
Architecture: ${arch}
Maintainer: ${MAINTAINER}
Installed-Size: ${installedKb}
Depends: ${DEB_DEPENDS.join(", ")}
Recommends: ${DEB_RECOMMENDS.join(", ")}
Section: sound
Priority: optional
Homepage: ${HOMEPAGE}
Description: ${SUMMARY}
${DESCRIPTION.map((l) => ` ${l}`).join("\n")}
`;
}

/**
 * The spec over an already staged tree. Every step of rpmbuild that rewrites a binary is off: a
 * stripped `akou` command or Bun loses the program appended to it.
 */
export function rpmSpec(version: string, arch: string, tree: string): string {
  return `%global debug_package %{nil}
%global __os_install_post %{nil}
%global _build_id_links none
%global _binary_payload w19T0.zstdio
Name: akou
Version: ${packageVersion(version)}
Release: 1
Summary: ${SUMMARY}
License: GPL-3.0-or-later
URL: ${HOMEPAGE}
BuildArch: ${arch}
AutoReqProv: no
${RPM_REQUIRES.map((r) => `Requires: ${r}`).join("\n")}
${RPM_RECOMMENDS.map((r) => `Recommends: ${r}`).join("\n")}

%description
${DESCRIPTION.join("\n")}

%install
mkdir -p %{buildroot}
cp -a ${tree}/. %{buildroot}/

%files
%defattr(-,root,root,-)
${PREFIX}
/usr/bin/akou
/usr/share/applications/akou.desktop
/usr/share/icons/hicolor/*/apps/akou.png
/usr/share/icons/hicolor/scalable/apps/akou.svg
%doc /usr/share/doc/akou
`;
}

function fail(msg: string): never {
  console.error(`package-linux: ${msg}`);
  process.exit(1);
}

function run(cmd: readonly string[]): void {
  console.log(`$ ${cmd.join(" ")}`);
  const r = spawnSync(cmd[0] as string, cmd.slice(1), { stdio: "inherit" });
  if (r.status !== 0) fail(`${cmd[0]} exited ${r.status ?? r.signal ?? r.error?.message}`);
}

/** Folders and programs 755, other files 644: what a build machine's umask left never ships. */
function openModes(dir: string): number {
  let bytes = 0;
  chmodSync(dir, 0o755);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) bytes += openModes(path);
    else {
      const st = lstatSync(path);
      bytes += st.size;
      chmodSync(path, st.mode & 0o100 ? 0o755 : 0o644);
    }
  }
  return bytes;
}

/** The file `main.js` imports first: it picks the window's display server (DK-W1). */
export const PRELUDE = "linux-prelude.js";
const BUILT = "// @bun\n";

/** Adds the prelude to the unpacked app, as the first thing ElectroBun's `main.js` runs. */
export async function addPrelude(app: string): Promise<void> {
  const main = join(app, "Resources", "main.js");
  const code = readFileSync(main, "utf8");
  if (!code.startsWith(BUILT)) throw new Error("ElectroBun's main.js no longer starts as expected");
  const built = await Bun.build({
    entrypoints: [join(ROOT, "src", "main", "window", "linux-prelude.ts")],
    target: "bun",
  });
  const out = built.outputs[0];
  if (!built.success || !out)
    throw new Error(`the prelude did not build: ${built.logs.join(", ")}`);
  writeFileSync(join(app, "Resources", PRELUDE), await out.text());
  writeFileSync(main, `${BUILT}import "./${PRELUDE}";\n${code.slice(BUILT.length)}`);
}

/** Lays the installed tree out under `root` from the unpacked app, and returns its size in bytes. */
export function stage(root: string, app: string): number {
  const at = (path: string) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    return full;
  };
  cpSync(app, at(PREFIX), { recursive: true });
  for (const f of LEFT_OUT) rmSync(join(root, PREFIX, f), { force: true });
  // Relative, so the link also holds inside a chroot or an image being built.
  symlinkSync("../lib/akou/Resources/app/bun/akou", at("/usr/bin/akou"));
  writeFileSync(at("/usr/share/applications/akou.desktop"), desktopEntry());
  const brand = join(ROOT, "assets", "brand");
  for (const px of [16, 32, 128, 256, 512]) {
    copyFileSync(
      join(brand, "akou.iconset", `icon_${px}x${px}.png`),
      at(`/usr/share/icons/hicolor/${px}x${px}/apps/akou.png`),
    );
  }
  copyFileSync(
    join(brand, "akou-app-icon.svg"),
    at("/usr/share/icons/hicolor/scalable/apps/akou.svg"),
  );
  // The window's own icon, which ElectroBun reads from beside the app.
  copyFileSync(
    join(brand, "akou.iconset", "icon_256x256.png"),
    at(`${PREFIX}/Resources/appIcon.png`),
  );
  copyFileSync(join(ROOT, "LICENSE"), at("/usr/share/doc/akou/copyright"));
  copyFileSync(join(ROOT, "NOTICE"), at("/usr/share/doc/akou/NOTICE"));
  return openModes(root);
}

async function main(): Promise<void> {
  if (process.platform !== "linux") fail("the packages are made on Linux, from its own build");
  const arch = ARCHES[process.arch];
  if (!arch) fail(`no Linux package for ${process.arch}`);
  const version = sourceVersion(ROOT);
  const work = mkdtempSync(join(tmpdir(), "akou-package-"));
  try {
    const unpackDir = join(work, "unpacked");
    mkdirSync(unpackDir);
    const unpacked = unpackApp(unpackDir);
    if (typeof unpacked === "string") fail(unpacked);
    for (const f of LEFT_OUT)
      if (!existsSync(join(unpacked.app, f))) fail(`${f} is not in the app; update LEFT_OUT`);
    await addPrelude(unpacked.app);
    const tree = join(work, "tree");
    const bytes = stage(tree, unpacked.app);
    mkdirSync(RELEASE_DIR, { recursive: true });

    const rpm = join(work, "rpm");
    mkdirSync(rpm);
    writeFileSync(join(rpm, "akou.spec"), rpmSpec(version, arch.rpm, tree));
    run([
      "rpmbuild",
      "-bb",
      ...["--target", arch.rpm],
      ...["--define", `_topdir ${rpm}`],
      join(rpm, "akou.spec"),
    ]);
    const made = readdirSync(join(rpm, "RPMS", arch.rpm));
    if (made.length !== 1) fail(`expected one rpm, found ${made.join(", ") || "none"}`);
    copyFileSync(
      join(rpm, "RPMS", arch.rpm, made[0] as string),
      join(RELEASE_DIR, rpmName(version)),
    );

    mkdirSync(join(tree, "DEBIAN"));
    writeFileSync(
      join(tree, "DEBIAN", "control"),
      debControl(version, arch.deb, Math.ceil(bytes / 1024)),
    );
    run([
      "dpkg-deb",
      ...["--build", "--root-owner-group", "-Zzstd", "-z19"],
      tree,
      join(RELEASE_DIR, debName(version)),
    ]);
    for (const f of [debName(version), rpmName(version)])
      console.log(
        `package-linux: ${f}, ${lstatSync(join(RELEASE_DIR, f)).size} bytes, ${bytes} installed`,
      );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
