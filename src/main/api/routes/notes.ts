/**
 * Speakers, the notepad, agent memory and the memo (docs/DESIGN.md sections 5.1, 5.4, 5.5 and
 * 6.2). Every write is an event through the call's one writer; agent-authored notes and names carry
 * `by: agent:<client>` (TRAPS "Agent-authored notes indistinguishable from the user's"). A write on
 * a finished call reopens its log for the one event; `last` is refused on writes. Notepad lines
 * are built by `notes/notepad.ts`: an edit is `rev + 1`, a delete a `note.del`, a tick a `note.done`.
 */

import type { EventDraft } from "../../../core/log/events.ts";
import type { CallView } from "../../../core/log/fold.ts";
import {
  NoteError,
  noteDeleteDraft,
  noteDoneDraft,
  noteDraft,
  noteEditDraft,
} from "../../notes/notepad.ts";
import { memoDraft } from "../../query/memo.ts";
import { VoicesError } from "../../voices/store.ts";
import type { Access } from "../access.ts";
import { errorsOf, type RouteErrors } from "../errors.ts";
import { HttpError, json, type RouteDoc, type Router } from "../http.ts";
import type { ApiApp } from "../server.ts";
import {
  CALL_ID,
  CALL_REF_ERRORS,
  callId,
  callOf,
  LIVE_REF_ERRORS,
  nextItemId,
  WRITE_ERRORS,
} from "./common.ts";

const SPEAKER = /^(you|[cs]\d{1,4})$/;
const MAX_TEXT = 4000;

function checkSpeaker(spk: string): void {
  if (!SPEAKER.test(spk)) {
    throw new HttpError(400, "bad_speaker", `"${spk}" is not a speaker id (you, c2, ...)`);
  }
}

/** A notepad draft, with its refusals as HTTP errors. */
function notes(build: () => EventDraft): EventDraft {
  try {
    return build();
  } catch (err) {
    if (err instanceof NoteError) {
      const status = { not_found: 404, not_action: 409, bad_field: 400 }[err.code];
      throw new HttpError(status, err.code, err.message);
    }
    throw err;
  }
}

function checkText(text: string, what = "text"): string {
  const t = text.trim();
  if (t === "") throw new HttpError(400, "bad_field", `${what} is empty`);
  if (t.length > MAX_TEXT)
    throw new HttpError(400, "bad_field", `${what} is over ${MAX_TEXT} characters`);
  return t;
}

/** What a write of this file refuses: resolving the call (`last` refused), its log, and `own`. */
function writes(own: RouteErrors): RouteErrors {
  return errorsOf(LIVE_REF_ERRORS, WRITE_ERRORS, own);
}

/** A route of this file: app mode, on one call; admin unless it names its `access`. */
function doc(d: Omit<RouteDoc, "access" | "modes"> & { access?: Access }): RouteDoc {
  return { access: "admin", modes: ["app"], ...d, params: { id: CALL_ID, ...d.params } };
}

