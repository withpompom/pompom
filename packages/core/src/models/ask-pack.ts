// What a follow-up carries (docs/ask-followups-plan.md, 4.4 and 4.9(9)): the new question and the
// fresh passages first, then the last two turns in full (question, answer, the passages they
// cited), then every earlier turn as a short form. Budgeted on the request as it is serialised, at
// most 30 passages in all. Plain code: what is left out is decided here, by one fixed order.

import { MAX_TITLES, type RowLocator, withSources } from "../privacy/boundary.ts";

/** The whole request, in characters as serialised. */
export const REQUEST_CHARS = 60_000;
/** What the request's own frame takes beyond its fields: keys, numbering, labels. */
export const FRAME_CHARS = 2_000;
/** What a passage's labels (whose words, where) add beyond its text, as sent. */
export const PASSAGE_FRAME = 80;
/** What an earlier turn's item adds beyond its text: its turn, its label, the indent. */
export const HISTORY_FRAME = 100;
/** The most passages one request carries, fresh and carried together. */
export const MAX_PASSAGES = 30;
/** The last turns carried in full. */
export const FULL_TURNS = 2;
/** How much of an answer a short form keeps. */
export const SHORT_CHARS = 400;
/** Said where an item was too long to carry whole. */
export const CUT = " … (cut short)";

/** An earlier passage to carry: its note's bytes and its paragraph, as the turn's receipt has them. */
export interface CarryAt {
  path: string;
  hash: string;
  para: string;
  /** A PDF's page (docs/capture-step4-1b-plan.md, section 8); a note when absent. */
  kind?: "pdf";
  page?: number;
  /** A table's row sent as a record (docs/ask-tables-plan.md, step 3): `para` is its table's. */
  row?: RowLocator;
}

/** One key per passage carried: two pages of one PDF, or two rows of one table, never share one. */
const keyOf = (at: CarryAt) =>
  `${at.kind ?? "note"}\u0000${at.path}\u0000${at.hash}\u0000${at.para}\u0000${at.page ?? ""}\u0000${at.row ? `${at.row.line}\u0000${at.row.table}\u0000${at.row.hash}` : ""}`;

/** An earlier turn, as packing needs it. */
export interface PackTurn {
  /** From 1. */
  n: number;
  question: string;
  /** The answer as text, its citations already numbered for this request or taken out. */
  answer: (numberOf: (at: CarryAt) => number | undefined) => string;
  /** Its question, the start of its answer and its sources' titles. */
  short: string;
  /** The passages it cited, to carry when it is carried in full. */
  cited: CarryAt[];
}

export interface PackedItem {
  turn: number;
  part: "question" | "answer" | "short";
  text: string;
}

export interface Packed {
  /** Earlier turns, oldest first: questions and answers of full turns, short forms of the rest. */
  history: PackedItem[];
  /** The passages carried, after the fresh ones, in the order they are numbered. */
  carried: { at: CarryAt; size: number; n?: number }[];
  /** Turns left out altogether, by number. */
  dropped: number[];
}

/** An earlier turn's item as sent: its text and its frame. */
const itemSize = (text: string) => sizeOf(text) + HISTORY_FRAME;

/** A value's size as it is sent: inside the request's JSON, with its frame. */
export const sizeOf = (text: string) => JSON.stringify(text).length + 16;

/** A text cut to fit `room` characters as sent, saying so; null when not even a start fits. */
export function cutTo(text: string, room: number): string | null {
  if (sizeOf(text) <= room) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (sizeOf(text.slice(0, mid) + CUT) <= room) lo = mid;
    else hi = mid - 1;
  }
  return lo >= 40 ? text.slice(0, lo).trimEnd() + CUT : null;
}

/**
 * Pack a follow-up. `room` is what is left once the question and the fresh passages are counted;
 * `slots` is how many passages may still be carried. `read` reads the passages to carry, in order,
 * within the characters given, skipping one that is gone, changed or too long, and says each one's
 * size. Taken in this order, each only if it fits: the last two turns' questions (newest first),
 * the passages they cited (room is kept for their answers first), their answers (cut, and saying
 * so, when too long), then short forms from the latest back. So short forms go first, oldest
 * first, then the older full turn, and the new question and fresh passages are never touched.
 */
