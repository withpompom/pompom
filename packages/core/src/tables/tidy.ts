import type { Align, Row, Table } from "./reader.ts";
import {
  type Change,
  changed,
  delimiter,
  readAlone,
  replaceTable,
  type TableResult,
  tableAt,
  unavailable,
} from "./transform.ts";
import { emoji, emojiPresentation, wide, zeroWidth } from "./width-data.ts";

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
function contains(ranges: readonly number[], code: number): boolean {
  let low = 0,
    high = ranges.length / 2;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (code < (ranges[mid * 2] as number)) high = mid;
    else if (code > (ranges[mid * 2 + 1] as number)) low = mid + 1;
    else return true;
  }
  return false;
}
/** Source width, in columns. Combining-only clusters have no width. */
export function cellWidth(text: string): number {
  let width = 0;
  for (const { segment } of segmenter.segment(text)) {
    let cluster = 0;
    for (const char of segment) {
      const cp = char.codePointAt(0) as number;
      if (cp === 0x200d || cp === 0x2060 || contains(zeroWidth, cp)) continue;
      const pictorial =
        contains(emojiPresentation, cp) || (segment.includes("\ufe0f") && contains(emoji, cp));
      cluster = Math.max(cluster, contains(wide, cp) || pictorial ? 2 : 1);
    }
    width += cluster;
  }
  return width;
}
function padding(word: string, width: number, align: Align): string {
  const spare = Math.max(0, width - cellWidth(word));
  const left = align === "right" ? spare : align === "center" ? Math.floor(spare / 2) : 0;
  return " ".repeat(left + 1) + word + " ".repeat(spare - left + 1);
}
/** Only spaces adjoining existing pipes (and delimiter dashes) change; overflow stays exact. */
export function tidyTable(text: string, first: number): TableResult {
  const table = tableAt(text, first);
  if (!table) return unavailable;
  const insert = tidied(text, table);
  if (insert === null) return { text, changes: [] };
  const checked = replaceTable(text, table, insert);
  if ("refused" in checked) return checked;
  return changed(text, table.from, table.to, insert);
}

/**
 * Tidy a table written on its own (a command's rewrite, a new table), read by the reader alone:
 * the note's own parse judges it once it is put back in place (`replaceTable`).
 */
export function tidyAlone(text: string): TableResult {
  const table = readAlone(text);
  if (!table) return unavailable;
  const insert = tidied(text, table);
  return insert === null ? { text, changes: [] } : changed(text, table.from, table.to, insert);
}

/** The table's lines with their pipes lined up, or null where tabs leave it as it is. */
function tidied(text: string, table: Table): string | null {
  if (text.slice(table.from, table.to).includes("\t")) return null;
  const rows = [table.header, ...table.body];
  const widths = table.align.map((a) => 3 + (a === "center" ? 2 : a ? 1 : 0));
  for (const row of rows)
    for (let i = 0; i < Math.min(row.cells.length, table.columns); i++) {
      const c = row.cells[i] as Row["cells"][number];
      widths[i] = Math.max(widths[i] ?? 3, cellWidth(text.slice(c.textFrom, c.textTo)));
    }
  const editsFor = (row: Row, minimal: boolean, alignment = false): Change[] => {
    const edits: Change[] = [];
    for (let i = 0; i < Math.min(row.cells.length, table.columns); i++) {
      const c = row.cells[i] as Row["cells"][number];
      const align = table.align[i] ?? null;
      const value = alignment
        ? delimiter(align, minimal ? undefined : widths[i])
        : text.slice(c.textFrom, c.textTo);
      let insert = minimal ? ` ${value} ` : padding(value, widths[i] ?? 3, align);
      // No pipe at an outside edge: those spaces are not ours to change.
      if (i === 0 && !row.leadingPipe) insert = text.slice(c.from, c.textFrom) + insert.trimStart();
      if (i === row.cells.length - 1 && !row.trailingPipe)
        insert = insert.trimEnd() + text.slice(c.textTo, c.to);
      edits.push({ from: c.from, to: c.to, insert });
    }
    return edits;
  };
  const apply = (source: string, edits: Change[], base = 0) => {
    for (const e of [...edits].reverse())
      source = source.slice(0, e.from - base) + e.insert + source.slice(e.to - base);
    return source;
  };
  const allRows = [table.header, table.delimiter, ...table.body];
  const tooWide = allRows.some((row) => {
    const line = apply(
      text.slice(row.contentFrom, row.to),
      editsFor(row, false, row === table.delimiter),
      row.contentFrom,
    );
    return cellWidth(line.trimStart()) > 200;
  });
  const edits = allRows.flatMap((row) => editsFor(row, tooWide, row === table.delimiter));
  return apply(text.slice(table.from, table.to), edits, table.from);
}
