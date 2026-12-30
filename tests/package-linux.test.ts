/**
 * The Linux packages (docs/DESIGN.md section 9, docs/CI-CD.md CI-31): what they hold, what they ask
 * the package manager for, and how the release builds, tries and publishes them. Installing them is
 * the `linux-distros` job's part (scripts/linux/check.sh); nothing here builds or installs one.
 */

import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  DEB_DEPENDS,
  debControl,
  desktopEntry,
  LEFT_OUT,
  PREFIX,
  packageVersion,
  RPM_REQUIRES,
  rpmSpec,
  stage,
} from "../scripts/package-linux.ts";
import { tempDir } from "./helpers.ts";

const ROOT = join(import.meta.dir, "..");

describe("the check in a container", () => {
  // Bash and the tools a Linux container has; the desktop's programs are stand-ins.
  test.skipIf(process.platform === "win32")(
    "each Wayland session reads its own Weston's display, once the one before it is gone (not on Windows: it runs a Bash script)",
    () => {
      const t = tempDir();
      try {
        const at = (...p: string[]) => join(t.dir, ...p);
        const program = (path: string, text: string) => {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, `#!/usr/bin/env bash\n${text}`);
          chmodSync(path, 0o755);
        };
        const script = readFileSync(join(ROOT, "scripts", "linux", "check.sh"), "utf8");
        const prefix = "prefix=/usr/lib/akou\n";
        expect(script).toContain(prefix);
        program(at("scripts", "check.sh"), script.replace(prefix, `prefix='${at("app")}'\n`));
        // As Weston: it adds to its log, names its X display after a moment, and takes one to go.
        program(
          at("bin", "weston"),
          `for a in "$@"; do case $a in --log=*) log=\${a#--log=};; esac; done
n=$(cat "$HOME/runs" 2>/dev/null || echo 0); echo $((n + 1)) >"$HOME/runs"
[ ! -e "$HOME/alive" ] || echo "the Weston before it still runs" >>"$HOME/said"
touch "$HOME/alive"
trap 'sleep 0.5; rm "$HOME/alive"; exit 0' TERM
sleep 0.5; echo "xserver listening on display :$n" >>"$log"
while :; do sleep 0.05; done
`,
        );
        program(at("app", "bin", "bun"), 'printf "display %s\\n" "$DISPLAY" >>"$HOME/said"\n');
        writeFileSync(at("rig.txt"), "DBUS_SESSION_BUS_ADDRESS=none\n");
        for (const kind of ["wayland", "xwayland"]) {
          const r = Bun.spawnSync(
            ["bash", at("scripts", "check.sh"), "--session", kind, kind, t.dir],
            {
              env: { HOME: t.dir, PATH: `${at("bin")}:${process.env.PATH}` },
            },
          );
          expect([kind, r.exitCode, r.stderr.toString()]).toEqual([kind, 0, ""]);
        }
        expect(readFileSync(at("said"), "utf8")).toBe("display :0\ndisplay :1\n");
      } finally {
        t.cleanup();
      }
    },
    20_000,
  );
});

