// Coming up in To do (docs/smart-table-plan.md, step 9; the table editor's D3): a note's dates in
// its tables' date columns, each with its row, for Today to list those in the next 30 days. A date
// that already has a reminder under its table is left out, so a renewal never shows twice.
import {
  columnKinds,
  type EmptyCells,
  kindDate,
  MOST_EMPTY_CELLS,
  tableCells,
  tooSparse,
} from "./kinds.ts";
import { readTable } from "./reader.ts";
import { tableRecords } from "./records.ts";
import { remindersUnder, reminderTitle } from "./remind.ts";
import { sourceLines, tableLines } from "./transform.ts";

export interface TableDate {
  /** The row's line, counted from 1. */
  line: number;
  /** The table's header line, counted from 1. */
  tableLine: number;
  /** The heading above the table, if any. */
  heading: string | null;
  /** The row's first cell, without its emoji: what the row is. */
  words: string;
  /** The date column's header. */
  header: string;
  /** The date as written in the cell. */
  written: string;
  /** The date, YYYY-MM-DD. */
  day: string;
}

const leadingEmoji =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]️?⃣|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})*(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})*)*)\s*/u;

/** A date column's dates, each with its last day (a range's end), for Overdue. */
export interface ColumnDates {
  header: string;
  /** Zero-based, matching the table editor. */
  column: number;
  /** The heading above the table, if any: a "Birthdays" heading makes a log of its columns. */
  heading: string | null;
  dates: (TableDate & { end: string; row: string })[];
  /** The column's latest day, a reminded date's too: whether the column still looks ahead. */
  latest: string;
}

/** Every date column of the note's tables, in file order, each date with a reminder left out. */
export function tableDateColumns(text: string): ColumnDates[] {
  const lines = tableLines(text);
  if (!lines.size) return [];
  const source = sourceLines(text);
  const headings = new Map(tableRecords(text).map((t) => [t.firstLine, t.heading]));
  const out: ColumnDates[] = [];
  const allowance: EmptyCells = { left: MOST_EMPTY_CELLS };
  for (const [first, last] of lines) {
    const table = readTable(source, first, last);
    if (!table || table.lastLine !== last || table.depth !== 0) continue;
    if (tooSparse(table, allowance)) continue;
    const kinds = columnKinds(tableCells(text, table));
    const dates = kinds.filter((k) => k.kind === "date");
    if (!dates.length) continue;
    const reminded = remindersUnder(text, table);
    for (const column of dates) {
      const found: ColumnDates = {
        header: column.header,
        column: column.column,
        heading: headings.get(table.firstLine) ?? null,
        dates: [],
        latest: "",
      };
      column.cells.forEach((cell, i) => {
        const day = cell.fits ? kindDate(cell.value) : null;
        if (!day) return;
        // A range ("1 Dec → 9 Dec") has passed only once its last day has.
        const to = cell.value.split("→")[1];
        const last = (to !== undefined && kindDate(to.trim())) || day;
        const end = last < day ? day : last;
        if (end > found.latest) found.latest = end;
        const name = kinds[0]?.cells[i]?.value ?? "";
        // Left out once reminded, but still counted above: a reminded date to come keeps its
        // column looking ahead (Codex's acceptance tests).
        if (reminded.has(reminderTitle(name, cell.source))) return;
        // Body rows follow the header and its delimiter line by line.
        const line = table.firstLine + 2 + i;
        found.dates.push({
          line,
          tableLine: table.firstLine,
          heading: headings.get(table.firstLine) ?? null,
          words: name.replace(leadingEmoji, "").trim() || column.header,
          header: column.header,
          written: cell.source.trim(),
          day,
          end,
          row: source.line(line).text,
        });
      });
      out.push(found);
    }
  }
  return out;
}

/** Every date in the note's tables' date columns, in file order, those with a reminder left out. */
export function tableDates(text: string): TableDate[] {
  return datesOf(tableDateColumns(text));
}

/** The dates of a note's date columns, in file order. */
export function datesOf(columns: readonly ColumnDates[]): TableDate[] {
  return columns.flatMap((c) => c.dates).map(({ end: _, row: __, ...d }) => d);
}

