/**
 * The Arch Linux package (docs/CI-CD.md CI-32): what scripts/bump-aur.ts writes, what it refuses,
 * and how it pushes, against a local git repository standing in for the AUR. Building and using the
 * package is the `linux-arch` job's part (scripts/linux/check.sh).
 */

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseName } from "../scripts/build-app.ts";
import {
  ARCH_DEPENDS,
  KNOWN_HOSTS,
  main,
  pacmanVersion,
  renderAur,
  sshCommand,
  x64Deb,
} from "../scripts/bump-aur.ts";
import { tempDir } from "./helpers.ts";

const ROOT = join(import.meta.dir, "..");
// A dozen git commands in one test pass the usual 5 s on a busy machine.
setDefaultTimeout(30_000);

const SHA = "a".repeat(64);
const KEY = { AUR_SSH_PRIVATE_KEY: "not a key" };

/** Runs `main` and returns its exit code with everything it printed. */
function bump(args: string[], env: Record<string, string> = KEY): { code: number; said: string } {
  const said: string[] = [];
  const { log, error } = console;
  console.log = console.error = (m: string) => said.push(m);
  try {
    // The machine's PATH and home, so git runs, without a key it may hold.
    const base = { ...process.env, AUR_SSH_PRIVATE_KEY: undefined };
    return { code: main(args, { ...base, ...env }), said: said.join("\n") };
  } finally {
    Object.assign(console, { log, error });
  }
}

describe("[CI-32] the files of the AUR package", () => {
  test("the package is the release's own x64 .deb, checked by its SHA-256", () => {
    expect(x64Deb("1.9.0")).toBe(`${releaseName("1.9.0", "linux-x64")}.deb`);
    const { PKGBUILD, ".SRCINFO": info } = renderAur("1.9.0", SHA);
    expect(PKGBUILD).toContain("pkgname=akou-bin\npkgver=1.9.0\npkgrel=1\n");
    expect(PKGBUILD).toContain(
      'source=("https://github.com/GeiserX/akou/releases/download/v$pkgver/akou-$pkgver-linux-x64.deb")\n',
    );
    expect(PKGBUILD).toContain(`sha256sums=('${SHA}')`);
    expect(info).toContain(
      "\tsource = https://github.com/GeiserX/akou/releases/download/v1.9.0/akou-1.9.0-linux-x64.deb\n",
    );
    expect(info).toContain(`\tsha256sums = ${SHA}\n`);
    for (const d of ARCH_DEPENDS) {
      expect(PKGBUILD).toContain(`  '${d}'\n`);
      expect(info).toContain(`\tdepends = ${d}\n`);
    }
    expect(PKGBUILD).toContain("provides=(\"akou=$pkgver\")\nconflicts=('akou')\n");
    expect(renderAur("1.9.0", SHA, "2")[".SRCINFO"]).toContain("\tpkgrel = 2\n");
  });

  test("[M4-1] A package that does not ask for the browser engine: Arch's names are there", () => {
    for (const lib of ["webkit2gtk-4.1", "gtk3", "libayatana-appindicator"] as const)
      expect(ARCH_DEPENDS).toContain(lib);
  });

  test("[M4-2] A strip that empties the akou command: makepkg strips nothing", () => {
    const { PKGBUILD, ".SRCINFO": info } = renderAur("1.9.0", SHA);
    expect(PKGBUILD).toContain("options=('!strip' '!debug')");
    expect(info).toContain("\toptions = !strip\n\toptions = !debug\n");
  });

  test("a prerelease, and a version pacman refuses, never become a package", () => {
    expect(pacmanVersion("1.10.0")).toBe("1.10.0");
    for (const v of ["1.10.0-rc.1", "0.6.5", "1.10.0+b1", "1:1.0.0", "1.0", "v1.9.0", "1.9.0 ", ""])
      expect(() => renderAur(v, SHA)).toThrow("is not a full release");
    expect(() => renderAur("1.9.0", "")).toThrow("is not a SHA-256");
    expect(() => renderAur("1.9.0", SHA, "0")).toThrow("--pkgrel");
  });

  test("the pinned host keys are the ones the AUR publishes", () => {
    // From the front page of https://aur.archlinux.org, read on 2026-12-25.
    const published = {
      "ssh-ed25519": "RFzBCUItH9LZS0cKB5UE6ceAYhBD5C8GeOBip8Z11+4",
      "ecdsa-sha2-nistp256": "uTa/0PndEgPZTf76e1DFqXKJEXKsn7m9ivhLQtzGOCI",
      "ssh-rsa": "5s5cIyReIfNNVGRFdDbe3hdYiI5OelHGpw2rOUud3Q8",
    };
    const pinned = readFileSync(KNOWN_HOSTS, "utf8").trim().split("\n");
    const found = pinned.map((line) => {
      const [host, type, key] = line.split(" ") as [string, string, string];
      expect(host).toBe("aur.archlinux.org");
      const hash = createHash("sha256").update(Buffer.from(key, "base64")).digest("base64");
      return [type, hash.replace(/=+$/, "")];
    });
    expect(Object.fromEntries(found)).toEqual(published);
    expect(found.length).toBe(3);
    const ssh = sshCommand("/tmp/key");
    expect(ssh).toContain("StrictHostKeyChecking=yes");
    expect(ssh).toContain("GlobalKnownHostsFile=/dev/null");
    // A checkout in a folder with a space and an apostrophe is still one path, for the shell and ssh.
    expect(sshCommand("/tmp/key", "/a dev's/hosts")).toContain(
      `-o 'UserKnownHostsFile="/a dev'\\''s/hosts"' `,
    );
  });
});

