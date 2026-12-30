/**
 * `akou doctor` (docs/DESIGN.md sections 5.3, 6.1 and 6.3): one pass over what a working akou
 * needs, each line `ok`, `warn` or `fail` with what to do. It never launches the app and never
 * opens an audio device.
 *
 * - settings: every refused key in `config.json`;
 * - token: present, mode 0600 or on Windows an ACL for the user alone (created if missing, replaced
 *   if loose);
 * - api: the app answers, and refuses a request that looks like a browser (403) and one without the
 *   token (401), which is the security self-test; with `AKOU_URL` set, the server there answers
 *   `GET /v1/server` instead, since that is what the CLI talks to;
 * - models: every file `asr.diarizer` needs present, the right size, and its pinned SHA-256;
 * - helper: the capture helper program can be found. The running app's answer (`GET /status`) wins,
 *   because it spawns the helper and resolves it from inside its bundle; the standalone CLI has no
 *   helper beside it, so with no app running and none found it only warns;
 * - diarizer: with `asr.diarizer` nemotron, the `akou-diarize` helper can be found by the same
 *   rule (configured, else bundled, else PATH), the running app's answer winning the same way;
 * - harness: `claude` or `codex` found, first on PATH, then through the login shell the way the
 *   app looks for them;
 * - grants: the microphone, system-audio and (macOS) Accessibility grants, each with its state
 *   (`grants.ts`). With `--grant`, on a terminal, the first missing or unreadable one is asked
 *   for, or its settings pane is opened, and the rest wait for another run; `--grant NAME` asks
 *   for that one, which is how the later panes are reached on macOS, where this process can read
 *   no grant (CLI-38); without a terminal nothing is asked. With the app running, the microphone
 *   and Accessibility grants its dictation helper reports (`GET /v1/dictation`) replace `unknown`
 *   (T4.36): the helper is spawned by the app, so it reads the app's own grants.
 *
 * Exit 0 when nothing failed, 69 otherwise. Not here yet: the 3 s capture test the design lists,
 * which needs the real helper.
 */

import { statSync } from "node:fs";
import { lowMemory, memoryText } from "../../../core/memory.ts";
import { ensureToken, tokenFileAccess } from "../../api/guard.ts";
import type { DiarizerKind } from "../../asr/engine.ts";
import { chosenModelsHere } from "../../asr/model-set.ts";
import { hostPlatform, MODELS, modelsFor, verifyModels } from "../../asr/models.ts";
import { DIARIZE_HELPER_NAME } from "../../asr/nemotron.ts";
import { findHelper, type HelperFound } from "../../capture/helper.ts";
import { loadConfig } from "../../config/schema.ts";
import { findProgram } from "../../llm/harness.ts";
import { machineMemory } from "../../machine-memory.ts";
import { bool, UsageError } from "../args.ts";
import { EXIT, type RemoteTarget, remoteTarget, Unreachable } from "../client.ts";
import type { Command, Ctx, Grant } from "../context.ts";
import { systemGrants } from "../grants.ts";

export interface Check {
  name: string;
  /** `info` is a hint that cannot be checked from here (the OS grants). */
  state: "ok" | "info" | "warn" | "fail";
  detail: string;
}

export { findProgram };

/**
 * With `AKOU_URL` set the CLI talks to that server, so the api line is about it: `GET /v1/server`
 * needs no key and names the version. The local app's security self-test does not apply to it.
 */
async function remoteCheck(ctx: Ctx, remote: RemoteTarget): Promise<Check> {
  const where = `${remote.base} (AKOU_URL)`;
  try {
    const r = await ctx.client.request("GET", "/server", { timeoutMs: 5000 });
    if (r.status === 200 && r.body?.name === "akou") {
      return {
        name: "api",
        state: "ok",
        detail: `akou ${r.body.version} answers at ${where} in ${r.body.mode ?? "app"} mode`,
      };
    }
    return {
      name: "api",
      state: "fail",
      detail: `${where} answered GET /v1/server with HTTP ${r.status}, not as akou`,
    };
  } catch (err) {
    if (!(err instanceof Unreachable)) throw err;
    return { name: "api", state: "fail", detail: err.message };
  }
}

