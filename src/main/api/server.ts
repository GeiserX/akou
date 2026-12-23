/**
 * The local HTTP API (docs/DESIGN.md sections 6.2 and 6.3): `http://127.0.0.1:<port>/v1`, bound to
 * IPv4 loopback only, every request through the guard before any route, no CORS header ever.
 *
 * The CLI and the MCP server are thin clients of it; the window never uses it (it talks to the main
 * process over ElectroBun's typed RPC). The routes live in `routes/*.ts` and see the app only
 * through `ApiApp`, so they can be driven by the real app or by a test double.
 */

import type { EventDraft, LogEvent } from "../../core/log/events.ts";
import type { AcceleratorState } from "../asr/accelerator.ts";
import type { ModelsStatus } from "../asr/models.ts";
import type { CallController } from "../call/call.ts";
import type { CallManager, StartAnswer, StartRequest } from "../call/manager.ts";
import type { Outcome, Refusal } from "../call/state.ts";
import type { HookStage, LoadedConfig, SettingKey, SettingValue } from "../config/schema.ts";
import type { ExportResult } from "../handoff/export.ts";
import type { HookReport } from "../handoff/hooks.ts";
import type { ImportResult } from "../import/hark-viewer.ts";
import type { Provider } from "../llm/provider.ts";
import type { Preset } from "../notes/presets.ts";
import type { Template } from "../notes/templates.ts";
import type { SessionStore } from "../query/ask.ts";
import type { CallQuery } from "../query/context.ts";
import type { ShareHandle, ShareStatus } from "../share/transport.ts";
import { type GuardRoute, type Identity, UNKNOWN_ROUTE } from "./access.ts";
import { guard as defaultGuard, type Guard, MAX_BODY_BYTES } from "./guard.ts";
import {
  authorOf,
  DRAIN_BODY_BYTES,
  drainBody,
  errorResponse,
  HttpError,
  isMultipart,
  json,
  MAX_FRAME_BYTES,
  type Mode,
  Router,
  type SocketHandler,
} from "./http.ts";
import type { KeyStore } from "./keys.ts";
import { type Cidr, isLoopback, sourceAddress } from "./net.ts";
import { answerRoutes } from "./routes/answers.ts";
import { bazarrRoutes } from "./routes/bazarr.ts";
import { callRoutes } from "./routes/calls.ts";
import { cloudRoutes } from "./routes/cloud.ts";
import { deviceRoutes } from "./routes/devices.ts";
import { dictationRoutes } from "./routes/dictation.ts";
import { fixRoutes } from "./routes/fix.ts";
import { followRoutes } from "./routes/follow.ts";
import { handoffRoutes } from "./routes/handoff.ts";
import { jobRoutes } from "./routes/jobs.ts";
import { keyRoutes } from "./routes/keys.ts";
import { liveRoutes } from "./routes/live.ts";
import { modelRoutes } from "./routes/models.ts";
import { notesRoutes } from "./routes/notes.ts";
import { openaiRoutes } from "./routes/openai.ts";
import { openapiRoutes } from "./routes/openapi.ts";
import { postCallRoutes } from "./routes/post-call.ts";
import { queryRoutes } from "./routes/query.ts";
import { rootRoutes, serverRoutes } from "./routes/server.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { vocabRoutes } from "./routes/vocab.ts";
import { voiceRoutes } from "./routes/voices.ts";
import { workspaceRoutes } from "./routes/workspaces.ts";

export const API_PREFIX = "/v1";
export const DEFAULT_PORT = 8476;
/** `server.max_upload_mb`'s default, in bytes. */
export const DEFAULT_MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

/** Levels of the live call, dBFS, from the last packets. */
export interface Levels {
  mic: number;
  call: number;
  at: number;
}

