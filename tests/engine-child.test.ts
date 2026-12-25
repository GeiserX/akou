import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { EventDraft } from "../src/core/log/events.ts";
import { EVENTS_FILE } from "../src/core/log/writer.ts";
import type { ModelSpec } from "../src/main/asr/engine.ts";
import {
  EngineChild,
  engineHost,
  PIECE_SAMPLES,
  removeOrphans,
  unpackDirs,
} from "../src/main/asr/engine-process.ts";
import { finalizeCall, JobWorker } from "../src/main/asr/finalize-worker.ts";
import { appRig } from "./api-helpers.ts";
import { concat, silence, speak } from "./fixtures/asr-fake.ts";
import { LogBuilder, T0 } from "./helpers.ts";

// The final pass and file jobs in a process of their own (`engine-process.ts`), with the fake
// engines. The model set here also starts a program of its own that it tells nobody about, as the
// diarizer is, and leaves a file in the temporary folder, as the aligner does with a call's audio.
// So a kill can be seen to take, or miss, everything an engine has.

const FAKE = join(import.meta.dir, "fixtures", "asr-fake.ts");
const HOST = join(import.meta.dir, "fixtures", "engine-host.ts");
let dir = "";
let spy = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "akou-engine-child-"));
  spy = join(dir, "spy-models.ts");
  writeFileSync(
    spy,
    `import { appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createModels as fake } from ${JSON.stringify(FAKE)};
export function createModels(options, model) {
  const say = (what) => appendFileSync(options.events, what + "\\n");
  const kid = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: options.apart === true,
  });
  // In a Worker the temporary folder is the machine's, and nobody would remove the file.
  writeFileSync(join(Bun.isMainThread ? tmpdir() : dirname(options.events), "unit.wav"), "audio");
  say(["engine", process.pid, Bun.isMainThread, kid.pid, tmpdir()].join(" "));
  // As llama-server's pid goes to the host.
  if (options.report) process.send({ k: "message", m: { type: "child", pid: kid.pid, alive: true } });
  // Linux and macOS keep a crashed process until its memory is dumped, 20 s and more on some
  // machines, so there it is killed.
  if (options.crash && process.platform === "win32") process.abort();
  if (options.crash) process.kill(process.pid, "SIGKILL");
  const m = fake(options, model);
  const prepare = m.prepare.bind(m);
  m.prepare = (list) => {
    say("load " + process.pid);
    const p = prepare(list);
    say("loaded " + process.pid);
    return p;
  };
  return m;
}
`,
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const workers: JobWorker[] = [];
const specs: Spec[] = [];
/** What a test started and has not seen gone. A pid that was seen gone may be a stranger's by now. */
const pids = new Set<number>();
const known = new Set<string>();
afterEach(() => {
  for (const w of workers.splice(0)) w.cancel();
  for (const s of specs.splice(0)) engines(s);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone, as it should be.
    }
  }
  pids.clear();
});

interface Spec {
  kind: "module";
  path: string;
  model: string;
  options: { events: string } & Record<string, unknown>;
}

let n = 0;
function spec(options: Record<string, unknown> = {}): Spec {
  const events = join(dir, `events-${n++}`);
  const s: Spec = {
    kind: "module",
    path: spy,
    model: "fake-parakeet",
    options: { events, ...options },
  };
  specs.push(s);
  return s;
}

function worker(s: Spec, host?: "worker" | "child"): JobWorker {
  const w = new JobWorker(s, undefined, 400, host);
  workers.push(w);
  return w;
}

interface Engine {
  pid: number;
  main: boolean;
  kid: number;
  tmp: string;
}

const lines = (s: Spec) =>
  existsSync(s.options.events) ? readFileSync(s.options.events, "utf8").split("\n") : [];

