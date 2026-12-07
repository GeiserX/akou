/**
 * Quiet "Support this project" dialog opened from the Settings footer.
 * Uses plain DOM nodes (no innerHTML), normal-size FTC/EU affiliate disclosure before any
 * affiliate links, and opens external URLs with noopener/noreferrer.
 */

import { closable, closeX, h, openModal } from "./dom.ts";

function extLink(label: string, href: string): HTMLAnchorElement {
  return h(
    "a",
    {
      class: "support-link",
      attrs: { href, target: "_blank", rel: "noopener noreferrer" },
    },
    label,
  );
}

/** Opens the Support this project dialog as a modal; cleans up on close. */
export function openSupportDialog(): void {
  const existing = document.getElementById("support-dialog");
  if (existing instanceof HTMLDialogElement) {
    openModal(existing);
    return;
  }

  const closeBtn = h("button", { type: "button", id: "support-close" }, "Close");
  const dialog = h(
    "dialog",
    {
      id: "support-dialog",
      class: "support-dialog",
      attrs: { "aria-labelledby": "support-title" },
    },
    h(
      "div",
      { class: "dialog-head" },
      h("h2", { id: "support-title" }, "Support this project"),
      closeX(),
    ),
    h(
      "p",
      { class: "support-intro" },
      "akou is free and open source, built and maintained by one developer.",
    ),
    h("h3", { class: "support-sub" }, "Hosting and GPU cloud"),
    h(
      "p",
      { class: "support-disclosure" },
      h("strong", {}, "Disclosure."),
      " The links below are affiliate links: if you sign up through them, the maintainer earns a commission at no extra cost to you.",
    ),
    h(
      "ul",
      { class: "support-list" },
      h(
        "li",
        {},
        extLink("Hostinger VPS", "https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB"),
        ": up to 20% off your first plan of 12 months or more (code ZETQINFOOMAB), for self-hosting akou in server mode.",
      ),
      h(
        "li",
        {},
        extLink("Railway", "https://railway.com?referralCode=QfZlHJ"),
        ": $20 of credit once you upgrade to a paid plan, for running managed services with no server to look after.",
      ),
      h(
        "li",
        {},
        extLink("Vast.ai", "https://cloud.vast.ai/?ref_id=452772"),
        ": GPU cloud by the hour for Whisper and AI transcription workloads.",
      ),
    ),
    h(
      "p",
      { class: "support-more" },
      "See all affiliate offers and ways to support GeiserX on ",
      extLink("geiserx.github.io/referrals", "https://geiserx.github.io/referrals/"),
      ".",
    ),
    h("h3", { class: "support-sub" }, "CashPilot"),
    h(
      "p",
      { class: "support-copy" },
      extLink("CashPilot", "https://github.com/GeiserX/CashPilot"),
      " is a self-hosted dashboard that runs passive-income apps on hardware you already have. What it earns depends on your country, ISP and hardware. Its sign-up links are referral links that also support these projects.",
    ),
    h("h3", { class: "support-sub" }, "Direct support"),
    h(
      "p",
      { class: "support-copy" },
      "You can also back the work directly on ",
      extLink("GitHub Sponsors", "https://github.com/sponsors/geiserx"),
      ", ",
      extLink("Patreon", "https://www.patreon.com/geiser"),
      " or ",
      extLink("Buy Me a Coffee", "https://www.buymeacoffee.com/geiser"),
      ".",
    ),
    h("div", { class: "bar" }, closeBtn),
  );

  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  closable(dialog);
  document.body.append(dialog);
  openModal(dialog);
}
