/**
 * What the pages of server mode share (`server-page.ts`): the page shape, and the button that
 * asks before it acts. Their words that need no DOM are in `server-text.ts`.
 */

import { append, h } from "./dom.ts";
import { bringsForward } from "./first-click.ts";

export interface ServerScreen {
  readonly name: PageName;
  readonly title: string;
  readonly root: HTMLElement;
  /** The page is shown: read what it shows, and start following it. */
  show(): void;
  /** The page is hidden: stop following. */
  hide(): void;
}

export const PAGES = ["jobs", "models", "keys", "dictation", "settings"] as const;
export type PageName = (typeof PAGES)[number];

/**
 * A button that asks before it acts: the first press changes its label to `confirm`, the second
 * within five seconds runs `act`. `armed` keeps the state across a redraw of the row it is in.
 */
export function twoStep(
  o: { class: string; label: string; confirm: string; id: string; armed: Map<string, number> },
  act: () => void,
): HTMLButtonElement {
  const armedAt = o.armed.get(o.id);
  // clock: a confirm button stays armed for 5 s of real time.
  const live = armedAt !== undefined && Date.now() - armedAt < 5000;
  const b = h("button", { class: o.class, type: "button" }, live ? o.confirm : o.label);
  // `armed` marks the press that acts, so it does not read like the first.
  b.classList.toggle("armed", live);
  b.addEventListener("click", (e) => {
    const at = o.armed.get(o.id);
    // clock: a confirm button stays armed for 5 s of real time.
    if (at !== undefined && Date.now() - at < 5000) {
      // The click that only brought akou forward does not act (T4.48).
      if (bringsForward(e)) return;
      o.armed.delete(o.id);
      b.classList.remove("armed");
      act();
      return;
    }
    // clock: a confirm button stays armed for 5 s of real time.
    o.armed.set(o.id, Date.now());
    b.textContent = o.confirm;
    b.classList.add("armed");
    // clock: a confirm button stays armed for 5 s of real time.
    setTimeout(() => {
      if (o.armed.get(o.id) === undefined || b.textContent !== o.confirm) return;
      o.armed.delete(o.id);
      b.textContent = o.label;
      b.classList.remove("armed");
    }, 5000);
  });
  return b;
}

/** A section with its heading, the shape every page shares. */
export function section(title: string, ...children: (Node | null)[]): HTMLElement {
  const s = h("section", {}, h("h2", {}, title));
  append(s, ...children);
  return s;
}