/** The engines `s` started. The clean-up ends what is new here, unless another app ends them (`theirs`). */
function engines(s: Spec, theirs = false): Engine[] {
  return lines(s)
    .slice(0, -1)
    .filter((l) => l.startsWith("engine "))
    .map((l) => {
      const [, pid, main, kid, ...tmp] = l.split(" ");
      const e = { pid: Number(pid), main: main === "true", kid: Number(kid), tmp: tmp.join(" ") };
      const id = `${s.options.events} ${l}`;
      if (!theirs && !known.has(id)) {
        known.add(id);
        if (e.main) pids.add(e.pid);
        pids.add(e.kid);
      }
      return e;
    });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(cond: () => boolean, ms = 10_000): Promise<boolean> {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) return false;
    await Bun.sleep(10);
  }
  return true;
}

/** The engine that has loaded its model and is decoding. */
async function decoding(s: Spec): Promise<Engine> {
  expect(await until(() => lines(s).some((l) => l.startsWith("loaded ")))).toBe(true);
  const e = engines(s).at(-1) as Engine;
  expect(alive(e.pid)).toBe(true);
  expect(alive(e.kid)).toBe(true);
  return e;
}

/** Nothing of `e` is left: its process, the program it started, its temporary folder. */
async function gone(e: Engine): Promise<void> {
  const left = () => [
    ...(alive(e.pid) ? ["the engine"] : []),
    ...(alive(e.kid) ? ["the program it started"] : []),
    ...(existsSync(e.tmp) ? ["its temporary folder"] : []),
  ];
  await until(() => left().length === 0);
  expect(left()).toEqual([]);
  pids.delete(e.pid);
  pids.delete(e.kid);
}

/** Windows ends an engine at one moment with its app, and the next engine removes its folder. */
async function sweep(): Promise<void> {
  if (process.platform !== "win32") return;
  const w = worker(spec(), "child");
  await w.run(input());
  // Windows gives a pid out again at once, so this one may have that of an engine that is gone.
  w.close();
}

const clip = () => concat(silence(0.3), speak(["deploy", "today"]), silence(0.5));
const input = (samples = clip()) => ({ samples, diarize: false, decode: null });
const text = (r: { segments: { text: string }[] }) => r.segments.map((x) => x.text).join(" ");

describe("the switch between a Worker and a process", () => {
  test("a Worker unless AKOU_ENGINE_HOST says child", async () => {
    expect(engineHost({})).toBe("worker");
    expect(engineHost({ AKOU_ENGINE_HOST: "" })).toBe("worker");
    expect(engineHost({ AKOU_ENGINE_HOST: "yes" })).toBe("worker");
    expect(engineHost({ AKOU_ENGINE_HOST: "child" })).toBe("child");
    const s = spec();
    expect(text(await worker(s).run(input()))).toBe("deploy today");
    // This process, in another thread.
    expect(engines(s)).toMatchObject([{ pid: process.pid, main: false }]);
  });
});

