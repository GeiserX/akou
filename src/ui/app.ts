/**
 * The window (docs/DESIGN.md section 7): one page, plain TypeScript and DOM, no framework. It keeps
 * everything hark-viewer did and adds the notepad, the ask box, settings and sharing. This module
 * wires the parts and draws the header: the status dot and label, the title, the pills, the
 * controls, the banner, the final-pass note, the level meters, the list of calls, playback, and the
 * speaker and "Fix this line" menus.
 *
 * Updates arrive pushed: the followed call's events (`follow.ts`) and the app's status after every
 * start, stop, pause or share. Nothing is polled; the one timer redraws the clock and the "for N"
 * durations from what the page already holds.
 */

import { formatZone } from "../core/log/clock.ts";
import type { CallView, LearnedTerm } from "../core/log/fold.ts";
import { lowMemory } from "../core/memory.ts";
import { tokenize } from "../core/vocab/correct.ts";
import { AskPane } from "./ask.ts";
import { CallPicker } from "./call-picker.ts";
import { DictationDictionary } from "./dictation-dictionary.ts";
import { DictationHistory } from "./dictation-history.ts";
import { DictationPage, HISTORY, WORDS } from "./dictation-page.ts";
import {
  autosize,
  byId,
  closable,
  closeX,
  h,
  label,
  openModal,
  quietScrollbar,
  replace,
  toast,
} from "./dom.ts";
import { Follower } from "./follow.ts";
import { type LineAction, LineMenu } from "./line-menu.ts";
import { liveChip } from "./live-options.ts";
import { LivePicker } from "./live-picker.ts";
import { SmoothMeters } from "./meter.ts";
import {
  type Banner,
  banner,
  type CallSummary,
  callHeadMeta,
  callMeta,
  callVoices,
  finalNote,
  formatDuration,
  groupCalls,
  HueBook,
  hasRecording,
  healthDot,
  type KnownPerson,
  knownPeople,
  languages,
  recordKey,
  resumedCall,
  speakerColour,
  speakerTotals,
  stateLabel,
  suggestReopen,
  talkTime,
  UNKNOWN_SPEAKER,
  voiceWords,
} from "./model.ts";
import { ModelsCard } from "./models-card.ts";
import { ModelsPage } from "./models-page.ts";
import { recordBlocked } from "./models-text.ts";
import { type NameField, nameField } from "./name-field.ts";
import { message, NotepadPane } from "./notepad.ts";
import { Pages } from "./pages.ts";
import { Player } from "./player.ts";
import {
  type AppStatus,
  type Levels,
  QUIT_QUESTION,
  type QuitQuestion,
  type Reply,
  type Transport,
} from "./protocol.ts";
import { ReviewPane } from "./review.ts";
import { SettingsPage } from "./settings-page.ts";
import { SetupWizard } from "./setup-wizard.ts";
import { SidePane } from "./side-pane.ts";
import { fillWho, jumpText, TranscriptPane } from "./transcript.ts";
import { WorkspacePicker } from "./workspaces.ts";

/** The answer of `POST /calls/{id}/fix`: what each changed word did, and how to take it back. */
interface FixAnswer {
  pairs?: {
    heard: string;
    term: string;
    learned: boolean;
    learnedTerm?: string;
    /** A rename: the term it had before. */
    renamed?: string;
    noted: boolean;
    lines: number;
  }[];
  /** Corrections the person wrote back as heard, now off the call. */
  reverted?: { heard: string; term: string }[];
  undo?: unknown;
}

/** The one line above a learned word's fix: `Vercel, heard "versal", learned from a fix`. */
export function learnedLine(l: Pick<LearnedTerm, "term" | "heard" | "by">): string {
  const heard = l.heard.length > 0 ? `, heard ${l.heard.map((h) => `"${h}"`).join(", ")}` : "";
  const from = l.by.startsWith("agent:") ? "taught by an agent" : "learned from a fix";
  return `${l.term}${heard}, ${from}`;
}

/** A level above this means someone on the call side is audible. */
const HEARD_DBFS = -60;

let current: App | null = null;

export function boot(t: Transport): void {
  current = new App(t);
  void current.start();
}

/** The page cannot work (no session, the app restarted): say so and what to do. */
export function showFatal(msg: string): void {
  const el = document.getElementById("fatal");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  document.body.classList.add("fatal");
}

/** The tray, the hotkey or `akou open CALL` asks for a call; `ask` focuses the ask box too. */
export function showCall(call?: string, ask = false): void {
  if (!current) return;
  const target = call ?? current.status?.live?.call ?? current.status?.last?.call;
  if (target) current.openCall(target, call !== undefined);
  if (ask) document.getElementById("ask-input")?.focus();
}

/**
 * The quit question (DK-M3), asked here because the SDK's message box would block the main
 * process. Cancel has the focus, so Return and Escape both keep the call, as do its × and a click
 * on the backdrop; true only for the confirm button.
 */
export function askQuit(q: Omit<QuitQuestion, "id">): Promise<boolean> {
  return new Promise((resolve) => {
    const cancel = h("button", { type: "button", id: "quit-cancel" }, "Cancel");
    const go = h("button", { type: "button", id: "quit-go" }, q.confirm);
    const dialog = h(
      "dialog",
      { id: "quit-question", class: "question", attrs: { "aria-labelledby": "quit-message" } },
      h("div", { class: "dialog-head" }, h("h2", { id: "quit-message" }, q.message), closeX()),
      h("p", {}, q.detail),
      h("div", { class: "bar" }, cancel, go),
    );
    let done = false;
    const finish = (quit: boolean) => {
      if (done) return;
      done = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(quit);
    };
    cancel.addEventListener("click", () => finish(false));
    go.addEventListener("click", () => finish(true));
    dialog.addEventListener("close", () => finish(false));
    closable(dialog);
    document.body.append(dialog);
    openModal(dialog);
    cancel.focus();
  });
}

/** The application menu's Settings… opens the Settings page, as its sidebar row does. */
export function showSettings(): void {
  document.getElementById("settings-open")?.click();
}

/** ElectroBun's drag regions: its preload moves the window on a mousedown inside one. */
const DRAG = "electrobun-webkit-app-region-drag";
const NO_DRAG = "electrobun-webkit-app-region-no-drag";

/**
 * The macOS window draws no title bar (docs/ux/DESKTOP.md DK-M7): the shell opens it hidden-inset
 * (`titleBarStyle` in `src/main/window/shell.ts`), so the traffic lights float over the sidebar's
 * top and the page leaves them a strip (`body.inset`, `--titlebar` in theme.css). The strip and the
 * top rows under it move the window, and a double-click on them runs the user's title bar action,
 * natively since ElectroBun 2.0.8 (the page asks for nothing); the controls in them stay controls.
 * Windows and Linux keep their native frame, and a browser tab has no window to move.
 */
function titleBar(inset: boolean): void {
  if (document.body.classList.contains("inset") === inset) return;
  document.body.classList.toggle("inset", inset);
  dragRegions();
}

/**
 * Marks the strip's rows as drag regions and their controls as not, while the window is inset. A
 * page's strip (`.pg-bar`) and its header (`pageHead` in rows.ts: the back link and the title row)
 * are among them; a page draws its header again as it changes, so the page host calls this on
 * every change under it.
 */
function dragRegions(): void {
  const inset = document.body.classList.contains("inset");
  const regions = "#sidebar .brand, #composer, #ask-row, #pages > .pg-bar, #pages .pg-top";
  for (const el of document.querySelectorAll(regions)) el.classList.toggle(DRAG, inset);
  const controls =
    "#controls > *, #ask-form, #side-edge, #pages .pg-top :is(button, input, select, a, .pg-find)";
  for (const el of document.querySelectorAll(controls)) el.classList.toggle(NO_DRAG, inset);
}

function platform(): "mac" | "windows" | "linux" {
  const p = `${navigator.platform} ${navigator.userAgent}`.toLowerCase();
  return p.includes("mac") ? "mac" : p.includes("win") ? "windows" : "linux";
}

class App {
  status: AppStatus | null = null;
  callId: string | null = null;
  /** The user picked the call on screen; otherwise the window follows the live or last call. */
  private chosen = false;
  /** The last live call the window saw, so each new one takes the window over once. */
  private seenLive: string | null = null;
  private follower: Follower | null = null;
  /** Which came last, the app's status or the call's events, in order of arrival. */
  private arrivals = 0;
  private statusAt = 0;
  private eventAt = 0;
  private hues = new HueBook();
  private disconnectedSince: number | null = null;
  /** When the app's status stream was lost, by the page's clock; apart, so a call switch keeps it. */
  private statusLostSince: number | null = null;
  private levelAt: number | null = null;
  /** When the follow of the call on screen first opened, so a call joined late is not "dead". */
  private followedAt: number | null = null;
  private callHeardAt: number | null = null;
  private lastLineAt: number | null = null;
  private readonly platform = platform();
  private readonly transcript: TranscriptPane;
  private readonly notepad: NotepadPane;
  private readonly askPane: AskPane;
  private readonly modelsCard: ModelsCard;
  /** The first-run setup, in the welcome (`setup-wizard.ts`). */
  private readonly setup: SetupWizard;
  private readonly player: Player;
  /** The workspace the next call goes in: the Record row's menu and the sidebar's New workspace. */
  private readonly workspace: WorkspacePicker;
  /** The live model the next call runs: the Record row's "Live:" menu. */
  private readonly livePicker: LivePicker;
  /** What the next call records besides the mic: the Record row's "Call:" menu, one call at a time. */
  private readonly callPicker: CallPicker;
  private readonly levels = new SmoothMeters((ch, db) => {
    byId<HTMLMeterElement>(`meter-${ch}`).value = db;
  });
  private blobs = new Map<string, string>();
  /** What the live menu last read its models for, from the status push. */
  private liveKey = "";
  /** A start is on its way: Record waits for the answer. */
  private starting = false;
  /** The calls as `GET /calls` last listed them, and the workspaces the user folded. */
  private calls: CallSummary[] = [];
  private folded = new Set<string>();
  /** What the calls list was last drawn from, so an unchanged list is not redrawn. */
  private drawnCalls = "";
  /** Calls moved to the Trash from this window: a list that left them out never shows them again. */
  private readonly trashed = new Set<string>();
  /** Rename… on a sidebar row: the call's title opens for editing once that call is on screen. */
  private renameOnOpen: string | null = null;
  /** The sidebar's call menu (W13.2, W13.3), the line menu's code on the call rows. */
  private readonly callMenu: LineMenu;
  /** The title is being edited: the header leaves it alone until the edit closes. */
  private renaming = false;
  /** Closes the open title field without saving; null when none is open. */
  private closeTitle: (() => void) | null = null;
  /** The sidebar's pages (Dictation, Models, Settings), in the call workspace's place while one shows. */
  private readonly pages: Pages;

