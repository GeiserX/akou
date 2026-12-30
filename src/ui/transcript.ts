/**
 * The live transcript (docs/DESIGN.md section 7, the hark-viewer parity rows): append-only rows
 * with a wall-clock time column, the speaker's chip on each change of speaker, the last three rows
 * bright and older ones dim, a rise animation for new rows, auto-scroll while pinned to the bottom
 * and "Back to live" once scrolled up more than 80 px, font size 14 to 44 px with `+` and `-`.
 *
 * Rows are drawn from the page's fold and only the ones its change feed names are touched: a new
 * line is inserted in the one sort order (wall time, mic before call, `seq`), a revised line is
 * rewritten in place, a retracted or echo line is removed, and a rename or merge rewrites every
 * row's label without reading anything again. Each line shows the corrected text, with the raw
 * text on hover when a correction changed it (TRAPS "Answers from uncorrected recognition").
 *
 * The grey provisional row sits below the list with a dashed border; it is replaced as it
 * changes, never becomes a row, and is gone 3 s after its last update.
 *
 * A live cluster's chip is a guess until it is named or the final pass is done (WINDOW W4.2): it
 * reads `c3?` and is dashed. A name akou found by voice is a guess too until someone confirms it:
 * dashed, with a voice mark; an offer keeps `c3?` and adds a muted "Ben?". While audio plays, the line being played is lit and kept in view
 * (W5.6); a scroll by hand stops that until Follow is pressed.
 */

import { formatWall } from "../core/log/clock.ts";
import { type CallView, type Line, PROVISIONAL_TTL_MS } from "../core/log/fold.ts";
import type { ShownVoice } from "../main/query/render.ts";
import { byId, h, replace } from "./dom.ts";
import {
  callVoices,
  formatDuration,
  speakerChip,
  speakerColour,
  speakerText,
  UNKNOWN_SPEAKER,
  voiceWords,
} from "./model.ts";
import type { PartialLine, ReadLine } from "./protocol.ts";

export const SCROLL_PIN_PX = 80;
export const FONT_MIN = 14;
export const FONT_MAX = 44;
export const FONT_DEFAULT = 22;
const NEW_FOR_MS = 4000;

export interface TranscriptDeps {
  view(): CallView | null;
  /** The app's text for a line its vocabulary corrects (the page's fold has no word lists). */
  read?(lineId: string): ReadLine | undefined;
  hue(spk: string): number;
  play(lineId: string): void;
  speakerMenu(spk: string, anchor: HTMLElement): void;
  /** `at`: where the selected word starts in the line as shown; `rect`: where to open next to. */
  fixWord(
    lineId: string,
    anchor: HTMLElement,
    selected: string,
    near?: { at: number; rect: DOMRect },
  ): void;
}

const SVG = "http://www.w3.org/2000/svg";

/** The voice mark beside a name akou found by voice: three bars, drawn, never text. */
export function voiceMark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "vmark");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  for (const [x, y0, y1] of [
    [2, 4.5, 7.5],
    [6, 2, 10],
    [10, 4.5, 7.5],
  ] as const) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", `M${x} ${y0}V${y1}`);
    svg.append(p);
  }
  return svg;
}

/**
 * A speaker chip's content: the label, then the voice mark for a name akou found by voice, or a
 * muted "Ben?" for an offer. The mark is drawn, so the chip's text stays the label.
 */
export function fillWho(el: HTMLElement, label: string, voice?: ShownVoice): void {
  if (voice?.status === "named") el.replaceChildren(label, voiceMark());
  else if (voice) el.replaceChildren(label, h("span", { class: "offer" }, `${voice.name}?`));
  else el.textContent = label;
  el.classList.toggle("voice", voice?.status === "named");
  if (voice) el.title = voice.status === "named" ? "Recognised by voice, not confirmed" : "";
  else el.removeAttribute("title");
}

/** One transcript row. Everything from the line goes in as text. */
export function rowElement(): HTMLElement {
  return h(
    "div",
    { class: "row" },
    h("time", {}),
    h(
      "div",
      { class: "body" },
      h("button", { class: "who", type: "button", attrs: { "aria-haspopup": "menu" } }),
      h("span", { class: "text" }),
    ),
  );
}

