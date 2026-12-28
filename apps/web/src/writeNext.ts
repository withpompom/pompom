// A note opens ready to write but drawn whole until the first key (21 October 2026); one just
// made to be written in shows it is being written at once, and takes the focus even from a field
// (never from the command bar, or the sheet over it, opened again meanwhile).
// Whoever makes it says so here, once.
import { nextMoveInPlace } from "./route.ts";

let next: string | undefined;

/** The note at this path is about to open to be written in. */
export function writeIn(path: string): void {
  next = path;
  // Handed over in memory: the note it opens is drawn in place (docs/stale-page-plan.md, 2).
  nextMoveInPlace();
}

/** Whether the note opening now was made to be written in; asked once per opening. */
export function takeWrite(path: string): boolean {
  if (next !== path) return false;
  next = undefined;
  return true;
}
