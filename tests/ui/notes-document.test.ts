/**
 * The notes as one document (WINDOW W6.31 to W6.34): headings with their time, the authors told
 * apart, the filter, the box that ticks an action, and the answer that folds.
 */

import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { LogEvent } from "../../src/core/log/events.ts";
import { fold } from "../../src/core/log/fold.ts";
import { renderNotes } from "../../src/main/handoff/export.ts";
import { tempDir } from "../helpers.ts";
import {
  launch,
  seedCall,
  settle,
  standardCall,
  T0,
  textContrast,
  UI_TIMEOUT,
  type UiRig,
  uiRig,
  until,
} from "./rig.ts";

const OTHER = "01J8Z6Q4M2VX0K7B3D4E5F6G7J";
const LINK = `https://example.com/${"onelongwordthatneverbreaks".repeat(8)}`;

type Seed = [text: string, by?: string, from?: "fix"];

/** Notes of two agents and the user under two headings, each kind once at least. */
const NOTES: Seed[] = [
  ["- before any heading"],
  ["# Launch"],
  ["- the build moves on Friday", "agent:claude-code"],
  ["[] Ana sends the list"],
  ["[] Ben checks the box", "agent:codex"],
  ["# Billing"],
  ["? who pays for the seats", "agent:claude-code"],
  ["plain words"],
  ["Fixed: versal -> Vercel", "user", "fix"],
];

