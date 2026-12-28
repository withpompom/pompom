// Which of a day's backlinks its To do card already lists: an open task, in another note, due that
// day by its link (the user, 17 December 2026). Decided by the reader the card itself uses, so a task
// is always in one of the two places. A done task is off the card, so it stays in Backlinks.
import type { SearchIndex } from "../search/store.ts";
import { dayOfPath, readTasks } from "./tasks.ts";

export interface TaskBacklink {
  /** The link's row in the index, and where it is written. */
  link: number;
  from: string;
  line: number;
  /** The line of the task it belongs to. */
  task: number;
}

/** A line that starts a list item of its own. */
const ITEM = /^[\s>]*(?:[-*+]|\d+[.)])\s/;

/** A line no item's own words go on over: a rule ("* * *" among them), a heading, a fence, a blank one. */
const ENDS = /^[\s>]*(?:([-*_])(?:[ \t]*\1){2,}[ \t]*$|#{1,6}(?:\s|$)|```|~~~|$)/;

/** The line of the list item `line` is written in, on its first line or one right under it. */
function itemLine(lines: string[], line: number): number | undefined {
  for (let n = line; n > 0; n--) {
    const words = lines[n - 1] ?? "";
    if (ENDS.test(words)) return undefined;
    if (ITEM.test(words)) return n;
  }
  return undefined;
}

/**
 * Every link to the day in such a task's own words, its line and those right under it, which
 * Backlinks would quote with the task. Each note with one is read once; one that cannot be read
 * leaves nothing out.
 */
export function taskBacklinks(
  index: SearchIndex,
  read: (path: string) => string | undefined,
  note: { id: number; path: string },
): TaskBacklink[] {
  const day = dayOfPath(note.path);
  if (!day) return [];
  const rows = index.db
    .prepare(
      `select l.rowid link, n.path "from", l.line line from links l join notes n on n.id = l.src
       where l.dest = ? and l.status = 'ok' and l.source != 'property' and l.src != ?
         and exists (select 1 from tasks t where t.note = l.src and t.done = 0)`,
    )
    .all(note.path, note.id) as { link: number; from: string; line: number }[];
  const notes = new Map<string, { lines: string[]; due: Set<number> }>();
  return rows.flatMap((r) => {
    let n = notes.get(r.from);
    if (!n) {
      const text = read(r.from) ?? "";
      const tasks = readTasks(
        r.from,
        text,
        (l) => index.resolver().resolve(l, r.from).to ?? undefined,
      );
      n = {
        lines: text.split(/\r\n?|\n/),
        due: new Set(tasks.filter((t) => !t.done && t.day === day).map((t) => t.line)),
      };
      notes.set(r.from, n);
    }
    const task = n.due.size ? itemLine(n.lines, r.line) : undefined;
    return task !== undefined && n.due.has(task) ? [{ ...r, task }] : [];
  });
}