export function notesRoutes(r: Router<ApiApp>): void {
  r.add(
    "POST",
    "/calls/:id/speakers",
    doc({
      id: "speakers.name",
      doc: "Name a speaker of the call: `spk` is the speaker id (`you`, `c2`), `name` the name to show.",
      body: { spk: "string", name: "string" },
      ok: 200,
      errors: writes({ 400: ["bad_field", "bad_speaker"] }),
    }),
    async (c) => {
      const b = await c.body<{ spk: string; name: string }>();
      checkSpeaker(b.spk);
      const name = checkText(b.name, "name");
      if (name.length > 100) throw new HttpError(400, "bad_field", "name is over 100 characters");
      const id = callId(c);
      const e = await c.app.write(id, { type: "speaker.name", spk: b.spk, name, by: c.by });
      return json(200, { ok: true, call: id, spk: b.spk, name, seq: e.seq });
    },
  );

  r.add(
    "POST",
    "/calls/:id/speakers/unname",
    doc({
      id: "speakers.unname",
      doc: "Take the typed name off a speaker (after a merge, off the whole group): it shows its own label again, akou does not offer that name for it again in this call, and the voice learned from it here is forgotten. When that voice cannot be removed, the name stays and the clear can be tried again.",
      body: { spk: "string" },
      ok: 200,
      errors: writes({
        400: ["bad_speaker"],
        409: ["not_named", "speaker_changed", "voices_file_invalid"],
        500: ["voices_not_saved"],
      }),
    }),
    async (c) => {
      const b = await c.body<{ spk: string }>();
      checkSpeaker(b.spk);
      const id = callId(c);
      // The group's root holds the voiceprint, so the event names it.
      const named = (call: { view: CallView }): string => {
        const spk = call.view.resolveSpeaker(b.spk);
        const me = call.view.roster().find((s) => s.spk === spk);
        if (!me?.name || me.byVoice)
          throw new HttpError(409, "not_named", `${b.spk} has no typed name to clear`);
        return spk;
      };
      // The voiceprint first: when it cannot be removed the name stays, and the user can try again.
      // Cleared anyway, the wrong person would be named by that voice in every later call.
      const spk = named(await callOf(c));
      try {
        await c.app.voiceHost?.()?.forgetLabel(id, spk);
      } catch (err) {
        if (err instanceof VoicesError)
          throw new HttpError(409, "voices_file_invalid", err.message);
        throw new HttpError(
          500,
          "voices_not_saved",
          "the name was not cleared: the voice it taught could not be taken out of voices.yaml; try again",
        );
      }
      const e = await c.app.write(id, (call) => {
        // A merge or a split while the voice was taken out: the group is another one now, and its
        // voiceprint is still there.
        if (named(call) !== spk)
          throw new HttpError(
            409,
            "speaker_changed",
            `${b.spk} was merged or split while its name was being cleared; nothing was cleared, try again`,
          );
        return { type: "speaker.unname", spk, by: c.by };
      });
      return json(200, { ok: true, call: id, spk: b.spk, seq: e.seq });
    },
  );

  r.add(
    "POST",
    "/calls/:id/speakers/merge",
    doc({
      id: "speakers.merge",
      doc: "Merge speaker `from` into speaker `into`: one person the diarizer split in two.",
      body: { from: "string", into: "string" },
      ok: 200,
      errors: writes({ 400: ["bad_field", "bad_speaker"] }),
    }),
    async (c) => {
      const b = await c.body<{ from: string; into: string }>();
      checkSpeaker(b.from);
      checkSpeaker(b.into);
      if (b.from === b.into)
        throw new HttpError(400, "bad_field", "a speaker cannot merge into itself");
      const id = callId(c);
      const e = await c.app.write(id, { type: "speaker.merge", from: b.from, into: b.into });
      return json(200, { ok: true, call: id, from: b.from, into: b.into, seq: e.seq });
    },
  );

  r.add(
    "POST",
    "/calls/:id/speakers/unmerge",
    doc({
      id: "speakers.unmerge",
      doc: "Undo a merge: speaker `spk` is its own speaker again.",
      body: { spk: "string", "into?": "string" },
      ok: 200,
      errors: writes({ 400: ["bad_speaker"], 409: ["not_merged"] }),
    }),
    async (c) => {
      const b = await c.body<{ spk: string; into?: string }>();
      checkSpeaker(b.spk);
      const id = callId(c);
      const e = await c.app.write(id, (call) => {
        // The merge of `spk` itself: in a chain, the group's root is not what it was merged into.
        const into = call.view.mergedDirectly(b.spk);
        const other =
          b.into !== undefined &&
          call.view.resolveSpeaker(b.into) !== call.view.resolveSpeaker(b.spk);
        if (!into || other)
          throw new HttpError(409, "not_merged", `${b.spk} is not merged into anyone`);
        return { type: "speaker.unmerge", from: b.spk, into };
      });
      return json(200, { ok: true, call: id, unmerge: e });
    },
  );

  r.add(
    "GET",
    "/calls/:id/notes",
    doc({
      id: "notes.list",
      access: "read",
      doc: "The call's notepad lines, each with its time and author.",
      ok: 200,
      errors: CALL_REF_ERRORS,
    }),
    async (c) => {
      const call = await callOf(c);
      return json(200, { call: call.id, notes: call.view.notes() });
    },
  );

  r.add(
    "POST",
    "/calls/:id/notes",
    doc({
      id: "notes.add",
      doc: "Add a line to the call's notepad, marked with its author. `w` is when the line was begun, or sent if it sat untouched over a minute (epoch ms), and `afterSeq` the last transcript position seen then.",
      body: { text: "string", "w?": "integer", "afterSeq?": "integer" },
      ok: 201,
      errors: writes({ 400: ["bad_field"] }),
    }),
    async (c) => {
      const b = await c.body<{ text: string; w?: number; afterSeq?: number }>();
      const now = c.app.now();
      // The window sends the time the note was begun (its first keystroke, or the keystroke or
      // Enter after an idle pause) and the last line visible then: never in the future, and at
      // most a day back.
      if (b.w !== undefined && (b.w > now + 1000 || b.w < now - 24 * 3_600_000)) {
        throw new HttpError(400, "bad_field", "w must be the time the line was begun, before now");
      }
      if (b.afterSeq !== undefined && b.afterSeq < 0) {
        throw new HttpError(400, "bad_field", "afterSeq must be a log position");
      }
      const id = callId(c);
      const e = await c.app.write(id, (call) =>
        notes(() =>
          noteDraft(call.view, {
            text: b.text,
            by: c.by,
            now,
            w: b.w === undefined ? undefined : Math.min(b.w, now),
            afterSeq: b.afterSeq,
          }),
        ),
      );
      return json(201, { ok: true, call: id, note: e });
    },
  );

  r.add(
    "PATCH",
    "/calls/:id/notes/:nid",
    doc({
      id: "notes.edit",
      doc: "Replace the text of one notepad line. The old text stays in the log.",
      params: { nid: "The note id (`n0012`)." },
      body: { text: "string" },
      ok: 200,
      errors: writes({ 400: ["bad_field"], 404: ["not_found"] }),
    }),
    async (c) => {
      const b = await c.body<{ text: string }>();
      const id = callId(c);
      const e = await c.app.write(id, (call) =>
        notes(() => noteEditDraft(call.view, c.params.nid as string, b.text, c.by)),
      );
      return json(200, { ok: true, call: id, note: e });
    },
  );

  r.add(
    "DELETE",
    "/calls/:id/notes/:nid",
    doc({
      id: "notes.delete",
      doc: "Delete one notepad line. The log keeps it, with the delete after it.",
      params: { nid: "The note id (`n0012`)." },
      body: {},
      ok: 200,
      errors: writes({ 404: ["not_found"] }),
    }),
    async (c) => {
      await c.body();
      const id = callId(c);
      const e = await c.app.write(id, (call) =>
        notes(() => noteDeleteDraft(call.view, c.params.nid as string, c.by)),
      );
      return json(200, { ok: true, call: id, deleted: e });
    },
  );

  r.add(
    "PUT",
    "/calls/:id/notes/:nid/done",
    doc({
      id: "notes.done",
      doc: "Tick an action of the notepad (`done: true`), or untick it. The note keeps its text and its author. Setting what it already is changes nothing and answers `changed: false`.",
      params: { nid: "The note id (`n0012`)." },
      body: { done: "boolean" },
      ok: 200,
      errors: writes({ 404: ["not_found"], 409: ["not_action"] }),
    }),
    async (c) => {
      const b = await c.body<{ done: boolean }>();
      const id = callId(c);
      const nid = c.params.nid as string;
      // Decided where the event is written: of two requests at once, the second finds it done.
      let changed = true;
      const same = new Error("the note is as asked");
      try {
        await c.app.write(id, ({ view }) => {
          const draft = notes(() => noteDoneDraft(view, nid, b.done, c.by));
          if (view.notes().find((n) => n.id === nid)?.done === b.done) throw same;
          return draft;
        });
      } catch (err) {
        if (err !== same) throw err;
        changed = false;
      }
      return json(200, { ok: true, call: id, id: nid, done: b.done, changed });
    },
  );

  r.add(
    "POST",
    "/calls/:id/remember",
    doc({
      id: "memory.remember",
      doc: "Keep a line of agent memory on the call, marked as the agent's.",
      body: { text: "string" },
      ok: 201,
      errors: writes({ 400: ["bad_field"] }),
    }),
    async (c) => {
      const b = await c.body<{ text: string }>();
      const text = checkText(b.text);
      const id = callId(c);
      const e = await c.app.write(id, (call) => ({
        type: "remember",
        id: nextItemId("r", call.view.lastSeq),
        rev: 1,
        text,
        by: c.by,
      }));
      return json(201, { ok: true, call: id, remember: e });
    },
  );

  r.add(
    "DELETE",
    "/calls/:id/remember/:rid",
    doc({
      id: "memory.forget",
      doc: "Forget one line of agent memory. The log keeps it, with the delete after it.",
      params: { rid: "The memory id (`r0012`)." },
      body: {},
      ok: 200,
      errors: writes({ 404: ["not_found"] }),
    }),
    async (c) => {
      await c.body();
      const id = callId(c);
      const e = await c.app.write(id, (call) => {
        const item = call.view.remembered().find((x) => x.id === c.params.rid);
        if (!item) throw new HttpError(404, "not_found", `no remembered line ${c.params.rid}`);
        return { type: "remember", id: item.id, rev: item.rev + 1, text: null, by: c.by };
      });
      return json(200, { ok: true, call: id, remember: e });
    },
  );

  r.add(
    "GET",
    "/calls/:id/memo",
    doc({
      id: "memo.get",
      access: "read",
      doc: "The call's running memo, the log position it covers, and the current cursor, so a reader can tell whether it is stale.",
      ok: 200,
      errors: CALL_REF_ERRORS,
    }),
    async (c) => {
      const call = await callOf(c);
      const m = call.view.memo;
      return json(200, {
        call: call.id,
        memo: m
          ? { body: m.body, rev: m.rev, coversSeq: m.coversSeq, by: m.by, model: m.model }
          : null,
        cursor: call.view.lastSeq,
      });
    },
  );

  r.add(
    "PUT",
    "/calls/:id/memo",
    doc({
      id: "memo.put",
      doc: "Write the call's running memo, covering the log up to `coversSeq`.",
      body: { text: "string", coversSeq: "integer" },
      ok: 200,
      errors: writes({ 400: ["bad_memo"] }),
    }),
    async (c) => {
      const b = await c.body<{ text: string; coversSeq: number }>();
      const id = callId(c);
      const e = await c.app.write(id, (call) => {
        const d = memoDraft(call.view, { text: b.text, coversSeq: b.coversSeq, by: c.by });
        if (!d.ok) throw new HttpError(400, "bad_memo", d.error);
        return d.draft;
      });
      return json(200, { ok: true, call: id, memo: e });
    },
  );
}
