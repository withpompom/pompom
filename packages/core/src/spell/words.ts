// Spelling (docs/spelling-plan.md, section 6): your words, counted per note, so every figure can
// be added up for whoever is asking. Only your own prose counts: not code or properties, and not
// notes from outside or an agent's notes, decided as the Private rule's passages are (`aboutOf`).
// A word on the list of common slips never counts, however often it appears.

import { mayHoldEmoji } from "@pompom/emoji";
import { emojiNow } from "@pompom/emoji/now";
import type { ParsedNote } from "../markdown/parse.ts";
import { aboutOf } from "../privacy/boundary.ts";
import { isSlip, plainWord } from "./check.ts";
import { checkable, proseSpans, proseWords } from "./prose.ts";

export interface NoteWord {
  /** The word in lower case, for looking it up. */
  key: string;
  /** As first written in the note, capitals and accents kept. */
  word: string;
  uses: number;
  /** How many of those are with a capital in the middle of a sentence. */
  mid: number;
  /** In the note's title, an alias or a tag. */
  named: boolean;
}

/** Whether a note is your own words: not from outside, not an agent's (the Private rule's `aboutOf`). */
export function isYours(note: ParsedNote): boolean {
  return aboutOf(note.path, note.title, [], note.properties).from === "yours";
}

/**
 * The text the parser's tree was made from (NFC, line breaks as \n; markdown/parse.ts): its
 * offsets point into this, not into the bytes as written (Codex review, a note with CRLF).
 */
const treeText = (source: string) => source.normalize("NFC").replace(/\r\n?/g, "\n");

/** The words a note gives towards yours: none when the note is not your words. */
export function noteWords(note: ParsedNote, source: string): NoteWord[] {
  if (!isYours(note)) return [];
  const out = new Map<string, NoteWord>();
  const count = (word: string, mid: boolean, named: boolean) => {
    const w = plainWord(word);
    if (isSlip(w)) return;
    const key = w.toLowerCase();
    const row = out.get(key) ?? { key, word: w, uses: 0, mid: 0, named: false };
    row.uses++;
    if (mid) row.mid++;
    if (named) row.named = true;
    out.set(key, row);
  };
  for (const w of proseWords(treeText(source), note.tree)) count(w.word, w.midCap, false);
  for (const name of [note.title, ...note.aliases, ...note.tags])
    for (const m of name.matchAll(/\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]*/gu))
      if (checkable(m[0])) count(m[0].replace(/['’-]+$/, ""), false, true);
  return [...out.values()];
}

/**
 * The emoji a note gives towards your frequent emoji (docs/emoji-plan.md, section 4): each emoji as
 * written (its tone kept) and how often it is in the note's own prose, by the same rules as your
 * words. None when the note is not your words, and one quick test for a note with no emoji.
 */
export function noteEmoji(note: ParsedNote, source: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!mayHoldEmoji(source) || !isYours(note)) return out;
  const text = treeText(source);
  for (const [from, to] of proseSpans(text, note.tree)) {
    const span = text.slice(from, to);
    if (!mayHoldEmoji(span)) continue;
    for (const e of emojiNow().scan(span)) out.set(e.text, (out.get(e.text) ?? 0) + 1);
  }
  return out;
}
