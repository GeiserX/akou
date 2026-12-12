/**
 * The cloud engine's row on the Settings page in words (`cloud-card.ts` draws it): the standing
 * and where the audio goes, from what `GET /cloud` answers. No DOM here, so tests read it as is.
 */

import type { CloudStatus } from "../main/asr/cloud.ts";

/** The standing as one line, in the page's words. */
export function cloudStanding(s: CloudStatus): { line: string; ok: boolean } {
  if (s.route === "codex" && s.codex) {
    if (!s.codex.installed) return { line: "Codex is not installed on this computer.", ok: false };
    if (!s.codex.signed_in)
      return {
        line: s.codex.error ?? "Codex is not signed in: run codex login in a terminal.",
        ok: false,
      };
    const plan = s.codex.account === "chatgpt" ? " with a ChatGPT plan" : "";
    return { line: `Signed in to Codex${plan}.`, ok: true };
  }
  if (s.refusal) return { line: s.refusal, ok: false };
  return { line: `Ready: the audio goes to ${s.sends_to}.`, ok: true };
}

/** Where the audio goes, as the row's help says it. */
export function sendsLine(s: CloudStatus | null): string {
  const to = s?.sends_to || "the cloud service";
  return `A job or a dictation that uses the cloud sends its audio to ${to}. Nothing is sent unless one names it.`;
}
