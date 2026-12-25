/**
 * Writes the Arch Linux package `akou-bin` and pushes it to the AUR (docs/CI-CD.md CI-32, DESIGN
 * section 9). The package repacks the released x64 `.deb`, so Arch users get the files the release
 * tried and published.
 *
 *   bun scripts/bump-aur.ts --sums SHA256SUMS --out <folder>          # only write the files
 *   AUR_SSH_PRIVATE_KEY=... bun scripts/bump-aur.ts --sums SHA256SUMS [--dry-run] [--repo <git url or path>]
 *
 * `--version` replaces package.json's version. `--pkgrel` is for a packaging fix between two
 * releases, such as a dependency Arch renamed: one more than the AUR has, or nobody gets the fix. `--dry-run` does everything but push.
 *
 * This is the only place the PKGBUILD and its .SRCINFO come from: both are written from the same
 * fields, and scripts/linux/check.sh fails when `makepkg --printsrcinfo` disagrees. The rules they
 * follow are the Arch wiki's "PKGBUILD", "Arch package guidelines" and "AUR submission guidelines".
 *
 * The push uses the AUR's own SSH host keys, kept in scripts/aur/known_hosts. Their fingerprints are
 * the ones https://aur.archlinux.org publishes, and tests/bump-aur.test.ts holds the two together.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileSum } from "./bump-cask.ts";
import { HOMEPAGE, MAINTAINER, SUMMARY } from "./package-linux.ts";
import { sourceVersion } from "./stamp-version.ts";

/** `-bin`: the AUR's rule for a package of prebuilt files whose source is public. */
export const AUR_PACKAGE = "akou-bin";
export const AUR_REPO = `ssh://aur@aur.archlinux.org/${AUR_PACKAGE}.git`;
const AUR_FILES = join(import.meta.dir, "aur");
export const KNOWN_HOSTS = join(AUR_FILES, "known_hosts");

/**
 * The packages that own the libraries the app's programs link, and the icon theme its icons go in.
 * Each is named even where another one brings it in, because Arch asks for every direct dependency.
 */
export const ARCH_DEPENDS = [
  "cairo",
  "gdk-pixbuf2",
  "glib2",
  "glibc",
  "gtk3",
  "hicolor-icon-theme",
  "libayatana-appindicator",
  "libgcc",
  "libsoup3",
  "libstdc++",
  "webkit2gtk-4.1",
] as const;
export const ARCH_OPTDEPENDS = [
  "pipewire-pulse: sound server to record calls from",
  "pulseaudio: sound server to record calls from, instead of pipewire-pulse",
  "xorg-xwayland: show the window on Wayland",
  "xdg-utils: open links in the browser",
  "ffmpeg: transcribe audio files other than WAV",
] as const;

/** The `.deb` the package repacks, as `package-linux.ts` names it (a test holds the two together). */
export const x64Deb = (version: string) => `akou-${version}-linux-x64.deb`;

/**
 * `version` when it may go to the AUR. Only a full release may: pacman refuses a hyphen in a
 * version and would sort `1.9.0_rc.1` after `1.9.0`, so a prerelease has no right name there.
 */
export function pacmanVersion(version: string): string {
  if (!/^[1-9]\d*\.\d+\.\d+$/.test(version))
    throw new Error(`"${version}" is not a full release such as 1.9.0, so it cannot go to the AUR`);
  return version;
}

function release(pkgrel: string): string {
  if (!/^[1-9]\d*$/.test(pkgrel)) throw new Error(`--pkgrel "${pkgrel}" is not 1, 2, 3...`);
  return pkgrel;
}