describe("a file job in a process of its own", () => {
  test("tells its progress while it decodes, not at the end", async () => {
    const samples = concat(clip(), silence(3), clip(), silence(3), clip());
    let first = Number.NaN;
    const job = worker(spec({ slowMs: 1200 }), "child").run({
      ...input(samples),
      progress: (p) => {
        if (p.done_s > 0 && Number.isNaN(first)) first = performance.now();
      },
    });
    expect(text(await job)).toBe("deploy today deploy today deploy today");
    // Two more pieces are decoded after the first figure.
    expect(performance.now() - first).toBeGreaterThan(2000);
  });

  test("gives the Worker's result, on audio longer than one piece, and keeps the engine", async () => {
    // Words in the first and in the last piece, so a piece lost or out of place changes the text.
    const long = () =>
      concat(clip(), silence(PIECE_SAMPLES / 16_000 + 3), speak(["new", "box"]), silence(0.5));
    expect(long().length).toBeGreaterThan(PIECE_SAMPLES);
    const s = spec({ words: true });
    const w = worker(s, "child");
    const samples = long();
    const got = await w.run(input(samples));
    // Emptied here, as a transfer to a Worker does: the audio is not held twice.
    expect(samples.length).toBe(0);
    const want = await worker(spec({ words: true }), "worker").run(input(long()));
    expect(text(got)).toBe("deploy today new box");
    const same = ({ stages: _, decode_s: __, ...r }: typeof got) => r;
    expect(same(got)).toEqual(same(want));
    expect(text(await w.run(input()))).toBe("deploy today");
    const ran = engines(s);
    expect(ran).toMatchObject([{ main: true }]);
    expect(ran[0]?.pid).not.toBe(process.pid);
    w.close();
    await gone(ran[0] as Engine);
  }, 30_000);

  test("a cancel in the middle of a load takes the engine and all it started", async () => {
    const s = spec({ loadMs: 60_000 });
    const w = worker(s, "child");
    const run = w.run(input());
    expect(await until(() => lines(s).some((l) => l.startsWith("load ")))).toBe(true);
    const e = engines(s)[0] as Engine;
    expect(existsSync(join(e.tmp, "unit.wav"))).toBe(true);
    const t = performance.now();
    w.cancel("the job was deleted");
    await expect(run).rejects.toThrow("the job was deleted");
    expect(performance.now() - t).toBeLessThan(1000);
    await gone(e);
  }, 30_000);

  test("an engine killed in the middle of a job fails that job only", async () => {
    const s = spec({ slowMs: 60_000 });
    const w = worker(s, "child");
    const run = w.run(input()).then(
      () => "done",
      (e: Error) => e.message,
    );
    const e = await decoding(s);
    process.kill(e.pid, "SIGKILL");
    expect(await run).toContain("the speech engine's process ended");
    await gone(e);
    const fast = spec();
    expect(text(await w.run({ ...input(), models: fast }))).toBe("deploy today");
    expect(engines(fast)[0]?.pid).not.toBe(e.pid);
  }, 30_000);

  test("a helper the engine never reported ends with an engine that crashes", async () => {
    const run = async (options: Record<string, unknown>) => {
      const s = spec({ crash: true, ...options });
      const w = worker(s, "child");
      await expect(w.run(input())).rejects.toThrow("the speech engine's process ended");
      return engines(s)[0] as Engine;
    };
    await gone(await run({}));
    // Positive control: one started apart from the engine lives on, so a survivor would be seen.
    const apart = await run({ apart: true });
    await Bun.sleep(1000);
    expect(alive(apart.pid)).toBe(false);
    expect(alive(apart.kid)).toBe(true);
  }, 30_000);

  test("an engine killed between two jobs is replaced", async () => {
    const s = spec();
    const w = worker(s, "child");
    await w.run(input());
    const [e] = engines(s) as [Engine];
    process.kill(e.pid, "SIGKILL");
    // The host must have seen it go: its folder is removed then.
    expect(await until(() => !existsSync(e.tmp))).toBe(true);
    await gone(e);
    expect(text(await w.run(input()))).toBe("deploy today");
    expect(engines(s)).toHaveLength(2);
  }, 30_000);

  test("a build the killed engine was unpacking is removed, and no other", async () => {
    const build = join(dir, "build");
    const s = spec({ slowMs: 60_000 });
    const w = worker(s, "child");
    const final = {
      kind: "llama-server",
      engine: "q",
      model: "",
      mmproj: "",
      accelerator: "cpu",
      // Never run: only the folder is read. `command` keeps the build from being unpacked.
      command: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
      build: { dir: build, archives: [], platform: "" },
    } as const;
    const models: ModelSpec = { ...s, final };
    expect(unpackDirs(models)).toEqual([build]);
    const gpu = { dir: `${build}-gpu`, archives: [], platform: "" };
    expect(unpackDirs({ ...models, liveGpu: { model: "", build: gpu } })).toEqual([build, gpu.dir]);
    const run = w.run({ ...input(), models }).catch(() => {});
    expect(await until(() => engines(s).length > 0)).toBe(true);
    const e = engines(s)[0] as Engine;
    mkdirSync(join(build, `bin.${e.pid}.1.tmp`), { recursive: true });
    mkdirSync(join(build, `bin.${e.pid + 1}.1.tmp`));
    w.cancel();
    await run;
    await gone(e);
    await until(() => readdirSync(build).length === 1);
    expect(readdirSync(build)).toEqual([`bin.${e.pid + 1}.1.tmp`]);
  }, 30_000);

  test("50 cancels at random moments leave the app up, no bigger, and nothing behind", async () => {
    const s = spec({ loadMs: 150, slowMs: 700 });
    // Its app ends what it finds left.
    specs.pop();
    const p = Bun.spawn([process.execPath, HOST, "cancels", JSON.stringify(s)], {
      stdout: "pipe",
      stderr: "inherit",
    });
    const out = await new Response(p.stdout).text();
    expect(await p.exited).toBe(0);
    const said = out.trim().split("\n");
    expect(said).toHaveLength(1);
    const r = JSON.parse(said[0] as string);
    console.log(`50 cancels: ${said[0]}`);
    // The cancels fell on both sides of the load, so both were tried.
    expect(r.landed.load).toBeGreaterThan(0);
    expect(r.landed.decode).toBeGreaterThan(0);
    // Counted by the app itself while it is up: once it goes, its engines go anyway, and on Windows
    // some of these pids soon belong to other programs.
    expect(r.left).toBe(0);
    expect(r.kept).toBe(0);
    expect(r.grewMb).toBeLessThan(20);
    expect(r.next).toEqual(["deploy today"]);
    await sweep();
    const all = engines(s, true);
    await gone(all.at(-1) as Engine);
    expect(all.filter((e) => existsSync(e.tmp))).toEqual([]);
  }, 120_000);

  /** A folder an engine of the app `pid` had, with a call's audio in it. */
  function folder(pid: number, name = `akou-engine-${pid}-`): string {
    const d = mkdtempSync(join(tmpdir(), name));
    writeFileSync(join(d, "unit.wav"), "audio");
    return d;
  }
  async function deadPid(): Promise<number> {
    const app = Bun.spawn([process.execPath, "-e", ""]);
    await app.exited;
    return app.pid;
  }

  test("the folder of an engine whose app is gone is removed, and no other", async () => {
    const pid = await deadPid();
    const dead = folder(pid);
    // Of an app that runs, of another program with a like name, and a link, which is no folder.
    const others = [folder(process.pid), folder(pid, `akou-engine-${pid}x-`)];
    const link = join(tmpdir(), `akou-engine-${pid}-linked`);
    symlinkSync(others[1] as string, link, process.platform === "win32" ? "junction" : "dir");
    try {
      await worker(spec(), "child").run(input());
      expect(await until(() => !existsSync(dead))).toBe(true);
      await Bun.sleep(200);
      expect(others.map((d) => existsSync(join(d, "unit.wav")))).toEqual([true, true]);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(link, { force: true });
      for (const d of others) rmSync(d, { recursive: true, force: true });
    }
  });

  /**
   * Makes `d` one that cannot be removed, until the function it returns is called: on Windows a
   * program runs in it, elsewhere a folder in it lets nothing go.
   */
  async function hold(d: string): Promise<() => Promise<void>> {
    const inner = join(d, "held");
    mkdirSync(inner);
    writeFileSync(join(inner, "f"), "");
    if (process.platform !== "win32") {
      chmodSync(inner, 0o555);
      return async () => chmodSync(inner, 0o755);
    }
    const p = Bun.spawn([process.execPath, "-e", "console.log(1); setInterval(() => {}, 1000)"], {
      cwd: inner,
      stdout: "pipe",
    });
    await p.stdout.getReader().read();
    return async () => {
      p.kill();
      await p.exited;
    };
  }

  test("such a folder that a program still holds is removed once it is let go", async () => {
    const dead = folder(await deadPid());
    const release = await hold(dead);
    try {
      await removeOrphans();
      expect(existsSync(dead)).toBe(true);
    } finally {
      await release();
    }
    expect(await until(() => !existsSync(dead), 3000)).toBe(true);
  }, 30_000);

  test("a build the killed engine was unpacking is removed once it is let go", async () => {
    const build = join(dir, "held-build");
    const module = join(dir, "idle.ts");
    writeFileSync(module, "setInterval(() => {}, 1000);\n");
    const child = new EngineChild(pathToFileURL(module));
    pids.add(child.pid as number);
    child.unpacks = [build];
    const half = join(build, `bin.${child.pid}.1.tmp`);
    mkdirSync(half, { recursive: true });
    const release = await hold(half);
    // The first try, which the engine's end starts, must have failed before the folder is let go.
    let failed = 0;
    const rm = fsp.rm;
    const removals = spyOn(fsp, "rm").mockImplementation((async (...a: Parameters<typeof rm>) => {
      try {
        await rm(...a);
      } catch (err) {
        if (a[0] === half) failed++;
        throw err;
      }
    }) as typeof rm);
    try {
      child.terminate();
      expect(await until(() => !alive(child.pid as number))).toBe(true);
      pids.delete(child.pid as number);
      expect(await until(() => failed > 0)).toBe(true);
      expect(existsSync(half)).toBe(true);
    } finally {
      removals.mockRestore();
      await release();
    }
    expect(await until(() => !existsSync(half), 3000)).toBe(true);
  }, 30_000);

  test("a folder that stays held does not keep a process that is done alive", async () => {
    const dead = folder(await deadPid());
    const release = await hold(dead);
    try {
      const module = join(import.meta.dir, "..", "src", "main", "asr", "engine-process.ts");
      const code = `import { removeOrphans } from ${JSON.stringify(module)}; await removeOrphans(); console.log("tried");`;
      const p = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "inherit" });
      const { value } = await p.stdout.getReader().read();
      const t = performance.now();
      expect(new TextDecoder().decode(value).trim()).toBe("tried");
      expect(await p.exited).toBe(0);
      // All its tries would take 5 s.
      expect(performance.now() - t).toBeLessThan(2500);
      expect(existsSync(dead)).toBe(true);
    } finally {
      await release();
      rmSync(dead, { recursive: true, force: true });
    }
  }, 30_000);

  test("the app removes such a folder at its start, with the switch off", async () => {
    expect(process.env.AKOU_ENGINE_HOST).toBeUndefined();
    const dead = folder(await deadPid());
    const rig = await appRig();
    try {
      expect(await until(() => !existsSync(dead))).toBe(true);
    } finally {
      await rig.close();
    }
  }, 30_000);

  test("a hard kill of the app takes a busy engine and all it started", async () => {
    const s = spec({ slowMs: 60_000 });
    const app = Bun.spawn([process.execPath, HOST, "hold", JSON.stringify(s)], {
      stdout: "ignore",
      stderr: "inherit",
    });
    const e = await decoding(s);
    app.kill("SIGKILL");
    await app.exited;
    await sweep();
    await gone(e);
  }, 30_000);
});

