/**
 * The draft box's window, made at the first draft (docs/ux/DICTATION.md DC-S1): most dictations
 * never open the box, and its page is a web view of its own, held in memory from then on.
 *
 * A message sent to a page that is still loading is lost, so what is sent before the page says it
 * is `ready` waits here and goes in order, and the window shows once the page has the text: shown
 * earlier it would be blank, and the page would miss that it has the keyboard. A window that cannot
 * open, or whose page never answers, never throws into the dictation: its text is in the log
 * already, and `failed` tells the user where it is.
 */

import type { DraftOpen } from "../../ui/dictation-protocol.ts";
import type { Chip } from "../../ui/pill-protocol.ts";
import type { DraftWindow } from "../dictation/draft.ts";
import type { DraftNativeWindow, DraftSend } from "./shell.ts";

/** How long the page has to load before the box counts as one that did not open. */
export const DRAFT_READY_MS = 15_000;

export interface LazyDraftOptions {
  /** Makes the native window, hidden; `onReady` runs once its page takes messages. */
  make(onReady: () => void): { window: DraftNativeWindow; send: DraftSend };
  /** The user or the OS closed the window. */
  closed(): void;
  /** The window did not open, or its page did not load; it is closed already. */
  failed(why: string): void;
  readyMs?: number;
}

export class LazyDraftWindow implements DraftWindow {
  private made: { window: DraftNativeWindow; send: DraftSend } | null = null;
  private ready = false;
  private over = false;
  private early: ((s: DraftSend) => void)[] = [];
  /** What the window should do once the page is ready: the last thing asked of it. */
  private want: "show" | "showInactive" | "hide" = "hide";
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly o: LazyDraftOptions) {}

  open(d: DraftOpen): void {
    this.make();
    this.send((s) => s.open(d));
    this.see(d.focus ? "show" : "showInactive");
  }

  chip(c: Chip): void {
    this.send((s) => s.chip(c));
  }

  append(text: string): void {
    this.send((s) => s.append(text));
  }

  showInactive(): void {
    this.see("showInactive");
  }

  hide(): void {
    this.see("hide");
  }

  close(): void {
    if (this.over) return;
    this.end();
    this.made?.window.close();
  }

  private make(): void {
    if (this.made || this.over) return;
    try {
      this.made = this.o.make(() => this.onReady());
    } catch (err) {
      this.fail((err as Error).message);
      return;
    }
    this.made.window.onClose(() => {
      if (this.over) return;
      this.end();
      this.o.closed();
    });
    // clock: a deadline on a real page's load.
    this.timer = setTimeout(
      () => this.fail("its page did not load"),
      this.o.readyMs ?? DRAFT_READY_MS,
    );
  }

  private onReady(): void {
    if (this.ready || this.over || !this.made) return;
    this.ready = true;
    if (this.timer) clearTimeout(this.timer);
    for (const fn of this.early.splice(0)) fn(this.made.send);
    if (this.want !== "hide") this.made.window[this.want]();
  }

  private send(fn: (s: DraftSend) => void): void {
    if (this.over || !this.made) return;
    if (this.ready) fn(this.made.send);
    else this.early.push(fn);
  }

  private see(how: "show" | "showInactive" | "hide"): void {
    if (this.over || !this.made) return;
    this.want = how;
    if (this.ready) this.made.window[how]();
  }

  private fail(why: string): void {
    if (this.over) return;
    this.close();
    this.o.failed(why);
  }

  private end(): void {
    this.over = true;
    this.early = [];
    if (this.timer) clearTimeout(this.timer);
  }
}
