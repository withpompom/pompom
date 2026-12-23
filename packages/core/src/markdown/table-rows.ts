// A table paragraph's rows as Ask reads them (docs/ask-tables-plan.md, steps 1 to 4): each body row
// as a record of its column names and shown values, with the hashes that bind a citation to it. The
// index, search and the paragraphs are unchanged: only Ask reads a table row by row.

import { createHash } from "node:crypto";
import type { Nodes, Root, Table } from "mdast";
import { tableRecords } from "../tables/records.ts";

/** Where one cell's value is in a row's record, and its column's place, from 1. */
export interface RecordCell {
  column: number;
  from: number;
  to: number;
}

/** A body row of a table, as Ask sends it. */
export interface TableRow {
  /** Its one-based line in the note. */
  line: number;
  /** Its place among the table's body rows, from 0. */
  index: number;
  /** The shown value of each column, in order, an empty cell as "". */
  values: readonly string[];
  /** The hash of `values`: the row, whatever line it is on. */
  hash: string;
  /** "Name: Pet insurance; Renewal date: 2026.09.14": the non-empty cells with their columns' names. */
  record: string;
  /** Where each value is in `record`. */
  cells: readonly RecordCell[];
}

/** A paragraph that is exactly one table, read as rows. */
export interface ParagraphTable {
  /** The paragraph's position in the note. */
  pos: number;
  firstLine: number;
  lastLine: number;
  /** The column names, a blank one as "Column n". */
  columns: readonly string[];
  /** The hash of `columns` in order: which tables a row may be looked for in. */
  table: string;
  /** The body rows holding at least one value. */
  rows: readonly TableRow[];
}

const hashOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/** The record of a row: its non-empty cells as "Column: value", joined by "; ". */
function recordOf(columns: readonly string[], values: readonly string[]) {
  let record = "";
  const cells: RecordCell[] = [];
  columns.forEach((name, i) => {
    const value = (values[i] ?? "").trim();
    if (!value) return;
    if (record) record += "; ";
    record += `${name}: `;
    cells.push({ column: i + 1, from: record.length, to: record.length + value.length });
    record += value;
  });
  return { record, cells };
}

/**
 * The tables of a note's table paragraphs. `text` is the very text `tree` was parsed from; `at`
 * names each paragraph that is one table by its position, matched by node in the tree, never by
 * line (a list item mixing words and a table is not among them).
 */
export function paragraphTables(
  text: string,
  tree: Root,
  at: ReadonlyMap<number, Table>,
): ParagraphTable[] {
  if (at.size === 0) return [];
  // Every table in the order the records are read: depth first, as `tableRecords` walks.
  const all: Table[] = [];
  const walk = (node: Nodes) => {
    if (node.type === "table") all.push(node);
    else if ("children" in node) for (const child of node.children) walk(child as Nodes);
  };
  walk(tree);
  const records = tableRecords(text, tree);
  const out: ParagraphTable[] = [];
  for (const [pos, node] of at) {
    const r = records[all.indexOf(node)];
    if (!r || !node.position) continue;
    const rows: TableRow[] = [];
    r.rows.forEach((row, index) => {
      const values = row.cells.map((c) => c.value.trim());
      if (values.every((v) => v === "")) return;
      rows.push({
        line: row.line,
        index,
        values,
        hash: hashOf(values),
        ...recordOf(r.columns, values),
      });
    });
    out.push({
      pos,
      firstLine: node.position.start.line,
      lastLine: node.position.end.line,
      columns: [...r.columns],
      table: hashOf(r.columns),
      rows,
    });
  }
  return out.sort((a, b) => a.pos - b.pos);
}
