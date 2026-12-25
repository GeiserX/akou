/**
 * What a lost engine still owed, from another one: the GPU engine's child, whose streams go on with
 * the CPU engine (nemo-speech.ts), or the live engine's whole process, which is started again
 * (`LiveAsr`, with `AKOU_ENGINE_HOST=child`).
 *
 * - `Unwritten` is the app's copy of a channel's audio whose words it has not received yet.
 * - `Rejoin` tells the new engine's new words from the ones already written: a model that starts in
 *   the middle of speech writes its first words badly, so it starts a little before the last
 *   written word and says some of them again.
 */

import type { PcmChunk } from "../capture/ingest.ts";
import { ASR_RATE, type LiveToken } from "./engine.ts";
import { spacelessPieces, startsWord } from "./live-stream.ts";

/**
 * Audio decoded again before the point a stream recovers from, so the CPU engine starts warm. That
 * point is a little after the last closed word. With 2 s the engine could start in the middle of a
 * repeated word, and then it wrote none of the same words said next.
 */
export const CONTEXT_SECONDS = 3;
/**
 * How much earlier than the GPU engine the CPU engine may time the same word: a chunk, since the
 * GPU engine's time is that of its chunk, and this much for the engines themselves. It may be later
 * by half of that: the GPU engine is the late one. Over recorded calls the CPU engine timed a word
 * from about 0.9 s earlier to 0.2 s later, with chunks of 560 and of 1120 ms.
 */
const SAME_WORD_SECONDS = 0.44;
const sameWordSeconds = (tierMs: number) => tierMs / 1000 + SAME_WORD_SECONDS;
/** A word this long after the last closed one is a new word, not that one heard differently. */
const LATER_WORD_SECONDS = 0.3;
/** A word this close to where a second decode starts may be cut there. */
const EDGE_SECONDS = 0.5;

interface Word {
  tokens: LiveToken[];
  t: number;
  key: string;
}

/**
 * Tokens as words: a leading space starts one, and so does each letter of a script written without
 * spaces, also inside a token, since the two engines cut such text into tokens differently. The CPU
 * engine also writes tokens of a space alone, which belong to the word after them. The key leaves
 * accents out: an engine can write "sì" for "sí".
 */
function words(tokens: readonly LiveToken[]): Word[] {
  const out: Word[] = [];
  const pieces = tokens.flatMap((t) => spacelessPieces(t.text).map((text) => ({ ...t, text })));
  for (const t of pieces) {
    const last = out.at(-1);
    const blank = last?.tokens.every((k) => k.text.trim() === "");
    if (last && (blank || !startsWord(t.text))) last.tokens.push(t);
    else out.push({ tokens: [t], t: t.t, key: "" });
    if (last && blank) last.t = t.t;
  }
  for (const w of out) {
    w.key = w.tokens
      .map((t) => t.text)
      .join("")
      .normalize("NFD")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }
  return out;
}

/**
 * The tokens of a second decode that come after the words already closed. The second decode started
 * before those words' end, for context, so it holds some of them again, and it must have got past
 * the last one. The closed words are matched against the start of the second decode, as an edit
 * distance, and the best match says where the new words begin. So as many repeats of a word go as
 * were closed, and one said again stays. The two engines time a word up to a chunk apart: the same
 * word further apart than that was said twice. Times also break a tie, and say which
 * word is too late to be a closed one heard differently. A closed word before `edge` may have been
 * cut by the start of the second decode, which can miss it. `anyEngine`: the closed words may be the
 * CPU engine's and the second decode the GPU engine's, so a word may be as much later as earlier.
 */
export function afterClosed(
  closed: readonly LiveToken[],
  again: readonly LiveToken[],
  edge: number,
  tierMs = 560,
  anyEngine = false,
): LiveToken[] {
  const near = sameWordSeconds(tierMs);
  const later = anyEngine ? near : near / 2;
  const had = words(closed).filter((w) => w.key !== "");
  const got = words(again);
  const last = had.at(-1);
  if (!last) return [...again];
  const late = (w: Word) => (w.t > last.t + LATER_WORD_SECONDS ? 2 : 1);
  const same = (w: Word, h: Word) => w.key === h.key && w.t - h.t <= later && h.t - w.t <= near;
  // `cost[c]`: turning the closed words so far into the first `c` words of the second decode.
  let cost = [0];
  for (const w of got) cost.push((cost.at(-1) as number) + late(w));
  for (const h of had) {
    const miss = h.t < edge ? 0 : 1;
    const row = [(cost[0] as number) + miss];
    got.forEach((w, i) => {
      row.push(
        Math.min(
          (cost[i] as number) + (same(w, h) ? 0 : late(w)),
          (cost[i + 1] as number) + miss,
          (row[i] as number) + late(w),
        ),
      );
    });
    cost = row;
  }
  const off = (c: number) => (c === 0 ? 1 : Math.abs((got[c - 1] as Word).t - last.t));
  let best = 0;
  cost.forEach((c, i) => {
    const b = cost[best] as number;
    // At the same time too (the letters of one token), the later one has more closed words found.
    if (c < b || (c === b && off(i) <= off(best))) best = i;
  });
  return got.slice(best).flatMap((w) => w.tokens);
}

