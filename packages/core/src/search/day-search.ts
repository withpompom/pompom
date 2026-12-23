// The daily notes a search for a day finds (docs/daily-search-plan.md, sections 3 and 5): read by
// `notes.day` through its partial index, newest first, one page at a time. A query read as date
// parts ("Oct", "Friday", "24 Oct", "last week") is a filter on those parts, never a list of days.
//
// The Private rule: for a reader without the grant, a private note, and one whose reading failed or
// is held, is dropped by its own row in the same read that orders, pages and counts, so neither a
// row, the page's length, `more` nor the cursor ever reflects a note the reader may not see.
import type Database from "better-sqlite3";
import { dayOfPath } from "../tasks/tasks.ts";
import type { DayQuery } from "./day-query.ts";

/** Rows a reader without the Private grant may see, as `filterNotes` and search read them. */
const PUBLIC =
  "and n.private = 0 and n.path not in (select path from failed union select path from held)";

/** Rows the index's `held` table names, left out before the limit (the trash's Private chip). */
const LEFT_OUT = "and n.path not in (select path from held)";

/**
 * The SQL condition and its values for a query's date parts, on the notes row `n`. Empty when the
 * query names no part. Shared with the text phase of the Files filter, which leaves these rows out.
 */
export function dayWhere(q: DayQuery): { where: string[]; values: (string | number)[] } {
  const where: string[] = [];
  const values: (string | number)[] = [];
  const two = (n: number) => String(n).padStart(2, "0");
  if (q.single !== undefined) {
    where.push("n.day = ?");
    values.push(q.single);
  }
  if (q.range) {
    where.push("n.day between ? and ?");
    values.push(q.range.from, q.range.to);
  }
  if (q.year !== undefined) {
    where.push("substr(n.day, 1, 4) = ?");
    values.push(String(q.year).padStart(4, "0"));
  }
  if (q.month !== undefined) {
    where.push("substr(n.day, 6, 2) = ?");
    values.push(two(q.month));
  }
  if (q.day !== undefined) {
    where.push("substr(n.day, 9, 2) = ?");
    values.push(two(q.day));
  }
  // A weekday with a yearless date keeps only the years where they agree ("Sat 24 Oct").
  if (q.weekday !== undefined) {
    where.push("cast(strftime('%w', n.day) as integer) = ?");
    values.push(q.weekday);
  }
  return { where, values };
}

/**
 * The daily notes on the days a query names, newest first. `before` is the last path of the page
 * before. Only `Daily/YYYY-MM-DD.md` has a day, so a day is one note and the index's order is the
 * whole order: no sort, and the cursor is that day.
 */
export function searchDays(
  index: { readonly db: Database.Database },
  q: DayQuery,
  o: { limit: number; before?: string; publicOnly?: boolean; leaveOut?: boolean },
): { paths: string[]; more: boolean; peek?: string } {
  const limit = Math.max(1, Math.floor(o.limit));
  const read = daySelect(q, o);
  if (!read) return { paths: [], more: false };
  const rows = index.db.prepare(read.sql).all(...read.values, limit + 1) as { path: string }[];
  const peek = rows[limit]?.path;
  // `peek` is the first row of the next page, so a caller that checks what it shows against the
  // files as they are now can check the row `more` stands for too.
  return {
    paths: rows.slice(0, limit).map((r) => r.path),
    more: peek !== undefined,
    ...(peek ? { peek } : {}),
  };
}

/**
 * The statement `searchDays` runs, its limit the last value still to bind: null when it can find
 * nothing. Exported so the speed checks read the plan of the very statement that runs.
 */
export function daySelect(
  q: DayQuery,
  o: { before?: string; publicOnly?: boolean; leaveOut?: boolean } = {},
): { sql: string; values: (string | number)[] } | null {
  const { where, values } = dayWhere(q);
  // A query with no part names no day: nothing, rather than every daily note.
  if (where.length === 0) return null;
  if (o.before !== undefined) {
    const day = dayOfPath(o.before);
    if (day === undefined) return null;
    where.push("n.day < ?");
    values.push(day);
  }
  return {
    sql: `select n.path from notes n indexed by notes_day
       where n.day is not null and ${where.join(" and ")} ${o.publicOnly ? PUBLIC : ""} ${o.leaveOut ? LEFT_OUT : ""}
       order by n.day desc limit ?`,
    values,
  };
}
