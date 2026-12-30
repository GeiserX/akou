/**
 * The window's rules without the DOM (docs/DESIGN.md section 7, `src/ui/model.ts`): the state
 * label, the banner, the final-pass note, speaker hues, durations and citations. The browser suite
 * (`bun run test:ui`) checks the same rules on the real page.
 */

import { describe, expect, test } from "bun:test";
import { formatWall } from "../src/core/log/clock.ts";
import { fold, type Line, type NoteView } from "../src/core/log/fold.ts";
import { AnthropicProvider } from "../src/main/llm/anthropic.ts";
import { pickHarness } from "../src/main/llm/harness.ts";
import { OpenAiCompatibleProvider } from "../src/main/llm/openai-compatible.ts";
import {
  askUnavailable,
  banner,
  type CallSummary,
  callHeadMeta,
  callMeta,
  callVoices,
  dayLabel,
  defaultWorkspace,
  FELL_BACK_FOR_MS,
  filterNotes,
  finalNote,
  formatDuration,
  groupCalls,
  HUES,
  HueBook,
  hasRecording,
  healthDot,
  knownPeople,
  languages,
  noteAuthors,
  noteMarks,
  noteWords,
  playingLine,
  positionText,
  QUIET_AFTER_MS,
  RATES,
  REOPEN_AFTER_MS,
  rateLabel,
  recordKey,
  resolveTimeCitation,
  restoreRate,
  resumedCall,
  seekBy,
  speakerChip,
  speakerText,
  speakerTotals,
  splitCitations,
  stateLabel,
  stepRate,
  suggestReopen,
  talkTime,
  voiceWords,
  workspaceNameProblem,
  workspaceNames,
  YOU_HUE,
} from "../src/ui/model.ts";
import type { ModelRow } from "../src/ui/models-rows.ts";
import { modelsCardText, recordBlocked, welcomeRows } from "../src/ui/models-text.ts";
import type { AppStatus } from "../src/ui/protocol.ts";
import { THEMES } from "../src/ui/themes.ts";
import { LogBuilder, T0, TZ } from "./helpers.ts";

function live(extra: (b: LogBuilder) => void = () => {}) {
  const b = new LogBuilder();
  b.created();
  b.partStarted(1, T0);
  extra(b);
  return fold(b.events);
}

const status = (liveCall: string | null): AppStatus =>
  ({
    app: { version: "0", headless: true },
    live: liveCall
      ? { call: liveCall, title: "", workspace: "", state: "recording", muted: false, lag: 0 }
      : null,
    last: null,
    asr: { state: "ready" },
    provider: { state: "available", id: "none" },
    share: { active: false },
  }) as AppStatus;

describe("speaker hues (hark-viewer parity)", () => {
  test("you are 214; others take the palette in order of first appearance; a repeat keeps its hue", () => {
    const h = new HueBook();
    expect(h.hue("you")).toBe(YOU_HUE);
    expect(h.hue("c3")).toBe(HUES[0]);
    expect(h.hue("c1")).toBe(HUES[1]);
    expect(h.hue("c3")).toBe(HUES[0]);
    expect(HUES).toEqual([36, 145, 285, 5, 178, 58, 325, 100]);
  });

  test("the palette wraps after eight speakers", () => {
    const h = new HueBook();
    for (let i = 1; i <= 8; i++) h.hue(`c${i}`);
    expect(h.hue("c9")).toBe(HUES[0]);
  });

  test("no speaker hue sits within 30 degrees of the accent, in dark or light", () => {
    const accents = [THEMES.light, THEMES.dark].map((t) => hexHue(t.colours.accent.slice(1)));
    const far = (hues: readonly number[]) =>
      hues.every((h) =>
        accents.every((a) => Math.min(Math.abs(h - a), 360 - Math.abs(h - a)) >= 30),
      );
    expect(far(HUES)).toBe(true);
    // Positive control: a hue on the accent's own (you were 214 before) fails the check.
    expect(far([...HUES, 214])).toBe(false);
  });
});

