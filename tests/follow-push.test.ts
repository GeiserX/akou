/**
 * What a follower of a live call feels (src/main/api/routes/follow.ts `openFollow`): the line being
 * spoken is pushed when it changes, at most every `PUSH_MIN_MS`, and never piles up behind a client
 * that does not keep up; the levels keep to the tick; the backlog comes in batches, whole and in
 * order, and the window's page (src/ui/followed.ts) unpacks them.
 */

import { describe, expect, test } from "bun:test";
import type { LogEvent } from "../src/core/log/events.ts";
import { type Provisional, ProvisionalBoard } from "../src/core/log/fold.ts";
import {
  BACKLOG_BATCH,
  type FollowSink,
  openFollow,
  PUSH_MIN_MS,
  STREAM_TICK_MS,
  sseFollow,
} from "../src/main/api/routes/follow.ts";
import type { ApiApp, Levels } from "../src/main/api/server.ts";
import type { Bridge } from "../src/main/window/bridge.ts";
import { type IndicatorSend, indicatorRpc } from "../src/main/window/indicator.ts";
import { SEEN_WAIT_MS, type WindowSend, windowRpc } from "../src/main/window/rpc.ts";
import { takeFollowed } from "../src/ui/followed.ts";
import type { FollowSink as PageSink } from "../src/ui/protocol.ts";
import { until } from "./capture-helpers.ts";

const EV = (seq: number) => ({ seq, t: seq, type: "note" }) as unknown as LogEvent;

const upTo = (n: number, from = 1) => Array.from({ length: n - from + 1 }, (_, i) => i + from);

/** One live call whose words, levels and events the test drives; counts who listens. */
function liveCall(log: LogEvent[] = []) {
  const events = new Set<(e: LogEvent) => void>();
  const board = new ProvisionalBoard();
  let levels: Levels | null = null;
  let pseq = 0;
  let onRead = () => {};
  let beforeRead = () => {};
  let gate: Promise<void> | undefined;
  const call = {
    view: {
      call: { tz: "UTC" },
      provisional: board,
      lines: () => [],
      changesSince: () => ({ cursor: 0, all: false, ids: [] }),
    },
  };
  const app = {
    now: () => Date.now(),
    levels: () => levels,
    call: async () => call,
    events: async (_id: string, after: number) => {
      beforeRead();
      const out = log.filter((e) => e.seq > after);
      onRead();
      await gate;
      return out;
    },
    subscribe: (_id: string, fn: (e: LogEvent) => void) => {
      events.add(fn);
      return () => events.delete(fn);
    },
  } as unknown as ApiApp;
  return {
    app,
    board,
    say: (text: string) =>
      board.update({
        ch: "call",
        part: 1,
        pseq: ++pseq,
        text,
        w0: Date.now(),
        at: Date.now(),
      } as Provisional),
    level: (mic: number) => {
      levels = { mic, call: -120, at: Date.now() };
    },
    append: (e: LogEvent) => {
      log.push(e);
      for (const fn of events) fn(e);
    },
    duringRead: (fn: () => void) => {
      onRead = fn;
    },
    beforeRead: (fn: () => void) => {
      beforeRead = fn;
    },
    /** Holds every read started from here on until the returned function is called. */
    holdReads: () => {
      const g = Promise.withResolvers<void>();
      gate = g.promise;
      return () => {
        gate = undefined;
        g.resolve();
      };
    },
    listeners: () => events.size + board.listening,
  };
}

/** A sink that records what it gets, with the time. */
function recorder(o: Partial<FollowSink> = {}) {
  const got: { kind: string; at: number; data: unknown }[] = [];
  const on = (kind: string) => (data?: unknown) =>
    void got.push({ kind, at: performance.now(), data });
  const sink: FollowSink = {
    event: on("event"),
    partial: on("partial"),
    level: on("level"),
    keepalive: on("alive"),
    ready: () => true,
    ...o,
  };
  const of = (kind: string) => got.filter((g) => g.kind === kind);
  return { got, of, sink };
}

const words = (g: { data: unknown }) => (g.data as { text: string }[]).map((l) => l.text).join("");