describe("[CI-32] the push to the AUR", () => {
  let t: ReturnType<typeof tempDir>;
  let repo: string;
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: t.dir });
    return r.exitCode === 0 ? r.stdout.toString().trim() : "";
  };
  const head = () => git("--git-dir", repo, "rev-parse", "--verify", "master");
  const file = (name: string) => git("--git-dir", repo, "show", `master:${name}`);
  const args = (version: string, ...more: string[]) => {
    const sums = join(t.dir, "SHA256SUMS");
    writeFileSync(sums, `${"b".repeat(64)}  akou-1.deb\n${SHA}  ${x64Deb(version)}\n`);
    return ["--sums", sums, "--version", version, "--repo", repo, ...more];
  };

  beforeEach(() => {
    t = tempDir();
    repo = join(t.dir, "aur.git");
    // Empty, as the AUR gives a package that is not there yet.
    git("init", "--quiet", "--bare", "-b", "master", repo);
  });
  afterEach(() => t.cleanup());

  test("the first push and the next version land; a rerun succeeds and pushes nothing", () => {
    expect(bump(args("1.9.0")).code).toBe(0);
    expect(file("PKGBUILD")).toBe(renderAur("1.9.0", SHA).PKGBUILD.trim());
    expect(git("--git-dir", repo, "log", "--format=%an <%ae> %cn %s%b", "master")).toBe(
      "GeiserX <9169332+GeiserX@users.noreply.github.com> GeiserX upgpkg: akou-bin 1.9.0-1",
    );
    expect(git("--git-dir", repo, "ls-tree", "--name-only", "master").split("\n")).toEqual([
      ".SRCINFO",
      "LICENSE",
      "PKGBUILD",
    ]);
    const first = head();
    const again = bump(args("1.9.0"));
    expect(again).toEqual({ code: 0, said: "bump-aur: the AUR already has 1.9.0-1" });
    expect(head()).toBe(first);
    expect(bump(args("1.10.0", "--dry-run")).code).toBe(0);
    expect(head()).toBe(first);
    expect(bump(args("1.10.0")).code).toBe(0);
    expect(file(".SRCINFO")).toContain("pkgver = 1.10.0");
    expect(git("--git-dir", repo, "rev-parse", "master^")).toBe(first);
  });

  test("a rerun of an older release, or over a packaging fix, takes nothing back", () => {
    expect(bump(args("1.10.0", "--pkgrel", "2")).code).toBe(0);
    const newest = head();
    for (const old of ["1.9.0", "1.10.0"]) {
      const r = bump(args(old));
      expect(r.code).toBe(0);
      expect(r.said).toContain("::warning::bump-aur: the AUR has 1.10.0-2, newer than");
      expect(head()).toBe(newest);
    }
  });

  test("a missing secret, a prerelease, a missing checksum and a dead repository each fail loudly", () => {
    const none = bump(args("1.9.0"), {});
    expect(none.code).toBe(1);
    expect(none.said).toContain("::error::bump-aur: AUR_SSH_PRIVATE_KEY is not set");
    const rc = bump(args("1.10.0-rc.1"));
    expect(rc.code).toBe(1);
    expect(rc.said).toContain('::error::bump-aur: "1.10.0-rc.1" is not a full release');
    const sums = args("1.9.0");
    writeFileSync(join(t.dir, "SHA256SUMS"), "");
    expect(bump(sums)).toMatchObject({ code: 1 });
    expect(head()).toBe("");
    const gone = args("1.9.0");
    gone[gone.indexOf("--repo") + 1] = join(t.dir, "gone.git");
    const r = bump(gone);
    expect(r.code).toBe(1);
    expect(r.said).toContain("git clone failed");
    expect(r.said).not.toContain(KEY.AUR_SSH_PRIVATE_KEY);
  });

  test("an epoch or a version it cannot order on the AUR stops the push", () => {
    expect(bump(args("1.9.0")).code).toBe(0);
    const seed = join(t.dir, "seed");
    // Git for Windows would check the files out with CRLF.
    git("clone", "--quiet", "-c", "core.autocrlf=false", repo, seed);
    const good = readFileSync(join(seed, ".SRCINFO"), "utf8");
    for (const [from, to] of [
      ["\tpkgrel = 1\n", "\tpkgrel = 1\n\tepoch = 1\n"],
      ["pkgver = 1.9.0", "pkgver = 1.9.0_rc.1"],
      ["\tpkgver = 1.9.0\n", ""],
    ] as const) {
      expect(good).toContain(from);
      writeFileSync(join(seed, ".SRCINFO"), good.replace(from, to));
      const who = ["-c", "user.name=t", "-c", "user.email=t@t.invalid"];
      git("-C", seed, ...who, "commit", "--quiet", "-am", "by hand");
      git("-C", seed, "push", "--quiet", "origin", "HEAD:master");
      const before = head();
      const r = bump(args("1.10.0"));
      expect(r.code).toBe(1);
      expect(r.said).toContain("::error::bump-aur: cannot compare with the AUR's epoch");
      expect(head()).toBe(before);
    }
  });

  test("a .SRCINFO with CRLF on the AUR is read like any other", () => {
    expect(bump(args("1.10.0")).code).toBe(0);
    const seed = join(t.dir, "seed");
    git("clone", "--quiet", "-c", "core.autocrlf=false", repo, seed);
    const info = join(seed, ".SRCINFO");
    writeFileSync(info, readFileSync(info, "utf8").replaceAll("\n", "\r\n"));
    const who = ["-c", "user.name=t", "-c", "user.email=t@t.invalid"];
    git("-C", seed, ...who, "commit", "--quiet", "-am", "by hand");
    git("-C", seed, "push", "--quiet", "origin", "HEAD:master");
    expect(file(".SRCINFO")).toContain("\r\n");
    const r = bump(args("1.9.0"));
    expect(r).toMatchObject({ code: 0 });
    expect(r.said).toContain("the AUR has 1.10.0-1, newer than 1.9.0-1");
  });

  test("--out writes the files with no secret and no network", () => {
    const out = join(t.dir, "out");
    mkdirSync(out);
    expect(bump(args("1.9.0", "--out", out), {}).code).toBe(0);
    expect(readFileSync(join(out, ".SRCINFO"), "utf8")).toBe(renderAur("1.9.0", SHA)[".SRCINFO"]);
    expect(readFileSync(join(out, "LICENSE"), "utf8")).toContain("without fee is hereby granted");
  });
});