/** What the routes need of the app. `index.ts` implements it. */
export interface ApiApp {
  readonly version: string;
  readonly manager: CallManager;
  readonly configDir: string;
  /**
   * Which akou this is: `server` in server mode (`server.enabled`), else `app`; the served OpenAPI
   * file lists this mode's routes. Default `app`.
   */
  mode?(): Mode;
  now(): number;
  status(): Promise<Record<string, unknown>>;
  /** The provider the settings name (a fake in tests). */
  provider(): Provider;
  /** How long one provider answer may take. */
  providerTimeoutMs(): number;
  /** Kept harness sessions for follow-up questions, when `provider.harnessResume` is on. */
  askSessions?(): SessionStore | undefined;
  /** The shipped templates, replaced or added to by the user's folder. */
  templates(): Template[];
  /** The shipped ask presets, replaced or added to by the user's folder, read on every call. */
  presets(): Preset[];
  /** The speech models on disk, or the download in progress (`GET /models`). */
  models(): ModelsStatus;
  /** The GPU llama-server runs on (`asr.accelerator`), or null before the start detected it. */
  accelerator?(): AcceleratorState | null;
  /** What a job that names no model runs here, and why (SV-R2). */
  autoChoice?(): { model: string; preset: string; reason: string };
  /** The Wyoming listener's port (SV-C2), or null while `server.wyoming` is off. */
  wyomingPort?(): number | null;
  /** Whether a job on a preset can run now; undefined leaves it to the models' state. */
  presetAvailable?(name: string): boolean | undefined;
  /** The recognizers `GET /v1/server` lists: where each runs and whether its files are there. */
  engines?(): { id: string; provider: string; installed: boolean }[];
  /** Starts the one download of the missing models and answers at once (`POST /models/pull`). */
  pullModels(): ModelsStatus;
  /** Every catalog model with its state, scores and last use (SV-M6); both modes. */
  modelRows?(): import("../server/model-store.ts").ModelView[];
  /** The live setups for `GET /models`: each with its bars and models, and which one runs. Null in server mode. */
  liveModels?(): import("../asr/live-setups.ts").LiveView | null;
  /**
   * The final pass's model for `GET /models`: `asr.final.model`, the catalog id the setting names
   * (null for `auto`), and the id the next pass runs. Null in server mode.
   */
  finalModel?(): { setting: string; named: string | null; next: string | null } | null;
  /** Fetches one catalog model on purpose. Throws `ModelRefused`. */
  pullModel?(id: string): import("../server/model-store.ts").ModelView;
  /** Deletes one model under the sweep's rules. Throws `ModelRefused`. */
  deleteModel?(id: string, by: string): { id: string; deleted: true; bytes: number };
  /** Stops one model's download; false when it is not downloading. */
  cancelModel?(id: string, by: string): boolean;
  /**
   * Review before a read: with a second pass on for the live call, reviews its closed lines first
   * (bounded) and answers how many are still not reviewed; null otherwise.
   */
  settleReview?(callId: string): Promise<{ unreviewed: number } | null>;
  /** Copies the catalog's model files from a folder here (`POST /models/import`). */
  importModels?(dir: string): Promise<{ copied: string[]; missing: string[] }>;
  /** `POST /calls`: reads the workspace's vocabulary, then starts the call. */
  start(req: StartRequest): Promise<Outcome<StartAnswer>>;
  /** The controller of a known call id (loaded from disk if needed). Throws 404 otherwise. */
  call(id: string): Promise<CallController>;
  /** The query engine over a call's view, kept per call so its index updates incrementally. */
  query(id: string): Promise<CallQuery>;
  /**
   * Appends an event through the call's one writer, reopening a finished call's log for it. A
   * function draft is built from the call's view at the moment of the append, with nothing in
   * between, so ids and revisions computed from the view cannot race another write.
   */
  write(id: string, draft: EventDraft | ((c: CallController) => EventDraft)): Promise<LogEvent>;
  /** Raw events after `after`, from the log on disk. */
  events(id: string, after: number): Promise<LogEvent[]>;
  /** Every event appended to a call from now on. Returns the unsubscribe function. */
  subscribe(id: string, fn: (e: LogEvent) => void): () => void;
  /**
   * Which agents are following each call's questions (`listeners.ts`): the events long poll
   * updates it, the ask box reads it. Absent: no agent is ever listening.
   */
  readonly listeners?: import("../query/listeners.ts").Listeners;
  levels(id: string): Levels | null;
  config(): LoadedConfig;
  /** Once the keys of the macOS Keychain are in `config()`; absent, they always are. */
  keysRead?(): Promise<void>;
  /**
   * The voices Host, for the voices routes: its edits of `voices.yaml` keep their order against
   * the teaching in flight [VO-12]. Null in server mode, which keeps no voices. Absent: the same as
   * null.
   */
  voiceHost?(): import("../voices/host.ts").VoiceHost | null;
  /** What the API key is saved in instead of the config file: the Keychain, or null for the file. */
  secretStore?(): "keychain" | null;
  /** The capture helper's device query (`GET /devices`, `GET /apps`). Throws `DevicesRefused`. */
  devices?(): Promise<import("../capture/devices.ts").CaptureDevices>;
  /** Writes `config.json` and applies it; the running parts pick up what they can. */
  /**
   * Writes the config file. A key the API cannot write keeps its value on disk, except those in
   * `keep`: window-only keys the desktop window set in this request. `cleared`: the keys this
   * request empties.
   */
  saveConfig(
    /** The file to write, or a change made from the file as the previous save left it. */
    file:
      | Partial<Record<SettingKey, SettingValue>>
      | ((
          current: Partial<Record<SettingKey, SettingValue>>,
        ) => Partial<Record<SettingKey, SettingValue>>),
    o?: { keep?: readonly SettingKey[]; cleared?: readonly string[] },
  ): Promise<LoadedConfig>;
  /** Vocabulary files changed on disk: forget what was read. */
  vocabChanged(): void;
  /**
   * Whether the engine transcribing this call now can be given a word list: a live call's setup
   * (Qwen's in-call rewrite, or Parakeet decoding with beam search), or for an ended call the final
   * pass's recognizer (Parakeet with beam search). Absent: it cannot.
   */
  takesWords?(id: string): boolean;
  /** Runs the final pass for an ended call; `model` (`qwen`, `parakeet`) for this run only. */
  finalize(
    id: string,
    opts: { force?: boolean; model?: string },
  ): Promise<Outcome<{ call: string; started: boolean; model?: string }>>;
  /** How far a running final pass is, or null when none runs for the call. Absent: never known. */
  finalProgress?(id: string): {
    done_s: number;
    total_s: number;
    model: string;
    /** `starting`, `speakers` or `decoding`; null before the pass's first word. */
    step: string | null;
    /** The call whose Qwen pass this one waits for, or null. */
    waiting: string | null;
  } | null;
  /** `POST /calls/{id}/export`: the export folder, or the folder `to` names. */
  exportCall(id: string, o: { to?: string }): Promise<Outcome<ExportResult>>;
  /** `PATCH /calls/{id} {workspace}`: the folder moves, then a `call.moved` (PG-A4). */
  moveCall(
    id: string,
    workspace: string,
    by: string,
  ): Promise<Outcome<{ workspace: string; seq: number | null }>>;
  /** `DELETE /calls/{id}`: the call's folder goes to the trash, kept 30 days (PG-A4). */
  trashCall(id: string): Promise<Outcome<{ dir: string }>>;
  /** `POST /calls/{id}/restore`: a trashed call back where it was, unchanged (PG-A4). */
  restoreCall(id: string): Promise<Outcome<{ dir: string; workspace: string }>>;
  /** `POST /calls/{id}/hooks`: the hooks of the stages named (default: every stage reached). */
  runHooks(id: string, stages?: readonly HookStage[]): Promise<Outcome<{ runs: HookReport[] }>>;
  /** `POST /import/hark-viewer`: predecessor call folders into calls. */
  importHarkViewer(
    dirs: readonly string[],
    o: { workspace?: string },
  ): Promise<{ imported: ImportResult[]; skipped: { source: string; reason: string }[] }>;
  /** Active share links (DESIGN 8.3). */
  shares(): ShareStatus[];
  startShare(
    call: string,
    o: { bind?: string; notes?: boolean; expires?: string; by?: string },
  ): Promise<ShareStatus>;
  stopShare(call?: string): Promise<ShareHandle[]>;
  /**
   * `POST /window`: shows the window on a call, or, with no window (headless), answers the address
   * of the window in a browser with a one-time code.
   */
  openWindow(call?: string): Promise<{ shown: true } | { url: string }>;
  /** The clean shutdown, after the answer is sent. */
  quit(): void;
  /** The same, unless a call other than `live` records or is about to: then the refusal, and no quit. */
  quitUnlessLive(live: string): Promise<Refusal | null>;
  /** The API keys of server mode (SV-K2); none in app mode. */
  keys?(): KeyStore | null;
  /**
   * The recognizer's state, for `/healthz` and `GET /v1/server`: the model files can be on disk
   * while it is still loading them, or after it failed to. Absent: ready once the files are.
   */
  recognizer?(): "loading" | "ready" | "unavailable";
  /** Why this server has no speech engine (#436), or null when it has one. */
  noEngine?(): string | null;
  /**
   * The live recognizer tried to load its model (`RECOGNIZER`) and failed, so a job on that model
   * would fail the same way; false while it waits for the files, loads, or runs. Absent: false.
   */
  recognizerFailed?(): boolean;
  /** Jobs waiting or running, for `/healthz`. */
  queueDepth?(): number;
  /** The bytes free on the volume that holds `dir`: an upload keeps a floor of it (507). */
  freeBytes?(dir: string): number;
  /**
   * The file jobs (docs/ux/SERVER.md section 5), in both modes: in app mode the one token owns
   * every job, as the key id `app`.
   */
  jobs?(): import("../server/jobs.ts").JobService | null;
  /** Dictation (docs/ux/DICTATION.md); app mode only. */
  dictation?(): import("../dictation/service.ts").DictationService | null;
  /** Why the cloud engine cannot run now, or null when it can. */
  cloudRefusal?(): string | null;
  /** The cloud engine's standing, with no audio sent (`GET /v1/cloud`). */
  cloudStatus?(): Promise<import("../asr/cloud.ts").CloudStatus>;
  /** One second of quiet through the cloud engine (`POST /v1/cloud/test`). */
  cloudTest?(): Promise<import("../asr/cloud.ts").CloudTest>;
  /** The live door, `GET /v1/live` (server mode); null with no recognizer. */
  live?(): import("../server/live.ts").LiveService | null;
}

