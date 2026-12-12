/**
 * Server mode's front door (docs/ux/SERVER.md sections 2 to 4, docs/research/service-interface.md
 * SI-3): the switch, the bind, the Host rule, the keys and their scopes, the anonymous routes, and
 * the upload exception to the 64 KB JSON rule, and a job's name (SV-J10). Every rule has a positive
 * control: the same request where the rule does not hold, or the app mode that keeps DESIGN 6.3 as
 * it was.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type APP_IDENTITY, callbackAllowed } from "../src/main/api/access.ts";
import { requireCallbackAllowed } from "../src/main/api/caller.ts";
import { HttpError, json, Router } from "../src/main/api/http.ts";
import { KeyError, KeyStore } from "../src/main/api/keys.ts";
import { inCidr, isLoopback, parseCidr, sourceAddress } from "../src/main/api/net.ts";
import { serverRoutes } from "../src/main/api/routes/server.ts";
import { type ApiApp, buildRouter, startApiServer } from "../src/main/api/server.ts";
import type { ModelSpecEntry } from "../src/main/asr/models.ts";
import { loadConfig } from "../src/main/config/schema.ts";
import { apiBind, StartRefused, startApp } from "../src/main/index.ts";
import { readUploadAudio } from "../src/main/server/audio.ts";
import { JobStore, type NewJob } from "../src/main/server/store.ts";
import { type AppRig, appRig, rawRequest, writeSettings } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { cli } from "./cli-helpers.ts";
import { FIXTURE_ROUTES } from "./fixtures/openapi-routes.ts";
import { tempDir } from "./helpers.ts";
import { asKey, clip, submit, newKey as writeKey } from "./server-helpers.ts";

/** `POST /v1/jobs` as the route table will describe it: a multipart upload, for any key. */
const JOBS_CREATE = (
  FIXTURE_ROUTES.find((f) => f.doc.id === "jobs.create") as (typeof FIXTURE_ROUTES)[number]
).doc;

const SERVER = { "server.enabled": true, "api.bind": "127.0.0.1" };

let app: AppRig;
let server: AppRig;
let proxied: AppRig;

/** Runs `akou keys …` against a rig's home, as a person on the box would. */
function keysCli(rig: AppRig, args: string[]) {
  return cli({ ...process.env, ...rig.env }, ["keys", ...args, "--json"]);
}

async function newKey(
  rig: AppRig,
  name: string,
  more: string[] = [],
): Promise<{ id: string; key: string; secret: string }> {
  const r = await keysCli(rig, ["create", "--name", name, ...more]);
  expect(r.code).toBe(0);
  return r.json;
}

function get(rig: AppRig, path: string, headers: Record<string, string> = {}, host?: string) {
  return rawRequest(rig.port, { method: "GET", path, headers, host });
}

beforeAll(async () => {
  app = await appRig();
  server = await appRig({ settings: SERVER });
  proxied = await appRig({ settings: { ...SERVER, "server.behind_proxy": true } });
});

afterAll(async () => {
  await app?.close();
  await server?.close();
  await proxied?.close();
});

describe("SV-D2: loopback by default, network by choice", () => {
  test("a key through a proxy with Host: akou.example is accepted, and so is a browser Origin", async () => {
    const k = await newKey(proxied, "archive");
    const auth = { authorization: `Bearer ${k.key}` };
    const plain = await get(proxied, "/v1/keys/me", auth, "akou.example");
    expect(plain.status).toBe(200);
    expect(JSON.parse(plain.body).name).toBe("archive");
    const browser = await get(
      proxied,
      "/v1/keys/me",
      { ...auth, origin: "https://akou.example", "sec-fetch-site": "same-origin" },
      "akou.example",
    );
    expect(browser.status).toBe(200);
    // The key still matters: the same request with no key is 401.
    expect((await get(proxied, "/v1/keys/me", {}, "akou.example")).status).toBe(401);
  });

  test("positive control: app mode keeps DESIGN 6.3, a foreign Host and an Origin are 403", async () => {
    const auth = { authorization: `Bearer ${app.token}` };
    expect((await get(app, "/v1/status", auth)).status).toBe(200);
    const host = await get(app, "/v1/status", auth, "akou.example");
    expect(host.status).toBe(403);
    expect(JSON.parse(host.body).error).toBe("bad_host");
    const origin = await get(app, "/v1/status", { ...auth, origin: "https://akou.example" });
    expect(origin.status).toBe(403);
    expect(JSON.parse(origin.body).error).toBe("browser_request");
  });

  test("server mode with no proxy and no public host takes a loopback Host only", async () => {
    const k = await newKey(server, "local");
    const auth = { authorization: `Bearer ${k.key}` };
    expect((await get(server, "/v1/keys/me", auth)).status).toBe(200);
    const foreign = await get(server, "/v1/keys/me", auth, "akou.example");
    expect(foreign.status).toBe(403);
    expect(JSON.parse(foreign.body).error).toBe("bad_host");
  });

  test("with server.public_host set, that Host and loopback are accepted, and no other", async () => {
    const rig = await appRig({
      settings: { ...SERVER, "server.behind_proxy": true, "server.public_host": "akou.example" },
    });
    try {
      const k = await newKey(rig, "pub");
      const auth = { authorization: `Bearer ${k.key}` };
      expect((await get(rig, "/v1/keys/me", auth, "akou.example")).status).toBe(200);
      expect((await get(rig, "/v1/keys/me", auth, "AKOU.example:443")).status).toBe(200);
      expect((await get(rig, "/v1/keys/me", auth)).status).toBe(200);
      const other = await get(rig, "/v1/keys/me", auth, "rebound.example");
      expect(other.status).toBe(403);
    } finally {
      await rig.close();
    }
  });
});

