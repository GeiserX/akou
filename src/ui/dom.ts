/**
 * The window's only way to build DOM. Every piece of text from a transcript, a note, an answer or
 * a name goes in as a text node, never as markup: there is no `innerHTML` anywhere in `src/ui`
 * (a test greps for it), so a line that reads `<img src=x onerror=…>` renders as those characters.
 */

type Child = Node | string | number | null | undefined | false;

export interface Props {
  class?: string;
  id?: string;
  title?: string;
  type?: string;
  role?: string;
  hidden?: boolean;
  disabled?: boolean;
  tabIndex?: number;
  value?: string;
  placeholder?: string;
  /** `aria-*` and `data-*` attributes, and any other plain attribute. */
  attrs?: Record<string, string>;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (e: HTMLElementEventMap[K]) => void }>;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.id) el.id = props.id;
  if (props.title) el.title = props.title;
  if (props.role) el.setAttribute("role", props.role);
  if (props.hidden) el.hidden = true;
  if (props.tabIndex !== undefined) el.tabIndex = props.tabIndex;
  if (props.type !== undefined) el.setAttribute("type", props.type);
  if (props.disabled && "disabled" in el) (el as HTMLButtonElement).disabled = true;
  if (props.value !== undefined && "value" in el) (el as HTMLInputElement).value = props.value;
  if (props.placeholder !== undefined) el.setAttribute("placeholder", props.placeholder);
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  for (const [k, fn] of Object.entries(props.on ?? {})) {
    el.addEventListener(k, fn as EventListener);
  }
  append(el, ...children);
  return el;
}

/** Appends children; strings become text nodes. */
export function append(el: Node, ...children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === "string" || typeof c === "number" ? text(String(c)) : c);
  }
}

export function text(s: string): Text {
  return document.createTextNode(s);
}

/**
 * Sets a control's text only when it changed (TRAPS.md DK-W1). Writing `textContent`, even the same
 * words, replaces the text node, and WebKit drops the click of a press that landed on the old node:
 * a repaint between press and release (a new line every second or so) lost "Back to live".
 */
export function label(el: HTMLElement, s: string): void {
  if (el.textContent !== s) el.textContent = s;
}

/** Replaces an element's children. */
export function replace(el: Element, ...children: Child[]): void {
  el.replaceChildren();
  append(el, ...children);
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`the page has no #${id}`);
  return el as T;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** When the action `#toast` shows stops being offered; null when it shows none. */
let toastActionEnds: number | null = null;

/**
 * Moves the action `#toast` still offers (an Undo) into a row of `#toast-held`, where it stays for
 * the rest of its own time: a later message never takes an Undo away before then (TRAPS W13.3).
 */
function holdAction(el: HTMLElement): void {
  const ends = toastActionEnds;
  toastActionEnds = null;
  // clock: what is left of the action's own time.
  const left = ends === null ? 0 : ends - Date.now();
  const held = document.getElementById("toast-held");
  if (el.hidden || left <= 0 || !held) return;
  const focused = el.contains(document.activeElement);
  const row = h("div", { class: el.className });
  row.append(...el.childNodes);
  held.append(row);
  held.hidden = false;
  if (focused) row.querySelector<HTMLElement>(".toast-action")?.focus();
  // clock: the held row goes when its action's own time is up.
  setTimeout(() => {
    row.remove();
    held.hidden = held.childElementCount === 0;
  }, left);
}

/**
 * An open dialog covers the page, and the dialogs under it, and shuts them off from a pointer and a
 * screen reader: the message goes in the topmost one, and in the page when none is open.
 */
function placeToast(el: HTMLElement): void {
  const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
  const to = dialog ?? document.body;
  if (el.parentElement !== to) to.append(el);
  dialog?.addEventListener("close", toastOut, { once: true });
}

/**
 * Takes the message out of a dialog that closed. One function for all, so a dialog given it twice
 * runs it once; looked up in the dialog, which may have left the page already.
 */
function toastOut(e: Event): void {
  const el = (e.currentTarget as HTMLElement).querySelector<HTMLElement>("#toast");
  if (el) placeToast(el);
}

/**
 * A short message at the top of the window; errors in red. An `action` (a fix's Undo) is a button
 * after the text, and keeps the message up a little longer; a later message moves it aside rather
 * than replacing it.
 */
export function toast(
  message: string,
  kind: "error" | "info" = "error",
  action?: { label: string; run: () => void },
): void {
  const el = byId("toast");
  holdAction(el);
  placeToast(el);
  el.textContent = message;
  el.className = kind;
  el.hidden = false;
  const hide = () => {
    el.hidden = true;
    toastActionEnds = null;
  };
  const wait = action ? 10_000 : 6000;
  if (action) {
    el.append(
      " ",
      h(
        "button",
        {
          type: "button",
          class: "toast-action",
          on: {
            click: (e) => {
              const row = (e.currentTarget as HTMLElement).parentElement;
              if (row === el) {
                clearTimeout(toastTimer);
                hide();
              } else {
                const held = row?.parentElement;
                row?.remove();
                if (held) held.hidden = held.childElementCount === 0;
              }
              action.run();
            },
          },
        },
        action.label,
      ),
    );
    // clock: when this action stops being offered.
    toastActionEnds = Date.now() + wait;
  }
  clearTimeout(toastTimer);
  // clock: how long a toast stays on screen.
  toastTimer = setTimeout(hide, wait);
}

/** The × of a dialog's title row (WINDOW W15.8), for a dialog built in code. */
export function closeX(): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: "icon dialog-x",
      title: "Close (Esc)",
      attrs: { "aria-label": "Close" },
    },
    "×",
  );
}

/** What opened each open dialog, given the focus back when it closes. */
const openers = new WeakMap<HTMLDialogElement, Element | null>();