export interface ServerOptions {
  app: ApiApp;
  /** 0 picks a free port. */
  port: number;
  /** The address to listen on: 127.0.0.1 unless server mode binds `api.bind` (SV-P5). */
  hostname?: string;
  /** The largest body an upload route takes (`server.max_upload_mb`). */
  maxUploadBytes?: number;
  /** `server.trusted_proxies`: the peers whose `X-Forwarded-For` names the source. */
  trustedProxies?: readonly Cidr[];
  /**
   * Every request that is not the API (`/v1/…`, `/healthz`): the web UI in server mode (SV-U1).
   * Absent: 404.
   */
  page?(req: Request, srv: { timeout(req: Request, seconds: number): void }): Promise<Response>;
  /**
   * The token as of this request (it follows `akou token rotate`). Absent on the app's network
   * listener, whose guard takes keys only: no token is compared there, and an empty one matches
   * no bearer, since a bearer is never empty.
   */
  token?: () => string;
  /**
   * The guard. Only the security tests pass another one (`openGuard`, their positive control);
   * no setting, variable or argument reaches this.
   */
  guard?: Guard;
  /**
   * The route table. Only tests pass another one: `buildRouter()` with routes added, to show that
   * a route added to the table reaches the served OpenAPI file and the guard (and the SV-D3 upload
   * stub); no setting, variable or argument reaches this.
   */
  router?: Router<ApiApp>;
  onError?(err: unknown, req: Request): void;
}

