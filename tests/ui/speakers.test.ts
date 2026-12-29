/**
 * Naming a voice from its chip under the call's title (WINDOW W8.1 to W8.3, W8.7): the chip is a
 * button that opens the speaker popover, live and afterwards, and stays the same element while
 * lines arrive; the name field offers known people; a name can be cleared; and the lines akou gave
 * to no voice cannot be named as one person.
 */

import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { LogEvent } from "../../src/core/log/events.ts";
import { encodeVec } from "../../src/main/asr/speakers.ts";
import { LIVE_EMBEDDER } from "../../src/main/voices/host.ts";
import { VoiceStore, voicesPath } from "../../src/main/voices/store.ts";
import type { LogBuilder } from "../helpers.ts";
import { tempDir } from "../helpers.ts";
import {
  requestLog,
  seedCall,
  seg,
  silentWav,
  standardCall,
  T0,
  UI_TIMEOUT,
  type UiRig,
  uiRig,
  until,
} from "./rig.ts";

const chip = (spk: string) => `#people button[data-spk="${spk}"]`;
const names = (page: Page) =>
  page.$$eval("#name-options .known", (x) => x.map((n) => n.textContent));
const focusedSpk = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.spk ?? "");
const chipText = async (page: Page, spk: string) =>
  page.evaluate((sel) => document.querySelector(sel)?.textContent ?? null, `${chip(spk)} .who`);

async function speakerEvents(rig: UiRig, id: string): Promise<LogEvent[]> {
  const all: LogEvent[] = (await rig.api("GET", `/calls/${id}/events`)).body.events;
  return all.filter((e) => /^speaker\.(name|unname|merge)$/.test(e.type));
}

