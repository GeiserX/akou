/**
 * The app's lifecycle (docs/DESIGN.md sections 1.4, 1.5 and 4.5): single instance, runtime.json,
 * the one quit path, and headless mode from the environment. The last test runs the real entry
 * point, `bun src/main/index.ts`, as a child process with the fake helper.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INSTANCE_ID } from "../src/core/log/writer.ts";
import { hostPlatform, type ModelSpecEntry, NEMOTRON } from "../src/main/asr/models.ts";
import { AlreadyRunningError, APP_LOCK, startApp } from "../src/main/index.ts";
import { type AppRig, appRig, FAKE_HELPER, FAKE_MODELS, writeSettings } from "./api-helpers.ts";
import { until } from "./capture-helpers.ts";
import { silence } from "./fixtures/asr-fake.ts";
import { tempDir } from "./helpers.ts";

const LONG = 30_000;
const SRC = join(import.meta.dir, "..", "src");

describe("single instance", () => {
  test("a second app on the same config folder refuses and names the first", async () => {
    const rig = await appRig();
    let err: unknown;
    try {
      await startApp({ env: rig.env, models: null });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AlreadyRunningError);
    expect((err as AlreadyRunningError).pid).toBe(process.pid);
    expect((err as AlreadyRunningError).runtime?.port).toBe(rig.port);
    // The refused start left the running app alone.
    expect((await rig.api("GET", "/status")).status).toBe(200);
    await rig.close();
  });

  test("a lock left by a dead process is taken over", async () => {
    const t = tempDir();
    writeSettings(t.dir, { "api.port": 0 });
    // A pid that is certainly not running.
    writeFileSync(join(t.dir, ".config", "akou", APP_LOCK), "2147483646\n");
    const app = await startApp({ env: { AKOU_HOME: t.dir }, models: null, onLog: () => {} });
    expect(readFileSync(join(t.dir, ".config", "akou", APP_LOCK), "utf8").trim()).toBe(
      `${process.pid} ${INSTANCE_ID}`,
    );
    await app.quit();
    t.cleanup();
  });
});

describe("[T2.51] Quit untested / [spike] Signals swallowed by the shell", () => {
  test(
    "[DK-T6] a quit that names another call, or none, never stops the one that records",
    async () => {
      const rig = await appRig();
      const id = await rig.startCall();
      for (const live of ["", "another"]) {
        const r = await rig.api("POST", "/quit", { live });
        expect(r.status).toBe(409);
        expect(r.body).toMatchObject({ error: "live_call", call: id });
      }
      const st = (await rig.api("GET", "/status")).body;
      expect([st.live?.call, st.app.quitting]).toEqual([id, false]);
      expect((await rig.api("POST", "/quit", { live: id })).status).toBe(202);
      await rig.app.closed;
      await rig.close();
    },
    LONG,
  );

  // Each place a start can be held before its call is live: the checks before the manager, and the
  // folder stage.
  for (const at of ["vocabulary", "folder"] as const) {
    for (const fails of [false, true]) {
      test(
        `[DK-T6] a quit that names no call waits for a start held at its ${at}, which ${fails ? "fails: it quits" : "records: it is refused"}`,
        async () => {
          const rig = await appRig();
          let held = false;
          let release = () => {};
          const gate = new Promise<void>((r) => {
            release = r;
          });
          const hold = async () => {
            held = true;
            await gate;
          };
          const manager = rig.app.manager as unknown as {
            o: { folderStall?: () => Promise<void> };
          };
          const app = rig.app as unknown as { loadVocab: (ws: string) => Promise<void> };
          if (at === "vocabulary") app.loadVocab = hold;
          manager.o.folderStall = async () => {
            if (at === "folder") await hold();
            if (fails) throw new Error("disk full");
          };
          const start = rig.api("POST", "/calls", { workspace: "work", title: "Sync" });
          await until(() => held, 5000, "the start held");
          let answered = false;
          const quit = rig.api("POST", "/quit", { live: "" }).then((r) => {
            answered = true;
            return r;
          });
          await Bun.sleep(200);
          expect(answered).toBe(false);
          release();
          const [s, q] = await Promise.all([start, quit]);
          if (fails) {
            expect([s.status, q.status]).toEqual([503, 202]);
            await rig.app.closed;
          } else {
            expect(s.status).toBe(201);
            expect([q.status, q.body.error, q.body.call]).toEqual([409, "live_call", s.body.call]);
            const st = (await rig.api("GET", "/status")).body;
            expect([st.live?.call, st.live?.state, st.app.quitting]).toEqual([
              s.body.call,
              "recording",
              false,
            ]);
          }
          await rig.close();
        },
        LONG,
      );
    }
  }

  test(
    "[DK-T6] a quit that names no call never stops a saved call that is being reopened",
    async () => {
      const rig = await appRig();
      const id = await rig.startCall();
      expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
      const c = rig.app.manager.controller(id) as unknown as { settled: () => Promise<void> };
      let held = false;
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      c.settled = async () => {
        held = true;
        await gate;
      };
      const again = rig.api("POST", `/calls/${id}/restart`, {});
      await until(() => held, 5000, "the restart held");
      const quit = rig.api("POST", "/quit", { live: "" });
      await Bun.sleep(200);
      release();
      expect((await again).status).toBe(200);
      const q = await quit;
      expect([q.status, q.body.call]).toEqual([409, id]);
      await rig.close();
    },
    LONG,
  );

  test(
    "[DK-T6] a start that never settles refuses the quit after a while, and akou stays usable",
    async () => {
      const rig = await appRig({ quitStartWaitMs: 300 });
      const manager = rig.app.manager as unknown as { o: { folderStall?: () => Promise<void> } };
      let held = false;
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      manager.o.folderStall = async () => {
        held = true;
        await gate;
      };
      const start = rig.api("POST", "/calls", { workspace: "work", title: "Sync" });
      await until(() => held, 5000, "the start held");
      const q = await Promise.race([
        rig.api("POST", "/quit", { live: "" }),
        Bun.sleep(5000).then(() => null),
      ]);
      expect([q?.status, q?.body.error, q?.body.call]).toEqual([409, "call_starting", undefined]);
      expect(q?.body.message).toContain("a recording is still starting");
      expect((await rig.api("GET", "/status")).body.app.quitting).toBe(false);
      // The disk answers: the call records, and its own quit works.
      release();
      const s = await start;
      expect(s.status).toBe(201);
      expect((await rig.api("GET", "/status")).body.live?.call).toBe(s.body.call);
      expect((await rig.api("POST", "/quit", { live: s.body.call })).status).toBe(202);
      await rig.app.closed;
      await rig.close();
    },
    LONG,
  );

  // Asked for after the quit was accepted, or on its way when it was: neither opens a part that the
  // quit would stop.
  for (const [what, when] of [
    ["restart", "after"],
    ["restart", "before"],
    ["start", "after"],
    ["start", "before"],
    ["start", "in its folder stage before"],
  ] as const) {
    test(
      `[DK-T6] a ${what} asked for ${when} the quit is refused, and opens no part`,
      async () => {
        const rig = await appRig();
        const id = await rig.startCall();
        const folder = (await rig.api("GET", `/calls/${id}`)).body.folder as string;
        expect((await rig.api("POST", "/calls/live/stop")).status).toBe(200);
        const gate = () => {
          let open = () => {};
          const shut = new Promise<void>((r) => {
            open = r;
          });
          return { open: () => open(), shut };
        };
        // The quit waits before it stops the calls, so the API still answers.
        const teardown = gate();
        const quitCalls = rig.app.manager.quit.bind(rig.app.manager);
        rig.app.manager.quit = async () => {
          await teardown.shut;
          await quitCalls();
        };
        const asked = gate();
        let held = false;
        if (when !== "after") {
          const hold = async () => {
            held = true;
            await asked.shut;
          };
          if (when !== "before")
            (rig.app.manager as unknown as { o: { folderStall: unknown } }).o.folderStall = hold;
          else if (what === "start")
            (rig.app as unknown as { loadVocab: unknown }).loadVocab = hold;
          else (rig.app.manager.controller(id) as unknown as { settled: unknown }).settled = hold;
        }
        const ask = () =>
          what === "start"
            ? rig.api("POST", "/calls", { workspace: "work", title: "Late" })
            : rig.api("POST", `/calls/${id}/restart`, {});
        const early = when === "after" ? null : ask();
        if (early) await until(() => held, 5000, `the ${what} held`);
        expect((await rig.api("POST", "/quit")).status).toBe(202);
        asked.open();
        const r = await (early ?? ask());
        expect([r.status, r.body.error]).toEqual([503, "quitting"]);
        teardown.open();
        await rig.app.closed;
        const log = readFileSync(join(folder, "events.jsonl"), "utf8").trim().split("\n");
        expect(log.filter((l) => JSON.parse(l).type === "part.started")).toHaveLength(1);
        expect(rig.app.manager.calls().map((c) => c.id)).toEqual([id]);
        await rig.close();
      },
      LONG,
    );
  }

  test(
    "POST /quit mid-recording stops the helper, ends the log, removes runtime.json and the lock",
    async () => {
      const rig = await appRig();
      const id = await rig.startCall();
      const folder = (await rig.api("GET", `/calls/${id}`)).body.folder as string;
      const r = await rig.api("POST", "/quit");
      expect(r.status).toBe(202);
      await rig.app.closed;
      const lines = readFileSync(join(folder, "events.jsonl"), "utf8").trim().split("\n");
      const types = lines.map((l) => JSON.parse(l).type);
      expect(types.slice(-2)).toEqual(["part.ended", "call.ended"]);
      expect(JSON.parse(lines.at(-2) as string).reason).toBe("stop");
      expect(existsSync(rig.app.runtimeFile)).toBe(false);
      expect(existsSync(join(rig.app.configDir, APP_LOCK))).toBe(false);
      expect(existsSync(join(folder, ".akou.lock"))).toBe(false);
      // The port is closed.
      await expect(fetch(`http://127.0.0.1:${rig.port}/v1/status`)).rejects.toThrow();
      // And the app can start again on the same folder.
      const again = await startApp({ env: rig.env, models: null, onLog: () => {} });
      expect(again.server?.port).toBeGreaterThan(0);
      await again.quit();
      await rig.close();
    },
    LONG,
  );
});

describe("the final pass without readable audio", () => {
  test(
    "finalize answers 501 with the reason, and nothing is written to the log",
    async () => {
      const rig = await appRig();
      const id = await rig.startCall();
      await rig.api("POST", "/calls/live/stop");
      const before = (await rig.api("GET", `/calls/${id}/events`)).body.cursor;
      const r = await rig.api("POST", `/calls/${id}/finalize`);
      expect(r.status).toBe(501);
      expect(r.body).toMatchObject({ error: "final_unavailable", call: id });
      expect(r.body.message).toContain("cannot read this call's audio");
      expect((await rig.api("GET", `/calls/${id}/events`)).body.cursor).toBe(before);
      await rig.close();
    },
    LONG,
  );
});

describe("asr.diarizer changed while the app runs", () => {
  /** One tiny file per model: the recognizer, and each speaker-label engine's own. */
  const entry = (id: string): ModelSpecEntry => ({
    id,
    job: "test",
    licence: "MIT",
    source: "test",
    files: [{ name: "m.onnx", url: "http://127.0.0.1:9/m.onnx", sha256: "0".repeat(64), size: 1 }],
  });
  const registry = [entry("tiny-recognizer"), entry(NEMOTRON), entry("pyannote-segmentation-3.0")];

  test(
    "the running engine stays until the next start: recording and the final pass never ask for the other engine's models",
    async () => {
      const home = tempDir("akou-app-");
      // This machine has the Nemotron set only.
      const models = join(home.dir, "models");
      for (const id of ["tiny-recognizer", NEMOTRON]) {
        mkdirSync(join(models, id), { recursive: true });
        writeFileSync(join(models, id, "m.onnx"), "x");
      }
      const rig = await appRig({
        home: home.dir,
        modelRegistry: registry,
        settings: { "asr.modelsDir": models },
        finalAudio: ({ parts }) => ({
          kind: "module",
          path: FAKE_MODELS,
          options: {
            parts: Object.fromEntries(parts.map((p) => [p, { mic: silence(1), call: silence(1) }])),
          },
        }),
      });
      await until(
        async () => (await rig.api("GET", "/status")).body.asr.state === "ready",
        10_000,
        "the recognizer",
      );
      expect((await rig.api("GET", "/status")).body.asr.diarizer).toBe("nemotron");
      expect((await rig.api("PATCH", "/config", { "asr.diarizer": "embeddings" })).status).toBe(
        200,
      );
      const st = (await rig.api("GET", "/status")).body;
      // The download card follows the setting, so the next start's files can be fetched now...
      expect(st.models.state).toBe("missing");
      // ...while the recognizer runs on with Nemotron, until the next start.
      expect(st.asr.diarizer).toBe("nemotron");
      const id = await rig.startCall();
      await rig.api("POST", "/calls/live/stop");
      await until(
        async () => (await rig.api("GET", `/calls/${id}`)).body.final.state === "done",
        10_000,
        "the final pass",
      );
      await rig.close();
      // Positive control: the next start runs what the setting says, and waits for its files.
      const next = await appRig({
        home: home.dir,
        modelRegistry: registry,
        settings: { "asr.modelsDir": models, "asr.diarizer": "embeddings" },
      });
      expect((await next.api("GET", "/status")).body.asr.diarizer).toBe("embeddings");
      expect((await next.api("POST", "/calls", {})).body.error).toBe("models_missing");
      await next.close();
      home.cleanup();
    },
    LONG,
  );
});

