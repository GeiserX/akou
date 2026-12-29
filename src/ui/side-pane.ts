/**
 * The side pane's text size and width (WINDOW section 6). Both are kept across visits, as the
 * transcript's font is, and apart from it: `+` and `-` stay the transcript's keys. Everything in the
 * pane is sized in `em` from `--side-size` (theme.css), so one number scales it all.
 */

import { byId } from "./dom.ts";

const SIZE_KEY = "akou.side.size";
export const SIDE_SIZE = { min: 12, max: 22, default: 15 } as const;

const WIDTH_KEY = "akou.side.width";
/**
 * The narrowest pane, and the room a wider pane always leaves the transcript, in rem: what the
 * composer row over the transcript needs before its controls run into the sidebar.
 */
const MIN_REM = 16;
const TRANSCRIPT_REM = 44;
/** In a window too small for that, the default pane gives way down to its narrowest for this much. */
const SMALL_REM = 24;
/** One press of an arrow key on the edge, in px. */
const STEP = 16;

/** A saved number, or null when there is none or it is out of `min` to `max`. */
function saved(key: string, min: number, max: number): number | null {
  const n = Number(localStorage.getItem(key) ?? Number.NaN);
  return n >= min && n <= max ? n : null;
}

/** The widths the pane may take in a window. The default gives way too, but never under `MIN_REM`. */
export function sideLimits(o: { window: number; sidebar: number; rem: number; default: number }): {
  min: number;
  max: number;
} {
  const min = MIN_REM * o.rem;
  const room = (transcript: number) => Math.floor(o.window - o.sidebar - transcript * o.rem);
  const small = Math.max(min, Math.min(o.default, room(SMALL_REM)));
  return { min, max: Math.max(small, room(TRANSCRIPT_REM)) };
}

export class SidePane {
  private size: number = SIDE_SIZE.default;
  /** The width the user chose; null for the default. A smaller window narrows only what is drawn. */
  private width: number | null = null;
  private readonly edge = byId("side-edge");
  private readonly smaller = byId<HTMLButtonElement>("side-smaller");
  private readonly larger = byId<HTMLButtonElement>("side-larger");

  /** `changed` runs after the text took a new size; the notepad sees a new width by itself. */
  constructor(private readonly changed: () => void) {
    this.setSize(saved(SIZE_KEY, SIDE_SIZE.min, SIDE_SIZE.max) ?? SIDE_SIZE.default, false);
    this.smaller.addEventListener("click", () => this.setSize(this.size - 1));
    this.larger.addEventListener("click", () => this.setSize(this.size + 1));

    this.width = saved(WIDTH_KEY, 1, 10_000);
    this.draw();
    addEventListener("resize", () => this.draw());
    this.edge.addEventListener("dblclick", () => this.setWidth(null));
    this.edge.addEventListener("keydown", (e) => this.onKey(e));
    this.edge.addEventListener("pointerdown", (e) => this.drag(e));
  }

  private setSize(px: number, keep = true): void {
    const { min, max } = SIDE_SIZE;
    this.size = Math.max(min, Math.min(max, px));
    document.documentElement.style.setProperty("--side-size", `${this.size}px`);
    // aria-disabled, not disabled: the button at its limit keeps the keyboard's focus.
    this.smaller.setAttribute("aria-disabled", String(this.size === min));
    this.larger.setAttribute("aria-disabled", String(this.size === max));
    this.changed();
    // Last, so a storage that refuses the write never leaves the pane half drawn.
    if (keep) localStorage.setItem(SIZE_KEY, String(this.size));
  }

  /** The pane's default width and limits in this window. The defaults are theme.css's own. */
  private limits(): { min: number; max: number; default: number } {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const narrow = matchMedia("(max-width: 1247px)").matches;
    const dflt = (narrow ? 18 : 21.25) * rem;
    const sidebar = (narrow ? 10 : 13.75) * rem;
    const l = sideLimits({ window: innerWidth, sidebar, rem, default: dflt });
    return { ...l, default: Math.min(dflt, l.max) };
  }

  private setWidth(px: number | null): void {
    const l = this.limits();
    this.width = px === null ? null : Math.round(Math.max(l.min, Math.min(l.max, px)));
    this.draw();
    if (this.width === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(this.width));
  }

  /** The width on screen: the user's, held inside this window's limits. */
  private shown(): number {
    const l = this.limits();
    return this.width === null ? l.default : Math.max(l.min, Math.min(l.max, this.width));
  }

  private draw(): void {
    const l = this.limits();
    const root = document.documentElement.style;
    // Only a width the user chose: theme.css's own default follows a resize in the same frame.
    if (this.width === null) root.removeProperty("--side-width");
    else root.setProperty("--side-width", `${this.shown()}px`);
    this.edge.setAttribute("aria-valuemin", String(l.min));
    this.edge.setAttribute("aria-valuemax", String(l.max));
    this.edge.setAttribute("aria-valuenow", String(this.shown()));
  }

  /** The arrows move the edge the way they point, so left widens the pane. */
  private onKey(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const l = this.limits();
    const to: Record<string, number | null> = {
      ArrowLeft: this.shown() + STEP,
      ArrowRight: this.shown() - STEP,
      Home: l.min,
      End: l.max,
      Enter: null,
    };
    if (!(e.key in to)) return;
    e.preventDefault();
    this.setWidth(to[e.key] ?? null);
  }

  private drag(e: PointerEvent): void {
    if (e.button !== 0) return;
    const from = e.clientX;
    const start = this.shown();
    const edge = this.edge;
    edge.setPointerCapture(e.pointerId);
    document.body.classList.add("side-dragging");
    let moved = false;
    const move = (m: PointerEvent) => {
      // A press that never moves sideways sets nothing: it may start a double click, and in a small
      // window it would replace the wider width the user chose.
      moved ||= m.clientX !== from;
      if (moved) this.setWidth(start + from - m.clientX);
    };
    const end = () => {
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("lostpointercapture", end);
      document.body.classList.remove("side-dragging");
    };
    edge.addEventListener("pointermove", move);
    // Released, cancelled or taken away: the capture ends in each case.
    edge.addEventListener("lostpointercapture", end);
  }
}
