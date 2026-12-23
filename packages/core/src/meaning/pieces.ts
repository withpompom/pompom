// A note cut into pieces for search by meaning (docs/search-by-meaning-plan.md, section 8): a few
// sentences at most 80 of the model's tokens, the heading they sit under included, cut from Related
// notes' own passages so a piece never crosses a heading. A sentence longer than that (a long
// clipping without full stops) is cut by tokens, so 80 is a true limit, and with it the wait for
// one piece. At most 400 pieces a note. The cutting is the one step 1 measured (`step1.mts`).
//
// A piece keeps two things apart: the hash of its text as the model sees it (Markdown gone, heading
// added), which decides whether it is read again, and where it came from in the note (its passage's
// first line and its own words), which shows the matched words and is refreshed on any edit without
// running the model.
import { createHash } from "node:crypto";
import type { ParsedNote } from "../markdown/parse.ts";
import { type Count, type Passage, parasOf, passagesOf, type Script } from "../related/passages.ts";

export const PIECE_TOKENS = 80;
export const MAX_PIECES = 400;

export interface Piece {
  /** As the model reads it: the heading, a line break, then its words. */
  text: string;
  /** Hash of `text`: an unchanged piece is never read again, whatever note it is in. */
  hash: string;
  /** The first line of the passage it was cut from, from 1. */
  line: number;
  /** Its words without the heading, to find and show it in the note. */
  words: string;
  /**
   * Which of the note's passages it was cut from, from 0, and its length in the model's tokens:
   * Related notes makes each passage's vector as the mean of its pieces', weighted by their tokens
   * (docs/search-by-meaning-plan.md, step 9, part 1).
   */
  passage: number;
  tokens: number;
}

/** A passage as Related notes lists it, made from search's pieces: the passage's own row facts. */
export interface PassageFacts {
  line: number;
  tokens: number;
  /** Its first paragraph, the reason shown for a related note. */
  first: string;
  script: Script;
  /** All its pieces made the cut, and it has at least one (part 1): only then is it in the mean. */
  covered: boolean;
}

const SENTENCE = /[^.!?。！？]+(?:[.!?。！？]+["'”’)）]*\s*|$)/gu;
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** A sentence too long for one piece, cut by tokens so each part fits with its heading. */
function byTokens(fits: (x: string) => boolean, s: string): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest && !fits(rest)) {
    // The longest start that fits, found by halving: the count is the model's own tokenizer.
    let lo = 1;
    let hi = rest.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(rest.slice(0, mid))) lo = mid;
      else hi = mid - 1;
    }
    // Never split a surrogate pair (an emoji or a rare Chinese character) in two.
    if (lo < rest.length && /[\uD800-\uDBFF]/.test(rest[lo - 1] ?? "")) lo = Math.max(1, lo - 1);
    out.push(rest.slice(0, lo).trim());
    rest = rest.slice(lo);
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

/**
 * One passage's pieces, in order (uncapped). Exported for the bench of step 9b, which averages a
 * passage's pieces to stand for the passage (docs/search-by-meaning-plan.md, step 9, part 4).
 */
export function piecesOfPassage(p: Passage, count: Count, passage = 0): Piece[] {
  const out: Piece[] = [];
  const add = (head: string, words: string, line: number) => {
    if (words.length < 2) return;
    const text = head ? `${head}\n${words}` : words;
    out.push({ text, hash: hashOf(text), line, words, passage, tokens: count(text) });
  };
  // A heading takes at most half a piece, so its words always have room.
  const whole = p.heading;
  const head =
    count(whole) > PIECE_TOKENS / 2
      ? (byTokens((x) => count(x) <= PIECE_TOKENS / 2, whole)[0] ?? "")
      : whole;
  const body = whole && p.text.startsWith(`${whole}\n`) ? p.text.slice(whole.length + 1) : p.text;
  const fits = (x: string) => count(head ? `${head}\n${x}` : x) <= PIECE_TOKENS;
  let cur = "";
  for (const s of body.match(SENTENCE) ?? [body]) {
    if (cur && !fits(cur + s)) {
      add(head, cur.trim(), p.line);
      cur = "";
    }
    if (!fits(s)) {
      for (const b of byTokens(fits, s)) add(head, b, p.line);
      continue;
    }
    cur += s;
  }
  if (cur.trim()) add(head, cur.trim(), p.line);
  return out;
}

/** The note's pieces, in order, at most MAX_PIECES. */
export function piecesOf(note: ParsedNote, count: Count): Piece[] {
  return cutNote(note, count).pieces;
}

/**
 * The note's pieces, at most MAX_PIECES, with the facts of the passages they were cut from: a
 * passage cut off by the cap, or with no pieces (fewer than two characters of words), is not
 * covered, and is left out of the note's Related vector (step 9, part 1).
 */
export function cutNote(
  note: ParsedNote,
  count: Count,
): { pieces: Piece[]; passages: PassageFacts[] } {
  const pieces: Piece[] = [];
  const passages: PassageFacts[] = [];
  for (const [i, p] of passagesOf(note, count).entries()) {
    const own = pieces.length < MAX_PIECES ? piecesOfPassage(p, count, i) : [];
    const room = MAX_PIECES - pieces.length;
    passages.push({
      line: p.line,
      tokens: p.tokens,
      first: p.first,
      script: p.script,
      covered: own.length > 0 && own.length <= room,
    });
    pieces.push(...own.slice(0, Math.max(0, room)));
  }
  return { pieces, passages };
}

const flat = (s: string) => s.replace(/\s+/gu, " ").trim();

/**
 * Where a piece's words now start in a note changed since it was cut: the line of the paragraph
 * they begin in, or undefined when the note no longer has them. An edit elsewhere in the note
 * leaves its other pieces findable (Codex recheck); a piece whose words went is left out. No model
 * is needed, so a headless search and a paused reader can both use it.
 */
export function lineNow(note: ParsedNote, words: string): number | undefined {
  const want = flat(words);
  if (!want) return undefined;
  let all = "";
  const starts: { at: number; line: number }[] = [];
  for (const p of parasOf(note)) {
    if (all) all += " ";
    starts.push({ at: all.length, line: p.line });
    all += flat(p.text);
  }
  const at = all.indexOf(want);
  if (at < 0) return undefined;
  let line = starts[0]?.line ?? 1;
  for (const s of starts) {
    if (s.at > at) break;
    line = s.line;
  }
  return line;
}

/**
 * The lines a piece's words span in a note now: from the line of the paragraph they begin in to
 * that of the one they end in, or undefined when the note no longer has them (as `lineNow`). Ask
 * takes the paragraphs on these lines for a note found by meaning (docs/ask-signature-plan.md,
 * part D2).
 */
export function pieceLines(
  note: ParsedNote,
  words: string,
): { from: number; to: number; lines: number[] } | undefined {
  const want = flat(words);
  if (!want) return undefined;
  let all = "";
  const starts: { at: number; line: number }[] = [];
  for (const p of parasOf(note)) {
    if (all) all += " ";
    starts.push({ at: all.length, line: p.line });
    all += flat(p.text);
  }
  const at = all.indexOf(want);
  if (at < 0) return undefined;
  const end = at + want.length - 1;
  let from = starts[0]?.line ?? 1;
  let to = from;
  for (const s of starts) {
    if (s.at <= at) from = s.line;
    if (s.at <= end) to = s.line;
  }
  // The start lines of the paragraphs the words are in, from the first to the last: only those,
  // since a code block or formula between two of them is never part of a piece.
  const lines = starts.filter((s) => s.line >= from && s.line <= to).map((s) => s.line);
  return { from, to, lines };
}