export interface ApiServer {
  readonly port: number;
  readonly url: string;
  /** The address the listener is bound to, as the server reports it. */
  readonly hostname: string;
  routes(): { method: string; path: string; meta: import("./access.ts").RouteMeta }[];
  stop(): Promise<void>;
}

/**
 * The route table. With a mode, the routes that akou serves: the job routes in both modes, so the
 * desktop app takes a file job with its one token (SV-J1, `akou transcribe`); the key routes and
 * the compatible ones (OpenAI, Bazarr) in server mode only, so the desktop app answers 404 for
 * them. With none, every route, for the OpenAPI file (`scripts/openapi.ts`), which marks each
 * with its modes.
 */
export function buildRouter(mode?: Mode): Router<ApiApp> {
  const r = new Router<ApiApp>();
  settingsRoutes(r);
  modelRoutes(r);
  callRoutes(r);
  deviceRoutes(r);
  workspaceRoutes(r);
  followRoutes(r);
  queryRoutes(r);
  answerRoutes(r);
  notesRoutes(r);
  voiceRoutes(r);
  vocabRoutes(r);
  fixRoutes(r);
  dictationRoutes(r);
  cloudRoutes(r);
  postCallRoutes(r);
  handoffRoutes(r);
  serverRoutes(r);
  jobRoutes(r);
  if (mode !== "app") {
    keyRoutes(r);
    openaiRoutes(r);
    liveRoutes(r);
    bazarrRoutes(r);
  }
  openapiRoutes(r);
  return r;
}

