/**
 * The themes (src/ui/themes.ts, docs/ux/WINDOW.md W15.7): each has every token, can be read
 * (WCAG AA), and tells its speakers apart; and the stylesheets take every colour from them.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import config, { BUILT } from "../electrobun.config.ts";
import { stylesheet, VIEW_CSS } from "../src/main/window/bundle.ts";
import {
  captionAttributes,
  colorref,
  darkApps,
  dressedAtOpen,
  whenPainted,
} from "../src/main/window/chrome.ts";
import { HUES, speakerColour, YOU_HUE } from "../src/ui/model.ts";
import {
  THEMES,
  type Theme,
  type ThemeId,
  TOKENS,
  type Token,
  themesCss,
} from "../src/ui/themes.ts";

const UI = join(import.meta.dir, "..", "src", "ui");
const ALL = Object.entries(THEMES) as [ThemeId, Theme][];

const linear = (hex: string) =>
  [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];

/** WCAG contrast ratio of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = linear(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** How far apart two colours look: their distance in OKLab, times 100. */
function apart(a: string, b: string): number {
  const lab = (hex: string): [number, number, number] => {
    const [r, g, b] = linear(hex);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [p, q] = [lab(a), lab(b)];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

const SPEAKERS = TOKENS.filter((t) => t.startsWith("spk"));
const SURFACES: Token[] = ["bg", "panel", "raised"];
/** A colour, what it is drawn on, and the least contrast it may have there. */
type Rule = [colours: Token[], on: Token[], least: number];
const TEXT: Rule[] = [
  [["fg", "dim"], [...SURFACES, "line", "row"], 4.5],
  [["fg"], ["chosen"], 4.5],
  // Times and hints, on the row under the pointer too.
  [["faint"], [...SURFACES, "line"], 4.5],
  // `info` is the links' colour (a citation).
  [["info", "accent", "rec-text", "ok", "warn", "you"], SURFACES, 4.5],
  [["agent", "agent2", "agent3", "agent4", "agent-text"], SURFACES, 4.5],
  [SPEAKERS, ["bg", "panel"], 4.5],
  [["on-accent"], ["accent"], 4.5],
  [["on-rec"], ["rec-fill"], 4.5],
  [["on-ok"], ["ok"], 4.5],
  [["on-warn"], ["warn-fill"], 4.5],
];
const MARKS: Rule[] = [
  // The focus ring.
  [["accent"], [...SURFACES, "line", "row"], 3],
  [["rec"], SURFACES, 3],
  [["stop"], ["rec"], 3],
  [["knob"], ["off"], 3],
  [["knob-on"], ["on"], 3],
];

/** `a` laid over `b` at `share`, as `color-mix(in srgb, a share, transparent)` draws it. */
const over = (a: string, b: string, share: number) =>
  `#${[1, 3, 5]
    .map((i) => {
      const [x, y] = [a, b].map((h) => Number.parseInt(h.slice(i, i + 2), 16)) as [number, number];
      return Math.round(x * share + y * (1 - share))
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;

/** The line being played, which `.row.playing` in theme.css tints with 6 % of the text's colour. */
const playing = (t: Theme) => over(t.colours.fg, t.colours.bg, 0.06);

/** What is too faint in a theme: `faint on panel 2.6 < 4.5`. */
function tooFaint(t: Theme, rules: Rule[]): string[] {
  return rules.flatMap(([colours, on, least]) =>
    colours.flatMap((c) =>
      on.flatMap((s) => {
        const r = contrast(t.colours[c], t.colours[s]);
        return r < least ? [`${c} on ${s} ${r.toFixed(2)} < ${least}`] : [];
      }),
    ),
  );
}

/** The voices in a theme, you among them, that look too much alike. */
const LEAST_APART = 6;
function alike(t: Theme): string[] {
  const all: Token[] = ["you", ...SPEAKERS];
  return all.flatMap((a, i) =>
    all.slice(i + 1).flatMap((b) => {
      const d = apart(t.colours[a], t.colours[b]);
      return d < LEAST_APART ? [`${a} and ${b} ${d.toFixed(1)}`] : [];
    }),
  );
}

const withColours = (t: Theme, colours: Partial<Theme["colours"]>): Theme => ({
  ...t,
  colours: { ...t.colours, ...colours },
});

describe("every theme", () => {
  for (const [id, t] of ALL)
    describe(id, () => {
      test("has every token and no other, each a colour", () => {
        expect(Object.keys(t.colours).sort()).toEqual([...TOKENS].sort());
        for (const [k, v] of Object.entries(t.colours))
          expect(`${k} ${v}`).toMatch(
            k === "menu-shadow" ? /^menu-shadow #[0-9a-f]{8}$/ : /^\S+ #[0-9a-f]{6}$/,
          );
      });
      test("text is at least 4.5:1 on each surface it is on", () => {
        expect(tooFaint(t, TEXT)).toEqual([]);
      });
      test("a line's text and its speaker are at least 4.5:1 while it plays", () => {
        const on = playing(t);
        const text: Token[] = ["fg", "dim", "faint", "you", ...SPEAKERS];
        expect(
          text.flatMap((c) => {
            const r = contrast(t.colours[c], on);
            return r < 4.5 ? [`${c} ${r.toFixed(2)}`] : [];
          }),
        ).toEqual([]);
      });
      test("marks are at least 3:1: the focus ring, the recording red, the switches", () => {
        expect(tooFaint(t, MARKS)).toEqual([]);
      });
      test("the ? of an open question is at least 4.5:1 on its own amber tint", () => {
        const { warn, bg, panel } = t.colours;
        for (const on of [bg, panel])
          expect(contrast(warn, over(warn, on, 0.16))).toBeGreaterThanOrEqual(4.5);
      });
      test("you and the eight speakers can be told apart", () => {
        expect(alike(t)).toEqual([]);
      });
      test("its scheme is the one its ground has, so native controls match", () => {
        const onWhite = contrast(t.colours.bg, "#ffffff");
        expect(onWhite < contrast(t.colours.bg, "#000000") ? "light" : "dark").toBe(t.scheme);
      });
      test("the recording red is a red, OK a green and a warning an amber", () => {
        const hue = (c: Token) => {
          const [r, g, b] = [1, 3, 5].map((i) =>
            Number.parseInt(t.colours[c].slice(i, i + 2), 16),
          ) as [number, number, number];
          const max = Math.max(r, g, b);
          const d = max - Math.min(r, g, b);
          const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
          return Math.round((h * 60 + 360) % 360);
        };
        for (const c of ["rec", "rec-text", "rec-fill"] as const)
          expect(`${c} ${hue(c) <= 15 || hue(c) >= 335}`).toBe(`${c} true`);
        expect(hue("ok")).toBeGreaterThanOrEqual(60);
        expect(hue("ok")).toBeLessThanOrEqual(150);
        expect(hue("warn")).toBeGreaterThanOrEqual(25);
        expect(hue("warn")).toBeLessThanOrEqual(50);
      });
    });

  test("High Contrast has its text at 7:1 and its controls' borders at 3:1", () => {
    const rules: Rule[] = [
      [["fg", "dim", "faint", "info", "accent", "rec-text", "ok", "warn"], SURFACES, 7],
      // The open call, the one under the pointer and a menu's chosen row; the chosen segment.
      [["fg", "dim", "faint"], ["line", "row"], 7],
      // What moves to the Trash, chosen in its menu.
      [["on-rec"], ["rec-fill"], 7],
      [["fg"], ["chosen"], 7],
      [["line2"], SURFACES, 3],
    ];
    expect(tooFaint(THEMES["high-contrast"], rules)).toEqual([]);
    // Positive control: an ordinary theme does not.
    expect(tooFaint(THEMES.nord, rules)).not.toEqual([]);
  });

  test("the set is balanced: at least three light and one high-contrast beside akou's own", () => {
    const others = ALL.filter(([id]) => id !== "light" && id !== "dark");
    expect(others.length).toBeGreaterThanOrEqual(10);
    expect(others.filter(([, t]) => t.scheme === "light").length).toBeGreaterThanOrEqual(3);
    expect(new Set(ALL.map(([, t]) => t.name)).size).toBe(ALL.length);
  });

  test("positive controls: each check fails on the colour it is for", () => {
    // Nord's own red as text; the grey akou's times had; the blue of a focus ring lost in the page.
    expect(tooFaint(withColours(THEMES.nord, { "rec-text": "#bf616a" }), TEXT)).not.toEqual([]);
    expect(tooFaint(withColours(THEMES.dark, { faint: "#565b64" }), TEXT)).not.toEqual([]);
    expect(tooFaint(withColours(THEMES.light, { "on-accent": "#15171a" }), TEXT)).not.toEqual([]);
    expect(tooFaint(withColours(THEMES.dark, { accent: "#33527a" }), MARKS)).not.toEqual([]);
    for (const spk of SPEAKERS)
      expect(tooFaint(withColours(THEMES.light, { [spk]: "#f4ef71" }), TEXT)).not.toEqual([]);
    // The lime and the green akou's light colours had.
    expect(alike(withColours(THEMES.light, { spk2: "#1c9c51", spk8: "#469c1c" }))).not.toEqual([]);
  });
});

describe("a speaker's colour", () => {
  test("each hue of the window is one of the theme's, and you have your own", () => {
    expect(HUES.map(speakerColour)).toEqual(SPEAKERS.map((t) => `var(--${t})`));
    expect(speakerColour(YOU_HUE)).toBe("var(--you)");
  });
});

/** The stylesheets' colours that are no token, each with its line. */
function ownColours(css: string): string[] {
  const named =
    "white|black|red|green|blue|gray|grey|silver|yellow|orange|purple|pink|brown|navy|teal|cyan|magenta";
  const colour = new RegExp(
    `#[0-9a-f]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark)\\(|(?<![-\\w])(?:${named})(?![-\\w])`,
    "i",
  );
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /:\s/.test(l) && !l.endsWith("{") && !l.endsWith(","))
    .filter((l) => colour.test(l.slice(l.indexOf(":"))));
}