/** Fills a row: time, speaker chip, hue, text; the raw text on hover when it was corrected. */
export function fillRow(
  row: HTMLElement,
  l: {
    id: string;
    time: string;
    timeTitle?: string;
    spk: string;
    speaker: string;
    text: string;
    heard?: string;
    ch: string;
    /** A live label still a guess (W4.2): `speaker` reads `c3?`, `who` is the full label. */
    provisional?: boolean;
    who?: string;
    /** What akou found by voice for the speaker: a name not yet confirmed, or an offer. */
    voice?: ShownVoice;
    /** A chip that does nothing (the share viewer): it says who, not what a press would do. */
    readOnly?: boolean;
  },
  hue: number,
): void {
  row.dataset.id = l.id;
  row.dataset.spk = l.spk;
  row.dataset.h = String(hue);
  row.style.setProperty("--spk", speakerColour(hue));
  row.classList.toggle("mine", l.ch === "mic");
  const [time, body] = row.children as unknown as [HTMLElement, HTMLElement];
  time.textContent = l.time;
  if (l.timeTitle) time.title = l.timeTitle;
  const who = body.querySelector(".who") as HTMLElement;
  fillWho(who, l.speaker, l.voice);
  who.dataset.spk = l.spk;
  who.classList.toggle("provisional", !!l.provisional);
  const what = l.readOnly
    ? ""
    : l.spk === UNKNOWN_SPEAKER
      ? ": why these lines have no name"
      : l.voice?.status === "named"
        ? ": confirm, rename, merge or unmerge"
        : ": rename, merge or unmerge";
  who.setAttribute(
    "aria-label",
    l.voice?.status === "named"
      ? `${voiceWords(l.voice)}${what}`
      : l.provisional
        ? `${l.speaker} (${l.who ?? l.speaker}, a guess until the final pass${l.voice ? `, ${voiceWords(l.voice)}` : ""})${what}`
        : `${l.speaker}${l.voice ? ` (${voiceWords(l.voice)})` : ""}${what}`,
  );
  const text = body.querySelector(".text") as HTMLElement;
  // Only a text that changed is set: setting the same one replaces its node, and a word the user
  // is selecting (a double-click, a drag) goes with it (TRAPS "A redraw that drops the selection").
  if (text.textContent !== l.text) text.textContent = l.text;
  if (l.heard !== undefined) {
    text.title = `heard: "${l.heard}"`;
    text.classList.add("corrected");
  } else {
    text.removeAttribute("title");
    text.classList.remove("corrected");
  }
}

/**
 * What `#jump` says: "Back to live" while the call records, "Back to the end" on a saved call,
 * where nothing is live (principle 12).
 */
export function jumpText(live: boolean): string {
  return live ? "↓ Back to live" : "↓ Back to the end";
}

/**
 * Auto-scroll while pinned to the bottom, and `#jump` (see jumpText) once the reader scrolled up
 * more than 80 px. Shared by the window and the share viewer, so neither yanks a reader down.
 */
export class ScrollPin {
  pinned = true;
  /** The area's content and visible heights the last time the view was at the bottom. */
  private seen = { content: 0, visible: 0 };

  constructor(
    private readonly scroller: HTMLElement,
    jump: HTMLElement,
  ) {
    scroller.addEventListener("scroll", () => {
      const s = this.scroller;
      // The area or its lines changed size since the view was last at the bottom, and this scroll
      // event (often follow()'s own, dispatched a frame late) reads the layout's distance, not the
      // reader's: a pinned view goes back down instead of letting go.
      if (
        this.pinned &&
        (s.scrollHeight !== this.seen.content || s.clientHeight !== this.seen.visible)
      ) {
        this.follow();
        return;
      }
      this.pinned = s.scrollHeight - s.scrollTop - s.clientHeight < SCROLL_PIN_PX;
      if (this.pinned) this.remember();
      document.body.classList.toggle("scrolled", !this.pinned);
    });
    jump.addEventListener("click", () => this.backToLive());
    // The area gets shorter (the player bar, the final note, a smaller window) or its lines taller
    // (+ and -) with no new content and no scroll: a pinned view goes back to the bottom.
    const resized = new ResizeObserver(() => this.follow());
    resized.observe(scroller);
    for (const c of scroller.children) resized.observe(c);
  }