describe("an engine process that does not do its part", () => {
  /** A process that lives and answers nothing. */
  function deaf(pieceMs?: number): { child: EngineChild; errors: string[] } {
    const path = join(dir, "deaf.ts");
    writeFileSync(path, `process.on("message", () => {});\nsetInterval(() => {}, 1000);\n`);
    const child = new EngineChild(pathToFileURL(path), pieceMs);
    pids.add(child.pid as number);
    const errors: string[] = [];
    child.onerror = (e) => errors.push(e.message);
    return { child, errors };
  }

  test("one that confirms no audio is killed, and the job fails once", async () => {
    const { child, errors } = deaf(1000);
    const samples = clip();
    child.postMessage({ type: "job", samples });
    expect(await until(() => errors.length > 0, 5000)).toBe(true);
    expect(errors[0]).toContain("no answer in 1 s");
    // Not held for a job that is over.
    expect(await until(() => samples.length === 0)).toBe(true);
    expect(await until(() => !alive(child.pid as number))).toBe(true);
    await Bun.sleep(200);
    expect(errors).toHaveLength(1);
  });

  test("a message that cannot be sent fails the job", async () => {
    const { child, errors } = deaf();
    const samples = clip();
    // Emptied by someone else: there is nothing to send.
    (samples.buffer as ArrayBuffer).transfer(0);
    child.postMessage({ type: "job", samples });
    expect(await until(() => errors.length > 0, 3000)).toBe(true);
    expect(errors[0]).toContain("took no job");
    expect(await until(() => !alive(child.pid as number))).toBe(true);
    expect(errors).toHaveLength(1);
  });

  test("one that cannot have its temporary folder fails the job, and nothing is thrown", async () => {
    const names = ["TMPDIR", "TMP", "TEMP"];
    const before = names.map((n) => process.env[n]);
    const w = worker(spec(), "child");
    let run: Promise<unknown>;
    for (const n of names) process.env[n] = join(dir, "no-such-folder");
    try {
      run = w.run(input());
    } finally {
      for (const [i, n] of names.entries()) {
        if (before[i] === undefined) delete process.env[n];
        else process.env[n] = before[i];
      }
    }
    await expect(run).rejects.toThrow("the speech engine's process did not start");
    expect(text(await w.run(input()))).toBe("deploy today");
  });

  test("a kill that the system refuses does not stop the rest", async () => {
    const real = process.kill.bind(process);
    const refuse = () => {
      throw Object.assign(new Error("kill EACCES"), { code: "EACCES" });
    };
    const refused = (child: EngineChild) =>
      Object.defineProperty((child as unknown as { proc: object }).proc, "kill", { value: refuse });
    // macOS and Linux try the group first.
    const group = spyOn(process, "kill").mockImplementation((pid, signal) =>
      pid < 0 ? refuse() : real(pid, signal),
    );
    try {
      const told = deaf().child;
      refused(told);
      told.terminate();
      expect(told.ended).toBe(true);
      const { child, errors } = deaf(300);
      refused(child);
      child.postMessage({ type: "job", samples: clip() });
      expect(await until(() => errors.length > 0, 3000)).toBe(true);
      expect(errors[0]).toContain("no answer in 0.3 s");
      expect(child.ended).toBe(true);
    } finally {
      group.mockRestore();
    }
  });

  // The id is free once the process is reaped, so a second signal may reach another program.
  test.skipIf(process.platform === "win32")(
    "a process group is signalled once (POSIX only)",
    async () => {
      const kill = process.kill;
      const groups: number[] = [];
      process.kill = (pid, signal) => {
        if (pid < 0) groups.push(pid);
        return kill.call(process, pid, signal);
      };
      try {
        const told = deaf().child;
        told.terminate();
        expect(await until(() => !alive(told.pid as number))).toBe(true);
        await Bun.sleep(200);
        expect(groups).toEqual([-(told.pid as number)]);
        // One that dies by itself is not signalled before, and may have left helpers in its group.
        const { child, errors } = deaf();
        kill.call(process, child.pid as number, "SIGKILL");
        expect(await until(() => errors.length > 0)).toBe(true);
        expect(groups.slice(1)).toEqual([-(child.pid as number)]);
      } finally {
        process.kill = kill;
      }
    },
  );
});