describe("the stylesheets take every colour from the theme", () => {
  /** A mask's black says what shows, and is never seen. */
  const mask = /^(-webkit-)?mask(-image)?: /;
  const files = readdirSync(UI).filter((f) => f.endsWith(".css"));
  test("the files are the desktop windows' four", () => {
    expect(files.sort()).toEqual([...VIEW_CSS].sort());
  });
  for (const f of files)
    test(f, () => {
      const css = readFileSync(join(UI, f), "utf8");
      expect(ownColours(css).filter((l) => !mask.test(l))).toEqual([]);
      // No rule for one theme or one scheme: such a rule would not follow the setting.
      expect(css).not.toMatch(/data-theme|prefers-color-scheme/);
      // Each colour read is one the theme or the file sets.
      const set = new Set([...stylesheet(f).matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
      const scripted = ["--spk", "--preview-max", "--side", "--side-size"];
      const read = [...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1] as string);
      expect(read.filter((v) => !set.has(v) && !scripted.includes(v))).toEqual([]);
    });
  test("positive controls: a colour of its own is caught, in each way to write one", () => {
    for (const v of ["#fff", "rgb(0 0 0 / 0.4)", "hsl(20 50% 50%)", "white", "1px solid Red"])
      expect(ownColours(`a {\n  border: ${v};\n}`)).toHaveLength(1);
    expect(ownColours("a {\n  color: var(--fg);\n  white-space: nowrap;\n}")).toEqual([]);
  });
});

describe("the themes as CSS", () => {
  test("a new theme is one object: its rule comes with it, the others' stay", () => {
    const eleventh = { ...THEMES.dark, name: "Eleventh" };
    const css = themesCss({ ...THEMES, eleventh });
    expect(css).toContain('[data-theme="eleventh"] {');
    expect(css.replace(/\[data-theme="eleventh"\] \{[^}]*\}\n/, "")).toBe(themesCss());
  });

  test("the desktop build puts them before each window's stylesheet", () => {
    for (const f of VIEW_CSS) {
      expect(config.build.copy).toHaveProperty([`${BUILT.css}/${f}`]);
      expect(stylesheet(f)).toBe(themesCss() + readFileSync(join(UI, f), "utf8"));
      // The bare file, without its colours, is copied nowhere.
      expect(config.build.copy).not.toHaveProperty([`src/ui/${f}`]);
    }
  });
});

