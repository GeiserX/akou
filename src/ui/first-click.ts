/**
 * A click that only brought akou forward (T4.48). akou's web views take the first click on a
 * window that is not key (`native.ts`), so a click meant to activate the window would also press
 * the button under it. A destructive control (Delete, Forget, Empty Trash) ignores that click:
 * the document did not have the focus when the pointer went down. A keyboard press or a
 * programmatic click (`detail` 0) always acts.
 */
let focusedAtPress = true;

if (typeof document !== "undefined")
  document.addEventListener(
    "pointerdown",
    () => {
      focusedAtPress = document.hasFocus();
    },
    true,
  );

/** True for a pointer click whose press came while akou's window did not have the focus. */
export function bringsForward(e: Event): boolean {
  return e instanceof MouseEvent && e.detail > 0 && !focusedAtPress;
}
