/**
 * The CLI on a real terminal (docs/ux/CLI.md sections 8 and 11): the real `akou` entry point under
 * a pseudo-terminal against a headless app, every byte read raw.
 *
 * - CLI-20: colour on a terminal only, and never colour alone.
 * - CLI-24: `akou watch`, the live call in a terminal.
 * - CLI-21: Ctrl-C ends the command, never the recording.
 *
 * Bun's pseudo-terminal is POSIX only, so the terminal cases skip on Windows; the piped halves
 * run everywhere.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HarnessProvider } from "../src/main/llm/harness.ts";
import type { CompleteRequest, CompleteResult, Provider } from "../src/main/llm/provider.ts";
import { type AppRig, appRig } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { cliChild } from "./cli-helpers.ts";
import { tempDir } from "./helpers.ts";
import { ptyAkou } from "./pty-helpers.ts";

const LONG = 60_000;
const NO_PTY = process.platform === "win32";
const ESC = "\x1b";

/** Writes one committed live line through the call's one writer, as the live pass would. */
function seg(rig: AppRig, call: string, n: number, ch: "mic" | "call", spk: string, text: string) {
  const w0 = Date.now() - 60_000 + n * 1000;
  return rig.app.write(call, {
    type: "seg",
    id: `l9${String(n).padStart(5, "0")}`,
    rev: 1,
    layer: "live",
    part: 1,
    ch,
    spk,
    a0: n,
    a1: n + 0.9,
    w0,
    w1: w0 + 900,
    text,
    model: "fake",
  } as never);
}

/** The speaker label of each `HH:MM:SS NAME: text` row, with the colour code around it. */
function speakerColours(out: string): Map<string, Set<string>> {
  const seen = new Map<string, Set<string>>();
  const e = "\\x1b";
  const row = new RegExp(`\\d\\d:\\d\\d:\\d\\d ${e}\\[(\\d+)m([^${e}]+)${e}\\[0m: `, "g");
  for (const m of out.matchAll(row)) {
    const name = m[2] as string;
    seen.set(name, (seen.get(name) ?? new Set()).add(m[1] as string));
  }
  return seen;
}

