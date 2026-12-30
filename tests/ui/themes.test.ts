/**
 * The gallery of themes in a browser (docs/ux/WINDOW.md W15.7): a pick paints every open window at
 * once and is remembered, System follows the desktop, a name no theme has is System, and all the text
 * of a page can be read in every theme.
 */

import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { loadConfig } from "../../src/main/config/schema.ts";
import { themeScript } from "../../src/main/window/theme.ts";
import type { DraftOpen } from "../../src/ui/dictation-protocol.ts";
import { HUES } from "../../src/ui/model.ts";
import type { PillState } from "../../src/ui/pill-protocol.ts";
import { THEME_IDS, THEMES, type ThemeId } from "../../src/ui/themes.ts";
import { tempDir } from "../helpers.ts";
import { faintText } from "./contrast.ts";
import { type DesktopRig, desktopRig } from "./desktop-rig.ts";
import {
  BROWSER,
  seedCall,
  settle,
  silentWav,
  T0,
  UI_TIMEOUT,
  uiRig,
  until,
  viewPage,
  windowPage,
} from "./rig.ts";

/** `#rrggbb` as a computed style says it. */
const css = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

const ground = (page: Page, sel: string) =>
  page.$eval(sel, (el) => getComputedStyle(el).backgroundColor);

async function withDesktop<T>(
  settings: Record<string, unknown>,
  fn: (rig: DesktopRig, home: string) => Promise<T>,
): Promise<T> {
  const t = tempDir("akou-ui-");
  const rig = await desktopRig({
    home: t.dir,
    helperArgs: ["--wav", silentWav(t.dir)],
    settings,
  });
  try {
    return await fn(rig, t.dir);
  } finally {
    await rig.close();
    t.cleanup();
  }
}

async function mainWindow(rig: DesktopRig): Promise<Page> {
  await rig.app.openWindow();
  await until(() => rig.main() !== null, 30_000, "the main window");
  return rig.main() as Page;
}

async function openSettings(page: Page) {
  await page.click("#settings-open");
  const group = page.getByRole("radiogroup", { name: "Appearance" });
  await group.waitFor();
  return group;
}