/** The middle one of `n` waits, from just before `back()` until `done()`. */
async function middleWait(
  n: number,
  round: (i: number) => Promise<{ back(): void; done(): boolean }>,
) {
  const waits: number[] = [];
  for (let i = 0; i < n; i++) {
    const { back, done } = await round(i);
    const t0 = performance.now();
    back();
    await until(done, 2000, "the newest words");
    waits.push(performance.now() - t0);
  }
  return waits.sort((a, b) => a - b)[n >> 1] as number;
}

/** Longer than a push waits for the one before it, so a push that was skipped is past its time. */
const PAST_PUSH_MS = PUSH_MIN_MS + 10;
/** Well under the tick: of 11 rounds that wait for the tick, six under this is one in 500. */
const AT_ONCE_MS = STREAM_TICK_MS / 6;

describe("the line being spoken", () => {
  test("reaches a follower when it changes, not at the next tick", async () => {
    const c = liveCall();
    const r = recorder();
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      // Off the tick's beat, so a poll would show its wait.
      await Bun.sleep(90);
      const t0 = performance.now();
      c.say(`word ${i}`);
      await until(() => r.of("partial").some((p) => words(p) === `word ${i}`), 2000, "the word");
      waits.push(performance.now() - t0);
    }
    stop();
    waits.sort((a, b) => a - b);
    expect(waits[4] as number).toBeLessThan(STREAM_TICK_MS / 4);
  });

  test("a burst sends few messages, and the last word always arrives", async () => {
    const c = liveCall();
    const r = recorder();
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      c.say(`w${i}`);
      await Bun.sleep(3);
    }
    await until(() => words(r.of("partial").at(-1) ?? { data: [] }) === "w99", 2000, "the last");
    // One push per PUSH_MIN_MS, one more at each end, and the slow tick's own.
    const ms = performance.now() - t0;
    const most = ms / PUSH_MIN_MS + ms / STREAM_TICK_MS + 2;
    expect(r.of("partial").length).toBeLessThanOrEqual(most);
    stop();
  });

  test("two pushes are never closer than the least time, whichever timer sends them", async () => {
    const c = liveCall();
    const r = recorder();
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    // Long enough for several of the slow ticks to fall right after a push.
    for (let i = 0; i < 1000; i++) {
      c.say(`w${i}`);
      await Bun.sleep(2);
    }
    await until(() => words(r.of("partial").at(-1) ?? { data: [] }) === "w999", 2000, "the last");
    stop();
    const at = r.of("partial").map((p) => p.at);
    const gaps = at.slice(1).map((t, i) => t - (at[i] as number));
    expect(gaps.length).toBeGreaterThan(20);
    // The sink notes its time just after the push took its own.
    expect(Math.min(...gaps)).toBeGreaterThan(PUSH_MIN_MS - 1);
  }, 15_000);

  test("a closed line takes its words off the screen at once", async () => {
    const c = liveCall();
    const r = recorder();
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      c.say(`so the plan ${i}`);
      await until(() => words(r.of("partial").at(-1) ?? { data: [] }) !== "", 2000, "the words");
      const t0 = performance.now();
      c.board.commit("call", Date.now() + 1000);
      await until(() => words(r.of("partial").at(-1) ?? { data: [] }) === "", 2000, "the clear");
      waits.push(performance.now() - t0);
      await Bun.sleep(40);
    }
    waits.sort((a, b) => a - b);
    expect(waits[2] as number).toBeLessThan(STREAM_TICK_MS / 3);
    stop();
  });

  test("an idle call sends nothing", async () => {
    const c = liveCall();
    const r = recorder();
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    await until(() => r.of("partial").length === 1, 2000, "the first, empty state");
    const before = r.got.length;
    // The same silence again and again is no change.
    await Bun.sleep(STREAM_TICK_MS * 3);
    expect(r.got.length).toBe(before);
    stop();
  });

  test("nothing listens, waits or sends once the follower stops", async () => {
    const c = liveCall();
    const r = recorder();
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    expect(c.listeners()).toBe(2);
    c.say("one");
    await until(() => r.of("partial").length > 0, 2000, "the words");
    // Stopped with a push due.
    c.say("two");
    stop();
    expect(c.listeners()).toBe(0);
    const before = r.got.length;
    c.say("three");
    c.level(-10);
    await Bun.sleep(STREAM_TICK_MS * 2);
    expect(r.got.length).toBe(before);
  });

  test("a follower that fails to open leaves no listener", async () => {
    const c = liveCall();
    c.duringRead(() => {
      throw new Error("the log is gone");
    });
    await expect(openFollow(c.app, "c1", 0, recorder().sink)).rejects.toThrow("the log is gone");
    expect(c.listeners()).toBe(0);
  });

  test("a client that falls behind is sent the newest words when it is back, never the old ones", async () => {
    const c = liveCall();
    let ready = true;
    const r = recorder({ ready: () => ready });
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    await until(() => r.of("partial").length === 1, 2000, "the first state");
    ready = false;
    for (let i = 0; i < 50; i++) {
      c.say(`w${i}`);
      await Bun.sleep(8);
    }
    expect(r.of("partial").length).toBe(1);
    ready = true;
    await until(() => r.of("partial").length === 2, 2000, "the newest");
    expect(words(r.of("partial")[1] as { data: unknown })).toBe("w49");
    stop();
  });

  test("nothing is sent before the backlog is out, and words said meanwhile come right after it", async () => {
    const c = liveCall(upTo(3).map(EV));
    const release = c.holdReads();
    const r = recorder();
    const opening = openFollow(c.app, "c1", 0, r.sink);
    c.level(-20);
    c.say("said while it opened");
    await Bun.sleep(STREAM_TICK_MS * 1.5);
    expect(r.got).toEqual([]);
    release();
    const stop = await opening;
    expect(r.got.map((g) => g.kind)).toEqual(["event", "event", "event"]);
    await until(() => r.of("partial").length > 0, 2000, "the words");
    expect(words(r.of("partial")[0] as { data: unknown })).toBe("said while it opened");
    stop();
  });

  test("words said while it opened go out with the backlog, not at the next tick", async () => {
    const wait = await middleWait(5, async (i) => {
      const c = liveCall();
      const release = c.holdReads();
      const r = recorder();
      const opening = openFollow(c.app, "c1", 0, r.sink);
      await until(() => c.listeners() === 2, 2000, "the follow under way");
      c.say(`early ${i}`);
      return {
        back: release,
        done: () => {
          if (r.of("partial").length === 0) return false;
          void opening.then((stop) => stop());
          return true;
        },
      };
    });
    expect(wait).toBeLessThan(AT_ONCE_MS);
  });

  test("a line the tick sent counts as a push: the next one keeps its distance", async () => {
    const c = liveCall();
    const at: number[] = [];
    const r = recorder({
      partial: () => {
        // The first is the tick's, the empty state; words follow it at once.
        if (at.push(performance.now()) === 1) c.say("right behind");
      },
    });
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    await until(() => at.length === 2, 2000, "both");
    // The distance runs from before the first line is sent, so a pause of this process right there
    // takes from what is measured here. Without the distance the next line follows at once.
    expect((at[1] as number) - (at[0] as number)).toBeGreaterThan(PUSH_MIN_MS / 2);
    stop();
  });

  test("a sink that cannot say it keeps up is sent changes on the slow tick only", async () => {
    const c = liveCall();
    const r = recorder({ ready: undefined });
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) {
      c.say(`w${i}`);
      await Bun.sleep(8);
    }
    const ticks = (performance.now() - t0) / STREAM_TICK_MS;
    expect(r.of("partial").length).toBeLessThanOrEqual(ticks + 2);
    stop();
  });

  test("the levels keep to the tick, and come whether or not the words were taken", async () => {
    const c = liveCall();
    let ready = true;
    const r = recorder({ ready: () => ready });
    const stop = await openFollow(c.app, "c1", 0, r.sink);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      // Words are pushed all the while; no level comes along with them.
      c.say(`w${i}`);
      c.level(-60 + (i % 50));
      await Bun.sleep(8);
    }
    const ticks = (performance.now() - t0) / STREAM_TICK_MS;
    expect(r.of("level").length).toBeGreaterThan(0);
    expect(r.of("level").length).toBeLessThanOrEqual(ticks + 1);
    ready = false;
    const before = r.of("level").length;
    c.level(-5);
    await until(() => r.of("level").length > before, 2000, "a level for a reader behind on words");
    stop();
  });

  test("a stalled SSE client queues no live updates", async () => {
    const c = liveCall();
    const ctl = new AbortController();
    const res = sseFollow(c.app, "c1", 0, ctl.signal);
    // Nobody reads the body: every message would wait in the stream's queue.
    for (let i = 0; i < 60; i++) {
      c.say(`w${i}`);
      await Bun.sleep(8);
    }
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    let text = "";
    while (!text.includes('"w59"')) {
      const next = await reader.read();
      if (next.done) break;
      text += dec.decode(next.value);
    }
    expect(text.match(/event: partial/g)?.length ?? 0).toBeLessThanOrEqual(3);
    ctl.abort();
    await reader.cancel();
    expect(c.listeners()).toBe(0);
  });

  test("an SSE client that reads again gets the newest words at once, not at the next tick", async () => {
    const c = liveCall();
    const ctl = new AbortController();
    const res = sseFollow(c.app, "c1", 0, ctl.signal);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    let text = "";
    const readTo = async (want: string) => {
      while (!text.includes(want)) text += dec.decode((await reader.read()).value);
    };
    await readTo("event: partial");
    const wait = await middleWait(11, async (i) => {
      await Bun.sleep(PAST_PUSH_MS);
      // The first takes the room there is, so the second is skipped.
      c.say(`old ${i}`);
      await Bun.sleep(PAST_PUSH_MS);
      c.say(`new ${i}`);
      await Bun.sleep(PAST_PUSH_MS);
      return { back: () => void readTo(`"new ${i}"`), done: () => text.includes(`"new ${i}"`) };
    });
    expect(wait).toBeLessThan(AT_ONCE_MS);
    ctl.abort();
    await reader.cancel();
  }, 15_000);
});

