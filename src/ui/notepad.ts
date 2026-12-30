/**
 * The notepad (docs/DESIGN.md section 5.1): a plain-text pane beside the transcript. A line becomes
 * a `note` event when the user presses Enter, and not before; Shift+Enter starts a new line inside
 * the same note. The note carries the wall time of its first keystroke and the last log entry
 * visible then, so it can be tied to what was being said; a draft left untouched for more than
 * NOTE_IDLE_MS takes the time of the next keystroke or of the Enter that sends it instead. The list
 * keeps its newest note in view unless the user has scrolled up to read.
 *
 * The notes read as one document in time order (WINDOW section 6.1). A `# ` note is a heading with
 * its time; any other note shows its time, its author, Edit and Delete on hover or focus. A click on
 * a time scrolls the transcript there and plays from it. The user's own notes are in full strength;
 * an agent's have a coloured line at the left, one line per agent, and the authors are named with
 * their counts over the list (TRAPS "Agent-authored notes indistinguishable from the user's"). A
 * line akou wrote from a fix of a transcript line ("Fixed: versal -> Vercel", `from: fix`) says so.
 * Markers: `- `, `[] ` (action, with a box to tick), `? ` (question), `# `, on the note's first line.
 */

import { formatWall } from "../core/log/clock.ts";
import type { CallView, NoteView } from "../core/log/fold.ts";
import { noteLine } from "../core/log/notes.ts";
import { autosize, byId, h, holdsText, replace, scrollHand, toast } from "./dom.ts";
import {
  filterNotes,
  type NoteFilter,
  noteAgent,
  noteAuthors,
  noteKind,
  noteWords,
} from "./model.ts";
import type { Transport } from "./protocol.ts";

export const PAUSE_SAVES_MS = 2000;

/**
 * A draft untouched for longer than this is timed again at the next keystroke or at the Enter that
 * sends it. Writing a long note takes well under a minute, so normal typing keeps the time of its
 * first keystroke; a note begun, left, and sent minutes later belongs to when it was sent.
 */
export const NOTE_IDLE_MS = 60_000;

/** An Enter that sends: not Shift+Enter, and not one that confirms an input method's candidate. */
function sends(e: KeyboardEvent): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}

/** How close to the end of the list, in pixels, still counts as at the newest note. */
const AT_END_PX = 4;

/** What a screen reader hears, and a copy of the notes has, for the glyph drawn instead. */
const SAID: Partial<Record<ReturnType<typeof noteKind>, string>> = {
  action: "Action: ",
  question: "Question: ",
};

/** How many lines at the left tell agents apart (theme.css); the next agent starts over. */
const AGENT_LINES = 4;

const NONE: Record<NoteFilter, string> = {
  all: "No notes yet. Write one below. An agent's notes show here too.",
  action: "No actions in this call yet.",
  question: "No questions in this call yet.",
};

/** The note being typed: when it began, what was visible then, and its last keystroke. */
interface Draft {
  w: number;
  afterSeq: number;
  last: number;
}

/** The line that marks one agent's notes: its colour and its stroke, in the list and over it. */
function agentLine(agent: number): Record<string, string> {
  return { "data-line": String(agent % AGENT_LINES) };
}

export interface NotepadDeps {
  t: Transport;
  call(): string | null;
  view(): CallView | null;
  jumpTo(w: number): void;
}

