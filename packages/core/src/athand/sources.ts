// What At hand reads from Pompom's own records (records.db), in few small queries: who saved a note
// last, the notes you saved recently, and the kept counts of what waits for you (docs/at-hand-plan.md,
// section 4). Paths, times and counts only: never a note's words.
import type Database from "better-sqlite3";
import { readSettings } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";

/**
 * Whether At hand remembers what you open (Settings, `at_hand_remember`): off, nothing is recorded
 * and what was kept is not used, so the list is by edit time; switched on again, what is still kept
 * counts again (docs/at-hand-plan.md, section 3, "The switch").
 */
export const remembering = (vault: Vault) =>
  readSettings(vault).settings.at_hand_remember !== "off";

/** Edits by these count as an open; an agent's do not (section 2). No record of one counts too. */
const COUNTED = new Set(["you", "another app"]);
/** A file written this long after Pompom's last record of it was changed by another app. */
const ELSEWHERE_MS = 2000;

/**
 * Whether a note's last edit counts in its frecency: by you, by another app (no version is kept for
 * those, so a file written after Pompom's last version of it), or with no record at all. An agent's
 * does not, nor Pompom's own upkeep, such as links rewritten after a rename (decided
 * 5 November 2026, docs/at-hand-plan.md section 2).
 */
export const editCounts = (last: { author: string; at: number } | undefined, mtime: number) =>
  last === undefined || COUNTED.has(last.author.toLowerCase()) || mtime > last.at + ELSEWHERE_MS;

/** Each path's last recorded version, who and when, in one grouped query; absent when none is kept. */
export function lastAuthors(
  db: Database.Database,
  paths: readonly string[],
): Map<string, { author: string; at: number }> {
  const out = new Map<string, { author: string; at: number }>();
  // In chunks, well under SQLite's limit on bound values.
  for (let i = 0; i < paths.length; i += 500) {
    const chunk = paths.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(", ");
    const rows = db
      .prepare(
        `select v.path as path, v.author as author, v.at as at from versions v
         join (select path, max(id) as id from versions where path in (${marks}) group by path) m
           on m.id = v.id`,
      )
      .all(...chunk) as { path: string; author: string; at: number }[];
    for (const r of rows) out.set(r.path, { author: r.author, at: r.at });
  }
  return out;
}

/**
 * The latest note you saved since a time that `accept` takes (one this audience may see and the
 * list may show). Read from the newest version back, stopping at the first older one, so it costs
 * what was saved since and not the whole record; what is not accepted is passed over before
 * anything is counted, so other notes' saves never push it out.
 */
export function lastSave(
  db: Database.Database,
  since: number,
  accept: (path: string) => boolean,
): { path: string; at: number } | null {
  const seen = new Set<string>();
  const rows = db
    .prepare("select path, at, author, moved, hash is null as fresh from versions order by id desc")
    .iterate() as IterableIterator<{
    path: string;
    at: number;
    author: string;
    moved: number | null;
    fresh: number;
  }>;
  for (const r of rows) {
    if (r.at < since) break;
    // Writing over words already there: not a version made because the file moved (a rename,
    // the Trash), nor the empty one a file gets where it arrives (a move, a put-back).
    if (r.moved === 1 || r.fresh === 1 || r.author.toLowerCase() !== "you" || seen.has(r.path))
      continue;
    seen.add(r.path);
    if (accept(r.path)) return { path: r.path, at: r.at };
  }
  return null;
}

/** Changes a crash interrupted, read through the index kept on them: the journal's own record. */
export function interrupted(db: Database.Database): { id: number; kind: string; reason: string }[] {
  return db
    .prepare("select id, kind, reason from changes where state = 'needs-you' order by id limit 2")
    .all() as { id: number; kind: string; reason: string }[];
}

/**
 * Passages the latest filing run found a place for, still unanswered: the Filing card's count.
 * Showings older than a day are let go by filing itself, so none older is counted.
 */
export function filingWaiting(db: Database.Database, now: number): number {
  try {
    const last = db
      .prepare("select run from filing_shown order by at desc, id desc limit 1")
      .get() as { run: string } | undefined;
    if (!last) return 0;
    const r = db
      .prepare("select count(*) as n from filing_shown where run = ? and option = 0 and at >= ?")
      .get(last.run, now - 86_400_000) as { n: number };
    return r.n;
  } catch {
    // No filing run yet: its table is made with the first.
    return 0;
  }
}
