/**
 * The side pane's text size and width (WINDOW W6.29, W6.30): one size scales everything in it, its
 * edge drags within limits, both are kept, and the transcript keeps its own font and its room.
 */

import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { tempDir } from "../helpers.ts";
import { seedCall, standardCall, T0, UI_TIMEOUT, uiRig, until } from "./rig.ts";

const LONG = "a note that is long enough to take more than one row in the side pane of the window";

async function withPane(fn: (page: Page, id: string) => Promise<void>): Promise<void> {
  const t = tempDir("akou-ui-");
  const id = seedCall(t.dir, (b) => {
    standardCall(b);
    const note = (n: number, text: string, by: string, from?: "fix") =>
      b.add({
        type: "note",
        id: `n000${n}`,
        rev: 1,
        text,
        w: T0 + n * 1000,
        afterSeq: 3,
        by,
        ...(from ? { from } : {}),
      } as never);
    note(1, `[] ${LONG}`, "user");
    note(2, LONG, "agent:claude-code");
    note(3, `[] ${LONG}`, "agent:claude-code");
    note(4, "Fixed: versal -> Vercel", "user", "fix");
    b.add({ type: "ask", id: "q0001", q: "What did Ben say?", by: "user" });
    b.add({
      type: "answer",
      ask: "q0001",
      text: "Ben wants to move the build [#l000002].",
      cites: ["l000002"],
      model: "fake",
      pack: { mode: "whole", tokens: 100 },
    });
  }).id;
  const rig = await uiRig({ home: t.dir });
  try {
    const page = await rig.open(id);
    page.setDefaultTimeout(5000);
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.waitForSelector("#notes .note >> nth=1");
    await page.waitForSelector("#ask-out .a-card");
    await fn(page, id);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

/** Every kind of text in the pane. */
const TEXTS = [
  "#ask-input",
  "#ask-out .question",
  "#ask-out .answer",
  "#ask-out .lbl",
  "#ask-out button.cite",
  "#ask-out .fold-word",
  "#note-authors span",
  "#note-filter button",
  "#notes-count",
  "#notes .note-text",
  "#notes .gutter",
  "#notes .author",
  "#note-input",
  "#note-hints",
  "#note-hints code",
  "#ask-row .ask-route",
];
const sizes = (page: Page) =>
  page.evaluate(
    (all) =>
      all.map((s) => {
        const el = document.querySelector(s);
        if (!el) throw new Error(`no ${s}`);
        return Number.parseFloat(getComputedStyle(el).fontSize);
      }),
    TEXTS,
  );
const rowFont = (page: Page) => page.$eval("#lines .row", (el) => getComputedStyle(el).fontSize);
const width = async (page: Page, sel = "#side") =>
  Math.round((await page.locator(sel).boundingBox())?.width ?? 0);
const press = async (page: Page, sel: string, n: number) => {
  for (let i = 0; i < n; i++) await page.dispatchEvent(sel, "click");
};
async function drag(page: Page, dx: number): Promise<void> {
  const b = await page.locator("#side-edge").boundingBox();
  if (!b) throw new Error("no edge");
  const [x, y] = [b.x + b.width / 2, b.y + 300];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
}

describe("[W6.29] the side pane's text size", () => {
  test(
    "15 px at first; the buttons scale every text in the pane together, within limits, and it is kept",
    async () => {
      await withPane(async (page) => {
        const base = await sizes(page);
        expect(base[TEXTS.indexOf("#notes .note-text")]).toBe(15);
        const transcript = await rowFont(page);
        const box = () =>
          page.$eval("#notes .note.action .tick", (el) => el.getBoundingClientRect().width);
        const box15 = await box();
        await page.click("#side-larger");
        for (const [i, px] of (await sizes(page)).entries())
          expect(px / (base[i] as number), TEXTS[i]).toBeCloseTo(16 / 15, 2);
        await press(page, "#side-larger", 20);
        for (const [i, px] of (await sizes(page)).entries())
          expect(px / (base[i] as number), TEXTS[i]).toBeCloseTo(22 / 15, 2);
        expect((await box()) / box15).toBeCloseTo(22 / 15, 1);
        expect(await page.locator("#side-larger").getAttribute("aria-disabled")).toBe("true");
        // Nothing runs out of the pane at the largest.
        expect(
          await page.$eval("#side", (el) => {
            const edge = el.getBoundingClientRect().right;
            return [...el.querySelectorAll("*")]
              .filter((x) => !x.closest(".vh") && x.getBoundingClientRect().right > edge + 1)
              .map((x) => x.id || x.className.toString());
          }),
        ).toEqual([]);
        await press(page, "#side-smaller", 20);
        expect((await sizes(page))[TEXTS.indexOf("#notes .note-text")]).toBe(12);
        expect(await page.locator("#side-smaller").getAttribute("aria-disabled")).toBe("true");
        await press(page, "#side-larger", 6);
        await page.reload();
        await page.waitForSelector("#notes .note >> nth=1");
        expect((await sizes(page))[TEXTS.indexOf("#notes .note-text")]).toBe(18);
        // A size from outside the limits is not taken.
        await page.evaluate(() => localStorage.setItem("akou.side.size", "90"));
        await page.reload();
        await page.waitForSelector("#notes .note >> nth=1");
        expect((await sizes(page))[TEXTS.indexOf("#notes .note-text")]).toBe(15);
        expect(await rowFont(page)).toBe(transcript);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "+ and - stay the transcript's keys, and the note box fits its text again at a new size",
    async () => {
      await withPane(async (page) => {
        const before = Number.parseFloat(await rowFont(page));
        await page.focus("#side-larger");
        await page.keyboard.press("+");
        expect(Number.parseFloat(await rowFont(page))).toBe(before + 2);
        expect((await sizes(page))[TEXTS.indexOf("#notes .note-text")]).toBe(15);
        await page.fill("#note-input", `${LONG}, and then some more words`);
        const box = () =>
          page.$eval("#note-input", (el) => ({ h: el.clientHeight, all: el.scrollHeight }));
        const small = await box();
        await press(page, "#side-larger", 7);
        const large = await box();
        expect(large.h).toBeGreaterThan(small.h);
        expect(large.all).toBeLessThanOrEqual(large.h + 1);
      });
    },
    UI_TIMEOUT,
  );
});

describe("the text of a note has the row's width", () => {
  test(
    "an agent's note, a fix's and an action take the row's whole width, in a normal and a narrow window",
    async () => {
      await withPane(async (page) => {
        for (const width of [1440, 900]) {
          await page.setViewportSize({ width, height: 860 });
          const rows = await page.$$eval("#notes .note", (all) =>
            all.map((n) => {
              const box = n.getBoundingClientRect();
              const text = n.querySelector(".note-body") as HTMLElement;
              const lead = n.querySelector(".tick, .mark")?.getBoundingClientRect().width ?? 0;
              const t = text.getBoundingClientRect();
              return { left: t.left - box.left - lead, right: box.right - t.right };
            }),
          );
          expect(rows).toHaveLength(4);
          // Only the box and its gap stand before the text, and nothing after it.
          for (const r of rows) {
            expect(r.left).toBeLessThanOrEqual(22);
            expect(r.right).toBeLessThanOrEqual(12);
          }
        }
      });
    },
    UI_TIMEOUT,
  );
});

describe("the notes follow a new size", () => {
  test(
    "a note being edited has the note's own text size",
    async () => {
      await withPane(async (page) => {
        await press(page, "#side-larger", 7);
        await page.hover("#notes .note.human");
        await page.click("#notes .note.human .edit");
        const px = await page.$eval("#notes .note-edit", (el) => getComputedStyle(el).fontSize);
        expect(px).toBe("22px");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a draft keeps its rows when the window changes size behind Settings",
    async () => {
      await withPane(async (page) => {
        await page.fill("#note-input", `${LONG}. ${LONG}`);
        const box = () =>
          page.$eval("#note-input", (el) => ({ h: el.clientHeight, all: el.scrollHeight }));
        const before = await box();
        await page.click("#settings-open");
        await page.waitForSelector("#note-input", { state: "hidden" });
        await page.setViewportSize({ width: 1400, height: 860 });
        await page.waitForTimeout(100);
        await page.click("#calls-open");
        await page.waitForSelector("#note-input");
        await until(async () => (await box()).h === before.h, 3000, "the draft's rows");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "[W6.26] the note box growing right after a scroll does not lose the newest note",
    async () => {
      await withPane(async (page) => {
        await page.setViewportSize({ width: 1440, height: 420 });
        const gap = () =>
          page.$eval("#pane-notes", (p) => p.scrollHeight - p.scrollTop - p.clientHeight);
        await until(async () => (await gap()) <= 4, 3000, "the end");
        // The scroll event comes only at the next frame, when the pane is already shorter.
        await page.evaluate(() => {
          const pane = document.querySelector("#pane-notes") as HTMLElement;
          pane.scrollTop = 0;
          pane.scrollTop = pane.scrollHeight;
          (document.querySelector("#note-input") as HTMLElement).style.height = "110px";
        });
        await page.waitForTimeout(200);
        expect(await gap()).toBeLessThanOrEqual(4);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "[W6.26] a scroll up in the same frame as the note box growing still leaves the newest note",
    async () => {
      await withPane(async (page) => {
        await page.setViewportSize({ width: 1440, height: 420 });
        const top = () => page.$eval("#pane-notes", (p) => p.scrollTop);
        await until(async () => (await top()) > 60, 3000, "the end");
        await page.evaluate(() => {
          const pane = document.querySelector("#pane-notes") as HTMLElement;
          pane.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
          pane.scrollTop = 20;
          (document.querySelector("#note-input") as HTMLElement).style.height = "110px";
        });
        await page.waitForTimeout(200);
        expect(await top()).toBe(20);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "[W6.26] measuring a draft of several rows, on a resize or a key, does not lose the newest note",
    async () => {
      await withPane(async (page) => {
        await page.setViewportSize({ width: 1440, height: 480 });
        const gap = () =>
          page.$eval("#pane-notes", (p) => p.scrollHeight - p.scrollTop - p.clientHeight);
        await page.fill("#note-input", `${LONG}. ${LONG}`);
        await until(async () => (await gap()) <= 4, 3000, "the end");
        await page.setViewportSize({ width: 1430, height: 480 });
        await page.waitForTimeout(200);
        expect(await gap()).toBeLessThanOrEqual(4);
        await page.click("#side-larger");
        await page.waitForTimeout(200);
        expect(await gap()).toBeLessThanOrEqual(4);
        await page.focus("#note-input");
        await page.keyboard.type("ab");
        await page.waitForTimeout(200);
        expect(await gap()).toBeLessThanOrEqual(4);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "[W6.26] a note typed and sent within one frame does not lose the newest note",
    async () => {
      await withPane(async (page) => {
        await page.setViewportSize({ width: 1440, height: 560 });
        // At the largest text the empty box shows its hint in two rows, as it does at the default
        // with a wider system font: the first letter makes it one row, and Enter two again.
        await press(page, "#side-larger", 7);
        const gap = () =>
          page.$eval("#pane-notes", (p) => p.scrollHeight - p.scrollTop - p.clientHeight);
        await until(async () => (await gap()) <= 4, 3000, "the end");
        const rows = await page.evaluate(() => {
          const box = document.querySelector("#note-input") as HTMLTextAreaElement;
          const empty = box.clientHeight;
          box.value = "my note";
          box.dispatchEvent(new Event("input", { bubbles: true }));
          const typed = box.clientHeight;
          box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          return { empty, typed, sent: box.clientHeight };
        });
        // Positive control: the box did change its rows and back.
        expect([rows.typed < rows.empty, rows.sent]).toEqual([true, rows.empty]);
        await until(async () => (await page.locator("#notes .note").count()) === 5, 5000, "sent");
        await page.waitForTimeout(200);
        expect(await gap()).toBeLessThanOrEqual(4);
      });
    },
    UI_TIMEOUT,
  );
});

describe("[W6.30] the side pane's width", () => {
  test(
    "its edge drags, stops at both limits, is kept, and a double click brings the default back",
    async () => {
      await withPane(async (page) => {
        expect(await width(page)).toBe(340);
        await drag(page, -100);
        expect(await width(page)).toBe(440);
        await page.reload();
        await page.waitForSelector("#notes .note >> nth=1");
        expect(await width(page)).toBe(440);
        await drag(page, -900);
        // The transcript keeps the 704 px its composer row needs.
        expect(await width(page, "#scroller")).toBe(704);
        await drag(page, 1200);
        expect(await width(page)).toBe(256);
        expect(await page.locator("#side-edge").getAttribute("aria-valuenow")).toBe("256");
        await page.locator("#side-edge").dblclick({ position: { x: 4, y: 300 } });
        expect(await width(page)).toBe(340);
        await page.reload();
        await page.waitForSelector("#notes .note >> nth=1");
        expect(await width(page)).toBe(340);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "the arrows move the edge, Home and End go to the limits, Enter to the default",
    async () => {
      await withPane(async (page) => {
        await page.focus("#side-edge");
        await page.keyboard.press("ArrowLeft");
        expect(await width(page)).toBe(356);
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        expect(await width(page)).toBe(324);
        await page.keyboard.press("Home");
        expect(await width(page)).toBe(256);
        await page.keyboard.press("End");
        expect(await width(page)).toBe(516);
        await page.keyboard.press("Enter");
        expect(await width(page)).toBe(340);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "in a small window the pane gives way before the transcript, down to its narrowest",
    async () => {
      await withPane(async (page) => {
        for (const [window, pane, transcript] of [
          [900, 288, 452],
          [820, 276, 384],
          [800, 256, 384],
          [480, 256, 64],
        ] as const) {
          await page.setViewportSize({ width: window, height: 860 });
          // At once: the default is the stylesheet's, so no frame shows the old width.
          expect(await width(page), `pane at ${window}`).toBe(pane);
          expect(await width(page, "#scroller"), `transcript at ${window}`).toBe(transcript);
        }
        await page.setViewportSize({ width: 1440, height: 860 });
        await until(async () => (await width(page)) === 340, 3000, "the default again");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "with a larger root font the pane is as wide as its edge reports, so the first key moves it from there",
    async () => {
      await withPane(async (page) => {
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "24px";
        });
        for (const window of [1300, 1248, 1200, 1440]) {
          await page.setViewportSize({ width: window, height: 860 });
          const said = async () => Number(await page.getAttribute("#side-edge", "aria-valuenow"));
          await until(async () => (await width(page)) === (await said()), 2000, `${window} px`);
        }
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a smaller window narrows a wide pane only while it is small, and never below its default",
    async () => {
      await withPane(async (page) => {
        await page.focus("#side-edge");
        await page.keyboard.press("End");
        expect(await width(page)).toBe(516);
        await page.setViewportSize({ width: 900, height: 860 });
        await until(async () => (await width(page)) === 288, 3000, "the narrow default");
        // A press on the edge that only moves up or down is no drag, and keeps the width chosen.
        const b = await page.locator("#side-edge").boundingBox();
        await page.mouse.move((b?.x ?? 0) + 4, 300);
        await page.mouse.down();
        await page.mouse.move((b?.x ?? 0) + 4, 340);
        await page.mouse.up();
        await page.setViewportSize({ width: 1440, height: 860 });
        await until(async () => (await width(page)) === 516, 3000, "the width chosen");
      });
    },
    UI_TIMEOUT,
  );
});
