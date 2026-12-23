// What Back brings back (docs/one-page-plan.md, section 4): the editor's state for the last few
// notes left, so Back returns to the place, and if you were writing to the cursor, the selection and
// the undo history too. Kept only when the note's last save succeeded and its text is the file as
// saved; on Back the file is compared with the kept text, and a rename, the bin or a change to the
// note's privacy clears it.
import type { Place } from "./place.ts";

export interface Kept {
  /** The editor's state as JSON, with its undo history. */
  json: unknown;
  /** The text as saved, and its hash. */
  text: string;
  hash: string;
  /** Whether you were writing when you left. */
  writing: boolean;
  /** The words at the top of the window. */
  place: Place | null;
  /** Whether the note was private: a change clears what was kept. */
  private: boolean;
}

const MAX = 5;
const kept = new Map<string, Kept>();
/** When each path, or folder (ending in /), was last forgotten: an editor opened before keeps nothing. */
const forgotten = new Map<string, number>();
let clock = 0;

/** Paths as the vault compares them: one spelling for the same file (NFC, any case). */
const key = (path: string) => path.normalize("NFC").toLowerCase();

/** A moment, to tell an editor opened before a forgetting from one opened after. */
export const now = () => ++clock;

/**
 * Whether an editor opened at `openedAt` may still be kept for `path`: not if the note, or a folder
 * above it, was renamed, moved or put in the bin since (its undo may hold words of another file).
 */
export function keepable(path: string, openedAt: number): boolean {
  const p = key(path);
  for (const [f, at] of forgotten)
    if (at > openedAt && (f === p || (f.endsWith("/") && p.startsWith(f)))) return false;
  return true;
}

/** Keep a note's editor as it is left; `openedAt` is when that editor opened (`now`). */
export function keepState(path: string, k: Kept, openedAt: number) {
  if (!keepable(path, openedAt)) return;
  const p = key(path);
  kept.delete(p);
  kept.set(p, k);
  while (kept.size > MAX) kept.delete(kept.keys().next().value as string);
}

/** What was kept for a note, taken: it is kept again as the note is left. */
export function takeKept(path: string): Kept | undefined {
  const k = kept.get(key(path));
  kept.delete(key(path));
  return k;
}

/** Everything kept, oldest first, for an update reload to carry over (reloadKeep.ts). */
export function keptEntries(): [string, Kept][] {
  return [...kept.entries()];
}

/** A note renamed, moved or put in the bin: Back brings back nothing of its editor. */
export function forgetKept(path: string) {
  kept.delete(key(path));
  forgotten.set(key(path), now());
}

/** The same for every note under a folder renamed, moved or put in the bin. */
export function forgetUnder(folder: string) {
  const f = `${key(folder).replace(/\/$/, "")}/`;
  for (const p of [...kept.keys()]) if (p.startsWith(f)) kept.delete(p);
  forgotten.set(f, now());
}
