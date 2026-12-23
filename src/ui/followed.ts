/**
 * The page's half of a followed call in the window: what each pushed `followed` message does. Apart
 * from `window.ts`, which needs a webview, so it is tested without one.
 */

import type { LogEvent } from "../core/log/events.ts";
import type { AkouRpc, FollowSink, Levels, PartialLine, ReadLines } from "./protocol.ts";

type Followed = AkouRpc["webview"]["messages"]["followed"];

/** Hands `m` to its stream's sink; one of a stream the page closed is dropped. */
export function takeFollowed(
  followers: Map<string, FollowSink>,
  m: Followed,
  /** Tells the main side the page took a provisional line, so it may send the next. */
  seen: (stream: string) => void,
): void {
  const sink = followers.get(m.stream);
  if (!sink) return;
  if (m.kind === "open") sink.open();
  else if (m.kind === "event") sink.event(m.data as LogEvent);
  else if (m.kind === "events") for (const e of m.data as LogEvent[]) sink.event(e);
  else if (m.kind === "partial") {
    seen(m.stream);
    sink.partial(m.data as PartialLine[]);
  } else if (m.kind === "level") sink.level(m.data as Levels);
  else if (m.kind === "read") sink.read(m.data as ReadLines);
  else if (m.kind === "alive") sink.alive();
  else {
    followers.delete(m.stream);
    sink.closed(String(m.data ?? "closed"));
  }
}