/** A saved call open in the window. */
async function saved(
  build: (b: LogBuilder) => void,
  fn: (page: Page, rig: UiRig, id: string) => Promise<void>,
  before?: (page: Page) => unknown,
): Promise<void> {
  const t = tempDir("akou-ui-");
  const id = seedCall(t.dir, build).id;
  const rig = await uiRig({ home: t.dir });
  try {
    const page = await rig.open(id, { before });
    await page.waitForSelector(chip("c1"));
    await fn(page, rig, id);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

/** A call being recorded, with a first line from c1 and one from c2. */
async function live(fn: (page: Page, rig: UiRig, id: string) => Promise<void>): Promise<void> {
  const t = tempDir("akou-ui-");
  const rig = await uiRig({ home: t.dir, helperArgs: ["--wav", silentWav(t.dir)] });
  try {
    const id = await rig.startCall();
    const page = await rig.open(id);
    await rig.write(id, seg("l800001", "good morning", { spk: "c1" }));
    await rig.write(id, seg("l800002", "hello", { spk: "c2" }));
    await page.waitForSelector(chip("c2"));
    await fn(page, rig, id);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

describe("the chips under the title", () => {
  test(
    "[W8.1] a click on a chip of a live call names the voice, as the user",
    async () => {
      await live(async (page, rig, id) => {
        await page.click(chip("c2"));
        await page.waitForSelector("#popover:not([hidden])");
        await page.fill("#popover input", "Ben");
        await page.keyboard.press("Enter");
        await until(async () => (await chipText(page, "c2")) === "Ben", 5000, "the chip's name");
        expect(await page.locator('#lines .row[data-id="l800002"] .who').textContent()).toBe("Ben");
        expect(await speakerEvents(rig, id)).toMatchObject([
          { type: "speaker.name", spk: "c2", name: "Ben", by: "user" },
        ]);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "[W8.2] the keyboard alone opens, names and comes back to the chip; Escape too",
    async () => {
      await saved(standardCall, async (page) => {
        expect(await page.locator(chip("c1")).getAttribute("aria-haspopup")).toBe("dialog");
        expect(await page.locator("#people").ariaSnapshot()).toMatch(/button "c1\? \d+ s"/);
        await page.focus(chip("c1"));
        await page.keyboard.press("Enter");
        await page.waitForSelector("#popover:not([hidden])");
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("INPUT");
        await page.keyboard.press("Escape");
        expect(await page.isHidden("#popover")).toBe(true);
        expect(await focusedSpk(page)).toBe("c1");
        await page.keyboard.press("Space");
        await page.waitForSelector("#popover:not([hidden])");
        await page.keyboard.type("Ben");
        await page.keyboard.press("Enter");
        await until(async () => (await chipText(page, "c1")) === "Ben", 5000, "named");
        await page.waitForSelector("#popover", { state: "hidden" });
        expect(await focusedSpk(page)).toBe("c1");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "[DK-W1] lines that arrive keep the open popover, what is typed, the focus and the chip pressed",
    async () => {
      await live(async (page, rig, id) => {
        await page.evaluate((sel) => {
          (window as unknown as { was: Element | null }).was = document.querySelector(sel);
        }, chip("c1"));
        await page.click(chip("c1"));
        await page.keyboard.type("Be");
        // c2 now speaks longest, so the chips change order, and a third voice joins them.
        await rig.write(id, {
          ...seg("l800003", "a long line", { spk: "c2" }),
          w1: Date.now() + 9000,
        } as never);
        await rig.write(id, seg("l800004", "me too", { spk: "c3" }));
        await page.waitForSelector(chip("c3"));
        expect(await page.$$eval("#people li", (x) => (x[0] as HTMLElement).dataset.spk)).toBe(
          "c2",
        );
        expect(await page.isVisible("#popover")).toBe(true);
        expect(await page.inputValue("#popover input")).toBe("Be");
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("INPUT");
        await page.keyboard.press("Escape");
        expect(await focusedSpk(page)).toBe("c1");
        // The same element all along: a press that began before the redraw still clicks.
        expect(
          await page.evaluate(
            (sel) => (window as unknown as { was: Element }).was === document.querySelector(sel),
            chip("c1"),
          ),
        ).toBe(true);
        // The focus stays on a chip that a new line moves.
        await rig.write(id, {
          ...seg("l800005", "longer", { spk: "c1" }),
          w1: Date.now() + 60_000,
        } as never);
        await until(
          () => page.$$eval("#people li", (x) => (x[0] as HTMLElement).dataset.spk === "c1"),
          5000,
          "the new order",
        );
        expect(await focusedSpk(page)).toBe("c1");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a press on any part of another chip moves the open popover there",
    async () => {
      await saved(standardCall, async (page) => {
        await page.click(chip("c1"));
        const title = () => page.locator("#popover").getAttribute("aria-label");
        expect(await title()).toBe("Speaker 1 (c1)");
        await page.locator(`${chip("c2")} .len`).hover();
        await page.mouse.down();
        // The press alone does not close it: the click that follows moves it.
        expect(await page.isVisible("#popover")).toBe(true);
        await page.mouse.up();
        expect(await title()).toBe("Speaker 2 (c2)");
        // Positive control: a press elsewhere closes it.
        await page.locator("#meta").click();
        expect(await page.isHidden("#popover")).toBe(true);
      });
    },
    UI_TIMEOUT,
  );
});

describe("[W8.3] the name field offers known people", () => {
  test(
    "names of this call, saved voices, and the call's words once typed; a click or an arrow and Enter picks",
    async () => {
      await saved(
        (b) => {
          standardCall(b);
          b.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
          b.add({ type: "vocab.add", id: "v0001", rev: 1, term: "Dana", heard: [], by: "user" });
          // A fix of one line is no name.
          b.add({
            type: "vocab.add",
            id: "v0002",
            rev: 1,
            term: "Dashboard",
            heard: [],
            by: "user",
            segs: ["l000004"],
          });
        },
        async (page, rig, id) => {
          const store = new VoiceStore(voicesPath(rig.app.configDir), { log: () => {} });
          await store.upsert("Eva", {
            model: LIVE_EMBEDDER,
            dim: 4,
            vec: Float32Array.from([1, 0, 0, 0]),
            secs: 40,
            cons: 0.8,
            call: "earlier",
            spk: "c1",
            at: new Date(T0).toISOString(),
          });
          await page.click(chip("c2"));
          await until(async () => (await names(page)).includes("Eva"), 5000, "the saved voice");
          expect(await names(page)).toEqual(["Ben (c1)", "Eva"]);
          await page.keyboard.type("Da");
          expect(await names(page)).toEqual(["Dana"]);
          // Free text and Enter: what was typed, never the offer above it.
          await page.keyboard.press("Enter");
          await until(async () => (await chipText(page, "c2")) === "Da", 5000, "free text");
          // The arrow chooses, Enter names.
          await page.click(chip("c2"));
          await page.fill("#popover input", "ev");
          await until(async () => (await names(page)).join() === "Eva", 5000, "the voices");
          await page.keyboard.press("ArrowDown");
          expect(await page.locator("#popover input").getAttribute("aria-activedescendant")).toBe(
            "name-option-0",
          );
          await page.keyboard.press("Enter");
          await until(async () => (await chipText(page, "c2")) === "Eva", 5000, "picked");
          // One click on a saved name renames your own side too.
          await page.click(chip("you"));
          await page.click("#name-options >> text=Ben");
          await until(async () => (await chipText(page, "you")) === "Ben", 5000, "clicked");
          expect((await speakerEvents(rig, id)).slice(1)).toMatchObject([
            { type: "speaker.name", spk: "c2", name: "Da" },
            { type: "speaker.name", spk: "c2", name: "Eva" },
            { type: "speaker.name", spk: "you", name: "Ben" },
          ]);
        },
      );
    },
    UI_TIMEOUT,
  );

  test(
    "picking someone who already speaks in the call merges the two, and the focus goes to their chip",
    async () => {
      await saved(
        (b) => {
          standardCall(b);
          b.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
        },
        async (page, rig, id) => {
          await page.click(chip("c2"));
          expect(await page.locator("#name-options li").textContent()).toContain("merge the two");
          // The answer comes after the merge is drawn: the chip that opened the popover is gone.
          await page.route("**/speakers/merge", async (route) => {
            const answer = await route.fetch();
            await page.waitForSelector(chip("c2"), { state: "detached" });
            await route.fulfill({ response: answer });
          });
          await page.click("#name-options >> text=Ben");
          await until(async () => (await chipText(page, "c2")) === null, 5000, "one chip");
          await page.waitForSelector("#popover", { state: "hidden" });
          expect((await speakerEvents(rig, id)).slice(1)).toMatchObject([
            { type: "speaker.merge", from: "c2", into: "c1" },
          ]);
          await until(async () => (await focusedSpk(page)) === "c1", 5000, "the focus");
          // The way back is on the chip that is left.
          await page.click(chip("c1"));
          await page.click("#popover >> text=Split off Speaker 2 (c2)");
          await until(async () => (await chipText(page, "c2")) === "c2?", 5000, "split");
        },
      );
    },
    UI_TIMEOUT,
  );
});

describe("[W8.9] the menu acts on the speaker and the call it was opened for", () => {
  const popover = (page: Page) => page.isVisible("#popover");

  test(
    "it closes when its speaker is merged or split elsewhere, so nothing in it reaches another speaker",
    async () => {
      await saved(
        (b) => {
          standardCall(b);
          b.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
          b.add({ type: "speaker.name", spk: "c2", name: "Cy", by: "user" });
        },
        async (page, rig, id) => {
          await page.click(chip("c2"));
          await rig.api("POST", `/calls/${id}/speakers/merge`, { from: "c2", into: "c1" });
          await until(async () => !(await popover(page)), 5000, "closed by the merge");
          expect(await page.locator("#toast").textContent()).toContain("merged or split");
          expect(await focusedSpk(page)).toBe("c1");
          // The group's own menu closes when a member leaves it: "Split off" would be stale.
          await page.click(chip("c1"));
          await rig.api("POST", `/calls/${id}/speakers/unmerge`, { spk: "c2" });
          await until(async () => !(await popover(page)), 5000, "closed by the split");
          expect([await chipText(page, "c1"), await chipText(page, "c2")]).toEqual(["Ben", "Cy"]);
          // Positive control: a name given elsewhere leaves the menu, and what is typed, open.
          await page.click(chip("c2"));
          await page.fill("#popover input", "Da");
          await rig.api("POST", `/calls/${id}/speakers`, { spk: "c1", name: "Eva" });
          await until(async () => (await chipText(page, "c1")) === "Eva", 5000, "renamed");
          expect(await popover(page)).toBe(true);
          expect(await page.inputValue("#popover input")).toBe("Da");
        },
      );
    },
    UI_TIMEOUT,
  );

  test(
    "opening another call closes it, by the keyboard too, and the focus stays in the sidebar",
    async () => {
      const t = tempDir("akou-ui-");
      const a = seedCall(t.dir, standardCall).id;
      const b = seedCall(t.dir, (l) => {
        standardCall(l);
        (l.events[0] as { id: string }).id = `${a.slice(0, -1)}Z`;
      }).id;
      const rig = await uiRig({ home: t.dir });
      try {
        const page = await rig.open(a);
        await page.click(chip("c1"));
        await page.fill("#popover input", "Ben");
        await page.focus(`#calls button[data-id="${b}"]`);
        await page.keyboard.press("Enter");
        await page.waitForSelector(`#calls button[data-id="${b}"][aria-current="true"]`);
        expect(await popover(page)).toBe(false);
        expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.id)).toBe(
          b,
        );
        await page.waitForSelector(chip("c1"));
        expect([await speakerEvents(rig, a), await speakerEvents(rig, b)]).toEqual([[], []]);
      } finally {
        await rig.close();
        t.cleanup();
      }
    },
    UI_TIMEOUT,
  );

  test(
    "a merge made elsewhere while the picked name is saved is kept: the menu's own merge is not sent",
    async () => {
      await saved(
        (b) => {
          standardCall(b);
          b.add({
            type: "speaker.voice",
            spk: "c1",
            name: "Ben",
            status: "named",
            score: 0.9,
            by: "app",
          });
          b.add({ type: "speaker.name", spk: "c3", name: "Eva", by: "user" });
        },
        async (page, rig, id) => {
          const asked = Promise.withResolvers<void>();
          const go = Promise.withResolvers<void>();
          await page.route("**/speakers", async (r) => {
            asked.resolve();
            await go.promise;
            await r.continue();
          });
          await page.click(chip("c2"));
          await page.selectOption("#popover select", "c1");
          await page.click("#popover >> text=Merge into");
          await asked.promise;
          await rig.api("POST", `/calls/${id}/speakers/merge`, { from: "c2", into: "c3" });
          await until(async () => !(await popover(page)), 5000, "closed by the merge");
          go.resolve();
          await until(
            async () =>
              (await page.locator("#toast").textContent())?.includes("not merged") === true,
            5000,
            "the reason",
          );
          expect((await speakerEvents(rig, id)).filter((e) => e.type === "speaker.merge")).toEqual([
            expect.objectContaining({ from: "c2", into: "c3" }),
          ]);
        },
      );
    },
    UI_TIMEOUT,
  );

  test(
    "Merge into names the others as they are called now",
    async () => {
      await saved(standardCall, async (page, rig, id) => {
        await page.click(chip("c2"));
        const option = () => page.locator('#popover option[value="c1"]').textContent();
        expect(await option()).toBe("Speaker 1 (c1)");
        await rig.api("POST", `/calls/${id}/speakers`, { spk: "c1", name: "Eva" });
        await until(async () => (await option()) === "Eva (c1)", 5000, "the new name");
      });
    },
    UI_TIMEOUT,
  );

  // The user picks Ben from Cy's menu, whichever of the two has a typed name.
  for (const [how, pick] of [
    ["offer", (page: Page) => page.click("#name-options >> text=Ben")],
    [
      "Merge into",
      async (page: Page) => {
        await page.selectOption("#popover select", "c1");
        await page.click("#popover >> text=Merge into");
      },
    ],
  ] as const) {
    test(
      `the person picked by ${how} names the merged speaker and its voice, not the name typed before`,
      async () => {
        await saved(
          (b) => {
            standardCall(b);
            const vec = (x: number[]) => encodeVec(Float32Array.from(x));
            const c = { type: "speaker.centroid", n: 9, secs: 60, cons: 0.8 } as const;
            b.add({ ...c, spk: "c1", vec: vec([1, 0, 0, 0]) });
            b.add({ ...c, spk: "c2", vec: vec([0, 1, 0, 0]) });
            b.add({
              type: "speaker.voice",
              spk: "c1",
              name: "Ben",
              status: "named",
              score: 0.9,
              by: "app",
            });
            b.add({ type: "speaker.name", spk: "c2", name: "Cy", by: "user" });
          },
          async (page, rig) => {
            const store = new VoiceStore(voicesPath(rig.app.configDir), { log: () => {} });
            await store.upsert("Ben", {
              model: LIVE_EMBEDDER,
              dim: 4,
              vec: Float32Array.from([1, 0, 0, 0]),
              secs: 40,
              cons: 0.8,
              call: "earlier",
              spk: "c1",
              at: new Date(T0).toISOString(),
            });
            await page.click(chip("c2"));
            await until(async () => (await names(page)).length > 0, 5000, "the offers");
            await pick(page);
            await until(async () => (await chipText(page, "c2")) === null, 5000, "one chip");
            await until(async () => (await chipText(page, "c1")) === "Ben", 5000, "Ben");
            await rig.app.voices?.idle();
            const kept = (await store.load(LIVE_EMBEDDER, 4)).people;
            expect(kept.map((p) => [p.name, p.exemplars.map((e) => e.spk)])).toEqual([
              ["Ben", ["c1", "c1"]],
            ]);
          },
        );
      },
      UI_TIMEOUT,
    );
  }

  test(
    "a typed name on the person picked wins over a voice name on the speaker merged into them",
    async () => {
      await saved(
        (b) => {
          standardCall(b);
          b.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
          b.add({
            type: "speaker.voice",
            spk: "c2",
            name: "Cy",
            status: "named",
            score: 0.9,
            by: "app",
          });
        },
        async (page, rig, id) => {
          await page.click(chip("c2"));
          await page.click("#name-options >> text=Ben");
          await until(async () => (await chipText(page, "c2")) === null, 5000, "one chip");
          expect(await chipText(page, "c1")).toBe("Ben");
          expect((await speakerEvents(rig, id)).slice(1)).toMatchObject([
            { type: "speaker.merge" },
          ]);
        },
      );
    },
    UI_TIMEOUT,
  );
});

describe("[DK-W1] the list of people is drawn again while one is pressed", () => {
  test(
    "a speaker event between the press and the release keeps the person pressed",
    async () => {
      await saved(
        (b) => {
          standardCall(b);
          b.add({ type: "speaker.name", spk: "c1", name: "Ben", by: "user" });
        },
        async (page, rig, id) => {
          await page.click(chip("c2"));
          await page.locator("#name-options >> text=Ben").hover();
          await page.mouse.down();
          await rig.write(id, {
            type: "speaker.name",
            spk: "c9",
            name: "Eva",
            by: "user",
          } as never);
          await until(async () => (await names(page)).includes("Eva (c9)"), 5000, "the list again");
          await page.mouse.up();
          await until(async () => (await chipText(page, "c2")) === null, 5000, "the merge");
        },
      );
    },
    UI_TIMEOUT,
  );
});

describe("[W8.7] a name can be cleared", () => {
  test(
    "Clear name puts the voice's own label back; a voice with no name offers none",
    async () => {
      await saved(standardCall, async (page, rig, id) => {
        await page.click(chip("c1"));
        expect(await page.locator("#popover .name-clear").count()).toBe(0);
        await page.fill("#popover input", "Ben");
        await page.keyboard.press("Enter");
        await until(async () => (await chipText(page, "c1")) === "Ben", 5000, "named");
        await page.waitForSelector("#popover", { state: "hidden" });
        await page.click(chip("c1"));
        await page.click("#popover .name-clear");
        await until(async () => (await chipText(page, "c1")) === "c1?", 5000, "cleared");
        await page.waitForSelector("#popover", { state: "hidden" });
        expect(await focusedSpk(page)).toBe("c1");
        expect((await speakerEvents(rig, id)).at(-1)).toMatchObject({
          type: "speaker.unname",
          spk: "c1",
          by: "user",
        });
      });
    },
    UI_TIMEOUT,
  );
});

describe("[SPK-1] the lines of no known voice are not one person", () => {
  test(
    "c? says so, from its chip and from its line, with no name field and no request",
    async () => {
      let log: ReturnType<typeof requestLog> | null = null;
      await saved(
        (b) => {
          b.created();
          b.partStarted(1, T0);
          b.seg({ id: "l000001", ch: "call", spk: "c1", w0: T0 + 1000, text: "hello" });
          b.seg({ id: "l000002", ch: "call", spk: "c?", w0: T0 + 4000, text: "yes" });
          b.partEnded(1, "stop", 8);
          b.add({ type: "call.ended", reason: "stop" });
        },
        async (page) => {
          for (const from of [chip("c?"), '#lines .row[data-id="l000002"] .who']) {
            await page.click(from);
            await page.waitForSelector("#popover:not([hidden])");
            expect(await page.locator("#popover p").textContent()).toContain("several people");
            expect(await page.locator("#popover :is(input, select, button)").count()).toBe(0);
            // The keyboard is in it, and Escape goes back to what opened it.
            expect(await page.evaluate(() => document.activeElement?.id)).toBe("popover");
            await page.keyboard.press("Escape");
            expect(await focusedSpk(page)).toBe("c?");
          }
          const posts = (log as unknown as ReturnType<typeof requestLog>).all.filter(
            (r) => r.method() === "POST" && r.url().includes("/speakers"),
          );
          expect(posts).toEqual([]);
          // Positive control: a known voice has its field, and is not offered a merge into c?.
          await page.click(chip("c1"));
          expect(await page.locator("#popover input").count()).toBe(1);
          expect(await page.locator("#popover select").count()).toBe(0);
        },
        (p) => {
          log = requestLog(p);
        },
      );
    },
    UI_TIMEOUT,
  );
});