/** `windowRpc` over a call, recording what it pushes to the page. */
function windowOn(c: ReturnType<typeof liveCall>) {
  const pushed: { kind: string; data?: unknown }[] = [];
  const bridge = {
    app: c.app,
    watchLifecycle: () => () => {},
    follow: (_call: string, after: number, sink: FollowSink) =>
      openFollow(c.app, "c1", after, sink),
  } as unknown as Bridge;
  const rpc = windowRpc(
    bridge,
    () =>
      ({
        followed: (m: { kind: string; data?: unknown }) => pushed.push(m),
      }) as unknown as WindowSend,
    async () => false,
  );
  /** Every log event pushed, however it was packed, by `seq`. */
  const seqs = () =>
    pushed.flatMap((m) =>
      m.kind === "events"
        ? (m.data as LogEvent[]).map((e) => e.seq)
        : m.kind === "event"
          ? [(m.data as LogEvent).seq]
          : [],
    );
  return { rpc, pushed, seqs };
}

describe("the window's backlog", () => {
  test("a long call arrives in a few messages, whole and in order", async () => {
    const c = liveCall(upTo(1500).map(EV));
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
    expect(w.seqs()).toEqual(upTo(1500));
    expect(w.pushed.filter((m) => m.kind.startsWith("event")).length).toBe(
      Math.ceil(1500 / BACKLOG_BATCH),
    );
    // Live events come one by one, after it.
    c.append(EV(1501));
    expect(w.pushed.at(-1)).toMatchObject({ kind: "event", data: { seq: 1501 } });
    w.rpc.close();
    expect(c.listeners()).toBe(0);
  });

  test("events that land while the backlog is read come after it, each once", async () => {
    const c = liveCall(upTo(700).map(EV));
    // One lands before the read and is in it too; two land after it.
    c.beforeRead(() => c.append(EV(701)));
    c.duringRead(() => {
      c.append(EV(702));
      c.append(EV(703));
    });
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
    c.append(EV(704));
    expect(w.seqs()).toEqual(upTo(704));
    w.rpc.close();
  });

  test("a follow from a cursor gets only what is past it, and an empty backlog sends nothing", async () => {
    const c = liveCall(upTo(600).map(EV));
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 590 });
    expect(w.seqs()).toEqual(upTo(600, 591));
    await w.rpc.handlers.follow({ stream: "s2", call: "c1", after: 600 });
    expect(w.seqs()).toEqual(upTo(600, 591));
    w.rpc.close();
  });

  test("a page that stops answering is sent live updates once a second, not one per change", async () => {
    const c = liveCall();
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
    const partials = () => w.pushed.filter((m) => m.kind === "partial");
    await until(() => partials().length === 1, 2000, "the first state");
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      c.say(`w${i}`);
      await Bun.sleep(8);
    }
    const waited = Math.ceil((performance.now() - t0) / SEEN_WAIT_MS);
    expect(partials().length).toBeLessThanOrEqual(1 + waited);
    await w.rpc.handlers.seen({ stream: "s1" });
    await until(() => words(partials().at(-1) as { data: unknown }) === "w49", 2000, "the newest");
    w.rpc.close();
  });

  test("words said before the page answered go out when it does, not at the next tick", async () => {
    const c = liveCall();
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
    const last = () => {
      const m = w.pushed.filter((m) => m.kind === "partial").at(-1);
      return m ? words({ data: m.data }) : "";
    };
    const answer = () => void w.rpc.handlers.seen({ stream: "s1" });
    const wait = await middleWait(11, async (i) => {
      answer();
      c.say(`old ${i}`);
      await until(() => last() === `old ${i}`, 2000, "the first words");
      c.say(`new ${i}`);
      await Bun.sleep(PAST_PUSH_MS);
      expect(last()).toBe(`old ${i}`);
      return { back: answer, done: () => last() === `new ${i}` };
    });
    expect(wait).toBeLessThan(AT_ONCE_MS);
    w.rpc.close();
  }, 15_000);

  test("a backlog holding events at or before the cursor, or one twice, sends each new one once", async () => {
    const c = liveCall();
    c.app.events = async () => [1, 2, 3, 3, 4, 5].map(EV);
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 2 });
    expect(w.seqs()).toEqual([3, 4, 5]);
    w.rpc.close();
  });

  test("a follow that failed or was closed waits for no answer", async () => {
    const c = liveCall();
    const release = c.holdReads();
    c.duringRead(() => c.say("while it opens"));
    const read = c.app.events;
    c.app.events = async (id, after) => {
      await read(id, after);
      throw new Error("the log is gone");
    };
    const w = windowOn(c);
    const opening = w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
    await Bun.sleep(STREAM_TICK_MS * 1.5);
    release();
    expect(await opening).toEqual({ ok: false });
    expect(w.pushed.map((m) => m.kind)).toEqual(["open", "closed"]);
    expect(await w.rpc.handlers.seen({ stream: "s1" })).toEqual({ ok: false });

    c.app.events = read;
    await w.rpc.handlers.follow({ stream: "s2", call: "c1", after: 0 });
    await until(() => w.pushed.at(-1)?.kind === "partial", 2000, "a line to answer");
    w.rpc.close();
    expect(await w.rpc.handlers.seen({ stream: "s2" })).toEqual({ ok: false });
  });

  test("a level neither holds the words back nor answers for them", async () => {
    const c = liveCall();
    const w = windowOn(c);
    await w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
    const last = (kind: string) => w.pushed.filter((m) => m.kind === kind).at(-1);
    await until(() => last("partial") !== undefined, 2000, "the first state");
    await w.rpc.handlers.seen({ stream: "s1" });
    c.level(-20);
    await until(() => last("level") !== undefined, 2000, "the level");
    // Nothing the page has to answer is on its way.
    expect(await w.rpc.handlers.seen({ stream: "s1" })).toEqual({ ok: false });
    w.rpc.close();
  });
});

