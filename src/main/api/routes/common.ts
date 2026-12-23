/**
 * Resolving `{id}` on every route (docs/DESIGN.md section 6.2, TRAPS T3.14): a call ULID or `live`
 * everywhere; `last` only on GET routes, on the questions `context` and `ask` (reads, not changes)
 * and on the post-call actions `restart`, `finalize`, `export`, `enhance` and a rename, so a
 * control or a write can never land on a finished call by accident.
 */

import type { CallController } from "../../call/call.ts";
import {
  type Availability,
  type Provider,
  ProviderError,
  providerReady,
} from "../../llm/provider.ts";
import type { RouteErrors } from "../errors.ts";
import { HttpError, type RouteContext, throwOutcome } from "../http.ts";
import type { ApiApp } from "../server.ts";

export interface ResolveOptions {
  /** `last` is accepted (GET routes, the questions and the post-call actions). */
  allowLast?: boolean;
}

export function resolveRef(app: ApiApp, ref: string, opts: ResolveOptions = {}): string {
  if (ref === "last" && !opts.allowLast) {
    throw new HttpError(
      400,
      "last_refused",
      "`last` is accepted only on GET routes, context, ask, restart, finalize, export and enhance; name the call or use `live`",
    );
  }
  const r = app.manager.resolve(ref, { control: !opts.allowLast });
  if (!r.ok) throwOutcome(r);
  return r.id;
}

/** The call a route is about, from `:id`. GET routes accept `last`. */
export async function callOf(
  c: RouteContext<ApiApp>,
  opts: ResolveOptions = {},
): Promise<CallController> {
  const allowLast = opts.allowLast ?? (c.req.method === "GET" || c.req.method === "HEAD");
  const id = resolveRef(c.app, c.params.id as string, { allowLast });
  return c.app.call(id);
}

export function callId(c: RouteContext<ApiApp>, opts: ResolveOptions = {}): string {
  const allowLast = opts.allowLast ?? (c.req.method === "GET" || c.req.method === "HEAD");
  return resolveRef(c.app, c.params.id as string, { allowLast });
}

/** Whether the provider can run now, as far as the request's cancel and the deadline let it say. */
export async function readyFor(c: RouteContext<ApiApp>, p: Provider): Promise<Availability> {
  try {
    return await providerReady(p, { signal: c.req.signal, timeoutMs: c.app.providerTimeoutMs() });
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "cancelled")
      throw new HttpError(499, "cancelled", "the request was cancelled");
    throw err;
  }
}

/** Next id for an item kind (`n0012`): the seq the event will get, so ids never collide. */
export function nextItemId(prefix: string, lastSeq: number): string {
  return `${prefix}${String(lastSeq + 1).padStart(4, "0")}`;
}

/** The `{id}` of a call route, as the OpenAPI file describes it. */
export const CALL_ID =
  "The call: its id, or `live`. GET routes, the questions and the post-call actions also take `last`.";

/** What resolving `{id}` refuses where `last` is accepted (`resolveRef`, `app.call`). */
export const CALL_REF_ERRORS: RouteErrors = { 404: ["no_calls", "no_live_call", "not_found"] };

/** What resolving `{id}` refuses where `last` is not accepted. */
export const LIVE_REF_ERRORS: RouteErrors = {
  400: ["last_refused"],
  404: ["no_live_call", "not_found"],
};

/** What writing an event to a call's log refuses (`app.write`), beyond finding the call. */
export const WRITE_ERRORS: RouteErrors = { 400: ["refused"], 409: ["locked", "log_closed"] };