describe("[W15.7] the gallery of themes", () => {
  test(
    "one radio group, System first, each theme by its name with its own colours in its picture",
    async () => {
      await withDesktop({}, async (rig) => {
        const page = await mainWindow(rig);
        const group = await openSettings(page);
        const names = ["System", ...THEME_IDS.map((id) => THEMES[id].name)];
        const radios = group.getByRole("radio");
        expect(await radios.count()).toBe(names.length);
        for (const [i, name] of names.entries())
          expect(await group.getByRole("radio", { name, exact: true }).getAttribute("value")).toBe(
            ["system", ...THEME_IDS][i] as string,
          );
        expect(await group.getByRole("radio", { name: "System", exact: true }).isChecked()).toBe(
          true,
        );
        for (const id of THEME_IDS)
          expect(await ground(page, `.tp > .tp-win:only-child[data-theme="${id}"]`)).toBe(
            css(THEMES[id].colours.bg),
          );
        // System's picture is both of akou's own.
        expect(
          await page.$$eval(".pg-themes label:first-child .tp-win", (els) =>
            els.map((e) => (e as HTMLElement).dataset.theme),
          ),
        ).toEqual(["light", "dark"]);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a click paints every open window at once, is saved, and the next window opens in it",
    async () => {
      await withDesktop({}, async (rig) => {
        // A call with the main window closed: the indicator is the second window.
        await rig.startCall({ title: "Themes" });
        await until(() => rig.indicator() !== null, 30_000, "the indicator");
        const indicator = rig.indicator() as Page;
        const page = await mainWindow(rig);
        await page.emulateMedia({ colorScheme: "light" });
        const group = await openSettings(page);
        let loads = 0;
        for (const p of [page, indicator]) p.on("load", () => loads++);
        const pick = async (id: ThemeId) => {
          await group.locator(`label:has(input[value="${id}"])`).click();
          const c = THEMES[id].colours;
          await until(async () => (await ground(page, "body")) === css(c.bg), 2000, id);
          await until(async () => (await ground(indicator, "#bar")) === css(c.panel), 2000, id);
          expect(await ground(indicator, "#lvl-mic")).toBe(css(c.line2));
          expect(
            await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
          ).toBe(THEMES[id].scheme);
          expect(loadConfig(rig.env).settings["app.theme"]).toBe(id);
          // It is on every window already, so nothing says that it waits for a restart.
          expect(await page.textContent("#toast")).toBe("Saved.");
        };
        await pick("nord");
        await pick("solarized-light");
        expect(loads).toBe(0);
        // Positive control: the two are different colours, so each wait was for its own pick.
        expect(THEMES.nord.colours.bg).not.toBe(THEMES["solarized-light"].colours.bg);
      });
      await withDesktop({ "app.theme": "dracula" }, async (rig) => {
        const page = await mainWindow(rig);
        expect(await ground(page, "body")).toBe(css(THEMES.dracula.colours.bg));
        const group = await openSettings(page);
        expect(await group.getByRole("radio", { name: "Dracula" }).isChecked()).toBe(true);
      });
    },
    UI_TIMEOUT,
  );

  test(
    "the keyboard: Tab reaches the chosen one, the arrows pick the next and the one before",
    async () => {
      await withDesktop({}, async (rig) => {
        const page = await mainWindow(rig);
        const group = await openSettings(page);
        const at = () => page.evaluate(() => (document.activeElement as HTMLInputElement).value);
        // Safari's own Tab stops at text fields only; Option+Tab stops at every control.
        const tab = BROWSER === "webkit" ? "Alt+Tab" : "Tab";
        await page.locator('.pg-row[data-key="user.name"] input').focus();
        await page.keyboard.press(tab);
        expect(await at()).toBe("system");
        for (const [key, id] of [
          ["ArrowRight", "light"],
          ["ArrowDown", "dark"],
          ["ArrowLeft", "light"],
        ] as const) {
          await page.keyboard.press(key);
          expect(await at()).toBe(id);
          await until(
            async () => (await ground(page, "body")) === css(THEMES[id].colours.bg),
            2000,
            id,
          );
        }
        // One stop for the whole group; the one with the focus has a ring of its own.
        await page.keyboard.press(tab);
        expect(await group.locator("input:focus").count()).toBe(0);
        await page.keyboard.press(`Shift+${tab}`);
        expect(await at()).toBe("light");
        expect(
          await page.$eval(
            ".pg-themes label:has(input:focus-visible) .tp",
            (e) => getComputedStyle(e).outlineColor,
          ),
        ).toBe(css(THEMES.light.colours.accent));
      });
    },
    UI_TIMEOUT,
  );

  test(
    "System follows the desktop as it changes; a chosen theme does not",
    async () => {
      await withDesktop({}, async (rig) => {
        const page = await mainWindow(rig);
        const under = async (colorScheme: "light" | "dark") => {
          await page.emulateMedia({ colorScheme });
          return ground(page, "body");
        };
        expect(await under("dark")).toBe(css(THEMES.dark.colours.bg));
        expect(await under("light")).toBe(css(THEMES.light.colours.bg));
        await rig.api("PATCH", "/config", { "app.theme": "tokyo-night" });
        const tokyo = css(THEMES["tokyo-night"].colours.bg);
        await until(async () => (await ground(page, "body")) === tokyo, 2000, "Tokyo Night");
        expect(await under("dark")).toBe(tokyo);
        await rig.api("PATCH", "/config", { "app.theme": "system" });
        await until(async () => (await ground(page, "body")) !== tokyo, 2000, "System again");
        expect(await under("light")).toBe(css(THEMES.light.colours.bg));
      });
    },
    UI_TIMEOUT,
  );

  test(
    "a name no theme has: the window is System's, and Settings says what is wrong with it",
    async () => {
      await withDesktop({ "app.theme": "solarised" }, async (rig) => {
        const page = await mainWindow(rig);
        await page.emulateMedia({ colorScheme: "dark" });
        expect(await ground(page, "body")).toBe(css(THEMES.dark.colours.bg));
        const group = await openSettings(page);
        expect(await group.getByRole("radio", { name: "System", exact: true }).isChecked()).toBe(
          true,
        );
        const row = page.locator('.pg-row[data-key="app.theme"]');
        expect(await row.locator(".issue").innerText()).toContain("must be one of system, light");
        // Even a page told of such a name keeps the system's colours, never none.
        await page.evaluate(themeScript("solarised" as ThemeId));
        expect(await ground(page, "body")).toBe(css(THEMES.dark.colours.bg));
        // A pick mends it.
        await group.locator('label:has(input[value="nord"])').click();
        await row.locator(".issue").waitFor({ state: "detached" });
      });
    },
    UI_TIMEOUT,
  );
});

const NOTES: [text: string, by: string][] = [
  ["# Launch", "user"],
  ["[] Ana sends the list", "user"],
  ["[] Ben checks the box", "agent:one"],
  ["? who tells the testers", "agent:two"],
  ["- the build moves on Friday", "agent:three"],
  ["plain words", "agent:four"],
];

/** The colours of the notes' marks as the page draws them. */
const noteMarks = (page: Page) =>
  page.evaluate(() => {
    const of = (sel: string, pseudo?: string) =>
      getComputedStyle(document.querySelector(`#notes ${sel}`) as Element, pseudo);
    return {
      lines: [0, 1, 2, 3].map((n) => of(`.note[data-line="${n}"]`).borderLeftColor),
      question: of(".note.question .mark", "::after").color,
      box: of(".tick:not(:checked)").borderTopColor,
      ticked: of(".tick:checked").backgroundColor,
      tick: of(".tick:checked", "::after").borderBottomColor,
      struck: [
        of(".note.done .note-text").textDecorationColor,
        of(".note.done .note-text").textDecorationLine,
      ],
    };
  });

describe("[W15.2] every text can be read in every theme", () => {
  test(
    "the draft window and what hangs under the pill; the two islands stay black",
    async () => {
      const draft = await viewPage("draft");
      const pill = await viewPage("pill");
      try {
        await draft.send("open", {
          id: "d1",
          text: "Tell Ben the rollout is on Thursday",
          words: [{ w: "Tell", c: 0.3, alt: ["Bell"] }],
          to: "Notes",
          engine: "fast (Parakeet)",
          ms: 300,
          local: true,
          language: "en",
          engines: ["best"],
          focus: true,
          platform: "darwin",
        } satisfies DraftOpen);
        await draft.page.waitForSelector("#draft-sheet");
        const states: PillState[] = [
          {
            state: "notice",
            reason: "grant-lost",
            message: "The key does nothing now",
            detail: "Allow akou again.",
            actions: ["grant"],
          },
          { state: "error", message: "No microphone", actions: ["retry", "copy"] },
          { state: "listening", since: Date.now(), keys: ["escape", "enter"], hotkey: "Ctrl" },
        ];
        const bad: string[] = [];
        for (const theme of THEME_IDS) {
          for (const v of [draft, pill]) await v.page.evaluate(themeScript(theme));
          await settle(draft.page);
          // The page behind the transparent windows: a white one and a black one.
          for (const behind of ["#fff", "#000"]) {
            for (const v of [draft, pill])
              await v.page.evaluate((c: string) => {
                document.documentElement.style.background = c;
              }, behind);
            bad.push(...(await faintText(draft.page)).map((x) => `${theme}: ${x}`));
            for (const s of states) {
              await pill.send("state", s);
              await settle(pill.page);
              bad.push(...(await faintText(pill.page)).map((x) => `${theme}: ${x}`));
            }
          }
          expect(await ground(draft.page, "#draft-island")).toBe("rgb(0, 0, 0)");
          expect(await ground(pill.page, "#island")).toBe("rgb(0, 0, 0)");
        }
        expect(bad).toEqual([]);
      } finally {
        await draft.close();
        await pill.close();
      }
    },
    UI_TIMEOUT,
  );

  test(
    "a call with its people, a menu open, and the Settings page",
    async () => {
      const t = tempDir("akou-ui-");
      const id = seedCall(t.dir, (b) => {
        b.created({ id: "01J8Z6Q4M2VX0K7B3D4E5THEME" });
        b.partStarted(1, T0);
        for (const [i, spk] of ["you", ...HUES.map((_, k) => `c${k + 1}`)].entries())
          b.seg({
            id: `l00000${i + 1}`,
            ch: i === 0 ? "mic" : "call",
            spk,
            w0: T0 + i * 1000,
            text: "yes",
          });
        // Every kind of note, one of each agent's line, and an action that is done.
        for (const [i, [text, by]] of NOTES.entries())
          b.add({
            type: "note",
            id: `n000${i + 1}`,
            rev: 1,
            text,
            w: T0 + i * 1000,
            afterSeq: 3,
            by,
          } as never);
        b.partEnded(1, "stop", 12);
        b.add({ type: "call.ended", reason: "stop" });
      }).id;
      const rig = await uiRig({ home: t.dir });
      try {
        const page = await rig.open(id);
        await page.setViewportSize({ width: 1280, height: 1000 });
        await page.waitForSelector("#lines .row >> nth=8");
        await page.click("#notes .tick >> nth=0");
        await page.waitForSelector("#notes .note.done");
        // Every line as the player marks the one it plays.
        await page.evaluate(() => {
          for (const r of document.querySelectorAll("#lines .row")) r.classList.add("playing");
        });
        const w = await windowPage(rig, { platform: "darwin" });
        await openSettings(w.page);
        const bad: string[] = [];
        for (const theme of THEME_IDS) {
          for (const p of [page, w.page]) {
            await p.evaluate(themeScript(theme));
            await settle(p);
            bad.push(...(await faintText(p)).map((x) => `${theme}: ${x}`));
          }
          // What is drawn, not written, in the notes: `tests/themes.test.ts` measures these tokens.
          const c = THEMES[theme].colours;
          expect([theme, await noteMarks(page)]).toEqual([
            theme,
            {
              lines: [c.agent, c.agent2, c.agent3, c.agent4].map(css),
              question: css(c.warn),
              box: css(c.dim),
              ticked: css(c.ok),
              tick: css(c["on-ok"]),
              struck: [css(c.dim), "line-through"],
            },
          ]);
          await page.click("#lines .row .who >> nth=1");
          await page.waitForSelector("#popover");
          bad.push(...(await faintText(page)).map((x) => `${theme}: ${x}`));
          await page.keyboard.press("Escape");
          // The menu of a call: each row under the pointer, and what moves it to the Trash.
          await page.click("#calls li .what", { button: "right" });
          const least = theme === "high-contrast" ? 7 : 4.5;
          for (const item of await page.locator('#calls-menu [role="menuitem"]').all()) {
            await item.hover({ force: true });
            await settle(page);
            const faint = await faintText(page, least);
            bad.push(...faint.filter((x) => x.includes("calls-menu")).map((x) => `${theme}: ${x}`));
          }
          expect([theme, await ground(page, '#calls-menu [data-action="call.trash"]')]).not.toEqual(
            [theme, css(c.row)],
          );
          await page.keyboard.press("Escape");
          for (const name of ["models", "dictation", "settings"]) {
            await w.page.click(`#${name}-open`);
            await w.page.waitForSelector(`#page-${name} .pg-row`);
            bad.push(...(await faintText(w.page)).map((x) => `${theme} ${name}: ${x}`));
          }
        }
        expect(bad).toEqual([]);
        // High Contrast promises 7:1: the list of calls, with the open one and one under the pointer.
        await w.page.evaluate(themeScript("high-contrast"));
        await w.page.hover("#calls li button");
        await settle(w.page);
        expect((await faintText(w.page, 7)).filter((x) => x.includes(" calls"))).toEqual([]);
        // The review interval the user chose, in the menu of live models.
        await page.evaluate(themeScript("high-contrast"));
        await page.click("#live");
        await page.evaluate(() => {
          const b = document.createElement("button");
          b.className = "live-every-one";
          b.setAttribute("aria-checked", "true");
          b.textContent = "30 s";
          document.getElementById("live-menu")?.append(b);
        });
        await settle(page);
        expect(await page.isVisible("#live-menu .live-every-one")).toBe(true);
        expect((await faintText(page, 7)).filter((x) => x.includes("live-every-one"))).toEqual([]);
        await page.keyboard.press("Escape");
        // Positive control: what a field holds is measured too.
        const name = w.page.locator("#page-settings input[type=text]").first();
        await name.evaluate((el: HTMLInputElement) => {
          el.value = "faint";
          el.style.color = "#444";
        });
        expect((await faintText(w.page)).filter((x) => x.includes('"faint"'))).toHaveLength(1);
        // Positive control: one faint word is found.
        await page.evaluate(() => {
          (document.querySelector("#lines .row time") as HTMLElement).style.color = "#444";
        });
        expect(await faintText(page)).toHaveLength(1);
        await w.close();
      } finally {
        await rig.close();
        t.cleanup();
      }
    },
    UI_TIMEOUT,
  );
});
