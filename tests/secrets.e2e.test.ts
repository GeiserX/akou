/**
 * The provider's API key in the macOS Keychain (docs/providers.md "Keys", PROGRAMMABILITY PG-Z3):
 * a save writes it there and never to `config.json`, a key already in the file moves there at
 * start and leaves the file, and the assistant reads it from there. Every test drives a fake
 * `security` command (tests/fixtures/fake-security.ts), so no real Keychain is touched.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keychainStore, type SecretStore } from "../src/main/config/secrets.ts";
import { ask } from "../src/main/query/ask.ts";
import { Bridge } from "../src/main/window/bridge.ts";
import { type AppRig, appRig, speechWav } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { concat, silence, speak } from "./fixtures/asr-fake.ts";
import { monoWav } from "./fixtures/audio.ts";
import { tempDir } from "./helpers.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-security.ts");
const KEY = "sk-ant-test-4f9c2e";

function fakeKeychain(dir: string, refuse = "", timeoutMs?: number) {
  const store = join(dir, "keychain.json");
  const secrets = keychainStore({
    timeoutMs,
    command: [process.execPath, FAKE],
    env: { ...process.env, FAKE_SECURITY_STORE: store, FAKE_SECURITY_REFUSE: refuse },
  });
  return {
    secrets,
    items: (): Record<string, string> =>
      existsSync(store) ? JSON.parse(readFileSync(store, "utf8")) : {},
    /** Makes the Keychain refuse from now on (`add`, `drop`, `hang-add`, …), or "" to stop. */
    refuse: (how: string) => writeFileSync(`${store}.refuse`, how),
    /** Every command line `security` was given. */
    argv: (): string => (existsSync(`${store}.argv`) ? readFileSync(`${store}.argv`, "utf8") : ""),
  };
}

const configText = (rig: AppRig) => readFileSync(rig.app.config().paths.configFile, "utf8");