async function apiChecks(ctx: Ctx): Promise<{
  checks: Check[];
  helper: HelperFound | null;
  diarizeHelper: HelperFound | null;
  /** The memory the running app has: its limit may not be this shell's. */
  memory?: { memoryGb: number; memoryLimited: boolean };
}> {
  const remote = remoteTarget(ctx.io.env);
  if (remote)
    return { checks: [await remoteCheck(ctx, remote)], helper: null, diarizeHelper: null };
  const rt = await ctx.client.running();
  if (!rt) {
    return {
      checks: [
        {
          name: "api",
          state: "warn",
          detail: "akou is not running; `akou open` starts it",
        },
      ],
      helper: null,
      diarizeHelper: null,
    };
  }
  const out: Check[] = [
    { name: "api", state: "ok", detail: `akou ${rt.version} answers on 127.0.0.1:${rt.port}` },
  ];
  const url = `http://127.0.0.1:${rt.port}/v1/status`;
  const token = ensureToken(ctx.client.configDir).token;
  const asBrowser = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, origin: "http://example.com" },
  });
  const noToken = await fetch(url);
  const ok = asBrowser.status === 403 && noToken.status === 401;
  out.push({
    name: "api security",
    state: ok ? "ok" : "fail",
    detail: ok
      ? "a browser request is refused (403) and a request without the token too (401)"
      : `a browser request answered ${asBrowser.status} and one without the token ${noToken.status}; expected 403 and 401`,
  });
  let helper: HelperFound | null = null;
  let diarizeHelper: HelperFound | null = null;
  let memory: { memoryGb: number; memoryLimited: boolean } | undefined;
  try {
    const st = await ctx.client.request("GET", "/status", { launch: false, timeoutMs: 2000 });
    helper = st.status === 200 ? (st.body?.helper ?? null) : null;
    diarizeHelper = st.status === 200 ? (st.body?.diarizeHelper ?? null) : null;
    const p = st.status === 200 ? st.body?.provider : null;
    if (p) out.push(providerCheck(p));
    const m = st.status === 200 ? st.body?.models : null;
    if (typeof m?.memoryGb === "number")
      memory = { memoryGb: m.memoryGb, memoryLimited: m.memoryLimited === true };
  } catch {}
  return { checks: out, helper, diarizeHelper, memory };
}

/**
 * The provider line: what the running app answers questions with, and the account it runs on when
 * the app's environment names one. An app started from an agent's shell inherits that shell's
 * CLAUDE_CONFIG_DIR or CODEX_HOME, so its harness may run on another login than the agent's.
 */
export function providerCheck(p: {
  state?: string;
  id?: string;
  harness?: string;
  label?: string;
  detail?: string;
  reason?: string;
  configDir?: string;
}): Check {
  const named = p.harness ?? p.label;
  const what = named ? `${p.id} (${named})` : String(p.id);
  const account = p.configDir ? `; it runs with ${p.configDir}` : "";
  return p.state === "available"
    ? { name: "provider", state: "ok", detail: `${what}: ${p.detail ?? "available"}${account}` }
    : {
        name: "provider",
        state: p.id === "none" ? "info" : "warn",
        detail: `${what}: ${p.reason ?? p.state}${account}`,
      };
}

/**
 * The helper line. `app` is what the running app resolved (it spawns the helper), `local` what this
 * process finds. The released CLI has no helper beside it and none on PATH, so without an app to ask
 * that is a warning, not a failure; a `capture.helper` that does not exist is always a failure.
 */
