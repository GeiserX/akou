/**
 * The colours of akou (docs/ux/WINDOW.md W15.7). A theme is one object here and nothing else: the
 * stylesheets, the setting's values, the gallery in Settings and the tests all read this list.
 *
 * Every theme gives a value to every token of `TOKENS`. `tests/themes.test.ts` measures them: text at
 * 4.5:1 or more on each surface it is drawn on, marks at 3:1. Where a project's own colour falls
 * short, the nearest one that passes is used, with the project's colour in the comment beside it.
 * The projects' licences are in NOTICE.
 */

/** What a colour is for. In a stylesheet, `bg` is `var(--bg)`. */
export const TOKENS = [
  // The transcript and the pages.
  "bg",
  // The side bar, cards, fields and popovers.
  "panel",
  // Menus, chips and keys.
  "raised",
  // Hairlines, and the row under the pointer.
  "line",
  // A control's border.
  "line2",
  // The row chosen in a menu, and a tag: text is on it.
  "row",
  // The chosen segment.
  "chosen",
  "fg",
  // Labels and help.
  "dim",
  // Times, hints and placeholders.
  "faint",
  // The one primary action and the focus ring.
  "accent",
  "on-accent",
  // The recording red as a mark: the dot, the disc, the level.
  "rec",
  // The same red as text.
  "rec-text",
  // The same red under text: Stop, a failure's banner and toast.
  "rec-fill",
  "on-rec",
  // The square in the Stop disc, and the ring round the disc.
  "stop",
  "disc",
  "ok",
  "on-ok",
  // Amber as text and as a mark; the same amber under text.
  "warn",
  "warn-fill",
  "on-warn",
  // Information, never the accent: the glyph before a dim sentence.
  "info",
  // You, in the transcript and the speaker chips: neutral, never near the accent.
  "you",
  // The assistant and the agents, one colour each beside their notes.
  "agent",
  "agent2",
  "agent3",
  "agent4",
  // An agent's note: a step quieter than the user's own.
  "agent-text",
  // The other speakers, in the order they first speak (`speakerColour` in model.ts).
  "spk1",
  "spk2",
  "spk3",
  "spk4",
  "spk5",
  "spk6",
  "spk7",
  "spk8",
  // A switch: its track off and on, and its knob on each.
  "off",
  "knob",
  "on",
  "knob-on",
  "menu-shadow",
] as const;
export type Token = (typeof TOKENS)[number];

export interface Theme {
  /** As the gallery shows it. */
  name: string;
  /** What the native controls, menus and scrollbars follow. */
  scheme: "light" | "dark";
  colours: Readonly<Record<Token, `#${string}`>>;
}