describe("SV-P5: the bind address and the source address", () => {
  test("starting with api.bind=0.0.0.0 and server.behind_proxy=false exits naming both keys", async () => {
    const t = tempDir("akou-bind-");
    try {
      writeSettings(t.dir, { "server.enabled": true, "api.bind": "0.0.0.0", "api.port": 0 });
      const env = { AKOU_HOME: t.dir, AKOU_HEADLESS: "1" };
      let refused: unknown = null;
      await startApp({ env, models: null }).catch((e) => {
        refused = e;
      });
      expect(refused).toBeInstanceOf(StartRefused);
      expect((refused as Error).message).toContain("api.bind");
      expect((refused as Error).message).toContain("server.behind_proxy");

      // The real entry point: a non-zero exit with the same message, and no lock left behind.
      const proc = Bun.spawn(
        [process.execPath, join(import.meta.dir, "..", "src", "main", "index.ts")],
        { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" },
      );
      const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      expect(code).toBe(78);
      expect(err).toContain("api.bind");
      expect(err).toContain("server.behind_proxy");
    } finally {
      t.cleanup();
    }
  });

  test("positive control: behind a proxy the same bind is allowed; server mode defaults to 0.0.0.0", () => {
    const t = tempDir("akou-bind-");
    try {
      const at = (settings: Record<string, unknown>) => {
        writeSettings(t.dir, settings);
        return apiBind(loadConfig({ AKOU_HOME: t.dir }).settings);
      };
      expect(at({ "server.enabled": true, "server.behind_proxy": true })).toBe("0.0.0.0");
      expect(at({ "server.enabled": true, "server.behind_proxy": true, "api.bind": "::" })).toBe(
        "::",
      );
      expect(() => at({ "server.enabled": true })).toThrow(StartRefused);
      // The app keeps 127.0.0.1 whatever api.bind says.
      expect(at({ "api.bind": "0.0.0.0" })).toBe("127.0.0.1");
      // AKOU_SERVER is the switch, as the image sets it.
      writeSettings(t.dir, { "server.behind_proxy": true });
      expect(apiBind(loadConfig({ AKOU_HOME: t.dir, AKOU_SERVER: "1" }).settings)).toBe("0.0.0.0");
    } finally {
      t.cleanup();
    }
  });

  test("a bind the CLI on this box cannot reach at 127.0.0.1 is refused at start", () => {
    const t = tempDir("akou-bind-");
    try {
      const at = (bind: string) => {
        writeSettings(t.dir, {
          "server.enabled": true,
          "server.behind_proxy": true,
          "api.bind": bind,
        });
        return apiBind(loadConfig({ AKOU_HOME: t.dir }).settings);
      };
      for (const bind of ["192.168.1.5", "::1", "127.0.0.2", "localhost"]) {
        let err: unknown = null;
        try {
          at(bind);
        } catch (e) {
          err = e;
        }
        expect([bind, err instanceof StartRefused]).toEqual([bind, true]);
        expect((err as Error).message).toContain("127.0.0.1, 0.0.0.0 or ::");
      }
      // Positive control: the three binds the local CLI reaches.
      expect(["127.0.0.1", "0.0.0.0", "::"].map(at)).toEqual(["127.0.0.1", "0.0.0.0", "::"]);
    } finally {
      t.cleanup();
    }
  });

  test("a forged X-Forwarded-For from a peer outside server.trusted_proxies is audited under the peer", async () => {
    const forged = { authorization: "Bearer ak_wrong", "x-forwarded-for": "203.0.113.9" };
    const r = await get(server, "/v1/keys/me", forged);
    expect(r.status).toBe(401);
    const line = server.logs.find((l) => l.msg.startsWith("key.refused ak_wron"));
    expect(line?.msg).toContain("from 127.0.0.1 ");
    expect(line?.msg).not.toContain("203.0.113.9");

    // Positive control: with loopback trusted as the proxy, the header names the source.
    const trusting = await appRig({
      settings: { ...SERVER, "server.trusted_proxies": ["127.0.0.0/8"] },
    });
    try {
      await get(trusting, "/v1/keys/me", forged);
      const seen = trusting.logs.find((l) => l.msg.startsWith("key.refused ak_wron"));
      expect(seen?.msg).toContain("from 203.0.113.9 ");
    } finally {
      await trusting.close();
    }
  });

  test("key.refused names only an ak_ key's first bytes, and a request with no key is not logged", async () => {
    const lines = () => server.logs.filter((l) => l.msg.startsWith("key.refused"));
    const before = lines().length;
    const r = await get(server, "/v1/keys/me", { authorization: "Bearer sk-live-secret-value" });
    expect(r.status).toBe(401);
    const foreign = lines().slice(before);
    expect(foreign.length).toBe(1);
    expect(foreign[0]?.msg).toContain("(not an akou key)");
    expect(foreign[0]?.msg).not.toContain("sk-");
    // No key at all, many times: nothing is written per request.
    for (let i = 0; i < 5; i++) expect((await get(server, "/v1/status")).status).toBe(401);
    expect(lines().length).toBe(before + 1);
    // Positive control: an ak_ key that is wrong is logged by its prefix.
    await get(server, "/v1/keys/me", { authorization: "Bearer ak_nothere" });
    expect(lines().at(-1)?.msg).toStartWith("key.refused ak_noth");
  });

  test("X-Forwarded-For is read from the right, past trusted hops only", () => {
    const trusted = ["10.0.0.0/8", "fd00::/8"].map((c) => parseCidr(c)).filter((c) => c !== null);
    expect(sourceAddress("192.0.2.1", "203.0.113.9", trusted)).toBe("192.0.2.1");
    expect(sourceAddress("10.0.0.2", "203.0.113.9", trusted)).toBe("203.0.113.9");
    // A client that prepends its own entry gains nothing: the rightmost untrusted hop wins.
    expect(sourceAddress("10.0.0.2", "1.1.1.1, 203.0.113.9, 10.0.0.7", trusted)).toBe(
      "203.0.113.9",
    );
    expect(sourceAddress("fd00::5", "2001:db8::1", trusted)).toBe("2001:db8::1");
    expect(sourceAddress("::ffff:10.1.2.3", "203.0.113.9", trusted)).toBe("203.0.113.9");
    expect(sourceAddress("10.0.0.2", "garbage", trusted)).toBe("10.0.0.2");
  });

  test("CIDR blocks and loopback", () => {
    const net = parseCidr("192.168.10.0/24");
    expect(net).not.toBeNull();
    expect(inCidr("192.168.10.77", net as NonNullable<typeof net>)).toBe(true);
    expect(inCidr("192.168.11.1", net as NonNullable<typeof net>)).toBe(false);
    for (const bad of ["300.1.1.1/8", "10.0.0.0/33", "fd00::/129", "host.lan", "1.2.3.4/8/9"]) {
      expect(parseCidr(bad)).toBeNull();
    }
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("::1")).toBe(true);
    expect(isLoopback("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopback("0.0.0.0")).toBe(false);
    expect(isLoopback("192.168.1.2")).toBe(false);
  });

  test("a trusted proxy list that is not addresses is refused like any bad setting", () => {
    const t = tempDir("akou-bind-");
    try {
      writeSettings(t.dir, { "server.trusted_proxies": ["10.0.0.0/8", "proxy.lan"] });
      const cfg = loadConfig({ AKOU_HOME: t.dir });
      expect(cfg.settings["server.trusted_proxies"]).toEqual([]);
      expect(cfg.issues.map((i) => i.message).join()).toContain("proxy.lan is not an address");
    } finally {
      t.cleanup();
    }
  });
});

describe("SV-K2: keys", () => {
  test("the printed key authenticates; the file is 0600 and holds its hash, never the key", async () => {
    const r = await keysCli(server, ["create", "--name", "telegram", "--callback-host", "a.lan"]);
    expect(r.code).toBe(0);
    const k = r.json;
    expect(k.key).toMatch(/^ak_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(k.key.slice(3), "base64url").length).toBe(32);
    expect(k.secret).toMatch(/^whsec_[A-Za-z0-9+/]{32}$/);
    expect(Buffer.from(k.secret.slice(6), "base64").length).toBe(24);

    const me = await get(server, "/v1/keys/me", { authorization: `Bearer ${k.key}` });
    expect(me.status).toBe(200);
    expect(JSON.parse(me.body)).toMatchObject({ id: k.id, name: "telegram", scopes: ["jobs"] });

    const file = join(server.app.configDir, "keys.json");
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(k.key);
    expect(text).not.toContain(k.key.slice(3));
    expect(text).toContain(createHash("sha256").update(k.key).digest("hex"));
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);

    // The human form prints both once, and says so.
    const human = await cli({ ...process.env, ...server.env }, ["keys", "create", "--name", "h"]);
    expect(human.out).toMatch(/API key: +ak_/);
    expect(human.out).toMatch(/webhook secret: +whsec_/);
    expect(human.out).toContain("shown this once");
  });

  test("a revoked key gets 401 on the next request", async () => {
    const k = await newKey(server, "short-lived");
    const auth = { authorization: `Bearer ${k.key}` };
    expect((await get(server, "/v1/keys/me", auth)).status).toBe(200);
    const revoked = await keysCli(server, ["revoke", k.id]);
    expect(revoked.code).toBe(0);
    const after = await get(server, "/v1/keys/me", auth);
    expect(after.status).toBe(401);
    expect(JSON.parse(after.body).error).toBe("unauthorized");
  });

  test("list shows id, name, scopes, created and last used; never a key or a secret", async () => {
    const k = await newKey(server, "listed", ["--scope", "admin"]);
    const before = (await keysCli(server, ["list"])).json.keys.find(
      (x: { id: string }) => x.id === k.id,
    );
    expect(before).toMatchObject({ name: "listed", scopes: ["admin"], last_used_at: null });
    expect(typeof before.created_at).toBe("number");
    await get(server, "/v1/keys/me", { authorization: `Bearer ${k.key}` });
    const r = await keysCli(server, ["list"]);
    const after = r.json.keys.find((x: { id: string }) => x.id === k.id);
    expect(typeof after.last_used_at).toBe("number");
    expect(r.out).not.toContain(k.key);
    expect(r.out).not.toContain(k.secret);
    expect(r.out).not.toContain("sha256");
  });

  test("create refuses a bad scope, a bad host, and a name taken; revoke refuses an unknown id", async () => {
    expect((await keysCli(server, ["create", "--name", "x", "--scope", "root"])).code).toBe(64);
    const host = await keysCli(server, [
      "create",
      "--name",
      "y",
      "--callback-host",
      "https://a.lan/x",
    ]);
    expect(host.code).toBe(64);
    await newKey(server, "twice");
    expect((await keysCli(server, ["create", "--name", "twice"])).code).toBe(64);
    expect((await keysCli(server, ["revoke", "key_00000000"])).code).toBe(64);
  });
});

describe("SV-K3: a path that is not a route", () => {
  test("with a valid key it is 404 or 405, never 'needs admin'; with no key it is 401", async () => {
    const k = await newKey(server, "typo");
    const auth = { authorization: `Bearer ${k.key}` };
    const typo = await get(server, "/v1/jbos", auth);
    expect(typo.status).toBe(404);
    expect(JSON.parse(typo.body).error).toBe("not_found");
    // A path that exists with another method. (`DELETE /v1/keys/me` is no longer one: it names
    // the admin route `DELETE /v1/keys/{id}` of SV-K7.)
    const method = await rawRequest(server.port, {
      method: "DELETE",
      path: "/v1/server",
      headers: { ...auth, "content-type": "application/json" },
    });
    expect(method.status).toBe(405);
    // No key: 401 before any 404, so the route table is not probed anonymously.
    expect((await get(server, "/v1/jbos")).status).toBe(401);
    // Positive control: a route that exists and needs admin is still 403 for this key.
    const admin = await get(server, "/v1/status", auth);
    expect(admin.status).toBe(403);
    expect(JSON.parse(admin.body).error).toBe("forbidden");
  });
});

describe("SV-K2: edits to the keys file", () => {
  test("revoke takes an id only: a name, even one shaped like an id, removes nothing", async () => {
    const victim = await newKey(server, "victim");
    const store = new KeyStore(server.app.configDir);
    expect(store.revoke("victim")).toBe(false);
    // A key named like another key's id cannot take that key down with it.
    const shaped = await newKey(server, victim.id);
    expect(store.revoke(victim.id)).toBe(true);
    expect(store.authenticate(victim.key)).toBeNull();
    expect(store.authenticate(shaped.key)?.name).toBe(victim.id);
  });

  test("a create or revoke waits for no one: another edit in progress refuses it, and nothing is lost", async () => {
    const k = await newKey(server, "held");
    const store = new KeyStore(server.app.configDir);
    const lock = join(server.app.configDir, "keys.json.lock");
    // Another live process holds the edit lock (the test runner's parent stands in for it).
    writeFileSync(lock, `${process.ppid} 0123456789abcdef\n`);
    try {
      expect(() => store.revoke(k.id)).toThrow(/another edit of the keys \(pid \d+\) is running/);
      expect(() => store.create({ name: "blocked" })).toThrow(KeyError);
      expect(store.authenticate(k.key)?.id).toBe(k.id);
      expect(store.list().some((x) => x.name === "blocked")).toBe(false);
    } finally {
      rmSync(lock, { force: true });
    }
    // Positive control: with the lock gone, the same edits run, and leave no lock behind.
    expect(store.revoke(k.id)).toBe(true);
    expect(store.create({ name: "blocked" }).name).toBe("blocked");
    expect(existsSync(lock)).toBe(false);
  });
});

describe("SV-K4: callback hosts are an allowlist per key", () => {
  test("a key with --callback-host archive.lan accepts archive.lan and refuses other.lan; '*' accepts both", async () => {
    const one = await newKey(server, "cb-one", ["--callback-host", "archive.lan"]);
    const any = await newKey(server, "cb-any", ["--callback-host", "*"]);
    const none = await newKey(server, "cb-none");
    const store = new KeyStore(server.app.configDir);
    const id = (key: string) => store.authenticate(key) as NonNullable<typeof APP_IDENTITY>;
    expect(callbackAllowed(id(one.key), "https://archive.lan/api/x")).toBe(true);
    expect(callbackAllowed(id(one.key), "https://other.lan/")).toBe(false);
    expect(callbackAllowed(id(any.key), "https://archive.lan/api/x")).toBe(true);
    expect(callbackAllowed(id(any.key), "https://other.lan/")).toBe(true);
    // No host at all: no callback.
    expect(callbackAllowed(id(none.key), "https://archive.lan/")).toBe(false);
    // Only http and https; a host that only looks like the allowed one is another host.
    expect(callbackAllowed(id(one.key), "ftp://archive.lan/")).toBe(false);
    expect(callbackAllowed(id(one.key), "https://archive.lan.evil.example/")).toBe(false);
    let err: unknown = null;
    try {
      requireCallbackAllowed(id(one.key), "https://other.lan/");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(422);
    expect((err as HttpError).code).toBe("callback_not_allowed");
  });

  test("'*' matches public hosts only: loopback, private and link-local ones must be listed by name", async () => {
    const any = await newKey(server, "cb-wild", ["--callback-host", "*"]);
    const listed = await newKey(server, "cb-listed", [
      "--callback-host",
      "*",
      "--callback-host",
      "10.0.0.5",
      "--callback-host",
      "127.0.0.1",
    ]);
    const store = new KeyStore(server.app.configDir);
    const id = (key: string) => store.authenticate(key) as NonNullable<typeof APP_IDENTITY>;
    const closed = [
      "http://10.0.0.5/x",
      "http://127.0.0.1:8476/v1/calls",
      "http://127.8.9.10/",
      "http://[::1]/",
      "http://[::ffff:10.0.0.5]/",
      "http://[::ffff:127.0.0.1]/",
      "http://169.254.169.254/latest",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.1.2/",
      "http://100.64.0.1/",
      "http://0.0.0.0:8476/",
      "http://[::]/",
      "http://[fd00::1]/",
      "http://[fe80::1]/",
      "http://localhost/",
      "http://akou.localhost/",
      // Other spellings the URL parser turns into loopback.
      "http://2130706433/",
      "http://0x7f.1/",
    ];
    for (const url of closed) {
      expect([url, callbackAllowed(id(any.key), url)]).toEqual([url, false]);
    }
    // Positive control: public hosts pass the wildcard, including the edges of each block.
    for (const url of [
      "https://archive.example/api/x",
      "http://172.32.0.1/",
      "http://172.15.255.255/",
      "http://8.8.8.8/",
      "http://[2001:db8::1]/",
    ]) {
      expect([url, callbackAllowed(id(any.key), url)]).toEqual([url, true]);
    }
    // Listed by name, a private host is allowed; the one not listed is still refused.
    expect(callbackAllowed(id(listed.key), "http://10.0.0.5/x")).toBe(true);
    expect(callbackAllowed(id(listed.key), "http://127.0.0.1:8080/")).toBe(true);
    expect(callbackAllowed(id(listed.key), "http://10.0.0.6/x")).toBe(false);
  });
});

describe("SI-3: GET /v1/keys/me", () => {
  test("a jobs key gets its name and ['jobs']; a revoked key and no key get 401", async () => {
    const k = await newKey(server, "executor");
    const me = await get(server, "/v1/keys/me", { authorization: `Bearer ${k.key}` });
    expect(me.status).toBe(200);
    const body = JSON.parse(me.body);
    expect(body).toEqual({
      id: k.id,
      name: "executor",
      scopes: ["jobs"],
      created_at: body.created_at,
    });
    expect(typeof body.created_at).toBe("number");
    await keysCli(server, ["revoke", k.id]);
    expect((await get(server, "/v1/keys/me", { authorization: `Bearer ${k.key}` })).status).toBe(
      401,
    );
    expect((await get(server, "/v1/keys/me")).status).toBe(401);
  });

  test("in app mode it answers for the app token as the admin app", async () => {
    const me = await app.api("GET", "/keys/me");
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ id: "app", name: "app", scopes: ["admin"] });
    expect((await get(app, "/v1/keys/me")).status).toBe(401);
  });
});

