/**
 * macOS naps an app with nothing on screen, and a nap stops the live transcript on a busy Mac
 * (TRAPS "App Nap during a call"): akou holds an activity from a call's start to the end of its
 * final pass, and never longer. The system's activity is a fake here, except in the last test.
 */

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { LogEvent } from "../src/core/log/events.ts";
import { Activity, systemActivity } from "../src/main/app-nap.ts";
import { type AppRig, appRig, type RigOptions, speechWav } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { tempDir } from "./helpers.ts";

setDefaultTimeout(60_000);

const home = tempDir("akou-app-nap-");
const wav = speechWav(home.dir);
afterAll(() => home.cleanup());

/** A system activity that counts what is held, and how often it was asked for. */
function fakeActivity() {
  const a = {
    held: 0,
    asked: 0,
    begin: () => {
      a.held++;
      a.asked++;
      return () => {
        a.held--;
      };
    },
  };
  return a;
}

async function withApp(o: RigOptions, fn: (rig: AppRig) => Promise<void>): Promise<void> {
  const rig = await appRig({ helperArgs: ["--wav", wav], ...o });
  try {
    await fn(rig);
  } finally {
    await rig.close();
  }
}

const has = async (rig: AppRig, id: string, type: LogEvent["type"]) =>
  (await rig.app.events(id, 0)).some((e: LogEvent) => e.type === type);

describe("[F0.17] akou is not napped while a call works", () => {
  test("held from the start through the final pass, once for overlapping calls, then let go", async () => {
    const a = fakeActivity();
    let read = () => {};
    const reading = new Promise<void>((r) => {
      read = r;
    });
    // The first call's final pass stays open until the test lets it end.
    let heldAtFinal: number | null = null;
    const finalAudio: RigOptions["finalAudio"] = ({ parts }) => {
      heldAtFinal ??= a.held;
      return { kind: "wav", files: Object.fromEntries(parts.map((p) => [p, wav])) };
    };
    await withApp({ activity: a.begin, finalAudio }, async (rig) => {
      await until(() => rig.app.recognizer() === "ready", 20_000, "the recognizer");
      expect(a.asked).toBe(0);
      const one = await rig.startCall({});
      expect(a.held).toBe(1);
      await until(() => has(rig, one, "seg"), 20_000, "a line");
      const c = await rig.app.call(one);
      // Its log held open is what a pass still writing looks like.
      const release = c.holdWriter();
      void reading.then(release);
      expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
      await until(() => has(rig, one, "final.done"), 20_000, "the first final pass");
      expect(heldAtFinal).toBe(1);
      expect(a.held).toBe(1);
      const two = await rig.startCall({});
      read();
      await until(() => !c.busy(), 5000, "the first call at rest");
      // The first call's end takes nothing from the one that records.
      expect(a.held).toBe(1);
      expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
      await until(() => has(rig, two, "final.done"), 20_000, "the second final pass");
      await until(() => a.held === 0, 5000, "the release");
      expect(a.asked).toBe(1);
    });
    expect(a.held).toBe(0);
  });

  test("let go after a start that fails, and after a helper that keeps dying", async () => {
    const a = fakeActivity();
    await withApp(
      { activity: a.begin, helperArgs: ["--exit-before-capturing", "77"] },
      async (rig) => {
        expect((await rig.api("POST", "/calls", {})).status).not.toBe(201);
        expect(a.asked).toBe(1);
        await until(() => a.held === 0, 5000, "the release after a failed start");
      },
    );
    const b = fakeActivity();
    await withApp({ activity: b.begin, helperArgs: ["--crash-at", "0.1"] }, async (rig) => {
      const id = await rig.startCall({});
      await until(() => has(rig, id, "call.ended"), 40_000, "the interrupted call's end");
      await until(() => b.held === 0, 20_000, "the release after an interrupted call");
      expect(b.asked).toBeGreaterThan(0);
    });
  });

  test("let go by a quit during a call", async () => {
    const a = fakeActivity();
    await withApp({ activity: a.begin }, async (rig) => {
      await rig.startCall({});
      expect(a.held).toBe(1);
      await rig.app.quit();
      expect(a.held).toBe(0);
    });
  });

  test("a system that refuses never breaks a call, and is asked once for each work", async () => {
    let asked = 0;
    const activity = () => {
      asked++;
      throw new Error("refused");
    };
    await withApp({ activity }, async (rig) => {
      const id = await rig.startCall({});
      await until(() => has(rig, id, "seg"), 20_000, "a line");
      expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
      await until(() => has(rig, id, "call.ended"), 10_000, "the end");
      expect(rig.logs.filter((l) => l.msg === "App Nap: refused").length).toBe(asked);
      expect(asked).toBe(1);
    });
    // A release that throws is logged too.
    const said: string[] = [];
    const guard = new Activity(
      () => () => {
        throw new Error("gone");
      },
      (m) => said.push(m),
    );
    guard.set(true);
    guard.set(false);
    guard.set(false);
    expect(said).toEqual(["App Nap: gone"]);
  });

  test("only macOS has an activity to ask for, and it gives one and takes it back", () => {
    expect(systemActivity("linux")).toBeUndefined();
    expect(systemActivity("win32")).toBeUndefined();
    const begin = systemActivity();
    expect(begin !== undefined).toBe(process.platform === "darwin");
    const [one, two] = [begin?.(), begin?.()];
    one?.();
    two?.();
  });
});
