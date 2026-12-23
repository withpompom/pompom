// When a note was made and last changed, from what the index keeps and what history says.

import { macZone } from "../tasks/clock.ts";
import { zonedTime } from "./period.ts";
import type { HistoryTimes } from "./timeline.ts";

/** What the index knows of a note's times. */
export interface NoteDates {
  /** The file's own date. */
  mtime: number;
  /** The last change by you or an agent through Pompom; 0 when none. */
  human: number;
  /** `created` and `modified` from its properties. */
  created?: number;
  modified?: number;
}

export function readDates(r: {
  mtime: number;
  human: number | null;
  dates: string | null;
}): NoteDates {
  const out: NoteDates = { mtime: r.mtime, human: r.human ?? 0 };
  try {
    const d = JSON.parse(r.dates ?? "{}") as { c?: unknown; m?: unknown };
    if (typeof d.c === "number" && Number.isFinite(d.c)) out.created = d.c;
    if (typeof d.m === "number" && Number.isFinite(d.m)) out.modified = d.m;
  } catch {
    // No dates from properties.
  }
  return out;
}

const DAILY = /^Daily\/(\d{4})-(\d{2})-(\d{2})\.md$/;

/** The day a daily note is for: its midnight on the Mac's own clock. */
export function dailyDay(path: string): number | undefined {
  const m = DAILY.exec(path);
  return m ? zonedTime(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, macZone()) : undefined;
}

export const isDaily = (path: string) => DAILY.test(path);

/**
 * When a note was made and last edited. History says best, for what happened since it began; a
 * note that came in with the first commit (a vault made before Pompom, or brought in) is dated by
 * its own properties, then its daily note's day, then the file's date.
 */
export function noteTimes(
  path: string,
  d: NoteDates,
  h: HistoryTimes | undefined,
  began: number | null,
  o: { now: number },
): { made: number; edited: number } {
  const ok = (t: number | undefined) =>
    t !== undefined && Number.isFinite(t) && t > 0 && t <= o.now ? t : undefined;
  const hMade = h?.made;
  const firstCommit = h !== undefined && began !== null && (hMade as number) <= began;
  // History knows when a note made since it began was made. One from before (it came with the
  // first commit) or with no history yet is dated by its own words, its day, then its file.
  const madeAt =
    h && !firstCommit ? [ok(hMade)] : [ok(d.created), ok(dailyDay(path)), ok(hMade), ok(d.mtime)];
  const known = madeAt.filter((t): t is number => t !== undefined);
  let made = known.length > 0 ? Math.min(...known) : o.now;
  // A note is never made after its own properties say it was changed (a copied-in file's date).
  const modified = ok(d.modified);
  if (modified !== undefined && (!h || firstCommit)) made = Math.min(made, modified);
  const editedAt = [
    h?.edited !== null && h?.edited !== undefined && (began === null || h.edited > began)
      ? ok(h.edited)
      : undefined,
    ok(d.human || undefined),
    ok(d.modified),
    // With no history of it, the file's date, unless its properties say when it was changed: a
    // vault copied in has new file dates on old notes.
    h || d.modified !== undefined ? undefined : ok(d.mtime),
  ].filter((t): t is number => t !== undefined);
  const edited = Math.max(made, ...editedAt);
  return { made, edited };
}