export const THEMES = {
  // akou's own light colours.
  light: {
    name: "akou Light",
    scheme: "light",
    colours: {
      bg: "#fbfbfa",
      panel: "#f1f1ef",
      raised: "#ffffff",
      line: "#e4e4e1",
      line2: "#d6d6d2",
      row: "#d6d6d2",
      chosen: "#d6d6d2",
      fg: "#15171a",
      // was #6b7079, 4.4:1 on the panel
      dim: "#565b63",
      // was #a3a7ae, 2.3:1
      faint: "#60656d",
      accent: "#1f5fd6",
      "on-accent": "#ffffff",
      rec: "#ff453a",
      // the red is 3.3:1 as text
      "rec-text": "#c9261c",
      // white is 3.4:1 on the red
      "rec-fill": "#d3281e",
      "on-rec": "#ffffff",
      stop: "#ffffff",
      disc: "#f3b4ae",
      // was #32d74b, 1.8:1
      ok: "#017e1f",
      "on-ok": "#ffffff",
      // was #ffb340, 1.8:1
      warn: "#8a4b00",
      "warn-fill": "#ffb340",
      "on-warn": "#1a1300",
      // was #0f8a82, 4.1:1
      info: "#077972",
      you: "#4f555d",
      agent: "#7b3fb0",
      // was #0f7f92, 4.4:1 on the panel
      agent2: "#007689",
      agent3: "#9a5f10",
      agent4: "#2f62c4",
      "agent-text": "#464c55",
      spk1: "#a35200",
      spk2: "#04793d",
      spk3: "#7c1c9c",
      spk4: "#c02b1f",
      spk5: "#00737f",
      spk6: "#7a6a00",
      spk7: "#b01c78",
      spk8: "#3f6200",
      off: "#7f858e",
      knob: "#ffffff",
      on: "#1f8a3a",
      "knob-on": "#ffffff",
      "menu-shadow": "#0000001f",
    },
  },
  // akou's own dark colours.
  dark: {
    name: "akou Dark",
    scheme: "dark",
    colours: {
      bg: "#0d0e10",
      panel: "#15171a",
      raised: "#1b1e22",
      line: "#1f2226",
      line2: "#2a2e34",
      row: "#2a2e34",
      chosen: "#3a3f46",
      fg: "#f2f3f5",
      // was #8b9099, 4.2:1 on a menu's chosen row
      dim: "#9ca1aa",
      // was #565b64, 2.8:1
      faint: "#858b94",
      accent: "#6aa8ff",
      "on-accent": "#06101f",
      rec: "#ff453a",
      "rec-text": "#ff5a50",
      // white is 3.4:1 on the red
      "rec-fill": "#d92f25",
      "on-rec": "#ffffff",
      stop: "#ffffff",
      disc: "#6b1d19",
      ok: "#32d74b",
      "on-ok": "#06130a",
      warn: "#ffb340",
      "warn-fill": "#ffb340",
      "on-warn": "#1a1300",
      info: "#5ad1c8",
      you: "#b7bdc6",
      agent: "#c792ea",
      agent2: "#4fb8c9",
      agent3: "#d9a15b",
      agent4: "#7fa7f0",
      "agent-text": "#c3c8d1",
      spk1: "#f4c071",
      spk2: "#71f4a8",
      spk3: "#d371f4",
      spk4: "#f47c71",
      spk5: "#71f4ef",
      spk6: "#f4ef71",
      spk7: "#f471bd",
      spk8: "#9df471",
      off: "#4a4f57",
      knob: "#e9ebee",
      // was #2fb34a, 2.7:1 under the white knob
      on: "#28983f",
      "knob-on": "#ffffff",
      "menu-shadow": "#00000073",
    },
  },
  // https://github.com/catppuccin/palette (MIT).
  "catppuccin-mocha": {
    name: "Catppuccin Mocha",
    scheme: "dark",
    colours: {
      bg: "#1e1e2e",
      panel: "#181825",
      raised: "#313244",
      line: "#313244",
      line2: "#45475a",
      row: "#45475a",
      chosen: "#45475a",
      fg: "#cdd6f4",
      // subtext0 #a6adc8, lighter
      dim: "#b0b7d2",
      // overlay2 #9399b2, lighter
      faint: "#969cb6",
      accent: "#cba6f7",
      "on-accent": "#11111b",
      rec: "#f38ba8",
      "rec-text": "#f38ba8",
      "rec-fill": "#f38ba8",
      "on-rec": "#11111b",
      stop: "#11111b",
      disc: "#6c3b4d",
      ok: "#a6e3a1",
      "on-ok": "#11111b",
      warn: "#f9e2af",
      "warn-fill": "#f9e2af",
      "on-warn": "#11111b",
      info: "#94e2d5",
      you: "#cdd6f4",
      agent: "#cba6f7",
      agent2: "#89dceb",
      agent3: "#fab387",
      agent4: "#89b4fa",
      "agent-text": "#bac2de",
      spk1: "#fab387",
      spk2: "#a6e3a1",
      spk3: "#cba6f7",
      spk4: "#f38ba8",
      spk5: "#94e2d5",
      spk6: "#f9e2af",
      spk7: "#f5c2e7",
      spk8: "#89b4fa",
      off: "#6c7086",
      knob: "#cdd6f4",
      on: "#a6e3a1",
      "knob-on": "#1e1e2e",
      "menu-shadow": "#11111bb3",
    },
  },
  // https://github.com/catppuccin/palette (MIT).
  "catppuccin-latte": {
    name: "Catppuccin Latte",
    scheme: "light",
    colours: {
      bg: "#eff1f5",
      panel: "#e6e9ef",
      raised: "#eff1f5",
      line: "#dce0e8",
      line2: "#ccd0da",
      row: "#ccd0da",
      chosen: "#ccd0da",
      fg: "#4c4f69",
      // subtext1 #5c5f77, darker
      dim: "#54576f",
      // subtext0 #6c6f85, darker
      faint: "#5d6076",
      // mauve #8839ef, darker
      accent: "#8636ec",
      "on-accent": "#ffffff",
      rec: "#d20f39",
      // red #d20f39, darker
      "rec-text": "#cb0535",
      "rec-fill": "#d20f39",
      "on-rec": "#ffffff",
      stop: "#ffffff",
      disc: "#eab0bd",
      // green #40a02b, darker
      ok: "#1e7800",
      "on-ok": "#ffffff",
      // yellow #df8e1d, darker
      warn: "#7f4e01",
      // the fill is yellow itself; the text on it is Mocha's crust
      "warn-fill": "#df8e1d",
      "on-warn": "#11111b",
      // teal #179299, darker
      info: "#007379",
      you: "#4c4f69",
      // mauve #8839ef, darker
      agent: "#8636ec",
      // sapphire #209fb5, darker
      agent2: "#067283",
      // peach #fe640b, darker
      agent3: "#b44300",
      // blue #1e66f5, darker
      agent4: "#125bea",
      "agent-text": "#4c4f69",
      // peach #fe640b, darker
      spk1: "#b44300",
      // green #40a02b, darker
      spk2: "#1e7800",
      // mauve #8839ef, darker
      spk3: "#8636ec",
      // red #d20f39, darker
      spk4: "#cf0637",
      // teal #179299, darker
      spk5: "#007379",
      // yellow #df8e1d, darker
      spk6: "#896000",
      // pink #ea76cb, darker
      spk7: "#aa3b90",
      // blue #1e66f5, darker
      spk8: "#125bea",
      off: "#7c7f93",
      knob: "#eff1f5",
      // green #40a02b, darker
      on: "#2f8a1c",
      "knob-on": "#eff1f5",
      "menu-shadow": "#4c4f6933",
    },
  },
  // https://github.com/dracula/dracula-theme (MIT).
  dracula: {
    name: "Dracula",
    scheme: "dark",
    colours: {
      bg: "#282a36",
      panel: "#21222c",
      raised: "#343746",
      line: "#343746",
      line2: "#44475a",
      row: "#44475a",
      chosen: "#44475a",
      fg: "#f8f8f2",
      // comment #6272a4, lighter
      dim: "#a8b9ec",
      // comment #6272a4, lighter
      faint: "#91a2d7",
      accent: "#bd93f9",
      "on-accent": "#21222c",
      rec: "#ff5555",
      // red #ff5555, lighter
      "rec-text": "#ff7b75",
      "rec-fill": "#ff5555",
      "on-rec": "#1a0506",
      stop: "#ffffff",
      disc: "#6e3040",
      ok: "#50fa7b",
      "on-ok": "#21222c",
      warn: "#ffb86c",
      "warn-fill": "#ffb86c",
      "on-warn": "#21222c",
      info: "#8be9fd",
      you: "#f8f8f2",
      agent: "#bd93f9",
      agent2: "#8be9fd",
      agent3: "#ffb86c",
      agent4: "#ff79c6",
      "agent-text": "#dcdde6",
      spk1: "#ffb86c",
      spk2: "#50fa7b",
      spk3: "#bd93f9",
      // red #ff5555, lighter
      spk4: "#ff7b75",
      spk5: "#8be9fd",
      spk6: "#f1fa8c",
      spk7: "#ff79c6",
      // comment #6272a4, lighter
      spk8: "#91a2d7",
      off: "#6272a4",
      knob: "#f8f8f2",
      on: "#50fa7b",
      "knob-on": "#282a36",
      "menu-shadow": "#00000080",
    },
  },
  // https://github.com/nordtheme/nord (MIT).
  nord: {
    name: "Nord",
    scheme: "dark",
    colours: {
      bg: "#2e3440",
      panel: "#292e39",
      raised: "#3b4252",
      line: "#3b4252",
      line2: "#434c5e",
      row: "#434c5e",
      chosen: "#4c566a",
      fg: "#eceff4",
      dim: "#d8dee9",
      // between nord3 and nord4, which has no step here
      faint: "#b4bccb",
      accent: "#88c0d0",
      "on-accent": "#2e3440",
      // nord11 #bf616a, lighter
      rec: "#dd6b76",
      // nord11 #bf616a, lighter
      "rec-text": "#f7939b",
      // nord11 #bf616a, darker
      "rec-fill": "#b04f59",
      "on-rec": "#ffffff",
      stop: "#ffffff",
      disc: "#6b434c",
      ok: "#a3be8c",
      "on-ok": "#2e3440",
      warn: "#ebcb8b",
      "warn-fill": "#ebcb8b",
      "on-warn": "#2e3440",
      info: "#8fbcbb",
      you: "#e5e9f0",
      // nord15 #b48ead, lighter
      agent: "#cba4c4",
      agent2: "#88c0d0",
      // nord12 #d08770, lighter
      agent3: "#ea9f87",
      // nord9 #81a1c1, lighter
      agent4: "#92b3d3",
      "agent-text": "#d8dee9",
      // nord12 #d08770, lighter
      spk1: "#e0997b",
      spk2: "#a3be8c",
      // nord15 #b48ead, lighter
      spk3: "#c89ad4",
      // nord11 #bf616a, lighter
      spk4: "#f08e99",
      spk5: "#88c0d0",
      spk6: "#ebcb8b",
      // nord15 #b48ead, lighter
      spk7: "#eab8d6",
      // nord10 #5e81ac, lighter
      spk8: "#8daae3",
      off: "#697690",
      knob: "#eceff4",
      on: "#a3be8c",
      "knob-on": "#2e3440",
      "menu-shadow": "#191d2499",
    },
  },
  // https://github.com/morhetz/gruvbox (MIT/X11).
  "gruvbox-dark": {
    name: "Gruvbox Dark",
    scheme: "dark",
    colours: {
      bg: "#282828",
      panel: "#1d2021",
      raised: "#3c3836",
      line: "#3c3836",
      line2: "#504945",
      row: "#504945",
      chosen: "#504945",
      fg: "#ebdbb2",
      // light3 #bdae93, lighter
      dim: "#cbbb9f",
      // light4 #a89984, lighter
      faint: "#b2a28d",
      // bright_blue #83a598, lighter
      accent: "#89ab9e",
      "on-accent": "#1d2021",
      rec: "#fb4934",
      // bright_red #fb4934, lighter
      "rec-text": "#fe7d6a",
      "rec-fill": "#fb4934",
      "on-rec": "#1d0a07",
      stop: "#ffffff",
      disc: "#6e2a22",
      ok: "#b8bb26",
      "on-ok": "#1d2021",
      warn: "#fabd2f",
      "warn-fill": "#fabd2f",
      "on-warn": "#1d2021",
      info: "#8ec07c",
      you: "#ebdbb2",
      // bright_purple #d3869b, lighter
      agent: "#db8da2",
      agent2: "#8ec07c",
      // bright_orange #fe8019, lighter
      agent3: "#fe8223",
      // bright_blue #83a598, lighter
      agent4: "#89ab9e",
      "agent-text": "#d5c4a1",
      // bright_orange #fe8019, lighter
      spk1: "#fe8223",
      spk2: "#b8bb26",
      // bright_purple #d3869b, lighter
      spk3: "#db8da2",
      // bright_red #fb4934, lighter
      spk4: "#fe6f5c",
      spk5: "#8ec07c",
      spk6: "#fabd2f",
      // neutral_purple #b16286, lighter
      spk7: "#d98adf",
      // bright_blue #83a598 and faded_blue #076678, lighter
      spk8: "#83b5c4",
      off: "#7c6f64",
      knob: "#fbf1c7",
      on: "#b8bb26",
      "knob-on": "#282828",
      "menu-shadow": "#00000080",
    },
  },
  // https://github.com/altercation/solarized (MIT).
  "solarized-light": {
    name: "Solarized Light",
    scheme: "light",
    colours: {
      bg: "#fdf6e3",
      panel: "#eee8d5",
      raised: "#fdf6e3",
      line: "#e6dfca",
      line2: "#dbd3bb",
      row: "#dbd3bb",
      chosen: "#dbd3bb",
      // base02: base00 #657b83 is 4.1:1
      fg: "#073642",
      // base01 #586e75, darker
      dim: "#475c63",
      // base00 #657b83, darker
      faint: "#4f656d",
      // blue #268bd2, darker
      accent: "#006baa",
      "on-accent": "#fdf6e3",
      rec: "#dc322f",
      // red #dc322f, darker
      "rec-text": "#cb1b1f",
      // red #dc322f, darker
      "rec-fill": "#cb1b1f",
      "on-rec": "#ffffff",
      stop: "#ffffff",
      disc: "#efb9a8",
      // green #859900, darker
      ok: "#5f6e04",
      "on-ok": "#fdf6e3",
      // yellow #b58900, darker
      warn: "#705502",
      // yellow itself, under base03
      "warn-fill": "#b58900",
      "on-warn": "#002b36",
      // cyan #2aa198, darker
      info: "#01746d",
      you: "#073642",
      // violet #6c71c4, darker
      agent: "#5b5fb0",
      // cyan #2aa198, darker
      agent2: "#01746d",
      // orange #cb4b16, darker
      agent3: "#b63d03",
      // blue #268bd2, darker
      agent4: "#006baa",
      "agent-text": "#475c63",
      // orange #cb4b16, darker
      spk1: "#ad4800",
      // green #859900, darker
      spk2: "#4f7000",
      // violet #6c71c4, darker
      spk3: "#5b5fb0",
      // red #dc322f, darker
      spk4: "#cb1b1f",
      // cyan #2aa198, darker
      spk5: "#01746d",
      // yellow #b58900, darker
      spk6: "#826202",
      // magenta #d33682, darker
      spk7: "#c12073",
      // blue #268bd2, darker
      spk8: "#006baa",
      off: "#7f8f90",
      knob: "#fdf6e3",
      // green #859900, darker
      on: "#6f8000",
      "knob-on": "#fdf6e3",
      "menu-shadow": "#586e7533",
    },
  },
  // https://github.com/tokyo-night/tokyo-night-vscode-theme (MIT).
  "tokyo-night": {
    name: "Tokyo Night",
    scheme: "dark",
    colours: {
      bg: "#1a1b26",
      panel: "#16161e",
      raised: "#202330",
      line: "#202330",
      line2: "#363b54",
      row: "#363b54",
      chosen: "#363b54",
      fg: "#c0caf5",
      // #787c99, lighter
      dim: "#a4a8c7",
      // #787c99, lighter
      faint: "#888ca9",
      accent: "#7aa2f7",
      "on-accent": "#16161e",
      rec: "#f7768e",
      "rec-text": "#f7768e",
      "rec-fill": "#f7768e",
      "on-rec": "#16161e",
      stop: "#16161e",
      disc: "#6b3a4c",
      ok: "#9ece6a",
      "on-ok": "#16161e",
      warn: "#e0af68",
      "warn-fill": "#e0af68",
      "on-warn": "#16161e",
      info: "#7dcfff",
      you: "#a9b1d6",
      agent: "#bb9af7",
      agent2: "#2ac3de",
      agent3: "#ff9e64",
      agent4: "#7aa2f7",
      "agent-text": "#a9b1d6",
      spk1: "#ff9e64",
      spk2: "#9ece6a",
      spk3: "#bb9af7",
      spk4: "#f7768e",
      spk5: "#73daca",
      spk6: "#e0af68",
      spk7: "#7dcfff",
      spk8: "#7aa2f7",
      off: "#565c7a",
      knob: "#c0caf5",
      on: "#9ece6a",
      "knob-on": "#1a1b26",
      "menu-shadow": "#00000080",
    },
  },
  // https://github.com/rose-pine/palette (MIT).
  "rose-pine": {
    name: "Rosé Pine",
    scheme: "dark",
    colours: {
      bg: "#191724",
      panel: "#1f1d2e",
      raised: "#26233a",
      line: "#26233a",
      line2: "#403d52",
      row: "#403d52",
      chosen: "#403d52",
      fg: "#e0def4",
      // subtle #908caa, lighter
      dim: "#afabca",
      // subtle #908caa, lighter
      faint: "#918daa",
      accent: "#ebbcba",
      "on-accent": "#191724",
      rec: "#eb6f92",
      "rec-text": "#eb6f92",
      "rec-fill": "#eb6f92",
      "on-rec": "#191724",
      stop: "#191724",
      disc: "#63344b",
      // the palette has no green: leaf #95b1ac, greener
      ok: "#9fd0a6",
      "on-ok": "#191724",
      warn: "#f6c177",
      "warn-fill": "#f6c177",
      "on-warn": "#191724",
      info: "#9ccfd8",
      you: "#e0def4",
      agent: "#c4a7e7",
      agent2: "#9ccfd8",
      agent3: "#f6c177",
      // pine #31748f, lighter
      agent4: "#5496b2",
      "agent-text": "#c9c6e0",
      spk1: "#f6c177",
      spk2: "#9ccfd8",
      spk3: "#c4a7e7",
      spk4: "#eb6f92",
      // pine #31748f, lighter
      spk5: "#5496b2",
      spk6: "#ebbcba",
      // subtle
      spk7: "#908caa",
      spk8: "#95b1ac",
      off: "#6e6a86",
      knob: "#e0def4",
      // as ok
      on: "#9fd0a6",
      "knob-on": "#191724",
      "menu-shadow": "#00000080",
    },
  },
  // https://github.com/primer/primitives (MIT).
  "github-light": {
    name: "GitHub Light",
    scheme: "light",
    colours: {
      bg: "#ffffff",
      panel: "#f6f8fa",
      raised: "#ffffff",
      line: "#e6eaef",
      line2: "#d1d9e0",
      row: "#d1d9e0",
      chosen: "#d1d9e0",
      fg: "#1f2328",
      // fgColor-muted #59636e, darker
      dim: "#545d68",
      faint: "#59636e",
      accent: "#0969da",
      "on-accent": "#ffffff",
      rec: "#cf222e",
      "rec-text": "#d1242f",
      "rec-fill": "#cf222e",
      "on-rec": "#ffffff",
      stop: "#ffffff",
      disc: "#f4c1c4",
      ok: "#1a7f37",
      "on-ok": "#ffffff",
      // fgColor-attention #9a6700, darker
      warn: "#855904",
      // bgColor-attention-emphasis
      "warn-fill": "#9a6700",
      "on-warn": "#ffffff",
      info: "#1b7c83",
      you: "#59636e",
      agent: "#8250df",
      agent2: "#1b7c83",
      agent3: "#bc4c00",
      agent4: "#0969da",
      "agent-text": "#454c54",
      // severe #bc4c00, darker
      spk1: "#ba4b00",
      spk2: "#1a7f37",
      // done #8250df, darker
      spk3: "#7f4edb",
      spk4: "#d1242f",
      // teal #1b7c83, darker
      spk5: "#1b7a81",
      // fgColor-attention #9a6700, darker
      spk6: "#8a6a00",
      // sponsors #bf3989, darker
      spk7: "#bc3786",
      spk8: "#0969da",
      off: "#818b98",
      knob: "#ffffff",
      on: "#1f883d",
      "knob-on": "#ffffff",
      "menu-shadow": "#25292e33",
    },
  },
  // akou's own: text at 7:1 or more, borders at 3:1 or more.
  "high-contrast": {
    name: "High Contrast",
    scheme: "dark",
    colours: {
      bg: "#000000",
      panel: "#000000",
      raised: "#141414",
      // The row under the pointer and the open call: its times are 7.3:1 on it.
      line: "#484848",
      line2: "#6b6b6b",
      row: "#484848",
      chosen: "#484848",
      fg: "#ffffff",
      dim: "#f0f0f0",
      faint: "#e6e6e6",
      accent: "#ffe000",
      "on-accent": "#000000",
      rec: "#ff5248",
      "rec-text": "#ff8a82",
      "rec-fill": "#ff8a82",
      "on-rec": "#000000",
      stop: "#ffffff",
      disc: "#ffffff",
      ok: "#4be36a",
      "on-ok": "#000000",
      warn: "#ffc400",
      "warn-fill": "#ffc400",
      "on-warn": "#000000",
      info: "#5fe0ff",
      you: "#ffffff",
      agent: "#d9a6ff",
      agent2: "#5fe0ff",
      agent3: "#ffb060",
      agent4: "#9cc2ff",
      "agent-text": "#ffffff",
      spk1: "#ffa64d",
      spk2: "#4be36a",
      spk3: "#cf9dff",
      spk4: "#ff8a82",
      spk5: "#4fe0e0",
      spk6: "#ffe94d",
      spk7: "#ff8ad8",
      spk8: "#8ab8ff",
      off: "#767676",
      knob: "#ffffff",
      on: "#4be36a",
      "knob-on": "#000000",
      "menu-shadow": "#000000ff",
    },
  },
} satisfies Record<string, Theme>;
export type ThemeId = keyof typeof THEMES;
export const THEME_IDS = Object.keys(THEMES) as ThemeId[];