/**
 * Headers that name a deadline, so a column whose dates have all passed still looks ahead
 * (docs/decisions.md, "Overdue table dates in To do", 23 November 2026); a log's words win, but
 * not inside a deadline's own phrase (deadlinePhrase), so "Done by" and 完成截止日期 are deadlines.
 */
const deadlineHeader =
  /\b(?:renewals?|renew|due|expiry|expiration|expires?|expiring|deadlines?|(?:done|read|finish(?:ed)?|complete(?:d)?)\s+by)\b|到期|截止|计划|预计/iu;

/** Headers and headings of a log of what happened (read, finished, born): never ahead. */
const pastWords =
  /\b(?:birthdays?|born|birth|anniversary|anniversaries|finished|read|started|completed|done|watched|bought|visited)\b|生日|出生|读完|看完|完成|开始/iu;

/** An overdue date: its row's line as written, and its column (zero-based), to open it to edit. */
export interface OverdueDate extends TableDate {
  row: string;
  column: number;
}

/**
 * What makes an overdue date the same one: the date as written, with its column's header or with its
 * row's words. Either is enough, so renaming the row or the header keeps it (Codex recheck); only a
 * changed date, or both changed at once, lets it go.
 */
export const overdueKeys = (d: { header: string; words: string; written: string }) => [
  `h\u0000${d.header}\u0000${d.written}`,
  `w\u0000${d.words}\u0000${d.written}`,
];

/** Whether a column is a log of what happened (a reading log, a birthday list): never overdue. */
function isLog(c: ColumnDates): boolean {
  // A log's words win ("Finished / Deadline" is a log), except inside a deadline's own phrase:
  // "Done by" and 完成截止日期 are deadlines.
  const own = c.header.replace(deadlinePhrase, " ");
  return pastWords.test(own) || (c.heading !== null && pastWords.test(c.heading));
}

/** Whether a column looks ahead: a deadline header, else a date to come (a log never does). */
function looksAhead(c: ColumnDates, today: string): boolean {
  if (deadlineHeader.test(c.header)) return true;
  return c.latest >= today;
}

/** A deadline's phrase that holds a log's word: taken out before the log's words are looked for. */
const deadlinePhrase =
  /\b(?:done|read|finish(?:ed)?|complete(?:d)?)\s+by\b|(?:完成|读完|看完)?截止/giu;

/**
 * Overdue in To do: the note's table dates before `today`, in columns that look ahead (a date on
 * or after today, or a header naming a deadline; never a log of what happened, such as a reading
 * log or a birthday list), a date with a reminder under its table left out, oldest first. A date
 * stays until its row's date changes: `kept` holds those listed before (overdueKeys), listed again
 * though their column no longer looks ahead.
 */
export function overdueTableDates(
  text: string,
  today: string,
  kept: ReadonlySet<string> = new Set(),
): OverdueDate[] {
  return overdueOf(tableDateColumns(text), today, kept);
}

/** Overdue's dates from a note's date columns as read (overdueTableDates). */
export function overdueOf(
  columns: readonly ColumnDates[],
  today: string,
  kept: ReadonlySet<string> = new Set(),
): OverdueDate[] {
  return columns
    .flatMap((c) => {
      // A log is never listed, even a date kept from before it became one (Codex recheck).
      if (isLog(c)) return [];
      const ahead = looksAhead(c, today);
      return c.dates
        .filter((d) => d.end < today && (ahead || overdueKeys(d).some((k) => kept.has(k))))
        .map(({ end: _, ...d }) => ({ ...d, column: c.column }));
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.line - b.line || a.column - b.column);
}

/** The dates from `today` to `days` days after it, soonest first. */
export function datesWithin<T extends { day: string }>(
  all: readonly T[],
  today: string,
  days: number,
): T[] {
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + days);
  const last = end.toISOString().slice(0, 10);
  return all
    .filter((d) => d.day >= today && d.day <= last)
    .sort((a, b) => a.day.localeCompare(b.day));
}