/**
 * The control the user last pressed or moved the focus to. WebKit gives a clicked button no
 * focus, so `document.activeElement` alone does not say which button opened a dialog; it focuses
 * the dialog around the button instead, which leaves the button as the control.
 */
let lastControl: Element | null = null;
let tracking = false;
function trackControls(): void {
  if (tracking) return;
  tracking = true;
  const control = "button, a[href], input, select, textarea, summary, [tabindex]";
  document.addEventListener(
    "pointerdown",
    (e) => {
      lastControl = (e.target as Element | null)?.closest?.(control) ?? null;
    },
    true,
  );
  document.addEventListener(
    "focusin",
    (e) => {
      const to = e.target as Element;
      if (lastControl && to !== lastControl && to.contains(lastControl)) return;
      lastControl = to;
    },
    true,
  );
}

/**
 * A modal dialog closes the way a window does (WINDOW W15.8): by its × (`.dialog-x`), by Escape,
 * which `showModal` gives it, and by a click on the backdrop, pressed and released there so a text
 * selection dragged out of a field closes nothing. Closed, it gives the focus back to what opened
 * it through `openModal`: WebKit and WebView2 do not all do it themselves. While `keep` answers
 * true the dialog holds an edit a stray click must not drop, and the backdrop does nothing; the ×
 * and Escape still close it, as its Close button does.
 */
export function closable(dialog: HTMLDialogElement, keep: () => boolean = () => false): void {
  trackControls();
  dialog.querySelector(".dialog-x")?.addEventListener("click", () => dialog.close());
  const outside = (e: MouseEvent) => {
    if (e.target !== dialog) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressed = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressed = outside(e);
  });
  dialog.addEventListener("click", (e) => {
    if (pressed && outside(e) && !keep()) dialog.close();
    pressed = false;
  });
  dialog.addEventListener("close", () => {
    const opener = openers.get(dialog);
    openers.delete(dialog);
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  });
}

/** Opens a `closable` dialog as a modal, remembering the control that opened it. */
export function openModal(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  const last = lastControl?.isConnected ? lastControl : null;
  openers.set(dialog, last ?? document.activeElement);
  dialog.showModal();
}

/** Whether a selection holds some of the text of `el`: Chromium also reports one it only touches. */
export function holdsText(range: Range, el: Element): boolean {
  if (!range.intersectsNode(el)) return false;
  const part = document.createRange();
  part.selectNodeContents(el);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
    part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
    part.setEnd(range.endContainer, range.endOffset);
  return part.toString().trim() !== "";
}

/**
 * A one-line text box that wraps and grows with what it holds, so a long note or a long line being
 * fixed reads whole: one row when empty, then as many rows as the text takes, up to `maxRows`,
 * after which it scrolls inside. It stays one line of text, as the input it replaces was: a line
 * break pasted in becomes a space, and the caller keeps Enter for its own action. With `breaks`,
 * the line breaks stay (a note, where Shift+Enter starts a new line). Returns `fit`, for the
 * caller to run after it sets the value itself or shows the box.
 */
export function autosize(area: HTMLTextAreaElement, maxRows = 12, breaks = false): () => void {
  const fit = () => {
    // Hidden, the box has no size to measure: back to its one row until it shows and is typed in.
    if (area.getClientRects().length === 0) {
      area.style.height = "";
      return;
    }
    const s = getComputedStyle(area);
    const edge = area.offsetHeight - area.clientHeight;
    const pad = Number.parseFloat(s.paddingTop) + Number.parseFloat(s.paddingBottom);
    const max = maxRows * Number.parseFloat(s.lineHeight) + pad + edge;
    area.style.height = "auto";
    const want = area.scrollHeight + edge;
    area.style.height = `${Math.min(want, max)}px`;
    area.style.overflowY = want > max ? "auto" : "hidden";
  };
  area.addEventListener("input", () => {
    if (!breaks && /[\r\n]/.test(area.value)) {
      const [from, to] = [area.selectionStart, area.selectionEnd];
      area.value = area.value.replace(/[\r\n]/g, " ");
      area.setSelectionRange(from, to);
    }
    fit();
  });
  return fit;
}

/**
 * Tells whether the user is scrolling `el` now: a wheel, a touch or a key in it within `holdMs`, or
 * its scrollbar held.
 */
export function scrollHand(el: HTMLElement, holdMs = 800): () => boolean {
  let last = Number.NEGATIVE_INFINITY;
  let held = false;
  const hand = () => {
    last = performance.now();
  };
  for (const type of ["wheel", "touchmove", "keydown"]) {
    el.addEventListener(type, hand, { passive: true });
  }
  // A press on the bar lands on the pane itself; the scroll it drives while held is by hand.
  el.addEventListener("mousedown", (e) => {
    held = e.target === el;
  });
  document.addEventListener("mouseup", () => {
    held = false;
  });
  return () => held || performance.now() - last <= holdMs;
}

/**
 * Wires a `.scrolls` pane (theme.css): its scrollbar shows on hover and while the user scrolls it
 * (wheel, touch, keys or a press on the bar), then fades. A scroll the code makes, such as a pane
 * following its newest line, shows nothing, so a live call does not flash the bar.
 */
export function quietScrollbar(el: HTMLElement, holdMs = 800): void {
  const byHand = scrollHand(el, holdMs);
  let hide: ReturnType<typeof setTimeout> | null = null;
  el.addEventListener("scroll", () => {
    if (!byHand()) return;
    el.dataset.scrolling = "";
    if (hide) clearTimeout(hide);
    // clock: the bar stays a moment after the last scroll by hand, then fades.
    hide = setTimeout(() => delete el.dataset.scrolling, holdMs);
  });
}
