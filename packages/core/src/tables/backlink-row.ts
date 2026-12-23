// A backlink written in a table's row (docs/smart-table-plan.md, section 5): the row as label and
// value pairs, so Backlinks, the terminal and agents show "a row in Renewals" and its words, never
// the whole table's pipes.
import type { Root } from "mdast";
import type { SearchIndex } from "../search/store.ts";
import { sha256 } from "../write/records.ts";
import { readRow } from "./reader.ts";
import { type TableRecordRow, tableRecords } from "./records.ts";

export interface BacklinkRow {
  /** The table's heading, when it has one; otherwise the note's title says where it is. */
  heading: string | null;
  /** The row's other cells, each with its column's name; the cell holding only the link left out. */
  cells: { header: string; value: string }[];
}

/** A note's table rows by their one-based line, read once. */
interface NoteRows {
  text: string;
  rows: Map<number, { heading: string | null; row: TableRecordRow }>;
  lineStarts: number[];
}

function noteRows(text: string, parsed?: Root): NoteRows {
  const plain = text.normalize("NFC").replace(/\r\n?/g, "\n");
  const rows = new Map<number, { heading: string | null; row: TableRecordRow }>();
  for (const t of tableRecords(plain, parsed))
    for (const row of t.rows) rows.set(row.line, { heading: t.heading, row });
  const lineStarts = [0];
  for (let i = plain.indexOf("\n"); i >= 0; i = plain.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  return { text: plain, rows, lineStarts };
}

function rowAt(note: NoteRows, line: number, raw: string): BacklinkRow | undefined {
  const found = note.rows.get(line);
  const start = note.lineStarts[line - 1];
  if (!found || start === undefined) return undefined;
  // The cells as written, to know which one holds only this link (its words alone may also be
  // another cell's plain words, which stays).
  const end = note.text.indexOf("\n", start);
  const lineText = note.text.slice(start, end < 0 ? undefined : end);
  const written = readRow(lineText, start, found.row.cells.length).cells;
  const only = (column: number) => {
    const c = written[column - 1];
    if (!c) return false;
    const src = note.text.slice(c.textFrom, c.textTo).trim();
    return src === `[[${raw}]]` || src === `![[${raw}]]`;
  };
  const cells = found.row.cells
    .filter((c) => c.value.trim() !== "" && !only(c.column))
    .map((c) => ({ header: c.header, value: c.value.trim() }));
  // Nothing but the link: the row says nothing more than its paragraph would.
  if (!cells.length) return undefined;
  return { heading: found.heading, cells };
}

/**
 * The row at one-based `line` of `text`, when that line is a table's body row; `raw` is the link
 * written there (a cell holding only it is left out: the note it names is the one being looked
 * at). Empty cells are left out too.
 */
export function backlinkRow(
  text: string,
  line: number,
  raw: string,
  parsed?: Root,
): BacklinkRow | undefined {
  return rowAt(noteRows(text, parsed), line, raw);
}

/**
 * Every form Backlinks may show of each table row in `text`: for each link written alone in one or
 * more of a row's cells, the row with all those cells left out together, as `rowAt` shows it under
 * that link (Codex review: a row naming the same note in two cells shows without both). For the
 * private-copy check, which fingerprints each form.
 */
export function backlinkRowForms(text: string, parsed?: Root): string[] {
  const note = noteRows(text, parsed);
  const out: string[] = [];
  for (const [line] of note.rows) {
    const start = note.lineStarts[line - 1];
    if (start === undefined) continue;
    const end = note.text.indexOf("\n", start);
    const lineText = note.text.slice(start, end < 0 ? undefined : end);
    const raws = new Set<string>();
    for (const c of readRow(lineText, start).cells) {
      const m = /^!?\[\[([^\n]*)\]\]$/.exec(note.text.slice(c.textFrom, c.textTo).trim());
      if (m?.[1] !== undefined) raws.add(m[1]);
    }
    for (const raw of raws) {
      const row = rowAt(note, line, raw);
      if (row) out.push(backlinkRowWords(row));
    }
  }
  return out;
}

/** A row's pairs as one line of words: "Renewal date 2027.04.28 · Type ID". */
export function backlinkRowWords(row: BacklinkRow): string {
  return row.cells.map((c) => `${c.header} ${c.value}`).join(" · ");
}

export type RowOfBacklink = (b: {
  id: number;
  path: string;
  raw: string;
  line: number;
  source: string;
  embed: number;
}) => { row: { in: string; cells: BacklinkRow["cells"] }; text: string } | undefined;

/**
 * Backlinks written in tables' rows, for one answer (smart tables, step 8). The index says which
 * lines are tables' body rows, so only those notes are read, each once; a note's text is used only
 * when it is the very text the index read (its hash), so a row added above since, or another file
 * at the same path, never puts another row's words under this link (Codex and Claude review).
 */
export function backlinkRows(
  idx: SearchIndex,
  read: (path: string) => string | undefined,
): RowOfBacklink {
  const notes = new Map<string, { title: string; rows: NoteRows } | null>();
  const title = idx.db.prepare("select title, hash from notes where id = ?");
  return (b) => {
    if (b.source === "property" || b.embed === 1 || !idx.inTable(b.id, b.line)) return undefined;
    let note = notes.get(b.path);
    if (note === undefined) {
      note = null;
      const text = read(b.path);
      const known = title.get(b.id) as { title: string; hash: string | null } | undefined;
      if (text !== undefined && known?.hash && sha256(Buffer.from(text, "utf8")) === known.hash)
        note = { title: known.title, rows: noteRows(text) };
      notes.set(b.path, note);
    }
    if (!note) return undefined;
    const row = rowAt(note.rows, b.line, b.raw);
    if (!row) return undefined;
    return {
      row: { in: row.heading ?? note.title, cells: row.cells },
      text: backlinkRowWords(row),
    };
  };
}