export const isTheme = (v: unknown): v is ThemeId =>
  typeof v === "string" && Object.hasOwn(THEMES, v);

/**
 * The island of the dictation pill and the draft window: black in every theme, since it is drawn as
 * a part of the screen's edge.
 */
const ISLAND = {
  island: "#000000",
  "island-fg": "#ffffff",
  "island-rec": "#ff5a45",
  "island-shadow": "#00000080",
};

const block = (selector: string, t: Theme, more: Record<string, string> = {}): string => {
  // A select's arrows: an image in a stylesheet cannot read a token.
  const caret = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='m5 6 3-3 3 3M5 10l3 3 3-3' fill='none' stroke='%23${t.colours.dim.slice(1)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`;
  const vars = Object.entries({ ...more, ...t.colours, caret });
  return `${selector} {\n  color-scheme: ${t.scheme};\n${vars.map(([k, v]) => `  --${k}: ${v};\n`).join("")}}\n`;
};

/**
 * The themes as CSS, put before each stylesheet (`stylesheet` in src/main/window/bundle.ts). A page
 * with no `data-theme`, or one no theme has, follows the system between akou's own light and dark.
 * The attribute works on any element, so a swatch in the gallery wears its own theme.
 */
export function themesCss(themes: Record<string, Theme> = THEMES): string {
  return [
    block(":root", THEMES.dark, ISLAND),
    `@media (prefers-color-scheme: light) {\n${block(":root", THEMES.light)}}\n`,
    ...Object.entries(themes).map(([id, t]) => block(`[data-theme="${id}"]`, t)),
  ].join("");
}