async function withRig(
  o: { settings?: Record<string, unknown>; refuse?: string; timeoutMs?: number },
  fn: (rig: AppRig, kc: ReturnType<typeof fakeKeychain>) => Promise<void>,
): Promise<void> {
  const t = tempDir("akou-secrets-");
  const kc = fakeKeychain(t.dir, o.refuse, o.timeoutMs);
  const rig = await appRig({ home: t.dir, settings: o.settings, secrets: kc.secrets });
  try {
    await fn(rig, kc);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

describe("the Keychain store, through the security command", () => {
  test("saves, reads back, replaces and removes a key, never on a command line", async () => {
    const t = tempDir("akou-kc-");
    try {
      const kc = fakeKeychain(t.dir);
      expect(await kc.secrets.get("provider.apiKey")).toBeNull();
      await kc.secrets.set("provider.apiKey", KEY);
      expect(await kc.secrets.get("provider.apiKey")).toBe(KEY);
      expect(kc.items()).toEqual({ "akou/provider.apiKey": KEY });
      await kc.secrets.set("provider.apiKey", "sk-second!key");
      expect(await kc.secrets.get("provider.apiKey")).toBe("sk-second!key");
      await kc.secrets.remove("provider.apiKey");
      expect(await kc.secrets.get("provider.apiKey")).toBeNull();
      // Removing one that is not there is not an error.
      await kc.secrets.remove("provider.apiKey");
      // `security -w` prints any other text as hex, so it could not be read back: refused first.
      await expect(kc.secrets.set("provider.apiKey", "sk-clé")).rejects.toThrow("letters, digits");
      await expect(kc.secrets.set("provider.apiKey", "sk a")).rejects.toThrow("letters, digits");
      expect(kc.items()).toEqual({});
      // `ps` would show a command line: the key went on stdin, as hex, and never on one.
      expect(kc.argv()).not.toContain(KEY);
      expect(kc.argv()).not.toContain(Buffer.from(KEY).toString("hex"));
      // Positive control: the log does record the command lines.
      expect(kc.argv()).toContain("find-generic-password");
    } finally {
      t.cleanup();
    }
  });

  test("a save the Keychain refuses or does not keep is an error", async () => {
    const t = tempDir("akou-kc-");
    try {
      const kc = fakeKeychain(t.dir, "add");
      await expect(kc.secrets.set("provider.apiKey", KEY)).rejects.toThrow("did not keep the key");
      // One that says yes and keeps nothing: the read back is the check.
      const dropped = fakeKeychain(t.dir, "drop");
      await expect(dropped.secrets.set("provider.apiKey", KEY)).rejects.toThrow("did not keep");
      const locked = fakeKeychain(t.dir, "all");
      await expect(locked.secrets.get("provider.apiKey")).rejects.toThrow("could not be read");
      // A Keychain that never answers fails after the time limit instead of holding the app.
      const stuck = fakeKeychain(t.dir, "hang", 300);
      const at = Date.now();
      await expect(stuck.secrets.get("provider.apiKey")).rejects.toThrow("could not be read");
      expect(Date.now() - at).toBeLessThan(4000);
    } finally {
      t.cleanup();
    }
  });
});

describe("the app keeps the API key in the Keychain", () => {
  test("a key in config.json moves to the Keychain at start, leaves the file, and still answers", async () => {
    await withRig(
      { settings: { "provider.kind": "anthropic", "provider.apiKey": KEY, "user.name": "Ana" } },
      async (rig, kc) => {
        expect(kc.items()["akou/provider.apiKey"]).toBe(KEY);
        const file = configText(rig);
        expect(file).not.toContain(KEY);
        expect(file).not.toContain("provider.apiKey");
        // The rest of the file is as it was.
        expect(JSON.parse(file)["user.name"]).toBe("Ana");
        // The assistant reads the key from the Keychain: it is ready, not "not set".
        const st = await rig.api("GET", "/status");
        expect(st.body.provider).toMatchObject({ id: "anthropic", state: "available" });
        const cfg = await rig.api("GET", "/config");
        expect(cfg.body.settings["provider.apiKey"]).toBe("(set)");
        expect(cfg.body.set["provider.apiKey"]).toBe("(set)");
        expect(cfg.body.schema["provider.apiKey"].keychain).toBe(true);
        expect(cfg.body.schema["provider.model"].keychain).toBeUndefined();
        expect(JSON.stringify(cfg.body)).not.toContain(KEY);
        expect(JSON.stringify(rig.logs)).not.toContain(KEY);
        expect(rig.logs.some((l) => l.msg.includes("into the Keychain"))).toBe(true);
      },
    );
  });

  test("PATCH /config writes the key to the Keychain, never to the file; null removes it", async () => {
    await withRig({ settings: { "provider.kind": "anthropic" } }, async (rig, kc) => {
      expect((await rig.api("GET", "/status")).body.provider.state).toBe("unavailable");
      const set = await rig.api("PATCH", "/config", { "provider.apiKey": KEY });
      expect(set.status).toBe(200);
      expect(JSON.stringify(set.body)).not.toContain(KEY);
      expect(kc.items()["akou/provider.apiKey"]).toBe(KEY);
      expect(configText(rig)).not.toContain(KEY);
      expect((await rig.api("GET", "/status")).body.provider.state).toBe("available");
      // Another setting's save leaves the key where it is, and out of the file.
      expect((await rig.api("PATCH", "/config", { "provider.model": "claude-x" })).status).toBe(
        200,
      );
      expect(configText(rig)).not.toContain(KEY);
      expect(kc.items()["akou/provider.apiKey"]).toBe(KEY);
      // The desktop window's saves go the same way.
      const win = await new Bridge(rig.app).json("PATCH", "/config", { "provider.apiKey": "sk-2" });
      expect(win.status).toBe(200);
      expect(kc.items()["akou/provider.apiKey"]).toBe("sk-2");
      expect(configText(rig)).not.toContain("sk-2");
      const off = await rig.api("PATCH", "/config", { "provider.apiKey": null });
      expect(off.status).toBe(200);
      expect(kc.items()["akou/provider.apiKey"]).toBeUndefined();
      expect((await rig.api("GET", "/config")).body.settings["provider.apiKey"]).toBe("");
      expect((await rig.api("GET", "/status")).body.provider.state).toBe("unavailable");
      expect(kc.argv()).not.toContain(KEY);
      expect(JSON.stringify(rig.logs)).not.toContain(KEY);
      // A key the Keychain could not give back as it was is refused plainly, and never echoed.
      const odd = await rig.api("PATCH", "/config", { "provider.apiKey": "sk-clé-9" });
      expect(odd.status).toBe(400);
      expect(odd.body.message).toContain("letters, digits and symbols only");
      expect(odd.text).not.toContain("sk-clé-9");
    });
  });

  test("a Keychain that refuses a save refuses the change, and the file never takes the key", async () => {
    await withRig({ settings: { "provider.kind": "anthropic" }, refuse: "add" }, async (rig) => {
      const r = await rig.api("PATCH", "/config", { "provider.apiKey": KEY });
      expect(r.status).toBe(500);
      expect(r.body.message).toContain("Keychain");
      expect(r.text).not.toContain(KEY);
      expect(configText(rig)).not.toContain(KEY);
    });
  });

  test("one save of both keys is both or neither: a refused second key puts both back", async () => {
    const items = new Map<string, string>([["provider.apiKey", "sk-old-1"]]);
    let refuse = "";
    const store: SecretStore = {
      where: "keychain",
      get: async (k) => items.get(k) ?? null,
      set: async (k, v) => {
        // Like the Keychain's read back: the value is written, then the save is refused.
        items.set(k, v);
        if (k === refuse) throw new Error("the Keychain refused the save");
      },
      remove: async (k) => {
        items.delete(k);
      },
    };
    const t = tempDir("akou-secrets-");
    const rig = await appRig({
      home: t.dir,
      settings: { "provider.kind": "anthropic" },
      secrets: store,
    });
    try {
      refuse = "asr.cloud.apiKey";
      const r = await rig.api("PATCH", "/config", {
        "provider.apiKey": "sk-new-2",
        "asr.cloud.apiKey": "sk-cloud-3",
      });
      expect(r.status).toBe(500);
      expect(r.text).not.toContain("sk-new-2");
      expect(r.text).not.toContain("sk-cloud-3");
      // The provider key saved first is back to what it was, in the store and in the app, and the
      // refused key the store wrote anyway is gone.
      expect(items.get("provider.apiKey")).toBe("sk-old-1");
      expect(items.has("asr.cloud.apiKey")).toBe(false);
      expect(configText(rig)).not.toContain("sk-new-2");
      // Positive control: with the store taking both, the same save lands both.
      refuse = "";
      const ok = await rig.api("PATCH", "/config", {
        "provider.apiKey": "sk-new-2",
        "asr.cloud.apiKey": "sk-cloud-3",
      });
      expect(ok.status).toBe(200);
      expect([items.get("provider.apiKey"), items.get("asr.cloud.apiKey")]).toEqual([
        "sk-new-2",
        "sk-cloud-3",
      ]);
    } finally {
      await rig.close();
      t.cleanup();
    }
  });

  test("a key the store could not read at start is never removed by a rollback", async () => {
    const items = new Map<string, string>([["provider.apiKey", "sk-old-1"]]);
    let unreadable = true;
    let refuse = "";
    const store: SecretStore = {
      where: "keychain",
      get: async (k) => {
        if (unreadable && k === "provider.apiKey") throw new Error("the Keychain is locked");
        return items.get(k) ?? null;
      },
      set: async (k, v) => {
        // Refused before anything is written, as a locked Keychain refuses.
        if (k === refuse) throw new Error("the Keychain refused the save");
        items.set(k, v);
      },
      remove: async (k) => {
        items.delete(k);
      },
    };
    const t = tempDir("akou-secrets-");
    const rig = await appRig({
      home: t.dir,
      settings: { "provider.kind": "anthropic" },
      secrets: store,
    });
    try {
      unreadable = false;
      refuse = "provider.apiKey";
      const r = await rig.api("PATCH", "/config", { "provider.apiKey": "sk-new-2" });
      expect(r.status).toBe(500);
      expect(r.body.message).toContain("could not be read at start");
      // The value the store held all along is still there: unknown is not absent.
      expect(items.get("provider.apiKey")).toBe("sk-old-1");
      // Positive control: once a save has written it, the key is known and saves as any other.
      refuse = "";
      expect((await rig.api("PATCH", "/config", { "provider.apiKey": "sk-new-2" })).status).toBe(
        200,
      );
      expect(items.get("provider.apiKey")).toBe("sk-new-2");
    } finally {
      await rig.close();
      t.cleanup();
    }
  });

  test("a Keychain that refuses the move at start leaves the key in the file, where it still works", async () => {
    await withRig(
      { settings: { "provider.kind": "anthropic", "provider.apiKey": KEY }, refuse: "add" },
      async (rig, kc) => {
        expect(configText(rig)).toContain(KEY);
        expect((await rig.api("GET", "/status")).body.provider.state).toBe("available");
        expect(rig.logs.some((l) => l.msg.includes("stays in the config file"))).toBe(true);
        // Settings must not say "Saved in Keychain" for a key that is in the file.
        const schema = (await rig.api("GET", "/config")).body.schema["provider.apiKey"];
        expect(schema.keychain).toBeUndefined();
        expect(JSON.stringify(rig.logs)).not.toContain(KEY);
        // A later save of another setting keeps it there: it is never dropped from both.
        expect((await rig.api("PATCH", "/config", { "provider.model": "claude-x" })).status).toBe(
          200,
        );
        expect(configText(rig)).toContain(KEY);
        // Once the Keychain takes a save of the key, it leaves the file and says so.
        kc.refuse("");
        expect((await rig.api("PATCH", "/config", { "provider.apiKey": "sk-3" })).status).toBe(200);
        expect(kc.items()["akou/provider.apiKey"]).toBe("sk-3");
        expect(configText(rig)).not.toContain(KEY);
        expect(configText(rig)).not.toContain("sk-3");
        expect((await rig.api("GET", "/config")).body.schema["provider.apiKey"].keychain).toBe(
          true,
        );
      },
    );
  });

  test("a save waiting on the Keychain holds only its own request, then fails", async () => {
    await withRig(
      { settings: { "provider.kind": "anthropic" }, timeoutMs: 1500 },
      async (rig, kc) => {
        kc.refuse("hang-add");
        let done = false;
        const save = rig.api("PATCH", "/config", { "provider.apiKey": KEY }).finally(() => {
          done = true;
        });
        // The rest of akou answers while the Keychain has not.
        await Bun.sleep(200);
        const st = await rig.api("GET", "/status");
        expect(st.status).toBe(200);
        expect(done).toBe(false);
        const r = await save;
        expect(r.status).toBe(500);
        expect(configText(rig)).not.toContain(KEY);
      },
    );
  });
});

test("a save that lands while another waits on the Keychain loses neither", async () => {
  await withRig({ settings: { "provider.kind": "anthropic" } }, async (rig, kc) => {
    kc.refuse("slow-add");
    const key = rig.api("PATCH", "/config", { "provider.apiKey": KEY });
    await Bun.sleep(150);
    const model = rig.api("PATCH", "/config", { "provider.model": "claude-y" });
    expect((await key).status).toBe(200);
    expect((await model).status).toBe(200);
    expect(JSON.parse(configText(rig))["provider.model"]).toBe("claude-y");
    expect(kc.items()["akou/provider.apiKey"]).toBe(KEY);
    expect(configText(rig)).not.toContain(KEY);
    // A refused change in the queue is still refused, and the next one still runs.
    const bad = await rig.api("PATCH", "/config", { "provider.timeoutSeconds": -1 });
    expect(bad.status).toBe(400);
    expect((await rig.api("PATCH", "/config", { "provider.model": "claude-z" })).status).toBe(200);
  });
});

/** A store whose reads answer only once `open` is called, as a Keychain waiting on a prompt. */
function heldStore(held: Record<string, string>, fail = false) {
  const items = new Map(Object.entries(held));
  const gate = Promise.withResolvers<void>();
  const store: SecretStore = {
    where: "keychain",
    get: async (k) => {
      const v = items.get(k) ?? null;
      await gate.promise;
      if (fail) throw new Error("the Keychain could not be read (security exit 51)");
      return v;
    },
    set: async (k, v) => {
      items.set(k, v);
    },
    remove: async (k) => {
      items.delete(k);
    },
  };
  return { store, items, open: () => gate.resolve() };
}

/** Whether `p` settles within `ms`. */
const within = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([
    p.then(
      () => true,
      () => true,
    ),
    Bun.sleep(ms).then(() => false),
  ]);

describe("the start does not wait for the Keychain", () => {
  test("a Keychain that never answers: akou is up and records before the read gives up", async () => {
    const from = Date.now();
    await withRig(
      { settings: { "provider.kind": "anthropic" }, refuse: "hang", timeoutMs: 20_000 },
      async (rig) => {
        await rig.startCall();
        const st = await rig.api("GET", "/status");
        expect(st.body.provider).toMatchObject({ id: "anthropic", state: "checking" });
        expect(Date.now() - from).toBeLessThan(20_000);
      },
    );
  }, 60_000);

  test("the settings read, a save and the assistant wait for the key; the save wins", async () => {
    const kc = heldStore({ "provider.apiKey": "sk-old-1", "asr.cloud.apiKey": "sk-cloud-1" });
    const rig = await appRig({ settings: { "provider.kind": "anthropic" }, secrets: kc.store });
    try {
      const provider = rig.app.provider().available();
      const read = rig.api("GET", "/config");
      const save = rig.api("PATCH", "/config", { "provider.apiKey": "sk-new-2" });
      expect(await within(Promise.race([provider, read, save]), 200)).toBe(false);
      // A question cancelled meanwhile ends at once, not when the Keychain answers.
      const stop = new AbortController();
      const asked = rig.app
        .provider()
        .complete({ system: "", prompt: "" } as never, () => {}, stop.signal);
      stop.abort();
      await expect(asked).rejects.toThrow();
      kc.open();
      expect(await provider).toMatchObject({ ok: true });
      expect((await read).body.settings["provider.apiKey"]).toBe("(set)");
      expect((await save).status).toBe(200);
      // The value written meanwhile is the one kept and used; the other key was read as it is.
      expect(kc.items.get("provider.apiKey")).toBe("sk-new-2");
      expect(rig.app.config().settings["provider.apiKey"]).toBe("sk-new-2");
      expect(rig.app.config().settings["asr.cloud.apiKey"]).toBe("sk-cloud-1");
      expect(configText(rig)).not.toContain("sk-");
      expect((await rig.api("GET", "/status")).body.provider.state).toBe("available");
    } finally {
      kc.open();
      await rig.close();
    }
  });

  test("a save of another setting meanwhile does not drop the stored key", async () => {
    const kc = heldStore({ "provider.apiKey": "sk-old-1" });
    const rig = await appRig({ settings: { "provider.kind": "anthropic" }, secrets: kc.store });
    try {
      const save = rig.api("PATCH", "/config", { "provider.model": "claude-x" });
      const off = rig.api("PATCH", "/config", { "asr.cloud.apiKey": null });
      expect(await within(save, 100)).toBe(false);
      kc.open();
      expect([(await save).status, (await off).status]).toEqual([200, 200]);
      expect(kc.items.get("provider.apiKey")).toBe("sk-old-1");
      expect(rig.app.config().settings["provider.apiKey"]).toBe("sk-old-1");
    } finally {
      kc.open();
      await rig.close();
    }
  });

  test("a read that fails late leaves no key and says so, and a save then sets one", async () => {
    const kc = heldStore({ "provider.apiKey": "sk-old-1" }, true);
    const rig = await appRig({ settings: { "provider.kind": "anthropic" }, secrets: kc.store });
    try {
      const provider = rig.app.provider().available();
      kc.open();
      expect(await provider).toMatchObject({ ok: false, reason: "provider.apiKey is not set" });
      expect(rig.logs.some((l) => l.level === "warn" && l.msg.includes("no key for now"))).toBe(
        true,
      );
      expect((await rig.api("PATCH", "/config", { "provider.apiKey": "sk-5" })).status).toBe(200);
      expect((await rig.api("GET", "/status")).body.provider.state).toBe("available");
    } finally {
      kc.open();
      await rig.close();
    }
  });

  test("a key still in the config file is used at once, with no Keychain read to wait for", async () => {
    const kc = heldStore({});
    const rig = await appRig({
      settings: { "provider.kind": "anthropic", "provider.apiKey": KEY },
      secrets: kc.store,
    });
    try {
      expect(await rig.app.provider().available()).toMatchObject({ ok: true });
      expect((await rig.api("GET", "/status")).body.provider.state).toBe("available");
    } finally {
      kc.open();
      await rig.close();
    }
  });

  test("a cloud job, a cloud dictation and the Test wait for the key, and are sent with it", async () => {
    const seen: (string | null)[] = [];
    const cloud = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        seen.push(req.headers.get("authorization"));
        return Response.json({
          choices: [{ message: { role: "assistant", content: "Hola, mundo." } }],
        });
      },
    });
    const kc = heldStore({ "asr.cloud.apiKey": "sk-cloud-1" });
    const rig = await appRig({
      settings: {
        "asr.cloud.route": "api",
        "asr.cloud.url": `http://127.0.0.1:${cloud.port}/v1`,
        "asr.cloud.model": "m",
        "asr.cloud.fallback": "error",
      },
      secrets: kc.store,
    });
    try {
      const post = (path: string, fields: Record<string, string>) => {
        const form = new FormData();
        const wav = monoWav(concat(silence(0.6), speak(["hello"]), silence(1)));
        form.append("file", new Blob([wav]), "clip.wav");
        for (const [k, v] of Object.entries(fields)) form.append(k, v);
        return fetch(`http://127.0.0.1:${rig.port}/v1${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${rig.token}`, "x-akou-client": "test" },
          body: form,
        });
      };
      const job = post("/jobs", { preset: "cloud" });
      const dictated = post("/dictations", { engine: "cloud" });
      const tested = rig.api("POST", "/cloud/test");
      expect(await within(Promise.race([job, dictated, tested]), 300)).toBe(false);
      expect(seen).toEqual([]);
      kc.open();
      expect(await (await dictated).json()).toMatchObject({ text: "Hola, mundo." });
      expect((await tested).body.ok).toBe(true);
      expect((await job).status).toBe(202);
      const id = ((await (await job).json()) as { id: string }).id;
      const done = await rig.api("GET", `/jobs/${id}?wait=20`);
      expect(done.body.status).toBe("done");
      expect(seen.length).toBeGreaterThanOrEqual(3);
      expect(new Set(seen)).toEqual(new Set(["Bearer sk-cloud-1"]));
    } finally {
      kc.open();
      await rig.close();
      cloud.stop(true);
    }
  }, 40_000);

  for (const [what, value, after] of [
    ["replaced", "sk-cloud-2", "Bearer sk-cloud-2"],
    ["cleared", null, null],
  ] as const)
    test(`two clips queued before the key is read both go with it, though it is ${what} meanwhile`, async () => {
      const seen: (string | null)[] = [];
      const first = Promise.withResolvers<void>();
      const cloud = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(req) {
          seen.push(req.headers.get("authorization"));
          // The first clip is still on its way when the save lands, the second behind it.
          if (seen.length === 1) await first.promise;
          return Response.json({
            choices: [{ message: { role: "assistant", content: "Hola, mundo." } }],
          });
        },
      });
      const kc = heldStore({ "asr.cloud.apiKey": "sk-cloud-1" });
      const rig = await appRig({
        settings: {
          "asr.cloud.route": "api",
          "asr.cloud.url": `http://127.0.0.1:${cloud.port}/v1`,
          "asr.cloud.model": "m",
          "asr.cloud.fallback": "error",
        },
        secrets: kc.store,
      });
      try {
        const dictate = async () => {
          const form = new FormData();
          const wav = monoWav(concat(silence(0.6), speak(["hello"]), silence(1)));
          form.append("file", new Blob([wav]), "clip.wav");
          form.append("engine", "cloud");
          const r = await fetch(`http://127.0.0.1:${rig.port}/v1/dictations`, {
            method: "POST",
            headers: { authorization: `Bearer ${rig.token}`, "x-akou-client": "test" },
            body: form,
          });
          return r.status;
        };
        const clips = [dictate(), dictate()];
        expect(await within(Promise.race(clips), 500)).toBe(false);
        const save = rig.api("PATCH", "/config", { "asr.cloud.apiKey": value });
        kc.open();
        expect((await save).status).toBe(200);
        await until(() => seen.length === 1, 10_000, "the first clip's request");
        first.resolve();
        expect(await Promise.all(clips)).toEqual([200, 200]);
        expect(seen).toEqual(["Bearer sk-cloud-1", "Bearer sk-cloud-1"]);
        // Control: a clip after the save goes with what was saved.
        const later = await dictate();
        if (after) expect([later, seen[2]]).toEqual([200, after]);
        else expect([later === 200, seen.length]).toEqual([false, 2]);
      } finally {
        kc.open();
        first.resolve();
        await rig.close();
        cloud.stop(true);
      }
    }, 40_000);

  test("the status waits for the key only with a provider that uses it", async () => {
    for (const [kind, waits] of [
      ["none", false],
      ["command", false],
      ["anthropic", true],
    ] as const) {
      const kc = heldStore({ "provider.apiKey": "sk-old-1" });
      const rig = await appRig({ settings: { "provider.kind": kind }, secrets: kc.store });
      try {
        // It waits 1 s at most.
        expect([kind, await within(rig.app.providerStatus(), 500)]).toEqual([kind, !waits]);
      } finally {
        kc.open();
        await rig.close();
      }
    }
  });

  /** Submits a clip as a job on `preset`. */
  const submit = (rig: AppRig, preset: string) => {
    const form = new FormData();
    const wav = monoWav(concat(silence(0.6), speak(["hello"]), silence(1)));
    form.append("file", new Blob([wav]), "clip.wav");
    form.append("preset", preset);
    return fetch(`http://127.0.0.1:${rig.port}/v1/jobs`, {
      method: "POST",
      headers: { authorization: `Bearer ${rig.token}`, "x-akou-client": "test" },
      body: form,
    });
  };

  test("a job deleted while it waits for the key leaves its slot at once, and a quit does not wait for it", async () => {
    // Only a job left from an earlier run waits for the key in its slot: a new one waits before
    // it is accepted.
    const home = tempDir("akou-secrets-jobs-");
    const cloud = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Promise<Response>(() => {}),
    });
    const settings = {
      "asr.cloud.route": "api",
      "asr.cloud.url": `http://127.0.0.1:${cloud.port}/v1`,
      "asr.cloud.model": "m",
      "server.concurrency": 1,
    };
    const kc = heldStore({ "asr.cloud.apiKey": "sk-cloud-1" });
    const ids: string[] = [];
    let rig: AppRig | null = null;
    const state = async (id = "") => (await rig?.api("GET", `/jobs/${id}`))?.body.status;
    try {
      const open = heldStore({ "asr.cloud.apiKey": "sk-cloud-1" });
      open.open();
      rig = await appRig({ home: home.dir, settings, secrets: open.store });
      for (let i = 0; i < 2; i++) {
        const r = await submit(rig, "cloud");
        expect(r.status).toBe(202);
        ids.push(((await r.json()) as { id: string }).id);
      }
      await until(async () => (await state(ids[0])) === "running", 5000, "the first job's start");
      await rig.close();
      rig = await appRig({ home: home.dir, settings, secrets: kc.store });
      await until(async () => (await state(ids[0])) === "running", 5000, "the job in its slot");
      expect(await state(ids[1])).toBe("queued");
      expect((await rig.api("DELETE", `/jobs/${ids[0]}`)).status).toBe(200);
      // The key is still being read, and the one slot takes the next job.
      await until(async () => (await state(ids[1])) === "running", 5000, "the next job");
      const closing = rig.close();
      rig = null;
      expect(await within(closing, 5000)).toBe(true);
    } finally {
      kc.open();
      await rig?.close();
      cloud.stop(true);
      home.cleanup();
    }
  }, 30_000);

  test("a cloud job sent while the key is read is refused when there turns out to be none", async () => {
    const kc = heldStore({});
    const rig = await appRig({
      settings: {
        "asr.cloud.route": "api",
        "asr.cloud.url": "http://127.0.0.1:9/v1",
        "asr.cloud.model": "m",
      },
      secrets: kc.store,
    });
    try {
      const job = submit(rig, "cloud");
      // Control: a job on another engine does not wait.
      expect((await submit(rig, "fast")).status).toBe(202);
      expect(await within(job, 300)).toBe(false);
      kc.open();
      const r = await job;
      expect([r.status, await r.json()]).toMatchObject([409, { error: "preset_unavailable" }]);
      const jobs = (await rig.api("GET", "/jobs")).body.jobs as { preset: string }[];
      expect(jobs.map((j) => j.preset)).toEqual(["fast"]);
    } finally {
      kc.open();
      await rig.close();
    }
  }, 30_000);

  test("on the Codex route, which uses no key, nothing of the cloud engine waits for one", async () => {
    const kc = heldStore({ "asr.cloud.apiKey": "sk-cloud-1" });
    const rig = await appRig({
      settings: { "asr.cloud.route": "codex" },
      secrets: kc.store,
      cloudCodex: [
        process.execPath,
        join(import.meta.dir, "fixtures", "fake-codex-app-server.ts"),
        "--mode=ok",
      ],
    });
    try {
      const all = Promise.all([
        rig.api("GET", "/cloud"),
        rig.api("POST", "/cloud/test"),
        submit(rig, "cloud").then(async (r) => {
          const { id } = (await r.json()) as { id: string };
          return rig.api("GET", `/jobs/${id}?wait=20`);
        }),
      ]);
      expect(await within(all, 15_000)).toBe(true);
      const [status, tested, job] = await all;
      expect([status.status, tested.body.ok, job.body.status]).toEqual([200, true, "done"]);
    } finally {
      kc.open();
      await rig.close();
    }
  }, 40_000);

  test("a question, the notes and the vocabulary pass end at the provider's deadline with the key still unread", async () => {
    const kc = heldStore({ "provider.apiKey": "sk-old-1" });
    const files = tempDir("akou-secrets-call-");
    const rig = await appRig({
      helperArgs: ["--wav", speechWav(files.dir)],
      settings: { "provider.kind": "anthropic", "provider.timeoutSeconds": 10 },
      secrets: kc.store,
    });
    try {
      const id = await rig.startCall();
      await until(
        async () => (await rig.app.events(id, 0)).some((e) => e.type === "seg"),
        15_000,
        "a line",
      );
      expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
      const all = Promise.all([
        rig.api("POST", `/calls/${id}/ask`, { question: "what did they say?" }),
        rig.api("POST", `/calls/${id}/enhance`, {}),
        rig.api("POST", `/calls/${id}/vocab/pass`, {}),
      ]);
      expect(await within(all, 300)).toBe(false);
      expect(await within(all, 13_000)).toBe(true);
      const [asked, notes, pass] = await all;
      expect(asked.body).toMatchObject({ answered: false, reason: "no answer within 10 s" });
      for (const r of [notes, pass])
        expect([r.status, r.body.reason]).toEqual([503, "no answer within 10 s"]);
    } finally {
      kc.open();
      await rig.close();
      files.cleanup();
    }
  }, 60_000);

  test("a question cancelled with the key still unread ends at once", async () => {
    const kc = heldStore({ "provider.apiKey": "sk-old-1" });
    const files = tempDir("akou-secrets-call-");
    const rig = await appRig({
      helperArgs: ["--wav", speechWav(files.dir)],
      settings: { "provider.kind": "anthropic" },
      secrets: kc.store,
    });
    try {
      const id = await rig.startCall();
      await until(
        async () => (await rig.app.events(id, 0)).some((e) => e.type === "seg"),
        15_000,
        "a line",
      );
      expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
      const q = await rig.app.query(id);
      const stop = new AbortController();
      const cancelled = ask({
        q,
        question: "what did they say?",
        now: Date.now(),
        provider: rig.app.provider(),
        by: "user",
        write: (d) => rig.app.write(id, typeof d === "function" ? (c) => d(c.view) : d),
        signal: stop.signal,
      });
      cancelled.catch(() => {});
      expect(await within(cancelled, 300)).toBe(false);
      stop.abort();
      expect(await within(cancelled, 1000)).toBe(true);
      await expect(cancelled).rejects.toMatchObject({ kind: "cancelled" });
    } finally {
      kc.open();
      await rig.close();
      files.cleanup();
    }
  }, 60_000);

  test("clearing a key that could not be read removes it from the Keychain; another save does not", async () => {
    const kc = heldStore({ "provider.apiKey": "sk-old-1" }, true);
    kc.open();
    const rig = await appRig({ settings: { "provider.kind": "anthropic" }, secrets: kc.store });
    try {
      expect((await rig.api("PATCH", "/config", { "provider.model": "claude-x" })).status).toBe(
        200,
      );
      expect(kc.items.get("provider.apiKey")).toBe("sk-old-1");
      expect((await rig.api("PATCH", "/config", { "provider.apiKey": null })).status).toBe(200);
      expect(kc.items.has("provider.apiKey")).toBe(false);
    } finally {
      await rig.close();
    }
  });
});

