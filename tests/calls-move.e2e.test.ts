/**
 * Moving a call to another workspace from the CLI (docs/ux/CLI.md CLI-26, PROGRAMMABILITY PG-A4):
 * `akou calls move CALL -w WS` and `-c CALL`, `--json`, usage errors, unknown call, bad workspace,
 * same workspace, and the live-call refusal telling the user to move it after it ends.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../src/main/cli/cli.ts";
import { EXIT } from "../src/main/cli/client.ts";
import { type AppRig, appRig } from "./api-helpers.ts";
import { LogBuilder, T0, tempDir } from "./helpers.ts";

const LONG = 30_000;
const SAVED = "01J8Z6Q4M2VX0K7B3D4E5MOVE0";
const SPLIT = "01J8Z6Q4M2VX0K7B3D4E5SPL1T";
const UNKNOWN = "01J8Z6Q4M2VX0K7B3D4E5NOPE0";
const FOLDER = "2026-09-23_153612_move";

/** A saved call whose log says workspace `work`, written before the app starts. */
function seedSaved(home: string, id = SAVED, workspace = "work", folder = FOLDER): string {
  const b = new LogBuilder();
  b.created({ id, workspace: "work", title: "Weekly sync" });
  b.partStarted(1, T0);
  b.seg({ id: "l000001", ch: "call", w0: T0 + 1000, text: "hello there" });
  b.partEnded(1, "stop", 2);
  b.add({ type: "call.ended", reason: "stop" });
  const dir = join(home, "Recordings", "akou", workspace, folder);
  mkdirSync(join(dir, "audio"), { recursive: true });
  writeFileSync(
    join(dir, "events.jsonl"),
    `${b.events.map((e) => JSON.stringify(e)).join("\n")}\n`,
  );
  return dir;
}