/** The hue in degrees of a `rrggbb` colour. */
function hexHue(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("the player bar exists only with a recording (WINDOW section 5)", () => {
  test("no call, a live call and a call with no part have no player; a saved call with a part has one", () => {
    expect(hasRecording(null)).toBe(false);
    expect(hasRecording(live())).toBe(false);
    const saved = live((b) => {
      b.partEnded(1, "stop");
      b.add({ type: "call.ended", reason: "stop" });
    });
    expect(hasRecording(saved)).toBe(true);
    const noPart = new LogBuilder();
    noPart.created();
    noPart.add({ type: "call.failed", stage: "open", error: "permission denied" });
    expect(hasRecording(fold(noPart.events))).toBe(false);
  });
});

describe("[T3.9] Offsets shown as times of day", () => {
  const SPANS = [0, 5, 59, 60, 61, 125, 3599, 3600, 3725, 86_399];
  /** The spans a duration renderer writes as a bare mm:ss, or without its units. */
  const bareSpans = (fmt: (s: number) => string): string[] =>
    SPANS.map(fmt).filter((d) => /^\d{1,2}:\d{2}$/.test(d) || !/\d+ (s|min|h)/.test(d));

  test("a duration always carries its units, never a bare mm:ss", () => {
    expect(bareSpans(formatDuration)).toEqual([]);
    expect(formatDuration(125)).toBe("2 min 5 s");
    expect(formatDuration(3725)).toBe("1 h 2 min");
  });

  test("positive control: the check fails on the hark-style span", () => {
    const hark = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    expect(bareSpans(hark)).toContain("2:05");
    expect(bareSpans(hark)).toHaveLength(SPANS.length);
  });
});

describe("the state label (hark-viewer's states)", () => {
  const base = {
    disconnected: false,
    now: T0 + 60_000,
    lastLineAt: null,
    levelAt: T0 + 59_000,
    followedAt: T0,
    lines: 0,
  };

  test("ready with nothing on screen; another call recording when one is live elsewhere", () => {
    expect(stateLabel({ ...base, view: null, status: status(null) }).label).toBe("ready");
    expect(stateLabel({ ...base, view: null, status: status("x") }).label).toBe(
      "another call is recording",
    );
  });

  test("setup, never ready, while the welcome shows because the speech models are missing", () => {
    const setup = { ...base, view: null, status: status(null), setup: true };
    expect(stateLabel(setup).label).toBe("setup");
    // A call recording elsewhere still says so.
    expect(stateLabel({ ...setup, status: status("x") }).label).toBe("another call is recording");
    // The last saved call opens behind the welcome; the word follows the welcome, not that call.
    const ended = live((b) => {
      b.partEnded(1, "stop");
      b.add({ type: "call.ended", reason: "stop" });
    });
    expect(stateLabel({ ...setup, view: ended, lines: 3 }).label).toBe("setup");
    expect(stateLabel({ ...base, view: ended, status: status(null), lines: 3 }).label).toBe(
      "saved",
    );
  });

  test("recording, paused, not capturing", () => {
    const v = live();
    expect(stateLabel({ ...base, view: v, status: status(v.call?.id ?? null) })).toMatchObject({
      cls: "recording",
      label: "rec",
    });
    const p = live((b) => b.add({ type: "pause", part: 1, a: 5, wall: T0 + 5000, mono: 1 }));
    expect(stateLabel({ ...base, view: p, status: null }).label).toBe("paused");
    // No level for more than 5 s while recording: nothing is being captured.
    expect(stateLabel({ ...base, view: v, status: null, levelAt: T0 }).label).toBe("not capturing");
  });

  test("[W3.1] a restarted call records by the status while its events lag; a stopped one stays ended", () => {
    const over = (reason: "crashed" | "helper-exit" | "stop") =>
      live((b) => {
        b.partEnded(1, reason);
        if (reason !== "crashed")
          b.add({ type: "call.ended", reason: reason === "stop" ? "stop" : "interrupted" });
      });
    /** The status of `v`'s call, read `ahead` events after the last one the view has. */
    const says = (v: ReturnType<typeof live>, ahead: number) => {
      const s = status(v.call?.id ?? null);
      return { ...s, live: s.live && { ...s.live, seq: v.lastSeq + ahead } };
    };
    for (const reason of ["crashed", "helper-exit", "stop"] as const) {
      // Read after the restart, whose events have not come yet.
      expect(resumedCall(over(reason), says(over(reason), 1))?.state).toBe("recording");
      // Read before the end, and here only after it, however late.
      expect(resumedCall(over(reason), says(over(reason), -1))).toBeNull();
    }
    // Another call's status, no live call, and events that caught up.
    expect(resumedCall(over("crashed"), status("another"))).toBeNull();
    expect(resumedCall(over("crashed"), status(null))).toBeNull();
    expect(resumedCall(live(), says(live(), 1))).toBeNull();
    const v = over("crashed");
    const paused = { call: "x", state: "paused", muted: false } as never;
    expect(stateLabel({ ...base, view: v, status: null, resumed: paused }).label).toBe("paused");
  });

  test("saved, ended unexpectedly, interrupted, failed", () => {
    const ended = live((b) => {
      b.partEnded(1, "stop");
      b.add({ type: "call.ended", reason: "stop" });
    });
    expect(stateLabel({ ...base, view: ended, status: null, lines: 3 })).toMatchObject({
      label: "saved",
      meta: "3 lines",
    });
    const crashed = live((b) => b.partEnded(1, "crashed"));
    // It says what happened, that the audio is safe, and the way on: the three things a person asks.
    expect(stateLabel({ ...base, view: crashed, status: null, lines: 3 })).toMatchObject({
      label: "ended unexpectedly",
      meta: "akou stopped during the call and kept the audio it had saved  ·  3 lines  ·  press Restart to carry on",
    });
    const interrupted = live((b) => {
      b.partEnded(1, "helper-exit");
      b.add({ type: "call.ended", reason: "interrupted" });
    });
    expect(stateLabel({ ...base, view: interrupted, status: null }).label).toBe("interrupted");
    const failed = fold([
      ...new LogBuilder().events,
      ...(() => {
        const b = new LogBuilder();
        b.created();
        b.add({ type: "call.failed", stage: "open", error: "permission denied" });
        return b.events;
      })(),
    ]);
    expect(stateLabel({ ...base, view: failed, status: null })).toMatchObject({
      label: "recording failed",
      meta: "open: permission denied",
    });
  });

  test("a connection lost for a while says so", () => {
    expect(stateLabel({ ...base, view: live(), status: null, disconnected: true }).label).toBe(
      "reconnecting",
    );
  });

  test("switching to a call already recording is no false alarm: with no level yet, the wait counts from when the page started following it", () => {
    // The part started a minute ago; the page opened the call 400 ms ago and has no level yet.
    const v = live();
    const at = (followedAt: number | null) =>
      stateLabel({ ...base, view: v, status: null, levelAt: null, followedAt }).label;
    expect(at(T0 + 59_600)).toBe("rec");
    // Not open yet: no verdict either.
    expect(at(null)).toBe("rec");
    // Positive control: still no level 6 s after the page started following: not capturing.
    expect(at(T0 + 54_000)).toBe("not capturing");
    // A call the page followed since before it started keeps the part-age rule.
    expect(at(T0 - 30_000)).toBe("not capturing");
    expect(
      stateLabel({
        ...base,
        now: T0 + 3000,
        view: v,
        status: null,
        levelAt: null,
        followedAt: T0 - 30_000,
      }).label,
    ).toBe("rec");
  });

  test("[ElectroBun #518] the window's RPC socket taken over: a connection lost for long in the window says to reopen it", () => {
    const lost = stateLabel({
      ...base,
      view: live(),
      status: null,
      disconnected: true,
      reopen: true,
    });
    expect(lost.label).toBe("reconnecting");
    expect(lost.meta).toContain("close this window and open it again");
    // Positive control: without the hint the page only says it is retrying.
    expect(
      stateLabel({ ...base, view: live(), status: null, disconnected: true }).meta,
    ).not.toContain("close this window");
    // Only the window suggests it, and only once the loss outlasts a follow request's timeout.
    const since = T0;
    expect(suggestReopen("window", since, since + REOPEN_AFTER_MS + 1)).toBe(true);
    expect(suggestReopen("window", since, since + 3_000)).toBe(false);
    expect(suggestReopen("window", null, since + REOPEN_AFTER_MS + 1)).toBe(false);
    expect(suggestReopen("browser", since, since + REOPEN_AFTER_MS + 1)).toBe(false);
    expect(REOPEN_AFTER_MS).toBeGreaterThan(30_000);
  });
});

describe("the banner: red proven, amber guess or lag, grey quiet, green recovered", () => {
  const input = {
    now: T0 + 10_000,
    lastLineAt: T0 + 9_000,
    callHeardAt: T0 + 9_000,
    levelAt: T0 + 9_900,
    platform: "mac" as const,
  };
  const health = (state: string, extra: Record<string, unknown> = {}) =>
    ({
      type: "health",
      part: 1,
      ch: "call",
      state,
      silentFor: 12,
      rebuilds: 1,
      detail: "",
      ...extra,
    }) as never;

  test("nothing wrong, no banner", () => {
    expect(banner({ ...input, view: live() })).toBeNull();
  });

  test("a dead call side is red, says how long and offers Restart", () => {
    const b = banner({ ...input, view: live((x) => x.add(health("dead"))) });
    expect(b?.kind).toBe("dead");
    expect(b?.text).toContain("CALL AUDIO LOST");
    expect(b?.text).toContain("1 rebuild so far");
    expect(b?.action).toBe("restart");
  });

  test("a stalled capture and an interrupted call are red too", () => {
    expect(banner({ ...input, view: live((x) => x.add(health("stalled"))) })?.kind).toBe("dead");
    const v = live((x) => {
      x.partEnded(1, "helper-exit");
      x.add({ type: "call.ended", reason: "interrupted" });
    });
    expect(banner({ ...input, view: v })).toMatchObject({ kind: "dead", action: "restart" });
  });

  test("a suspected permission names the pane and offers to open it", () => {
    const b = banner({ ...input, view: live((x) => x.add(health("permission-suspect"))) });
    expect(b).toMatchObject({ kind: "permission", action: "open-settings" });
    expect(b?.text).toContain("System Settings > Privacy & Security > System Audio Recording");
  });

  test("a lagging transcript is amber with the seconds", () => {
    const b = banner({
      ...input,
      view: live((x) => x.add({ type: "asr.lag", part: 1, seconds: 42 })),
    });
    expect(b).toMatchObject({ kind: "lag" });
    expect(b?.text).toContain("42 s behind");
  });

  test("no new lines for a while is an amber guess, never red", () => {
    const b = banner({ ...input, view: live(), lastLineAt: T0, now: T0 + QUIET_AFTER_MS + 5000 });
    expect(b?.kind).toBe("guess");
    expect(b?.text).toContain("no new lines for 1 min 35 s");
  });

  test("a quiet call side is grey", () => {
    const now = T0 + QUIET_AFTER_MS + 10_000;
    const b = banner({
      ...input,
      view: live(),
      now,
      lastLineAt: now - 1000,
      callHeardAt: T0,
      levelAt: now,
    });
    expect(b?.kind).toBe("quiet");
  });

  test("the call side back after a death is green for a while", () => {
    const v = live((x) => {
      x.add(health("dead"));
      x.add(health("ok", { rebuilds: 2 }));
    });
    const okAt = (v.channelHealth("call") as { t: number }).t;
    expect(banner({ ...input, view: v, now: okAt + 1000 })).toMatchObject({
      kind: "recovered",
      text: "call audio is back after 2 rebuilds",
    });
    expect(
      banner({
        ...input,
        view: v,
        now: okAt + 60_000,
        lastLineAt: okAt + 59_000,
        callHeardAt: okAt + 59_000,
      }),
    ).toBeNull();
  });

  /** Part 1 records one app, every app it tapped exits, part 2 records the whole computer. */
  const fellBackCall = (o: { exited?: boolean; firstMode?: string } = {}) => {
    const b = new LogBuilder();
    b.created();
    b.add({
      type: "part.started",
      part: 1,
      file: "audio/part-001.opus",
      wallStart: T0,
      monoStart: 1_000_000,
      mic: "Built-in Microphone",
      call: { mode: o.firstMode ?? "app:com.example.call" },
      capture: "akou-capture 0.1.0",
    });
    if (o.exited ?? true) b.add(health("tapped-apps-exited", { silentFor: 0, rebuilds: 0 }));
    b.add({
      type: "part.started",
      part: 2,
      file: "audio/part-002.opus",
      wallStart: FELL_AT,
      monoStart: 1_060_000,
      mic: "Built-in Microphone",
      call: { mode: "system" },
      capture: "akou-capture 0.1.0",
    });
    b.partEnded(1, "restart");
    return b;
  };
  const FELL_AT = T0 + 60_000;
  const after = { ...input, now: FELL_AT + 10_000, lastLineAt: FELL_AT + 9_000 };

  test("a per-app call that fell back to the whole computer names the app and the time, amber", () => {
    const v = fold(fellBackCall().events);
    expect(banner({ ...after, view: v })).toEqual({
      kind: "guess",
      text: `com.example.call quit, so akou records the whole computer since ${formatWall(FELL_AT, TZ, { seconds: false })}. Stop if the meeting is over.`,
    });
    // Two apps asked for are both named.
    const two = fold(fellBackCall({ firstMode: "app:com.example.call,org.example.chat" }).events);
    expect(banner({ ...after, view: two })?.text).toStartWith(
      "com.example.call, org.example.chat quit,",
    );
  });

  test("the fallback banner sits after the red rows and before the guesses, and goes after five minutes", () => {
    const b = fellBackCall();
    // A 90 s gap with no lines would be the quiet guess; the fallback says more and wins.
    const quiet = { ...after, view: fold(b.events), now: FELL_AT + QUIET_AFTER_MS + 5_000 };
    expect(banner({ ...quiet, lastLineAt: FELL_AT })?.text).toContain("records the whole computer");
    // A dead whole-computer part is still the red row.
    b.add(health("dead", { part: 2 }));
    expect(banner({ ...after, view: fold(b.events) })?.kind).toBe("dead");
    // Bounded: once FELL_BACK_FOR_MS has passed, the banner chain carries on as before.
    const late = FELL_AT + FELL_BACK_FOR_MS + 1;
    const v = fold(fellBackCall().events);
    expect(
      banner({ ...after, view: v, now: late, lastLineAt: late - 1000, callHeardAt: late - 1000 }),
    ).toBeNull();
  });

  test("positive control: no fallback banner without the exit, or when part 1 was not per-app", () => {
    expect(banner({ ...after, view: fold(fellBackCall({ exited: false }).events) })).toBeNull();
    expect(banner({ ...after, view: fold(fellBackCall({ firstMode: "none" }).events) })).toBeNull();
  });

  test("the health dot ignores a state from an older part's helper", () => {
    const b = fellBackCall();
    expect(fold(b.events).channelHealth("call")?.state).toBe("tapped-apps-exited");
    expect(healthDot(fold(b.events), "call", true)).toBe("ok");
    expect(healthDot(fold(b.events), "call", false)).toBe("none");
    // The newest part's own state still shows.
    b.add(health("dead", { part: 2 }));
    expect(healthDot(fold(b.events), "call", true)).toBe("dead");
    expect(
      healthDot(
        live((x) => x.add(health("stalled"))),
        "call",
        true,
      ),
    ).toBe("stalled");
    expect(healthDot(null, "mic", false)).toBe("none");
  });
});

describe("the final pass note and the languages chip", () => {
  const ended = (extra: (b: LogBuilder) => void) =>
    live((b) => {
      b.partEnded(1, "stop");
      b.add({ type: "call.ended", reason: "stop" });
      extra(b);
    });

  test("running with progress, failed with the error, done with skipped spans and the warning", () => {
    const running = ended((b) => b.add({ type: "final.started", pid: 1 }));
    expect(finalNote(running)).toMatchObject({ state: "running", progress: 0 });
    const failed = ended((b) => {
      b.add({ type: "final.started", pid: 1 });
      b.add({ type: "final.failed", step: "diarize", error: "model missing" });
    });
    expect(finalNote(failed)?.text).toBe("final transcript: failed (model missing)");
    const done = ended((b) => {
      b.add({ type: "final.started", pid: 1 });
      b.add({ type: "final.part.done", part: 1 });
      b.add({
        type: "final.done",
        parts: [1],
        skipped: [{}, {}],
        warning: "call side had energy but no text",
      });
    });
    expect(finalNote(done)?.text).toBe(
      "final transcript: ready, 2 spans skipped  ·  call side had energy but no text",
    );
    expect(languages(done)).toEqual([]);
  });

  test("a running pass on Qwen: the note names it and moves with the audio decoded, not parts", () => {
    const running = ended((b) => b.add({ type: "final.started", pid: 1, model: "qwen3-asr-1.7b" }));
    // Before the app's first figure: the model, and the parts bar.
    expect(finalNote(running)).toEqual({
      state: "running",
      text: "final transcript: running (Qwen)",
      progress: 0,
    });
    // Mid-way through a one-part call: minutes, and the bar at that fraction, not at 0 of 1 part.
    const mid = finalNote(running, {
      done_s: 37 * 60 + 20,
      total_s: 152 * 60,
      model: "qwen3-asr-1.7b",
    });
    expect(mid?.text).toBe("final transcript: running, 37 of 152 min (Qwen)");
    expect(mid?.progress).toBeCloseTo((37 * 60 + 20) / (152 * 60), 5);
    // A short call counts seconds.
    expect(finalNote(running, { done_s: 20.4, total_s: 45, model: "qwen3-asr-1.7b" })?.text).toBe(
      "final transcript: running, 20 of 45 s (Qwen)",
    );
    const failed = ended((b) => {
      b.add({ type: "final.started", pid: 1, model: "qwen3-asr-1.7b" });
      b.add({ type: "final.failed", step: "decode", error: "qwen3-asr-1.7b is unavailable: down" });
    });
    // The engine's own error names its id: the name takes its place, said once.
    expect(finalNote(failed)?.text).toBe("final transcript: failed (Qwen is unavailable: down)");
    // Before its figures move, the step.
    const at = (step: "starting" | "speakers", waiting: string | null = null) =>
      finalNote(running, { done_s: 0, total_s: 600, model: "qwen3-asr-1.7b", step, waiting });
    expect(at("starting")?.text).toBe("final transcript: starting Qwen");
    expect(at("speakers")?.text).toBe("final transcript: labelling speakers (Qwen)");
    expect(at("starting", "01ABC")?.text).toBe(
      "final transcript: waiting for the pass on 01ABC (Qwen)",
    );
    expect(at("speakers")?.progress).toBe(0);
    const done = ended((b) => {
      b.add({ type: "final.started", pid: 1, model: "parakeet-tdt-0.6b-v3-fp32" });
      b.add({ type: "final.done", parts: [1], skipped: [{}], model: "parakeet-tdt-0.6b-v3-fp32" });
    });
    expect(finalNote(done)?.text).toBe("final transcript: ready (Parakeet), 1 span skipped");
  });

  test("the languages chip only when a model reported them", () => {
    const v = ended((b) =>
      b.add({ type: "final.done", parts: [1], skipped: [], languages: ["en", "es"] }),
    );
    expect(languages(v)).toEqual(["en", "es"]);
    expect(finalNote(ended(() => {}))).toBeNull();
  });
});

describe("citations", () => {
  test("wall-clock and segment citations are split out of the text, the rest stays text", () => {
    expect(splitCitations("Ben said so [15:41 Ben] and [#l000031]; see #f000002.")).toEqual([
      { kind: "text", text: "Ben said so " },
      { kind: "time", text: "[15:41 Ben]", time: "15:41", speaker: "Ben" },
      { kind: "text", text: " and " },
      { kind: "seg", text: "[#l000031]", id: "l000031" },
      { kind: "text", text: "; see " },
      { kind: "seg", text: "#f000002", id: "f000002" },
      { kind: "text", text: "." },
    ]);
  });

  test("a [HH:MM Name] citation resolves to the line of that speaker in that minute", () => {
    const v = live((b) => {
      b.seg({ id: "l000001", ch: "call", spk: "c2", w0: T0 + 1000, text: "move the build" });
      b.add({ type: "speaker.name", spk: "c2", name: "Ben", by: "user" });
    });
    const minute = formatWall(T0 + 1000, TZ, { seconds: false });
    expect(resolveTimeCitation(v, minute, "Ben", [])).toBe("l000001");
    expect(resolveTimeCitation(v, minute, "Nobody", [])).toBeNull();
    // The answer's own ids win even when the speaker was renamed since.
    expect(resolveTimeCitation(v, minute, "Old name", ["l000001"])).toBe("l000001");
  });
});

describe("[akou-dzm.19] the Ask card says why no assistant answered without a setting's key", () => {
  // The reasons are the providers' own, so a provider that changes its words keeps this honest.
  const reason = async (p: { available(): Promise<{ ok: boolean }> }) => {
    const a = (await p.available()) as { ok: false; reason: string; kind: string };
    return [a.reason, a.kind] as const;
  };

  test("a missing or signed-out assistant reads as one plain line pointing at Settings", async () => {
    const none = pickHarness("auto", "", { claude: null, codex: null });
    expect("none" in none).toBe(true);
    const harness = (none as { none: string }).none;
    expect(harness).toContain("provider.harnessPath");
    const cases: (readonly [string, string])[] = [
      [harness, "missing"],
      await reason(new AnthropicProvider({ apiKey: "" })),
      await reason(new OpenAiCompatibleProvider({ baseUrl: "", model: "m" })),
      await reason(new OpenAiCompatibleProvider({ baseUrl: "http://127.0.0.1:1/v1", model: "" })),
      ["Claude Code is not logged in (please run /login)", "auth"],
      ["the server answered 401", "auth"],
    ];
    const said = cases.map(([r, k]) => askUnavailable(r, k));
    expect(said).toEqual([
      "Claude Code or Codex was not found. Install one, or choose another assistant in Settings.",
      "The assistant has no API key. Add one in Settings, or choose another assistant.",
      "The assistant is not set up yet. Finish it in Settings, or choose another assistant.",
      "The assistant is not set up yet. Finish it in Settings, or choose another assistant.",
      "Claude Code is not signed in. Sign in to it, or choose another assistant in Settings.",
      "The assistant did not accept its key. Check it in Settings, or choose another assistant.",
    ]);
    for (const s of said) expect(s).not.toMatch(/provider\.|https?:|\//);
  });

  test("any other reason is already plain and is said as it came", () => {
    expect(
      askUnavailable("Claude Code reported its usage limit is reached until 18:00", "exhausted"),
    ).toBe("Claude Code reported its usage limit is reached until 18:00.");
    expect(askUnavailable("still looking for Claude Code and Codex", "missing")).toBe(
      "still looking for Claude Code and Codex.",
    );
    expect(askUnavailable(undefined, undefined)).toBe("");
  });
});

describe("the welcome's speech models step (WINDOW section 10)", () => {
  test("gone once the models are there; offers the download, shows progress, offers a retry", () => {
    const base = { dir: "/m", bytes: 0, total: 700_000_000 };
    expect(modelsCardText(undefined)).toBeNull();
    expect(modelsCardText({ ...base, state: "ready", bytes: base.total })).toBeNull();
    const missing = modelsCardText({ ...base, state: "missing" });
    expect(missing?.button).toBe("Download speech models");
    expect(missing?.size).toBe("700 MB");
    expect(missing?.text).toBe("One download, 700 MB");
    expect(missing?.progress).toBeNull();
    const down = modelsCardText({
      ...base,
      state: "downloading",
      bytes: 350_000_000,
      file: "x/a.onnx",
    });
    // No button while it downloads, and no fake Cancel: the API has none.
    expect(down?.button).toBeNull();
    expect(down?.progress).toBe(0.5);
    // Bytes of the total, the percentage and the file being fetched.
    expect(down?.text).toBe("350 MB of 700 MB · 50 % · x/a.onnx");
    const failed = modelsCardText({ ...base, state: "failed", error: "a.onnx: SHA-256 mismatch" });
    expect(failed?.button).toBe("Try again");
    expect(failed?.failed).toBe(true);
    expect(failed?.text).toContain("SHA-256 mismatch");
    // A file that fails its checksum is deleted and fetched again: the step must not say it is kept.
    expect(failed?.text).not.toContain("What arrived is kept");
    expect(failed?.text).toContain("the one that failed is fetched again");
  });

  test("too little memory is said before the download, while it runs and on a retry; enough says nothing", () => {
    const base = { dir: "/m", bytes: 0, total: 700_000_000 };
    for (const state of ["missing", "downloading", "failed"] as const) {
      expect(modelsCardText({ ...base, state, memoryGb: 2 })?.memory).toBe(
        "This computer has 2 GB of memory, and akou needs about 6 GB. The system may close akou during a call.",
      );
    }
    // A limit is exact: 5.5 GB is under 6, and 6 GB is enough. Below 1 GB it is said in MB.
    const limit = (memoryGb: number) =>
      modelsCardText({ ...base, state: "missing", memoryGb, memoryLimited: true })?.memory;
    expect(limit(5.5)).toStartWith(
      "This computer has 5.5 GB of memory, and akou needs about 6 GB.",
    );
    expect(limit(5.99)).toStartWith("This computer has 5.9 GB of memory,");
    expect(limit(0.25)).toStartWith("This computer has 256 MB of memory,");
    expect(limit(6)).toBeNull();
    // A 6 GB computer reports a little under 6.
    for (const memoryGb of [5.7, 8, 64, undefined]) {
      expect(modelsCardText({ ...base, state: "missing", memoryGb })?.memory).toBeNull();
    }
  });

  test("where the models live is one sentence, and names Application Support only on a Mac", () => {
    const at = (dir: string) =>
      modelsCardText({ state: "missing", dir, bytes: 0, total: 1 })?.where;
    expect(at("/Users/a/Library/Application Support/akou/models")).toBe(
      "Kept in Application Support on this Mac. Nothing leaves this computer.",
    );
    expect(at("/home/a/.local/share/akou/models")).toBe(
      "Kept in /home/a/.local/share/akou/models. Nothing leaves this computer.",
    );
  });

  test("Record waits with its reason until the models are there", () => {
    const base = { dir: "/m", bytes: 0, total: 1 };
    // An older app sends no models: nothing to wait for.
    expect(recordBlocked(undefined)).toBeNull();
    expect(recordBlocked({ ...base, state: "ready" })).toBeNull();
    for (const state of ["missing", "failed"] as const) {
      expect(recordBlocked({ ...base, state })).toBe(
        "Record needs the speech models: download them first.",
      );
    }
    expect(recordBlocked({ ...base, state: "downloading" })).toContain("finish downloading");
  });

  test("one row per model the download fetches, the recognizer first, each with its job and size", () => {
    const row = (id: string, kind: "speech" | "speakers" | "helper", job: string, size: number) =>
      ({ id, kind, job, size, default: true }) as ModelRow;
    const rows = welcomeRows([
      row("vad", "helper", "voice activity: cut points only", 2_300_000),
      row("diar", "speakers", "speaker labels, live and final (asr.diarizer nemotron)", 512e6),
      // Two speaker models in one download: the second gets its own title, not "Speaker labeller" twice.
      row("titanet-small", "speakers", "speaker embeddings for naming", 40e6),
      row("asr", "speech", "live and final recognition, 25 European languages", 2.48e9),
      // A catalog model the download does not fetch is not a row.
      { ...row("qwen", "speech", "on demand", 1e9), default: false },
    ]);
    expect(rows).toEqual([
      {
        id: "asr",
        kind: "speech",
        title: "Speech recognizer",
        role: "Live and final recognition, 25 European languages",
        size: "2.48 GB",
      },
      {
        id: "diar",
        kind: "speakers",
        title: "Speaker labeller",
        role: "Speaker labels, live and final",
        size: "512 MB",
      },
      {
        id: "titanet-small",
        kind: "speakers",
        title: "Speaker embeddings",
        role: "Speaker embeddings for naming",
        size: "40 MB",
      },
      {
        id: "vad",
        kind: "helper",
        title: "Helper",
        role: "Voice activity: cut points only",
        size: "2 MB",
      },
    ]);
  });
});

describe("[W4.2] live speaker labels look provisional until named or final", () => {
  const line = (o: Partial<{ layer: "live" | "final"; ch: "mic" | "call"; spk: string }> = {}) => ({
    layer: "live" as const,
    ch: "call" as const,
    spk: "c3",
    speaker: "Speaker 3",
    ...o,
  });
  const open = { named: false };

  test("an unnamed live cluster reads c3? and is provisional", () => {
    expect(speakerChip(line(), open)).toEqual({ label: "c3?", provisional: true });
    // The unknown cluster already carries its question mark.
    expect(speakerChip(line({ spk: "c?" }), open)).toEqual({ label: "c?", provisional: true });
  });

  test("a named speaker is solid at once, with its name", () => {
    expect(speakerChip({ ...line(), speaker: "Ben" }, { ...open, named: true })).toEqual({
      label: "Ben",
      provisional: false,
    });
  });

  test("after final.done the same speaker is solid, on either layer", () => {
    // The line was written (seq 10) before the pass finished (seq 20).
    const done = { named: false, finalDoneSeq: 20 };
    expect(speakerChip({ ...line(), seq: 10 }, done)).toEqual({
      label: "Speaker 3",
      provisional: false,
    });
    expect(speakerChip(line({ layer: "final" }), done)).toEqual({
      label: "Speaker 3",
      provisional: false,
    });
    // A final-layer line is the final pass's own label even before the whole pass is done.
    expect(speakerChip(line({ layer: "final" }), open).provisional).toBe(false);
  });

  test("a call reopened after final.done: its new live lines are guesses again, the old ones stay solid, and a re-run does not flip them back", () => {
    const b = new LogBuilder();
    b.created();
    b.partStarted(1, T0);
    b.seg({ id: "l000001", spk: "c1", w0: T0 + 1000, text: "before the pass" });
    b.partEnded(1, "stop", 10);
    b.add({ type: "call.ended", reason: "stop" });
    b.add({ type: "final.started", pid: 1 });
    b.add({ type: "final.done", parts: [], skipped: [1] });
    // Call.restart() reopens the ended call as part 2; nothing about the final pass changes.
    b.partStarted(2, T0 + 60_000);
    b.seg({ id: "l000002", part: 2, spk: "c3", w0: T0 + 61_000, text: "after the reopen" });
    const chip = (v: ReturnType<typeof fold>, id: string) => {
      const l = v.resolve(id);
      if (!l) throw new Error(`no line ${id}`);
      return speakerChip(l, { named: false, finalDoneSeq: v.final.done?.seq });
    };
    const reopened = fold(b.events);
    expect(reopened.final.state).toBe("done");
    expect(chip(reopened, "l000001")).toEqual({ label: "Speaker 1", provisional: false });
    expect(chip(reopened, "l000002")).toEqual({ label: "c3?", provisional: true });
    // A second pass starts: the lines the first one finished stay solid.
    b.add({ type: "final.started", pid: 2 });
    const rerun = fold(b.events);
    expect(rerun.final.state).toBe("running");
    expect(chip(rerun, "l000001").provisional).toBe(false);
    expect(chip(rerun, "l000002").provisional).toBe(true);
    // A line with no seq (the grey line still being spoken) is newer than any finished pass.
    expect(
      speakerChip(line(), { named: false, finalDoneSeq: reopened.final.done?.seq }).provisional,
    ).toBe(true);
  });

  test("you, on the mic, is never a guess", () => {
    expect(speakerChip({ ...line({ ch: "mic", spk: "you" }), speaker: "Ana" }, open)).toEqual({
      label: "Ana",
      provisional: false,
    });
  });
});

describe("names found by voice read as not confirmed until someone confirms them", () => {
  const done = (extra: (b: LogBuilder) => void = () => {}) => {
    const b = new LogBuilder();
    b.created();
    b.partStarted(1, T0);
    b.seg({ id: "l000001", spk: "c1", w0: T0 + 1000, w1: T0 + 4000, text: "hello" });
    b.seg({ id: "l000002", spk: "c2", w0: T0 + 5000, w1: T0 + 6000, text: "hi" });
    b.seg({ id: "l000003", spk: "c3", w0: T0 + 7000, w1: T0 + 8000, text: "hey" });
    b.add({
      type: "speaker.voice",
      spk: "c1",
      name: "Ben",
      status: "named",
      score: 0.9,
      by: "app",
    });
    b.add({
      type: "speaker.voice",
      spk: "c2",
      name: "Cy",
      status: "offered",
      score: 0.7,
      by: "app",
    });
    // c3 was named by voice, then typed: the typed name wins and shows no voice.
    b.add({ type: "speaker.voice", spk: "c3", name: "Di", status: "named", score: 0.9, by: "app" });
    b.add({ type: "speaker.name", spk: "c3", name: "Di", by: "user" });
    extra(b);
    return fold(b.events);
  };
  const chipOf = (v: ReturnType<typeof fold>, id: string) => {
    const l = v.resolve(id);
    if (!l) throw new Error(`no line ${id}`);
    const named = new Set(
      v
        .roster()
        .filter((s) => s.name)
        .map((s) => s.spk),
    );
    return speakerChip(l, {
      named: named.has(l.spk),
      finalDoneSeq: v.final.done?.seq,
      voice: callVoices(v).get(l.spk),
    });
  };

  test("a name found by voice is drawn provisional with its voice, even after the final pass", () => {
    const v = done();
    expect(chipOf(v, "l000001")).toEqual({
      label: "Ben",
      provisional: true,
      voice: { name: "Ben", status: "named" },
    });
    const passed = done((x) => {
      x.add({ type: "final.started", pid: 1 });
      x.add({ type: "final.done", parts: [], skipped: [1] });
    });
    expect(chipOf(passed, "l000001").provisional).toBe(true);
    expect(voiceWords(chipOf(v, "l000001").voice)).toBe("Ben, recognised by voice, not confirmed");
  });

  test("an offer keeps c2? and carries the name it sounds like", () => {
    expect(chipOf(done(), "l000002")).toEqual({
      label: "c2?",
      provisional: true,
      voice: { name: "Cy", status: "offered" },
    });
    expect(voiceWords({ name: "Cy", status: "offered" })).toBe("sounds like Cy");
  });

  test("positive control: a typed name is solid with no voice mark", () => {
    expect(chipOf(done(), "l000003")).toEqual({ label: "Di", provisional: false });
    // Confirming Ben (naming with the same name) makes it solid too.
    const confirmed = done((x) =>
      x.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" }),
    );
    expect(chipOf(confirmed, "l000001")).toEqual({ label: "Ben", provisional: false });
  });

  test("the People strip and copied text mark the same voices", () => {
    const v = done();
    const named = new Set(
      v
        .roster()
        .filter((s) => s.name)
        .map((s) => s.spk),
    );
    const totals = speakerTotals(v.lines(), {
      named,
      finalDoneSeq: v.final.done?.seq,
      voices: callVoices(v),
    });
    expect(totals.map((t) => [t.label, t.voice?.status ?? null])).toEqual([
      ["Ben", "named"],
      ["c2?", "offered"],
      ["Di", null],
    ]);
    const text = (id: string) => speakerText(v.resolve(id) as Line, callVoices(v));
    expect([text("l000001"), text("l000002"), text("l000003")]).toEqual([
      "Ben (voice)",
      "Speaker 2 (Cy?)",
      "Di",
    ]);
  });
});

describe("[W5.4] playback speed", () => {
  test("0.75x to 2x in 0.25 steps; ] twice from 1x is 1.5x; held at both ends", () => {
    expect(RATES).toEqual([0.75, 1, 1.25, 1.5, 1.75, 2]);
    expect(stepRate(stepRate(1, 1), 1)).toBe(1.5);
    expect(stepRate(2, 1)).toBe(2);
    expect(stepRate(0.75, -1)).toBe(0.75);
    expect(stepRate(1, -1)).toBe(0.75);
  });

  test("a stored speed comes back only when it is one of the steps", () => {
    expect(restoreRate("1.5")).toBe(1.5);
    expect(restoreRate("0.75")).toBe(0.75);
    for (const bad of [null, "", "abc", "3", "0", "1.1", "-1"]) expect(restoreRate(bad)).toBe(1);
  });

  test("the label always shows the multiplier with its x", () => {
    expect(RATES.map(rateLabel)).toEqual(["0.75x", "1.0x", "1.25x", "1.5x", "1.75x", "2.0x"]);
  });
});

describe("[W5.5] seek 5 s back or forward", () => {
  test("moves 5 s and clamps at the part bounds", () => {
    expect(seekBy(3, 5, 12)).toBe(8);
    expect(seekBy(8, -5, 12)).toBe(3);
    expect(seekBy(10, 5, 12)).toBe(12);
    expect(seekBy(2, -5, 12)).toBe(0);
    // Before the length is known, only the start bounds it.
    expect(seekBy(2, 5, Number.NaN)).toBe(7);
    expect(seekBy(2, -5, Number.NaN)).toBe(0);
  });
});

describe("[W5.6] the line being played", () => {
  const lines = [
    { id: "a", part: 1, a0: 0, a1: 2 },
    { id: "b", part: 1, a0: 2, a1: 4 },
    { id: "c", part: 1, a0: 5, a1: 6 },
    { id: "d", part: 1, a0: 5.5, a1: 7 },
    { id: "z", part: 2, a0: 0, a1: 10 },
  ];

  test("the row whose a0 <= t < a1, in the part being played", () => {
    expect(playingLine(lines, 1, 0)).toBe("a");
    expect(playingLine(lines, 1, 1.99)).toBe("a");
    // a1 is exclusive: the instant a line ends, the next one is being played.
    expect(playingLine(lines, 1, 2)).toBe("b");
    // Nothing is said between 4 s and 5 s, from the instant b ends.
    expect(playingLine(lines, 1, 4)).toBeNull();
    expect(playingLine(lines, 1, 4.5)).toBeNull();
    // Two lines at once (mic and call): the one that started last.
    expect(playingLine(lines, 1, 5.7)).toBe("d");
    expect(playingLine(lines, 2, 1)).toBe("z");
    expect(playingLine(lines, 3, 1)).toBeNull();
  });
});

describe("[W5.3] the player's position is a wall time", () => {
  test("[T3.9] a position after a 5-minute pause shows the wall time of that instant, never an offset", () => {
    const v = live((b) => {
      b.add({ type: "pause", part: 1, a: 10, wall: T0 + 10_000, mono: 1_010_000 + 10_000 });
      b.add({ type: "resume", part: 1, a: 10, wall: T0 + 310_000, mono: 1_010_000 + 310_000 });
    });
    expect(positionText(v, 1, 5)).toBe(formatWall(T0 + 5_000, TZ));
    expect(positionText(v, 1, 20)).toBe(formatWall(T0 + 320_000, TZ));
    expect(positionText(v, 1, 20)).toMatch(/^\d{1,2}:\d{2}:\d{2}/);
    expect(positionText(v, 1, 20)).not.toMatch(/^\d{1,2}:\d{2}$/);
    // A part the view does not have yet shows nothing rather than a guess.
    expect(positionText(v, 9, 1)).toBe("");
  });
});

describe("[akou-dzm.10] note marks on the scrubber", () => {
  test("a note at wall time t marks t in its part; a note outside it, none", () => {
    const v = live((b) => {
      b.add({ type: "note", id: "n1", rev: 1, text: "a", w: T0 + 3000, afterSeq: 1, by: "user" });
      b.add({ type: "note", id: "n2", rev: 1, text: "b", w: T0 + 9000, afterSeq: 1, by: "user" });
      b.add({ type: "note", id: "n3", rev: 1, text: "c", w: T0 + 60_000, afterSeq: 1, by: "user" });
      b.add({ type: "note", id: "n4", rev: 1, text: "d", w: T0 - 5000, afterSeq: 1, by: "user" });
    });
    expect(noteMarks(v, 1, 12)).toEqual([0.25, 0.75]);
    expect(noteMarks(v, 2, 12)).toEqual([]);
    expect(noteMarks(v, 1, Number.NaN)).toEqual([]);
  });
});

describe("the workspace a new call goes in (WINDOW section 3.1)", () => {
  test("the last one picked holds over the call on screen; with none, the call's, else default", () => {
    expect(defaultWorkspace("Personal", "work")).toBe("Personal");
    expect(defaultWorkspace(null, "work")).toBe("work");
    expect(defaultWorkspace(null, undefined)).toBe("default");
    expect(defaultWorkspace("", "")).toBe("default");
  });

  test("the menu lists the known workspaces and the chosen one once, by name", () => {
    expect(workspaceNames(["work", "hiring", "work"], "default")).toEqual([
      "default",
      "hiring",
      "work",
    ]);
    expect(workspaceNames([], "Personal")).toEqual(["Personal"]);
    // Once in any case, under the folder's spelling (the folders come first).
    expect(workspaceNames(["Work", "hiring", "work"], "WORK")).toEqual(["hiring", "Work"]);
  });

  test("a new name: not empty, no slash, unique in any case, one folder name", () => {
    const known = ["work", "Personal"];
    expect(workspaceNameProblem("clients", known)).toBeNull();
    expect(workspaceNameProblem("  Q3.planning_2-b ", known)).toBeNull();
    expect(workspaceNameProblem("   ", known)).toBe("Give it a name.");
    expect(workspaceNameProblem("a/b", known)).toBe("A name cannot have a slash.");
    expect(workspaceNameProblem("a\\b", known)).toBe("A name cannot have a slash.");
    expect(workspaceNameProblem("WORK", known)).toBe("There is a workspace called work already.");
    expect(workspaceNameProblem("personal", known)).toBe(
      "There is a workspace called Personal already.",
    );
    // Refused in plain words, with the nearest name that works.
    expect(workspaceNameProblem("Acme Corp", known)).toBe("No spaces. Try Acme-Corp.");
    expect(workspaceNameProblem("Café  Río", known)).toBe("No spaces. Try Cafe-Rio.");
    expect(workspaceNameProblem("café", known)).toBe(
      "Only letters, digits, dots, dashes and underscores. Try cafe.",
    );
    expect(workspaceNameProblem(".hidden", known)).toBe(
      "Only letters, digits, dots, dashes and underscores. Try hidden.",
    );
    expect(workspaceNameProblem("!!", known)).toBe(
      "Only letters, digits, dots, dashes and underscores, starting with a letter or digit.",
    );
    expect(workspaceNameProblem("x".repeat(65), known)).toBe("Keep it to 64 characters.");
    expect(workspaceNameProblem("x".repeat(64), known)).toBeNull();
  });
});

describe("the calls list (WINDOW section 13)", () => {
  const H = 3_600_000;
  const call = (id: string, workspace: string, createdAt: number, title = id): CallSummary => ({
    id,
    title,
    workspace,
    createdAt,
    endedAt: createdAt + 38 * 60_000,
    state: "ended",
  });
  const calls = [
    call("a", "work", T0, "Weekly sync"),
    call("b", "hiring", T0 + H, "Design loop"),
    call("c", "work", T0 + 2 * H, "Pricing review"),
  ];
  const shape = (g: ReturnType<typeof groupCalls>) =>
    g.map((x) => `${x.workspace}: ${x.calls.map((c) => c.id).join(" ")}`);

  test("by workspace, newest first, the workspace with the newest call first", () => {
    expect(shape(groupCalls(calls))).toEqual(["work: c a", "hiring: b"]);
  });

  test("the live call is on top, and its workspace first, whatever its start", () => {
    expect(shape(groupCalls(calls, "", "b"))).toEqual(["hiring: b", "work: c a"]);
    expect(shape(groupCalls(calls, "", "a"))).toEqual(["work: a c", "hiring: b"]);
  });

  test("the search keeps a title or a workspace that contains it, in any case", () => {
    expect(shape(groupCalls(calls, "SYNC"))).toEqual(["work: a"]);
    expect(shape(groupCalls(calls, "  hiring "))).toEqual(["hiring: b"]);
    expect(groupCalls(calls, "nobody said this")).toEqual([]);
    expect(shape(groupCalls(calls, ""))).toEqual(["work: c a", "hiring: b"]);
  });

  test("positive control: a search that ignored the query would keep every call", () => {
    const all = shape(groupCalls(calls));
    expect(shape(groupCalls(calls, "sync"))).not.toEqual(all);
  });

  test("a workspace with no calls yet is an empty group after the others, by name; a search hides it", () => {
    const empty = ["Personal", "work", "clients", "Personal"];
    expect(shape(groupCalls(calls, "", null, empty))).toEqual([
      "work: c a",
      "hiring: b",
      "clients: ",
      "Personal: ",
    ]);
    expect(shape(groupCalls(calls, "sync", null, empty))).toEqual(["work: a"]);
    expect(shape(groupCalls([], "", null, ["Personal"]))).toEqual(["Personal: "]);
    // A Mac's disk does not tell Work from work: a folder a call fills in another case is that
    // call's group, not a second, empty one.
    expect(shape(groupCalls(calls, "", null, ["WORK", "Hiring", "clients", "CLIENTS"]))).toEqual([
      "work: c a",
      "hiring: b",
      "clients: ",
    ]);
  });

  test("the day: Today, Yesterday, the weekday within a week, then the date", () => {
    // T0 is Wednesday 23 September 2026, 15:36 in Chicago.
    const day = 86_400_000;
    expect(dayLabel(T0, T0 + H, TZ)).toBe("Today");
    expect(dayLabel(T0, T0 + day, TZ)).toBe("Yesterday");
    expect(dayLabel(T0, T0 + 3 * day, TZ)).toBe("Wed");
    expect(dayLabel(T0, T0 + 7 * day, TZ)).toBe("23 Sep");
    expect(dayLabel(T0, T0 + 200 * day, TZ)).toBe("23 Sep 2026");
    // Days are the zone's: 23:30 and 00:30 local are a day apart, an hour apart in time.
    const late = Date.UTC(2026, 8, 24, 4, 30);
    expect(dayLabel(late, late + H, TZ)).toBe("Yesterday");
  });

  test("the row's line: day, local start time and how long it ran; live and failed say so", () => {
    const c = call("a", "work", T0);
    expect(callMeta(c, T0 + H, TZ, false)).toBe("Today, 15:36 · 38 min");
    expect(callMeta({ ...c, endedAt: T0 + 20_000 }, T0 + H, TZ, false)).toBe(
      "Today, 15:36 · under 1 min",
    );
    expect(callMeta({ ...c, endedAt: T0 + 60 * 60_000 }, T0 + 2 * H, TZ, false)).toBe(
      "Today, 15:36 · 1 h",
    );
    expect(callMeta({ ...c, endedAt: T0 + 95 * 60_000 }, T0 + 2 * H, TZ, false)).toBe(
      "Today, 15:36 · 1 h 35 min",
    );
    expect(callMeta({ ...c, endedAt: null }, T0 + H, TZ, true)).toBe("Today, 15:36 · live");
    expect(callMeta({ ...c, state: "failed" }, T0 + H, TZ, false)).toBe("Today, 15:36 · failed");
  });
});

describe("the composer row and the call header (WINDOW section 3.1)", () => {
  const H = 3600_000;

  test("the line under the title: day and start, length, workspace, template, then what the state adds", () => {
    const base = { createdAt: T0, tz: TZ, now: T0 + H, workspace: "work", note: "" };
    expect(callHeadMeta({ ...base, seconds: 38 * 60 + 12, template: "standup" })).toBe(
      "Today, 15:36 · 38 min 12 s · work · Template: standup",
    );
    // No template is the automatic choice, which the line leaves out; no length yet (live) leaves
    // the length out.
    expect(
      callHeadMeta({ ...base, seconds: null, note: "recording for 2 s · last line 1 s ago" }),
    ).toBe("Today, 15:36 · work · recording for 2 s · last line 1 s ago");
    // A saved call with no audio has no length to show, and a failure is its own item.
    expect(callHeadMeta({ ...base, seconds: 0, note: "open: permission denied" })).toBe(
      "Today, 15:36 · work · open: permission denied",
    );
  });

  test("speaker chips: each voice's talk time, the most first, ties in order of speech", () => {
    const line = (spk: string, speaker: string, w0: number, w1: number) => ({
      spk,
      speaker,
      w0,
      w1,
    });
    expect(
      speakerTotals([
        line("you", "Ana", 0, 4000),
        line("c1", "Ben", 4000, 14_000),
        line("c2", "Speaker 2", 14_000, 18_000),
        line("you", "Ana", 18_000, 20_000),
      ]),
    ).toEqual([
      { spk: "c1", label: "Ben", seconds: 10 },
      { spk: "you", label: "Ana", seconds: 6 },
      { spk: "c2", label: "Speaker 2", seconds: 4 },
    ]);
    expect(speakerTotals([])).toEqual([]);
    // A voice nobody named, before the final pass, is a guess: its chip reads like its lines.
    const guess = (spk: string, seq: number, w0: number, w1: number) => ({
      ...line(spk, "Speaker 1", w0, w1),
      layer: "live" as const,
      ch: "call" as const,
      seq,
    });
    const said = [guess("c1", 1, 0, 2000), guess("c1", 2, 2000, 3000)];
    expect(speakerTotals(said, { named: new Set() })).toEqual([
      { spk: "c1", label: "c1?", seconds: 3 },
    ]);
    // Named, or finished by the final pass, it is solid again.
    expect(speakerTotals(said, { named: new Set(["c1"]) })[0]?.label).toBe("Speaker 1");
    expect(speakerTotals(said, { named: new Set(), finalDoneSeq: 5 })[0]?.label).toBe("Speaker 1");
  });

  test("talk time: seconds under a minute, whole minutes after, hours past an hour", () => {
    expect(talkTime(0.2)).toBe("1 s");
    expect(talkTime(40)).toBe("40 s");
    expect(talkTime(59.6)).toBe("1 min");
    expect(talkTime(14 * 60 + 20)).toBe("14 min");
    expect(talkTime(62 * 60)).toBe("1 h 2 min");
    expect(talkTime(60 * 60)).toBe("1 h");
  });

  test("the key beside Record is the registered global hotkey, as keycaps; none without a shell", () => {
    expect(recordKey({ hotkey: "Alt+Command+R", platform: "darwin" })).toBe("⌥⌘R");
    expect(recordKey({ hotkey: "Control+Shift+F9", platform: "win32" })).toBe("Ctrl+Shift+F9");
    expect(recordKey({ hotkey: null, platform: "darwin" })).toBe("");
    expect(recordKey(undefined)).toBe("");
  });
});

describe("[W8.3] the people the name field offers", () => {
  const call = () => {
    const b = new LogBuilder();
    b.created();
    b.partStarted(1, T0);
    b.seg({ id: "l000001", ch: "call", spk: "c1", w0: T0 + 1000, text: "hello" });
    b.seg({ id: "l000002", ch: "call", spk: "c2", w0: T0 + 3000, text: "yes" });
    b.add({
      type: "speaker.voice",
      spk: "c1",
      name: "Ben",
      status: "named",
      score: 0.9,
      by: "app",
    });
    return fold(b.events);
  };
  test("a saved voice akou already found on another speaker merges with that speaker", () => {
    expect(knownPeople(call(), "c2", ["Ben", "Eva"])).toEqual([
      { name: "Ben", from: "voice", spk: "c1" },
      { name: "Eva", from: "voice" },
    ]);
  });
  test("two speakers with one name are two offers, each with its speaker", () => {
    const b = new LogBuilder();
    b.created();
    b.partStarted(1, T0);
    for (const n of [1, 2, 3, 4])
      b.seg({ id: `l00000${n}`, ch: "call", spk: `c${n}`, w0: T0 + n * 1000, text: "hello" });
    b.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
    b.add({ type: "speaker.name", spk: "c2", name: "ben", by: "user" });
    for (const spk of ["c3", "c4"])
      b.add({ type: "speaker.voice", spk, name: "Eva", status: "named", score: 0.9, by: "app" });
    expect(knownPeople(fold(b.events), "c5", ["Ben", "Eva"])).toEqual([
      { name: "Ben", from: "call", spk: "c1" },
      { name: "ben", from: "call", spk: "c2" },
      { name: "Eva", from: "voice", spk: "c3" },
      { name: "Eva", from: "voice", spk: "c4" },
    ]);
    // Saved voices that differ in case only are one offer of the speaker they match, not two.
    expect(
      knownPeople(fold(b.events), "c5", ["Eva", "eva"]).filter((p) => p.spk === "c3"),
    ).toHaveLength(1);
    // Your own side takes the name alone, so one offer is enough.
    expect(knownPeople(fold(b.events), "you", ["Eva"])).toEqual([
      { name: "Ben", from: "call" },
      { name: "Eva", from: "voice" },
    ]);
  });
  test("your own side only takes the name, since it cannot be merged", () => {
    expect(knownPeople(call(), "you", ["Ben"])).toEqual([{ name: "Ben", from: "voice" }]);
  });
});

describe("[W6.31] the notes as one document", () => {
  const notes = (...texts: [string, string?, "fix"?][]): NoteView[] => {
    const b = new LogBuilder();
    b.created();
    for (const [i, [text, by, from]] of texts.entries())
      b.add({
        type: "note",
        id: `n${i + 1}`,
        rev: 1,
        text,
        w: T0 + i * 1000,
        afterSeq: 1,
        by: by ?? "user",
        ...(from ? { from } : {}),
      } as never);
    return fold(b.events).notes();
  };

  test("a note is read without its marker", () => {
    expect(["- a", "[] b", "[ ] c", "? d", "# e", "f", "-g"].map(noteWords)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "-g",
    ]);
  });

  test("the authors are you, each agent in the order it first wrote, and the fixes, with their counts", () => {
    const all = notes(
      ["a", "agent:codex"],
      ["b"],
      ["c", "agent:claude-code"],
      ["d", "agent:codex"],
      ["Fixed: versal -> Vercel", "user", "fix"],
    );
    expect(noteAuthors(all)).toEqual([
      { name: "You", count: 1, agent: null },
      { name: "codex", count: 2, agent: 0 },
      { name: "claude-code", count: 1, agent: 1 },
      { name: "Fixes", count: 1, agent: null },
    ]);
    // The list is by time, but an agent keeps its line when another writes a note timed earlier.
    const late = [...all.slice(2), ...all.slice(0, 2)];
    expect(noteAuthors(late)).toEqual(noteAuthors(all));
    expect(noteAuthors([])).toEqual([]);
  });

  test("[W6.32] a filter keeps the heading over each note it shows, and no heading over none", () => {
    const all = notes(
      ["[] before any heading"],
      ["# Launch"],
      ["- a point"],
      ["[] send the list"],
      ["[] tell Ben"],
      ["# Nothing here"],
      ["- a point"],
      ["# Billing"],
      ["? who pays"],
    );
    const ids = (f: "all" | "action" | "question", keep?: string) =>
      filterNotes(all, f, keep).map((n) => n.id);
    expect(ids("all")).toHaveLength(9);
    expect(ids("action")).toEqual(["n1", "n2", "n4", "n5"]);
    expect(ids("question")).toEqual(["n8", "n9"]);
    // The note being edited stays, under its heading, and a heading being edited shows once.
    expect(ids("question", "n7")).toEqual(["n6", "n7", "n8", "n9"]);
    expect(ids("action", "n2")).toEqual(["n1", "n2", "n4", "n5"]);
  });
});
