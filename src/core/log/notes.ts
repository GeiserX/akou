/** A note as text, the same in the export, in a copy from the window and in what a model reads. */

import { formatWall } from "./clock.ts";
import type { NoteView } from "./fold.ts";

/** A note's text as it is written out for a person or a model: a ticked action reads `[x] `. */
export function noteText(n: NoteView): string {
  return n.done ? n.text.replace(/^\[ ?\]/, "[x]") : n.text;
}

/** A note as one list item, with its time and, when it is not the user's own, who wrote it. */
export function noteLine(n: NoteView, tz: string): string {
  const who =
    n.from === "fix"
      ? " _(from a fix)_"
      : n.author === "agent"
        ? ` _(agent: ${n.client ?? n.by.slice(6)})_`
        : "";
  // A note of several lines stays one list item: its next lines are indented under it.
  return `- ${formatWall(n.w, tz)} ${noteText(n).replace(/\n/g, "\n  ")}${who}`;
}