describe("[CLI-26] akou calls move", () => {
  let home: { dir: string; cleanup: () => void };
  let rig: AppRig;

  beforeAll(async () => {
    home = tempDir("akou-move-");
    seedSaved(home.dir);
    rig = await appRig({ home: home.dir });
  }, LONG);

  afterAll(async () => {
    await rig?.close();
    home?.cleanup();
  });

  const root = () => join(home.dir, "Recordings", "akou");

  async function run(argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      argv,
      {
        env: { ...process.env, ...rig.env },
        out: (t) => out.push(t),
        err: (t) => err.push(t),
      },
      { launch: null },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  const eventsOf = async (id: string) =>
    (await rig.api("GET", `/calls/${id}/events`)).body.events as {
      type: string;
      rev?: number;
      workspace?: string;
      by?: string;
    }[];

  const listedIn = async (workspace: string) =>
    (
      (await rig.api("GET", `/calls?workspace=${encodeURIComponent(workspace)}`)).body.calls as {
        id: string;
      }[]
    ).map((c) => c.id);

  test("moves a call with positional CALL and -c CALL, updates disk and log", async () => {
    const r = await run(["calls", "move", SAVED, "-w", "personal"]);
    expect([r.code, r.out, r.err]).toEqual([EXIT.ok, `${SAVED} is now in personal`, ""]);
    expect(existsSync(join(root(), "personal", FOLDER, "events.jsonl"))).toBe(true);
    expect(existsSync(join(root(), "work", FOLDER))).toBe(false);
    expect(await listedIn("personal")).toEqual([SAVED]);
    expect(await listedIn("work")).toEqual([]);
    const moved = (await eventsOf(SAVED)).filter((e) => e.type === "call.moved");
    expect(moved).toMatchObject([{ rev: 1, workspace: "personal", by: "agent:cli" }]);

    // `-c CALL` works the same way and increments rev.
    const back = await run(["calls", "move", "-c", SAVED, "-w", "work"]);
    expect([back.code, back.out, back.err]).toEqual([EXIT.ok, `${SAVED} is now in work`, ""]);
    expect(existsSync(join(root(), "work", FOLDER, "events.jsonl"))).toBe(true);
    expect(existsSync(join(root(), "personal", FOLDER))).toBe(false);
    const allMoved = (await eventsOf(SAVED)).filter((e) => e.type === "call.moved");
    expect(allMoved.map((e) => [e.rev, e.workspace])).toEqual([
      [1, "personal"],
      [2, "work"],
    ]);
  });

  test("--json prints the API body, and same workspace writes no new event", async () => {
    const r = await run(["calls", "move", "last", "-w", "personal", "--json"]);
    expect(r.code).toBe(EXIT.ok);
    const body = JSON.parse(r.out);
    expect(body).toMatchObject({
      ok: true,
      call: SAVED,
      title: "Weekly sync",
      workspace: "personal",
    });
    expect(typeof body.seq).toBe("number");
    const countBefore = (await eventsOf(SAVED)).filter((e) => e.type === "call.moved").length;

    // Moving to the same workspace succeeds without writing a new event.
    const same = await run(["calls", "move", SAVED, "-w", "personal"]);
    expect([same.code, same.out, same.err]).toEqual([
      EXIT.ok,
      `${SAVED} is already in personal`,
      "",
    ]);
    const sameJson = await run(["calls", "move", SAVED, "-w", "personal", "--json"]);
    expect(sameJson.code).toBe(EXIT.ok);
    expect(JSON.parse(sameJson.out)).toMatchObject({
      ok: true,
      call: SAVED,
      workspace: "personal",
      seq: null,
    });
    expect((await eventsOf(SAVED)).filter((e) => e.type === "call.moved")).toHaveLength(
      countBefore,
    );
  });

  test("refuses missing -w, missing call, extra words and conflicting -c with exit 64", async () => {
    const noWs = await run(["calls", "move", SAVED]);
    expect(noWs.code).toBe(EXIT.usage);
    expect(noWs.err).toContain("-w");

    const noCall = await run(["calls", "move", "-w", "work"]);
    expect(noCall.code).toBe(EXIT.usage);
    expect(noCall.err).toContain("calls move");

    const bare = await run(["calls", "move"]);
    expect(bare.code).toBe(EXIT.usage);

    const extra = await run(["calls", "move", SAVED, "last", "-w", "personal"]);
    expect(extra.code).toBe(EXIT.usage);
    expect(extra.err).toContain("takes one call");

    const twice = await run(["calls", "move", SAVED, "-c", "last", "-w", "work"]);
    expect(twice.code).toBe(EXIT.usage);
    expect(twice.err).toContain("the call is named twice");

    const renameWithWs = await run(["calls", "rename", SAVED, "New title", "-w", "work"]);
    expect(renameWithWs.code).toBe(EXIT.usage);
    expect(renameWithWs.err).toContain("calls move");
  });

  test("finishes a move that stopped between the folder and the log", async () => {
    // akou stopped after the folder moved to `clients` and before `call.moved` was written.
    const split = tempDir("akou-move-split-");
    seedSaved(split.dir, SPLIT, "clients", "2026-09-22_101500_split");
    const other = await appRig({ home: split.dir });
    try {
      const move = () => other.api("PATCH", `/calls/${SPLIT}`, { workspace: "clients" });
      expect((await other.api("GET", `/calls/${SPLIT}`)).body.workspace).toBe("work");
      const first = await move();
      expect([first.status, first.body.workspace, typeof first.body.seq]).toEqual([
        200,
        "clients",
        "number",
      ]);
      expect((await other.api("GET", `/calls/${SPLIT}`)).body.workspace).toBe("clients");
      expect((await move()).body).toMatchObject({ workspace: "clients", seq: null });
    } finally {
      await other.close();
      split.cleanup();
    }
  });

  test("unknown call exits 3, with and without --json", async () => {
    const r = await run(["calls", "move", UNKNOWN, "-w", "work"]);
    expect(r.code).toBe(EXIT.notLive);
    expect(r.err).toContain(UNKNOWN);

    const byFlag = await run(["calls", "move", "-c", UNKNOWN, "-w", "work", "--json"]);
    expect(byFlag.code).toBe(EXIT.notLive);
    expect(JSON.parse(byFlag.out)).toMatchObject({ error: "not_found", call: UNKNOWN });
  });

  test("bad workspace exits 64 with bad_workspace and leaves the call where it was", async () => {
    for (const bad of [".trash", "../escape", ""]) {
      const r = await run(["calls", "move", SAVED, "-w", bad, "--json"]);
      expect([bad, r.code, JSON.parse(r.out).error]).toEqual([bad, EXIT.usage, "bad_workspace"]);
    }
    const plain = await run(["calls", "move", SAVED, "-w", ".trash"]);
    expect(plain.code).toBe(EXIT.usage);
    expect(plain.err).toContain(".trash");
    expect(await listedIn("personal")).toEqual([SAVED]);
  });

  test(
    "refuses a live call with live_call and says to move it after it ends, then moves once stopped",
    async () => {
      const live = await rig.startCall({ workspace: "work", title: "Standup" });
      try {
        const plain = await run(["calls", "move", "live", "-w", "personal"]);
        expect(plain.code).toBe(EXIT.usage);
        expect(plain.err).toContain("move it after it ends");

        const json = await run(["calls", "move", "-c", live, "-w", "personal", "--json"]);
        expect(json.code).toBe(EXIT.usage);
        expect(JSON.parse(json.out)).toMatchObject({
          error: "live_call",
          message: "the call is recording; move it after it ends",
          call: live,
        });
        expect((await rig.api("GET", `/calls/${live}`)).body).toMatchObject({
          state: "recording",
          workspace: "work",
        });
      } finally {
        await rig.api("POST", "/calls/live/stop");
      }

      const after = await run(["calls", "move", live, "-w", "personal"]);
      expect([after.code, after.out, after.err]).toEqual([
        EXIT.ok,
        `${live} is now in personal`,
        "",
      ]);
      expect((await rig.api("GET", `/calls/${live}`)).body.workspace).toBe("personal");
    },
    LONG,
  );
});