describe("asr.parakeet.decoding changed while the app runs", () => {
  test(
    "the running mode stays until the next start, so the final pass decodes as live did",
    async () => {
      const home = tempDir("akou-app-");
      const rig = await appRig({ home: home.dir });
      await until(
        async () => (await rig.api("GET", "/status")).body.asr.state === "ready",
        10_000,
        "the recognizer",
      );
      const decoding = (app: AppRig["app"]) => {
        const spec = app.finalSherpaSpec();
        return spec.kind === "sherpa" ? spec.decoding : undefined;
      };
      expect((await rig.api("GET", "/status")).body.asr.decoding).toBe("greedy");
      expect(decoding(rig.app)).toBe("greedy");
      const patched = await rig.api("PATCH", "/config", { "asr.parakeet.decoding": "beam" });
      expect(patched.status).toBe(200);
      expect((await rig.api("GET", "/status")).body.asr.decoding).toBe("greedy");
      // The final pass's recognizer spec keeps the mode live started with.
      expect(decoding(rig.app)).toBe("greedy");
      await rig.close();
      // Positive control: the next start runs what the setting says, and the spec carries it.
      const next = await appRig({
        home: home.dir,
        settings: { "asr.parakeet.decoding": "beam", "asr.live.gpu": true },
      });
      expect((await next.api("GET", "/status")).body.asr.decoding).toBe("beam");
      expect(decoding(next.app)).toBe("beam");
      // The GPU's live engine: off unless switched on, a Mac's only, and never the final pass's.
      expect(rig.app.liveSherpaSpec().liveGpu).toBeUndefined();
      expect(next.app.liveSherpaSpec().liveGpu !== undefined).toBe(
        hostPlatform() === "darwin-arm64",
      );
      expect(next.app.finalSherpaSpec().liveGpu).toBeUndefined();
      await next.close();
      home.cleanup();
    },
    LONG,
  );
});

