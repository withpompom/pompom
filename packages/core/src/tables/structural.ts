import type { Row, Table } from "./reader.ts";
import { tidyAlone } from "./tidy.ts";
import { ending, replaceTable, rowPrefix, type TableResult } from "./transform.ts";

/** Write real cells with outer pipes; keep each overflow cell's exact bytes after them. */
export function writeRow(text: string, row: Row, real: string[], overflow: string[] = []): string {
  const safe = real.map((value) => {
    // A final backslash must not escape the following pipe. Existing edge tabs/spaces stay.
    const left = /^[ \t]/.test(value) ? "" : " ";
    const right = /[ \t]$/.test(value) ? "" : " ";
    return left + value + right;
  });
  // An unpadded overflow cell may end in a backslash. Adding a pipe there would become
  // part of its value; keep the original open edge instead of changing or padding it.
  const close = overflow.length > 0 && !row.trailingPipe ? "" : "|";
  return `${rowPrefix(text, row)}|${[...safe, ...overflow].join("|")}${close}`;
}

/** Tidy the structural edit, then return just one replacement against the original note. */
export function finish(text: string, table: Table, rows: string[]): TableResult {
  const insert = rows.join(ending(text));
  const tidied = tidyAlone(insert);
  return "refused" in tidied ? tidied : replaceTable(text, table, tidied.text, true);
}
