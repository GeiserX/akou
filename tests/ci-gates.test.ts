/**
 * The gates that keep the suite honest (docs/TESTING.md TS-2, TRAPS T4.20), each with the positive
 * control that proves it can fail: a job that ran too few tests or skipped too many fails its
 * floor, a `test.todo` fails its job, and a committed `test.only` or `test.skip` fails
 * `bun run check`.
 */

import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { countsOf, judge, scaled, skippedOf } from "../scripts/ci/test-floor.ts";
import { tempDir } from "./helpers.ts";

const ROOT = join(import.meta.dir, "..");
const FLOOR = join(ROOT, "scripts", "ci", "test-floor.ts");
/** Biome's launcher, which picks the platform's binary; run by this Bun on every OS. */
const BIOME = [process.execPath, join(ROOT, "node_modules", "@biomejs", "biome", "bin", "biome")];

function run(argv: string[]) {
  const r = Bun.spawnSync(argv, { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

/**
 * A JUnit file as `bun test --reporter=junit` writes it, with these totals and these skipped test
 * cases (a `test.todo` is written as `<skipped message="TODO" />`, a skip as `<skipped />`).
 */
function junit(
  tests: number,
  failures: number,
  skipped: number,
  cases: { name: string; todo?: boolean }[] = [],
): string {
  const body = cases
    .map(
      (c) =>
        `    <testcase name="${c.name}" classname="gates" time="0" file="a.test.ts" line="1" assertions="0">\n      <skipped${c.todo ? ' message="TODO"' : ""} />\n    </testcase>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="${tests}" assertions="${tests}" failures="${failures}" skipped="${skipped}" time="0.1">
  <testsuite name="a.test.ts" file="a.test.ts" tests="${tests}" assertions="${tests}" failures="${failures}" skipped="${skipped}" time="0.1">
${body}
  </testsuite>
</testsuites>
`;
}

describe("[T4.20] a job that runs too few tests fails", () => {
  test("the totals are read from the run's root element", () => {
    expect(countsOf(junit(846, 0, 9))).toEqual({
      tests: 846,
      failures: 0,
      skipped: 9,
      todo: 0,
      pass: 837,
    });
    expect(() => countsOf("<testsuite tests='1'/>")).toThrow("no <testsuites>");
  });

  test("at the floor passes; one below it, or one skip too many, fails", () => {
    const c = countsOf(junit(846, 0, 9));
    expect(judge("check:linux", c, { minPass: 837, maxSkip: 9 })).toEqual([]);
    // Each message says what to do, not only what is wrong.
    expect(judge("check:linux", c, { minPass: 838, maxSkip: 9 })).toEqual([
      "check:linux: 837 tests passed, the floor is 838. A test stopped running or was removed; if that is intended, lower minPass in tests/floors.json in the same diff",
    ]);
    expect(judge("check:linux", c, { minPass: 837, maxSkip: 8 })).toEqual([
      "check:linux: 9 tests skipped, at most 8 may be. A new skip raises maxSkip in tests/floors.json in the same diff; the floor counts CI's skips, so a machine without a model, device or network skips more (the skipped tests are listed below)",
    ]);
    expect(judge("check:linux", c, undefined)).toEqual([
      'no floor for check:linux: add { "minPass": <passed>, "maxSkip": <skipped> } for it to tests/floors.json',
    ]);
    // A dispatch that ran every test 50 times is held to 50 times the floor.
    expect(scaled({ minPass: 837, maxSkip: 9 }, 50)).toEqual({ minPass: 41_850, maxSkip: 450 });
  });

  test("a test.todo fails the job however much room the skip floor has", () => {
    const xml = junit(3, 0, 2, [{ name: "gated (no model)" }, { name: "later", todo: true }]);
    const c = countsOf(xml);
    expect(c).toMatchObject({ skipped: 2, todo: 1, pass: 1 });
    expect(skippedOf(xml)).toEqual([
      { name: "a.test.ts: gates > gated (no model)", todo: false },
      { name: "a.test.ts: gates > later", todo: true },
    ]);
    // Names are unescaped from the XML.
    expect(skippedOf(junit(1, 0, 1, [{ name: "the &quot;x&quot; &amp; &lt;y&gt; case" }]))).toEqual(
      [{ name: 'a.test.ts: gates > the "x" & <y> case', todo: false }],
    );
    expect(judge("check:linux", c, { minPass: 1, maxSkip: 5 })).toEqual([
      "check:linux: 1 test.todo placeholder; write the test or delete it",
    ]);
  });

  test("positive control: the script fails a job whose floor is one above the real count", () => {
    const t = tempDir();
    try {
      const xml = join(t.dir, "junit.xml");
      writeFileSync(xml, junit(20, 0, 0));
      const key = `capture-e2e:${process.platform}`;
      const floors = (minPass: number) => {
        const f = join(t.dir, `floors-${minPass}.json`);
        writeFileSync(f, JSON.stringify({ [key]: { minPass, maxSkip: 0 } }));
        return f;
      };
      const at = run([process.execPath, FLOOR, "capture-e2e", xml, floors(20)]);
      expect(at.code).toBe(0);
      expect(at.out).toContain("20 passed (floor 20)");
      const above = run([process.execPath, FLOOR, "capture-e2e", xml, floors(21)]);
      expect(above.code).toBe(1);
      expect(above.out).toContain("20 tests passed, the floor is 21");
      // Too many skips, or a todo, fails and names every skipped test.
      writeFileSync(
        xml,
        junit(22, 0, 2, [{ name: "gated (no model)" }, { name: "later", todo: true }]),
      );
      const todo = run([process.execPath, FLOOR, "capture-e2e", xml, floors(20)]);
      expect(todo.code).toBe(1);
      expect(todo.out).toContain("2 tests skipped, at most 0 may be");
      expect(todo.out).toContain("1 test.todo placeholder");
      expect(todo.out).toContain("skipped: a.test.ts: gates > gated (no model)");
      expect(todo.out).toContain("skipped: a.test.ts: gates > later (test.todo)");
      // A job with no floor, and a run that wrote no JUnit file, fail too.
      expect(run([process.execPath, FLOOR, "no-such-job", xml, floors(20)]).code).toBe(1);
      expect(run([process.execPath, FLOOR, "capture-e2e", join(t.dir, "none.xml")]).code).toBe(1);
    } finally {
      t.cleanup();
    }
  });

  test("every job ci.yml and nightly.yml hand to the floor script has a floor", () => {
    const yaml = ["ci.yml", "nightly.yml"]
      .map((f) => readFileSync(join(ROOT, ".github", "workflows", f), "utf8"))
      .join("\n");
    const floors = Object.keys(
      JSON.parse(readFileSync(join(ROOT, "tests", "floors.json"), "utf8")),
    );
    const jobs = [...yaml.matchAll(/test-floor\.ts ((?:\$\{\{[^}]*\}\}|[^\s$])+) /g)].map(
      (m) => m[1] as string,
    );
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      // A job named from the matrix (`capture-live-${{ matrix.server }}`) matches any value.
      const name = new RegExp(`^${job.replace(/\$\{\{[^}]*\}\}/g, "[a-z0-9-]+")}:`);
      expect({ job, floors: floors.filter((k) => name.test(k)).length > 0 }).toEqual({
        job,
        floors: true,
      });
    }
  });

  test("the nightly year-ahead floor is check's Linux floor, plus the tests a shifted clock skips", () => {
    // clock-shift runs check's suite on the same runner, ffmpeg included, and its zone runs take
    // check's floor; a year ahead it also skips each test marked to skip when CLOCK_SHIFTED. Its
    // own floor drifted four skips behind check's while nothing on a pull request read it, and the
    // nightly was red for it every night.
    const floors = JSON.parse(readFileSync(join(ROOT, "tests", "floors.json"), "utf8")) as Record<
      string,
      { minPass: number; maxSkip: number }
    >;
    const dir = join(ROOT, "tests");
    const shifted = [...new Bun.Glob("**/*.ts").scanSync(dir)]
      .map((f) => readFileSync(join(dir, f), "utf8").match(/\btest\.skipIf\(CLOCK_SHIFTED\)\(/g))
      .reduce((a, m) => a + (m?.length ?? 0), 0);
    expect(shifted).toBeGreaterThan(0);
    const check = floors["check:linux"] as { minPass: number; maxSkip: number };
    expect(floors["clock-shift:linux"]).toEqual({
      minPass: check.minPass - shifted,
      maxSkip: check.maxSkip + shifted,
    });
  });

  test("a floor whose tests ran once is not scaled by a repeat dispatch", () => {
    // A dispatch with repeat=50 multiplies every floor by TEST_REPEAT; `cargo test` runs once,
    // and the helper legs failed 565 passes against a floor of 25450 until this step pinned it.
    const yaml = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    const step = yaml.slice(yaml.indexOf("- name: cargo test floor"));
    const body = step.slice(0, step.indexOf("\n      - ", 1));
    expect(body).toContain("test-floor.ts helper");
    expect(body).toMatch(/\n {10}TEST_REPEAT: 1\n/);
    expect(body).not.toContain("--rerun-each");
  });

  test("every floor names a job and a platform, with whole counts", () => {
    const floors = JSON.parse(readFileSync(join(ROOT, "tests", "floors.json"), "utf8"));
    for (const [key, f] of Object.entries(floors as Record<string, Record<string, unknown>>)) {
      expect(key).toMatch(/^[a-z0-9-]+:(darwin|linux|win32)$/);
      expect(Number.isInteger(f.minPass) && (f.minPass as number) > 0).toBe(true);
      expect(Number.isInteger(f.maxSkip) && (f.maxSkip as number) >= 0).toBe(true);
    }
  });
});

describe("[T4.20] a focused or skipped test fails the lint", () => {
  /**
   * Lints `body` as a scratch test file under `tests/` with the repository's Biome configuration.
   * The scratch folder is git-ignored, so `bun run check` never sees it; here the ignore file is
   * turned off so this one file is linted exactly as a committed test would be.
   */
  function lint(body: string) {
    mkdirSync(join(ROOT, "tests", ".tmp"), { recursive: true });
    const dir = mkdtempSync(join(ROOT, "tests", ".tmp", "lint-"));
    try {
      const file = join(dir, "scratch.test.ts");
      writeFileSync(file, `import { describe, test } from "bun:test";\n\n${body}\n`);
      return run([...BIOME, "lint", "--vcs-use-ignore-file=false", file]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("positive control: a scratch test.only or describe.only fails", () => {
    const only = lint('test.only("focused", () => {});');
    expect(only.code).not.toBe(0);
    expect(only.out).toContain("noFocusedTests");
    expect(lint('describe.only("focused", () => {});').out).toContain("noFocusedTests");
  });

  test("positive control: a scratch test.skip fails; test.skipIf with its reason passes", () => {
    const skip = lint('test.skip("skipped", () => {});');
    expect(skip.code).not.toBe(0);
    expect(skip.out).toContain("noSkippedTests");
    const gated = lint(
      'test.skipIf(process.platform === "win32")("POSIX modes (skipped on Windows)", () => {});',
    );
    expect(gated.code).toBe(0);
  });
});

describe("a ci.yml step that reads $NAME never falls to PowerShell by default", () => {
  type Step = { name?: string; run?: string; shell?: string };
  type Job = {
    "runs-on"?: unknown;
    strategy?: unknown;
    defaults?: { run?: { shell?: string } };
    steps?: Step[];
  };

  /**
   * Steps of a job that can run on Windows whose script reads an environment variable the POSIX
   * way (`$NAME`, `"$NAME"`) but would run in PowerShell, where `$NAME` is an unset PowerShell
   * variable and expands to nothing. Windows' default shell is pwsh unless the step, the job or
   * the workflow names one; a step that names pwsh means PowerShell's `$env:NAME` on purpose.
   */
  function posixStepsOutsideBash(yaml: string): string[] {
    const wf = Bun.YAML.parse(yaml) as {
      defaults?: { run?: { shell?: string } };
      jobs: Record<string, Job>;
    };
    const out: string[] = [];
    for (const [id, job] of Object.entries(wf.jobs)) {
      const where = JSON.stringify([job["runs-on"], job.strategy]);
      if (!where.includes("windows")) continue;
      for (const step of job.steps ?? []) {
        if (!step.run || !/\$[A-Za-z_]/.test(step.run)) continue;
        const shell = step.shell ?? job.defaults?.run?.shell ?? wf.defaults?.run?.shell;
        if (shell === undefined) out.push(`${id}: ${step.name ?? step.run.split("\n")[0]}`);
      }
    }
    return out;
  }

  test("every such step in ci.yml names its shell, itself or through its job", () => {
    const yaml = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    expect(posixStepsOutsideBash(yaml)).toEqual([]);
  });

  test("positive control: a $NAME step on a Windows leg with no shell is caught", () => {
    const yaml = `
jobs:
  check:
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    runs-on: \${{ matrix.os }}
    steps:
      - run: bun test --rerun-each "$TEST_REPEAT"
      - run: bun run check
      - shell: bash
        run: echo "$TEST_REPEAT"
      - shell: pwsh
        run: echo $env:TEST_REPEAT
  linux:
    runs-on: ubuntu-latest
    steps:
      - run: echo "$HOME"
`;
    expect(posixStepsOutsideBash(yaml)).toEqual(['check: bun test --rerun-each "$TEST_REPEAT"']);
  });
});

describe("[CI-2] one workflow, one required check", () => {
  type Wf = {
    jobs: Record<
      string,
      { needs?: string | string[]; if?: string; steps?: { id?: string; run?: string }[] }
    >;
  };
  const ciYaml = () => readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");

  /** The pattern the `changes` job greps: a changed file it matches is documentation. */
  function docsPattern(yaml: string): RegExp {
    const wf = Bun.YAML.parse(yaml) as Wf;
    const run = wf.jobs.changes?.steps?.find((s) => s.id === "diff")?.run ?? "";
    const m = /grep -qvE '([^']+)'/.exec(run);
    if (!m) throw new Error("the changes job has no `grep -qvE '<pattern>'`");
    return new RegExp(m[1] as string);
  }
  /** What the `changes` job answers for a pull request that changed these files. */
  const needsCode = (re: RegExp, files: string[]) => files.some((f) => !re.test(f));

  test("docs, top-level Markdown and the tracker's .beads/ export are documentation; anything else is code", () => {
    const re = docsPattern(ciYaml());
    // PR #27 changed only these and ran every heavy leg.
    expect(needsCode(re, [".beads/issues.jsonl", ".beads/interactions.jsonl"])).toBe(false);
    expect(
      needsCode(re, ["docs/TESTING.md", "README.md", "CHANGELOG.md", ".beads/config.yaml"]),
    ).toBe(false);
    for (const code of [
      "src/main/index.ts",
      "tests/floors.json",
      ".github/workflows/ci.yml",
      "package.json",
      "native/akou-capture/README.md",
      "scripts/.beads/x.ts",
    ])
      expect({ code, needsCode: needsCode(re, ["docs/index.md", code]) }).toEqual({
        code,
        needsCode: true,
      });
  });

  test("a workflow ci.yml never runs is no code, ci.yml and an unlisted workflow are", () => {
    const re = docsPattern(ciYaml());
    // Every workflow in the tree but ci.yml is listed, so none starts the macOS and Windows legs.
    const workflows = readdirSync(join(ROOT, ".github", "workflows")).map(
      (f) => `.github/workflows/${f}`,
    );
    expect(workflows.filter((f) => needsCode(re, [f]))).toEqual([".github/workflows/ci.yml"]);
    expect(
      needsCode(re, [
        ".github/dependabot.yml",
        ".github/zizmor.yml",
        ".github/scripts/site-check.py",
      ]),
    ).toBe(false);
    expect(needsCode(re, [".github/workflows/new.yml"])).toBe(true);
    expect(needsCode(re, [".github/workflows/release.yml", "scripts/build-app.ts"])).toBe(true);
  });

  test("a new push cancels a pull request's older run; main, a tag and a dispatch are never cancelled", () => {
    for (const f of ["ci", "models", "release"]) {
      const wf = Bun.YAML.parse(
        readFileSync(join(ROOT, ".github", "workflows", `${f}.yml`), "utf8"),
      ) as { concurrency?: Record<string, unknown> };
      expect(wf.concurrency).toEqual({
        group: `${f}-\${{ github.ref }}`,
        "cancel-in-progress": `\${{ github.event_name == 'pull_request' }}`,
      });
    }
  });

  test("positive control: the filter before the fix counted a tracker-only change as code", () => {
    const before = ciYaml().replace("^(docs/|\\.beads/|", "^(docs/|");
    expect(before).not.toBe(ciYaml());
    expect(needsCode(docsPattern(before), [".beads/issues.jsonl"])).toBe(true);
  });

  /** Jobs that are neither the aggregate nor in its `needs`: a leg that could fail unseen. */
  function outsideAggregate(yaml: string): string[] {
    const wf = Bun.YAML.parse(yaml) as Wf;
    const agg = wf.jobs["ci-ok"];
    if (!agg) return ["ci-ok is missing"];
    const needs = new Set([agg.needs ?? []].flat());
    const out = Object.keys(wf.jobs).filter((j) => j !== "ci-ok" && !needs.has(j));
    if (agg.if !== "always()") out.push("ci-ok must run with if: always()");
    return out;
  }

  test("ci-ok needs every other job and always runs, so a failed leg turns it red", () => {
    expect(outsideAggregate(ciYaml())).toEqual([]);
  });

  test("positive control: a leg left out of ci-ok's needs is caught", () => {
    const extra = ciYaml().replace(
      /\n {2}ci-ok:\n/,
      "\n  stray:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: exit 1\n\n  ci-ok:\n",
    );
    expect(outsideAggregate(extra)).toEqual(["stray"]);
  });

  /** ci-ok's step, run as Actions runs it (`bash -e`), with `needs` as RESULTS: its exit code. */
  function ciOkExit(run: string, results: Record<string, string | null> | string): number {
    const json =
      typeof results === "string"
        ? results
        : JSON.stringify(
            Object.fromEntries(Object.entries(results).map(([k, r]) => [k, { result: r }])),
          );
    const r = Bun.spawnSync(["bash", "-e", "-c", run], {
      env: { PATH: process.env.PATH ?? "", RESULTS: json },
      stdout: "pipe",
      stderr: "pipe",
    });
    return r.exitCode;
  }
  const ciOkRun = () => {
    const steps = (Bun.YAML.parse(ciYaml()) as Wf).jobs["ci-ok"]?.steps ?? [];
    const run = steps.find((s) => s.run?.includes("RESULTS"))?.run;
    if (!run) throw new Error("ci-ok has no step that reads RESULTS");
    return run;
  };
  /** Every leg ci-ok needs passed, then `leg` set to `result`. */
  const legs = (leg?: string, result?: string | null) => {
    const needs = [(Bun.YAML.parse(ciYaml()) as Wf).jobs["ci-ok"]?.needs ?? []].flat();
    const out: Record<string, string | null> = Object.fromEntries(needs.map((n) => [n, "success"]));
    if (leg !== undefined) out[leg] = result ?? null;
    return out;
  };

  // The step is a bash script calling jq, which the Windows check runs neither of.
  test.skipIf(process.platform === "win32")(
    "ci-ok passes when every leg passed or was skipped on purpose (skipped on Windows: no bash)",
    () => {
      const run = ciOkRun();
      expect(ciOkExit(run, legs())).toBe(0);
      // A docs-only change: `changes` and the one-OS check run, every other leg is skipped.
      const docsOnly = Object.fromEntries(
        Object.keys(legs()).map((n) => [
          n,
          ["changes", "check", "workflows"].includes(n) ? "success" : "skipped",
        ]),
      );
      expect(ciOkExit(run, docsOnly)).toBe(0);
    },
  );

  // The run of 2026-12-02 (46950788213, attempt 3): the macOS check never got a runner, `needs`
  // said "abandoned", and the old step passed, so a tag could have shipped without that check.
  test.skipIf(process.platform === "win32")(
    "ci-ok fails on any other result, a new or empty one included, and on unreadable input (skipped on Windows: no bash)",
    () => {
      const run = ciOkRun();
      const red = ["failure", "cancelled", "abandoned", "", "neutral", null].filter(
        (r) => ciOkExit(run, legs("check", r)) === 0,
      );
      expect(red).toEqual([]);
      expect(ciOkExit(run, "not json")).not.toBe(0);
    },
  );

  test.skipIf(process.platform === "win32")(
    "positive control: the step before the fix passed an abandoned leg (skipped on Windows: no bash)",
    () => {
      const before = [
        `echo "$RESULTS" | jq -r 'to_entries[] | "\\(.key): \\(.value.result)"'`,
        `if echo "$RESULTS" | jq -e '[.[] | .result] | any(. == "failure" or . == "cancelled")' > /dev/null; then`,
        "  exit 1",
        "fi",
      ].join("\n");
      expect(ciOkExit(before, legs("check", "failure"))).toBe(1);
      expect(ciOkExit(before, legs("check", "abandoned"))).toBe(0);
      expect(ciOkExit(ciOkRun(), legs("check", "abandoned"))).toBe(1);
    },
  );
});

describe("[TS-20] the two-voice diarization smoke guards main from ci.yml", () => {
  type Job = {
    needs?: string | string[];
    if?: string;
    strategy?: unknown;
    steps?: { id?: string; run?: string }[];
  };
  const wf = () =>
    Bun.YAML.parse(readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8")) as {
      jobs: Record<string, Job>;
    };

  /** The pattern the `changes` job greps for the diarization leg. */
  function diarizePattern(): RegExp {
    const run = wf().jobs.changes?.steps?.find((s) => s.id === "diff")?.run ?? "";
    const m = /grep -qE '([^']+)' changed\.txt; then\s+echo "diarize=true"/.exec(run);
    if (!m) throw new Error("the changes job has no diarize filter");
    return new RegExp(m[1] as string);
  }

  test("the diarize leg runs on three OSes under ci-ok, when its own paths change", () => {
    const jobs = wf().jobs;
    const leg = jobs.diarize;
    expect(leg?.if).toBe("needs.changes.outputs.diarize == 'true'");
    expect(JSON.stringify(leg?.strategy)).toContain("windows");
    expect(JSON.stringify(leg?.strategy)).toContain("macos");
    expect(JSON.stringify(leg?.strategy)).toContain("ubuntu");
    expect([jobs["ci-ok"]?.needs].flat()).toContain("diarize");
    expect(leg?.steps?.some((s) => s.run?.includes("scripts/diarize-smoke.ts"))).toBe(true);
    // One workflow: the separate diarize.yml is gone.
    expect(existsSync(join(ROOT, ".github", "workflows", "diarize.yml"))).toBe(false);
  });

  test("the diarize filter picks the helper, its client, the smoke and its fixtures, and nothing else", () => {
    const re = diarizePattern();
    for (const f of [
      "native/akou-diarize/src/main.rs",
      "native/akou-diarize/Cargo.lock",
      "src/main/asr/nemotron.ts",
      "src/main/asr/models.ts",
      "scripts/diarize-smoke.ts",
      "tests/fixtures/two-voices.wav",
      "NOTICE",
      ".github/workflows/ci.yml",
    ])
      expect({ f, hit: re.test(f) }).toEqual({ f, hit: true });
    for (const f of [
      "native/akou-capture/src/main.rs",
      "src/main/asr/sherpa.ts",
      "docs/TESTING.md",
      "tests/ui/window.test.ts",
      "NOTICE.md",
    ])
      expect({ f, hit: re.test(f) }).toEqual({ f, hit: false });
  });
});