/**
 * A second engine's words after the closed ones. They are held back until it is surely past the last
 * closed word, since only then can they be told apart. It answers later than the audio, by its chunk
 * and by its wait for the other channel.
 */
export class Rejoin {
  private got: LiveToken[] = [];
  private over = false;
  /** Where the closed words end by the second engine's times, which can be later than `from`. */
  closedTo: number;

  /** `closed`: the words written, up to `from`. The second engine starts at `start`. Seconds. */
  constructor(
    private readonly closed: readonly LiveToken[],
    readonly from: number,
    private readonly start: number,
    private readonly tierMs: number,
    private readonly anyEngine = false,
  ) {
    this.closedTo = from;
  }

  /** Words are still held back. */
  get waiting(): boolean {
    return !this.over;
  }

  /** The new ones of the words so far; the engine has decoded `done` seconds of audio. */
  take(tokens: LiveToken[], done: number, flushed = false): LiveToken[] {
    if (this.over) return tokens;
    this.got.push(...tokens);
    const sure = this.from + sameWordSeconds(this.tierMs);
    const past =
      flushed || (this.got.at(-1)?.t ?? 0) >= sure || done >= sure + (2 * this.tierMs) / 1000;
    if (!past) return [];
    this.over = true;
    const edge = this.start + EDGE_SECONDS;
    const got = this.got;
    this.got = [];
    const out = afterClosed(this.closed, got, edge, this.tierMs, this.anyEngine);
    const next = out[0]?.t ?? Number.POSITIVE_INFINITY;
    const old = got.findLast((t) => t.t < next);
    if (old) this.closedTo = Math.min(next, Math.max(this.from, old.t + 1 / ASR_RATE));
    return out;
  }

  /** This engine was lost too, and its words since `from` come again from another. */
  again(): void {
    this.got = this.got.filter((t) => t.t < this.from);
  }
}

/** What a new engine needs to go on with a channel. Positions are samples of the part's file. */
export interface Resume {
  /** The missing words start here. The audio starts here too, or earlier when `closed` has words. */
  from: number;
  /** The words written in the audio before `from`, in seconds of the part's file. */
  closed: LiveToken[];
}

/** One channel's audio of one part that a line still to come may need. */
export class Unwritten {
  private chunks: PcmChunk[] = [];
  private closed: LiveToken[] = [];
  private from = 0;

  push(chunk: PcmChunk): void {
    this.chunks.push(chunk);
  }

  /** No line to come starts before `pos`. */
  keep(pos: number): void {
    this.from = Math.max(this.from, pos);
    this.trim();
  }

  /** A line up to `end` was received; `tokens` when a streaming model wrote it. */
  written(end: number, tokens: readonly LiveToken[] = []): void {
    this.closed.push(...tokens);
    this.keep(end);
  }

  /** The part's lines are all received, or its audio is given up. */
  clear(): void {
    this.chunks = [];
    this.closed = [];
  }

  /** Samples held. */
  get size(): number {
    return this.chunks.reduce((n, c) => n + c.samples.length, 0);
  }

  /** The audio to give again, and where the new engine goes on. */
  again(): { chunks: readonly PcmChunk[]; resume: Resume } {
    return { chunks: this.chunks, resume: { from: this.from, closed: this.closed } };
  }

  /** Lets go of audio more than `CONTEXT_SECONDS` before `from`, or before a gap ahead of it. */
  private trim(): void {
    const all = this.chunks;
    let first = all.length - 1;
    while (first > 0 && (all[first] as PcmChunk).start > this.from) first--;
    const back = this.from - CONTEXT_SECONDS * ASR_RATE;
    while (first > 0 && (all[first] as PcmChunk).start > back) {
      const before = all[first - 1] as PcmChunk;
      if (before.start + before.samples.length !== (all[first] as PcmChunk).start) break;
      first--;
    }
    if (first > 0) all.splice(0, first);
    const start = (all[0]?.start ?? this.from) / ASR_RATE;
    this.closed = this.closed.filter((t) => t.t >= start);
  }
}
