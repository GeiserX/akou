/**
 * The floating indicator (docs/ux/DESKTOP.md section 7, DK-F1): a small always-on-top window that
 * shows a recording at a glance while the main window is not in front. A dot, the elapsed time,
 * the two levels, Open transcript, Mute and Stop; Open transcript (and a click on the dot and time)
 * brings the main window forward on the live call. Asking goes through the palette, not here
 * (PRINCIPLES.md).
 *
 * It shows no transcript text, no title, no names and no answers, so it can stay up during a
 * screen share. The rule is enforced on the main side (`src/main/window/indicator.ts`): this page
 * is only ever sent the shapes in `indicator-protocol.ts`.
 *
 * The elapsed time is the call's recorded time: from its first part, carried across a new part (a
 * capture rebuild, a wake), and standing still while paused.
 *
 * A degraded capture turns the dot into the warning mark with one word, never by colour alone
 * (PRINCIPLES 12).
 *
 * The window is exactly as wide as the pill: the page measures the pill and asks for that width
 * each time it changes (the time gains a digit, Mute becomes Unmute, a warning replaces the word).
 */

import { elapsedText, recordedMs } from "./indicator-clock.ts";
import type { IndicatorEvent, IndicatorStatus } from "./indicator-protocol.ts";
import { PushedMeters } from "./meter.ts";
import type { Levels } from "./protocol.ts";

/** What a followed call feeds the page. */
export interface IndicatorSink {
  event(e: IndicatorEvent): void;
  level(l: Levels): void;
  closed(reason: string): void;
}

export interface IndicatorTransport {
  follow(call: string, after: number, sink: IndicatorSink): { close(): void };
  watchStatus(fn: (s: IndicatorStatus) => void): { close(): void };
  control(action: "stop" | "mute" | "unmute"): Promise<unknown>;
}

/** What the main process does for the indicator: a click on it, and the pill's width. */
export interface IndicatorHost {
  open(): void;
  /** True once the window was made that wide. */
  fit(width: number): Promise<boolean>;
}

type Health = Record<"mic" | "call", string>;

const WARN_WORD: Record<"mic" | "call", string> = { call: "call side silent", mic: "mic silent" };

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`the indicator page has no #${id}`);
  return e as T;
}

export function mountIndicator(
  t: IndicatorTransport,
  host: IndicatorHost,
  now: () => number = Date.now,
): { close(): void } {
  let live: IndicatorStatus["live"] = null;
  let followed: string | null = null;
  let follow: { close(): void } | null = null;
  let events: IndicatorEvent[] = [];
  let health: Health = { mic: "ok", call: "ok" };

  // The pill is as wide as what it shows (indicator.css); the window follows it. A width counts as
  // fitted only once the main process answered true; one that was refused or failed is asked
  // again on the next second's tick. It is measured without the limit the window sets on it, or a
  // pill cut short would never ask for more room.
  const bar = el("bar");
  // The last width asked decides, also when an earlier answer comes after it.
  let fitted = 0;
  let asking = 0;
  let asks = 0;
  const fit = () => {
    bar.style.maxWidth = "none";
    const width = Math.ceil(bar.getBoundingClientRect().width);
    bar.style.maxWidth = "";
    if (width <= 0 || width === (asking || fitted)) return;
    asking = width;
    const ask = ++asks;
    const answered = (ok: boolean) => {
      if (ask !== asks) return;
      asking = 0;
      // Refused, the window is as wide as an earlier ask left it: not known here.
      fitted = ok ? width : 0;
    };
    void host.fit(width).then(answered, () => answered(false));
  };

  const draw = () => {
    const dot = el("dot");
    const state = el("state");
    const warn = (["call", "mic"] as const).find((ch) => health[ch] !== "ok");
    const mode = !live ? "idle" : warn ? "warn" : live.state === "paused" ? "paused" : "recording";
    dot.dataset.state = mode;
    // The mark says it by shape, the word says it in words.
    dot.textContent = { idle: "○", warn: "⚠", paused: "❚❚", recording: "●" }[mode];
    state.textContent = warn
      ? WARN_WORD[warn]
      : { idle: "Not recording", paused: "Paused", recording: "Recording", warn: "" }[mode];
    const mute = el<HTMLButtonElement>("mute");
    mute.textContent = live?.muted ? "Unmute" : "Mute";
    mute.setAttribute("aria-pressed", String(!!live?.muted));
    for (const id of ["show", "mute", "stop"]) el<HTMLButtonElement>(id).disabled = !live;
    tick();
    fit();
  };

  const tick = () => {
    const e = el("elapsed");
    const r = recordedMs(events, now());
    if (!live || r.since === null) {
      e.textContent = "";
      e.removeAttribute("title");
      return;
    }
    e.textContent = elapsedText(r.ms);
    const at = new Date(r.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    e.title = `recording since ${at}`;
  };

  // Moved by each pushed level, never by a frame or a timer (meter.ts).
  const meters = new PushedMeters((ch, db) => {
    el<HTMLMeterElement>(`lvl-${ch}`).value = db;
  });
  const level = (l: Levels) => meters.set(l);

  /** Follows the call from its first event: the page keeps no cursor, and the events are few. */
  const start = (call: string) => {
    events = [];
    health = { mic: "ok", call: "ok" };
    follow = t.follow(call, 0, sink);
  };

  const sink: IndicatorSink = {
    event: (e) => {
      events.push(e);
      if (e.type === "part.started") health = { mic: "ok", call: "ok" };
      else if (e.type === "health") health = { ...health, [e.ch]: e.state };
      draw();
    },
    level,
    closed: () => {
      if (followed && live?.call === followed) {
        const call = followed;
        // clock: gives the call's end a moment to arrive before the indicator closes.
        setTimeout(() => {
          if (live?.call === call) start(call);
        }, 500);
      }
    },
  };

  const status = t.watchStatus((s) => {
    live = s.live;
    const call = live?.call ?? null;
    if (call !== followed) {
      follow?.close();
      follow = null;
      followed = call;
      meters.reset();
      events = [];
      health = { mic: "ok", call: "ok" };
      if (call) start(call);
    }
    draw();
  });

  el("stop").addEventListener("click", () => {
    if (live) void t.control("stop");
  });
  el("mute").addEventListener("click", () => {
    if (live) void t.control(live.muted ? "unmute" : "mute");
  });
  el("open").addEventListener("click", () => host.open());
  el("show").addEventListener("click", () => {
    if (live) host.open();
  });

  const sized = new ResizeObserver(fit);
  sized.observe(bar);

  // clock: the indicator's elapsed time on screen.
  const timer = setInterval(() => {
    tick();
    fit();
  }, 1000);
  draw();
  return {
    close: () => {
      sized.disconnect();
      clearInterval(timer);
      status.close();
      follow?.close();
    },
  };
}