describe("the window around the page", () => {
  test("Windows' title bar takes the theme's colours, and the system's again under System", () => {
    expect(colorref("#112233")).toBe(0x332211);
    expect(captionAttributes(THEMES.nord)).toEqual([
      [20, 1],
      [35, colorref(THEMES.nord.colours.panel)],
      [36, colorref(THEMES.nord.colours.fg)],
    ]);
    expect(captionAttributes(THEMES["github-light"])[0]).toEqual([20, 0]);
    expect(captionAttributes(null)).toEqual([
      [20, 0],
      [35, 0xffffffff],
      [36, 0xffffffff],
    ]);
  });

  test("under System, Windows' title bar is dark on a dark desktop, from the first window on", () => {
    expect(captionAttributes(null, true)[0]).toEqual([20, 1]);
    // A theme's own scheme wins over the desktop's.
    expect(captionAttributes(THEMES["github-light"], true)[0]).toEqual([20, 0]);
    const answer = (v: string) =>
      `\r\nHKEY_CURRENT_USER\\Software\\X\r\n    AppsUseLightTheme    REG_DWORD    ${v}\r\n\r\n`;
    expect(darkApps(answer("0x0"))).toBe(true);
    expect(darkApps(answer("0x1"))).toBe(false);
    // A Windows that never had the switch is light.
    expect(darkApps("")).toBe(false);
    // The other desktops dress a new System window by themselves.
    expect(["win32", "darwin", "linux"].map((p) => dressedAtOpen(null, p))).toEqual([
      true,
      false,
      false,
    ]);
    expect(dressedAtOpen("nord", "darwin")).toBe(true);
  });

  test("a window shows once its page is painted, at once from then on, and never after it closed", async () => {
    const said: string[] = [];
    const first = whenPainted(10_000);
    first.run(() => said.push("show"));
    expect(said).toEqual([]);
    first.painted();
    expect(said).toEqual(["show"]);
    first.run(() => said.push("again"));
    expect(said).toEqual(["show", "again"]);

    const never = whenPainted(5);
    never.run(() => said.push("late"));
    await Bun.sleep(40);
    expect(said.at(-1)).toBe("late");

    const closed = whenPainted(5);
    closed.run(() => said.push("closed"));
    closed.drop();
    await Bun.sleep(40);
    expect(said).not.toContain("closed");
  });
});
