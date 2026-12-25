/**
 * [CM-1] A finished call leaves memory (docs/TRAPS.md): the manager holds the busy calls and the
 * last idle ones, every other call goes once nothing uses it, and the next read or edit loads it
 * from its log with the same answer. A call something still uses is never loaded a second time.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { LogEvent } from "../src/core/log/events.ts";
import type { CallView } from "../src/core/log/fold.ts";
import { type FollowSink, openFollow } from "../src/main/api/routes/follow.ts";
import type { CallController } from "../src/main/call/call.ts";
import { CallManager } from "../src/main/call/manager.ts";
import { type AppRig, appRig, speechWav } from "./api-helpers.ts";
import { flush, ManualClock, ScriptedEngine, until } from "./capture-helpers.ts";
import { TZ, tempDir } from "./helpers.ts";

const LONG = 60_000;
/** `IDLE_KEPT`, spelled out: a change of it is a change of what an idle app holds. */
const KEPT = 2;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function setup() {
  const { dir: root, cleanup } = tempDir("akou-call-memory-");
  cleanups.push(cleanup);
  const clock = new ManualClock();
  const engine = new ScriptedEngine(clock);
  const mgr = new CallManager({ root, engine, clock, tz: TZ, budgets: { stallMs: 1e12 } });
  return { clock, engine, mgr };
}

/** One call from start to stop, and its id. */
async function finished(s: ReturnType<typeof setup>, req: { title: string; call?: string }) {
  s.engine.onStart = (x) => x.capturing();
  const r = await s.mgr.start({ workspace: "work", ...req });
  if (!r.ok) throw new Error(r.error);
  await s.mgr.stop(r.call);
  // The scripted engine keeps every session it made, and a session reaches its call.
  s.engine.sessions.length = 0;
  return r.call;
}

interface Inside {
  controllers: Map<string, CallController>;
  released: Map<string, { ref: { deref(): CallController | undefined } }>;
}
const inside = (mgr: CallManager) => mgr as unknown as Inside;

/** Opens other calls until the manager no longer holds `id`. */
async function letGo(mgr: CallManager, id: string, others: readonly string[]): Promise<void> {
  for (const o of others) await mgr.open(o);
  expect(inside(mgr).controllers.has(id)).toBe(false);
}

/**
 * Lets go of `id` and has the collector take it. When it really runs is the engine's choice, so
 * this answers as a collected `WeakRef` does; the tests that use it hold nothing of the call.
 */
async function collect(mgr: CallManager, id: string, others: readonly string[]): Promise<void> {
  await letGo(mgr, id, others);
  const r = inside(mgr).released.get(id);
  if (!r) throw new Error("the call was not let go");
  r.ref = { deref: () => undefined };
  expect(mgr.controller(id)).toBeUndefined();
}

/** How many of these calls are in memory once the collector ran. */
async function alive(refs: readonly WeakRef<CallController>[]): Promise<number> {
  for (let i = 0; i < 5; i++) {
    await flush(2);
    Bun.gc(true);
  }
  return refs.filter((r) => r.deref() !== undefined).length;
}

