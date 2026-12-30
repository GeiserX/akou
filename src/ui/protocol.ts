/**
 * How the window talks to the app (docs/DESIGN.md sections 6.3 rule 7 and 7). Types only.
 *
 * The page is one bundle with two transports behind one interface:
 *
 * - **The window** (ElectroBun): typed RPC to the main process (`window.ts`). No HTTP at all.
 * - **A browser** (the headless app, the Linux CLI tarball, the UI tests): the page server
 *   (`web.ts`), with a session of its own, never the API token.
 *
 * Both run the API's routes in process through the bridge, as the user. A follower of a call gets
 * every log event after its cursor once and in order, then resumes from the last `seq` it applied
 * after any drop, sleep or freeze.
 */

import type { LogEvent } from "../core/log/events.ts";

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface Reply<T = unknown> {
  status: number;
  body: T;
}

/** The line still being spoken: never in the log, gone 3 s after its last update. */
export interface PartialLine {
  ch: "mic" | "call";
  part: number;
  spk?: string;
  text: string;
  w0: number;
  time: string;
  draft: true;
}

export interface Levels {
  mic: number;
  call: number;
}

/**
 * The app's rendering of the lines its vocabulary corrects (DESIGN 5.4). The page folds raw events
 * without the vocabulary files or the word lists, so for these lines it shows the app's text.
 * `rev` is the revision the text belongs to. `all`: every corrected line, replacing what came
 * before; otherwise an update, a line without `heard` having lost its correction.
 */
export interface ReadLine {
  id: string;
  rev: number;
  text: string;
  heard?: string;
}

export interface ReadLines {
  all: boolean;
  lines: ReadLine[];
}

export interface FollowSink {
  /** The stream is open; events follow. */
  open(): void;
  event(e: LogEvent): void;
  partial(lines: PartialLine[]): void;
  level(l: Levels): void;
  read(r: ReadLines): void;
  /** Anything arrived, a keep-alive included: the connection is alive. */
  alive(): void;
  /** The stream ended or failed. The follower reconnects from its cursor. */
  closed(reason: string): void;
}

/** Where the app sent a question: the agent following the call first, or akou's provider. */
export interface AskRouted {
  to: "agent" | "provider";
  clients?: string[];
  waitSeconds?: number;
  why?: string;
}

export interface AskSink {
  excerpts(data: { excerpts: { citation: string; lines: string[] }[] }): void;
  routed?(data: AskRouted): void;
  token(t: string): void;
  answer(data: AskAnswer): void;
  error(data: { error: string; message: string }): void;
}

export interface AskAnswer {
  /** The `ask` event's id, when the question was logged. */
  ask?: string;
  /** Who answered, when the agent following the call did: `agent:claude-code`. */
  by?: string;
  /** Why the agent following the call did not answer first, when the question waited for it. */
  agentReason?: string;
  answered: boolean;
  text: string;
  kind: "answer" | "excerpts" | "naming";
  model?: string;
  cites: string[];
  reason?: string;
  /** Why no model answered, by kind: `missing`, `auth`, `exhausted`, `cancelled` or `other`. */
  errorKind?: string;
  /** Which route did not answer, in plain words, when none did. */
  route?: string;
  /** What "Copy context for my agent" hands over: the question, then where to read the call. */
  handoff?: string;
}