describe("SV-K1: GET /v1/server", () => {
  /** The preset names of SERVER.md section 8's table, in order. */
  function docPresets(): string[] {
    const doc = readFileSync(join(import.meta.dir, "..", "docs", "ux", "SERVER.md"), "utf8");
    const section = doc.slice(doc.indexOf("## 8. Presets"), doc.indexOf("## 9."));
    return [...section.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1] as string);
  }

  test("answers with no token in both modes; the presets equal section 8's table", async () => {
    const names = docPresets();
    // The parse itself can fail: it must find the six rows.
    expect(names).toEqual(["lite", "fast", "best", "fusion", "cloud", "auto"]);
    for (const [rig, mode] of [
      [app, "app"],
      [server, "server"],
    ] as const) {
      const r = await get(rig, "/v1/server");
      expect(r.status).toBe(200);
      const b = JSON.parse(r.body);
      expect(b).toMatchObject({ name: "akou", version: rig.app.version, mode, gpu: null });
      expect(b.presets.map((p: { name: string }) => p.name)).toEqual(names);
      // `fast` (Parakeet), `best` (Qwen on llama-server) and `fusion` (both and Whisper) are built;
      // each is available once the default models are there; best and fusion fetch theirs on demand.
      // `auto` runs fast here, so it is available too, and says so.
      // `cloud` is available in the app, over the Codex sign-in, and never on a server.
      const avail = b.presets.filter((p: { available: boolean }) => p.available);
      expect(avail.map((p: { name: string }) => p.name)).toEqual([
        "fast",
        "best",
        "fusion",
        ...(mode === "app" ? ["cloud"] : []),
        "auto",
      ]);
      expect(b.presets.at(-1)).toMatchObject({ name: "auto", resolves_to: "fast" });
      expect(b.engines.map((e: { id: string }) => e.id)).toEqual([
        "parakeet-tdt-0.6b-v3-fp32",
        "qwen3-asr-1.7b",
      ]);
      expect(Object.keys(b.capabilities).sort()).toEqual(
        [
          "bazarr",
          "events",
          "interactive",
          "jobs",
          "languages_bound",
          "live",
          "openai",
          "translate",
          "webhooks",
          "wyoming",
        ].sort(),
      );
      // The live door is server mode's; no streaming model is on disk here, so it has no words.
      expect(b.capabilities.live).toBe(false);
      expect(b.capabilities.wyoming).toBe(false); // off by default in both modes (SV-C2)
      expect(b.live === null).toBe(mode === "app");
      // server.dictation_slots reserves one Worker by default (DC-R2); the app dictates through
      // its own engine, with no lane in its job queue.
      expect(b.capabilities.interactive).toBe(mode === "server");
      expect(b.dictation === null).toBe(mode === "app");
      // Jobs, their feed and a job's languages[] exist in both modes (SV-J1, SV-E1, SV-J11): the
      // app takes file jobs with its one token. Signed deliveries need a key's secret, so server
      // mode only (SV-E2).
      for (const c of ["jobs", "events", "languages_bound"]) expect(b.capabilities[c]).toBe(true);
      expect(b.capabilities.webhooks).toBe(mode === "server");
      expect(b.capabilities.bazarr).toBe(false); // off by default (SV-C3)
    }
  });

  test("[SV-C4] it links to the OpenAPI file, which answers with no key, in both modes", async () => {
    for (const rig of [app, server]) {
      const b = JSON.parse((await get(rig, "/v1/server")).body);
      expect(b.links).toEqual({ openapi: "/v1/openapi.json" });
      const spec = await get(rig, b.links.openapi);
      expect(spec.status).toBe(200);
      expect(JSON.parse(spec.body).openapi).toBe("3.1.0");
    }
  });

  test("[SV-C4] positive control: with no OpenAPI route, nothing links to one", async () => {
    const r = new Router<ApiApp>();
    serverRoutes(r);
    const s = startApiServer({ app: fakeApp(), port: 0, token: () => "t".repeat(64), router: r });
    try {
      const b = (await (await fetch(`http://127.0.0.1:${s.port}/v1/server`)).json()) as {
        links: Record<string, string>;
      };
      expect(b.links).toEqual({});
    } finally {
      await s.stop();
    }
  });

  test("SV-K1b: retain_days is server.retain_days, and follows the setting after a restart", async () => {
    const retain = async (rig: AppRig) =>
      JSON.parse((await get(rig, "/v1/server")).body).retain_days;
    // The default, in both modes: an integer, never absent.
    expect(await retain(server)).toBe(7);
    expect(await retain(app)).toBe(7);
    // Positive control: a changed setting changes the answer once the server starts again on it.
    const home = tempDir("akou-retain-");
    try {
      for (const days of [30, 3]) {
        const rig = await appRig({
          home: home.dir,
          settings: { ...SERVER, "server.retain_days": days },
        });
        try {
          expect(await retain(rig)).toBe(days);
        } finally {
          await rig.close();
        }
      }
    } finally {
      home.cleanup();
    }
  });

  test("SV-K1b: the documented retain_days counts from the job's creation, as the sweep does", () => {
    // The sweep deletes by created_at (jobs.ts `sweep`, store.ts `expired`); a doc that counts
    // from completion would have a client re-fetch a job akou has already deleted.
    const doc = buildRouter()
      .entries()
      .find((e) => e.doc.id === "server.get")?.doc.doc;
    expect(doc).toContain("`retain_days`");
    expect(doc).toContain("counted from the job's creation");
    expect(doc).not.toContain("finished job");
  });

  test("capabilities.jobs follows the route itself: false without it, true with it", async () => {
    const jobsFlag = async (router: Router<ApiApp>) => {
      const s = startApiServer({ app: fakeApp(), port: 0, token: () => "t".repeat(64), router });
      try {
        const r = await fetch(`http://127.0.0.1:${s.port}/v1/server`);
        return ((await r.json()) as { capabilities: { jobs: boolean } }).capabilities.jobs;
      } finally {
        await s.stop();
      }
    };
    const bare = () => {
      const r = new Router<ApiApp>();
      serverRoutes(r);
      return r;
    };
    expect(await jobsFlag(bare())).toBe(false);
    expect(await jobsFlag(bare().add("POST", "/jobs", JOBS_CREATE, () => json(202, {})))).toBe(
      true,
    );
    // The desktop app's own table has it (SV-J1 in app mode).
    expect(await jobsFlag(buildRouter("app"))).toBe(true);
  });
});