/** `indicatorRpc` over a call, recording what it pushes to its page. */
function indicatorOn(c: ReturnType<typeof liveCall>) {
  const pushed: { kind: string; data?: unknown }[] = [];
  const bridge = {
    app: c.app,
    watchLifecycle: () => () => {},
    follow: (_call: string, after: number, sink: FollowSink) =>
      openFollow(c.app, "c1", after, sink),
  } as unknown as Bridge;
  const send = { followed: (m: { kind: string }) => pushed.push(m) } as unknown as IndicatorSend;
  const rpc = indicatorRpc(bridge, () => send, { openMain: async () => {}, fit: () => {} });
  return { rpc, pushed };
}

describe.each([
  ["window", windowOn],
  ["indicator", indicatorOn],
] as const)("a follow the %s ends while it opens", (_name, on) => {
  const PAUSE = (seq: number) => ({ seq, t: seq, type: "pause", wall: seq }) as unknown as LogEvent;

  test("unfollow and close stop it as soon as it opens, and it sends nothing", async () => {
    for (const end of ["unfollow", "close"] as const) {
      const c = liveCall([PAUSE(1)]);
      const w = on(c);
      const release = c.holdReads();
      const opening = w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
      await until(() => c.listeners() > 0, 2000, "the follow under way");
      if (end === "close") w.rpc.close();
      else await w.rpc.handlers.unfollow({ stream: "s1" });
      release();
      expect(await opening).toEqual({ ok: false });
      expect(c.listeners()).toBe(0);
      c.append(PAUSE(2));
      expect(w.pushed.map((m) => m.kind)).toEqual(["open"]);
      w.rpc.close();
    }
  });

  test("the same stream opened twice in a row follows once, whichever opens first", async () => {
    for (const slow of ["first", "second"] as const) {
      const c = liveCall([PAUSE(1), PAUSE(2)]);
      const w = on(c);
      const go = () => w.rpc.handlers.follow({ stream: "s1", call: "c1", after: 0 });
      const release = c.holdReads();
      const first = go();
      await until(() => c.listeners() > 0, 2000, "the first under way");
      if (slow === "second") release();
      const second = go();
      if (slow === "first") {
        await Bun.sleep(10);
        release();
      }
      expect([await first, await second]).toEqual([{ ok: false }, { ok: true }]);
      c.append(PAUSE(3));
      const got = w.pushed.flatMap((m) =>
        m.kind === "events" ? (m.data as unknown[]) : m.kind === "event" ? [m.data] : [],
      );
      expect(got.length).toBe(3);
      await w.rpc.handlers.unfollow({ stream: "s1" });
      expect(c.listeners()).toBe(0);
      w.rpc.close();
    }
  });
});