export interface Transport {
  readonly kind: "window" | "browser";
  request<T = unknown>(method: Method, path: string, body?: unknown): Promise<Reply<T>>;
  /** Opens one stream of a call from `after` (the last `seq` applied). */
  follow(call: string, after: number, sink: FollowSink): { close(): void };
  ask(call: string, question: string, sink: AskSink): { cancel(): void };
  /** A part's audio, for playing a line. */
  audio(call: string, part: number): Promise<Blob>;
  /**
   * The app's status now, and again after every call starts, ends, pauses or is shared.
   * `connection`, where the surface can tell, says when the stream opens and when it is lost.
   */
  watchStatus(
    fn: (status: AppStatus) => void,
    connection?: (state: "open" | "lost") => void,
  ): { close(): void };
  /** Opens the system's privacy pane for a grant; false when this surface cannot. */
  openSettingsPane(pane: SettingsPane): Promise<boolean>;
  /** Opens an external https:// URL in the OS browser on desktop; absent in browser mode. */
  openExternal?(url: string): Promise<boolean>;
  /**
   * The dictation helper's own key names while the page records a dictation key
   * (docs/ux/DICTATION.md DC-U3): the webview never sees Fn or Globe on macOS, the helper does.
   * The helper streams every key; the recorder takes only `Fn` and `Globe` from here. Absent where
   * the page cannot hear the helper (a browser). `hearing` resolves false when no helper hears
   * keys now: dictation off, or its key tap dead without Accessibility (DC-N2).
   */
  dictationKeys?(fn: (name: string) => void): { close(): void; hearing?: Promise<boolean> };
  /**
   * The dictation mic's level in dBFS (-60 to 0) while dictation's setup shows its meter
   * (DC-N3), proving audio arrives, and while the Dictation page shows the microphone picker
   * (DC-U4). Absent where the page cannot hear the helper (a browser).
   */
  dictationLevels?(fn: (db: number) => void): { close(): void };
}

/** The privacy panes the page may open: the call's two grants and dictation's Accessibility. */
export type SettingsPane = "microphone" | "system-audio" | "accessibility" | "config";

/** The question the shell asks in the window before a quit stops a recording (DK-M3). */
export interface QuitQuestion {
  id: number;
  message: string;
  detail: string;
  /** The label of the button that quits; Cancel is the other, and the default. */
  confirm: string;
}

/** The quit question (DK-M3), asked in the window; Cancel is the default. */
export const QUIT_QUESTION: Omit<QuitQuestion, "id"> = {
  message: "A call is recording. Stop it and quit?",
  detail: "Everything recorded so far is kept.",
  confirm: "Stop and quit",
};

/** The parts of `GET /status` the window reads. */
export interface AppStatus {
  app: {
    version: string;
    headless: boolean;
    /** The host's OS (`darwin`, `win32`, `linux`); absent from an older app. */
    platform?: string;
    /** The global hotkey that starts and stops a call; null where no shell registers one. */
    hotkey?: string | null;
    /** Why no global hotkey can work on this desktop at all (`wayland`), or null. */
    hotkeyBlocked?: "wayland" | null;
  };
  live: {
    call: string;
    title: string;
    workspace: string;
    state: string;
    /** The call's last event when this was read; absent from an older app. */
    seq?: number;
    muted: boolean;
    lag: number;
    /** The live model the call runs (`asr.live`); null before its audio reaches the recognizer, absent from an older app. */
    setup?: string | null;
    engine?: string | null;
    /** The call's second pass (`asr.review.*`), or null for none; absent from an older app. */
    review?: { model: string; everySeconds: number } | null;
    /** The live model's and the second pass's names, as the button says them; absent from an older app. */
    name?: string;
    reviewName?: string;
    /** The agents following the call's questions (`akou events -f --type ask`); absent from an older app. */
    listening?: string[];
    /** Epoch ms the call's first part started, or null before one; absent from an older app. */
    startedAt?: number | null;
    /** The capture sides that record nothing now (`lostChannels`); absent from an older app. */
    lost?: ("mic" | "call")[];
  } | null;
  last: { call: string; title: string; state: string; endedAt: number | null } | null;
  /** Every final pass running now, with how far it is; absent from an older app. */
  finals?: {
    call: string;
    done_s: number;
    total_s: number;
    model: string;
    step?: "starting" | "speakers" | "decoding" | null;
    waiting?: string | null;
  }[];
  asr: { state: string; reason?: string; model?: string };
  /** The speech models on disk (`GET /models`); absent from an older app. */
  models?: ModelsInfo;
  provider: { state: string; id: string; harness?: string; detail?: string; reason?: string };
  share: { active: boolean; shares?: ShareInfo[] };
}