describe("[CI-32] the release tries the Arch package and pushes it", () => {
  interface Job {
    needs?: string | string[];
    if?: string;
    environment?: string;
    "continue-on-error"?: unknown;
    permissions?: Record<string, string>;
    steps: { run?: string; env?: Record<string, string> }[];
    strategy?: { matrix: { include: Record<string, string>[] } };
  }
  const { jobs } = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8"),
  ) as { jobs: Record<string, Job> };

  test("Arch gets the same steps as every distribution, and holds up only the AUR", () => {
    const arch = jobs["linux-arch"] as Job;
    expect(arch.strategy?.matrix.include).toEqual([
      { arch: "x64", image: "archlinux:base", package: "deb" },
    ]);
    expect(arch.steps).toEqual((jobs["linux-distros"] as Job).steps);
    // Red when it fails, and no other job waits for it.
    expect(arch["continue-on-error"]).toBeUndefined();
    const waiting = Object.keys(jobs).filter((j) =>
      [jobs[j]?.needs ?? []].flat().includes("linux-arch"),
    );
    expect(waiting).toEqual(["aur"]);
  });

  test("the push runs after the release, for a full release's tag only, with the secret", () => {
    const aur = jobs.aur as Job;
    expect(aur.needs).toEqual(["release", "linux-arch"]);
    expect(aur.if).toBe("github.ref_type == 'tag' && !contains(github.ref_name, '-')");
    expect(aur.environment).toBe("release");
    expect(aur.permissions).toEqual({ contents: "read" });
    const step = aur.steps.find((s) => s.run?.includes("scripts/bump-aur.ts"));
    expect(step?.run).toContain("bun scripts/bump-aur.ts --sums SHA256SUMS");
    expect(step?.run).not.toContain("--dry-run");
    expect(step?.env?.AUR_SSH_PRIVATE_KEY).toBe(
      `$${"{{"} github.event_name == 'push' && secrets.AUR_SSH_PRIVATE_KEY || '' }}`,
    );
  });
});
