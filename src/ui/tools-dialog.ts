/**
 * Quiet "Useful tools" dialog opened from the Settings footer: tools that help an akou user, a
 * short Support line with direct sponsorship only, and the affiliate note as a small muted
 * caption at the bottom. Uses plain DOM nodes (no innerHTML) and opens external URLs with
 * noopener/noreferrer.
 */

import { closable, closeX, h, openModal } from "./dom.ts";

type OpenExternal = (url: string) => Promise<boolean> | boolean;

function extLink(label: string, href: string, openExternal?: OpenExternal): HTMLAnchorElement {
  return h(
    "a",
    {
      class: "tools-link",
      attrs: { href, target: "_blank", rel: "noopener noreferrer" },
      ...(openExternal
        ? {
            on: {
              click: (e: MouseEvent) => {
                e.preventDefault();
                void Promise.resolve(openExternal(href)).catch(() => {});
              },
            },
          }
        : {}),
    },
    label,
  );
}

/** Opens the Useful tools dialog as a modal; cleans up on close. */
export function openToolsDialog(openExternal?: OpenExternal): void {
  const existing = document.getElementById("tools-dialog");
  if (existing instanceof HTMLDialogElement) {
    openModal(existing);
    return;
  }

  const closeBtn = h("button", { type: "button", id: "tools-close" }, "Close");
  const dialog = h(
    "dialog",
    {
      id: "tools-dialog",
      class: "tools-dialog",
      attrs: { "aria-labelledby": "tools-title" },
    },
    h("div", { class: "dialog-head" }, h("h2", { id: "tools-title" }, "Useful tools"), closeX()),
    h(
      "p",
      { class: "tools-intro" },
      "If you transcribe long recordings or drive akou from the keyboard, these pair well with it:",
    ),
    h(
      "ul",
      { class: "tools-list" },
      h(
        "li",
        {},
        extLink("Vast.ai", "https://cloud.vast.ai/?ref_id=452772", openExternal),
        ": NVIDIA GPUs by the hour, to run akou's server image with the accurate best preset over a backlog of long recordings.",
      ),
      h(
        "li",
        {},
        extLink("Raycast", "https://raycast.com/?via=sergio-fernandez", openExternal),
        ": a launcher whose script commands run the akou command line from the keyboard. 10% off Raycast Pro.",
      ),
    ),
    h("h3", { class: "tools-sub" }, "Support"),
    h(
      "p",
      { class: "tools-copy" },
      "You can back akou directly on ",
      extLink("GitHub Sponsors", "https://github.com/sponsors/geiserx", openExternal),
      " or ",
      extLink("Buy Me a Coffee", "https://www.buymeacoffee.com/geiser", openExternal),
      ".",
    ),
    h(
      "p",
      { class: "tools-note" },
      "Some links above may be affiliate links: if you use them, the author may earn a small commission at no extra cost to you.",
    ),
    h("div", { class: "bar" }, closeBtn),
  );

  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  closable(dialog);
  document.body.append(dialog);
  openModal(dialog);
}