export class NotepadPane {
  private readonly list = byId("notes");
  /** What scrolls: the pane around the list. */
  private readonly pane = byId("pane-notes");
  /** The list follows its newest note while this holds: until the user scrolls up, again at the end. */
  private pinned = true;
  private readonly input = byId<HTMLTextAreaElement>("note-input");
  /** The note box grows with the note (WINDOW section 6), so a long one reads whole. */
  private readonly fit = autosize(this.input, 12, true);
  private readonly authors = byId("note-authors");
  private readonly filters = byId("note-filter");
  private readonly none = byId("notes-empty");
  private readonly rest = byId<HTMLButtonElement>("notes-hidden");
  private filter: NoteFilter = "all";
  /** Where the user was reading when a filter went on, to come back to; null at the newest note. */
  private allTop: number | null = null;
  /** The rows on screen by note id, each with what it was drawn from: an unchanged one is kept. */
  private rows = new Map<string, { from: string; el: HTMLElement }>();
  private draft: Draft | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** The note being edited in place. Its row stays put on a redraw, which would drop the edit. */
  private editing: string | null = null;
  /** Sizes the field of the note being edited; stale once it closed, when it measures nothing. */
  private fitEdit: (() => void) | null = null;

  /** Where the pane was at the last scroll seen or made. */
  private lastTop = 0;
  /** The list's and the pane's heights when last looked at: at most a frame old while they show. */
  private seen = { list: 0, pane: 0 };
  private readonly byHand = scrollHand(this.pane);