describe("server mode", () => {
  test("keeps the key in the config file, since a server has no login Keychain", async () => {
    await withRig(
      {
        settings: {
          "server.enabled": true,
          "api.bind": "127.0.0.1",
          "provider.kind": "anthropic",
          "provider.apiKey": KEY,
        },
      },
      async (rig, kc) => {
        expect(configText(rig)).toContain(KEY);
        expect(kc.items()).toEqual({});
        expect((await rig.api("GET", "/config")).body.schema["provider.apiKey"].keychain).toBe(
          undefined,
        );
      },
    );
  });

  test("still reads a key the app moved into the Keychain, until the file has one", async () => {
    const t = tempDir("akou-secrets-");
    const kc = fakeKeychain(t.dir);
    const server = {
      "server.enabled": true,
      "api.bind": "127.0.0.1",
      "provider.kind": "anthropic",
    };
    try {
      // The app moves the key out of the file, then server mode is turned on in the file.
      const app = await appRig({
        home: t.dir,
        settings: { "provider.kind": "anthropic", "provider.apiKey": KEY },
        secrets: kc.secrets,
      });
      await app.close();
      expect(kc.items()["akou/provider.apiKey"]).toBe(KEY);
      const rig = await appRig({ home: t.dir, settings: server, secrets: kc.secrets });
      try {
        expect((await rig.api("GET", "/status")).body.provider.state).toBe("available");
        expect(rig.logs.some((l) => l.msg.includes("is read from the Keychain"))).toBe(true);
        expect(configText(rig)).not.toContain(KEY);
        // A key set in the file there is the one used; nothing goes to the Keychain.
        expect((await rig.api("PATCH", "/config", { "provider.apiKey": "sk-4" })).status).toBe(200);
        expect(configText(rig)).toContain("sk-4");
        expect(kc.items()["akou/provider.apiKey"]).toBe(KEY);
        // And removing it from the file leaves none: the Keychain's is not brought back.
        expect((await rig.api("PATCH", "/config", { "provider.apiKey": null })).status).toBe(200);
        expect((await rig.api("GET", "/status")).body.provider.state).toBe("unavailable");
        expect(JSON.stringify(rig.logs)).not.toContain(KEY);
      } finally {
        await rig.close();
      }
    } finally {
      t.cleanup();
    }
  });
});