describe("the page's side of a followed call", () => {
  /** A page following `s1`: what its sink got, in order, and the streams it answered for. */
  function page() {
    const got: unknown[] = [];
    const seen: string[] = [];
    const on = (kind: string) => (data?: unknown) => void got.push([kind, data]);
    const sink: PageSink = {
      open: on("open"),
      event: (e) => void got.push(e.seq),
      partial: on("partial"),
      level: on("level"),
      read: on("read"),
      alive: on("alive"),
      closed: on("closed"),
    };
    const followers = new Map([["s1", sink]]);
    const take = (m: Parameters<typeof takeFollowed>[1]) =>
      takeFollowed(followers, m, (s) => void seen.push(s));
    return { got, seen, followers, take };
  }

  test("a batch reaches the sink one event at a time, in order, and live events after it", () => {
    const p = page();
    p.take({ stream: "s1", kind: "events", data: upTo(200).map(EV) });
    p.take({ stream: "s1", kind: "events", data: upTo(230, 201).map(EV) });
    p.take({ stream: "s1", kind: "event", data: EV(231) });
    expect(p.got).toEqual(upTo(231));
    expect(p.seen).toEqual([]);
  });

  test("a partial is answered with `seen`, once; nothing else is", () => {
    const p = page();
    p.take({ stream: "s1", kind: "partial", data: [] });
    expect(p.seen).toEqual(["s1"]);
    p.take({ stream: "s1", kind: "open" });
    p.take({ stream: "s1", kind: "level", data: { mic: -20, call: -30 } });
    p.take({ stream: "s1", kind: "read", data: { all: true, lines: [] } });
    p.take({ stream: "s1", kind: "alive" });
    expect(p.seen).toEqual(["s1"]);
    expect(p.got).toEqual([
      ["partial", []],
      ["open", undefined],
      ["level", { mic: -20, call: -30 }],
      ["read", { all: true, lines: [] }],
      ["alive", undefined],
    ]);
  });

  test("a stream the page does not follow, or that ended, is ignored and not answered", () => {
    const p = page();
    p.take({ stream: "s9", kind: "partial", data: [] });
    p.take({ stream: "s9", kind: "events", data: [EV(1)] });
    expect(p.got).toEqual([]);
    p.take({ stream: "s1", kind: "closed", data: "gone" });
    p.take({ stream: "s1", kind: "partial", data: [] });
    expect(p.got).toEqual([["closed", "gone"]]);
    expect(p.followers.size).toBe(0);
    expect(p.seen).toEqual([]);
  });
});