// On Windows this holds for a helper that is itself a Bun program, as here, and for no other: what
// another program starts is not in Bun's job object, and lives on.
describe("what an engine's helper started goes with it (Windows: when the helper runs on Bun)", () => {
  const ENGINE = JSON.stringify(
    join(import.meta.dir, "..", "src", "main", "asr", "engine-process.ts"),
  );
  let n = 0;
  /** An engine whose helper has started a program of its own; `mute`: it confirms no audio. */
  function deep(mute = false): { module: string; out: string } {
    const out = join(dir, `deep-${n}`);
    const module = join(dir, `deep-${n++}.ts`);
    const idle = "setInterval(() => {}, 1000);";
    const start = (code: string) =>
      `Bun.spawn([process.execPath, "-e", ${JSON.stringify(code)}], { stdio: ["ignore", "ignore", "ignore"] })`;
    const kid = `const c = ${start(idle)}; require("node:fs").writeFileSync(${JSON.stringify(out)}, process.pid + " " + c.pid + "."); ${idle}`;
    writeFileSync(
      module,
      `import { serveEngineChild } from ${ENGINE};\n${start(kid)};\n${mute ? 'process.on("message", () => {});' : "serveEngineChild(() => {});"}\n${idle}\n`,
    );
    return { module, out };
  }
  const written = (out: string) => existsSync(out) && readFileSync(out, "utf8").endsWith(".");
  /** The helper and the program it started, both running. */
  async function helpers(out: string): Promise<number[]> {
    expect(await until(() => written(out))).toBe(true);
    const both = readFileSync(out, "utf8").split(" ").map(Number.parseFloat);
    for (const pid of both) pids.add(pid);
    expect(both.map(alive)).toEqual([true, true]);
    return both;
  }
  async function allGone(all: number[]): Promise<void> {
    await until(() => !all.some(alive));
    expect(all.map(alive)).toEqual(all.map(() => false));
    for (const pid of all) pids.delete(pid);
  }
  function engine(mute = false, pieceMs?: number) {
    const { module, out } = deep(mute);
    const child = new EngineChild(pathToFileURL(module), pieceMs);
    pids.add(child.pid as number);
    return { child, out };
  }

  test("a cancel", async () => {
    const { child, out } = engine();
    const both = await helpers(out);
    child.terminate();
    await allGone([child.pid as number, ...both]);
  }, 30_000);

  test("a timeout", async () => {
    const { child, out } = engine(true, 500);
    const both = await helpers(out);
    child.postMessage({ samples: new Float32Array(16) });
    await allGone([child.pid as number, ...both]);
  }, 30_000);

  test("an engine that dies", async () => {
    const { child, out } = engine();
    const both = await helpers(out);
    process.kill(child.pid as number, "SIGKILL");
    await allGone([child.pid as number, ...both]);
  }, 30_000);

  test.each(["quits", "is killed"])(
    "an app that %s",
    async (how) => {
      const { module, out } = deep();
      const app = join(dir, `app-${n++}.ts`);
      writeFileSync(
        app,
        `import { existsSync } from "node:fs";
import { EngineChild } from ${ENGINE};
const c = new EngineChild(new URL(${JSON.stringify(pathToFileURL(module).href)}));
console.log(c.pid);
setInterval(() => {
  if (!existsSync(${JSON.stringify(`${out}.quit`)})) return;
  c.terminate();
  process.exit(0);
}, 20);
`,
      );
      const p = Bun.spawn([process.execPath, app], { stdout: "pipe", stderr: "inherit" });
      // One line; the pipe itself stays open for as long as an engine lives.
      const reader = p.stdout.pipeThrough(new TextDecoderStream()).getReader();
      let said = "";
      while (!said.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        said += value;
      }
      const pid = Number(said);
      pids.add(pid);
      const both = await helpers(out);
      if (how === "quits") writeFileSync(`${out}.quit`, "");
      else p.kill("SIGKILL");
      await p.exited;
      await allGone([pid, ...both]);
    },
    30_000,
  );
});

