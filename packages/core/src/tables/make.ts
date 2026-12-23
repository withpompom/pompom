import { literalCell } from "./cells.ts";
import { prefixOf } from "./reader.ts";
import { tidyAlone, tidyTable } from "./tidy.ts";
import {
  changed,
  ending,
  outsideChanged,
  outsideSame,
  sourceLines,
  type TableResult,
  tableAt,
  tableLines,
  unavailable,
} from "./transform.ts";

/** Make a table on an empty line. `first` is that line's UTF-16 start offset. */
export function makeTable(text: string, first: number): TableResult {
  if (
    !Number.isInteger(first) ||
    first < 0 ||
    first > text.length ||
    (first > 0 && text[first - 1] !== "\n")
  )
    return unavailable;
  const source = sourceLines(text);
  let n = 1;
  while (n <= source.lines && source.line(n).from < first) n++;
  const line = source.line(n);
  const prefix = line.text;
  if (line.from !== first || prefix.slice(prefixOf(prefix).end).trim()) return unavailable;
  // Inserting on a blank line that terminates another table must not join that table.
  for (const last of tableLines(text).values()) if (last === n - 1) return outsideChanged;
  const eol = ending(text);
  const raw = [`${prefix}|  |  |  |`, `${prefix}| --- | --- | --- |`, `${prefix}|  |  |  |`].join(
    eol,
  );
  const tidied = tidyAlone(raw);
  if ("refused" in tidied) return tidied;
  const to = first + line.text.length;
  const hasFollowing = n < source.lines && text.slice(to).replace(/^\r?\n/, "").length > 0;
  const next = source.line(n + 1).text;
  const gap = hasFollowing && next.slice(prefixOf(next).end).trim() ? eol + prefix : "";
  // The table goes on the line as it is, unless the words above would take its lines in (a list
  // item as its lazy continuation): then after a blank line, with the same quote marks. Either
  // way, everything outside it must read as before, judged by core's parse.
  const place = (before: string) => {
    const result = changed(text, first, to, before + tidied.text + gap);
    const at = first + before.length;
    const table = tableAt(result.text, at);
    const ok =
      table?.columns === 3 &&
      table.body.length === 1 &&
      table.to === at + tidied.text.length &&
      outsideSame(text, result.text, first, to);
    return ok ? { result, table } : null;
  };
  const above = n > 1 ? source.line(n - 1).text : "";
  const made = place("") ?? (above.slice(prefixOf(above).end).trim() ? place(prefix + eol) : null);
  if (!made) return outsideChanged;
  const { result, table } = made;
  const cell = table.header.cells[0];
  if (!cell) return outsideChanged;
  result.selection = { anchor: cell.textFrom };
  return result;
}

/** Strict quoted-field reader shared by TSV and CSV; quoted line endings remain in the value. */
function fields(text: string, separator: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  let separated = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
    } else if (c === separator) {
      separated = true;
      row.push(field);
      field = "";
      closed = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      closed = false;
    } else if (c === '"' && !field && !closed) quoted = true;
    else {
      if (closed || c === '"') return null;
      field += c;
    }
  }
  if (quoted || !separated) return null;
  if (field || row.length || closed || !/[\r\n]$/.test(text)) {
    row.push(field);
    rows.push(row);
  }
  const count = rows[0]?.length;
  return count && count > 1 && rows.every((row) => row.length === count) ? rows : null;
}
/** Convert standalone tab/comma-separated text. Changes apply to the supplied text (or joined lines). */
export function tableFromLines(lines: string | readonly string[]): TableResult {
  const source = typeof lines === "string" ? lines : lines.join("\n");
  const rows = fields(source, "\t") ?? fields(source, ",");
  if (!rows) return unavailable;
  const rendered = rows.map((row) => `| ${row.map(literalCell).join(" | ")} |`);
  rendered.splice(1, 0, `| ${(rows[0] ?? []).map(() => "---").join(" | ")} |`);
  const tidied = tidyTable(rendered.join(ending(source)), 0);
  return "refused" in tidied ? tidied : changed(source, 0, source.length, tidied.text);
}

/**
 * Turn lines of tab- or comma-separated text in a note into a table (a paste of cells on an empty
 * line, docs/table-editor-plan.md, "Making tables"): lines `first` to `last` (counted from 1), at
 * the top level, each cell written by `literalCell`, the first line the header. Like `makeTable`,
 * the table goes after a blank line where the words above would take it in, and before one where
 * words follow; everything outside it must read as before.
 */
export function convertLines(text: string, first: number, last: number): TableResult {
  const source = sourceLines(text);
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 1 ||
    last < first ||
    last > source.lines
  )
    return unavailable;
  const from = source.line(first).from;
  const to = source.line(last).from + source.line(last).text.length;
  for (let n = first; n <= last; n++) {
    const line = source.line(n).text;
    if (!line.trim() || prefixOf(line).end > 0)
      return { refused: "Only lines of cells at the note's top level become a table" };
  }
  for (const end of tableLines(text).values())
    if (end >= first - 1 && end <= last) return outsideChanged;
  const made = tableFromLines(text.slice(from, to).replace(/\r\n/g, "\n"));
  if ("refused" in made)
    return { refused: "These lines are not cells separated by tabs or commas" };
  const eol = ending(text);
  const tableText = made.text.split("\n").join(eol);
  const rows = tableText.split(eol).length - 1;
  const following = last < source.lines && source.line(last + 1).text.trim() !== "";
  const gap = following ? eol : "";
  const place = (before: string) => {
    const result = changed(text, from, to, before + tableText + gap);
    const at = from + before.length;
    const table = tableAt(result.text, at);
    const ok =
      table?.body.length === rows - 1 &&
      table.to === at + tableText.length &&
      outsideSame(text, result.text, from, to);
    return ok ? { result, table } : null;
  };
  const above = first > 1 ? source.line(first - 1).text : "";
  const done = place("") ?? (above.trim() ? place(eol) : null);
  if (!done) return outsideChanged;
  const cell = done.table.header.cells[0];
  if (cell) done.result.selection = { anchor: cell.textFrom };
  return done.result;
}