/** The routes outside `/v1`: `/healthz` (SV-P4). Not in the OpenAPI file, which describes `/v1`. */
export function buildRootRouter(): Router<ApiApp> {
  const r = new Router<ApiApp>();
  rootRoutes(r);
  return r;
}

/**
 * Runs one request that is already past the guard through the routes: the HTTP server does this
 * for every request, and the window's bridge does it in process for the user's own window, with
 * `by: "user"`.
 */
export async function routeRequest(
  router: Router<ApiApp>,
  app: ApiApp,
  req: Request,
  o: {
    by: string;
    timeout?: (seconds: number) => void;
    /** Upgrades the request to a WebSocket; absent in process. */
    upgrade?: (socket: SocketHandler) => boolean;
    onError?(err: unknown, req: Request): void;
    /** Who is calling (the guard's answer); absent in process, which is the user. */
    identity?: Identity | null;
    /** The request came from the window's page in a browser, not the desktop window. */
    browser?: boolean;
    source?: string;
    /** The routes outside `/v1`; the HTTP server passes them, the window's bridge does not. */
    root?: Router<ApiApp>;
  },
): Promise<Response> {
  const url = new URL(req.url);
  const inV1 = url.pathname.startsWith(`${API_PREFIX}/`);
  if (!inV1 && !o.root) {
    return json(404, { error: "not_found", message: "the API is under /v1" });
  }
  const m = inV1
    ? router.match(req.method, url.pathname.slice(API_PREFIX.length))
    : (o.root as Router<ApiApp>).match(req.method, url.pathname);
  if ("status" in m) {
    return m.status === 405
      ? json(405, { error: "method_not_allowed", message: `${req.method} is not allowed here` })
      : json(404, { error: "not_found", message: `no route ${url.pathname}` });
  }
  try {
    // Calls are known once recovery has indexed the root; a route that names a call waits for it.
    if (/^\/v1\/(calls|workspaces|window|share)(\/|$)/.test(url.pathname)) await app.manager.init();
    return await m.handler({
      req,
      url,
      params: m.params,
      app,
      by: o.by,
      timeout: o.timeout,
      upgrade: o.upgrade,
      identity: o.identity,
      browser: o.browser,
      source: o.source,
    });
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err);
    o.onError?.(err, req);
    return json(500, { error: "internal", message: (err as Error).message ?? String(err) });
  }
}

/** The address a client on this machine uses: loopback for a loopback or wildcard bind. */
function reachable(bind: string | undefined): string {
  if (bind === undefined || bind === "0.0.0.0" || bind === "::" || isLoopback(bind)) {
    return "127.0.0.1";
  }
  return bind.includes(":") ? `[${bind}]` : bind;
}

/**
 * What the guard checks a request against: the route it names, from the route table (its
 * `RouteDoc` holds its access, and its body spec says whether it takes an upload), or
 * `UNKNOWN_ROUTE` when none matches: any key, so a request with none is 401 before any 404.
 */