  constructor(readonly t: Transport) {
    const view = () => this.view();
    const call = () => this.callId;
    this.transcript = new TranscriptPane({
      view,
      read: (id) => this.follower?.read.get(id),
      hue: (spk) => this.hues.hue(spk),
      play: (id) => void this.play(id),
      speakerMenu: (spk, anchor) => this.speakerMenu(spk, anchor),
      fixWord: (id, anchor, sel, near) => this.fixWord(id, anchor, sel, near),
    });
    new LineMenu(byId("lines"), byId("scroller"), () => this.lineActions());
    this.callMenu = new LineMenu(
      byId("calls"),
      byId("calls").closest<HTMLElement>(".calls-sub") as HTMLElement,
      (id) => this.callActions(id),
      { menu: "calls-menu", row: "li[data-id]", from: "button[data-id]" },
    );
    // The main panes' scrollbars show only while in use (theme.css `.scrolls`).
    for (const el of document.querySelectorAll<HTMLElement>(".scrolls")) quietScrollbar(el);
    this.player = new Player({
      view,
      mayPlay: () => this.mayPlay(),
      playing: (id, running) => this.transcript.playing(id, running),
      stopped: () => this.transcript.playing(null, false, false),
    });
    this.notepad = new NotepadPane({
      t,
      call,
      view,
      jumpTo: (w) => {
        const id = this.transcript.lineAt(w);
        if (id) this.cite(id);
      },
    });
    new SidePane(() => this.notepad.refit());
    const cite = (id: string) => this.cite(id);
    this.askPane = new AskPane({ t, call, view, cite });
    this.workspace = new WorkspacePicker({
      t,
      fromCalls: () => this.calls.map((c) => c.workspace),
      changed: () => this.drawCalls(),
    });
    const runSetup = () => {
      // The setup takes the window, and a live call keeps it (WINDOW section 10).
      if (this.status?.live) {
        toast("The setup can run once this call stops.");
        return;
      }
      this.pages.leave();
      this.chosen = false;
      void this.setup.start();
    };
    // Words and History are pages under Dictation, reached from its rows and by their links.
    const dictation = new DictationPage(t, "app", {
      runSetup,
      openModels: () => void this.pages.show("models"),
      words: new DictationDictionary(t, () => this.view()?.call?.workspace),
      history: new DictationHistory(t),
    });
    const openModels = (key?: string) => void this.pages.show("models", key);
    const openWords = () => void this.pages.show("dictation", WORDS);
    const settings = new SettingsPage(t, {
      workspaces: () => this.calls.map((c) => c.workspace),
      call: (id) => this.calls.find((c) => c.id === id),
      openModels,
      openDictionary: openWords,
      runSetup,
      quit: () => void this.quit(),
    });
    const models = new ModelsPage(t, false);
    this.pages = new Pages(byId("pages"), { settings, models, dictation }, () => {
      this.drawCalls();
      // Back from a page (a download, a delete or Use for calls on Models): the menu reads again.
      if (!this.pages?.open) {
        void this.livePicker?.load();
        // Settings may have changed capture.call, the Call menu's default row.
        void this.callPicker?.load();
      }
    });
    const openSettings = (key?: string) => void this.pages.show("settings", key);
    const openDictation = () => void this.pages.show("dictation");
    byId("settings-open").addEventListener("click", () => openSettings());
    byId("models-open").addEventListener("click", () => openModels());
    byId("dictation-open").addEventListener("click", () => openDictation());
    byId("calls-open").addEventListener("click", () => this.pages.leave());
    const fromHash = () => {
      if (location.hash === "#settings") openSettings();
      if (location.hash === "#models") openModels();
      if (location.hash === "#dictation") openDictation();
      if (location.hash === "#dictation-dictionary") openWords();
      if (location.hash === "#dictation-history") void this.pages.show("dictation", HISTORY);
    };
    window.addEventListener("hashchange", fromHash);
    fromHash();
    this.modelsCard = new ModelsCard(t, { changed: () => this.paint() });
    this.setup = new SetupWizard({
      t,
      card: this.modelsCard,
      workspace: this.workspace,
      modelsState: () => this.status?.models?.state,
      changed: () => this.paint(),
      finish: (use) => {
        if (use === "dictation") openDictation();
        else this.pages.leave();
        this.paint();
      },
    });
    this.livePicker = new LivePicker({ t, openModels: () => openModels() });
    this.callPicker = new CallPicker(t);
    // The call's words to review, opened from its pill.
    new ReviewPane({ t, call, cite });
  }

  view(): CallView | null {
    return this.follower?.view ?? null;
  }

  async start(): Promise<void> {
    document.body.dataset.transport = this.t.kind;
    new MutationObserver(dragRegions).observe(byId("pages"), { childList: true, subtree: true });
    this.wireControls();
    this.wireSidebar();
    byId("title-text").addEventListener("click", () => this.editTitle());
    this.wirePopover();
    const pinned = new URLSearchParams(location.search).get("call");
    if (pinned) this.openCall(pinned, true);
    this.t.watchStatus(
      (s) => this.onStatus(s),
      (state) => {
        // clock: when the page lost the app's status stream, by its own clock.
        if (state === "lost") this.statusLostSince ??= Date.now();
        else this.statusLostSince = null;
        this.paint();
      },
    );
    // clock: the page repaints its ages and timers once a second.
    setInterval(() => this.paint(), 1000);
    this.paint();
  }

  /**
   * A live call the window has not shown yet takes it over, whichever door started it (the window,
   * the CLI, an agent, the hotkey, the API) and whatever call the user picked before (W3.17). The
   * user may pick another call afterwards; the next new live call takes over again, and a call that
   * ends stays on screen. The one exception is a call already live when the page opens on a call it
   * was asked for (`akou open CALL`, `?call=`): the page keeps what it was asked to show.
   */
  private onStatus(s: AppStatus): void {
    const first = this.status === null;
    this.status = s;
    this.statusAt = ++this.arrivals;
    titleBar(this.t.kind === "window" && s.app.platform === "darwin");
    this.modelsCard.update(s.models, true);
    this.askRoute();
    this.livePicker.follow(s.live);
    // The live menu reads its models again when the speech models or the live call change.
    const liveKey = JSON.stringify([s.models?.state, s.live?.call, s.live?.setup]);
    if (liveKey !== this.liveKey) {
      this.liveKey = liveKey;
      void this.livePicker.load();
    }
    const live = s.live?.call ?? null;
    const fresh = live !== null && live !== this.seenLive && !(first && this.chosen);
    if (live) this.seenLive = live;
    // A new live call takes the window over from a page, and from the setup, too (W3.17).
    if (fresh && !first) {
      this.pages.leave();
      this.setup.cancel();
    }
    if (fresh || !this.chosen) {
      const target = live ?? this.callId ?? s.last?.call ?? null;
      if (target && target !== this.callId) this.openCall(target, false);
      else if (fresh) this.chosen = false;
    }
    void this.loadCalls();
    this.paint();
  }

  /**
   * Who answers the ask box for the call the column shows. With no assistant the box searches the
   * call instead (OW-2). An agent following the call answers the box itself, so it asks even with
   * no assistant; only the live call has agents following it, so a saved call never names one.
   */
  private askRoute(): void {
    const s = this.status;
    if (!s) return;
    const listening = s.live && s.live.call === this.callId ? (s.live.listening ?? []) : [];
    this.askPane.setSearch(s.provider?.id === "none" && listening.length === 0);
    this.askPane.setListening(listening);
  }

  /** Shows a call: a new follower, every pane reset. */
  openCall(id: string, chosen: boolean): void {
    this.chosen = chosen;
    // A call picked in the sidebar is the way back from a page.
    if (chosen) this.pages.leave();
    if (id === this.callId && this.follower) {
      // Picked again: the call may be behind the welcome, which the pick now lifts.
      this.paint();
      return;
    }
    // A popover acts on the call it was opened for, so it goes with that call.
    this.closePopover();
    // A title being edited is saved to its own call before another one is shown, and the field
    // closes, so it can never rename this call while another one is on screen.
    document.getElementById("title-input")?.blur();
    this.closeTitle?.();
    this.follower?.stop();
    this.callId = id;
    this.hues = new HueBook();
    this.levelAt = null;
    this.followedAt = null;
    this.disconnectedSince = null;
    this.callHeardAt = null;
    this.lastLineAt = null;
    this.transcript.reset();
    this.notepad.reset();
    this.askPane.reset();
    this.askRoute();
    this.player.stop();
    this.meters(null);
    this.drawPeople(null);
    if (this.t.kind === "browser")
      history.replaceState(null, "", `?call=${encodeURIComponent(id)}`);
    const f = new Follower(this.t, id, {
      changed: (c) => {
        if (f !== this.follower) return;
        this.eventAt = ++this.arrivals;
        const animate = c.events.length < 20;
        // The final pass ending makes every live speaker label solid (W4.2): each row may change.
        const done = c.events.some((e) => e.type === "final.done");
        this.transcript.update(done ? { all: true, ids: [] } : c, animate);
        let notes = c.all;
        let speakers = c.all;
        let asked = c.all;
        for (const e of c.events) {
          // A line arriving now counts from now (the page's clock); the backlog from when it was
          // written.
          if (e.type === "seg" && e.rev === 1) {
            // clock: a line arriving now is timed by the page's clock, as the comment above says.
            this.lastLineAt = animate ? Date.now() : Math.max(this.lastLineAt ?? 0, e.t);
          }
          if (e.type === "note" || e.type.startsWith("note.")) notes = true;
          if (e.type.startsWith("speaker.")) speakers = true;
          if (e.type === "ask" || e.type === "answer") asked = true;
        }
        if (notes) {
          this.notepad.render();
          this.player.marks();
        }
        if (speakers) {
          this.askPane.speakersChanged();
          this.closeStaleMenu();
          this.menu?.relabel();
          this.refreshVoicePop();
          this.namePop?.refresh();
        }
        if (asked) this.askPane.restore();
        // The talk times follow the lines and the names, not the one-second tick.
        const lines = c.events.some((e) => e.type === "seg" || e.type.startsWith("final."));
        if (speakers || lines) this.drawPeople(f.view);
        document.body.dataset.cursor = String(f.cursor);
        document.body.dataset.reconnects = String(f.stats.reconnects);
        document.body.dataset.duplicates = String(f.stats.duplicates);
        this.paint();
      },
      partial: (p) => {
        if (f === this.follower) this.transcript.setPartial(p);
      },
      level: (l) => {
        if (f === this.follower) this.meters(l);
      },
      connection: (state) => {
        if (f !== this.follower) return;
        if (state === "open") {
          this.disconnectedSince = null;
          // clock: when the page started following, by its own clock.
          this.followedAt ??= Date.now();
          // clock: when the page lost the stream, by its own clock.
        } else this.disconnectedSince ??= Date.now();
        document.body.dataset.connection = state;
        this.paint();
      },
    });
    this.follower = f;
    this.askPane.renderPresets();
    this.drawCalls();
    this.paint();
  }