/** The two files of the AUR package, from the same fields. */
export function renderAur(
  version: string,
  sha256: string,
  pkgrel = "1",
): { PKGBUILD: string; ".SRCINFO": string } {
  const pkgver = pacmanVersion(version);
  const rel = release(pkgrel);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`"${sha256}" is not a SHA-256`);
  const source = (v: string) =>
    `https://github.com/GeiserX/akou/releases/download/v${v}/${x64Deb(v)}`;
  const list = (items: readonly string[]) => items.map((i) => `'${i}'`).join("\n  ");
  const PKGBUILD = `# Maintainer: ${MAINTAINER}
# Written by the akou release. A change made here is lost at the next one: propose it for
# https://github.com/GeiserX/akou/blob/main/scripts/bump-aur.ts

pkgname=${AUR_PACKAGE}
pkgver=${pkgver}
pkgrel=${rel}
pkgdesc='${SUMMARY}'
arch=('x86_64')
url='${HOMEPAGE}'
license=('GPL-3.0-or-later')
depends=(
  ${list(ARCH_DEPENDS)}
)
optdepends=(
  ${list(ARCH_OPTDEPENDS)}
)
provides=("akou=$pkgver")
conflicts=('akou')
# Stripping would cut off the program appended to the akou command and to Bun.
options=('!strip' '!debug')
source=("${source("$pkgver")}")
sha256sums=('${sha256}')

package() {
  bsdtar -xf data.tar.zst -C "$pkgdir"
  # Arch keeps the credits under licenses, and has the GPL's text already.
  install -Dm644 "$pkgdir/usr/share/doc/akou/NOTICE" -t "$pkgdir/usr/share/licenses/$pkgname/"
  rm -r "$pkgdir/usr/share/doc"
}
`;
  // The keys in makepkg's own order.
  const fields: [string, string | readonly string[]][] = [
    ["pkgdesc", SUMMARY],
    ["pkgver", pkgver],
    ["pkgrel", rel],
    ["url", HOMEPAGE],
    ["arch", "x86_64"],
    ["license", "GPL-3.0-or-later"],
    ["depends", ARCH_DEPENDS],
    ["optdepends", ARCH_OPTDEPENDS],
    ["provides", `akou=${pkgver}`],
    ["conflicts", "akou"],
    ["options", ["!strip", "!debug"]],
    ["source", source(pkgver)],
    ["sha256sums", sha256],
  ];
  const lines = fields.flatMap(([key, value]) => [value].flat().map((v) => `\t${key} = ${v}\n`));
  return {
    PKGBUILD,
    ".SRCINFO": `pkgbase = ${AUR_PACKAGE}\n${lines.join("")}\npkgname = ${AUR_PACKAGE}\n`,
  };
}

/** Everything the AUR repository holds, written into `dir`. LICENSE covers these files, not akou. */
function writeAur(dir: string, files: ReturnType<typeof renderAur>): string[] {
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  copyFileSync(join(AUR_FILES, "LICENSE"), join(dir, "LICENSE"));
  return [...Object.keys(files), "LICENSE"];
}

/**
 * `[version, pkgrel]` of the .SRCINFO on the AUR. Throws on one this script did not write and cannot
 * put in order: an epoch goes before any version, and pacman orders other versions its own way.
 */
function published(srcinfo: string): [string, number] {
  const at = (key: string) => new RegExp(`^\\s*${key} = (.*)$`, "m").exec(srcinfo)?.[1] ?? "";
  const [epoch, version, pkgrel] = [at("epoch"), at("pkgver"), at("pkgrel")];
  if (epoch || !/^\d+\.\d+\.\d+$/.test(version) || !/^\d+(\.\d+)?$/.test(pkgrel))
    throw new Error(
      `cannot compare with the AUR's epoch "${epoch}", pkgver "${version}", pkgrel "${pkgrel}". Nothing pushed: update the AUR by hand`,
    );
  return [version, Number(pkgrel)];
}

