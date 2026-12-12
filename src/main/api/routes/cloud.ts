/**
 * The cloud engine's doors, for the Settings card and a script:
 *
 * - `GET /cloud`: its standing, with no audio sent: the route, who gets the audio, and on the
 *   Codex route whether Codex is installed and signed in.
 * - `POST /cloud/test`: one second of quiet sent as a real request, so a wrong key, a model the
 *   account cannot use or a signed-out Codex shows before a job or a dictation meets it.
 */

import { HttpError, json, type RouteContext, type Router } from "../http.ts";
import type { ApiApp } from "../server.ts";

function cloud(c: RouteContext<ApiApp>): Required<Pick<ApiApp, "cloudStatus" | "cloudTest">> {
  const { cloudStatus, cloudTest } = c.app;
  if (!cloudStatus || !cloudTest) throw new HttpError(404, "not_found", "no cloud engine here");
  return { cloudStatus: cloudStatus.bind(c.app), cloudTest: cloudTest.bind(c.app) };
}

export function cloudRoutes(r: Router<ApiApp>): void {
  r.add(
    "GET",
    "/cloud",
    {
      id: "cloud.status",
      doc: "The cloud engine's standing (`asr.cloud.*`), with no audio sent: `route` (`codex` or `api`), `refusal` (why a job or a dictation naming it is refused now, or null), `sends_to` (`OpenAI` on the Codex route, the URL's host on the API route) and, on the Codex route in the desktop app, `codex`: whether Codex is `installed` and `signed_in`, and the `account` kind. Codex is started and asked for its account, then stopped. The key is never in it.",
      access: "admin",
      modes: ["app", "server"],
      ok: 200,
      errors: { 404: ["not_found"] },
    },
    async (c) => {
      const t = cloud(c);
      // Discovery and two Codex requests can outlast the idle timer; their own budgets bound it.
      c.timeout?.(0);
      return json(200, await t.cloudStatus());
    },
  );
  r.add(
    "POST",
    "/cloud/test",
    {
      id: "cloud.test",
      doc: "The cloud engine's Test: one second of quiet sent as a job sends it, on the route the settings name, with no fallback. Answers `ok`, the round trip `ms`, the `error` and one `summary` line. A cloud that refuses is a result with `ok: false`, not an error; the key is never in it. It is a real request: on the Codex route it counts against the plan's usage, on the API route it is billed.",
      access: "admin",
      modes: ["app", "server"],
      ok: 200,
      errors: { 404: ["not_found"] },
    },
    async (c) => {
      const t = cloud(c);
      c.timeout?.(0);
      return json(200, await t.cloudTest());
    },
  );
}