  // ---------------------------------------------------------------------------
  // Drawing

  private paint(): void {
    const v = this.view();
    // clock: the page paints ages against its own clock.
    const now = Date.now();
    const s = this.status;
    const st = stateLabel({
      view: v,
      status: s,
      // A reconnect that takes more than 3 s is worth saying; a quick one is not.
      disconnected:
        (this.disconnectedSince !== null && now - this.disconnectedSince > 3000) ||
        (this.statusLostSince !== null && now - this.statusLostSince > 3000),
      now,
      lastLineAt: this.lastLineAt,
      levelAt: this.levelAt,
      followedAt: this.followedAt,
      reopen: suggestReopen(this.t.kind, this.disconnectedSince, now),
      lines: this.transcript.count,
      setup: this.welcoming(),
      resumed: this.resumed(),
    });
    const body = document.body;
    for (const c of ["ready", "recording", "paused", "saved", "offline", "failed", "other"]) {
      body.classList.toggle(c, c === st.cls);
    }
    const state = byId("state");
    state.textContent = st.label;
    // With no call open the transcript header is gone, so what the state adds is its tooltip.
    state.title = st.meta;
    const call = v?.call;
    document.title = call ? `${call.title || call.workspace} · akou` : "akou";
    this.workspace.follow(this.callId, call?.workspace);
    this.welcome();
    this.callHead(v, now, st.meta);
    if (this.renameOnOpen !== null && this.renameOnOpen !== this.callId) this.renameOnOpen = null;
    if (this.renameOnOpen !== null && v?.call) {
      this.renameOnOpen = null;
      this.editTitle();
    }
    this.pills(v);
    this.controls(v);
    this.drawBanner(v, now);
    this.drawHealth(v);
    this.drawFinal(v);
    const empty = byId("empty");
    const shown = this.transcript.count > 0 || !byId("partial").hidden;
    empty.hidden = shown;
    empty.textContent = this.doing().mine
      ? "Listening. A line appears each time someone pauses."
      : v?.call
        ? "No transcript lines in this call."
        : "Press Record to start a call.";
  }

  /**
   * Readiness drives the shell (WINDOW section 10): with the speech models missing the welcome
   * replaces the transcript, the side pane and the player; the sidebar stays. A call recording
   * anyway (one started without models from the CLI) keeps the workspace, so it is never hidden,
   * and so does a call the user picked from the list; the readiness row brings the welcome back.
   */
  private welcoming(): boolean {
    if (this.chosen || this.status?.live) return false;
    // The setup shows while it runs, a first run's or one asked for again.
    return this.setup.wanted(this.modelsCard.missing) || this.modelsCard.missing;
  }

  private welcome(): void {
    const missing = this.modelsCard.missing;
    const on = this.welcoming();
    byId("welcome").hidden = !on;
    this.setup.paint(on);
    for (const id of ["scroller", "side"]) byId(id).hidden = on;
    // The transcript header goes with the transcript, and needs a call to describe.
    byId("call-head").hidden = on || !this.view()?.call;
    // The player exists only when the open call has a recording to play (WINDOW section 5). A bar
    // that goes away takes its audio with it: Restart on a saved call must not leave it playing.
    const bar = byId("player-bar");
    const noBar = on || this.doing().mine || !hasRecording(this.view());
    if (noBar && !bar.hidden) this.player.stop();
    bar.hidden = noBar;
    document.body.classList.toggle("welcoming", on);
    // The readiness row (WINDOW section 13): what is missing, and the page that fixes it.
    const s = this.status;
    const low = lowMemory(s?.models?.memoryGb, s?.models?.memoryLimited);
    byId("readiness").dataset.state = !s ? "none" : missing ? "missing" : low ? "low" : "ready";
    byId("readiness").title = (!missing && low) || "";
    byId("readiness-text").textContent = !s
      ? ""
      : !missing
        ? low
          ? "Low memory"
          : "Ready"
        : s.models?.state === "downloading"
          ? "Downloading models"
          : s.models?.state === "failed"
            ? "Download failed"
            : "Models missing";
    byId("readiness-setup").hidden = !missing;
    const where = byId("readiness-where");
    where.hidden = !s || missing;
    where.textContent = this.platform === "mac" ? "Runs on this Mac" : "Runs on this computer";
    byId("models-pip").hidden = !missing;
  }