  constructor(private readonly d: NotepadDeps) {
    this.input.addEventListener("input", () => {
      this.onInput();
    });
    this.input.addEventListener("keydown", (e) => {
      // Shift+Enter is left to the box, which puts a line break in the note.
      if (sends(e)) {
        e.preventDefault();
        void this.commit();
      }
    });
    this.list.addEventListener("click", (e) => this.onClick(e));
    document.addEventListener("copy", (e) => this.onCopy(e));
    this.list.addEventListener("change", (e) => this.onTick(e));
    this.filters.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("button[data-show]");
      if (b) this.show(b.dataset.show as NoteFilter);
    });
    this.rest.addEventListener("click", () => {
      this.show("all");
      // The button is gone now: focus goes to the filter that did what it said.
      this.filters.querySelector<HTMLElement>("button")?.focus();
    });
    this.pane.addEventListener("scroll", () => this.look());
    // A key in the note box, or in a note being edited, measures its field at one row first, which
    // moves the list: look before that, and follow after.
    const side = byId("side");
    side.addEventListener("input", () => this.look(), true);
    side.addEventListener("input", () => this.follow());
    // The pane or a note changing size (a resize, a note growing while edited) keeps the end in view.
    const follow = new ResizeObserver(() => {
      this.look();
      this.follow();
    });
    follow.observe(this.pane);
    follow.observe(this.list);
    // A new width of the column wraps the note box anew, and so does its return after another page.
    new ResizeObserver(() => this.refit()).observe(side);
  }

  /** The column's text or width changed: the note box, and a note being edited, take their rows again. */
  refit(): void {
    this.look();
    this.fit();
    this.fitEdit?.();
    this.follow();
  }

  private atEnd(): boolean {
    const p = this.pane;
    return p.scrollHeight - p.scrollTop - p.clientHeight <= AT_END_PX;
  }

  /**
   * Takes in where the user scrolled to. The browser reports a scroll only at the next frame, so
   * this also runs before the page changes the list or its room, and never between such a change
   * and `follow`. Only a move up leaves the newest note. A list that got shorter, or a pane that got
   * taller, is moved up too, but by the browser and to its end; a pane that got shorter is off its
   * end without having moved. Two sizes before the first look, as when a window is resized fast, do
   * both: moved up by the first, off its end by the second. So at a new size only the user's hand
   * counts.
   */
  private look(): void {
    const top = this.pane.scrollTop;
    // Behind another page the pane has no size and no position.
    if (this.pane.clientHeight === 0 || top === this.lastTop) return;
    if (this.atEnd()) this.pinned = true;
    else if (top < this.lastTop && (!this.resized() || this.byHand())) this.pinned = false;
    this.lastTop = top;
    this.remember();
  }

  private resized(): boolean {
    return this.pane.scrollHeight !== this.seen.list || this.pane.clientHeight !== this.seen.pane;
  }

  private remember(): void {
    this.seen = { list: this.pane.scrollHeight, pane: this.pane.clientHeight };
  }

  /** Scrolls to the newest note, unless the user scrolled up to read. */
  private follow(): void {
    if (this.pane.clientHeight === 0) return;
    if (this.pinned) {
      if (!this.atEnd()) this.pane.scrollTop = this.pane.scrollHeight;
      this.lastTop = this.pane.scrollTop;
    }
    // Also for a user who scrolled up: at every change of size, so that the sizes are never old when
    // the list follows again.
    this.remember();
  }

  reset(): void {
    this.draft = null;
    this.editing = null;
    this.input.value = "";
    this.fit();
    this.lastTop = this.pane.scrollTop;
    // A call opens at its newest note, with every note shown.
    this.pinned = true;
    this.filter = "all";
    this.allTop = null;
    this.render();
  }

  /** Shows only one kind, at its newest; All comes back to where the user was reading. */
  private show(filter: NoteFilter): void {
    if (filter === this.filter) return;
    this.look();
    if (this.filter === "all") this.allTop = this.pinned ? null : this.pane.scrollTop;
    this.filter = filter;
    this.pinned = true;
    this.render();
    if (filter === "all" && this.allTop !== null) {
      this.pinned = false;
      this.pane.scrollTop = this.allTop;
      this.lastTop = this.pane.scrollTop;
    }
  }

  private onInput(): void {
    const v = this.d.view();
    if (!v) return;
    if (this.input.value.trim() === "") {
      // An emptied box drops the draft: what is typed next is a new note with its own time.
      this.draft = null;
      return;
    }
    // clock: a note is placed at the moment the user starts typing it.
    const now = Date.now();
    this.draft = this.timed(this.draft, now, v) ?? { w: now, afterSeq: v.lastSeq, last: now };
    this.draft.last = now;
  }

  /**
   * The draft as it stands at `now`: kept while the user is busy with it, or timed again at `now`
   * (and at the log's end then) once it sat untouched past NOTE_IDLE_MS. A clock set back past the
   * draft's start times it again too, since the API refuses a note from the future.
   */
  private timed(draft: Draft | null, now: number, v: CallView | null): Draft | null {
    if (!draft || !v || (now - draft.last <= NOTE_IDLE_MS && now >= draft.w)) return draft;
    return { w: now, afterSeq: v.lastSeq, last: now };
  }

  /** Saves the note on Enter and empties the box for the next one. */
  private commit(): Promise<void> {
    const text = this.input.value.trim();
    // clock: an Enter after a long pause times the note at the Enter.
    const draft = this.timed(this.draft, Date.now(), this.d.view());
    const call = this.d.call();
    this.look();
    this.input.value = "";
    // At once, not at the next frame: a note typed and sent within one frame leaves the list its old
    // height but off its end, which no observer reports and the scroll event reads as the user's.
    this.refit();
    this.draft = null;
    if (!call || !draft || text === "") return this.saving;
    // The user's own note brings the list back to the end, where it shows.
    this.pinned = true;
    this.allTop = null;
    this.saving = this.saving.then(async () => {
      const r = await this.d.t
        .request<{ note?: { id: string }; message?: string }>("POST", `/calls/${call}/notes`, {
          text,
          w: draft.w,
          afterSeq: draft.afterSeq,
        })
        .catch(() => null);
      if (r && r.status < 400 && r.body.note) return;
      toast(message(r?.body, "the note was not saved"));
      // Only Enter sends now, so a failed note goes back in the box with its time, to send
      // again; a next note already being typed there is left alone. The failure counts as a
      // keystroke: a quick retry keeps the note's time, and one left past NOTE_IDLE_MS is timed
      // again at the keystroke or Enter that comes after, as any idle draft is.
      if (this.d.call() === call && this.input.value.trim() === "") {
        this.input.value = text;
        this.refit();
        // clock: the moment the note came back to the box.
        this.draft = { ...draft, last: Date.now() };
      }
    });
    return this.saving;
  }

  /** Draws the notepad from the fold. */
  render(): void {
    this.look();
    const v = this.d.view();
    const tz = v?.call?.tz ?? "UTC";
    const notes = v?.call ? v.notes() : [];
    // An edited note that was deleted elsewhere takes its edit with it.
    if (!notes.some((n) => n.id === this.editing)) this.editing = null;
    const authors = noteAuthors(notes);
    this.drawHead(notes, authors);
    // An edited note stays while it is edited, also when it no longer passes the filter.
    const shown = filterNotes(notes, this.filter, this.editing);
    this.none.hidden = shown.length > 0 || !v?.call;
    this.none.textContent = NONE[this.filter];
    const hidden = notes.length - shown.length;
    this.rest.hidden = hidden === 0;
    this.rest.textContent = `${hidden} more ${hidden === 1 ? "note" : "notes"} hidden · Show all`;

    const line = new Map(authors.flatMap((a) => (a.agent === null ? [] : [[a.name, a.agent]])));
    const rows = new Map<string, { from: string; el: HTMLElement }>();
    for (const n of shown) {
      const agent = line.get(noteAgent(n) ?? "") ?? null;
      const from = JSON.stringify([n.text, n.w, n.by, n.from, n.done, agent, tz]);
      const cur = this.rows.get(n.id);
      const keep = cur && (n.id === this.editing || cur.from === from);
      rows.set(n.id, keep ? cur : { from, el: this.noteRow(n, tz, agent) });
    }
    this.rows = rows;
    this.place([...rows.values()].map((r) => r.el));
  }

  /** The authors with their counts, and the filter with its own. */
  private drawHead(notes: readonly NoteView[], authors: ReturnType<typeof noteAuthors>): void {
    replace(
      this.authors,
      ...(authors.length === 0 ? ["Notes"] : []),
      ...authors.map((a) =>
        h(
          "span",
          a.agent === null ? {} : { class: "agent", attrs: agentLine(a.agent) },
          `${a.name} ${a.count}`,
        ),
      ),
    );
    this.filters.hidden = notes.length === 0;
    for (const b of this.filters.querySelectorAll<HTMLElement>("button")) {
      const show = b.dataset.show as NoteFilter;
      b.setAttribute("aria-pressed", String(show === this.filter));
      const n = show === "all" ? notes : notes.filter((x) => noteKind(x.text) === show);
      const count = b.querySelector("span");
      if (count) count.textContent = notes.length > 0 ? String(n.length) : "";
    }
  }

  /**
   * Puts the rows in the list and leaves the kept ones where they are: a moved row would drop the
   * focus of its field, which closes an edit. Focus on a redrawn row goes to the same control of
   * its new one, and a user who scrolled up keeps the note they were reading in place.
   */
  private place(rows: readonly HTMLElement[]): void {
    const at = this.reading();
    const focused = this.list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    const id = focused?.closest<HTMLElement>("li.note")?.dataset.id;
    const now = new Set<Element>(rows);
    for (const el of [...this.list.children]) if (!now.has(el)) el.remove();
    for (const [i, el] of rows.entries())
      if (this.list.children[i] !== el) this.list.insertBefore(el, this.list.children[i] ?? null);
    if (focused && !focused.isConnected && id)
      this.rows
        .get(id)
        ?.el.querySelector<HTMLElement>(`.${focused.classList[0]}`)
        ?.focus({ preventScroll: true });
    if (this.pinned) this.follow();
    else if (at) {
      const el = this.rows.get(at.id)?.el;
      this.pane.scrollTop = el ? this.pane.scrollTop + this.topOf(el) - at.top : at.scroll;
      this.lastTop = this.pane.scrollTop;
    }
  }

  private topOf(el: HTMLElement): number {
    return el.getBoundingClientRect().top - this.pane.getBoundingClientRect().top;
  }

  /** The first note in view and where it is, for a user who scrolled up; null at the newest. */
  private reading(): { id: string; top: number; scroll: number } | null {
    if (this.pinned) return null;
    for (const el of this.list.children as unknown as Iterable<HTMLElement>) {
      const top = this.topOf(el);
      if (top + el.offsetHeight > 0)
        return { id: el.dataset.id ?? "", top, scroll: this.pane.scrollTop };
    }
    return null;
  }

  private noteRow(n: NoteView, tz: string, agent: number | null): HTMLElement {
    const kind = noteKind(n.text);
    const fix = n.from === "fix";
    // The marker is drawn as a glyph before the text (WINDOW section 6.1); the note keeps it, and
    // an edit starts from the whole text.
    const words = noteWords(n.text);
    const time = h(
      "button",
      { class: "gutter", type: "button", title: "Show and play the call from here" },
      formatWall(n.w, tz, { seconds: false }),
    );
    const tick =
      kind === "action"
        ? h("input", { class: "tick", type: "checkbox", attrs: { "aria-label": `Done: ${words}` } })
        : null;
    if (tick) tick.checked = n.done === true;
    return h(
      "li",
      {
        class: `note ${kind} ${fix ? "human fix" : agent === null ? "human" : "agent"}${n.done ? " done" : ""}`,
        attrs: {
          "data-id": n.id,
          "data-w": String(n.w),
          "data-text": n.text,
          ...(agent === null ? {} : agentLine(agent)),
        },
      },
      tick,
      kind === "bullet" || kind === "question"
        ? h("span", { class: "mark", attrs: { "aria-hidden": "true" } })
        : null,
      SAID[kind] ? h("span", { class: "vh" }, n.done ? "Action, done: " : SAID[kind]) : null,
      h(
        "span",
        { class: "note-body" },
        h(kind === "section" ? "h3" : "span", { class: "note-text" }, words),
        fix ? h("span", { class: "author" }, "from a fix") : null,
      ),
      // A heading's time is always there; another note's shows with its tools.
      kind === "section" ? time : null,
      h(
        "span",
        { class: "note-tools" },
        fix ? null : h("span", { class: "author" }, noteAgent(n) ?? "You"),
        kind === "section" ? null : time,
        h(
          "button",
          { class: "edit", type: "button", attrs: { "aria-label": "Edit this note" } },
          "Edit",
        ),
        h(
          "button",
          { class: "del", type: "button", attrs: { "aria-label": "Delete this note" } },
          "✕",
        ),
      ),
    );
  }

  /** The box of an action was ticked or unticked. A failure puts it back. */
  private onTick(e: Event): void {
    const box = e.target as HTMLInputElement;
    const id = box.closest<HTMLElement>("li.note")?.dataset.id;
    const call = this.d.call();
    if (!box.classList.contains("tick") || !id || !call) return;
    const done = box.checked;
    this.saving = this.saving.then(async () => {
      const r = await this.d.t
        .request("PUT", `/calls/${call}/notes/${id}/done`, { done })
        .catch(() => null);
      if (r && r.status < 400) return;
      // The stored state, not the inverse: another click may have failed before this one.
      box.checked = !!this.d
        .view()
        ?.notes()
        .find((n) => n.id === id)?.done;
      toast(message(r?.body, done ? "the action was not ticked" : "the action was not unticked"));
    });
  }

  /**
   * A selection over several notes copies them as the export writes them, never the row's buttons
   * or its layout. One inside a note's words copies just those, as the browser does.
   */
  private onCopy(e: ClipboardEvent): void {
    const sel = document.getSelection();
    const v = this.d.view();
    if (e.defaultPrevented || !v || !sel || sel.isCollapsed || !e.clipboardData) return;
    if ((e.target as Element | null)?.closest?.("input, textarea")) return;
    const range = sel.getRangeAt(0);
    // One that reaches outside the notes, an answer above them, is the browser's to copy whole.
    if (!this.list.contains(range.commonAncestorContainer)) return;
    const rows = [...this.list.querySelectorAll<HTMLElement>("li.note")].filter((li) => {
      const text = li.querySelector(".note-text");
      return text !== null && holdsText(range, text);
    });
    const only = rows.length === 1 ? rows[0]?.querySelector(".note-text") : null;
    if (rows.length === 0) return;
    if (only?.contains(range.startContainer) && only.contains(range.endContainer)) return;
    const picked = new Set(rows.map((li) => li.dataset.id));
    const lines = v.notes().filter((n) => picked.has(n.id));
    e.clipboardData.setData(
      "text/plain",
      lines.map((n) => noteLine(n, v.call?.tz ?? "UTC")).join("\n"),
    );
    e.preventDefault();
  }

  private onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const li = t.closest("li.note") as HTMLElement | null;
    const call = this.d.call();
    if (!li || !call) return;
    const id = li.dataset.id as string;
    if (t.closest(".gutter")) this.d.jumpTo(Number(li.dataset.w));
    else if (t.closest(".del")) {
      void this.d.t.request("DELETE", `/calls/${call}/notes/${id}`, {}).then((r) => {
        if (r.status >= 400) toast(message(r.body, "the note was not deleted"));
      });
    } else if (t.closest(".edit")) {
      // An open edit closes first: its save runs on the blur this click caused, and its close runs
      // before this. If that save fails, it stays open and this one does not start, so its text is
      // not lost.
      void this.saving.then(() => {
        const row = this.list.querySelector<HTMLElement>(`li.note[data-id="${CSS.escape(id)}"]`);
        if (!this.editing && row && this.d.call() === call) this.edit(row, call, id);
      });
    }
  }

  private edit(li: HTMLElement, call: string, id: string): void {
    const span = li.querySelector(".note-text") as HTMLElement;
    const whole = li.dataset.text ?? span.textContent ?? "";
    const input = h("textarea", {
      class: "note-edit",
      attrs: { "aria-label": "Edit the note", rows: "1" },
    });
    input.value = whole;
    this.look();
    span.replaceWith(input);
    // The row is no longer what it was drawn from: it is drawn again when the edit closes.
    const row = this.rows.get(id);
    if (row) row.from = "";
    this.fitEdit = autosize(input, 12, true);
    this.fitEdit();
    this.follow();
    input.focus();
    this.editing = id;
    // An edit is saved on Enter (Shift+Enter is a line break), when focus leaves it and after a
    // 2 s pause (WINDOW W6.2), each save a new revision; Escape closes it without saving what was
    // not saved yet. A save that fails is a toast and leaves the editor open with its text.
    let saved = whole;
    let pause: ReturnType<typeof setTimeout> | null = null;
    let open = true;
    const save = (): Promise<boolean> => {
      if (pause) clearTimeout(pause);
      pause = null;
      const text = input.value.trim();
      const run = this.saving.then(async () => {
        if (text === "" || text === saved) return true;
        const r = await this.d.t
          .request("PATCH", `/calls/${call}/notes/${id}`, { text })
          .catch(() => null);
        if (!r || r.status >= 400) {
          toast(message(r?.body, "the note was not saved"));
          return false;
        }
        saved = text;
        return true;
      });
      this.saving = run.then(() => {});
      return run;
    };
    const done = async (keep: boolean) => {
      if (!open) return;
      open = false;
      if (pause) clearTimeout(pause);
      if (keep && !(await save())) {
        open = true;
        return;
      }
      if (this.editing === id) this.editing = null;
      this.render();
    };
    input.addEventListener("input", () => {
      if (pause) clearTimeout(pause);
      // clock: a pause in typing saves the note.
      pause = setTimeout(() => void save(), PAUSE_SAVES_MS);
    });
    input.addEventListener("keydown", (e) => {
      if (sends(e)) {
        e.preventDefault();
        void done(true);
      } else if (e.key === "Escape") void done(false);
    });
    input.addEventListener("blur", () => void done(true));
  }
}

export function message(body: unknown, fallback: string): string {
  const b = body as { message?: unknown } | null;
  return typeof b?.message === "string" ? b.message : fallback;
}