  /**
   * After new content: stays at the bottom only while pinned. At once, not smoothly: a smooth
   * scroll's first steps read as a reader scrolling up and unpin the view before it lands.
   */
  follow(): void {
    if (!this.pinned) return;
    this.scroller.scrollTo({ top: this.scroller.scrollHeight, behavior: "instant" });
    this.remember();
  }

  /** At once too, for the same reason as follow(): lines may be arriving while it scrolls. */
  backToLive(): void {
    this.pinned = true;
    this.follow();
    document.body.classList.remove("scrolled");
  }

  private remember(): void {
    this.seen = { content: this.scroller.scrollHeight, visible: this.scroller.clientHeight };
  }

  /** The page moved the reader on purpose (a citation): stop following. */
  unpin(): void {
    this.pinned = false;
    document.body.classList.add("scrolled");
  }

  reset(): void {
    this.pinned = true;
    document.body.classList.remove("scrolled");
  }
}

/** The transcript's font size, 14 to 44 px with `+` and `-`, kept across visits. */
export class FontKeys {
  private size = FONT_DEFAULT;

  constructor() {
    const saved = Number(localStorage.getItem("akou.size"));
    if (saved >= FONT_MIN && saved <= FONT_MAX) this.set(saved);
    document.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable], dialog, #pages")) return;
      // Cmd or Ctrl with + or - is the browser's zoom, not ours; Ctrl+Alt is AltGr on Windows.
      if (e.metaKey || (e.ctrlKey && !e.altKey)) return;
      if (e.key === "+" || e.key === "=") this.set(this.size + 2);
      else if (e.key === "-") this.set(this.size - 2);
    });
  }

  set(px: number): void {
    this.size = Math.max(FONT_MIN, Math.min(FONT_MAX, px));
    document.documentElement.style.setProperty("--size", `${this.size}px`);
    localStorage.setItem("akou.size", String(this.size));
  }
}

/** "4 s into the call", the offset a row's time shows on hover (never as a bare `mm:ss`). */
export function intoTheCall(w0: number, start: number): string {
  return `${formatDuration((w0 - start) / 1000)} into the call`;
}

function key(el: HTMLElement): [number, number, number] {
  return [Number(el.dataset.w0), el.dataset.ch === "mic" ? 0 : 1, Number(el.dataset.seq)];
}

function before(a: [number, number, number], b: [number, number, number]): boolean {
  return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
}