export function helperCheck(local: HelperFound, app: HelperFound | null): Check {
  if (app) {
    return app.found
      ? {
          name: "helper",
          state: "ok",
          detail: `${[app.found, ...app.command.slice(1)].join(" ")} (the running app's)`,
        }
      : {
          name: "helper",
          state: "fail",
          detail: `the running app cannot find its capture helper ${app.command[0]}${app.source === "config" ? " (capture.helper in config.json)" : "; reinstall akou"}`,
        };
  }
  if (local.found) {
    return {
      name: "helper",
      state: "ok",
      detail: [local.found, ...local.command.slice(1)].join(" "),
    };
  }
  if (local.source === "config") {
    return {
      name: "helper",
      state: "fail",
      detail: `the capture helper ${local.command[0]} was not found (capture.helper in config.json)`,
    };
  }
  return {
    name: "helper",
    state: "warn",
    detail:
      "the capture helper ships inside the app, which checks it; open akou (or run `akou open`) and run `akou doctor` again",
  };
}

/**
 * The diarization helper (`asr.diarizer` nemotron). As with the capture helper, the running app's
 * lookup wins, because the app runs it. A missing one costs speaker labels only, so it warns unless
 * `asr.diarizeHelper` names a program that does not exist.
 */
export function diarizeHelperCheck(local: HelperFound, app: HelperFound | null): Check {
  if (app) {
    return app.found
      ? {
          name: "diarizer",
          state: "ok",
          detail: `${[app.found, ...app.command.slice(1)].join(" ")} (the running app's)`,
        }
      : {
          name: "diarizer",
          state: app.source === "config" ? "fail" : "warn",
          detail: `the running app cannot find its diarization helper ${app.command[0]}${app.source === "config" ? " (asr.diarizeHelper in config.json)" : "; reinstall akou, or set asr.diarizer to embeddings"}`,
        };
  }
  if (local.found)
    return {
      name: "diarizer",
      state: "ok",
      detail: [local.found, ...local.command.slice(1)].join(" "),
    };
  if (local.source === "config")
    return {
      name: "diarizer",
      state: "fail",
      detail: `the diarization helper ${local.command[0]} was not found (asr.diarizeHelper in config.json)`,
    };
  return {
    name: "diarizer",
    state: "warn",
    detail:
      "akou-diarize ships inside the app, beside the capture helper; from source, build native/akou-diarize and set asr.diarizeHelper, or set asr.diarizer to embeddings",
  };
}

/** A grant after `doctor` looked at it, and asked for it when `--grant` ran on a terminal. */
export interface GrantState {
  name: string;
  state: Grant["state"] | "requested" | "settings opened" | "not opened";
  detail: string;
  /** Not asked for this run: `--grant` asks for one grant per run. */
  next?: boolean;
}

/**
 * The grants the running app's dictation helper reports (`GET /v1/dictation`, T4.36), or null with
 * no local app answering. Never launches the app; a remote akou's grants are not this machine's.
 * The app may run a probe of the helper to answer, which has 5 s.
 */
