/**
 * The cloud engine's row on the Settings page (src/ui/cloud-words.ts): the standing and where the
 * audio goes, in words, from what `GET /v1/cloud` answers.
 */

import { describe, expect, test } from "bun:test";
import type { CloudStatus } from "../src/main/asr/cloud.ts";
import { cloudStanding, sendsLine } from "../src/ui/cloud-words.ts";

const codex = (c: CloudStatus["codex"], refusal: string | null = null): CloudStatus => ({
  route: "codex",
  refusal,
  sends_to: "OpenAI",
  codex: c,
});

describe("the cloud row's words", () => {
  test("the Codex route says whether Codex is installed and signed in", () => {
    expect(
      cloudStanding(codex({ installed: true, signed_in: true, account: "chatgpt", error: null })),
    ).toEqual({ line: "Signed in to Codex with a ChatGPT plan.", ok: true });
    expect(
      cloudStanding(codex({ installed: true, signed_in: false, account: null, error: null })),
    ).toEqual({ line: "Codex is not signed in: run codex login in a terminal.", ok: false });
    expect(
      cloudStanding(codex({ installed: false, signed_in: false, account: null, error: null })),
    ).toMatchObject({ ok: false, line: "Codex is not installed on this computer." });
    // Codex answered something else: its own words.
    expect(
      cloudStanding(
        codex({
          installed: true,
          signed_in: false,
          account: null,
          error: "Codex stopped (exit 2)",
        }),
      ),
    ).toEqual({ line: "Codex stopped (exit 2)", ok: false });
  });

  test("the API route says the refusal, or where the audio goes", () => {
    const api: CloudStatus = {
      route: "api",
      refusal: null,
      sends_to: "audio.example",
      codex: null,
    };
    expect(cloudStanding(api)).toEqual({
      line: "Ready: the audio goes to audio.example.",
      ok: true,
    });
    expect(cloudStanding({ ...api, refusal: "asr.cloud.url is empty" })).toEqual({
      line: "asr.cloud.url is empty",
      ok: false,
    });
  });

  test("the help names who gets the audio, and that nothing goes unless a job or a dictation names it", () => {
    expect(sendsLine(codex(null))).toContain("sends its audio to OpenAI");
    expect(sendsLine(null)).toContain("the cloud service");
    expect(sendsLine(null)).toContain("Nothing is sent unless one names it");
  });
});