describe("[CLI-20] Colour on a terminal only, and never colour alone", () => {
  let rig: AppRig;
  let id: string;
  let env: Record<string, string | undefined>;

  beforeAll(async () => {
    rig = await appRig();
    env = { ...process.env, ...rig.env, NO_COLOR: undefined };
    id = await rig.startCall({ title: "Colours", withoutModels: true });
    await seg(rig, id, 1, "mic", "you", "can we move the release");
    await seg(rig, id, 2, "call", "c2", "thursday works");
    await seg(rig, id, 3, "call", "c3", "I can take the migration");
    await seg(rig, id, 4, "call", "c2", "then thursday it is");
    await seg(rig, id, 5, "mic", "you", "great");
    await seg(rig, id, 6, "call", "c3", "done by tomorrow");
  }, LONG);
  afterAll(() => rig.close());

  test.skipIf(NO_PTY)(
    "on a terminal, tail colours each speaker, one colour per speaker across lines (not on Windows: no pty)",
    async () => {
      const t = ptyAkou(env, ["tail", "-c", id]);
      expect(await t.exited).toBe(0);
      const colours = speakerColours(t.bytes());
      expect([...colours.keys()].sort()).toEqual(["Ana", "Speaker 2", "Speaker 3"]);
      for (const [name, codes] of colours) expect([name, codes.size]).toEqual([name, 1]);
      const distinct = new Set([...colours.values()].map((s) => [...s][0]));
      expect(distinct.size).toBe(3);
      // The words are all there, colour or not.
      expect(t.bytes()).toContain("then thursday it is");
    },
    LONG,
  );

  test.skipIf(NO_PTY)(
    "NO_COLOR, TERM=dumb and --format md turn it off on a terminal (not on Windows: no pty)",
    async () => {
      for (const extra of [{ NO_COLOR: "1" }, { TERM: "dumb" }]) {
        const t = ptyAkou({ ...env, ...extra }, ["tail", "-c", id]);
        expect(await t.exited).toBe(0);
        expect(t.bytes()).toContain("then thursday it is");
        expect([extra, t.bytes().includes(ESC)]).toEqual([extra, false]);
      }
      // An empty NO_COLOR is unset, as no-color.org says: colour stays on.
      const empty = ptyAkou({ ...env, NO_COLOR: "" }, ["tail", "-c", id]);
      expect(await empty.exited).toBe(0);
      expect(empty.bytes()).toContain(ESC);
    },
    LONG,
  );

  test("piped, tail has no escape byte", async () => {
    const r = await cliChild(env, ["tail", "-c", id]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("then thursday it is");
    expect(r.out.includes(ESC)).toBe(false);
  });

  test.skipIf(NO_PTY)(
    "status on a terminal shows a dead channel in red and with the word dead (not on Windows: no pty)",
    async () => {
      const dead = await appRig({ helperArgs: ["--call-dead-at", "0.3"] });
      try {
        await dead.startCall({ title: "Dead side", withoutModels: true });
        await until(
          async () =>
            ((await dead.api("GET", "/status")).body.live?.health ?? []).some(
              (h: { ch: string; state: string }) => h.ch === "call" && h.state === "dead",
            ),
          15_000,
          "the call side to be dead",
        );
        const denv = { ...process.env, ...dead.env, NO_COLOR: undefined };
        const t = ptyAkou(denv, ["status"]);
        expect(await t.exited).toBe(0);
        expect(t.bytes()).toContain("call: \x1b[31mdead\x1b[0m");
        // Positive control of the other half: piped, the word stays and the colour goes.
        const piped = await cliChild(denv, ["status"]);
        expect(piped.out).toMatch(/^ {2}call: dead/m);
        expect(piped.out.includes(ESC)).toBe(false);
      } finally {
        await dead.close();
      }
    },
    LONG,
  );
});

const ANSWER = "The release moves to Thursday, if the migration lands tomorrow.";

/** Answers in two chunks, and holds the second until the test calls `release`. */
class FakeProvider implements Provider {
  readonly id = "harness" as const;
  readonly questions: string[] = [];
  release: () => void = () => {};
  async available() {
    return { ok: true as const, detail: "fake" };
  }
  async complete(req: CompleteRequest, onToken: (t: string) => void): Promise<CompleteResult> {
    this.questions.push(JSON.stringify(req));
    const held = new Promise<void>((r) => {
      this.release = r;
    });
    onToken(ANSWER.slice(0, 20));
    await held;
    onToken(ANSWER.slice(20));
    return { text: ANSWER, model: "fake/1.0" };
  }
}

describe("[CLI-24] Follow and ask a live call in the terminal with akou watch", () => {
  const provider = new FakeProvider();
  let rig: AppRig;
  let id: string;
  let env: Record<string, string | undefined>;

  beforeAll(async () => {
    rig = await appRig({ provider });
    env = { ...process.env, ...rig.env, NO_COLOR: undefined };
    // No live pass: every line and the in-progress line are the test's own.
    id = await rig.startCall({ title: "Weekly sync", withoutModels: true });
    await seg(rig, id, 1, "mic", "you", "Can we move the release to Thursday?");
    await seg(rig, id, 2, "call", "c2", "Thursday works if the migration lands tomorrow.");
  }, LONG);
  afterAll(() => rig.close());

  test.skipIf(NO_PTY)(
    "the line being spoken takes a new name, a cleared one and a merge at once, with no new committed line (not on Windows: no pty)",
    async () => {
      const t = ptyAkou(env, ["watch"]);
      const speakers = (path: string, body: unknown) =>
        rig.api("POST", `/calls/${id}/speakers${path}`, body);
      try {
        await t.waitFor("ask> ");
        const view = (await rig.app.call(id)).view;
        view.provisional.update({
          ch: "call",
          part: 1,
          pseq: 1,
          text: "still talking",
          w0: Date.now(),
          at: Date.now(),
          spk: "c2",
        });
        let from = await t.waitFor("still talking");
        for (const [path, body, label] of [
          ["", { spk: "c2", name: "Dana" }, "Dana"],
          ["/unname", { spk: "c2" }, "Speaker 2"],
          ["", { spk: "c7", name: "Eva" }, null],
          ["/merge", { from: "c2", into: "c7" }, "Eva"],
          ["/unmerge", { spk: "c2" }, "Speaker 2"],
          ["/unname", { spk: "c7" }, null],
        ] as const) {
          expect((await speakers(path, body)).status).toBe(200);
          if (label) from = await t.waitFor(`${label}  still talking`, 5000, from + 1);
        }
      } finally {
        t.kill();
        (await rig.app.call(id)).view.provisional.clear("call");
      }
    },
    LONG,
  );

  test.skipIf(NO_PTY)(
    "lines in order with wall times, the in-progress line redrawn in place, ask, /note, /stop and Ctrl-D (not on Windows: no pty)",
    async () => {
      const t = ptyAkou(env, ["watch"]);
      try {
        await t.waitFor('Recording "Weekly sync" in work');
        // The committed lines so far, in order, each with its wall time.
        const first = await t.waitFor("Can we move the release to Thursday?");
        const second = await t.waitFor("Thursday works if the migration lands tomorrow.");
        expect(first).toBeLessThan(second);
        expect(t.bytes()).toMatch(/\d\d:\d\d:\d\d \S*Ana\S*: Can we move/);
        await t.waitFor("ask> ");

        // A line committed while watching prints above the prompt.
        await seg(rig, id, 3, "call", "c3", "I can take the migration.");
        await t.waitFor("I can take the migration.");

        // The in-progress line: two renders of one open segment, redrawn in place.
        const view = (await rig.app.call(id)).view;
        const w0 = Date.now();
        view.provisional.update({
          ch: "call",
          part: 1,
          pseq: 1,
          text: "so the",
          w0,
          at: Date.now(),
          spk: "c2",
        });
        const a = await t.waitFor("so the");
        view.provisional.update({
          ch: "call",
          part: 1,
          pseq: 2,
          text: "so the plan is",
          w0,
          at: Date.now(),
          spk: "c2",
        });
        const b = await t.waitFor("so the plan is", 10_000, a + 1);
        const between = t.bytes().slice(a + "so the".length, b);
        expect(between).toContain("\r");
        expect(between).toContain("\x1b[2K");
        expect(between.includes("\n")).toBe(false);
        // It gets its newline only when it commits.
        const w = w0 + 500;
        await rig.app.write(id, {
          type: "seg",
          id: "l900004",
          rev: 1,
          layer: "live",
          part: 1,
          ch: "call",
          spk: "c2",
          a0: 4,
          a1: 5,
          w0,
          w1: w,
          text: "so the plan is final.",
          model: "fake",
        } as never);
        const committed = await t.waitFor("so the plan is final.", 10_000, b);
        expect(t.bytes().slice(a, committed).includes("\n")).toBe(false);
        await until(
          async () => /^so the plan is final\.\r*\n/.test(t.bytes().slice(committed)),
          5000,
          "the committed line's newline",
        );

        // A question streams an answer from the provider: the first chunk is on the terminal
        // while the provider still holds the second.
        const asked = t.bytes().length;
        t.type("what did we decide?\r");
        const chunk = await t.waitFor(ANSWER.slice(0, 20), 10_000, asked);
        expect(t.bytes().includes(ANSWER.slice(20), chunk)).toBe(false);
        provider.release();
        await t.waitFor(ANSWER, 10_000, asked);
        expect(provider.questions.length).toBe(1);

        // `/note` is the CLI's `note`, bound to this call, written as the CLI: no header is the user.
        t.type("/note hello\r");
        await until(
          async () =>
            (
              (await rig.api("GET", `/calls/${id}/events`)).body.events as {
                type: string;
                text?: string;
                by?: string;
              }[]
            ).some((e) => e.type === "note" && e.text === "hello" && e.by === "agent:cli"),
          10_000,
          "a note by the CLI",
        );

        // `/stop` asks first; Enter alone is no.
        const stopAt = t.bytes().length;
        t.type("/stop\r");
        await t.waitFor('Stop recording "Weekly sync"? [y/N]', 10_000, stopAt);
        t.type("\r");
        await t.waitFor("still recording", 10_000, stopAt);
        expect((await rig.api("GET", `/calls/${id}`)).body.state).toBe("recording");

        // Ctrl-D leaves, and the recording goes on.
        t.type("\x04");
        expect(await t.exited).toBe(0);
        const status = await cliChild(env, ["status", "--json"]);
        expect(status.code).toBe(0);
        expect(JSON.parse(status.out).live).toMatchObject({ call: id, state: "recording" });
      } finally {
        t.kill();
      }
    },
    LONG,
  );

  test("piped, it exits 64 and names `akou tail -f`", async () => {
    const r = await cliChild(env, ["watch"]);
    expect(r.code).toBe(64);
    expect(r.err).toContain("akou watch needs a terminal");
    expect(r.err).toContain("`akou tail -f`");
    // It refused before asking the app for anything: the call is untouched.
    expect((await rig.api("GET", `/calls/${id}`)).body.state).toBe("recording");
  });
});

const FAKE_HARNESS = join(import.meta.dir, "fixtures", "fake-harness.ts");

/** The pid a fake harness process wrote to `file`, or 0 when it has not written it yet. */
function pidIn(file: string): number {
  return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
}

/**
 * Whether `pid` runs, asked with signal 0. Never through `ps`: the provider runs in this test's
 * process, so a `Bun.spawnSync(["ps", ...])` holds its abort, its SIGKILL timer and Bun's reaping
 * of the harness for as long as `ps` takes, and under load a `ps -ax` takes tens of seconds (CLI-21).
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(NO_PTY)(
  "[CLI-21] Ctrl-C ends the command, never the recording (not on Windows: no pty)",
  () => {
    let rig: AppRig;
    let id: string;
    let env: Record<string, string | undefined>;
    let tmp: { dir: string; cleanup: () => void };
    let harnessPid: string;
    let childPid: string;
    // Set once both are seen gone, so a pid the system has handed to another process is never killed.
    let ended = false;

    beforeAll(async () => {
      tmp = tempDir();
      harnessPid = join(tmp.dir, "harness.pid");
      childPid = join(tmp.dir, "child.pid");
      // A harness that starts a child of its own, then holds its answer for a minute.
      const provider = new HarnessProvider({
        target: () => ({
          kind: "claude",
          command: [
            process.execPath,
            FAKE_HARNESS,
            join(import.meta.dir, "fixtures", "harness", "claude-ok.jsonl"),
          ],
          version: "2.1.281",
        }),
        env: {
          ...process.env,
          FAKE_DELAY_MS: "60000",
          FAKE_PIDFILE: harnessPid,
          FAKE_GRANDCHILD: "group",
          FAKE_GRANDCHILD_PID: childPid,
        },
      });
      rig = await appRig({ provider });
      env = { ...process.env, ...rig.env };
      id = await rig.startCall({ title: "Weekly sync", withoutModels: true });
      await seg(rig, id, 1, "mic", "you", "Can we move the release to Thursday?");
    }, LONG);
    afterAll(async () => {
      for (const pid of ended ? [] : [pidIn(harnessPid), pidIn(childPid)]) {
        if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
      }
      await rig.close();
      tmp.cleanup();
    });

    test(
      "tail -f: the first Ctrl-C exits 0, and the call is still recording",
      async () => {
        const t = ptyAkou(env, ["tail", "-f", "-c", id]);
        try {
          await t.waitFor("Can we move the release to Thursday?");
          t.type("\x03");
          expect(await t.exited).toBe(0);
          const status = await cliChild(env, ["status", "--json"]);
          expect(JSON.parse(status.out).live).toMatchObject({ call: id, state: "recording" });
        } finally {
          t.kill();
        }
      },
      LONG,
    );

    test(
      "[CLI-21] ask: Ctrl-C exits 130, the provider's processes end, and the call is still recording",
      async () => {
        const t = ptyAkou(env, ["ask", "what moved?", "-c", id]);
        try {
          await until(async () => existsSync(childPid), 15_000, "the harness to start its child");
          const harness = pidIn(harnessPid);
          const child = pidIn(childPid);
          // Positive control: the harness and its child are running before the Ctrl-C.
          expect(harness).toBeGreaterThan(0);
          expect([alive(harness), alive(child)]).toEqual([true, true]);
          t.type("\x03");
          expect(await t.exited).toBe(130);
          expect(t.bytes()).not.toContain("aborted");
          await until(
            async () => !alive(harness) && !alive(child),
            10_000,
            "the harness and its child to end",
          );
          ended = true;
          expect((await rig.api("GET", `/calls/${id}`)).body.state).toBe("recording");
        } finally {
          t.kill();
        }
      },
      LONG,
    );
  },
);