async function withNotes(
  notes: readonly Seed[],
  fn: (page: Page, rig: UiRig, id: string) => Promise<void>,
): Promise<void> {
  const t = tempDir("akou-ui-");
  const id = seedCall(t.dir, (b) => {
    standardCall(b);
    for (const [i, [text, by, from]] of notes.entries())
      b.add({
        type: "note",
        id: nid(i + 1),
        rev: 1,
        text,
        w: T0 + i * 1000,
        afterSeq: 3,
        by: by ?? "user",
        ...(from ? { from } : {}),
      } as never);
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
  seedCall(t.dir, (b) => standardCall(b, OTHER));
  const rig = await uiRig({ home: t.dir });
  try {
    const page = await rig.open(id);
    page.setDefaultTimeout(5000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector("#lines .row >> nth=3");
    if (notes.length > 0) await page.waitForSelector("#notes .note");
    // The page has seen the size set above: a scroll by script in the same frame reads as its doing.
    await frames(page);
    await fn(page, rig, id);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

/** Two frames: the page's observers have seen every size and scroll from before. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
const nid = (n: number) => `n${String(n).padStart(4, "0")}`;
const row = (n: number) => `#notes li.note[data-id="${nid(n)}"]`;
const words = (page: Page) =>
  page.$$eval("#notes .note-text", (all) => all.map((x) => x.textContent));
const gap = (page: Page) =>
  page.$eval("#pane-notes", (p) => p.scrollHeight - p.scrollTop - p.clientHeight);
const counts = (page: Page) =>
  page.$$eval("#note-filter button", (all) =>
    all.map(
      (b) => `${b.textContent?.trim().replace(/\s+/g, " ")}${b.ariaPressed === "true" ? "*" : ""}`,
    ),
  );
const ticks = async (rig: UiRig, id: string) =>
  ((await rig.api("GET", `/calls/${id}/events`)).body.events as LogEvent[]).filter(
    (e) => e.type === "note.done",
  );
/** What runs out of the column to the right. */
const outside = (page: Page) =>
  page.$eval("#side", (el) => {
    const edge = el.getBoundingClientRect().right;
    return [...el.querySelectorAll("*")]
      .filter((x) => !x.closest(".vh") && x.getBoundingClientRect().right > edge + 1)
      .map((x) => x.id || x.className.toString());
  });

describe("[W6.31] the notes read as one document", () => {
  test(
    "a section is a heading with its time, the other times wait for hover or focus, and each leads to its moment",
    async () => {
      await withNotes(NOTES, async (page) => {
        expect(await page.$$eval("#notes h3", (all) => all.map((x) => x.textContent))).toEqual([
          "Launch",
          "Billing",
        ]);
        const shown = (sel: string) =>
          page.$eval(sel, (el) => {
            for (let e: Element | null = el; e; e = e.parentElement)
              if (Number(getComputedStyle(e).opacity) < 0.5) return false;
            return true;
          });
        await page.mouse.move(400, 400);
        expect(await shown(`${row(2)} .gutter`)).toBe(true);
        await until(async () => !(await shown(`${row(3)} .gutter`)), 3000, "the time at rest");
        await page.click(`${row(2)} .gutter`);
        await page.waitForSelector('#lines .row.flash[data-id="l000001"]');
        await page.hover(row(3));
        await until(() => shown(`${row(3)} .gutter`), 3000, "the time on hover");
        // By keyboard: focus alone shows it, and Enter goes there.
        await page.mouse.move(400, 400);
        await page.focus(`${row(8)} .gutter`);
        await until(() => shown(`${row(8)} .gutter`), 3000, "the time on focus");
        await page.keyboard.press("Enter");
        await page.waitForSelector('#lines .row.flash[data-id="l000003"]');
      });
    },
    UI_TIMEOUT,
  );

  test(
    "who wrote it: named over the list with counts, told apart by more than a colour, and said on each note",
    async () => {
      await withNotes(NOTES, async (page) => {
        expect(
          await page.$$eval("#note-authors span", (all) => all.map((x) => x.textContent)),
        ).toEqual(["You 5", "claude-code 2", "codex 1", "Fixes 1"]);
        const line = (sel: string) =>
          page.$eval(sel, (el) => {
            const c = getComputedStyle(el);
            return `${c.borderLeftStyle} ${c.borderLeftColor}`;
          });
        const [mine, one, two] = [await line(row(4)), await line(row(3)), await line(row(5))];
        expect(mine).toStartWith("none");
        expect([one.split(" ")[0], two.split(" ")[0]]).toEqual(["solid", "dashed"]);
        expect(one.slice(6)).not.toBe(two.slice(7));
        // The line over the list is the same as beside the notes.
        expect(await line("#note-authors .agent >> nth=0")).toBe(one);
        expect(await line("#note-authors .agent >> nth=1")).toBe(two);
        const author = (n: number) => page.locator(`${row(n)} .author`).textContent();
        expect([await author(4), await author(3), await author(5), await author(9)]).toEqual([
          "You",
          "claude-code",
          "codex",
          "from a fix",
        ]);
        const ink = (n: number) =>
          page.$eval(`${row(n)} .note-text`, (el) => getComputedStyle(el).color);
        expect(await ink(8)).not.toBe(await ink(3));
      });
    },
    UI_TIMEOUT,
  );

  test(
    "the tools of a note cover no text, its own or a neighbour's, at every size and in a narrow window",
    async () => {
      const notes: Seed[] = [
        ["one line that is long enough to reach the end"],
        ["- another line that reaches the end of it"],
        ["# Launch"],
        ["[] a line right under the heading of the part", "agent:claude-code"],
        ["words that take more than one line ".repeat(4), "agent:an-agent-with-quite-a-long-name"],
        ["? one more line, long enough for the end"],
        ["Fixed: versal -> Vercel, and a few more words", "user", "fix"],
        ["# A heading that is long enough to take two lines here"],
        ["the last line, also as long as the column"],
      ];
      await withNotes(notes, async (page) => {
        for (const width of [1440, 900]) {
          await page.setViewportSize({ width, height: 900 });
          for (const [button, times, px] of [
            ["#side-smaller", 12, "12px"],
            ["#side-larger", 3, "15px"],
            ["#side-larger", 12, "22px"],
          ] as const) {
            for (let i = 0; i < times; i++) await page.dispatchEvent(button, "click");
            expect(
              await page.$eval("#notes .note-text >> nth=0", (el) => getComputedStyle(el).fontSize),
            ).toBe(px);
            for (let n = 1; n <= notes.length; n++) {
              await page.hover(`${row(n)} .note-body`);
              const found = await page.$eval(row(n), (li) => {
                const bar = li.querySelector(".note-tools") as HTMLElement;
                const b = bar.getBoundingClientRect();
                const covered: string[] = [];
                // Each drawn line of each text in the list, outside the tools themselves.
                const walk = document.createTreeWalker(
                  document.querySelector("#notes") as HTMLElement,
                  NodeFilter.SHOW_TEXT,
                );
                for (let t = walk.nextNode(); t; t = walk.nextNode()) {
                  if (t.parentElement?.closest(".note-tools, .vh")) continue;
                  const range = document.createRange();
                  range.selectNodeContents(t);
                  for (const r of range.getClientRects())
                    if (
                      r.right > b.left &&
                      r.left < b.right &&
                      r.bottom > b.top + 0.5 &&
                      r.top < b.bottom - 0.5
                    )
                      covered.push(
                        `${t.textContent?.slice(0, 20)} by ${r.bottom - b.top}/${b.bottom - r.top}`,
                      );
                }
                // What is drawn of the tools stays inside the measured bar.
                const out = [...bar.children].filter((x) => {
                  const c = x.getBoundingClientRect();
                  return c.top < b.top - 1 || c.bottom > b.bottom + 1 || c.right > b.right + 1;
                });
                return { shown: getComputedStyle(bar).opacity, covered, out: out.length };
              });
              expect([width, px, n, found]).toEqual([
                width,
                px,
                n,
                { shown: "1", covered: [], out: 0 },
              ]);
            }
          }
        }
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a call with no headings, one with no notes, and long words all fit the column, at 12 and 22 px and at 900 px",
    async () => {
      await withNotes(
        [
          [`- ${LINK}`],
          [`[] see ${LINK}`, "agent:claude-code"],
          ["so many words ".repeat(120)],
          [`# ${"a heading of many words ".repeat(6)}`],
        ],
        async (page) => {
          expect(await outside(page)).toEqual([]);
          await page.setViewportSize({ width: 900, height: 700 });
          for (const [button, px] of [
            ["#side-larger", "22px"],
            ["#side-smaller", "12px"],
          ] as const) {
            for (let i = 0; i < 12; i++) await page.dispatchEvent(button, "click");
            expect(
              await page.$eval("#notes .note-text", (el) => getComputedStyle(el).fontSize),
            ).toBe(px);
            expect(await outside(page)).toEqual([]);
            expect(await gap(page)).toBeLessThanOrEqual(4);
          }
          await page.click(`#calls button[data-id="${OTHER}"]`);
          await page.waitForSelector("#notes-empty:not([hidden])");
          expect(await page.textContent("#notes-empty")).toStartWith("No notes yet.");
          expect(await page.isVisible("#note-filter")).toBe(false);
          expect(await page.textContent("#note-authors")).toBe("Notes");
        },
      );
    },
    UI_TIMEOUT,
  );

  test(
    "the marks are readable in dark and in light: 4.5:1 for the question mark, 3:1 for the box and its tick",
    async () => {
      await withNotes(NOTES, async (page, rig, id) => {
        await rig.api("PUT", `/calls/${id}/notes/${nid(4)}/done`, { done: true });
        await page.waitForSelector(`${row(4)}.done`);
        for (const colorScheme of ["dark", "light"] as const) {
          await page.emulateMedia({ colorScheme });
          for (const hover of [false, true]) {
            await page.mouse.move(400, 400);
            if (hover) await page.hover(row(7));
            const mark = await textContrast(page, `${row(7)} .mark`, "::after");
            expect([colorScheme, hover, mark >= 4.5, mark]).toEqual([
              colorScheme,
              hover,
              true,
              mark,
            ]);
          }
          const note = await textContrast(page, `${row(3)} .note-text`);
          expect([colorScheme, note >= 4.5]).toEqual([colorScheme, true]);
          // The box is a line around nothing, and its tick a line on its fill.
          for (const [n, pseudo] of [
            [5, undefined],
            [4, "::after"],
          ] as const) {
            const line = await page.evaluate(
              ([sel, pseudo]) => {
                const el = document.querySelector(sel as string) as HTMLElement;
                const c = getComputedStyle(el, pseudo).borderBottomColor;
                el.style.setProperty("color", c, "important");
                return c;
              },
              [`${row(n)} .tick`, pseudo] as const,
            );
            const ratio = await textContrast(page, `${row(n)} .tick`);
            await page.$eval(`${row(n)} .tick`, (el) =>
              (el as HTMLElement).style.removeProperty("color"),
            );
            expect([colorScheme, n, line, ratio >= 3]).toEqual([colorScheme, n, line, true]);
          }
        }
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a copy of several notes reads as the export does, and a copy inside one note is just its words",
    async () => {
      await withNotes(NOTES, async (page, rig, id) => {
        await rig.api("PUT", `/calls/${id}/notes/${nid(4)}/done`, { done: true });
        await page.waitForSelector(`${row(4)}.done`);
        const copy = (from: number, to: number) =>
          page.evaluate(
            ([a, b]) => {
              const text = (s: string) =>
                document.querySelector(`${s} .note-text`)?.firstChild as Text;
              const [x, y] = [text(a as string), text(b as string)];
              // From inside the first note's words to inside the last one's.
              getSelection()?.setBaseAndExtent(x, 1, y, y.length - 1);
              const data = new DataTransfer();
              const e = new ClipboardEvent("copy", {
                clipboardData: data,
                bubbles: true,
                cancelable: true,
              });
              x.parentElement?.dispatchEvent(e);
              return e.defaultPrevented ? data.getData("text/plain") : null;
            },
            [row(from), row(to)] as const,
          );
        const view = fold((await rig.api("GET", `/calls/${id}/events`)).body.events);
        const lines = renderNotes(view, view.call?.tz ?? "UTC").split("\n");
        expect(lines[3]).toContain("[x] Ana sends the list");
        expect(await copy(2, 7)).toBe(lines.slice(1, 7).join("\n"));
        expect(await copy(8, 9)).toBe(lines.slice(7, 9).join("\n"));
        // Left to the browser, which copies the words selected.
        expect(await copy(4, 4)).toBeNull();
        // One that began above the notes is the browser's too: akou would leave out that part.
        const across = await page.evaluate((to) => {
          const from = document.querySelector("#note-authors") as HTMLElement;
          const end = document.querySelector(`${to} .note-text`)?.firstChild as Text;
          getSelection()?.setBaseAndExtent(from, 0, end, 3);
          const e = new ClipboardEvent("copy", {
            clipboardData: new DataTransfer(),
            bubbles: true,
            cancelable: true,
          });
          from.dispatchEvent(e);
          return [String(getSelection()).length > 3, e.defaultPrevented];
        }, row(2));
        expect(across).toEqual([true, false]);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "with 250 notes, a reader who scrolled up stays at the same note when an earlier one changes or goes",
    async () => {
      const many = Array.from(
        { length: 250 },
        (_, i): Seed => [
          i % 25 === 0 ? `# Part ${i / 25 + 1}` : i % 5 === 0 ? `[] step ${i}` : `- point ${i}`,
        ],
      );
      await withNotes(many, async (page, rig, id) => {
        expect(await gap(page)).toBeLessThanOrEqual(4);
        await page.$eval("#pane-notes", (p) => {
          // A browser may hold the place by itself; the WebKit of an older macOS does not.
          (p as HTMLElement).style.setProperty("overflow-anchor", "none");
          p.scrollTop = 2000;
        });
        await page.waitForTimeout(150);
        const first = () =>
          page.evaluate(() => {
            const top = document.querySelector("#pane-notes")?.getBoundingClientRect().top ?? 0;
            const el = [...document.querySelectorAll<HTMLElement>("#notes .note")].find(
              (x) => x.getBoundingClientRect().bottom > top,
            );
            return { id: el?.dataset.id, top: (el?.getBoundingClientRect().top ?? 0) - top };
          });
        const at = await first();
        // The browser rounds a scroll position, so the same place is within a pixel.
        const same = async () => {
          const now = await first();
          expect(now.id).toBe(at.id);
          expect(Math.abs(now.top - at.top)).toBeLessThanOrEqual(1);
        };
        const was = await page.locator(row(3)).textContent();
        await rig.api("PATCH", `/calls/${id}/notes/${nid(3)}`, { text: "longer ".repeat(60) });
        await until(
          async () => (await page.locator(row(3)).textContent()) !== was,
          5000,
          "the longer note",
        );
        await same();
        await rig.api("DELETE", `/calls/${id}/notes/${nid(4)}`);
        await page.waitForSelector(row(4), { state: "detached" });
        await same();
        await rig.api("POST", `/calls/${id}/notes`, { text: "one more" });
        await until(async () => (await page.locator("#notes .note").count()) === 250, 5000, "new");
        await same();
      });
    },
    UI_TIMEOUT,
  );
});

describe("[W6.32] the filter", () => {
  test(
    "Actions and Questions keep their headings, a new note that is hidden is counted, and another call opens on All",
    async () => {
      await withNotes(NOTES, async (page, rig, id) => {
        expect(await counts(page)).toEqual(["All 9*", "Actions 2", "Questions 1"]);
        await page.click('#note-filter button[data-show="action"]');
        expect(await words(page)).toEqual(["Launch", "Ana sends the list", "Ben checks the box"]);
        expect(await counts(page)).toEqual(["All 9", "Actions 2*", "Questions 1"]);
        await page.click('#note-filter button[data-show="question"]');
        expect(await words(page)).toEqual(["Billing", "who pays for the seats"]);
        expect(await page.textContent("#notes-hidden")).toBe("7 more notes hidden · Show all");
        // The user's own note does not match: it is not drawn, and both counts say it was kept.
        await page.fill("#note-input", "");
        await page.click("#note-input");
        await page.keyboard.type("- one more point");
        await page.keyboard.press("Enter");
        await until(async () => (await counts(page))[0] === "All 10", 5000, "the count");
        expect(await words(page)).toEqual(["Billing", "who pays for the seats"]);
        expect(await page.textContent("#notes-hidden")).toBe("8 more notes hidden · Show all");
        await page.click("#notes-hidden");
        expect((await words(page)).at(-1)).toBe("one more point");
        expect(await gap(page)).toBeLessThanOrEqual(4);
        expect(await page.isVisible("#notes-hidden")).toBe(false);
        expect(await page.evaluate(() => document.activeElement?.textContent)).toContain("All");
        await page.click('#note-filter button[data-show="action"]');
        await rig.api("POST", `/calls/${OTHER}/notes`, { text: "- theirs" });
        await page.click(`#calls button[data-id="${OTHER}"]`);
        await until(async () => (await words(page))[0] === "theirs", 5000, "the other call");
        expect(await counts(page)).toEqual(["All 1*", "Actions 0", "Questions 0"]);
        await page.click('#note-filter button[data-show="action"]');
        expect(await page.textContent("#notes-empty")).toBe("No actions in this call yet.");
        await page.click(`#calls button[data-id="${id}"]`);
        await until(async () => (await words(page)).length === 10, 5000, "every note again");
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a reader who scrolled up comes back to the same place after a look at the actions",
    async () => {
      const many = Array.from({ length: 80 }, (_, i): Seed => [i % 9 ? `- ${i}` : `[] ${i}`]);
      await withNotes(many, async (page) => {
        const top = () => page.$eval("#pane-notes", (p) => p.scrollTop);
        await page.$eval("#pane-notes", (p) => {
          p.scrollTop = 500;
        });
        await page.waitForTimeout(150);
        await page.click('#note-filter button[data-show="action"]');
        expect(await words(page)).toHaveLength(9);
        await page.click('#note-filter button[data-show="all"]');
        expect(await top()).toBe(500);
      });
    },
    UI_TIMEOUT,
  );
});

describe("[W6.33] an action is ticked", () => {
  test(
    "by the box, with the focus kept; by an agent, shown at once; and put back when it was not saved",
    async () => {
      await withNotes(NOTES, async (page, rig, id) => {
        const box = page.locator(`${row(4)} .tick`);
        expect(await box.getAttribute("aria-label")).toBe("Done: Ana sends the list");
        expect(await box.isChecked()).toBe(false);
        await box.focus();
        await page.keyboard.press("Space");
        await page.waitForSelector(`${row(4)}.done`);
        expect(await box.isChecked()).toBe(true);
        expect(await page.evaluate(() => document.activeElement?.className)).toBe("tick");
        expect(await ticks(rig, id)).toEqual([
          expect.objectContaining({ id: nid(4), done: true, by: "user" }),
        ]);
        expect(await page.textContent(`${row(4)} .vh`)).toBe("Action, done: ");
        expect(
          await page.$eval(`${row(4)} .note-text`, (el) => getComputedStyle(el).textDecorationLine),
        ).toBe("line-through");
        await page.keyboard.press("Space");
        await page.waitForSelector(`${row(4)}:not(.done)`);
        expect((await ticks(rig, id)).at(-1)).toMatchObject({ done: false, by: "user" });
        // An agent ticks its own.
        await rig.api(
          "PUT",
          `/calls/${id}/notes/${nid(5)}/done`,
          { done: true },
          { "x-akou-client": "codex" },
        );
        await page.waitForSelector(`${row(5)}.done`);
        // Not saved: the box goes back, and the window says so.
        await page.route("**/notes/*/done", (r) =>
          r.fulfill({ status: 500, json: { error: "io", message: "the disk is full" } }),
        );
        await box.click();
        await until(async () => !(await box.isChecked()), 5000, "the box put back");
        expect(await page.textContent("#toast")).toContain("the disk is full");
        expect(await ticks(rig, id)).toHaveLength(3);
        // Two quick clicks that both fail leave it as it is stored, not as the first click had it.
        let refused = 0;
        page.on("response", (r) => {
          if (r.url().endsWith("/done")) refused++;
        });
        await box.evaluate((el: HTMLInputElement) => {
          el.click();
          el.click();
        });
        await until(async () => refused === 2, 5000, "both refused");
        await settle(page);
        expect(await box.isChecked()).toBe(false);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a share's viewer sees which are done and cannot tick one",
    async () => {
      await withNotes(NOTES, async (_page, rig, id) => {
        await rig.api("PUT", `/calls/${id}/notes/${nid(4)}/done`, { done: true });
        const url = (await rig.api("POST", "/share", { call: id, notes: true })).body.url as string;
        const viewer = await (await launch()).newPage();
        try {
          await viewer.goto(url);
          await viewer.waitForSelector("#share-notes .tick");
          const boxes = () =>
            viewer.$$eval("#share-notes .tick", (all) =>
              all.map((x) => [(x as HTMLInputElement).checked, (x as HTMLInputElement).disabled]),
            );
          expect(await boxes()).toEqual([
            [true, true],
            [false, true],
          ]);
          expect(await viewer.textContent("#share-notes .note.done")).toContain(
            "Ana sends the list",
          );
          expect(
            await viewer.$$eval("#share-notes .note", (all) =>
              all
                .filter((n) => {
                  const c = getComputedStyle(n.lastElementChild as HTMLElement);
                  return c.textDecorationLine === "line-through";
                })
                .map((n) => n.lastElementChild?.textContent),
            ),
          ).toEqual(["Ana sends the list"]);
          await rig.api("PUT", `/calls/${id}/notes/${nid(5)}/done`, { done: true });
          await until(async () => (await boxes())[1]?.[0] === true, 5000, "the second one");
        } finally {
          await viewer.close();
        }
      });
    },
    UI_TIMEOUT,
  );
});

describe("[W6.34] the latest answer folds", () => {
  test(
    "its question is the button, by mouse and by keys, and its time links work once it is open again",
    async () => {
      await withNotes(NOTES, async (page) => {
        const fold = page.locator("#ask-out .fold");
        expect(await fold.getAttribute("aria-expanded")).toBe("true");
        expect(await page.isVisible("#ask-out .answer")).toBe(true);
        await fold.click();
        expect(await page.isVisible("#ask-out .answer")).toBe(false);
        expect(await fold.getAttribute("aria-expanded")).toBe("false");
        expect(await page.isVisible("#ask-out .question")).toBe(true);
        await fold.focus();
        await page.keyboard.press("Enter");
        expect(await page.isVisible("#ask-out .answer")).toBe(true);
        await page.click("#ask-out .answer button.cite");
        await page.waitForSelector('#lines .row.flash[data-id="l000002"]');
      });
    },
    UI_TIMEOUT,
  );
});

describe("[W6.26] a scroll the page has not reported yet", () => {
  const many = Array.from(
    { length: 60 },
    (_, i): Seed => [i % 4 ? `- point ${i}` : `[] step ${i}`],
  );
  const END = 4;

  test(
    "up is the reader leaving the newest note: a new text size, a resize and a new note leave them there",
    async () => {
      for (const what of ["text size", "resize", "new note"] as const) {
        await withNotes(many, async (page, rig, id) => {
          await until(async () => (await gap(page)) <= END, 3000, "the end");
          await page.evaluate((what) => {
            const pane = document.querySelector("#pane-notes") as HTMLElement;
            // At a new size, only a scroll by hand is the reader's.
            const up = () => {
              if (what !== "new note")
                pane.dispatchEvent(new WheelEvent("wheel", { deltaY: -400 }));
              pane.scrollTop = 40;
            };
            if (what === "text size") {
              up();
              (document.querySelector("#side-larger") as HTMLElement).click();
            } else if (what === "resize") {
              // In a frame's own callback: the resize is seen in this frame, the scroll in the next.
              requestAnimationFrame(() => {
                up();
                (document.querySelector("#note-input") as HTMLElement).style.height = "110px";
              });
            } else {
              // In the very task that draws the new note: read from the stream, it waits for a timer.
              const parse = JSON.parse;
              const later = window.setTimeout;
              let read = false;
              JSON.parse = (text, reviver) => {
                read ||= String(text).includes("the late one");
                return parse(text, reviver);
              };
              window.setTimeout = ((run: () => void, ms?: number) =>
                later(() => {
                  if (read) up();
                  read = false;
                  run();
                }, ms)) as typeof window.setTimeout;
            }
          }, what);
          if (what === "new note") {
            await rig.api("POST", `/calls/${id}/notes`, { text: "the late one" });
            await until(async () => (await words(page)).length === 61, 5000, "the new note");
          }
          await page.waitForTimeout(200);
          const top = await page.$eval("#pane-notes", (p) => p.scrollTop);
          expect([what, top < 100]).toEqual([what, true]);
        });
      }
    },
    UI_TIMEOUT,
  );

  test(
    "two window sizes before the page reports the first are not one: the list stays at its newest note",
    async () => {
      await withNotes([...many, ["so many words ".repeat(120)]], async (page) => {
        // Wider then narrower lines, and a taller then lower pane.
        for (const [name, sizes] of [
          ["--side-width", ["480px", "290px"]],
          ["--room", ["900px", "300px"]],
        ] as const) {
          await until(async () => (await gap(page)) <= END, 3000, "the end");
          await settle(page);
          // Each size is laid out, with no frame between them, as when a window is resized fast.
          const seen = await page.evaluate(
            ([name, sizes]) => {
              const pane = document.querySelector("#pane-notes") as HTMLElement;
              if (name === "--room") pane.style.flex = "0 0 var(--room, 600px)";
              // Chromium keeps the place by itself; WebKit, the app's engine, cannot.
              pane.style.setProperty("overflow-anchor", "none");
              pane.scrollTop = pane.scrollHeight;
              const before = pane.scrollTop;
              document.documentElement.style.setProperty(name, sizes[0]);
              const moved = pane.scrollTop < before;
              document.documentElement.style.setProperty(name, sizes[1]);
              return [moved, pane.scrollHeight - pane.scrollTop - pane.clientHeight > 100];
            },
            [name, sizes] as const,
          );
          // Positive control: the browser moved the list up, then left it off its end.
          expect([name, ...seen]).toEqual([name, true, true]);
          await page.waitForTimeout(200);
          expect([name, (await gap(page)) <= END]).toEqual([name, true]);
        }
      });
    },
    UI_TIMEOUT,
  );

  test(
    "two real window sizes in a row keep the newest note",
    async () => {
      await withNotes([["so many words ".repeat(120)]], async (page) => {
        for (let i = 0; i < 20; i++) {
          await page.setViewportSize({ width: 1280, height: 720 });
          // Two frames: the page has seen this size. The next one it may not see.
          await frames(page);
          await until(async () => (await gap(page)) <= END, 3000, "the end");
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.setViewportSize({ width: 900, height: 700 });
          await until(async () => (await gap(page)) <= END, 3000, `the end after resize ${i + 1}`);
        }
      });
    },
    UI_TIMEOUT,
  );

  test(
    "at a steady size every way up counts, with no wheel, touch or key on the list: by script, a selection dragged up, the focus moved to a note above",
    async () => {
      for (const way of ["script", "selection", "focus"] as const) {
        await withNotes(many, async (page, rig, id) => {
          await until(async () => (await gap(page)) <= END, 3000, "the end");
          if (way === "script") {
            // As a screen reader or a search does: the page is told of the scroll only.
            await page.$eval("#pane-notes", (p) => {
              p.scrollTop -= 300;
            });
          } else if (way === "selection") {
            const b = await page.locator("#pane-notes").boundingBox();
            if (!b) throw new Error("no notes pane");
            await page.mouse.move(b.x + 120, b.y + b.height - 60);
            await page.mouse.down();
            await page.mouse.move(b.x + 120, b.y + 60);
            // Held past the edge, the browser scrolls the list by itself.
            await page.mouse.move(b.x + 120, b.y - 20);
            await until(async () => (await gap(page)) > 100, 5000, "the list to scroll");
            await page.mouse.up();
          } else {
            // The key goes to the note box; the focus lands in the list.
            await page.focus("#note-input");
            await page.$eval(`${row(20)} .edit`, (el) => (el as HTMLElement).focus());
          }
          await until(async () => (await gap(page)) > 100, 3000, `${way}: the list moved up`);
          await frames(page);
          const top = await page.$eval("#pane-notes", (p) => p.scrollTop);
          await rig.api("POST", `/calls/${id}/notes`, { text: "the late one" });
          await until(async () => (await words(page)).length === 61, 5000, "the new note");
          await frames(page);
          expect([way, await page.$eval("#pane-notes", (p) => p.scrollTop)]).toEqual([way, top]);
        });
      }
    },
    UI_TIMEOUT,
  );

  test(
    "a size that changed while the reader was up is not new when the list follows again",
    async () => {
      await withNotes(many, async (page) => {
        const to = (top: number) =>
          page.$eval(
            "#pane-notes",
            (p, top) => {
              p.scrollTop = top;
            },
            top,
          );
        await to(900);
        await frames(page);
        await page.click("#side-larger");
        await frames(page);
        // The reader's own note makes the list follow; until it is saved, they scroll up again.
        let save: () => void = () => {};
        const saved = new Promise<void>((done) => {
          save = done;
        });
        await page.route("**/notes", async (route) => {
          await saved;
          await route.fallback();
        });
        await page.fill("#note-input", "mine");
        await page.press("#note-input", "Enter");
        await frames(page);
        await to(300);
        await frames(page);
        save();
        await until(async () => (await words(page)).length === 61, 5000, "the new note");
        await frames(page);
        expect(await page.$eval("#pane-notes", (p) => p.scrollTop)).toBe(300);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a real wheel up right before a new size still leaves the newest note",
    async () => {
      await withNotes(many, async (page) => {
        await until(async () => (await gap(page)) <= END, 3000, "the end");
        await page.evaluate(() => {
          // At the first move the pane gets shorter, in a task before the frame that reports the move.
          const pane = document.querySelector("#pane-notes") as HTMLElement;
          const end = pane.scrollTop;
          const wait = () => {
            if (pane.scrollTop < end - 10)
              (document.querySelector("#note-input") as HTMLElement).style.height = "110px";
            else setTimeout(wait);
          };
          wait();
        });
        await page.hover("#pane-notes");
        await page.mouse.wheel(0, -400);
        await until(
          () => page.$eval("#note-input", (el) => (el as HTMLElement).style.height === "110px"),
          3000,
          "the new size",
        );
        await page.waitForTimeout(400);
        expect(await gap(page)).toBeGreaterThan(100);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a list that got shorter is not one: after deletes, a filter, an edit and a visit to Settings it is at its newest note",
    async () => {
      await withNotes(many, async (page, rig, id) => {
        const end = (what: string) => until(async () => (await gap(page)) <= END, 3000, what);
        await end("the end");
        await page.fill("#note-input", "a draft of a few rows ".repeat(8));
        for (const n of [60, 59, 58, 20]) await rig.api("DELETE", `/calls/${id}/notes/${nid(n)}`);
        await until(async () => (await words(page)).length === 56, 5000, "the deletes");
        await page.waitForTimeout(150);
        await end("the end after the deletes");
        await page.click('#note-filter button[data-show="action"]');
        await end("the newest action");
        await page.click('#note-filter button[data-show="all"]');
        await page.waitForTimeout(150);
        await end("the end after the filter");
        // A note edited over several rows: each key measures its field at one row first.
        await page.hover(row(57));
        await page.click(`${row(57)} .edit`);
        await page.fill("#notes .note-edit", "- many words of a longer note ".repeat(8));
        await page.keyboard.type("more");
        await page.waitForTimeout(150);
        await end("the end while editing");
        await page.keyboard.press("Escape");
        for (const size of ["#side-larger", "#side-smaller", "#side-smaller"])
          await page.click(size);
        await page.waitForTimeout(150);
        await end("the end at a smaller text");
        await page.click("#settings-open");
        await page.waitForSelector("#note-input", { state: "hidden" });
        await page.setViewportSize({ width: 1300, height: 800 });
        await page.click("#calls-open");
        await page.waitForSelector("#note-input");
        await end("the end after Settings");
        await rig.api("POST", `/calls/${id}/notes`, { text: "still followed" });
        await until(async () => (await words(page)).at(-1) === "still followed", 5000, "the note");
        await page.waitForTimeout(150);
        await end("the end after a new note");
      });
    },
    UI_TIMEOUT,
  );
});
