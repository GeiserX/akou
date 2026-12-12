/**
 * The cloud engine's row on the Settings page (src/ui/cloud-card.ts), in the window over a fake
 * `codex app-server` (tests/fixtures/fake-codex-app-server.ts): it says who gets the audio and
 * whether Codex is signed in, and its Test sends one second of quiet and shows the answer.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../helpers.ts";
import { UI_TIMEOUT, uiRig } from "./rig.ts";

const FAKE = join(import.meta.dir, "..", "fixtures", "fake-codex-app-server.ts");

async function withCodex(
  mode: string,
  fn: (page: import("playwright-core").Page, log: string) => Promise<void>,
) {
  const t = tempDir("akou-ui-cloud-");
  const log = join(t.dir, "codex.jsonl");
  const rig = await uiRig({
    home: t.dir,
    cloudCodex: [process.execPath, FAKE, `--mode=${mode}`, `--log=${log}`],
  });
  rig.shots = `settings-cloud-${mode}`;
  try {
    const page = await rig.open();
    await page.click("#settings-open");
    await page.click("#settings-go-speech");
    await page.waitForSelector("#settings-cloud");
    await fn(page, log);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

const turns = (log: string) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes('"turn/start"')).length
    : 0;

describe("the cloud engine's row on the Settings page", () => {
  test(
    "signed in: it says so and where the audio goes, and the Test shows the round trip",
    async () => {
      await withCodex("ok", async (page, log) => {
        await page.waitForSelector("#settings-cloud-standing:has-text('Signed in to Codex')");
        expect(await page.textContent("#settings-cloud-sends")).toContain(
          "sends its audio to OpenAI",
        );
        // Reading the standing sends no audio.
        expect(turns(log)).toBe(0);
        await page.click("#settings-cloud-test");
        await page.waitForSelector("#settings-cloud-result:has-text('works: answered in')");
        expect(turns(log)).toBe(1);
        // A saved cloud setting reads the standing again and drops the old Test's line. The route
        // is the window's to change; this page is a browser's, so it changes the effort.
        const effort = page.locator('select[data-key="asr.cloud.effort"]');
        if (await effort.count()) await effort.selectOption("medium");
        else await page.click("#page-settings label:has-text('Medium')");
        await page.waitForSelector("#toast:not([hidden])");
        await page.waitForFunction(
          () => document.querySelector("#settings-cloud-result")?.textContent === "",
        );
        await page.waitForSelector("#settings-cloud-standing:has-text('Signed in to Codex')");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "signed out: it says to sign in, and the Test shows the refusal as an issue",
    async () => {
      await withCodex("signed-out", async (page) => {
        await page.waitForSelector("#settings-cloud-standing.issue:has-text('codex login')");
        await page.click("#settings-cloud-test");
        await page.waitForSelector("#settings-cloud-result.issue:has-text('not signed in')");
      });
    },
    UI_TIMEOUT,
  );
});