describe("SV-P4: GET /healthz", () => {
  test("curl with no header gets 200 with its fields, in both modes", async () => {
    for (const rig of [app, server]) {
      // The fake recognizer loads in a moment; until then the answer is 503 (the test below).
      await until(() => rig.app.recognizer() === "ready", 10_000, "recognizer ready");
      const r = await get(rig, "/healthz");
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body)).toEqual({
        ok: true,
        version: rig.app.version,
        models_ready: true,
        queue_depth: 0,
        // The job queue's numbers (SV-Q4), in both modes: the app has a queue for its file jobs.
        queue: expect.objectContaining({ depth: 0, concurrency: 1 }),
      });
    }
  });

  test("while a pull runs it gets 503 with models_ready: false, and 200 once it is done", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const body = new Uint8Array(4096).fill(7);
    const files = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(ctl) {
              ctl.enqueue(body.subarray(0, 1024));
              await held;
              ctl.enqueue(body.subarray(1024));
              ctl.close();
            },
          }),
        ),
    });
    const registry: ModelSpecEntry[] = [
      {
        id: "tiny",
        job: "test",
        licence: "MIT",
        source: "test",
        files: [
          {
            name: "a.onnx",
            url: `http://127.0.0.1:${files.port}/a.onnx`,
            sha256: createHash("sha256").update(body).digest("hex"),
            size: body.byteLength,
          },
        ],
      },
    ];
    const rig = await appRig({ modelRegistry: registry, settings: SERVER });
    try {
      expect((await rig.api("POST", "/models/pull")).status).toBe(202);
      const during = await get(rig, "/healthz");
      expect(during.status).toBe(503);
      expect(JSON.parse(during.body)).toMatchObject({ ok: false, models_ready: false });
      release();
      await until(async () => (await get(rig, "/healthz")).status === 200, 10_000, "healthy");
      expect(JSON.parse((await get(rig, "/healthz")).body).models_ready).toBe(true);
    } finally {
      release();
      await rig.close();
      files.stop(true);
    }
  });
});

