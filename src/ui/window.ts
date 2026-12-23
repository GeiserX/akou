/**
 * The ElectroBun window's entry (docs/DESIGN.md sections 6.3 rule 7 and 7): the same page as the
 * browser's, over typed RPC to the main process instead of HTTP. The main side is
 * `src/main/window/rpc.ts`. Streams (a followed call, a streamed answer) arrive as pushed messages
 * tagged with the stream id the page chose, so a stream the page closed can never feed it again.
 */

import { Electroview } from "electrobun/view";
import type { LogEvent } from "../core/log/events.ts";
import { askQuit, boot, showCall, showSettings } from "./app.ts";
import type {
  AkouRpc,
  AppStatus,
  AskSink,
  FollowSink,
  Levels,
  Method,
  PartialLine,
  QuitQuestion,
  ReadLines,
  Reply,
  SettingsPane,
  Transport,
} from "./protocol.ts";

type Followed = AkouRpc["webview"]["messages"]["followed"];
type Asked = AkouRpc["webview"]["messages"]["asked"];

const followers = new Map<string, FollowSink>();
const askers = new Map<string, AskSink>();
const statusWatchers = new Set<(s: AppStatus) => void>();
const keyWatchers = new Set<(name: string) => void>();
const levelWatchers = new Set<(db: number) => void>();

const rpc = Electroview.defineRPC<AkouRpc>({
  maxRequestTime: 30_000,
  handlers: {
    requests: {},
    messages: {
      followed: (m: Followed) => {
        const sink = followers.get(m.stream);
        if (!sink) return;
        if (m.kind === "open") sink.open();
        else if (m.kind === "event") sink.event(m.data as LogEvent);
        else if (m.kind === "events") for (const e of m.data as LogEvent[]) sink.event(e);
        else if (m.kind === "partial" || m.kind === "level") {
          void rpc.request.seen({ stream: m.stream }).catch(() => {});
          if (m.kind === "partial") sink.partial(m.data as PartialLine[]);
          else sink.level(m.data as Levels);
        } else if (m.kind === "read") sink.read(m.data as ReadLines);
        else if (m.kind === "alive") sink.alive();
        else {
          followers.delete(m.stream);
          sink.closed(String(m.data ?? "closed"));
        }
      },
      asked: (m: Asked) => {
        const sink = askers.get(m.stream);
        if (!sink) return;
        if (m.kind === "excerpts") sink.excerpts(m.data as never);
        else if (m.kind === "routed") sink.routed?.(m.data as never);
        else if (m.kind === "token") sink.token(m.data as string);
        else if (m.kind === "answer") {
          askers.delete(m.stream);
          sink.answer(m.data as never);
        } else {
          askers.delete(m.stream);
          sink.error(m.data as never);
        }
      },
      status: (s: AppStatus) => {
        for (const fn of statusWatchers) fn(s);
      },
      showCall: (m: { call?: string; ask?: boolean }) => showCall(m.call, m.ask),
      showSettings: () => showSettings(),
      askQuit: ({ id, ...q }: QuitQuestion) =>
        void askQuit(q).then((go) => rpc.request.answerQuit({ id, go }).catch(() => {})),
      dictationKey: ({ name }: { name: string }) => {
        for (const fn of keyWatchers) fn(name);
      },
      dictationLevel: ({ db }: { db: number }) => {
        for (const fn of levelWatchers) fn(db);
      },
      measure: () => reportViewport(),
    },
  },
});
new Electroview({ rpc });

/**
 * Tells the main side how big the page is (TRAPS "A webview left at its old size"): on boot, on the
 * focus, on a device pixel ratio change, and whenever the main side asks once a move or resize has
 * settled. A raw resize is not reported: mid-drag it races the window. The main side re-fits the
 * webview when the window is bigger than the page.
 */
function reportViewport(): void {
  void rpc.request
    .viewport({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })
    .catch(() => {});
}
function watchRatio(): void {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      reportViewport();
      watchRatio();
    },
    { once: true },
  );
}
addEventListener("focus", reportViewport);
watchRatio();
reportViewport();

let streams = 0;
const nextStream = () => `s${++streams}`;

class RpcTransport implements Transport {
  readonly kind = "window" as const;

  async request<T = unknown>(method: Method, path: string, body?: unknown): Promise<Reply<T>> {
    return (await rpc.request.api({ method, path, body }, { maxRequestTime: 600_000 })) as Reply<T>;
  }

  follow(call: string, after: number, sink: FollowSink): { close(): void } {
    const stream = nextStream();
    followers.set(stream, sink);
    rpc.request.follow({ stream, call, after }).catch((err: Error) => {
      if (followers.delete(stream)) sink.closed(err.message);
    });
    return {
      close: () => {
        if (followers.delete(stream)) void rpc.request.unfollow({ stream }).catch(() => {});
      },
    };
  }

  ask(call: string, question: string, sink: AskSink): { cancel(): void } {
    const stream = nextStream();
    askers.set(stream, sink);
    rpc.request.ask({ stream, call, question }).catch((err: Error) => {
      if (askers.delete(stream)) sink.error({ error: "failed", message: err.message });
    });
    return {
      cancel: () => {
        if (askers.delete(stream)) void rpc.request.cancelAsk({ stream }).catch(() => {});
      },
    };
  }

  async audio(call: string, part: number): Promise<Blob> {
    const r = (await rpc.request.audio({ call, part }, { maxRequestTime: 120_000 })) as {
      type: string;
      base64: string;
    };
    const bin = atob(r.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: r.type });
  }

  watchStatus(fn: (s: AppStatus) => void): { close(): void } {
    statusWatchers.add(fn);
    void rpc.request.status({}).then(fn, () => {});
    return { close: () => statusWatchers.delete(fn) };
  }

  async openSettingsPane(pane: SettingsPane): Promise<boolean> {
    return (await rpc.request.openSettingsPane({ pane })) as boolean;
  }

  async openExternal(url: string): Promise<boolean> {
    return (await rpc.request.openExternal({ url })) as boolean;
  }

  dictationKeys(fn: (name: string) => void): { close(): void; hearing: Promise<boolean> } {
    keyWatchers.add(fn);
    // An app without the recorder's main side answers nothing; the page still records chords.
    const hearing = rpc.request.recordDictationKeys({ on: true }).then(
      (ok) => ok === true,
      () => false,
    );
    return {
      hearing,
      close: () => {
        if (keyWatchers.delete(fn) && keyWatchers.size === 0)
          void rpc.request.recordDictationKeys({ on: false }).catch(() => {});
      },
    };
  }

  dictationLevels(fn: (db: number) => void): { close(): void } {
    levelWatchers.add(fn);
    // An app without the meter's main side sends no level; the setup still goes on.
    if (levelWatchers.size === 1) void rpc.request.watchDictationMic({ on: true }).catch(() => {});
    return {
      close: () => {
        if (levelWatchers.delete(fn) && levelWatchers.size === 0)
          void rpc.request.watchDictationMic({ on: false }).catch(() => {});
      },
    };
  }
}

boot(new RpcTransport());
