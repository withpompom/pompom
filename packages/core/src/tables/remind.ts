import { LEAD_TIME } from "../tasks/lead-time.ts";
import { taskLine } from "../tasks/task-line.ts";
import { columnKinds, kindDate, tableCells } from "./kinds.ts";
import type { LineSource, Table } from "./reader.ts";
import { type Changed, ending, type Refused, sourceLines } from "./transform.ts";

export interface ReminderRows {
  /** The task's actual due day, including a daily note's own-day rule. */
  added: { row: number; line: number; day: string }[];
  skipped: { row: number; line: number }[];
  existing?: number;
}
export type ReminderPlan = (Changed & ReminderRows) | Refused;
export interface RemindOptions {
  /** A column's place, counted from 1, or its header. */
  column: number | string;
  row?: number;
  before?: string;
  today: string;
  ownDay?: string;
}

const task = /^ {0,3}(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+(.*)$/;
const LEAD = new RegExp(`^${LEAD_TIME}\\s+`);
const dayLink = /\s*\[\[Daily\/\d{4}-\d{2}-\d{2}(?:\.md)?(?:\|[^\]]*)?\]\]/g;
const leadingEmoji =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)\s*/u;

function reminderDay(date: string, count: number, unit: string, today: string): string {
  const target = new Date(`${date}T00:00:00Z`);
  if (unit === "m") {
    const day = target.getUTCDate();
    target.setUTCDate(1);
    target.setUTCMonth(target.getUTCMonth() - count);
    const last = new Date(target.getTime());
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    target.setUTCDate(Math.min(day, last.getUTCDate()));
  } else target.setUTCDate(target.getUTCDate() - count * (unit === "w" ? 7 : 1));
  // An enormous lead time still means today, never an invalid day or an extended-year link.
  if (!Number.isFinite(target.getTime()) || target < new Date(`${today}T00:00:00Z`)) return today;
  return target.toISOString().slice(0, 10);
}

/**
 * The table's reminder list: the task lines starting on the first non-blank line after it, each by
 * its words without its day link (the first of the same words kept), with where the list ends.
 */
function reminderList(source: LineSource, table: Table) {
  let first = table.lastLine + 1;
  while (first <= source.lines && !source.line(first).text.trim()) first++;
  let end = first;
  const existing = new Map<string, number>();
  let last = first - 1;
  while (end <= source.lines) {
    const text = source.line(end).text;
    // Only a task at the list's own edge is a reminder; an indented one (a sub-item, or words in a
    // code block under a task) is part of the task above it (Codex recheck).
    const match = /^\S/.test(text) ? task.exec(text) : null;
    if (match) {
      const words = taskWords(match[1] ?? "");
      if (!existing.has(words)) existing.set(words, end);
      last = end;
    } else if (last >= first && /^[ \t]+\S/.test(text)) last = end;
    else if (last >= first && !text.trim()) {
      // A blank line inside a task's own lines: the list goes on only if an indented line follows.
      let next = end + 1;
      while (next <= source.lines && !source.line(next).text.trim()) next++;
      if (next > source.lines || !/^[ \t]+\S/.test(source.line(next).text)) break;
    } else break;
    // An indented line under a task (a sub-item, a wrapped line) is part of it: the list goes on,
    // and new reminders go after it, never between a task and its own lines (Codex and Claude review).
    end++;
  }
  return { first, end: last + 1, existing };
}

/**
 * A task's words as a reminder is matched: without its block anchor, a reminder bracket at its end,
 * its day link or a time written first, so a reminder given a time or a notice still counts; a
 * bracket inside the words stays (Codex review and recheck).
 */