export async function appGrants(ctx: Ctx): Promise<Record<string, unknown> | null> {
  if (remoteTarget(ctx.io.env)) return null;
  try {
    const r = await ctx.client.request("GET", "/dictation", { launch: false, timeoutMs: 7000 });
    const g = r.status === 200 ? (r.body as { grants?: unknown } | null)?.grants : null;
    return typeof g === "object" && g !== null ? (g as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * `grants` with each one this process could not read (`unknown`) replaced by what the app's helper
 * reports, where it says `granted` or `denied`. A denied Accessibility grant carries the recovery
 * for a row that reads on in System Settings but belongs to an earlier build (T4.36).
 */
export function withAppGrants(grants: Grant[], app: Record<string, unknown> | null): Grant[] {
  if (!app) return grants;
  return grants.map((g): Grant => {
    const said = app[g.name];
    if (g.state !== "unknown" || (said !== "granted" && said !== "denied")) return g;
    if (said === "granted")
      return { ...g, state: "granted", detail: "as the running akou app reports it" };
    return {
      ...g,
      state: "missing",
      detail:
        g.name === "accessibility"
          ? "the dictation key does nothing without it, as the running akou app reports it; if akou already shows as on under Accessibility, switch it off and on again, or remove it and add it back"
          : "as the running akou app reports it",
    };
  });
}

/** A grant's name as one word on the command line: `system audio` is `system-audio`. */
export function grantWord(name: string): string {
  return name.replace(/ /g, "-");
}

/**
 * Reads the grants; with `ask`, asks for the named one (`only`), or else the first one missing or
 * unreadable, and leaves the rest for another run. One per run, because asking can open a settings
 * pane and each pane opened replaces the one before: three in a row show only the last. On macOS
 * this process reads no grant itself; with the app running, the microphone and Accessibility come
 * from it (`appGrants`), and system audio stays `unknown`, so a plain `--grant` asks for the first
 * one not known as given; the name is how the later ones are reached.
 */
export async function grantStates(ctx: Ctx, ask: boolean, only?: string): Promise<GrantState[]> {
  const checker = ctx.grants ?? systemGrants;
  const local = await checker.check();
  const grants = local.some((g) => g.state === "unknown")
    ? withAppGrants(local, await appGrants(ctx))
    : local;
  if (only !== undefined && !grants.some((g) => grantWord(g.name) === grantWord(only)))
    throw new UsageError(
      `${only} is not a grant; name one of ${grants.map((g) => grantWord(g.name)).join(", ")}`,
    );
  const out: GrantState[] = [];
  let asked = false;
  for (const g of grants) {
    const named = only === undefined || grantWord(g.name) === grantWord(only);
    if (!ask || (g.state !== "missing" && g.state !== "unknown")) out.push(g);
    else if (!asked && named) {
      asked = true;
      out.push({ ...g, state: await checker.request(g.name) });
    } else out.push({ ...g, next: true });
  }
  return out;
}

function grantCheck(g: GrantState): Check {
  const state: Check["state"] =
    g.state === "granted"
      ? "ok"
      : g.state === "missing"
        ? "fail"
        : g.state === "requested" || g.state === "not opened"
          ? "warn"
          : "info";
  const what = g.next
    ? `${g.state}; run \`akou doctor --grant ${grantWord(g.name)}\` to ask for it`
    : g.state === "missing"
      ? "missing; run `akou doctor --grant` in a terminal to ask for it"
      : g.state === "requested"
        ? "requested; answer the system's prompt, then run `akou doctor` again"
        : g.state === "not opened"
          ? "not opened; open its settings pane by hand"
          : g.state;
  return { name: g.name, state, detail: `${what} (${g.detail})` };
}

/** The machine's memory: too little is a warning, since a short call can still go through. */
export function memoryCheck(memoryGb: number, limited = false): Check {
  const low = lowMemory(memoryGb, limited);
  return {
    name: "memory",
    state: low ? "warn" : "ok",
    detail: low ?? memoryText(memoryGb, limited),
  };
}

export async function doctor(
  ctx: Ctx,
  grant: boolean,
  only?: string,
): Promise<{ checks: Check[]; grants: GrantState[] }> {
  const env = ctx.io.env;
  const cfg = loadConfig(env);
  const checks: Check[] = [];

  checks.push(
    cfg.issues.length === 0
      ? { name: "settings", state: "ok", detail: cfg.paths.configFile }
      : {
          name: "settings",
          state: "warn",
          detail: cfg.issues.map((i) => i.message).join("; "),
        },
  );

  const t = ensureToken(ctx.client.configDir);
  const access = tokenFileAccess(t.path);
  const who =
    process.platform !== "win32"
      ? `mode ${(statSync(t.path).mode & 0o777).toString(8).padStart(4, "0")}`
      : { private: "acl user-only", loose: "acl readable by others", unknown: "acl not readable" }[
          access
        ];
  checks.push({
    name: "token",
    state: { private: "ok", loose: "fail", unknown: "warn" }[access] as Check["state"],
    detail: `${t.path}, ${who}${t.created ? ", created now" : ""}`,
  });

  const api = await apiChecks(ctx);
  checks.push(...api.checks);

  const diarizer = cfg.settings["asr.diarizer"] as DiarizerKind;
  const registry =
    ctx.models ??
    modelsFor(
      cfg.settings,
      hostPlatform(),
      MODELS,
      chosenModelsHere(cfg.settings, MODELS, hostPlatform(), ctx.io.env),
    );
  const dir = cfg.settings["asr.modelsDir"];
  const states = await verifyModels(
    dir,
    registry.map((m) => m.id),
    registry,
  );
  const bad = states.filter((s) => s.state !== "ok");
  checks.push(
    bad.length === 0
      ? {
          name: "models",
          state: "ok",
          detail: `${states.length} files present and verified in ${dir}`,
        }
      : {
          name: "models",
          state: "fail",
          detail: `${bad.map((s) => `${s.model}/${s.name} ${s.state === "missing" ? "missing" : s.state === "size" ? "has the wrong size" : "fails its checksum"}`).join("; ")}; run \`akou models pull\``,
        },
  );

  const memory = api.memory ?? machineMemory();
  checks.push(memoryCheck(memory.memoryGb, memory.memoryLimited));

  checks.push(
    helperCheck(
      findHelper(cfg.settings["capture.helper"], (p) => findProgram(p, env)),
      api.helper,
    ),
  );
  if (diarizer === "nemotron") {
    checks.push(
      diarizeHelperCheck(
        findHelper(cfg.settings["asr.diarizeHelper"], (p) => findProgram(p, env), {
          name: DIARIZE_HELPER_NAME,
        }),
        api.diarizeHelper,
      ),
    );
  }

  const harnesses = ["claude", "codex"]
    .map((h) => ({ h, path: findProgram(h, env) }))
    .filter((x) => x.path !== null);
  checks.push(
    harnesses.length > 0
      ? {
          name: "harness",
          state: "ok",
          detail: harnesses.map((x) => `${x.h} at ${x.path}`).join(", "),
        }
      : {
          name: "harness",
          state: "warn",
          detail:
            "neither claude nor codex was found on PATH or through the login shell; agents can still drive akou over MCP",
        },
  );

  // A prompt from the OS belongs in front of a person, never in a script's run.
  const ask = grant && ctx.io.tty === true;
  const grants = await grantStates(ctx, ask, only);
  checks.push(...grants.map(grantCheck));
  if (grant && !ask) {
    checks.push({
      name: "grant",
      state: "info",
      detail: "--grant asks only on a terminal, so nothing was asked",
    });
  }
  return { checks, grants };
}

export const doctorCommand: Command = {
  name: "doctor",
  summary: "Check models, the helper, the token, the API, permissions and harness discovery",
  usage: "akou doctor [--grant [GRANT]] [--json]",
  flags: {
    grant: {
      type: "boolean",
      desc: "on a terminal, ask the OS for the first missing grant, or the one named (mic, system-audio, accessibility), or open its settings pane",
    },
  },
  examples: ["akou doctor", "akou doctor --grant", "akou doctor --grant system-audio"],
  run: async (ctx, p) => {
    const grant = bool(p, "grant");
    if (p.positional.length > (grant ? 1 : 0))
      throw new UsageError("doctor takes one word, the grant to ask for, and only after --grant");
    const { checks, grants } = await doctor(ctx, grant, p.positional[0]);
    const failed = checks.some((c) => c.state === "fail");
    if (ctx.json) ctx.io.out(JSON.stringify({ ok: !failed, checks, grants }));
    else for (const c of checks) ctx.io.out(`${c.state.padEnd(4)}  ${c.name}: ${c.detail}`);
    return failed ? EXIT.unavailable : EXIT.ok;
  },
};