// A pid goes to another program once the first has gone, on Windows at once. So the app signals no
// helper by its pid, alive or not: the engine's end takes it. On macOS and Linux that is the kill of
// the group (a negative pid). For `taskkill` the engine ends by itself at the worst moment: after the
// app decided to kill it, and before the kill has looked its pid up.
test("no kill is given a pid that may be another program's", async () => {
  const late: string[] = [];
  const kill = process.kill.bind(process);
  const start = Bun.spawn;
  const spawned = spyOn(Bun, "spawn").mockImplementation(((cmd: string[], o: object) => {
    if (cmd[0] !== "taskkill") return start(cmd, o);
    const pid = Number(cmd[2]);
    kill(pid, "SIGKILL");
    while (alive(pid)) Bun.sleepSync(5);
    late.push(`taskkill, on an engine that had ended`);
    return start(["cmd", "/c", "exit"], o);
  }) as typeof Bun.spawn);
  const killed = spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (signal !== 0 && pid > 0) late.push(`${signal}, by a pid`);
    return kill(pid, signal);
  });
  try {
    // Cancelled in the middle of a job.
    const s = spec({ slowMs: 60_000, report: true });
    const w = worker(s, "child");
    const run = w.run(input()).catch(() => {});
    const busy = await decoding(s);
    w.cancel();
    await run;
    await gone(busy);
    // Ended by itself, with a helper it had reported.
    const t = spec({ report: true });
    const v = worker(t, "child");
    await v.run(input());
    const idle = engines(t)[0] as Engine;
    kill(idle.pid, "SIGKILL");
    expect(await until(() => !existsSync(idle.tmp))).toBe(true);
    await gone(idle);
  } finally {
    spawned.mockRestore();
    killed.mockRestore();
  }
  expect(late).toEqual([]);
}, 30_000);

