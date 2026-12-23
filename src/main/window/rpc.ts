/**
 * The main process's half of the window's typed RPC (docs/DESIGN.md sections 6.3 rule 7 and 7):
 * the handlers for the requests the page makes (`src/ui/window.ts`), over the bridge, and the
 * messages pushed back. It needs no ElectroBun import, so it is tested with a plain function
 * standing in for `rpc.send`.
 *
 * A followed call and a streamed answer are streams the page names; closing one (or the window)
 * stops the follower at once. The page recovers from sleep or a frozen webview by following again
 * from its cursor, and a new follow on a stream id replaces the old one.
 */

import type { AkouRpc, AppStatus, Method } from "../../ui/protocol.ts";
import type { Bridge } from "./bridge.ts";
import type { SettingsPane } from "./page-server.ts";
import { levelDb } from "./pill.ts";

type Messages = AkouRpc["webview"]["messages"];

/**
 * How long the page has to say it took the last provisional line before the next goes out
 * anyway: a frozen page gets one a second, and an answer that was lost stops nothing.
 */
export const SEEN_WAIT_MS = 1000;

/** What the handlers push to the page; ElectroBun's `rpc.send`. */
export interface WindowSend {
  followed(m: Messages["followed"]): void;
  asked(m: Messages["asked"]): void;
  status(s: Messages["status"]): void;
  showCall(m: Messages["showCall"]): void;
  showSettings(m: Messages["showSettings"]): void;
  askQuit(m: Messages["askQuit"]): void;
  /** A key the dictation helper reported while the page's recorder is open (DC-U3). */
  dictationKey?(m: Messages["dictationKey"]): void;
  /** The dictation mic's level while the page's meter is on (DC-U4, DC-N3). */
  dictationLevel?(m: Messages["dictationLevel"]): void;
  /** Asks the page for its viewport (TRAPS "A webview left at its old size"). */
  measure?(m: Messages["measure"]): void;
}

/** One stream the page opened: `ended` before `stop` is there when it closed while it opened. */
interface Following {
  ended: boolean;
  stop?: () => void;
  /** When it was sent a provisional line the page has not answered yet. */
  unseenAt?: number;
  /** Sends the line that waited for the answer. */
  again?: () => void;
}

export interface WindowRpc {
  handlers: {
    api(p: {
      method: Method;
      path: string;
      body?: unknown;
    }): Promise<{ status: number; body: unknown }>;
    follow(p: { stream: string; call: string; after: number }): Promise<{ ok: boolean }>;
    unfollow(p: { stream: string }): Promise<{ ok: boolean }>;
    seen(p: { stream: string }): Promise<{ ok: boolean }>;
    ask(p: { stream: string; call: string; question: string }): Promise<{ ok: boolean }>;
    cancelAsk(p: { stream: string }): Promise<{ ok: boolean }>;
    audio(p: { call: string; part: number }): Promise<{ type: string; base64: string }>;
    status(p: Record<string, never>): Promise<AppStatus>;
    openSettingsPane(p: { pane: SettingsPane }): Promise<boolean>;
    openExternal(p: { url: string }): Promise<boolean>;
    answerQuit(p: { id: number; go: boolean }): Promise<boolean>;
    recordDictationKeys(p: { on: boolean }): Promise<boolean>;
    watchDictationMic(p: { on: boolean }): Promise<boolean>;
    viewport(p: { width: number; height: number; dpr: number }): Promise<boolean>;
  };
  /** Stops every stream (the window closed). */
  close(): void;
}