describe("the assistant's server address", () => {
  test("the desktop window sets it; an HTTP client cannot", async () => {
    await withRig({}, async (rig) => {
      const url = { "provider.baseUrl": "http://127.0.0.1:11434/v1" };
      const http = await rig.api("PATCH", "/config", url);
      expect(http.status).toBe(400);
      expect(http.body.message).toContain("akou window");
      const win = await new Bridge(rig.app).json("PATCH", "/config", url);
      expect(win.status).toBe(200);
      expect(JSON.parse(configText(rig))["provider.baseUrl"]).toBe(url["provider.baseUrl"]);
      const schema = (await rig.api("GET", "/config")).body.schema["provider.baseUrl"];
      expect(schema).toMatchObject({ apiWritable: false, windowWritable: true });
    });
  });
});

// The real `security`, on a keychain file made for the test and deleted after, never the login
// one: only on a macOS CI runner, so it never touches the owner's Keychain.
describe.skipIf(process.platform !== "darwin" || !process.env.CI)(
  "the real security command, on a throwaway keychain (macOS CI only)",
  () => {
    test("saves, reads back, replaces and removes a key; a failing command exits non-zero", async () => {
      const t = tempDir("akou-real-kc-");
      const file = join(t.dir, "akou-test.keychain-db");
      const security = (args: string[], stdin?: string) =>
        Bun.spawnSync(["/usr/bin/security", ...args], {
          stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
          stdout: "pipe",
          stderr: "pipe",
          timeout: 10_000,
        }).exitCode;
      try {
        expect(security(["create-keychain", "-p", "akou-test", file])).toBe(0);
        expect(security(["unlock-keychain", "-p", "akou-test", file])).toBe(0);
        const kc = keychainStore({ keychain: file, service: "akou-test" });
        expect(await kc.get("provider.apiKey")).toBeNull();
        await kc.set("provider.apiKey", KEY);
        expect(await kc.get("provider.apiKey")).toBe(KEY);
        await kc.set("provider.apiKey", "sk-second!key");
        expect(await kc.get("provider.apiKey")).toBe("sk-second!key");
        await kc.remove("provider.apiKey");
        expect(await kc.get("provider.apiKey")).toBeNull();
        await kc.remove("provider.apiKey");
        // `security -i` exits with its last command's status, so a refused save is seen.
        const missing = `delete-generic-password -s akou-test -a none ${file}\n`;
        expect(security(["-i"], missing)).not.toBe(0);
      } finally {
        security(["delete-keychain", file]);
        t.cleanup();
      }
    });
  },
);
