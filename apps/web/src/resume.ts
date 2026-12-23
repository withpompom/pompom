// "Continue where you left off": the place last read or written in a long note, kept in this browser
// by the note's path (never in the vault), and carried to the new path when the note is renamed or
// moved, as its folds are. The offer is shown by Contents; this file only keeps and finds the place.
import { carryDays } from "./live/daysSection.ts";
import { carryFolds } from "./live/folds.ts";
import type { Place } from "./live/place.ts";

export interface Resting {
  /** The heading above the place, as written; "" when there is none. */
  text: string;
  /** The line (from 1) at the top of the window. */
  line: number;
}

const keyFor = (path: string) => `pompom.resume:${path}`;
const cursorKey = (path: string) => `pompom.cursor:${path}`;

export function readResting(path: string): Resting | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyFor(path)) ?? "null");
    return v && typeof v.text === "string" && typeof v.line === "number" ? v : null;
  } catch {
    return null;
  }
}

export function keepResting(path: string, r: Resting | null) {
  try {
    if (r) localStorage.setItem(keyFor(path), JSON.stringify(r));
    else localStorage.removeItem(keyFor(path));
  } catch {
    // Not kept: no line is offered next time.
  }
}

/** What this browser remembers about a note follows it to its new path: folds and the place. */
export function carryNote(from: string, to: string) {
  carryFolds(from, to);
  carryDays(from, to);
  try {
    if (from === to) return;
    for (const key of [keyFor, cursorKey]) {
      const v = localStorage.getItem(key(from));
      if (v === null) continue;
      localStorage.setItem(key(to), v);
      localStorage.removeItem(key(from));
    }
  } catch {
    // Not carried.
  }
}

/**
 * Where the cursor was when a note was last left, kept in this browser by the note's path (never
 * in the vault), so the note opens there ready to write (21 October 2026). Kept with hashes of
 * the note's text and the cursor's line, never their words: the line is found again if the note
 * changed, and the window's place is put back only if it did not.
 */
export interface LeftCursor {
  anchor: number;
  head: number;
  /** The cursor's line, from 1, its column, and a hash of its text. */
  line: number;
  column: number;
  lineHash: string;
  /** A hash of the whole note, and the window's place in it. */
  textHash: string;
  place: Place | null;
}

/** A short hash of some text: FNV-1a, enough to tell a line or a note from another. */
export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}.${text.length}`;
}

export function readCursor(path: string): LeftCursor | null {
  try {
    const v = JSON.parse(localStorage.getItem(cursorKey(path)) ?? "null");
    const n = (x: unknown) => typeof x === "number" && Number.isInteger(x) && x >= 0;
    return v &&
      n(v.anchor) &&
      n(v.head) &&
      n(v.line) &&
      n(v.column) &&
      typeof v.lineHash === "string" &&
      typeof v.textHash === "string"
      ? v
      : null;
  } catch {
    return null;
  }
}

export function keepCursor(path: string, c: LeftCursor) {
  try {
    localStorage.setItem(cursorKey(path), JSON.stringify(c));
  } catch {
    // Not kept: the note opens at its default place next time.
  }
}

/**
 * Where a kept cursor is in the note's text now: exactly where it was if the note is unchanged;
 * else on the line with the same text nearest to where it was, at the same column; else null.
 */
export function findCursor(
  c: LeftCursor,
  text: string,
): { anchor: number; head: number; place: Place | null } | null {
  if (textHash(text) === c.textHash && Math.max(c.anchor, c.head) <= text.length)
    return { anchor: c.anchor, head: c.head, place: c.place };
  const lines = text.split("\n");
  let best = -1;
  for (let i = 0; i < lines.length; i++)
    if (
      textHash(lines[i] as string) === c.lineHash &&
      (best < 0 || Math.abs(i + 1 - c.line) < Math.abs(best + 1 - c.line))
    )
      best = i;
  if (best < 0) return null;
  let at = 0;
  for (let i = 0; i < best; i++) at += (lines[i] as string).length + 1;
  const pos = at + Math.min(c.column, (lines[best] as string).length);
  return { anchor: pos, head: pos, place: null };
}

/** A note is long enough to offer a place in when it is taller than two and a half windows. */
export const isLong = (noteHeight: number, windowHeight: number) => noteHeight > windowHeight * 2.5;

/**
 * Where the saved place is now: the heading with the same words nearest to where it was, or, if
 * the heading is gone, the line itself. Null when the text no longer reaches that line.
 */
export function findResting(
  r: Resting,
  heads: readonly { text: string; line: number }[],
  lines: number,
): { line: number; label: string } | null {
  let best: { text: string; line: number } | undefined;
  if (r.text)
    for (const h of heads)
      if (
        h.text.trim() === r.text &&
        (!best || Math.abs(h.line - r.line) < Math.abs(best.line - r.line))
      )
        best = h;
  if (best) return { line: best.line, label: best.text };
  return r.line <= lines ? { line: r.line, label: "" } : null;
}
