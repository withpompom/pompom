// When a task line was written, from the vault's history (docs/task-reminder-offer-plan.md, part
// C2): a date without a year means its next coming from then. A line's moment is the checkpoint it
// first appears in, standing without a break up to the latest one. A line with no history yet (not
// in the latest checkpoint), or one already there in the oldest checkpoint looked at, gets no
// moment: that checkpoint may be when Pompom first saw the note (moved in, added by another app,
// renamed), not when the line was written, and too late a moment reads a past date as next year's.

/** The part of the vault's history this needs: a note's checkpoints, newest first, and its bytes. */
export interface LineHistory {
  log(path: string, limit: number): Promise<Array<{ commit: string; at: number }>>;
  show(commit: string, path: string): Promise<Buffer | null>;
}

/** How far back a line is looked for: one older than this gets no moment. */
const LOOKED_BACK = 30;

/** For each of `lines` (exact source text), when it was written, in milliseconds, if known. */
export async function linesWrittenAt(
  history: LineHistory,
  path: string,
  lines: string[],
): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  if (lines.length === 0) return found;
  const open = new Set(lines);
  for (const c of await history.log(path, LOOKED_BACK)) {
    const bytes = await history.show(c.commit, path);
    // Not there at all: the path was another note's, or none, so where the lines came from is
    // not known (a note moved in onto a name used before).
    if (bytes === null) break;
    const there = new Set((bytes?.toString("utf8") ?? "").split(/\r\n|\n|\r/));
    for (const line of [...open]) {
      if (there.has(line)) found.set(line, c.at);
      else open.delete(line);
    }
    if (open.size === 0) break;
  }
  // Still unbroken where the history looked at ends: when it was written is not known.
  for (const line of open) found.delete(line);
  return found;
}