  /**
   * The transcript header (WINDOW section 3.1): the call's title, the line under it (day and start,
   * length, workspace, a template a script named, then what the state adds) and who spoke for how long.
   */
  private callHead(v: CallView | null, now: number, note: string): void {
    const call = v?.call;
    if (!this.renaming) label(byId("title-text"), call ? call.title || "Untitled call" : "");
    const meta = byId("meta");
    if (!v || !call) {
      meta.textContent = "";
      meta.title = "";
      return;
    }
    const seconds = this.doing().mine
      ? null
      : v.parts().reduce((sum, p) => sum + (p.ended?.fileSeconds ?? 0), 0);
    meta.textContent = callHeadMeta({
      createdAt: call.t,
      tz: call.tz,
      now,
      seconds,
      workspace: call.workspace,
      template: call.template,
      note,
    });
    const tz = call.tz;
    const used = v.vocabUsed;
    meta.title = [
      `Times are local, ${formatZone(tz, now)}`,
      used?.entries.length ? `Words this call listens for: ${used.entries.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /**
   * Quit from the window, for a desktop with no tray (DK-T6): the tray's own question while a call
   * is live, and while the status is unknown, then the one quit path. The quit names the call that
   * was agreed to stop, or none, so a call that started since is asked about and not stopped.
   */
  private async quit(): Promise<void> {
    const st = await this.t.request<AppStatus>("GET", "/status").catch(() => null);
    let live = st?.status === 200 ? (st.body.live?.call ?? "") : null;
    for (;;) {
      if (live !== "" && !(await askQuit(QUIT_QUESTION))) return;
      const r = await this.t
        .request<{ call?: string }>("POST", "/quit", { live: live ?? "" })
        .catch(() => null);
      if (r?.status === 409 && r.body.call) {
        live = r.body.call;
        continue;
      }
      // With no answer the app is gone, and this page with it, or the request never reached it.
      if (!r) toast("akou did not answer. If it is still open, quit again.");
      else if (r.status >= 400) toast(message(r.body, "akou did not quit"));
      return;
    }
  }

  /**
   * Renaming the open call from its title (WINDOW 3.1), live or saved, the way a note is edited:
   * a click or Enter opens the field, Enter or leaving it saves, Escape keeps the old name. An
   * empty or unchanged title saves nothing. The save is a `call.renamed` through `PATCH`; the
   * header, the sidebar row, its search and the window title follow from the log and the status
   * push that event causes, from this window or any other door.
   */
  private editTitle(): void {
    const id = this.callId;
    const call = this.view()?.call;
    if (!id || !call || this.renaming) return;
    const shown = byId("title-text");
    const old = call.title;
    const input = h("input", {
      id: "title-input",
      value: old,
      attrs: { "aria-label": "Call title", maxlength: "200", autocomplete: "off" },
    });
    shown.hidden = true;
    shown.after(input);
    input.focus();
    input.select();
    this.renaming = true;
    let open = true;
    const close = () => {
      open = false;
      if (this.closeTitle === close) this.closeTitle = null;
      this.renaming = false;
      input.remove();
      shown.hidden = false;
    };
    this.closeTitle = close;
    const done = async (keep: boolean) => {
      if (!open) return;
      open = false;
      const title = input.value.replace(/\s+/g, " ").trim();
      if (keep && title !== "" && title !== old) {
        const r = await this.t
          .request<{ title?: string }>("PATCH", `/calls/${encodeURIComponent(id)}`, { title })
          .catch(() => null);
        if (!r || r.status >= 400) toast(message(r?.body, "the call was not renamed"));
        // Another call was opened meanwhile, which closed this field: nothing left to show.
        if (!input.isConnected) return;
        if (!r || r.status >= 400) {
          // The field stays open with its text, to try again.
          open = true;
          return;
        }
        // Shown at once; the event on the stream brings the same title a moment later.
        shown.textContent = r.body.title ?? title;
      }
      close();
      if (document.activeElement === document.body) shown.focus();
    };
    input.addEventListener("keydown", (e) => {
      // Enter or Escape inside an IME composition belongs to the composition, not the edit.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      void done(e.key === "Enter");
    });
    input.addEventListener("blur", () => void done(true));
  }

  /** The speaker chips under the title: each voice's colour and its time, the most first. */
  private drawPeople(v: CallView | null): void {
    const totals = v?.call
      ? speakerTotals(v.lines(), {
          named: new Set(
            v
              .roster()
              .filter((s) => s.name)
              .map((s) => s.spk),
          ),
          finalDoneSeq: v.final.done?.seq,
          voices: callVoices(v),
        })
      : [];
    const people = byId("people");
    people.hidden = totals.length === 0;
    // Each chip keeps its element while its speaker is on the call: a line arriving between a press
    // and its release never swallows the click [DK-W1], and the focus stays where it is.
    const focused = document.activeElement;
    const had = people.contains(focused) ? (focused as HTMLElement).dataset.spk : undefined;
    const old = new Map(
      [...people.querySelectorAll<HTMLElement>("li")].map((li) => [li.dataset.spk, li]),
    );
    const chips = totals.map((t) => {
      const li = old.get(t.spk) ?? this.personChip(t.spk);
      old.delete(t.spk);
      const hue = String(this.hues.hue(t.spk));
      const drawn = JSON.stringify([t.label, t.voice, hue]);
      if (li.dataset.drawn !== drawn) {
        li.dataset.drawn = drawn;
        li.classList.toggle("voice", t.voice?.status === "named");
        (li.querySelector("i") as HTMLElement).style.setProperty(
          "--spk",
          speakerColour(this.hues.hue(t.spk)),
        );
        const who = li.querySelector(".who") as HTMLElement;
        fillWho(who, t.label, t.voice);
        // A name found by voice reads as one, unconfirmed; an offer says who it sounds like. The
        // words are text a screen reader reads, not drawn.
        if (t.voice) {
          who.querySelector(".offer")?.setAttribute("aria-hidden", "true");
          who.append(
            h(
              "span",
              { class: "vh" },
              t.voice.status === "named"
                ? ", recognised by voice, not confirmed"
                : `, ${voiceWords(t.voice)}`,
            ),
          );
        }
      }
      label(li.querySelector(".len") as HTMLElement, talkTime(t.seconds));
      return li;
    });
    for (const li of old.values()) li.remove();
    chips.forEach((li, i) => {
      if (people.children[i] !== li) people.insertBefore(li, people.children[i] ?? null);
    });
    // A chip that moved lost the focus, and one merged away hands it to the speaker it went to.
    if (had && v && !people.contains(document.activeElement)) this.chipOf(had)?.focus();
  }

  /** An empty chip under the title: a button that opens its speaker's popover. */
  private personChip(spk: string): HTMLElement {
    const chip = h(
      "button",
      {
        type: "button",
        title: spk === UNKNOWN_SPEAKER ? "Why these lines have no name" : "Name, merge or split",
        attrs: { "data-spk": spk, "aria-haspopup": "dialog" },
        on: { click: () => this.speakerMenu(spk, chip) },
      },
      h("i", { attrs: { "aria-hidden": "true" } }),
      h("span", { class: "who" }),
      h("span", { class: "len" }),
    );
    return h("li", { attrs: { "data-spk": spk } }, chip);
  }

  /** The chip a speaker shows under the title now, after merges. */
  private chipOf(spk: string): HTMLElement | null {
    const root = this.view()?.resolveSpeaker(spk) ?? spk;
    return byId("people").querySelector(`button[data-spk="${CSS.escape(root)}"]`);
  }

  private pills(v: CallView | null): void {
    const review = byId("pill-review");
    const proposed = v?.proposals("proposed").length ?? 0;
    review.hidden = proposed === 0;
    label(review, `${proposed} ${proposed === 1 ? "word" : "words"} to review`);
    const langs = v ? languages(v) : [];
    const lang = byId("pill-lang");
    lang.hidden = langs.length === 0;
    lang.textContent = `languages: ${langs.join(", ")}`;
    // The live model and second pass this call runs (asr.live, asr.review.*), while it records.
    const running = this.status?.live;
    const chip = running && running.call === this.callId ? liveChip(running) : null;
    const livePill = byId("pill-live");
    livePill.hidden = !chip;
    livePill.textContent = chip ?? "";
    livePill.title = chip && running?.engine ? running.engine : "";
    const share = this.status?.share.shares?.find((x) => x.call === this.callId);
    const pill = byId("pill-share");
    pill.hidden = !share;
    if (share) {
      byId("share-text").textContent =
        `Shared live · ${share.viewers} ${share.viewers === 1 ? "viewer" : "viewers"}`;
      pill.title = `${share.url}${share.warning ? `\n${share.warning}` : ""}`;
    }
    byId("share-start").hidden = !!share || !v?.call;
    byId("copy-transcript").hidden = !v?.call;
  }

  private resumed() {
    return resumedCall(this.view(), this.status, this.statusAt > this.eventAt);
  }

  /** What the call on screen does now: by its events, or by the status while they lag behind. */
  private doing(): { mine: boolean; muted: boolean; paused: boolean } {
    const r = this.resumed();
    if (r) return { mine: true, muted: r.muted, paused: r.state === "paused" };
    const v = this.view();
    return { mine: !!v?.live, muted: !!v?.muted, paused: v?.state === "paused" };
  }

  private controls(v: CallView | null): void {
    const live = this.status?.live ?? null;
    const { mine, muted, paused } = this.doing();
    const other = !!live && live.call !== this.callId;
    // The Call menu is for the next call: it waits while a start is on its way.
    this.callPicker.follow(this.starting || mine || other);
    const body = document.body;
    body.classList.toggle("busy", mine || other);
    label(byId("jump"), jumpText(mine));
    label(byId("stop-label"), other && !mine ? "Stop the other call" : "Stop");
    // Record waits for the speech models with its reason, so the page never sends a start that
    // the app refuses with 503 models_missing.
    const blocked = recordBlocked(this.status?.models);
    const record = byId<HTMLButtonElement>("record");
    record.disabled = this.starting || blocked !== null;
    record.title = blocked ?? "";
    // The global hotkey, which records and stops from any app, where a shell registers one.
    const key = byId("record-key");
    label(key, recordKey(this.status?.app));
    key.hidden = key.textContent === "";
    // How long the call on screen has recorded, beside its Stop.
    const elapsed = byId("elapsed");
    const first = mine ? v?.parts()[0]?.wallStart : undefined;
    elapsed.hidden = first === undefined;
    if (first !== undefined) {
      // clock: a running call's elapsed time on screen.
      byId("elapsed-text").textContent = formatDuration((Date.now() - first) / 1000);
    }
    // Quiet icon buttons: the label is their name for a screen reader and their tooltip.
    const muteLabel = muted ? "Unmute mic" : "Mute mic";
    const mute = byId<HTMLButtonElement>("mute");
    label(byId("mute-label"), muteLabel);
    mute.title = muteLabel;
    mute.classList.toggle("on", muted);
    mute.setAttribute("aria-pressed", String(muted));
    mute.disabled = !mine;
    const pause = byId<HTMLButtonElement>("pause");
    label(byId("pause-label"), paused ? "Resume" : "Pause");
    pause.title = paused ? "Resume" : "Pause";
    pause.classList.toggle("on", paused);
    pause.disabled = !mine;
    const ended = ["ended", "failed", "crashed", "interrupted"].includes(v?.state ?? "");
    byId("restart").hidden = !(mine || (ended && !live));
  }

  private drawBanner(v: CallView | null, now: number): void {
    // A page that lost the app for 10 s says so in words, with or without a call open (WINDOW 17).
    const gone = this.statusLostSince !== null && now - this.statusLostSince > 10_000;
    const b: Banner | null = gone
      ? { kind: "lag", text: "akou is not running. Open it with `akou open`." }
      : banner({
          view: v,
          resumed: this.resumed() !== null,
          now,
          lastLineAt: this.lastLineAt,
          callHeardAt: this.callHeardAt,
          levelAt: this.levelAt,
          platform: this.platform,
        });
    const el = byId("banner");
    el.className = b ? b.kind : "";
    el.hidden = !b;
    byId("banner-text").textContent = b?.text ?? "";
    const act = byId<HTMLButtonElement>("banner-action");
    act.hidden = !b?.action;
    act.dataset.action = b?.action ?? "";
    label(act, b?.action === "open-settings" ? "Open System Settings" : "↻ Restart");
  }

  private drawFinal(v: CallView | null): void {
    const run = this.status?.finals?.find((f) => f.call === this.callId) ?? null;
    const n = v ? finalNote(v, run) : null;
    const el = byId("final");
    const hand = v?.handoff();
    const bits: string[] = [];
    const exp = hand?.exports.at(-1);
    if (exp) bits.push(`exported to ${exp.path}`);
    for (const k of hand?.hooks ?? [])
      bits.push(`hook ${k.name}: ${k.exit === 0 ? "ok" : `exit ${k.exit}`}`);
    const wh = hand?.webhooks.at(-1);
    if (wh) bits.push(`webhook: ${wh.status}`);
    el.hidden = !n && bits.length === 0;
    el.className = n?.state ?? "";
    byId("final-text").textContent = n?.text ?? "";
    const bar = byId<HTMLProgressElement>("final-progress");
    bar.hidden = n?.state !== "running";
    if (n?.progress !== undefined) bar.value = n.progress;
    // A failed pass is said aloud and offers Retry (WINDOW 17); never while the call records or a
    // pass runs, which the app refuses (409).
    const failed = n?.state === "failed" && !this.doing().mine && !run;
    if (failed) el.setAttribute("role", "alert");
    else el.removeAttribute("role");
    byId("final-retry").hidden = !failed;
    byId("handoff").textContent = bits.join("  ·  ");
  }

  /** Runs a failed final pass again; the app's refusal (a pass running, no model) is the toast. */
  private async retryFinal(): Promise<void> {
    const id = this.callId;
    if (!id) return;
    const btn = byId<HTMLButtonElement>("final-retry");
    btn.disabled = true;
    try {
      const r = await this.t
        .request<{ error?: string }>("POST", `/calls/${encodeURIComponent(id)}/finalize`, {})
        .catch(() => null);
      if (!r) toast("The final pass did not start: akou did not answer.");
      else if (r.status >= 400)
        toast(message(r.body, `the final pass did not start (${r.status})`));
    } finally {
      btn.disabled = false;
    }
  }

  private meters(l: Levels | null): void {
    // clock: the meters fade by the page's own clock.
    const now = Date.now();
    if (l) {
      this.levelAt = now;
      if (l.call > HEARD_DBFS) this.callHeardAt = now;
    }
    if (l) this.levels.set(l);
    else this.levels.reset();
    for (const ch of ["mic", "call"] as const) {
      byId(`meter-${ch}`).title = l ? `${ch}: ${Math.round(l[ch])} dBFS` : `${ch}: no level`;
    }
    this.drawHealth(this.view());
  }

  /**
   * The health dots. Drawn with the banner on every view update, so a health event turns both red
   * at once, and again on each level packet, which is what turns a dot from none to ok.
   */
  private drawHealth(v: CallView | null): void {
    for (const ch of ["mic", "call"] as const) {
      // While the events lag behind a restart, the health they tell is the stopped helper's.
      const hState = healthDot(this.resumed() ? null : v, ch, this.levelAt !== null);
      const dot = byId(`health-${ch}`);
      dot.dataset.state = hState;
      dot.title = `${ch}: ${hState}`;
    }
  }

  // ---------------------------------------------------------------------------
  // The list of calls (WINDOW section 13): by workspace, newest first, one open at a time, and a
  // search over titles and workspaces, never over what was said

  private async loadCalls(): Promise<void> {
    // Failed starts are listed apart by the API; the window shows them in the one list, marked.
    const [ok, failed] = await Promise.all([
      this.t.request<{ calls?: CallSummary[] }>("GET", "/calls?limit=200"),
      this.t.request<{ calls?: CallSummary[] }>("GET", "/calls?limit=50&failed=true"),
    ]);
    this.calls = [...(ok.body.calls ?? []), ...(failed.body.calls ?? [])]
      .filter((c) => !this.trashed.has(c.id))
      .sort((a, b) => b.createdAt - a.createdAt);
    this.drawCalls();
    await this.workspace.load();
  }

  private wireSidebar(): void {
    // The sidebar is controls, not text: a right-click opens a row's menu or nothing, never the
    // webview's own Look Up and Inspect. Text fields keep theirs, to paste and correct.
    byId("sidebar").addEventListener("contextmenu", (e) => {
      if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
    });
    const search = byId<HTMLInputElement>("calls-search");
    search.addEventListener("input", () => this.drawCalls());
    search.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !search.value) return;
      e.preventDefault();
      search.value = "";
      this.drawCalls();
    });
    byId("readiness-setup").addEventListener("click", () => {
      // Back to the welcome on its models step, unless a call is recording: then the Models page.
      this.pages.leave();
      this.chosen = false;
      this.setup.toModels();
      this.paint();
      if (byId("welcome").hidden) byId("models-open").click();
      else byId("models-pull").focus();
    });
  }

  private drawCalls(): void {
    const query = byId<HTMLInputElement>("calls-search").value;
    const live = this.status?.live?.call ?? null;
    // clock: the call list shows ages against the page's own clock.
    const now = Date.now();
    const key = JSON.stringify([
      this.calls,
      query,
      live,
      this.callId,
      this.pages?.open ?? null,
      [...this.folded],
      this.workspace.folders(),
      new Date(now).toDateString(),
    ]);
    if (key === this.drawnCalls) return;
    this.drawnCalls = key;
    const list = byId("calls");
    // Redrawing must not take the keyboard away from the row or the group it is on.
    const had = document.activeElement as HTMLElement | null;
    const focus = had && list.contains(had) ? (had.dataset.ws ?? had.dataset.id) : undefined;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const groups = groupCalls(this.calls, query, live, this.workspace.folders());
    if (groups.length === 0) {
      replace(
        list,
        query.trim()
          ? h("p", { class: "none" }, `No call title or workspace has “${query.trim()}”.`)
          : this.groupEl({ workspace: "default", calls: [] }, 0, "", now, tz),
      );
    } else {
      replace(
        list,
        ...groups.map((g, i) => this.groupEl(g, i, query, now, tz, live, groups.length)),
      );
    }
    if (focus === undefined) return;
    for (const el of list.querySelectorAll<HTMLElement>("button[data-ws], button[data-id]")) {
      if ((el.dataset.ws ?? el.dataset.id) === focus) {
        el.focus();
        break;
      }
    }
  }

  /** One workspace: a header that folds it, with its count, then its calls. */
  private groupEl(
    g: { workspace: string; calls: CallSummary[] },
    i: number,
    query: string,
    now: number,
    tz: string,
    live: string | null = null,
    of = 1,
  ): HTMLElement {
    // A search shows every call it finds, folded or not.
    const open = !this.folded.has(g.workspace) || query.trim() !== "";
    const id = `calls-ws-${i}`;
    const chevron = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chevron.setAttribute("class", "ico");
    chevron.setAttribute("viewBox", "0 0 16 16");
    chevron.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "m4 6 4 4 4-4");
    chevron.append(path);
    const head = h(
      "button",
      {
        type: "button",
        class: "ws-head",
        attrs: { "aria-expanded": String(open), "aria-controls": id, "data-ws": g.workspace },
        on: {
          click: () => {
            if (this.folded.has(g.workspace)) this.folded.delete(g.workspace);
            else this.folded.add(g.workspace);
            this.drawCalls();
          },
        },
      },
      chevron,
      h("span", { class: "ws-name" }, g.workspace),
      (g.calls.length > 0 || of > 1) && h("span", { class: "cnt" }, String(g.calls.length)),
    );
    // Only a lone empty workspace says "No calls yet"; beside others, its header with 0 is enough.
    const body =
      g.calls.length === 0 && of === 1
        ? h("p", { class: "none", id, hidden: !open }, "No calls yet")
        : h(
            "ul",
            { id, hidden: !open },
            ...g.calls.map((c) =>
              h(
                "li",
                { attrs: { "data-id": c.id }, class: c.id === live ? "live" : c.state },
                h(
                  "button",
                  {
                    type: "button",
                    // A page on screen is where the window is: the call it left is not marked.
                    attrs: {
                      "aria-current": String(c.id === this.callId && !this.pages?.open),
                      "data-id": c.id,
                    },
                    on: { click: () => this.openCall(c.id, true) },
                  },
                  h("span", { class: "what" }, c.title || "Untitled call"),
                  h("span", { class: "when" }, callMeta(c, now, tz, c.id === live)),
                ),
              ),
            ),
          );
    return h(
      "section",
      { class: "ws-group", attrs: { "data-workspace": g.workspace } },
      head,
      body,
    );
  }

  /**
   * A call row's menu (W13.2, W13.3): Rename opens the call's own title field (W3.16), Move lists
   * the other workspaces, Move to Trash takes it out of the list with Undo. A recording call can be
   * renamed only; its other items stay in the menu, greyed, with the reason.
   */
  private callActions(id: string): LineAction[] {
    const call = this.calls.find((c) => c.id === id);
    const live = id === (this.status?.live?.call ?? null);
    const others = this.workspace.names().filter((w) => w !== call?.workspace);
    return [
      {
        id: "call.rename",
        label: "Rename…",
        run: () => {
          this.renameOnOpen = id;
          this.openCall(id, true);
          this.paint();
        },
      },
      {
        id: "call.move",
        label: "Move to workspace…",
        disabled: live
          ? "Stop the recording to move it."
          : others.length === 0
            ? "There is no other workspace yet."
            : undefined,
        run: () =>
          this.callMenu.reopen(
            id,
            others.map((w) => ({
              id: "call.move-to",
              label: w,
              run: () => void this.moveCall(id, w),
            })),
          ),
      },
      {
        id: "call.trash",
        label: "Move to Trash",
        separated: true,
        danger: true,
        disabled: live ? "Stop the recording to move it to the Trash." : undefined,
        run: () => void this.trashCall(id),
      },
      {
        id: "trash.empty",
        label: "Empty Trash…",
        danger: true,
        run: () => void this.askEmptyTrash(),
      },
    ];
  }

  /**
   * Empty Trash… (W13.3): asks first, naming how many calls go and that it cannot be undone, then
   * deletes every call in the trash for good (`DELETE /trash`). Calls in the list are not touched.
   */
  private async askEmptyTrash(): Promise<void> {
    const r = await this.t
      .request<{ calls?: { trashedAt: number }[] }>("GET", "/trash")
      .catch(() => null);
    if (!r || r.status >= 400) {
      toast(message(r?.body, "the Trash could not be read"));
      return;
    }
    const listed = r.body.calls ?? [];
    const n = listed.length;
    if (n === 0) {
      toast("The Trash is empty.", "info");
      return;
    }
    // Only the calls the question counts go: one trashed while it is open stays (TRASH-1).
    const upTo = Math.max(...listed.map((c) => c.trashedAt));
    const calls = `${n} call${n === 1 ? "" : "s"}`;
    this.confirm(
      `Delete the ${calls} in the Trash for good? This cannot be undone.`,
      "Empty Trash",
      () => void this.emptyTrash(upTo),
    );
  }

  private async emptyTrash(upTo: number): Promise<void> {
    const r = await this.t
      .request<{ deleted?: number }>("DELETE", `/trash?upTo=${upTo}`)
      .catch(() => null);
    if (!r || r.status >= 400) {
      toast(message(r?.body, "the Trash was not emptied"));
      return;
    }
    const n = r.body.deleted ?? 0;
    toast(`${n} call${n === 1 ? "" : "s"} deleted for good.`, "info");
  }

  private async moveCall(id: string, workspace: string): Promise<void> {
    const r = await this.t
      .request("PATCH", `/calls/${encodeURIComponent(id)}`, { workspace })
      .catch(() => null);
    if (!r || r.status >= 400) {
      toast(message(r?.body, "the call was not moved"));
      return;
    }
    this.calls = this.calls.map((c) => (c.id === id ? { ...c, workspace } : c));
    this.drawCalls();
    toast(`Moved to ${workspace}.`, "info");
    void this.loadCalls();
  }

  /**
   * Move to Trash: the row goes at once, and the window moves to the call beside it, or to no call,
   * if it was the one on screen. Undo, for as long as its toast shows, restores it; a refusal puts
   * the row back. The trash itself keeps it for 30 days (`DELETE /calls/{id}`).
   */
  private async trashCall(id: string): Promise<void> {
    const call = this.calls.find((c) => c.id === id);
    if (!call) return;
    const rows = [...byId("calls").querySelectorAll<HTMLElement>("li[data-id]")].map(
      (li) => li.dataset.id as string,
    );
    const at = rows.indexOf(id);
    const next = rows[at + 1] ?? rows[at - 1] ?? null;
    const wasOpen = id === this.callId;
    const hadFocus = byId("calls").contains(document.activeElement);
    this.trashed.add(id);
    this.calls = this.calls.filter((c) => c.id !== id);
    if (wasOpen) {
      if (next) this.openCall(next, true);
      else this.closeCall();
    }
    this.drawCalls();
    if (hadFocus && next) {
      byId("calls")
        .querySelector<HTMLElement>(`button[data-id="${CSS.escape(next)}"]`)
        ?.focus();
    }
    const r = await this.t
      .request<{ error?: string }>("DELETE", `/calls/${encodeURIComponent(id)}`)
      .catch(() => null);
    if (!r || r.status >= 400) {
      this.trashed.delete(id);
      toast(message(r?.body, "the call was not moved to the Trash"));
      await this.loadCalls();
      // Only if the window is still where the trash moved it: a call picked since stays.
      if (wasOpen && this.callId === next) this.openCall(id, true);
      return;
    }
    toast(`“${call.title || "Untitled call"}” moved to the Trash.`, "info", {
      label: "Undo",
      run: () => void this.restoreCall(id, wasOpen),
    });
  }

  private async restoreCall(id: string, reopen: boolean): Promise<void> {
    const r = await this.t
      .request("POST", `/calls/${encodeURIComponent(id)}/restore`, {})
      .catch(() => null);
    if (!r || r.status >= 400) {
      toast(message(r?.body, "the call could not be restored"));
      return;
    }
    this.trashed.delete(id);
    await this.loadCalls();
    if (reopen) this.openCall(id, true);
  }

  /** No call on screen: the empty window, which the status push no longer fills with the last call. */
  private closeCall(): void {
    this.closePopover();
    document.getElementById("title-input")?.blur();
    this.closeTitle?.();
    this.follower?.stop();
    this.follower = null;
    this.callId = null;
    this.chosen = true;
    this.transcript.reset();
    this.notepad.reset();
    this.askPane.reset();
    this.player.stop();
    this.meters(null);
    this.drawPeople(null);
    if (this.t.kind === "browser") history.replaceState(null, "", location.pathname);
    this.paint();
  }

  // ---------------------------------------------------------------------------
  // Controls

  private liveTarget(): string | null {
    const v = this.view();
    if (v?.live && this.callId) return this.callId;
    return this.status?.live?.call ?? null;
  }

  private async control(name: string, id: string | null, body: unknown = {}): Promise<boolean> {
    if (!id) return false;
    const r = await this.t
      .request<{ error?: string }>("POST", `/calls/${id}/${name}`, body)
      .catch(() => null);
    if (!r) {
      // The click never stays silent: a request that got no answer says so (W3.1).
      toast(`${name} failed: akou did not answer.`);
      return false;
    }
    if (r.status >= 400) {
      if (r.body.error === "stale_restart") {
        this.confirm(
          "The last audio of this call is over an hour old. Restart it anyway?",
          "Restart anyway",
          () => void this.control("restart", id, { force: true }),
        );
        return false;
      }
      toast(message(r.body, `${name} failed (${r.status})`));
      return false;
    }
    return true;
  }

  private wireControls(): void {
    byId("record").addEventListener("click", () => void this.record());
    byId("stop").addEventListener("click", () => void this.control("stop", this.liveTarget()));
    byId("mute").addEventListener("click", () => {
      const { mine, muted } = this.doing();
      void this.control(muted ? "unmute" : "mute", mine ? this.callId : null);
    });
    byId("pause").addEventListener("click", () => {
      const { mine, paused } = this.doing();
      void this.control(paused ? "resume" : "pause", mine ? this.callId : null);
    });
    byId("restart").addEventListener("click", () => void this.control("restart", this.callId));
    byId("banner-action").addEventListener("click", (e) => {
      const action = (e.currentTarget as HTMLElement).dataset.action;
      if (action === "restart") void this.control("restart", this.callId);
      else if (action === "open-settings") {
        const pane =
          this.view()?.channelHealth("call")?.state === "permission-suspect"
            ? "system-audio"
            : "microphone";
        void this.t.openSettingsPane(pane).then((ok) => {
          if (!ok) toast("Open the privacy settings yourself: this window cannot open them here.");
        });
      }
    });
    byId("final-retry").addEventListener("click", () => void this.retryFinal());
    byId("share-start").addEventListener("click", () => void this.share());
    const copy = byId("copy-transcript");
    copy.title += this.platform === "mac" ? " (⌘⇧C)" : " (Ctrl+Shift+C)";
    copy.addEventListener("click", () => void this.copyTranscript());
    document.addEventListener("keydown", (e) => {
      const mod = this.platform === "mac" ? e.metaKey : e.ctrlKey;
      // The letter on the key, or the C key's place when the layout has no Latin letters.
      const k = e.key.toLowerCase();
      const c = k === "c" || (!/^[a-z]$/.test(k) && e.code === "KeyC");
      if (!mod || !e.shiftKey || e.altKey || !c) return;
      // The key's scope is the window (WINDOW 14), text fields included; Settings keeps its own.
      if ((e.target as HTMLElement | null)?.closest("dialog, #pages")) return;
      e.preventDefault();
      void this.copyTranscript();
    });
    byId("share-stop").addEventListener("click", () => {
      void this.t.request("DELETE", "/share", { call: this.callId }).then((r) => {
        if (r.status >= 400) toast(message(r.body, "the share could not be stopped"));
      });
    });
  }

  private async record(): Promise<void> {
    if (this.starting || recordBlocked(this.status?.models) !== null) return;
    this.starting = true;
    this.paint();
    // Notes pick their template automatically (the API still takes one, for scripts).
    const workspace = this.workspace.value();
    const live = await this.livePicker.value();
    // Only a pick that differs from capture.call is sent: an untouched menu sends what Record
    // always sent, and the app resolves the setting itself.
    const source = this.callPicker.value();
    let r: Reply<{ call?: string; error?: string }> | null;
    try {
      r = await this.t
        .request<{ call?: string; error?: string }>("POST", "/calls", {
          workspace,
          title: byId<HTMLInputElement>("newtitle").value.trim() || undefined,
          ...(live ?? {}),
          ...(source ? { call: source } : {}),
        })
        .catch(() => null);
    } finally {
      // The pick was for this one call, started or not.
      this.callPicker.used();
      this.starting = false;
      this.paint();
    }
    if (!r) {
      toast("The call did not start: akou did not answer.");
      return;
    }
    const call = r.body.call;
    if (r.status === 201 && call) {
      byId<HTMLInputElement>("newtitle").value = "";
      this.workspace.used(workspace);
      this.openCall(call, false);
      return;
    }
    toast(message(r.body, `the call did not start (${r.status})`));
    if (r.body.error === "already_recording" && call) this.openCall(call, true);
  }

  private async share(): Promise<void> {
    const r = await this.t.request<{ url?: string; warning?: string }>("POST", "/share", {
      call: this.callId,
    });
    if (r.status >= 400 || !r.body.url) {
      toast(message(r.body, "the call could not be shared"));
      return;
    }
    const url = r.body.url;
    this.confirm(
      `Read-only link: ${url}${r.body.warning ? ` (${r.body.warning})` : ""}`,
      "Copy the link",
      () =>
        void navigator.clipboard
          .writeText(url)
          .catch(() => toast("The clipboard is not available here.")),
    );
  }

  /**
   * Copy transcript so far (WINDOW W12.2): the export's `## Transcript` section as the app renders
   * it, names and vocabulary applied; the final layer once the final pass is done. The text is
   * handed to the clipboard as a promise, so WebKit still counts the click or key as the gesture
   * that allows the write.
   */
  private async copyTranscript(): Promise<void> {
    const call = this.callId;
    if (!call || !this.view()?.call) return;
    const text = this.t
      .request<string>("GET", `/calls/${encodeURIComponent(call)}/transcript?format=export`)
      .then((r) => {
        if (r.status >= 400 || typeof r.body !== "string") {
          throw new Error(message(r.body, `the transcript could not be read (${r.status})`));
        }
        return r.body;
      });
    try {
      if (typeof ClipboardItem === "function") {
        const blob = text.then((s) => new Blob([s], { type: "text/plain" }));
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      } else await navigator.clipboard.writeText(await text);
      toast("Transcript copied.", "info");
    } catch {
      const failed = await text.then(
        () => null,
        (e: Error) => e.message,
      );
      toast(failed ?? "The clipboard is not available here.");
    }
  }

  /**
   * A row under the header with one action and a dismiss button. Each message gets its own row, so
   * a second one never hides the first (the share link, a stale restart).
   */
  private confirm(text: string, action: string, run: () => void): void {
    const bar = byId("confirm");
    const close = () => {
      row.remove();
      bar.hidden = bar.childElementCount === 0;
    };
    const row = h(
      "div",
      { class: "confirm-row" },
      h("span", {}, text),
      h(
        "button",
        {
          type: "button",
          class: "go",
          on: {
            click: () => {
              close();
              run();
            },
          },
        },
        action,
      ),
      h("button", { type: "button", on: { click: close } }, "Dismiss"),
    );
    bar.append(row);
    bar.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Citations and playback

  private cite(id: string): void {
    this.transcript.scrollTo(id);
    void this.play(id);
  }

  private async play(id: string): Promise<void> {
    const v = this.view();
    const call = this.callId;
    const line = v?.resolve(id);
    if (!v || !call || !line || !this.mayPlay()) return;
    const k = `${call}:${line.part}`;
    let url = this.blobs.get(k);
    if (!url) {
      try {
        url = URL.createObjectURL(await this.t.audio(call, line.part));
      } catch (err) {
        toast((err as Error).message);
        return;
      }
      this.blobs.set(k, url);
      // Another call opened while the audio downloaded: it stays cached, and does not play.
      if (call !== this.callId) return;
    }
    this.player.load(url, line.part, line.a0, id);
  }

  private mayPlay(): boolean {
    if (this.doing().mine) {
      // A recording call has no player (WINDOW section 5), so nothing may start audio it could not
      // pause. On Linux there is a second reason: PipeWire cannot keep the window's audio out of
      // the recording (DESIGN 2.3).
      toast(
        this.platform === "linux"
          ? "akou does not play audio while a call is recording on Linux."
          : "Audio plays once the call is saved.",
      );
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // A line's actions (W4.4): the line menu lists these, and a line's own buttons run the same code

  private lineActions(): LineAction[] {
    return [
      { id: "line.play", label: "Play from here", run: (id) => void this.play(id) },
      { id: "line.copy", label: "Copy line", run: (id) => this.copyLine(id, false) },
      {
        id: "line.copy-cited",
        label: "Copy with time and speaker",
        run: (id) => this.copyLine(id, true),
      },
      {
        id: "speaker.name",
        label: "Name this speaker…",
        run: (id, anchor) => {
          const spk = this.view()?.resolve(id)?.spk;
          if (spk) this.speakerMenu(spk, anchor);
        },
      },
      {
        id: "line.fix-word",
        label: "Fix this line…",
        run: (id, anchor) => {
          const sel = getSelection()?.toString().trim() ?? "";
          this.fixWord(id, anchor, sel.length <= 60 ? sel : "");
        },
      },
    ];
  }

  /** One line as shown, alone or as `[15:41:07 Ben] text`, the export's citation form. */
  private copyLine(id: string, cited: boolean): void {
    const l = this.transcript.shown(id);
    if (!l) return;
    const text = cited ? `[${l.time} ${l.speaker}] ${l.text}` : l.text;
    void navigator.clipboard
      .writeText(text)
      .then(() => toast("Line copied.", "info"))
      .catch(() => toast("The clipboard is not available here."));
  }

  // ---------------------------------------------------------------------------
  // The popover: speaker chips (rename, merge, unmerge) and "Fix this word"

  private wirePopover(): void {
    const pop = byId("popover");
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !pop.hidden) this.closePopover();
    });
    document.addEventListener("mousedown", (e) => {
      if (
        !pop.hidden &&
        !pop.contains(e.target as Node) &&
        !(e.target as HTMLElement).closest(".who, .fix, #people button")
      ) {
        this.closePopover();
      }
    });
  }

  private popoverFrom: HTMLElement | null = null;

  /** `anchor` takes the focus back on close; the popover opens under `at`, or under the anchor. */
  private openPopover(
    anchor: HTMLElement | { el: HTMLElement; at: DOMRect },
    label: string,
    ...children: HTMLElement[]
  ): void {
    const pop = byId("popover");
    this.voicePop = null;
    this.namePop = null;
    this.menu = null;
    delete pop.dataset.remember;
    replace(pop, h("h3", {}, label), ...children);
    pop.setAttribute("aria-label", label);
    pop.hidden = false;
    this.popoverAt = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor.at;
    if (!(anchor instanceof HTMLElement)) anchor = anchor.el;
    this.placePopover();
    this.popoverFrom = anchor;
    // A popover with no control takes the focus itself, so the keyboard and a reader are in it.
    const first = pop.querySelector<HTMLElement>("input, textarea, select, button") ?? pop;
    first.focus();
  }

  private popoverAt: DOMRect | null = null;

  /** Placed again when its content grows (a line being fixed wraps to more rows). */
  private placePopover(): void {
    const pop = byId("popover");
    const r = this.popoverAt;
    if (!r || pop.hidden) return;
    pop.style.left = `${Math.max(8, Math.min(innerWidth - 340, r.left))}px`;
    // Under the anchor, or above it when it does not fit below: the newest line sits at the
    // window's bottom edge, and the popover never covers what was clicked.
    const below = r.bottom + 6;
    const fitsBelow = below + pop.offsetHeight <= innerHeight - 8;
    pop.style.top = `${fitsBelow ? below : Math.max(8, r.top - 6 - pop.offsetHeight)}px`;
  }

  private closePopover(): void {
    const pop = byId("popover");
    // Closed by something else, such as another call picked in the sidebar, it takes no focus from it.
    const at = document.activeElement;
    const back = !at || at === document.body || pop.contains(at);
    this.voicePop = null;
    this.namePop = null;
    this.menu = null;
    pop.hidden = true;
    const from = this.popoverFrom;
    this.popoverFrom = null;
    if (!back) return;
    // The chip that opened it went with a merge: the focus goes to the speaker it is now.
    if (from?.isConnected) from.focus();
    else if (from?.dataset.spk) this.chipOf(from.dataset.spk)?.focus();
  }

  private speakerMenu(spk: string, anchor: HTMLElement): void {
    const v = this.view();
    const call = this.callId;
    if (!v || !call) return;
    const roster = v.roster();
    const label = v.speakerLabel(spk);
    // The lines akou gave to no voice: they may be several people's, so one name would be wrong.
    if (spk === UNKNOWN_SPEAKER) {
      const why =
        "akou could not tell who said these lines. They may be from several people, so they cannot be given one name.";
      this.openPopover(anchor, label, h("p", { class: "pop-text" }, why));
      return;
    }
    const menu = { call, spk, group: this.group(spk), acting: false, relabel: () => {} };
    /** `null` from the request: it stopped because the menu went stale, which said so already. */
    const after = async (p: Promise<{ status: number; body: unknown } | null>, done?: string) => {
      menu.acting = true;
      const r = await p.catch(() => undefined);
      menu.acting = false;
      if (r === null) return;
      if (!r) toast("That did not work: akou did not answer.");
      else if (r.status >= 400) toast(message(r.body, "that did not work"));
      else {
        if (this.menu === menu) this.closePopover();
        if (done) toast(done, "info");
      }
    };
    /** Runs one of the menu's actions, unless its speaker is no longer the one it was opened for. */
    const act = (run: () => void) => {
      this.closeStaleMenu();
      if (this.menu === menu && !menu.acting) run();
    };
    const post = (path: string, body: object) => void after(this.t.request("POST", path, body));
    // The person picked names the merged speaker. A name that is not typed on that speaker itself
    // would give way to one typed on this one, and teach akou their voice under it: it is typed first.
    const mergeInto = (to: string, done?: string) =>
      act(() => {
        const now = this.view();
        const name = now?.roster().find((s) => s.spk === to)?.name;
        const merge = () =>
          this.t.request("POST", `/calls/${call}/speakers/merge`, { from: spk, into: to });
        if (!name || now?.hasOwnName(to)) return void after(merge(), done);
        const there = this.group(to);
        void after(
          this.t.request("POST", `/calls/${call}/speakers`, { spk: to, name }).then((r) => {
            if (r.status >= 400) return r;
            // Merged or split elsewhere meanwhile, either of the two is no longer who was picked.
            const same = this.callId === call && this.group(spk) === menu.group;
            if (same && this.group(to) === there) return merge();
            if (this.menu === menu) this.closePopover();
            toast("A speaker was merged or split elsewhere, so these two were not merged.", "info");
            return null;
          }),
          done,
        );
      });
    const me = roster.find((s) => s.spk === spk);
    let voices: string[] = [];
    const give = (name: string) => act(() => post(`/calls/${call}/speakers`, { spk, name }));
    const field = nameField({
      label: `Name for ${label}`,
      value: me?.name ?? "",
      people: () => {
        const now = this.callId === call ? this.view() : null;
        return now ? knownPeople(now, spk, voices) : [];
      },
      typed: give,
      // Someone who already speaks in this call is one person, not two with one name.
      picked: (p: KnownPerson) => {
        if (!p.spk) return give(p.name);
        mergeInto(p.spk, `Merged into ${p.name}. Split them again from that speaker's menu.`);
      },
      resized: () => this.placePopover(),
    });
    const clear =
      me?.name && !me.byVoice
        ? h(
            "button",
            {
              type: "button",
              class: "name-clear",
              on: {
                click: () => act(() => post(`/calls/${call}/speakers/unname`, { spk })),
              },
            },
            "Clear name",
          )
        : null;
    const others = roster.filter(
      (s) => !s.mergedInto && s.spk !== spk && s.spk !== "you" && s.spk !== UNKNOWN_SPEAKER,
    );
    const into = h(
      "select",
      { attrs: { "aria-label": `Merge ${label} into` } },
      ...others.map((s) => h("option", { value: s.spk })),
    );
    menu.relabel = () => {
      const now = this.view();
      for (const o of into.options) {
        const said = `${now?.speakerLabel(o.value) ?? o.value} (${o.value})`;
        if (o.textContent !== said) o.textContent = said;
      }
    };
    menu.relabel();
    const merge =
      spk !== "you" && others.length > 0
        ? h(
            "div",
            { class: "pop-row" },
            into,
            h(
              "button",
              {
                type: "button",
                on: {
                  click: () => mergeInto(into.value),
                },
              },
              "Merge into",
            ),
          )
        : null;
    const members = roster.filter((s) => s.mergedInto === spk);
    const unmerge = members.map((m) =>
      h(
        "button",
        {
          type: "button",
          class: "unmerge",
          on: {
            click: () => act(() => post(`/calls/${call}/speakers/unmerge`, { spk: m.spk })),
          },
        },
        `Split off ${m.spk.replace(/^c(\d+)$/, "Speaker $1")} (${m.spk})`,
      ),
    );
    const title = `${label} (${spk})`;
    const voice = this.voiceRows(call, spk, after);
    this.openPopover(
      anchor,
      title,
      field.form,
      ...(voice.el ? [voice.el] : []),
      ...(merge ? [merge] : []),
      ...unmerge,
      ...(clear ? [clear] : []),
    );
    this.namePop = field;
    this.menu = menu;
    // The saved voices come after the popover is open, into the list under what is being typed.
    void this.t
      .request<{ voices?: { name: string }[] }>("GET", "/voices")
      .then((r) => {
        if (r.status >= 400 || this.namePop !== field) return;
        voices = (r.body.voices ?? []).map((x) => x.name);
        field.refresh();
      })
      .catch(() => {});
    this.voicePop = { call, spk, key: voice.key, el: voice.el, after };
    // A name an MCP agent gave teaches akou nothing (it may be a guess): the user can say it is
    // right, which names the speaker again as the user. Offered only while akou learns voices.
    const pop = byId("popover");
    if (me?.name && this.agentNamed(call, spk, me.name)) {
      pop.dataset.remember = "reading";
      void this.rememberRow(call, spk, me.name, title, after);
    } else pop.dataset.remember = "no";
  }

  /** The speaker menu while it is open: whom it was opened for, and the group they were in. */
  private menu: {
    call: string;
    spk: string;
    group: string;
    acting: boolean;
    /** Names the speakers of "Merge into" as they are called now. */
    relabel: () => void;
  } | null = null;

  /** Who `spk` is now: the speaker it shows as, and everyone merged into that one. */
  private group(spk: string): string {
    const v = this.view();
    if (!v) return "";
    const root = v.resolveSpeaker(spk);
    const all = v.roster().filter((s) => s.spk === root || s.mergedInto === root);
    return JSON.stringify([root, all.map((s) => s.spk)]);
  }

  /**
   * Closes the speaker menu once its speaker is gone, merged or split: its name, Clear, Merge and
   * Split off would act on someone else. One of the menu's own actions closes it with no word.
   */
  private closeStaleMenu(): void {
    const m = this.menu;
    if (!m || (this.callId === m.call && this.group(m.spk) === m.group)) return;
    const own = m.acting;
    this.closePopover();
    if (!own) toast("This speaker was merged or split elsewhere, so its menu closed.", "info");
  }

  /** The speaker popover's name field while it is open, so its list follows the call. */
  private namePop: NameField | null = null;

  /** The speaker popover's voice row while it is open, so a voice that changes redraws it. */
  private voicePop: {
    call: string;
    spk: string;
    key: string;
    el: HTMLElement | null;
    after: (p: Promise<{ status: number; body: unknown }>, done?: string) => Promise<void>;
  } | null = null;

  /**
   * What akou found by voice for a speaker, in its popover, after the name field and its one
   * submit button: "Sounds like Ben", "Yes, it is Ben", which names the speaker Ben (one
   * `speaker.name`, as a typed name), and "Not Ben", which refuses the name for this speaker.
   * A refusal takes away no work of the user's, so it does not ask again. `key` says which voice
   * the row shows; null `el` when there is none.
   */
  private voiceRows(
    call: string,
    spk: string,
    after: (p: Promise<{ status: number; body: unknown }>, done?: string) => Promise<void>,
  ): { key: string; el: HTMLElement | null } {
    const v = this.view();
    const voice = v ? callVoices(v).get(v.resolveSpeaker(spk)) : undefined;
    if (!voice) return { key: "", el: null };
    const yes = h(
      "button",
      {
        type: "button",
        class: "voice-yes",
        on: {
          click: () =>
            void after(
              this.t.request("POST", `/calls/${call}/speakers`, { spk, name: voice.name }),
            ),
        },
      },
      `Yes, it is ${voice.name}`,
    );
    const no = h(
      "button",
      {
        type: "button",
        class: "voice-no",
        on: {
          click: () =>
            void after(
              this.t.request("POST", `/calls/${call}/speakers/refuse`, { spk }),
              "Name taken off this speaker.",
            ),
        },
      },
      `Not ${voice.name}`,
    );
    const el = h(
      "div",
      { class: "pop-voice" },
      h(
        "p",
        {},
        `Sounds like ${voice.name}`,
        voice.status === "named" ? h("span", { class: "pop-note" }, " (not confirmed)") : null,
      ),
      h("div", { class: "pop-row" }, yes, no),
    );
    return { key: `${voice.status}:${voice.name}`, el };
  }

  /**
   * The voice of the speaker whose popover is open changed (akou withdrew or offered a name, or
   * someone confirmed or refused it elsewhere): its voice row is drawn again, or goes.
   */
  private refreshVoicePop(): void {
    const p = this.voicePop;
    const pop = byId("popover");
    if (!p || pop.hidden || this.callId !== p.call) return;
    this.dropStaleRemember(p.call, p.spk);
    const next = this.voiceRows(p.call, p.spk, p.after);
    if (next.key === p.key) return;
    if (p.el?.isConnected) {
      if (next.el) p.el.replaceWith(next.el);
      else p.el.remove();
    } else if (next.el) pop.querySelector("form.pop-row")?.after(next.el);
    this.voicePop = { ...p, key: next.key, el: next.el };
    this.placePopover();
  }

  /**
   * The speaker still shows `name`, and an MCP agent gave it: only then may "Remember this voice"
   * name it again as the user. A rename or a name typed elsewhere since the popover opened makes
   * the button's name stale, and pressing it would bring the old name back and teach it.
   */
  private agentNamed(call: string, spk: string, name: string): boolean {
    if (this.callId !== call) return false;
    const me = this.view()
      ?.roster()
      .find((s) => s.spk === spk);
    return (
      me?.name === name &&
      !me.byVoice &&
      (me.namedBy?.startsWith("agent:") ?? false) &&
      me.namedBy !== "agent:cli"
    );
  }

  /** The open popover's "Remember this voice" goes when its name is no longer the agent's. */
  private dropStaleRemember(call: string, spk: string): boolean {
    const pop = byId("popover");
    const btn = pop.querySelector<HTMLElement>(".voice-remember");
    if (!btn || this.agentNamed(call, spk, btn.dataset.name ?? "")) return false;
    btn.closest(".pop-voice")?.remove();
    pop.dataset.remember = "no";
    this.placePopover();
    return true;
  }

  /**
   * "Remember this voice" under a name an MCP agent gave, once the settings say akou learns
   * voices: it names the speaker again with the same name, as the user, which teaches the voice.
   */
  private async rememberRow(
    call: string,
    spk: string,
    name: string,
    title: string,
    after: (p: Promise<{ status: number; body: unknown }>) => Promise<void>,
  ): Promise<void> {
    const r = await this.t
      .request<{ settings?: Record<string, unknown> }>("GET", "/config")
      .catch(() => null);
    const pop = byId("popover");
    // The popover was closed, or opened on another speaker, meanwhile.
    if (pop.hidden || pop.getAttribute("aria-label") !== title || this.callId !== call) return;
    // `data-remember` says what was decided, so a test can wait for it.
    if (!r || r.status >= 400 || r.body.settings?.["voices.enabled"] !== true) {
      pop.dataset.remember = "off";
      return;
    }
    pop.dataset.remember = "shown";
    pop.append(
      h(
        "div",
        { class: "pop-voice" },
        h(
          "p",
          { class: "pop-note" },
          "An agent named this speaker, so akou did not keep the voice.",
        ),
        h(
          "div",
          { class: "pop-row" },
          h(
            "button",
            {
              type: "button",
              class: "voice-remember",
              attrs: { "data-name": name },
              on: {
                click: () => {
                  if (this.dropStaleRemember(call, spk)) return;
                  void after(this.t.request("POST", `/calls/${call}/speakers`, { spk, name }));
                },
              },
            },
            "Remember this voice",
          ),
        ),
      ),
    );
    this.placePopover();
  }

  /**
   * Fix a line (W4.8): the line as it reads, in one field, the selected word already selected. The
   * person writes what was said and presses Enter; akou works out which words changed and applies
   * each to the whole call (`POST /calls/{id}/fix`). A quiet toast says what it learned or noted,
   * with Undo.
   */
  private fixWord(
    lineId: string,
    anchor: HTMLElement,
    selected: string,
    near?: { at: number; rect: DOMRect },
  ): void {
    const call = this.callId;
    let shown = this.transcript.shown(lineId)?.text;
    // The revision shown: a line rewritten meanwhile (the in-call upgrade) is read again first.
    let rev = this.view()?.resolve(lineId)?.rev;
    if (!call || shown === undefined) return;
    // The line wraps and the box grows with it, so all of it shows; Enter still fixes, as the
    // one-line input it replaced did.
    const field = h("textarea", {
      value: shown,
      class: "fix-line",
      attrs: { "aria-label": "The line as it should read", spellcheck: "false", rows: "1" },
      on: {
        keydown: (e) => {
          if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          form.requestSubmit();
        },
      },
    });
    const fit = autosize(field);
    field.addEventListener("input", () => this.placePopover());
    const note = h(
      "p",
      { class: "hint" },
      "Change what akou got wrong, then press Enter. A name or term is fixed on every line of this call; other words only here.",
    );
    const form = h(
      "form",
      {
        class: "pop-col",
        on: {
          submit: (e) => {
            e.preventDefault();
            const text = field.value.trim();
            if (text === "" || text === shown?.trim()) {
              this.closePopover();
              return;
            }
            void this.t
              .request<FixAnswer>("POST", `/calls/${call}/fix`, {
                line: lineId,
                text,
                ...(rev !== undefined ? { rev } : {}),
              })
              .then((r) => {
                if (r.status === 409) {
                  shown = this.transcript.shown(lineId)?.text ?? shown;
                  rev = this.view()?.resolve(lineId)?.rev;
                  field.value = shown ?? "";
                  fit();
                  this.placePopover();
                  note.textContent =
                    "The line changed while you were fixing it. Check it, then press Enter again.";
                  return;
                }
                if (r.status >= 400) {
                  note.textContent = message(r.body, "the line could not be fixed");
                  return;
                }
                this.closePopover();
                this.fixed(call, r.body);
              })
              .catch((err: Error) => {
                note.textContent = err.message;
              });
          },
        },
      },
      field,
      h("button", { type: "submit", class: "go" }, "Fix"),
    );
    // A word that reads corrected by a term a fix learned: say so, and offer to forget it.
    const learned = selected ? this.learnedFor(selected, lineId) : undefined;
    const known = learned
      ? [
          h(
            "div",
            { class: "pop-row fix-learned" },
            h("span", {}, learnedLine(learned)),
            h(
              "button",
              {
                type: "button",
                class: "forget",
                attrs: { "aria-label": `Forget ${learned.term}` },
                on: {
                  click: (e) => this.forget(call, learned, e.currentTarget as HTMLButtonElement),
                },
              },
              "Forget",
            ),
          ),
        ]
      : [];
    this.openPopover(
      near ? { el: anchor, at: near.rect } : anchor,
      "Fix this line",
      note,
      ...known,
      form,
    );
    const at =
      near && shown.slice(near.at, near.at + selected.length) === selected
        ? near.at
        : selected
          ? shown.indexOf(selected)
          : -1;
    fit();
    this.placePopover();
    // The field takes the keys, even with Forget above it.
    field.focus();
    if (at >= 0) field.setSelectionRange(at, at + selected.length);
  }

  /** The term a fix learned that this word of the line belongs to, if any. */
  private learnedFor(word: string, lineId: string): LearnedTerm | undefined {
    const folded = tokenize(word).map((t) => t.folded);
    const v = this.view();
    if (folded.length === 0 || !v) return undefined;
    // Only where this call's correction gives the term on this line: a line where the word was
    // heard right, or a term from an earlier call's file, has no row.
    const corrected = new Set(
      (v.resolve(lineId)?.corrections ?? []).filter((c) => c.scope === "call").map((c) => c.term),
    );
    return v.learnedTerms().findLast((l) => {
      const words = tokenize(l.term).map((t) => t.folded);
      return corrected.has(l.term) && folded.every((w) => words.includes(w));
    });
  }

  /** Forget a learned term: out of the call and out of the file it went into. */
  private forget(call: string, l: LearnedTerm, button: HTMLButtonElement): void {
    // One request: a second press while it runs would only find the term gone.
    if (button.disabled) return;
    button.disabled = true;
    void this.t
      .request<{ warnings?: string[] }>("POST", `/calls/${call}/fix/forget`, { learned: l.id })
      .then((r) => {
        if (r.status >= 400) {
          button.disabled = false;
          toast(message(r.body, `${l.term} could not be forgotten`), "error");
          return;
        }
        this.closePopover();
        // The call forgot it, but a vocabulary file that could not be changed still holds it.
        if ((r.body?.warnings ?? []).length > 0) {
          toast(
            `Forgot ${l.term} in this call. The vocabulary file could not be changed, so later calls still know it.`,
            "error",
          );
          return;
        }
        toast(`Forgot ${l.term}. Its lines read as heard again.`, "info");
      })
      .catch((err: Error) => {
        button.disabled = false;
        toast(err.message, "error");
      });
  }

  /** What a fix did, in one quiet line, with Undo. */
  private fixed(call: string, a: FixAnswer): void {
    const pairs = a.pairs ?? [];
    const reverted = a.reverted ?? [];
    const said: string[] = [];
    if (reverted.length > 0) {
      said.push(
        `${reverted.map((p) => `${p.heard} no longer reads as ${p.term}`).join(", ")} in this call`,
      );
    }
    if (pairs.length === 0) {
      toast(
        said.length > 0
          ? `${said.join("; ")}.`
          : "No word changed. Punctuation, and the capital that starts a sentence, stay as heard.",
        "info",
      );
      return;
    }
    const renamed = pairs.filter((p) => p.renamed);
    const learned = pairs.filter((p) => p.learned && !p.renamed);
    const reworded = pairs.filter((p) => !p.learned);
    for (const p of renamed) {
      said.push(
        `Renamed ${p.renamed} to ${p.term}: ${p.lines} ${p.lines === 1 ? "line" : "lines"}`,
      );
    }
    if (learned.length > 0) {
      const lines = learned.reduce((n, p) => n + p.lines, 0);
      said.push(
        `Learned ${learned.map((p) => p.learnedTerm ?? p.term).join(", ")}: ${lines} ${lines === 1 ? "line" : "lines"} fixed`,
      );
    }
    if (reworded.length > 0) {
      said.push(`${reworded.map((p) => `${p.heard} -> ${p.term}`).join(", ")} fixed on this line`);
    }
    const noted = pairs.some((p) => p.noted) ? " Added to Notes." : "";
    toast(`${said.join("; ")}.${noted}`, "info", {
      label: "Undo",
      run: () =>
        void this.t
          .request("POST", `/calls/${call}/fix/undo`, a.undo ?? {})
          .then((r) =>
            toast(
              r.status >= 400 ? message(r.body, "the fix could not be undone") : "Fix undone.",
              r.status >= 400 ? "error" : "info",
            ),
          ),
    });
  }
}
