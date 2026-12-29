/**
 * The notepad (docs/DESIGN.md section 5.1): a plain-text pane beside the transcript. A line becomes
 * a `note` event when the user presses Enter, and not before; Shift+Enter starts a new line inside
 * the same note. The note carries the wall time of its first keystroke and the last log entry
 * visible then, so it can be tied to what was being said; a draft left untouched for more than
 * NOTE_IDLE_MS takes the time of the next keystroke or of the Enter that sends it instead. The list
 * keeps its newest note in view unless the user has scrolled up to read.
 *
 * Each line has a time gutter: clicking it scrolls the transcript there and plays from it. Lines an
 * agent wrote (`by: agent:<client>`) are drawn in another colour and say which agent, so the user
 * and the agent are two visible authors of one notepad (TRAPS "Agent-authored notes
 * indistinguishable from the user's"). A line akou wrote from a fix of a transcript line
 * ("Fixed: versal -> Vercel", `from: fix`) says so. Markers: `- `, `[] ` (action), `? ` (question),
 * `# `, on the note's first line.
 */

import { formatWall } from "../core/log/clock.ts";
import type { CallView, NoteView } from "../core/log/fold.ts";
import { autosize, byId, h, replace, toast } from "./dom.ts";
import { noteKind } from "./model.ts";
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

/** The markers a note may start with, and what a screen reader says for the glyph drawn instead. */
const MARKER: Partial<Record<ReturnType<typeof noteKind>, { prefix: RegExp; said: string }>> = {
  bullet: { prefix: /^- /, said: "" },
  action: { prefix: /^\[ ?\] /, said: "Action: " },
  question: { prefix: /^\? /, said: "Question: " },
  section: { prefix: /^# /, said: "Section: " },
};

/** The small label under a note of these kinds. */
const TAG: Partial<Record<ReturnType<typeof noteKind>, string>> = {
  action: "Action",
  question: "Open question",
};

/** The note being typed: when it began, what was visible then, and its last keystroke. */
interface Draft {
  w: number;
  afterSeq: number;
  last: number;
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
  private readonly count = byId("notes-count");
  private draft: Draft | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** The note being edited in place. Its row stays put on a redraw, which would drop the edit. */
  private editing: string | null = null;
  /** Sizes the field of the note being edited; stale once it closed, when it measures nothing. */
  private fitEdit: (() => void) | null = null;

  /** The pane's height when its end was last followed. */
  private paneHeight = 0;

  constructor(private readonly d: NotepadDeps) {
    this.input.addEventListener("input", () => {
      // The box was just measured at one row, which let the list above move off its end.
      this.follow();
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
    this.pane.addEventListener("scroll", () => {
      // A scroll reported after the pane changed height, before the end is followed, is not the
      // user leaving the end: the note box may have grown a row in between.
      if (this.pane.clientHeight === this.paneHeight) this.pinned = this.atEnd();
    });
    // The pane or a note changing size (a resize, a note growing while edited) keeps the end in view.
    const follow = new ResizeObserver(() => {
      this.paneHeight = this.pane.clientHeight;
      this.follow();
    });
    follow.observe(this.pane);
    follow.observe(this.list);
    // A new width of the column wraps the note box anew, and so does its return after another page.
    new ResizeObserver(() => this.refit()).observe(byId("side"));
  }

  /** The column's text or width changed: the note box, and a note being edited, take their rows again. */
  refit(): void {
    this.fit();
    this.fitEdit?.();
    this.follow();
  }

  private atEnd(): boolean {
    const p = this.pane;
    return p.scrollHeight - p.scrollTop - p.clientHeight <= AT_END_PX;
  }

  /** Scrolls to the newest note, unless the user scrolled up to read. */
  private follow(): void {
    if (!this.pinned || this.atEnd()) return;
    this.pane.scrollTop = this.pane.scrollHeight;
  }

  reset(): void {
    this.draft = null;
    this.editing = null;
    this.input.value = "";
    this.fit();
    // A call opens at its newest note.
    this.pinned = true;
    this.render();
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
    this.input.value = "";
    // At once, not at the next frame: a note typed and sent within one frame leaves the list its old
    // height but off its end, which no observer reports and the scroll event reads as the user's.
    this.refit();
    this.draft = null;
    if (!call || !draft || text === "") return this.saving;
    // The user's own note brings the list back to the end, where it shows.
    this.pinned = true;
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
    const v = this.d.view();
    if (!v?.call) {
      replace(this.list);
      this.count.textContent = "";
      return;
    }
    const tz = v.call.tz;
    const notes = v.notes();
    this.count.textContent = notes.length > 0 ? String(notes.length) : "";
    const rows = notes.map((n) => this.noteRow(n, tz));
    const at = rows.findIndex((r) => r.dataset.id === this.editing);
    const kept =
      this.editing && at >= 0
        ? this.list.querySelector<HTMLElement>(`li.note[data-id="${CSS.escape(this.editing)}"]`)
        : null;
    const top = this.pane.scrollTop;
    if (!kept) {
      // Nothing is being edited, or the edited note was deleted elsewhere and its edit goes with it.
      this.editing = null;
      replace(this.list, ...rows);
    } else {
      // Moving the edited row would take focus from its input, which closes the edit: the other
      // notes are drawn around it instead.
      for (const el of [...this.list.children]) if (el !== kept) el.remove();
      kept.before(...rows.slice(0, at));
      kept.after(...rows.slice(at + 1));
    }
    // Scrolled up to read, the user stays where they were; at the end, the newest note shows.
    if (this.pinned) this.follow();
    else this.pane.scrollTop = top;
  }

  private noteRow(n: NoteView, tz: string): HTMLElement {
    const agent = n.author === "agent";
    const kind = noteKind(n.text);
    // The marker is drawn as a glyph before the text (WINDOW section 6.1); the note keeps it, and
    // an edit starts from the whole text.
    const marker = MARKER[kind];
    const shown = marker ? n.text.replace(marker.prefix, "") : n.text;
    // One line under the text, so the text has the row's width: the kind of an action or an open
    // question (the marker's hidden words already say it to a screen reader), then who wrote it.
    const tags = [
      TAG[kind] ? h("span", { class: "tag", attrs: { "aria-hidden": "true" } }, TAG[kind]) : null,
      agent ? h("span", { class: "author" }, `agent ${n.client ?? n.by.slice(6)}`) : null,
      n.from === "fix" ? h("span", { class: "author" }, "from a fix") : null,
    ].filter((t) => t !== null);
    return h(
      "li",
      {
        class: `note ${kind}${agent ? " agent" : " human"}${n.from === "fix" ? " fix" : ""}`,
        attrs: { "data-id": n.id, "data-w": String(n.w), "data-text": n.text },
      },
      h(
        "button",
        { class: "gutter", type: "button", title: "Show and play the call from here" },
        formatWall(n.w, tz, { seconds: false }),
      ),
      h("span", { class: "mark", attrs: { "aria-hidden": "true" } }),
      marker?.said ? h("span", { class: "vh" }, marker.said) : null,
      h(
        "span",
        { class: "note-body" },
        h("span", { class: "note-text" }, shown),
        ...(tags.length > 0 ? [h("span", { class: "note-tags" }, ...tags)] : []),
      ),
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
    );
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
    span.replaceWith(input);
    this.fitEdit = autosize(input, 12, true);
    this.fitEdit();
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