export function windowRpc(
  bridge: Bridge,
  send: () => WindowSend,
  openSettings: (pane: SettingsPane) => Promise<boolean>,
  /** The page pulled the status, which it does once its message handlers are registered. */
  booted: () => void = () => {},
  /** The page answered the quit question `id` (DK-M3). */
  answerQuit: (id: number, go: boolean) => void = () => {},
  /** The page's viewport, for the re-fit (TRAPS "A webview left at its old size"). */
  viewport: (v: { width: number; height: number; dpr: number }) => void = () => {},
  /** Opens an https:// URL in the system browser (desktop webview does not open target=_blank). */
  openExternal: (url: string) => boolean | Promise<boolean> = () => false,
): WindowRpc {
  const follows = new Map<string, Following>();
  const asks = new Map<string, AbortController>();
  /** The page's dictation key recorder holds the helper's keys (DC-U3). */
  let recording = false;
  /** The page's mic meter: the service it turned on, and the follow of its levels. */
  let meter: { svc: { watchMic(on: boolean): boolean }; stop: () => void } | null = null;
  const stopMeter = () => {
    meter?.stop();
    meter?.svc.watchMic(false);
    meter = null;
  };
  const unwatch = bridge.watchLifecycle(() => {
    void (bridge.app.status() as Promise<unknown>).then((s) => send().status(s as AppStatus));
  });

  const stopFollow = (stream: string) => {
    const f = follows.get(stream);
    if (!f) return;
    follows.delete(stream);
    f.ended = true;
    f.stop?.();
  };

  return {
    handlers: {
      api: async ({ method, path, body }) => bridge.json(method, path, body),

      follow: async ({ stream, call, after }) => {
        stopFollow(stream);
        const f: Following = { ended: false };
        follows.set(stream, f);
        const followed = (kind: Messages["followed"]["kind"], data?: unknown) => {
          if (!f.ended) send().followed({ stream, kind, data });
        };
        try {
          followed("open");
          f.stop = await bridge.follow(call, Math.max(0, Math.floor(after)), {
            event: (e) => followed("event", e),
            events: (batch) => followed("events", batch),
            partial: (p) => {
              f.unseenAt = performance.now();
              followed("partial", p);
            },
            level: (l) => followed("level", l),
            read: (r) => followed("read", r),
            keepalive: () => followed("alive"),
            ready: () => f.unseenAt === undefined || performance.now() - f.unseenAt >= SEEN_WAIT_MS,
            onReady: (again) => {
              f.again = again;
            },
          });
        } catch (err) {
          followed("closed", (err as Error).message);
          if (!f.ended) stopFollow(stream);
          return { ok: false };
        }
        // Closed, or its stream opened again, while it opened: nothing else would stop it.
        if (f.ended) f.stop();
        return { ok: !f.ended };
      },

      unfollow: async ({ stream }) => {
        stopFollow(stream);
        return { ok: true };
      },

      seen: async ({ stream }) => {
        const f = follows.get(stream);
        if (f?.unseenAt === undefined) return { ok: false };
        f.unseenAt = undefined;
        f.again?.();
        return { ok: true };
      },

      ask: async ({ stream, call, question }) => {
        const ctl = new AbortController();
        asks.set(stream, ctl);
        const asked = (kind: Messages["asked"]["kind"], data: unknown) =>
          send().asked({ stream, kind, data });
        void bridge
          .ask(
            call,
            question,
            {
              excerpts: (d) => asked("excerpts", d),
              routed: (d) => asked("routed", d),
              token: (t) => asked("token", t),
              answer: (d) => asked("answer", d),
              error: (d) => asked("error", d),
            },
            ctl.signal,
          )
          .catch((err) => asked("error", { error: "failed", message: (err as Error).message }))
          .finally(() => asks.delete(stream));
        return { ok: true };
      },

      cancelAsk: async ({ stream }) => {
        asks.get(stream)?.abort();
        asks.delete(stream);
        return { ok: true };
      },

      audio: async ({ call, part }) => {
        const res = await bridge.request(
          "GET",
          `/calls/${encodeURIComponent(call)}/audio/${Math.floor(part)}`,
        );
        if (!res.ok) throw new Error(`the audio of part ${part} is not available (${res.status})`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        return {
          type: res.headers.get("content-type") ?? "audio/ogg",
          base64: Buffer.from(bytes).toString("base64"),
        };
      },

      status: async () => {
        booted();
        return (await bridge.app.status()) as unknown as AppStatus;
      },

      openSettingsPane: async ({ pane }) => openSettings(pane),

      openExternal: async ({ url }) => {
        if (typeof url !== "string") return false;
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return false;
        }
        if (parsed.protocol !== "https:") return false;
        return Boolean(await openExternal(parsed.toString()));
      },

      answerQuit: async ({ id, go }) => {
        answerQuit(id, go === true);
        return true;
      },

      viewport: async ({ width, height, dpr }) => {
        if ([width, height, dpr].every((n) => typeof n === "number" && Number.isFinite(n)))
          viewport({ width, height, dpr });
        return true;
      },

      // The helper reports every key while the recorder is open, Fn and Globe included, which the
      // webview never sees (DC-U3). False with dictation off: the recorder takes what the page sees.
      // False too while its key tap is dead (Accessibility denied or taken back): it hears no key,
      // so `Use Fn` must not blame the keyboard (DC-N2).
      recordDictationKeys: async ({ on }) => {
        const d = bridge.app.dictation?.();
        if (!d) return false;
        const ok = d.recordKeys(on ? (name) => send().dictationKey?.({ name }) : null);
        recording = on && ok;
        const st = d.status();
        return ok && st.grants?.accessibility !== "denied" && !st.lost.includes("accessibility");
      },
      // The helper's mic level while the page shows a meter (DC-U4, DC-N3), in dBFS. False while
      // no helper is up: the meter stays still and the setup goes on. The meter is kept on all
      // the same, so a helper that starts while the page shows it (the setup turning dictation
      // on) moves it, and the page closing still turns it off.
      watchDictationMic: async ({ on }) => {
        stopMeter();
        if (!on) return true;
        const d = bridge.app.dictation?.();
        if (!d) return false;
        const ok = d.watchMic(true);
        const stop = d.follow((m) => {
          if (m.kind === "level") send().dictationLevel?.({ db: levelDb(m.rms) });
        });
        meter = { svc: d, stop };
        return ok;
      },
    },
    close: () => {
      unwatch();
      if (recording) bridge.app.dictation?.()?.recordKeys(null);
      recording = false;
      stopMeter();
      for (const s of [...follows.keys()]) stopFollow(s);
      for (const a of asks.values()) a.abort();
      asks.clear();
    },
  };
}