describe("SV-P4: GET /healthz follows the recognizer, not only the files", () => {
  test("503 while the recognizer loads; models_ready only once it is ready", async () => {
    let recognizer: "loading" | "ready" | "unavailable" = "loading";
    const s = startApiServer({
      app: { ...fakeApp(), recognizer: () => recognizer } as ApiApp,
      port: 0,
      token: () => "t".repeat(64),
    });
    const health = async () => {
      const r = await fetch(`http://127.0.0.1:${s.port}/healthz`);
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const installed = async () => {
      const r = await fetch(`http://127.0.0.1:${s.port}/v1/server`);
      return ((await r.json()) as { engines: { installed: boolean }[] }).engines[0]?.installed;
    };
    try {
      // The files are there (`fakeApp`), and the recognizer is still loading them.
      const loading = await health();
      expect(loading.status).toBe(503);
      expect(loading.body).toMatchObject({ ok: false, models_ready: false });
      expect(await installed()).toBe(false);
      // It failed to load: the API answers, but nothing is ready to transcribe.
      recognizer = "unavailable";
      const failed = await health();
      expect(failed.status).toBe(200);
      expect(failed.body).toMatchObject({ ok: true, models_ready: false });
      expect(await installed()).toBe(false);
      // Positive control: loaded, it is healthy and ready.
      recognizer = "ready";
      const ready = await health();
      expect(ready.status).toBe(200);
      expect(ready.body).toMatchObject({ ok: true, models_ready: true });
      expect(await installed()).toBe(true);
    } finally {
      await s.stop();
    }
  });
});

/** An app with nothing behind it: the tests below never reach a handler that needs one. */
function fakeApp(): ApiApp {
  return {
    version: "0.0.0-test",
    models: () => ({ state: "ready", dir: "", bytes: 0, total: 0 }),
    config: () => ({ settings: { "server.retain_days": 7 } }),
  } as unknown as ApiApp;
}

describe("SV-J10: a job carries a name, and the lists find it by that name", () => {
  /** Holds every upload's decode until `open()`: the first job stays running, the rest queued. */
  let open = () => {};
  const held = new Promise<void>((r) => {
    open = r;
  });
  let named: AppRig;

  beforeAll(async () => {
    named = await appRig({
      settings: SERVER,
      jobs: {
        decode: async (path: string, signal: AbortSignal) => {
          await held;
          return readUploadAudio(path, { signal });
        },
      },
    });
  });

  afterAll(async () => {
    open();
    await named?.close();
  });

  /** The ids `GET /v1/jobs?q=` answers, newest first. */
  async function found(key: string, q: string): Promise<string[]> {
    const r = await asKey(named, key, "GET", `/jobs?q=${encodeURIComponent(q)}`);
    expect(r.status).toBe(200);
    return (r.body.jobs as { id: string }[]).map((j) => j.id);
  }

  test("a title given at submit is on the job, and GET /v1/jobs finds the job by it", async () => {
    const k = await writeKey(named, "archive");
    const s = await submit(named, k.key, clip(["hello"], 2), { title: "  Weekly   sync\n" });
    expect(s.status).toBe(202);
    // One line, trimmed: the same rule as a call's title.
    expect(s.body.title).toBe("Weekly sync");
    const id = s.body.id as string;
    expect((await asKey(named, k.key, "GET", `/jobs/${id}`)).body.title).toBe("Weekly sync");
    const listed = await asKey(named, k.key, "GET", "/jobs");
    expect(listed.body.jobs.find((j: { id: string }) => j.id === id)?.title).toBe("Weekly sync");
    expect(await found(k.key, "WEEKLY")).toEqual([id]);
    // Positive control: a text in no title, id or state finds nothing.
    expect(await found(k.key, "monthly")).toEqual([]);
    // A blank title is no title.
    const blank = await submit(named, k.key, clip(["ok"], 2), { title: "   " });
    expect(blank.status).toBe(202);
    expect(blank.body.title).toBeNull();
  });

  test("a job started without a title is named later with PATCH, and found by the new name", async () => {
    const k = await writeKey(named, "renamer");
    const s = await submit(named, k.key, clip(["world"], 2));
    expect(s.status).toBe(202);
    expect(s.body.title).toBeNull();
    const id = s.body.id as string;
    // Positive control: before the rename, the name finds nothing.
    expect(await found(k.key, "standup")).toEqual([]);

    const r = await asKey(named, k.key, "PATCH", `/jobs/${id}`, { title: "Standup, Tuesday" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id, title: "Standup, Tuesday" });
    expect(await found(k.key, "standup")).toEqual([id]);
    expect((await asKey(named, k.key, "GET", `/jobs/${id}`)).body.title).toBe("Standup, Tuesday");

    // Renamed again: the old name no longer finds it.
    await asKey(named, k.key, "PATCH", `/jobs/${id}`, { title: "Retro" });
    expect(await found(k.key, "standup")).toEqual([]);
    expect(await found(k.key, "retro")).toEqual([id]);

    // An empty title is refused and the name stays.
    const empty = await asKey(named, k.key, "PATCH", `/jobs/${id}`, { title: "  " });
    expect(empty.status).toBe(422);
    expect(empty.body).toMatchObject({ error: "bad_field", field: "title" });
    expect((await asKey(named, k.key, "GET", `/jobs/${id}`)).body.title).toBe("Retro");
    // [akou-dzm.12] A control character (ESC, NUL) is refused too: the CLI prints titles raw on a
    // terminal, where `a\x1b[2Jb` would clear the screen. A tab is only whitespace and folds.
    for (const bad of ["a\x1b[2Jb", "a\u0000b"]) {
      const r = await asKey(named, k.key, "PATCH", `/jobs/${id}`, { title: bad });
      expect(r.status).toBe(422);
      expect(r.body).toMatchObject({ error: "bad_field", field: "title" });
    }
    expect((await asKey(named, k.key, "GET", `/jobs/${id}`)).body.title).toBe("Retro");
    const tab = await asKey(named, k.key, "PATCH", `/jobs/${id}`, { title: "Retro\tTwo" });
    expect(tab.body.title).toBe("Retro Two");
    await asKey(named, k.key, "PATCH", `/jobs/${id}`, { title: "Retro" });

    // Another key cannot see the job, so it cannot name it; an unknown id is 404 too.
    const other = await writeKey(named, "other");
    const theirs = await asKey(named, other.key, "PATCH", `/jobs/${id}`, { title: "Mine" });
    expect(theirs.status).toBe(404);
    expect(await found(other.key, "retro")).toEqual([]);
    expect((await asKey(named, k.key, "PATCH", "/jobs/job_nope", { title: "x" })).status).toBe(404);
    expect((await asKey(named, k.key, "GET", `/jobs/${id}`)).body.title).toBe("Retro");
  });

  test("the OpenAI door takes the name from metadata.title while the job runs", async () => {
    const k = await writeKey(named, "openai");
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(clip(["hello"], 2))], { type: "audio/wav" }),
      "note.wav",
    );
    form.append("metadata", JSON.stringify({ title: "Voice note from the door" }));
    const answer = fetch(`http://127.0.0.1:${named.port}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${k.key}` },
      body: form,
    });
    let ids: string[] = [];
    await until(
      async () => {
        ids = await found(k.key, "voice note from");
        return ids.length === 1;
      },
      10_000,
      "the OpenAI job listed by its name",
    );
    const job = await asKey(named, k.key, "GET", `/jobs/${ids[0]}`);
    expect(job.body.metadata).toEqual({ title: "Voice note from the door" });
    open();
    expect((await answer).status).toBe(200);
  }, 30_000);

  test("[akou-dzm.12] the OpenAI door refuses a bad metadata.title as the metadata field, which that request has", async () => {
    const k = await writeKey(named, "openai-long");
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(clip(["hello"], 2))], { type: "audio/wav" }),
      "note.wav",
    );
    form.append("metadata", JSON.stringify({ title: "x".repeat(201) }));
    const r = await fetch(`http://127.0.0.1:${named.port}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${k.key}` },
      body: form,
    });
    expect(r.status).toBe(422);
    const body = (await r.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).toContain("metadata.title");
    expect(JSON.stringify(body)).toContain('"metadata"');
    expect(JSON.stringify(body)).not.toContain('"title"');
  });
});

