// The table map (docs/table-editor-plan.md, "What the editor knows about a table"): where core's
// parse found each row and cell of a table, sent beside its drawing in the render map, in the
// editor's positions. The browser's reader is checked against it whenever a fresh drawing comes:
// if the two disagree, the table is not edited cell by cell. Browser-safe, like the reader.

import { type Align, splitsAt, type Table } from "./reader.ts";

/** A cell as core's parse found it: between its pipes, and its words without the edge spaces. */
export interface MapCell {
  from: number;
  to: number;
  textFrom: number;
  textTo: number;
}

/** A row: its whole line (prefix included) and its cells, overflow cells too, as written. */
export interface MapRow {
  from: number;
  to: number;
  cells: MapCell[];
}

/** A table's lines as either reader has them, enough to compare them. */
export interface TableShape {
  delimiter: { from: number; to: number };
  rows: MapRow[];
}

/**
 * What the render map carries for a table: its columns, their alignment, its rows and a digest of
 * where every row and cell is, counted from the table's start. A digest, not the positions: a
 * 400-row table of 12 columns would otherwise add about 100 KB to every render, and the browser's
 * reader has the positions already; it only needs to know that core reads them the same.
 */
export interface TableMap {
  /** The header's cell count. */
  columns: number;
  align: Align[];
  /** The header and the body rows. */
  rows: number;
  digest: string;
}

/** The digest of a table's shape: FNV-1a over every position, from the header line's start. */
export function digestOf(shape: TableShape): string {
  const base = shape.rows[0]?.from ?? 0;
  let h = 0x811c9dc5;
  const add = (n: number) => {
    let v = n - base + 1;
    do {
      h ^= v & 0xff;
      h = Math.imul(h, 0x01000193) >>> 0;
      v = Math.floor(v / 256);
    } while (v > 0);
    h ^= 0xfe;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  add(shape.delimiter.from);
  add(shape.delimiter.to);
  for (const row of shape.rows) {
    add(row.from);
    add(row.to);
    add(-1 + base + row.cells.length);
    for (const c of row.cells) {
      add(c.from);
      add(c.to);
      add(c.textFrom);
      add(c.textTo);
    }
  }
  return h.toString(36);
}

/** The map of a table as the browser's reader has it, to set beside core's. */
export function mapOf(table: Table): TableMap {
  return {
    columns: table.columns,
    align: table.align,
    rows: table.body.length + 1,
    digest: digestOf({ delimiter: table.delimiter, rows: [table.header, ...table.body] }),
  };
}

const isSpace = (c: number) => c === 32 || c === 9;

/**
 * A cell's edges from where the parse puts it: a cell's range starts at its own leading pipe, if it
 * has one, and ends at the next pipe; the row's last runs over its trailing pipe. Between the
 * pipes, and the words trimmed; an empty cell's words are a point after one space, as the reader
 * has them.
 */
export function mapCell(text: string, from: number, to: number, last: boolean): MapCell {
  const a = splitsAt(text, from) ? from + 1 : from;
  let z = to;
  if (last) {
    while (z > a && isSpace(text.charCodeAt(z - 1))) z--;
    if (z - 1 >= a && splitsAt(text, z - 1)) z--;
  }
  let ta = a;
  let tz = z;
  while (ta < tz && isSpace(text.charCodeAt(ta))) ta++;
  while (tz > ta && isSpace(text.charCodeAt(tz - 1))) tz--;
  if (ta === tz) {
    ta = Math.min(a + 1, z);
    tz = ta;
  }
  return { from: a, to: z, textFrom: ta, textTo: tz };
}

/** Whether the browser's reading of a table is core's, cell for cell. */
export function mapAgrees(table: Table, map: TableMap): boolean {
  const mine = mapOf(table);
  return (
    mine.columns === map.columns &&
    mine.rows === map.rows &&
    mine.align.join() === map.align.join() &&
    mine.digest === map.digest
  );
}