export interface ModelsInfo {
  state: "missing" | "downloading" | "ready" | "failed";
  dir: string;
  bytes: number;
  total: number;
  file?: string;
  error?: string;
  /** The machine's memory, GB. An older app does not say. */
  memoryGb?: number;
  /** It is a limit set on akou, not the memory fitted. */
  memoryLimited?: boolean;
}

export interface ShareInfo {
  id: string;
  call: string;
  url: string;
  viewers: number;
  bind: string;
  expiresAt: number | null;
  warning?: string;
}

/**
 * The ElectroBun RPC schema, in the shape `RPCSchema` expects: `bun` requests run in the main
 * process and are called by the page; `webview` messages are pushed by the main process.
 */
export interface AkouRpc {
  bun: {
    requests: {
      api: { params: { method: Method; path: string; body?: unknown }; response: Reply };
      follow: {
        params: { stream: string; call: string; after: number };
        response: { ok: boolean };
      };
      unfollow: { params: { stream: string }; response: { ok: boolean } };
      /** The page took a `partial`: the main side may send the next. */
      seen: { params: { stream: string }; response: { ok: boolean } };
      ask: {
        params: { stream: string; call: string; question: string };
        response: { ok: boolean };
      };
      cancelAsk: { params: { stream: string }; response: { ok: boolean } };
      audio: { params: { call: string; part: number }; response: { type: string; base64: string } };
      status: { params: Record<string, never>; response: AppStatus };
      openSettingsPane: { params: { pane: SettingsPane }; response: boolean };
      openExternal: { params: { url: string }; response: boolean };
      /** The page's answer to `askQuit`: true for the confirm button, false for Cancel. */
      answerQuit: { params: { id: number; go: boolean }; response: boolean };
      /**
       * The dictation key recorder opened (`on: true`) or closed: the main side sends the helper
       * `record_keys` and forwards its `key` messages as `dictationKey` (DC-U3).
       */
      recordDictationKeys: { params: { on: boolean }; response: boolean };
      /**
       * Dictation's setup shows its mic meter (`on: true`) or left it: the main side forwards the
       * helper's `level` lines as `dictationLevel` (DC-N3).
       */
      watchDictationMic: { params: { on: boolean }; response: boolean };
      /**
       * The page's viewport in CSS pixels (TRAPS "A webview left at its old size"): the main side
       * compares it with the window's content and re-fits the webview when they differ.
       */
      viewport: { params: { width: number; height: number; dpr: number }; response: boolean };
    };
    messages: Record<string, never>;
  };
  webview: {
    requests: Record<string, never>;
    messages: {
      followed: {
        stream: string;
        /** `events`: the backlog, several log events in one message. */
        kind: "open" | "event" | "events" | "partial" | "level" | "read" | "alive" | "closed";
        data?: unknown;
      };
      asked: {
        stream: string;
        kind: "excerpts" | "routed" | "token" | "answer" | "error";
        data: unknown;
      };
      status: AppStatus;
      /**
       * The tray, the hotkey or `akou open` asks the page to show a call; with `ask`, the tray's
       * Ask about this call, which focuses the ask box too.
       */
      showCall: { call?: string; ask?: boolean };
      /** The application menu's Settings… asks the page to open its settings. */
      showSettings: Record<string, never>;
      /** Quit during a recording (DK-M3): a question with Cancel the default; answered by `answerQuit`. */
      askQuit: QuitQuestion;
      /** A key the dictation helper saw while the recorder is open (`Fn`). */
      dictationKey: { name: string };
      /** The dictation mic's level while the setup's meter shows, in dBFS. */
      dictationLevel: { db: number };
      /** The window moved, resized or took the focus: the page answers with `viewport`. */
      measure: Record<string, never>;
    };
  };
}