describe("SV-J10: the jobs store's search", () => {
  const job = (title: string | null): NewJob => ({
    key_id: "k1",
    title,
    preset: "fast",
    language: "auto",
    keywords: [],
    diarize: false,
    callback_url: null,
    metadata: null,
    idempotency_key: null,
    file_sha256: "0",
    audio: "/nowhere",
  });

  test("q finds by title in any case, accents included, by id and by state; a rename follows", () => {
    const t = tempDir();
    const store = new JobStore(join(t.dir, "jobs.db"));
    try {
      const a = store.submit(job("Ángel y Ana")).job;
      const b = store.submit(job("Weekly sync")).job;
      const c = store.submit(job(null)).job;
      const ids = (q: string, limit = 50) => store.list({ key: null, q, limit }).map((j) => j.id);
      // SQLite's lower() folds ASCII only: these two fail if the match moves into SQL.
      expect(ids("ángel")).toEqual([a.id]);
      expect(ids("ÁNGEL")).toEqual([a.id]);
      expect(ids("weekly")).toEqual([b.id]);
      expect(ids(c.id.slice(-8).toLowerCase())).toEqual([c.id]);
      // `%` and `_` are plain characters, not patterns.
      expect(ids("%")).toEqual([]);
      store.markRunning(b.id);
      expect(ids("running")).toEqual([b.id]);
      expect(ids("queued")).toEqual([c.id, a.id]);
      // Newest first, `limit` of the matches, and the cursor pages on past them.
      expect(ids("queued", 1)).toEqual([c.id]);
      expect(store.list({ key: null, q: "queued", before: c.seq, limit: 1 })[0]?.id).toBe(a.id);
      // Another key's jobs are not searched.
      expect(store.list({ key: "k2", q: "weekly", limit: 50 })).toEqual([]);
      // A rename is found by its new name at once.
      expect(store.rename(c.id, "Named later")).toBe(true);
      expect(ids("named later")).toEqual([c.id]);
      expect(store.rename("job_nope", "x")).toBe(false);
      // Positive control: no q lists every job.
      expect(store.list({ key: null, limit: 50 })).toHaveLength(3);
    } finally {
      store.close();
      t.cleanup();
    }
  });

  test("a jobs.db from before titles opens: its jobs have none, and a new one takes a title", () => {
    const t = tempDir();
    const path = join(t.dir, "jobs.db");
    const first = new JobStore(path);
    const old = first.submit(job(null)).job;
    first.close();
    const raw = new Database(path);
    raw.run("ALTER TABLE jobs DROP COLUMN title");
    raw.close();
    const store = new JobStore(path);
    try {
      expect(store.job(old.id)?.title).toBeNull();
      const named = store.submit(job("Weekly sync")).job;
      expect(store.job(named.id)?.title).toBe("Weekly sync");
      expect(store.rename(old.id, "Named after the upgrade")).toBe(true);
      expect(store.list({ key: null, q: "after the upgrade", limit: 50 }).map((j) => j.id)).toEqual(
        [old.id],
      );
    } finally {
      store.close();
      t.cleanup();
    }
  });
});