export function routeMeta(found: ReturnType<Router<ApiApp>["match"]>): GuardRoute {
  if (!("doc" in found)) return UNKNOWN_ROUTE;
  const body = found.doc.body;
  return { access: found.doc.access, upload: body !== undefined && isMultipart(body) };
}

export function startApiServer(o: ServerOptions): ApiServer {
  const router = o.router ?? buildRouter(o.app.mode?.() ?? "app");
  const root = buildRootRouter();
  const check = o.guard ?? defaultGuard;
  const maxUploadBytes = o.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const trusted = o.trustedProxies ?? [];
  const server = Bun.serve<SocketHandler>({
    // IPv4 loopback by address, so no name is resolved at bind (DESIGN 6.3 rule 1); server mode
    // binds `api.bind`, which startApp has checked against `server.behind_proxy` (SV-P5).
    hostname: o.hostname ?? "127.0.0.1",
    port: o.port,
    // The 64 KB limit is the guard's and `readBody`'s, so an oversized body is refused with an
    // answer the client can read (see `DRAIN_BODY_BYTES`); Bun only refuses past the drain cap.
    // Bun has one limit for the whole server, so it is raised to the upload cap, and the guard
    // holds every route that is not an upload to 64 KB (SV-D3).
    maxRequestBodySize: Math.max(DRAIN_BODY_BYTES, maxUploadBytes + MAX_BODY_BYTES),
    // Long polls wait up to 30 s; streams send a keep-alive every 15 s.
    idleTimeout: 60,
    // The live door's sockets (`GET /v1/live`): each is handed to the session its route made. A
    // frame past the limit closes the socket (1009); a quiet socket is pinged, and closed after
    // two minutes without an answer.
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      idleTimeout: 120,
      open: (ws) => ws.data.opened(ws),
      message: (ws, data) =>
        ws.data.message(typeof data === "string" ? data : new Uint8Array(data)),
      close: (ws) => ws.data.closed(),
    },
    fetch: async (req, srv) => {
      const url = new URL(req.url);
      const inV1 = url.pathname.startsWith(`${API_PREFIX}/`);
      if (!inV1 && o.page && url.pathname !== "/healthz") {
        const res = await o.page(req, srv);
        if (!req.bodyUsed && req.body) await drainBody(req.body.getReader());
        return res;
      }
      const found = inV1
        ? router.match(req.method, url.pathname.slice(API_PREFIX.length))
        : root.match(req.method, url.pathname);
      // An unknown path needs a key: without one, 401 before any 404 (`UNKNOWN_ROUTE`).
      const route = routeMeta(found);
      const peer = srv.requestIP(req)?.address ?? "";
      const source = sourceAddress(peer, req.headers.get("x-forwarded-for"), trusted);
      const g = check(req, {
        port: srv.port as number,
        token: o.token?.() ?? "",
        route,
        maxUploadBytes,
        source,
      });
      // A route that upgrades the request (`GET /v1/live`) answers nothing itself: Bun does.
      let upgraded = false;
      const res =
        "refused" in g
          ? g.refused
          : await routeRequest(router, o.app, req, {
              by: authorOf(req, g.identity),
              timeout: (seconds) => srv.timeout(req, seconds),
              upgrade: (socket) => {
                upgraded = srv.upgrade(req, { data: socket });
                return upgraded;
              },
              onError: o.onError,
              identity: g.identity,
              source,
              root,
            });
      if (upgraded) return undefined;
      // An answer never closes the socket on unread bytes: the client would get a reset, not it.
      if (!req.bodyUsed && req.body) await drainBody(req.body.getReader());
      return res;
    },
  });
  const port = server.port as number;
  return {
    port,
    url: `http://${reachable(o.hostname)}:${port}${API_PREFIX}`,
    hostname: server.hostname ?? "",
    routes: () => [
      ...router.list().map((r) => ({ ...r, path: `${API_PREFIX}${r.path}` })),
      ...root.list(),
    ],
    stop: async () => {
      await server.stop(true);
    },
  };
}