describe("[spike] Command-line arguments dropped by the launcher", () => {
  test("no code reads process.argv for mode selection; headless comes from AKOU_HEADLESS", () => {
    // The CLI's entry point is the one reader: its arguments are its interface, not the app's
    // mode, and nothing the app runs imports it.
    const CLI_ENTRY = join(SRC, "main", "cli", "cli.ts");
    const hits: string[] = [];
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".ts")) {
          const text = readFileSync(p, "utf8");
          if (text.includes("process.argv") && p !== CLI_ENTRY) hits.push(p);
          if (/from "[^"]*cli\/cli\.ts"/.test(text)) importers.push(p);
        }
      }
    };
    walk(SRC);
    expect(hits).toEqual([]);
    expect(importers).toEqual([]);
    expect(readFileSync(CLI_ENTRY, "utf8")).toContain("process.argv");
    expect(readFileSync(join(SRC, "main", "index.ts"), "utf8")).toContain("AKOU_HEADLESS");
  });

  test(
    "the entry point runs headless as a child: listens, answers, starts a call, quits cleanly",
    async () => {
      const t = tempDir();
      writeSettings(t.dir, {
        "api.port": 0,
        "capture.helper": [process.execPath, FAKE_HELPER],
      });
      const proc = Bun.spawn([process.execPath, join(SRC, "main", "index.ts")], {
        env: { ...process.env, AKOU_HOME: t.dir, AKOU_HEADLESS: "1", NO_PROXY: "127.0.0.1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const rtPath = join(t.dir, ".config", "akou", "runtime.json");
      await until(() => existsSync(rtPath), 10_000, "runtime.json");
      const rt = JSON.parse(readFileSync(rtPath, "utf8"));
      expect(rt).toMatchObject({ pid: proc.pid, headless: true });
      const token = readFileSync(join(t.dir, ".config", "akou", "token"), "utf8").trim();
      const call = (method: string, path: string, body = "{}") =>
        fetch(`http://127.0.0.1:${rt.port}/v1${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(method === "GET" ? {} : { "content-type": "application/json" }),
          },
          body: method === "GET" ? undefined : body,
        });
      const status = (await (await call("GET", "/status")).json()) as {
        asr: { state: string };
        models: { state: string };
      };
      // No models in this home: the recognizer says why, a start is refused with what to do, and
      // capture still works when asked for audio only.
      expect(status.asr.state).toBe("unavailable");
      expect(status.models.state).toBe("missing");
      const refused = await call("POST", "/calls");
      expect(refused.status).toBe(503);
      expect(((await refused.json()) as { error: string }).error).toBe("models_missing");
      expect((await call("POST", "/calls", '{"withoutModels":true}')).status).toBe(201);
      expect((await call("POST", "/quit")).status).toBe(202);
      expect(await proc.exited).toBe(0);
      expect(existsSync(rtPath)).toBe(false);
      t.cleanup();
    },
    LONG,
  );
});