export function contextFor(
  turns: PackTurn[],
  room: number,
  slots: number,
  /** Each passage read, its size, and `n` when it is already in the request under that number. */
  read: (at: CarryAt[], maxChars: number) => { at: CarryAt; size: number; n?: number }[],
  numberFrom: number,
): Packed {
  let left = Math.max(0, room);
  const full = turns.slice(-FULL_TURNS);
  const older = turns.slice(0, Math.max(0, turns.length - FULL_TURNS));
  const kept = new Map<number, PackedItem[]>();
  const dropped: number[] = [];
  // 1. The last turns' questions, newest first.
  const inFull: PackTurn[] = [];
  for (const t of [...full].reverse()) {
    const q = cutTo(t.question, left - HISTORY_FRAME);
    if (q === null) {
      dropped.push(t.n);
      continue;
    }
    left -= itemSize(q);
    kept.set(t.n, [{ turn: t.n, part: "question", text: q }]);
    inFull.push(t);
  }
  // 2. Their passages, newest turn first, within the slots, each once. One already among the
  // fresh passages takes no slot, so as many more are asked for as there are fresh ones (Codex,
  // Ask part B0: with up to 24 fresh passages, six slots were spent on passages already there).
  const fresh = Math.max(0, numberFrom - 1);
  const wanted: CarryAt[] = [];
  const seen = new Set<string>();
  for (const t of inFull)
    for (const at of t.cited) {
      const key = keyOf(at);
      if (seen.has(key) || wanted.length >= slots + fresh) continue;
      seen.add(key);
      wanted.push(at);
    }
  // The answers are measured before the passages are read: room is kept for them first.
  const answerRoom = (t: PackTurn) => itemSize(t.answer(() => undefined));
  const forAnswers = inFull.reduce((sum, t) => sum + answerRoom(t), 0);
  const carried: ReturnType<typeof read> = [];
  let taken = 0;
  for (const c of wanted.length
    ? read(wanted, Math.max(0, left - Math.min(forAnswers, left)))
    : []) {
    if (c.n === undefined) {
      if (taken >= slots) continue;
      taken += 1;
    }
    carried.push(c);
  }
  for (const c of carried) left -= c.size;
  // Each carried passage's number in this request, after the fresh ones.
  let next = numberFrom;
  const numbers = new Map(carried.map((c) => [keyOf(c.at), c.n ?? next++]));
  const numberOf = (at: CarryAt) => numbers.get(keyOf(at));
  // 3. Their answers, newest first, cut if need be.
  for (const t of inFull) {
    const a = cutTo(t.answer(numberOf), left - HISTORY_FRAME);
    if (a === null) continue;
    left -= itemSize(a);
    kept.get(t.n)?.push({ turn: t.n, part: "answer", text: a });
  }
  // 4. Short forms of the older turns, newest first; one that does not fit is left out.
  for (const t of [...older].reverse()) {
    if (itemSize(t.short) > left) {
      dropped.push(t.n);
      continue;
    }
    left -= itemSize(t.short);
    kept.set(t.n, [{ turn: t.n, part: "short", text: t.short }]);
  }
  const history = [...kept.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, items]) => items);
  return { history, carried, dropped: dropped.sort((a, b) => a - b) };
}

/**
 * A turn's short form, in two parts: its question and the start of its answer, which the boundary
 * checks against private passages, and the titles of its sources, which it reads itself.
 */
export function shortParts(
  question: string,
  answer: string,
  titles: string[],
): { text: string; titles: string[] } {
  const start = answer.replace(/\s+/g, " ").trim();
  const cut = start.length > SHORT_CHARS ? `${start.slice(0, SHORT_CHARS).trimEnd()}…` : start;
  return {
    text: [`Q: ${question}`, `A: ${cut}`].join("\n"),
    titles: [...new Set(titles)].slice(0, MAX_TITLES),
  };
}

/** A turn's short form as sent: its question, the start of its answer, the titles of its sources. */
export function shortForm(question: string, answer: string, titles: string[]): string {
  const p = shortParts(question, answer, titles);
  return withSources(p.text, p.titles);
}