describe("the Linux packages", () => {
  test("a prerelease sorts before its release in both package managers", () => {
    expect(packageVersion("1.9.0")).toBe("1.9.0");
    expect(packageVersion("1.9.0-rc.1")).toBe("1.9.0~rc.1");
    expect(packageVersion("1.9.0-rc-1.x-2")).toBe("1.9.0~rc.1.x.2");
  });

  test("[M4-1] A package that does not ask for the browser engine: both name every library the window links", () => {
    const deb = debControl("1.9.0", "amd64", 1234);
    const rpm = rpmSpec("1.9.0", "x86_64", "/tmp/tree");
    for (const lib of ["webkit2gtk-4.1", "gtk-3", "ayatana-appindicator3"]) {
      expect(DEB_DEPENDS.filter((d) => d.includes(lib)).length).toBe(1);
      expect(RPM_REQUIRES.filter((d) => d.includes(lib)).length).toBe(1);
    }
    for (const d of DEB_DEPENDS) expect(deb).toContain(d);
    for (const r of RPM_REQUIRES) expect(rpm).toContain(`Requires: ${r}\n`);
    // The C library the capture helper is built against: an older system is refused at install.
    expect(deb).toContain("libc6 (>= 2.39)");
    expect(rpm).toContain("GLIBC_2.39");
    expect(deb).toMatch(/^Package: akou\nVersion: 1\.9\.0\nArchitecture: amd64\n/);
    expect(deb.endsWith("\n")).toBe(true);
  });

  test("[M4-2] A strip that empties the akou command: rpmbuild rewrites no binary", () => {
    const rpm = rpmSpec("1.9.0", "x86_64", "/tmp/tree");
    expect(rpm).toContain("%global __os_install_post %{nil}");
    expect(rpm).toContain("%global debug_package %{nil}");
  });

  test("the installed tree: the app without the updater's files, the command, the menu entry and the icons", () => {
    const t = tempDir();
    try {
      const app = join(t.dir, "app");
      const put = (path: string, mode = 0o600) => {
        mkdirSync(dirname(join(app, path)), { recursive: true });
        writeFileSync(join(app, path), "x");
        chmodSync(join(app, path), mode);
      };
      for (const f of LEFT_OUT) put(f, 0o700);
      put("bin/launcher", 0o700);
      put("Resources/app/bun/akou", 0o700);
      put("Resources/app/bun/index.js");
      const root = join(t.dir, "root");
      expect(stage(root, app)).toBeGreaterThan(0);
      const at = (p: string) => join(root, p);
      for (const f of LEFT_OUT) expect(existsSync(at(join(PREFIX, f)))).toBe(false);
      const command = at("/usr/bin/akou");
      expect(join(dirname(command), readlinkSync(command))).toBe(
        at(`${PREFIX}/Resources/app/bun/akou`),
      );
      // What a private umask left on the build machine never reaches a user.
      if (process.platform !== "win32") {
        const mode = (p: string) => statSync(at(p)).mode & 0o777;
        expect(mode(`${PREFIX}/bin/launcher`)).toBe(0o755);
        expect(mode(`${PREFIX}/Resources/app/bun/index.js`)).toBe(0o644);
        expect(mode(PREFIX)).toBe(0o755);
      }
      const entry = readFileSync(at("/usr/share/applications/akou.desktop"), "utf8");
      expect(entry).toBe(desktopEntry());
      expect(entry).toContain(`Exec=${PREFIX}/bin/launcher\n`);
      expect(entry).toContain("StartupWMClass=akou\n");
      for (const px of [16, 32, 128, 256, 512])
        expect(existsSync(at(`/usr/share/icons/hicolor/${px}x${px}/apps/akou.png`))).toBe(true);
      expect(existsSync(at(`${PREFIX}/Resources/appIcon.png`))).toBe(true);
      expect(readFileSync(at("/usr/share/doc/akou/copyright"), "utf8")).toContain("GNU GENERAL");
    } finally {
      t.cleanup();
    }
  });
});

describe("[CI-31] the release builds one Linux app and tries it before it is published", () => {
  interface Step {
    uses?: string;
    run?: string;
    with?: Record<string, string>;
  }
  const wf = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        needs?: string | string[];
        steps: Step[];
        strategy?: { matrix: { include: Record<string, string>[] } };
      }
    >;
  };
  const ARTIFACT = "release-linux-${{ matrix.arch }}";
  const uploads = wf.jobs["app-linux"]?.steps.find((s) => s.with?.name === ARTIFACT);

  test("each architecture is built once, and its files are the ones tried and published", () => {
    expect(wf.jobs["app-linux"]?.strategy?.matrix.include).toEqual([
      { arch: "x64", runner: "ubuntu-24.04" },
      { arch: "arm64", runner: "ubuntu-24.04-arm" },
    ]);
    expect(wf.jobs["linux-distros"]?.strategy?.matrix.include).toEqual([
      { arch: "x64", image: "ubuntu:24.04", package: "deb" },
      { arch: "x64", image: "ubuntu:26.04", package: "deb" },
      { arch: "x64", image: "debian:13", package: "deb" },
      { arch: "x64", image: "fedora:45", package: "rpm" },
      { arch: "arm64", image: "ubuntu:24.04", package: "deb" },
      { arch: "arm64", image: "fedora:45", package: "rpm" },
    ]);
    const get = wf.jobs["linux-distros"]?.steps.find((s) =>
      s.uses?.startsWith("actions/download-artifact@"),
    );
    expect(get?.with?.name).toBe(ARTIFACT);
    // The release takes every `release-*` artifact, and only the two packages are in these.
    expect(uploads?.with?.path?.trim().split(/\s+/)).toEqual([
      "dist/release/*.deb",
      "dist/release/*.rpm",
    ]);
    const release = wf.jobs.release;
    expect(release?.steps.some((s) => s.with?.pattern === "release-*")).toBe(true);
    expect(release?.needs).toContain("linux-distros");
    expect(release?.needs).toContain("app-linux");
  });

  test("the check hides a library and must then fail, before it is trusted", () => {
    const sh = readFileSync(join(ROOT, "scripts", "linux", "check.sh"), "utf8");
    const control = sh.indexOf('if as_user x11 starts "$out"');
    expect(control).toBeGreaterThan(sh.indexOf('mv "$lib" "$lib.hidden"'));
    expect(sh.indexOf('as_user x11 full "$out"')).toBeGreaterThan(control);
  });
});