function taskWords(text: string): string {
  return text
    .replace(/\s+\^[\w-]+\s*$/, "")
    .replace(/\s*\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)\s*$/, "")
    .replace(dayLink, "")
    .replace(LEAD, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A row's reminder words: "Renew <first cell without its emoji> (<the date as written>)". */
export function reminderTitle(firstCell: string, written: string): string {
  return `Renew ${firstCell.replace(leadingEmoji, "")} (${written})`.replace(/\s+/g, " ").trim();
}

/** The reminders already under a table, by their words, each with its one-based line. */
export function remindersUnder(file: string, table: Table): Map<string, number> {
  return reminderList(sourceLines(file), table).existing;
}

/** Ordinary tasks under this table, with one splice and no changes to existing words or endings. */
export function remindPlan(file: string, table: Table, o: RemindOptions): ReminderPlan {
  // Only a table at the top level of the note: the list under one in a quote or a list item would
  // break it open (Codex and Claude review).
  const header = file.slice(table.from, file.indexOf("\n", table.from) + 1 || undefined);
  if (table.depth > 0 || /^[ \t]/.test(header))
    return { refused: "Reminders go under a table at the top level of the note." };
  const cells = tableCells(file, table);
  const name = String(o.column).trim();
  const column = /^[-+]?\d+(?:\.\d+)?$/.test(name)
    ? Number(name) - 1
    : cells.header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  if (!Number.isInteger(column) || column < 0 || column >= table.columns)
    return { refused: `No column named ${name}` };
  // As with sorting, an action can use dates even in a table too short to draw a column kind.
  const kinds = columnKinds(cells, { minimum: 1 });
  const dates = kinds[column];
  if (dates?.kind !== "date") return { refused: "That is not a date column." };
  if (o.row !== undefined && (!Number.isInteger(o.row) || o.row < 1 || o.row > table.body.length))
    return { refused: "There is no row at that place." };
  const lead = /^(\d+)([dwm])$/.exec(o.before ?? "1m");
  const count = Number(lead?.[1]);
  if (!lead || !Number.isSafeInteger(count))
    return { refused: "Give the time before as days, weeks or months, such as 2w or 1m." };

  const source = sourceLines(file);
  const { first, end, existing } = reminderList(source, table);
  const hasList = end > first;
  const last = source.line(end - 1);
  const at = hasList ? last.from + last.text.length : table.to;
  const above = source.line(hasList ? end - 1 : table.lastLine);
  const sep =
    /^\r?\n/.exec(file.slice(at))?.[0] ??
    /\r?\n$/.exec(file.slice(0, above.from))?.[0] ??
    ending(file);
  const firstAddedLine = hasList ? end : table.lastLine + 2;
  const result: Changed & ReminderRows = { text: file, changes: [], added: [], skipped: [] };
  const lines: string[] = [];
  for (let i = 0; i < table.body.length; i++) {
    const row = i + 1;
    if (o.row !== undefined && o.row !== row) continue;
    const cell = dates.cells[i];
    const date = cell?.fits ? kindDate(cell.value) : null;
    if (!date) {
      if (o.row !== undefined) return { refused: "That cell does not hold a readable date." };
      continue;
    }
    if (date <= o.today) {
      if (o.row !== undefined) return { refused: "That date has passed." };
      continue;
    }
    const title = reminderTitle(kinds[0]?.cells[i]?.value ?? "", cell?.source ?? "");
    const found = existing.get(title);
    if (found !== undefined) {
      result.skipped.push({ row, line: found });
      if (o.row !== undefined) result.existing = found;
      continue;
    }
    const before = reminderDay(date, count, lead[2] as string, o.today);
    const day = o.ownDay && before <= o.ownDay ? o.ownDay : before;
    const line = firstAddedLine + lines.length;
    lines.push(taskLine(title, o.ownDay && day <= o.ownDay ? {} : { day }));
    result.added.push({ row, line, day });
    existing.set(title, line);
  }
  if (!lines.length) return result;
  let insert = `${sep.repeat(hasList ? 1 : 2)}${lines.join(sep)}`;
  const tail = file.slice(at);
  // Reuse the original break after the insertion. Only supply a missing separator or final break.
  if (!tail) insert += sep;
  else if (!hasList && !/^(?:\r?\n)[ \t]*(?:\r?\n|$)/.test(tail)) insert += sep;
  result.changes = [{ from: at, to: at, insert }];
  result.text = file.slice(0, at) + insert + tail;
  return result;
}
