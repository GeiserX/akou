/**
 * The cloud engine's row on the Settings page (Speech engines, Cloud transcription), above its
 * settings:
 *
 * - Where the audio goes, said plainly: OpenAI on the Codex route, the URL's host on the API route.
 * - The standing from `GET /cloud`: on the Codex route, whether Codex is installed and signed in
 *   on this computer (asked of Codex itself, with no audio sent); else why a job or a dictation
 *   naming the cloud is refused now.
 * - The Test button: `POST /cloud/test` sends one second of quiet as a job would, and its one line
 *   is shown as it came (`works: answered in 2.4 s`, or the refusal; never the key).
 *
 * The page never talks to the cloud itself: both requests go to this akou, which alone holds the
 * key and the Codex sign-in.
 */

import type { CloudStatus, CloudTest } from "../main/asr/cloud.ts";
import { cloudStanding, sendsLine } from "./cloud-words.ts";
import { h, replace } from "./dom.ts";
import { message } from "./notepad.ts";
import type { Transport } from "./protocol.ts";
import { row } from "./rows.ts";

/**
 * The row: the standing, read when it is drawn and again after each Test, and the Test button.
 * `refresh` reads the standing again and clears the last Test's line, for a page that saved one
 * of the cloud settings.
 */
export function cloudRow(
  t: Transport,
  /** Text from akou in the page's words: a setting it names by its key gets its label. */
  words: (text: string) => string = (x) => x,
): { row: HTMLElement; refresh: () => Promise<void> } {
  const help = h("div", { class: "pg-help", id: "settings-cloud-sends" }, sendsLine(null));
  const standing = h("p", {
    id: "settings-cloud-standing",
    class: "pg-help",
    attrs: { role: "status" },
  });
  const result = h("output", {
    id: "settings-cloud-result",
    class: "pg-help",
    attrs: { role: "status" },
  });
  // Only the newest read of the standing draws, and only a Test begun under the settings now: a
  // slow answer from before a save never covers a newer one.
  let reads = 0;
  let saves = 0;
  const refresh = async () => {
    const mine = ++reads;
    replace(standing, "Checking...");
    standing.className = "pg-help";
    const r = await t.request<CloudStatus>("GET", "/cloud").catch((err: Error) => err);
    if (mine !== reads) return;
    if (r instanceof Error) {
      standing.className = "issue";
      replace(standing, `the cloud's standing could not be read: ${r.message}`);
      return;
    }
    if (r.status !== 200 || !r.body) {
      standing.className = "issue";
      replace(
        standing,
        message(r.body, `the cloud's standing could not be read (HTTP ${r.status})`),
      );
      return;
    }
    const s = cloudStanding(r.body);
    standing.className = s.ok ? "pg-help" : "issue";
    replace(standing, words(s.line));
    replace(help, sendsLine(r.body));
  };
  const test = h(
    "button",
    {
      type: "button",
      id: "settings-cloud-test",
      class: "pg-btn",
      on: {
        click: async () => {
          test.disabled = true;
          result.className = "pg-help";
          replace(result, "Sending one second of quiet...");
          const under = saves;
          try {
            const r = await t.request<CloudTest>("POST", "/cloud/test");
            if (under !== saves) return;
            const ok = r.status === 200 && r.body?.ok === true;
            result.className = ok ? "pg-help" : "issue";
            replace(
              result,
              words(
                r.status === 200 && typeof r.body?.summary === "string"
                  ? r.body.summary
                  : message(r.body, `the test could not run (HTTP ${r.status})`),
              ),
            );
            void refresh();
          } catch (err) {
            if (under !== saves) return;
            result.className = "issue";
            replace(result, `the test could not run: ${(err as Error).message}`);
          } finally {
            test.disabled = false;
          }
        },
      },
    },
    "Test",
  );
  const out = row({ label: "Cloud engine", id: "settings-cloud" }, test);
  // The help, the standing and the Test's line, under the label.
  out.querySelector(".pg-lbl")?.append(help, standing, result);
  void refresh();
  return {
    row: out,
    // A saved cloud setting makes the last Test's line stale.
    refresh: () => {
      saves++;
      result.className = "pg-help";
      replace(result, "");
      return refresh();
    },
  };
}