describe("[CM-1] the manager lets go of finished calls", () => {
  test(
    "after 10 calls only the last ones are in memory",
    async () => {
      const s = setup();
      const refs: WeakRef<CallController>[] = [];
      for (let i = 0; i < 10; i++) {
        const id = await finished(s, { title: `Call ${i}` });
        refs.push(new WeakRef(s.mgr.controller(id) as CallController));
      }
      // The collector may still see one or two on the stack; without the rule it is all 10.
      expect(await alive(refs)).toBeLessThanOrEqual(KEPT + 2);
      expect(s.mgr.calls()).toHaveLength(10);
      expect(s.mgr.loaded()).toHaveLength(10);
    },
    LONG,
  );

  test(
    "a call that is live, or whose log is held open, stays however many others open",
    async () => {
      const s = setup();
      const old = [];
      for (let i = 0; i < 4; i++) old.push(await finished(s, { title: `Old ${i}` }));
      const held = old[0] as string;
      const release = ((await s.mgr.open(held)) as CallController).holdWriter();
      const live = await s.mgr.start({ workspace: "work", title: "Live" });
      if (!live.ok) throw new Error(live.error);
      for (const id of old.slice(1)) await s.mgr.open(id);
      expect(inside(s.mgr).controllers.has(held)).toBe(true);
      expect(s.mgr.live()?.id).toBe(live.call);
      // The control: once released, the same opens let it go.
      release();
      for (const id of old.slice(1)) await s.mgr.open(id);
      expect(inside(s.mgr).controllers.has(held)).toBe(false);
      expect(s.mgr.live()?.id).toBe(live.call);
      await s.mgr.stop();
    },
    LONG,
  );

  test(
    "a call let go while something uses its view is the same call when it opens again",
    async () => {
      const s = setup();
      const id = await finished(s, { title: "Read" });
      const others = [await finished(s, { title: "B" }), await finished(s, { title: "C" })];
      // Only the view is kept, as a query keeps it.
      const view = ((await s.mgr.open(id)) as CallController).view as CallView;
      await letGo(s.mgr, id, others);
      await alive([]);
      const c = (await s.mgr.open(id)) as CallController;
      expect(c.view === view).toBe(true);
      const release = c.holdWriter();
      c.record({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
      release();
      expect(view.speakerLabel("c1")).toContain("Ben");
    },
    LONG,
  );

  test(
    "two opens at once of a call that left memory share one controller",
    async () => {
      const s = setup();
      const id = await finished(s, { title: "Twice" });
      const others = [await finished(s, { title: "B" }), await finished(s, { title: "C" })];
      await collect(s.mgr, id, others);
      const [a, b] = await Promise.all([s.mgr.open(id), s.mgr.open(id)]);
      expect(a).not.toBeNull();
      expect(a === b).toBe(true);
      expect(s.mgr.controller(id) === a).toBe(true);
    },
    LONG,
  );

  test(
    "a call resumed after it left memory is live, with the capture and mute it had",
    async () => {
      const s = setup();
      s.engine.onStart = (x) => x.capturing();
      const r = await s.mgr.start({
        workspace: "work",
        title: "Apps",
        call: "app:com.example.call",
      });
      if (!r.ok) throw new Error(r.error);
      await s.mgr.mute();
      await s.mgr.stop();
      s.engine.sessions.length = 0;
      const others = [await finished(s, { title: "B" }), await finished(s, { title: "C" })];
      await collect(s.mgr, r.call, others);
      expect(await s.mgr.restart(r.call)).toMatchObject({ ok: true, part: 2 });
      expect(s.engine.last.opts.call).toBe("app:com.example.call");
      expect(s.mgr.live()?.id).toBe(r.call);
      expect(s.mgr.live()?.muted).toBe(true);
      // Still the one live call, whatever else opens.
      for (const o of others) await s.mgr.open(o);
      expect(await s.mgr.start({ title: "Second" })).toMatchObject({ code: "already_recording" });
      expect(await s.mgr.stop(r.call)).toMatchObject({ ok: true });
    },
    LONG,
  );

  test(
    "a call let go but still used comes back held when it is resumed",
    async () => {
      const s = setup();
      const id = await finished(s, { title: "Used" });
      const c = (await s.mgr.open(id)) as CallController;
      const others = [await finished(s, { title: "B" }), await finished(s, { title: "C" })];
      await letGo(s.mgr, id, others);
      expect(await s.mgr.restart(id)).toMatchObject({ ok: true });
      expect(s.mgr.live() === c).toBe(true);
      await s.mgr.stop();
    },
    LONG,
  );

  test(
    "a call that left memory moves, goes to the trash and comes back",
    async () => {
      const s = setup();
      const id = await finished(s, { title: "Moves" });
      const others = [await finished(s, { title: "B" }), await finished(s, { title: "C" })];
      await collect(s.mgr, id, others);
      expect(await s.mgr.move(id, "other")).toMatchObject({ ok: true });
      expect((await s.mgr.open(id))?.dir).toContain(join("other", ""));
      await collect(s.mgr, id, others);
      expect(await s.mgr.trash(id)).toMatchObject({ ok: true });
      expect(await s.mgr.open(id)).toBeNull();
      expect(await s.mgr.restore(id)).toMatchObject({ ok: true, workspace: "other" });
      expect((await s.mgr.open(id))?.view.call?.title).toBe("Moves");
    },
    LONG,
  );
});

describe("[CM-1] the app over calls that left memory", () => {
  /** An app whose final pass runs on what the fake helper plays. */
  async function rigged(settings: Record<string, unknown> = {}): Promise<AppRig> {
    const t = tempDir("akou-call-memory-wav-");
    const wav = speechWav(t.dir);
    const rig = await appRig({
      settings,
      helperArgs: ["--wav", wav],
      finalAudio: ({ parts }) => ({
        kind: "wav",
        files: Object.fromEntries(parts.map((p) => [p, wav])),
      }),
    });
    cleanups.push(t.cleanup, () => rig.close());
    return rig;
  }

  /** Records a call to the end of its final pass and its hand-off. */
  async function recorded(rig: AppRig, title: string): Promise<string> {
    const id = await rig.startCall({ title });
    await until(
      async () => (await rig.app.events(id, 0)).some((e) => e.type === "seg"),
      10_000,
      "a live line",
    );
    expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
    await finalDone(rig, id, 1);
    return id;
  }

  const finalDone = (rig: AppRig, id: string, times: number) =>
    until(
      async () =>
        (await rig.app.events(id, 0)).filter((e) => e.type === "final.done").length === times &&
        !inside(rig.app.manager).controllers.get(id)?.busy(),
      10_000,
      `final pass ${times}`,
    );

  test(
    "six whole calls, final pass included, leave only the last ones in memory",
    async () => {
      const rig = await rigged();
      const refs: WeakRef<CallController>[] = [];
      for (let i = 0; i < 6; i++) {
        const id = await recorded(rig, `Call ${i}`);
        refs.push(new WeakRef(rig.app.manager.controller(id) as CallController));
      }
      expect(await alive(refs)).toBeLessThanOrEqual(KEPT + 1);
    },
    LONG,
  );

  test(
    "reads, a rename, a speaker's name, an edited line, the final pass and the trash answer the same",
    async () => {
      const rig = await rigged();
      const id = await recorded(rig, "First");
      const others = [await recorded(rig, "B"), await recorded(rig, "C")];
      const gone = () => collect(rig.app.manager, id, others);
      // `now` is the clock of the answer, not the call's.
      const read = async (path: string) => {
        const { now: _, ...body } = (await rig.api("GET", `/calls/${id}${path}`)).body;
        return body;
      };
      const before = [await read(""), await read("/events"), await read("/context")];
      await gone();
      expect(await read("")).toEqual(before[0]);
      await gone();
      expect(await read("/events")).toEqual(before[1]);
      await gone();
      expect((await read("/context")).lines).toEqual(before[2].lines);

      await gone();
      expect((await rig.api("PATCH", `/calls/${id}`, { title: "Renamed" })).status).toBe(200);
      await gone();
      expect((await read("")).title).toBe("Renamed");
      expect(rig.app.manager.calls().find((c) => c.id === id)?.title).toBe("Renamed");

      await gone();
      const named = await rig.api("POST", `/calls/${id}/speakers`, { spk: "you", name: "Ana B" });
      expect(named.status).toBe(200);
      const line = rig.app.manager
        .controller(id)
        ?.view.lines("best")
        .find((l) => l.ch === "call")?.id as string;
      await gone();
      const edit = await rig.api("PATCH", `/calls/${id}/segments/${line}`, { spk: "c7" });
      expect(edit.status).toBe(200);
      await gone();
      const view = (await rig.app.call(id)).view;
      expect(view.speakerLabel("you")).toContain("Ana B");
      expect(view.resolve(line)?.spk).toBe("c7");

      await gone();
      const redo = await rig.api("POST", `/calls/${id}/finalize`, { force: true });
      expect(redo.status).toBe(202);
      await finalDone(rig, id, 2);

      await gone();
      expect((await rig.api("DELETE", `/calls/${id}`)).status).toBe(200);
      expect((await rig.api("GET", `/calls/${id}`)).status).toBe(404);
      expect((await rig.api("POST", `/calls/${id}/restore`)).status).toBe(200);
      expect((await read("")).title).toBe("Renamed");
    },
    LONG,
  );

  test(
    "a follower keeps its call: an edit made after others opened reaches it, on the same view",
    async () => {
      const rig = await rigged();
      const id = await recorded(rig, "Followed");
      const others = [await recorded(rig, "B"), await recorded(rig, "C")];
      const got: LogEvent[] = [];
      const reads: string[] = [];
      const sink: FollowSink = {
        event: (e) => got.push(e),
        partial: () => {},
        level: () => {},
        read: (r) => reads.push(...r.lines.map((l) => l.id)),
        keepalive: () => {},
      };
      const stop = await openFollow(rig.app, id, 0, sink);
      const ref = new WeakRef(rig.app.manager.controller(id) as CallController);
      await letGo(rig.app.manager, id, others);
      expect(await alive([ref])).toBe(1);
      expect((await rig.api("PATCH", `/calls/${id}`, { title: "Seen" })).status).toBe(200);
      expect(rig.app.manager.controller(id) === ref.deref()).toBe(true);
      expect(got.at(-1)).toMatchObject({ type: "call.renamed", title: "Seen" });
      stop();
    },
    LONG,
  );

  test(
    "a hand-off that runs once its call left memory still exports it",
    async () => {
      const out = tempDir("akou-call-memory-export-");
      cleanups.push(out.cleanup);
      const rig = await rigged({ "export.dir": out.dir });
      const id = await recorded(rig, "Exported");
      const others = [await recorded(rig, "B"), await recorded(rig, "C")];
      const exports = async () =>
        (await rig.app.events(id, 0)).filter((e) => e.type === "export.done").length;
      expect((await rig.api("PATCH", `/calls/${id}`, { title: "Again" })).status).toBe(200);
      const had = await exports();
      await collect(rig.app.manager, id, others);
      await rig.app.handoff(id, "final.done");
      expect(await exports()).toBeGreaterThan(had);
    },
    LONG,
  );

  test(
    "a forget by name still finds a name given on a call that left memory",
    async () => {
      const rig = await rigged();
      const id = await recorded(rig, "Voices");
      const others = [await recorded(rig, "B"), await recorded(rig, "C")];
      await rig.app.write(id, { type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
      await rig.app.voices?.idle();
      await collect(rig.app.manager, id, others);
      expect((await rig.api("POST", "/voices/forget", { name: "Ben" })).status).toBe(200);
      // The control: a name no call has.
      expect((await rig.api("POST", "/voices/forget", { name: "Cy" })).status).toBe(404);
    },
    LONG,
  );
});