describe("a call's final pass in a process of its own", () => {
  function call(name: string) {
    const folder = join(dir, name);
    mkdirSync(folder, { recursive: true });
    const b = new LogBuilder();
    b.created();
    b.partStarted(1, T0);
    b.partEnded(1, "stop", 12);
    b.add({ type: "call.ended", reason: "stop" });
    writeFileSync(
      join(folder, EVENTS_FILE),
      b.events.map((e) => `${JSON.stringify(e)}\n`).join(""),
    );
    const recorded: EventDraft[] = [];
    const words = ["hello", "world", "deploy", "today"];
    const mic = concat(...words.flatMap((w) => [silence(1), speak([w])]), silence(1));
    const audio = {
      kind: "module" as const,
      path: FAKE,
      options: { parts: { 1: { mic, call: silence(mic.length / 16_000) } } },
    };
    const target = {
      dir: folder,
      record: (d: EventDraft) => {
        recorded.push(d);
        return null;
      },
      holdWriter: () => () => {},
    };
    return { recorded, audio, target };
  }

  test("writes the Worker's events, and the engine goes with the pass", async () => {
    const run = async (host: "worker" | "child") => {
      const c = call(`final-${host}`);
      const s = spec();
      const out = await finalizeCall(c.target, { models: s, audio: c.audio, host });
      expect(out.ok).toBe(true);
      const lasting = c.recorded.map((d) => ({ ...d, decode_s: 0, id: "", seconds: 0 }));
      return { lasting, engine: engines(s)[0] as Engine };
    };
    const child = await run("child");
    const inWorker = await run("worker");
    expect(child.engine.main).toBe(true);
    expect(inWorker.engine.main).toBe(false);
    expect(child.lasting.filter((d) => d.type === "seg").length).toBeGreaterThan(0);
    expect(child.lasting).toEqual(inWorker.lasting);
    await gone(child.engine);
  }, 30_000);

  test("a pass past its budget is killed and recorded as a timeout", async () => {
    const c = call("final-late");
    const s = spec({ slowMs: 60_000 });
    const run = finalizeCall(c.target, {
      models: s,
      audio: c.audio,
      host: "child",
      budgetMs: 4000,
    });
    const e = await decoding(s);
    expect((await run).ok).toBe(false);
    expect(c.recorded.filter((d) => d.type === "final.failed")).toMatchObject([
      { step: "timeout" },
    ]);
    await gone(e);
  }, 30_000);
});
