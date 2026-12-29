/**
 * The speaker popover's name field (WINDOW W8.3): a text box over a list of known people. Free text
 * and Enter name the speaker with what was typed. A click on a person picks them at once, and so
 * does Enter after moving to one with the arrow keys; nothing is picked that the user did not
 * choose. The list is drawn again when the call changes, and what is typed stays.
 */

import { foldText } from "../core/vocab/correct.ts";
import { h } from "./dom.ts";
import type { KnownPerson } from "./model.ts";

const FROM: Record<KnownPerson["from"], string> = {
  call: "in this call",
  voice: "saved voice",
  vocab: "word of this call",
};

export interface NameField {
  form: HTMLFormElement;
  /** Draws the list again from `people()`. */
  refresh(): void;
}

export function nameField(o: {
  label: string;
  value: string;
  /** The people to offer now, best first. */
  people: () => KnownPerson[];
  /** The user typed a name and pressed Enter or Save name. */
  typed: (name: string) => void;
  /** The user picked one of the people. */
  picked: (p: KnownPerson) => void;
  /** The list grew or shrank: the popover is placed again. */
  resized: () => void;
}): NameField {
  let shown: KnownPerson[] = [];
  let at = -1;
  /** Nothing typed yet: the name already there filters nothing. */
  let fresh = true;

  const input = h("input", {
    value: o.value,
    placeholder: "Name",
    role: "combobox",
    attrs: {
      "aria-label": o.label,
      "aria-autocomplete": "list",
      "aria-controls": "name-options",
      "aria-expanded": "false",
      autocomplete: "off",
    },
  });
  const list = h("ul", {
    id: "name-options",
    role: "listbox",
    hidden: true,
    attrs: { "aria-label": "People akou knows" },
  });
  const form = h(
    "form",
    {
      class: "pop-row name-form",
      on: {
        submit: (e) => {
          e.preventDefault();
          const person = shown[at];
          if (person) o.picked(person);
          else if (input.value.trim() !== "") o.typed(input.value.trim());
        },
      },
    },
    input,
    h("button", { type: "submit", class: "go" }, "Save name"),
    list,
  );

  const option = (p: KnownPerson, key: string) =>
    h(
      "li",
      { role: "option", attrs: { "data-from": p.from, "data-key": key } },
      h("span", { class: "known" }, p.spk ? `${p.name} (${p.spk})` : p.name),
      h("span", { class: "pop-note" }, p.spk ? `${FROM.call}: merge the two` : FROM[p.from]),
    );
  const mark = () => {
    [...list.children].forEach((li, i) => {
      li.setAttribute("aria-selected", String(i === at));
      if (i === at) li.scrollIntoView({ block: "nearest" });
    });
    if (at >= 0) input.setAttribute("aria-activedescendant", `name-option-${at}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const draw = () => {
    const q = fresh ? "" : foldText(input.value.trim());
    const kept = shown[at];
    // The call's words are not all people, so they wait until the user types.
    shown = o
      .people()
      .filter((p) => (q === "" ? p.from !== "vocab" : foldText(p.name).includes(q)));
    at = kept ? shown.findIndex((p) => p.name === kept.name && p.spk === kept.spk) : -1;
    // An offer that stays keeps its element, so a redraw between a press and its release never
    // swallows the click [DK-W1].
    const old = new Map([...list.children].map((li) => [(li as HTMLElement).dataset.key, li]));
    shown.forEach((p, i) => {
      const key = JSON.stringify([p.from, p.spk, p.name]);
      const li = old.get(key) ?? option(p, key);
      old.delete(key);
      li.id = `name-option-${i}`;
      if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
    });
    for (const li of old.values()) li.remove();
    list.hidden = shown.length === 0;
    input.setAttribute("aria-expanded", String(shown.length > 0));
    mark();
    o.resized();
  };

  input.addEventListener("input", () => {
    fresh = false;
    at = -1;
    draw();
  });
  input.addEventListener("keydown", (e) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || shown.length === 0) return;
    e.preventDefault();
    // One step past either end is the text box again.
    const n = shown.length + 1;
    at = ((at + 1 + (e.key === "ArrowDown" ? 1 : -1) + n) % n) - 1;
    mark();
  });
  // The focus stays in the box while the list is pressed.
  list.addEventListener("mousedown", (e) => e.preventDefault());
  list.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest("li");
    const person = li ? shown[[...list.children].indexOf(li)] : undefined;
    if (person) o.picked(person);
  });
  draw();
  return { form, refresh: draw };
}