/** Keys that scroll the transcript when it has focus: a reader moving by hand. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"]);

export class TranscriptPane {
  private readonly rows = new Map<string, HTMLElement>();
  private readonly list = byId("lines");
  private readonly scroller = byId("scroller");
  private readonly partialBox = byId("partial");
  private partialTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pin = new ScrollPin(this.scroller, byId("jump"));
  /** Follow audio (W5.6): the line lit, whether audio is loaded, whether to keep it in view. */
  private readonly audio = { id: null as string | null, loaded: false, follow: true };
  private readonly followBtn = byId("follow");

  constructor(private readonly d: TranscriptDeps) {
    this.list.addEventListener("click", (e) => this.onClick(e));
    this.list.addEventListener("dblclick", () => this.onDoubleClick());
    document.addEventListener("copy", (e) => this.onCopy(e));
    new FontKeys();
    const s = this.scroller;
    s.addEventListener("wheel", () => this.byHand(), { passive: true });
    s.addEventListener("touchmove", () => this.byHand(), { passive: true });
    // A focused button (a line's Play, after a click) lets these keys scroll; a text control or
    // a picker keeps them.
    s.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement;
      if (SCROLL_KEYS.has(e.key) && !t.closest("input, textarea, select, [contenteditable]"))
        this.byHand();
    });
    // The scrollbar: a press lands on the scroller itself, and the scroll it drives while held is
    // by hand. An overlay scrollbar (macOS) takes no width, so where the press is tells nothing.
    let held = false;
    s.addEventListener("mousedown", (e) => {
      held = e.target === s;
    });
    document.addEventListener("mouseup", () => {
      held = false;
    });
    s.addEventListener("scroll", () => {
      if (held) this.byHand();
    });
    byId("jump").addEventListener("click", () => this.byHand());
    this.followBtn.addEventListener("click", () => {
      this.audio.follow = true;
      this.followBtn.hidden = true;
      if (this.audio.id) this.keepInView(this.audio.id);
    });
  }

  get count(): number {
    return this.rows.size;
  }

  reset(): void {
    this.rows.clear();
    this.list.replaceChildren();
    this.setPartial([]);
    this.pin.reset();
  }

  /** Redraws the lines the fold's change feed named (or every line). Returns how many were new. */
  update(ch: { all: boolean; ids: readonly string[] }, animate: boolean): number {
    const v = this.d.view();
    if (!v) return 0;
    const ids = ch.all
      ? new Set([...this.rows.keys(), ...v.lines("best").map((l) => l.id)])
      : new Set(ch.ids);
    let added = 0;
    const chips = {
      named: new Set(
        v
          .roster()
          .filter((s) => s.name)
          .map((s) => s.spk),
      ),
      finalDoneSeq: v.final.done?.seq,
      voices: callVoices(v),
    };
    for (const id of ids) {
      const line = v.visibleIn(id, "best") ? v.resolve(id) : null;
      const row = this.rows.get(id);
      if (!line) {
        row?.remove();
        this.rows.delete(id);
        continue;
      }
      if (row) this.fill(row, line, v, chips);
      else {
        const r = rowElement();
        this.fill(r, line, v, chips);
        r.dataset.w0 = String(line.w0);
        r.dataset.ch = line.ch;
        r.dataset.seq = String(line.seq);
        this.insert(r);
        this.rows.set(id, r);
        added++;
        if (animate) {
          r.classList.add("new");
          // clock: how long a new line is marked new.
          setTimeout(() => r.classList.remove("new"), NEW_FOR_MS);
        }
      }
    }
    this.relabel();
    if (added > 0 && this.partialBox.childElementCount > 0) {
      // A committed line closes the provisional one it covers.
      const drop = [...this.partialBox.children].filter((p) =>
        [...ids].some((id) => this.rows.get(id)?.dataset.ch === (p as HTMLElement).dataset.ch),
      );
      for (const p of drop) p.remove();
      this.partialBox.hidden = this.partialBox.childElementCount === 0;
    }
    this.pin.follow();
    return added;
  }

  private fill(
    row: HTMLElement,
    l: Line,
    v: CallView,
    chips: {
      named: ReadonlySet<string>;
      finalDoneSeq?: number;
      voices: ReadonlyMap<string, ShownVoice>;
    },
  ): void {
    const tz = v.call?.tz ?? "UTC";
    const shown = this.shownText(l);
    const first = v.parts()[0]?.wallStart ?? l.w0;
    const chip = speakerChip(l, {
      named: chips.named.has(l.spk),
      finalDoneSeq: chips.finalDoneSeq,
      voice: chips.voices.get(l.spk),
    });
    fillRow(
      row,
      {
        id: l.id,
        time: formatWall(l.w0, tz),
        timeTitle: intoTheCall(l.w0, first),
        spk: l.spk,
        speaker: chip.label,
        who: l.speaker,
        provisional: chip.provisional,
        voice: chip.voice,
        text: shown.text,
        heard: shown.heard,
        ch: l.ch,
      },
      this.d.hue(l.spk),
    );
    row.classList.toggle("edited", l.by !== undefined);
    if (!row.querySelector(".tools")) {
      const body = row.children[1] as HTMLElement;
      body.append(
        h(
          "span",
          { class: "tools" },
          h(
            "button",
            { class: "play", type: "button", attrs: { "aria-label": "Play from this line" } },
            "▶",
          ),
          h(
            "button",
            { class: "fix", type: "button", attrs: { "aria-label": "Fix this line" } },
            "Fix",
          ),
        ),
      );
    }
  }

  /**
   * A selection over transcript lines copies one line per row, its wall time and its text, never
   * the row's buttons (▶, Fix) or its layout. A selection inside one line's text copies just that.
   */
  private onCopy(e: ClipboardEvent): void {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !e.clipboardData) return;
    const range = sel.getRangeAt(0);
    // A row counts when the selection holds some of its text: Chromium also reports a row whose
    // edge the selection only touches.
    const rows = [...this.list.querySelectorAll<HTMLElement>(".row")].filter((r) => {
      if (!range.intersectsNode(r)) return false;
      const part = document.createRange();
      part.selectNodeContents(r);
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
        part.setStart(range.startContainer, range.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
        part.setEnd(range.endContainer, range.endOffset);
      return part.toString().trim() !== "";
    });
    if (rows.length === 0) return;
    const only = rows.length === 1 ? rows[0]?.querySelector(".text") : null;
    if (only?.contains(range.startContainer) && only.contains(range.endContainer)) return;
    const lines: string[] = [];
    const v = this.d.view();
    const voices = v ? callVoices(v) : undefined;
    for (const r of rows) {
      const l = this.shown(r.dataset.id ?? "", voices);
      if (l) lines.push(`${l.time} ${l.text}`);
    }
    if (lines.length === 0) return;
    e.clipboardData.setData("text/plain", lines.join("\n"));
    e.preventDefault();
  }

  /** The app's rendering of this revision, when it has one; else the page's own. */
  private shownText(l: Line): { text: string; heard?: string } {
    const app = this.d.read?.(l.id);
    return app && app.rev === l.rev ? app : l;
  }

  /**
   * A line as shown: its wall time, its speaker's full label and its text, for copying. A name
   * found by voice reads `Ben (voice)`, as in every text that leaves the window.
   */
  shown(
    id: string,
    voices?: ReadonlyMap<string, ShownVoice>,
  ): { time: string; speaker: string; text: string } | null {
    const v = this.d.view();
    const l = v?.visibleIn(id, "best") ? v.resolve(id) : null;
    if (!v || !l) return null;
    return {
      time: formatWall(l.w0, v.call?.tz ?? "UTC"),
      speaker: speakerText(l, voices ?? callVoices(v)),
      text: this.shownText(l).text,
    };
  }

  /**
   * The line being played (W5.6): lit, and kept in view while the audio runs, or when a new line
   * lights as it stops, unless the reader scrolled by hand. `loaded` false means nothing is loaded: no light, and following resets.
   */
  playing(id: string | null, running: boolean, loaded = true): void {
    const a = this.audio;
    if (!loaded) {
      a.follow = true;
      this.followBtn.hidden = true;
    }
    a.loaded = loaded;
    const row = id ? this.rows.get(id) : undefined;
    for (const lit of this.list.querySelectorAll<HTMLElement>(".row.playing")) {
      if (lit === row) continue;
      lit.classList.remove("playing");
      lit.removeAttribute("aria-current");
    }
    row?.classList.add("playing");
    row?.setAttribute("aria-current", "true");
    const before = a.id;
    a.id = row ? (id as string) : null;
    if ((running || a.id !== before) && a.follow && a.id) this.keepInView(a.id);
  }

  /** A scroll by hand while audio is loaded stops the following until Follow is pressed. */
  private byHand(): void {
    if (!this.audio.loaded || !this.audio.follow) return;
    this.audio.follow = false;
    this.followBtn.hidden = false;
  }

  private keepInView(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    const s = this.scroller.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.top >= s.top && r.bottom <= s.bottom) return;
    this.pin.unpin();
    row.scrollIntoView({ block: "center", behavior: "instant" });
  }

  /** Inserts a row in the one sort order; new lines almost always go last. */
  private insert(r: HTMLElement): void {
    const k = key(r);
    let at = this.list.lastElementChild as HTMLElement | null;
    while (at && before(k, key(at))) at = at.previousElementSibling as HTMLElement | null;
    if (at) at.after(r);
    else this.list.prepend(r);
  }

  /** The chip shows on every change of speaker. */
  private relabel(): void {
    let prev: string | undefined;
    for (const el of this.list.children as unknown as Iterable<HTMLElement>) {
      const spk = el.dataset.spk;
      el.classList.toggle("turn", spk !== prev);
      prev = spk;
    }
  }

  private onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const row = t.closest(".row") as HTMLElement | null;
    const id = row?.dataset.id;
    if (!row || !id) return;
    if (t.closest(".who"))
      this.d.speakerMenu(row.dataset.spk ?? "", t.closest(".who") as HTMLElement);
    else if (t.closest(".play")) this.d.play(id);
    else if (t.closest(".fix")) {
      const sel = getSelection()?.toString().trim() ?? "";
      this.d.fixWord(id, t.closest(".fix") as HTMLElement, sel.length <= 60 ? sel : "");
    }
  }

  /**
   * A double-click on a word of a committed line opens the fix next to that word, with it selected
   * (WINDOW W4.9). The browser has already selected the word; a single click and a drag open
   * nothing. The grey line still being spoken is outside this list, so it opens nothing either.
   */
  private onDoubleClick(): void {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    // The word is inside one line's text: its one text node holds both ends of the selection.
    const node = range.startContainer;
    const text = node.parentElement;
    if (node.nodeType !== Node.TEXT_NODE || range.endContainer !== node) return;
    if (!text?.classList.contains("text")) return;
    const row = text.closest(".row") as HTMLElement | null;
    const id = row?.dataset.id;
    if (!row || !id || !this.list.contains(row)) return;
    const raw = sel.toString();
    const word = raw.trim();
    // A word, not a mark: WebKit selects a lone "," or "?" on a double-click.
    if (!/[\p{L}\p{N}]/u.test(word) || word.length > 60) return;
    const at = range.startOffset + (raw.length - raw.trimStart().length);
    const anchor = row.querySelector(".fix") as HTMLElement | null;
    this.d.fixWord(id, anchor ?? text, word, { at, rect: range.getBoundingClientRect() });
  }

  /** The grey line still being spoken; it expires 3 s after its last update. */
  setPartial(lines: readonly PartialLine[]): void {
    const v = this.d.view();
    const box = this.partialBox;
    if (!v || lines.length === 0) {
      box.replaceChildren();
      box.hidden = true;
      return;
    }
    const named = new Set(
      v
        .roster()
        .filter((s) => s.name)
        .map((s) => s.spk),
    );
    const voices = callVoices(v);
    replace(
      box,
      ...lines.map((p) => {
        const spk = p.ch === "mic" ? "you" : (p.spk ?? "c?");
        const r = rowElement();
        r.classList.add("draft", "turn");
        const speaker = v.speakerLabel(spk);
        const root = v.resolveSpeaker(spk);
        const chip = speakerChip(
          { layer: "live", ch: p.ch, spk: root, speaker },
          { named: named.has(root), finalDoneSeq: v.final.done?.seq, voice: voices.get(root) },
        );
        fillRow(
          r,
          {
            id: `draft-${p.ch}`,
            time: p.time,
            spk,
            speaker: chip.label,
            who: speaker,
            provisional: chip.provisional,
            voice: chip.voice,
            text: p.text,
            ch: p.ch,
          },
          this.d.hue(spk),
        );
        r.dataset.ch = p.ch;
        r.setAttribute("aria-label", "still being spoken, may change");
        return r;
      }),
    );
    box.hidden = false;
    if (this.partialTimer) clearTimeout(this.partialTimer);
    // clock: the provisional line goes when it stops updating.
    this.partialTimer = setTimeout(() => this.setPartial([]), PROVISIONAL_TTL_MS);
    this.pin.follow();
  }

  /** Scrolls to a line and marks it for a moment (a citation, a note's time). */
  scrollTo(id: string): boolean {
    const row = this.rows.get(id);
    if (!row) return false;
    this.pin.unpin();
    row.scrollIntoView({ block: "center" });
    row.classList.remove("flash");
    void row.offsetWidth;
    row.classList.add("flash");
    return true;
  }

  /** The first line at or after a wall time (a note's gutter). */
  lineAt(w: number): string | null {
    const v = this.d.view();
    if (!v) return null;
    const lines = v.lines("best");
    const at = lines.find((l) => l.w1 >= w) ?? lines.at(-1);
    return at?.id ?? null;
  }
}