/** ssh as the AUR's git expects it: this key, these host keys, and nothing of the machine's own. */
export function sshCommand(keyFile: string, knownHosts = KNOWN_HOSTS): string {
  // Read twice: by the shell git starts ssh with, then, for the option, by ssh, which splits at spaces.
  const shell = (word: string) => `'${word.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;
  return [
    ...["ssh", "-F", "/dev/null", "-i", shell(keyFile)],
    ...["IdentitiesOnly=yes", "BatchMode=yes", "StrictHostKeyChecking=yes"].map((o) => `-o ${o}`),
    ...["-o", shell(`UserKnownHostsFile="${knownHosts}"`), "-o", "GlobalKnownHostsFile=/dev/null"],
    ...["-o", "ConnectTimeout=30"],
  ].join(" ");
}

export function main(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): number {
  const at = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const out = at("--out");
  const key = env.AUR_SSH_PRIVATE_KEY ?? "";
  if (!out && key.trim() === "") {
    console.error(
      `::error::bump-aur: AUR_SSH_PRIVATE_KEY is not set, so ${AUR_PACKAGE} on the AUR stays at its last version. The release itself is out. Add the private key of the AUR account as the AUR_SSH_PRIVATE_KEY secret of the release environment, then rerun the release's failed jobs`,
    );
    return 1;
  }
  const sumsFile = at("--sums");
  if (!sumsFile) {
    console.error(
      "usage: bun scripts/bump-aur.ts --sums SHA256SUMS [--version <x.y.z>] [--pkgrel <n>] (--out <folder> | [--dry-run] [--repo <url>])",
    );
    return 64;
  }
  const work = mkdtempSync(join(tmpdir(), "akou-aur-"));
  try {
    const version = pacmanVersion(at("--version") ?? sourceVersion(join(import.meta.dir, "..")));
    const pkgrel = release(at("--pkgrel") ?? "1");
    const sha256 = fileSum(readFileSync(sumsFile, "utf8"), x64Deb(version));
    if (!sha256) throw new Error(`${sumsFile} has no line for ${x64Deb(version)}`);
    const files = renderAur(version, sha256, pkgrel);
    if (out) {
      console.log(`bump-aur: wrote ${writeAur(out, files).join(", ")} to ${out}`);
      return 0;
    }

    const keyFile = join(work, "key");
    // ssh refuses a key without its last line break, which a pasted secret easily loses.
    writeFileSync(keyFile, `${key.replaceAll("\r", "").trim()}\n`, { mode: 0o600 });
    const repo = join(work, "repo");
    const git = (args: string[], cwd = repo) =>
      spawnSync("git", args, {
        cwd,
        encoding: "utf8",
        env: { ...env, GIT_SSH_COMMAND: sshCommand(keyFile) },
      });
    const must = (...args: Parameters<typeof git>) => {
      const r = git(...args);
      if (r.status !== 0)
        throw new Error(`git ${args[0].find((a) => /^[a-z]+$/.test(a))} failed: ${r.stderr}`);
      return r.stdout;
    };
    must(["clone", "--quiet", at("--repo") ?? AUR_REPO, repo], work);
    // A rerun of an old release must not take the package back, nor undo a packaging fix.
    const info = git(["show", "HEAD:.SRCINFO"]);
    const there = info.status === 0 ? published(info.stdout) : null;
    const order = there ? Bun.semver.order(there[0], version) || there[1] - Number(pkgrel) : -1;
    if (there && order > 0) {
      console.log(
        `::warning::bump-aur: the AUR has ${there.join("-")}, newer than ${version}-${pkgrel}. Nothing pushed`,
      );
      return 0;
    }
    must(["add", "--", ...writeAur(repo, files)]);
    if (git(["diff", "--cached", "--quiet"]).status === 0) {
      console.log(`bump-aur: the AUR already has ${version}-${pkgrel}`);
      return 0;
    }
    must([
      ...["-c", "user.name=GeiserX"],
      ...["-c", "user.email=9169332+GeiserX@users.noreply.github.com"],
      ...["commit", "--quiet", "-m", `upgpkg: ${AUR_PACKAGE} ${version}-${pkgrel}`],
    ]);
    const dryRun = argv.includes("--dry-run");
    // The AUR takes no other branch.
    must(["push", "--quiet", ...(dryRun ? ["--dry-run"] : []), "origin", "HEAD:master"]);
    console.log(
      `bump-aur: ${dryRun ? "would push" : "pushed"} ${AUR_PACKAGE} ${version}-${pkgrel} (${sha256})`,
    );
    return 0;
  } catch (e) {
    console.error(`::error::bump-aur: ${(e as Error).message.trim().replaceAll("\n", "%0A")}`);
    return 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  // Stopped by hand, git ends and `main` then removes the key file, instead of dying before it can.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {});
  process.exit(main(process.argv.slice(2)));
}
