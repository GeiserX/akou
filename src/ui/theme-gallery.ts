/**
 * The Appearance setting as a gallery (docs/ux/WINDOW.md W15.7): one radio group, each choice a small
 * picture of the window in its theme's own colours, with its name. The picture carries the theme's
 * `data-theme`, so it is painted by the theme's tokens (themes.ts) and never by colours of its own.
 */

import { h } from "./dom.ts";
import { segmented } from "./rows.ts";
import type { SettingWords } from "./settings-labels.ts";

/** One window: the side bar, Record, and two people talking. */
function picture(theme: string): HTMLElement {
  const line = (who: string, name: string) =>
    h("i", { class: `tp-line ${who}` }, h("b", {}, name), h("i"), h("i"));
  return h(
    "i",
    { class: "tp-win", attrs: { "data-theme": theme } },
    h("i", { class: "tp-side" }, h("i"), h("i"), h("i")),
    h(
      "i",
      { class: "tp-main" },
      h("i", { class: "tp-top" }, h("i", { class: "tp-rec" }), h("i", { class: "tp-go" })),
      line("tp-one", "Ana"),
      line("tp-two", "Ben"),
    ),
  );
}

export function themeGallery(id: string, w: SettingWords, value: string): HTMLElement {
  const { root, input } = segmented({
    id,
    label: w.label,
    options: w.choices ?? [],
    value,
    class: "pg-themes",
    // System is both of akou's own, side by side.
    picture: (v) =>
      h(
        "i",
        { class: "tp", attrs: { "aria-hidden": "true" } },
        ...(v === "system" ? ["light", "dark"] : [v]).map(picture),
      ),
  });
  input.dataset.key = "app.theme";
  return root;
}
