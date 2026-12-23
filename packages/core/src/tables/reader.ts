// The table reader (docs/table-editor-plan.md, "What the editor knows about a table"): a small reader
// of a table's own lines that knows only cell boundaries, `\|` escapes and line prefixes. It runs in
// the browser on every change to a table being edited, so it must stay browser-safe: no Node
// imports, nothing from core's parser (which imports `node:crypto`). Core's render map stays the
// judge of what a table is; this reader is checked against it once the map carries tables (plan,
// order of work, step 5).
//
// Positions are the caller's: each line comes with its `from`, and every range returned counts from
// there, so a CodeMirror `Text` can be read directly (its `line(n)` has `from` and `text`).

/** A column's alignment, from the alignment row's colons. */
export type Align = "left" | "center" | "right" | null;

/** One cell of a row. */
export interface Cell {
  /** Between its pipes (or the line's content edge where there is no pipe). */
  from: number;
  to: number;
  /** Its words: the cell without the spaces and tabs at its edges. An empty cell is a point. */
  textFrom: number;
  textTo: number;
  /** Past the header's cell count: in the file, not drawn (GFM drops them). */
  overflow: boolean;
}

/** One row (one line) of a table. */
export interface Row {
  /** The line, prefix included. */
  from: number;
  to: number;
  /** Where the row's own content starts, after its prefix (`>` marks). */
  contentFrom: number;
  leadingPipe: boolean;
  trailingPipe: boolean;
  cells: Cell[];
}

export interface Table {
  /** From the header line's start to the last row's end. */
  from: number;
  to: number;
  /** The 1-based line numbers of the header and the last row. */
  firstLine: number;
  lastLine: number;
  /** How many `>` marks every line carries (0 for a top-level table). */
  depth: number;
  header: Row;
  delimiter: Row;
  align: Align[];
  body: Row[];
  /** The header's cell count: the table's columns. */
  columns: number;
}

/** Where lines come from: a CodeMirror `Text` fits as it is (`{ lines, line }`). */
export interface LineSource {
  readonly lines: number;
  line(n: number): { from: number; text: string };
}

/** A string read as lines, for tests and the terminal. */
export function linesOf(text: string): LineSource {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return {
    lines: starts.length,
    line(n: number) {
      const from = starts[n - 1] ?? 0;
      const next = starts[n];
      const to = next === undefined ? text.length : next - 1;
      return { from, text: text.slice(from, to) };
    },
  };
}

const isSpace = (c: number) => c === 32 || c === 9;

/** Whether the character at `i` is a pipe that splits a cell: not after an odd run of backslashes. */
export function splitsAt(text: string, i: number): boolean {
  if (text.charCodeAt(i) !== 124) return false;
  let n = 0;
  for (let j = i - 1; j >= 0 && text.charCodeAt(j) === 92; j--) n++;
  return n % 2 === 0;
}

/** The `>` marks at a line's start: how many, and where the content after them starts. */
export function prefixOf(text: string): { depth: number; end: number } {
  let i = 0;
  let depth = 0;
  for (;;) {
    let j = i;
    let spaces = 0;
    while (j < text.length && text.charCodeAt(j) === 32 && spaces < 3) {
      j++;
      spaces++;
    }
    if (text.charCodeAt(j) !== 62) break;
    j++;
    if (text.charCodeAt(j) === 32) j++;
    i = j;
    depth++;
  }
  return { depth, end: i };
}

/** Read one line as a table row: its cells, by unescaped pipes. */
export function readRow(text: string, from: number, columns?: number): Row {
  const { end } = prefixOf(text);
  let start = end;
  let stop = text.length;
  while (start < stop && isSpace(text.charCodeAt(start))) start++;
  while (stop > start && isSpace(text.charCodeAt(stop - 1))) stop--;
  const pipes: number[] = [];
  for (let i = start; i < stop; i++) if (splitsAt(text, i)) pipes.push(i);
  const leadingPipe = pipes[0] === start;
  const trailingPipe = pipes.length > 0 && pipes[pipes.length - 1] === stop - 1 && stop - 1 > start;
  // The cells' edges: after a leading pipe, before a trailing one, and every pipe between.
  const edges: [number, number][] = [];
  let cellStart = leadingPipe ? start + 1 : start;
  for (const p of pipes) {
    if (p === start && leadingPipe) continue;
    if (p === stop - 1 && trailingPipe) break;
    edges.push([cellStart, p]);
    cellStart = p + 1;
  }
  // The last cell runs to the trailing pipe, or to the line's end.
  edges.push([cellStart, trailingPipe ? stop - 1 : stop]);
  // `|` alone, or nothing: no cells.
  if (stop === start || (stop - start === 1 && leadingPipe)) edges.length = 0;
  const cells: Cell[] = edges.map(([a, z], k) => {
    let ta = a;
    let tz = z;
    while (ta < tz && isSpace(text.charCodeAt(ta))) ta++;
    while (tz > ta && isSpace(text.charCodeAt(tz - 1))) tz--;
    // An empty cell's words are a point: after one space if there is one, so typing gives `| x |`.
    if (ta === tz) {
      ta = Math.min(a + 1, z);
      tz = ta;
    }
    return {
      from: from + a,
      to: from + z,
      textFrom: from + ta,
      textTo: from + tz,
      overflow: columns !== undefined && k >= columns,
    };
  });
  return {
    from,
    to: from + text.length,
    contentFrom: from + end,
    leadingPipe,
    trailingPipe,
    cells,
  };
}

const DELIMITER_CELL = /^:?-+:?$/;

/** Whether a line has a pipe that splits cells, after its prefix. */
function hasPipe(text: string): boolean {
  for (let i = prefixOf(text).end; i < text.length; i++) if (splitsAt(text, i)) return true;
  return false;
}

function alignOf(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : right ? "right" : left ? "left" : null;
}

/**
 * A line that starts another block, and so ends a table (GFM: a table ends at a blank line or the
 * start of another block). Pompom's block id line (`^id`) ends it too. Core's map is the judge; the
 * two readers are compared over the table corpus (plan, step 5).
 */
function endsTable(content: string): boolean {
  const t = content.replace(/^ {0,3}/, "");
  if (!t.trim()) return true;
  return (
    /^#{1,6}(?:[ \t]|$)/.test(t) ||
    /^>/.test(t) ||
    /^(?:```|~~~)/.test(t) ||
    /^[-*+][ \t]/.test(t) ||
    /^\d{1,9}[.)][ \t]/.test(t) ||
    /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(t) ||
    /^\^[\w-]+[ \t]*$/.test(t)
  );
}

/**
 * Read the table whose header is line `first` (1-based), or null if no table starts there: a header
 * row and an alignment row (with a pipe) of the same number of cells, then body rows until a blank
 * line or another block, and never past line `limit` (core's parse knows where a table ends; the
 * browser's reader alone does not). Every line keeps the header's `>` depth.
 */
export function readTable(src: LineSource, first: number, limit = src.lines): Table | null {
  if (first < 1 || first + 1 > src.lines) return null;
  const h = src.line(first);
  const d = src.line(first + 1);
  const depth = prefixOf(h.text).depth;
  if (prefixOf(d.text).depth !== depth) return null;
  // GFM needs a pipe in the alignment row; a one-column header may go without (`A` over `--- |`).
  if (!hasPipe(d.text)) return null;
  if (endsTable(h.text.slice(prefixOf(h.text).end))) return null;
  // `- | -` is a list item before it is an alignment row.
  if (endsTable(d.text.slice(prefixOf(d.text).end))) return null;
  const header = readRow(h.text, h.from);
  const delimiter = readRow(d.text, d.from);
  const columns = header.cells.length;
  if (columns === 0 || delimiter.cells.length !== columns) return null;
  const align: Align[] = [];
  for (const c of delimiter.cells) {
    const word = d.text.slice(c.textFrom - d.from, c.textTo - d.from);
    if (!DELIMITER_CELL.test(word)) return null;
    align.push(alignOf(word));
  }
  const body: Row[] = [];
  let n = first + 2;
  const end = Math.min(src.lines, limit);
  for (; n <= end; n++) {
    const line = src.line(n);
    const p = prefixOf(line.text);
    if (p.depth !== depth) break;
    if (endsTable(line.text.slice(p.end))) break;
    body.push(readRow(line.text, line.from, columns));
  }
  const last = body.length ? (body[body.length - 1] as Row) : delimiter;
  return {
    from: header.from,
    to: last.to,
    firstLine: first,
    lastLine: n - 1,
    depth,
    header,
    delimiter,
    align,
    body,
    columns,
  };
}

/** A table's rows as the drawing has them: the header is row 0, the body rows 1 and on. */
export function rowOf(table: Table, row: number): Row | undefined {
  return row === 0 ? table.header : table.body[row - 1];
}

/** How many rows the drawing has: the header and the body. */
export const rowCount = (table: Table) => table.body.length + 1;

/**
 * A cell by its row and column. A short row's missing cell has no range in the file: `missing`
 * then says where its text would go once written (`cellWrite`).
 */
export function cellOf(
  table: Table,
  row: number,
  col: number,
): { cell: Cell; missing: false } | { at: number; missing: true } | null {
  const r = rowOf(table, row);
  if (!r || col < 0 || col >= table.columns) return null;
  const cell = r.cells[col];
  if (cell) return { cell, missing: false };
  return { at: r.to, missing: true };
}

/**
 * The text to write so that a short row gains the cells up to `col`, holding `text` in it: where
 * to insert it, what, and where the text starts within what is inserted.
 */
export function cellWrite(
  rowText: string,
  row: Row,
  col: number,
  text: string,
): { at: number; insert: string; textAt: number } {
  const have = row.cells.length;
  const blanks = Math.max(0, col - have);
  let insert = "";
  let trimmed = rowText.length;
  while (trimmed > 0 && isSpace(rowText.charCodeAt(trimmed - 1))) trimmed--;
  const at = row.from + trimmed;
  if (row.trailingPipe || have === 0) {
    if (have === 0 && !row.leadingPipe) insert += "|";
    for (let i = 0; i < blanks; i++) insert += "  |";
    insert += " ";
    const textAt = insert.length;
    insert += `${text} |`;
    return { at, insert, textAt };
  }
  for (let i = 0; i < blanks; i++) insert += " | ";
  insert += " | ";
  const textAt = insert.length;
  insert += text;
  return { at, insert, textAt };
}

/** The column whose cell holds `pos` (between its pipes, edges included), or -1. */
export function columnAt(row: Row, pos: number): number {
  for (let k = 0; k < row.cells.length; k++) {
    const c = row.cells[k] as Cell;
    if (pos >= c.from && pos <= c.to) return k;
  }
  return -1;
}

/** The row (as the drawing counts them) whose line holds `pos`, or -1; the alignment row is -1. */
export function rowAt(table: Table, pos: number): number {
  if (pos >= table.header.from && pos <= table.header.to) return 0;
  for (let k = 0; k < table.body.length; k++) {
    const r = table.body[k] as Row;
    if (pos >= r.from && pos <= r.to) return k + 1;
  }
  return -1;
}

/** Each pipe that would split a cell in `text`, written with one more backslash: `|` becomes `\|`. */
export function escapePipes(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (splitsAt(text, i)) out += "\\";
    out += text[i];
  }
  return out;
}

/** An edit to a line of a table, in the line's own positions (`from` counted with the line). */
export interface LineEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * Edits to one row's line, kept to the row's cells (docs/table-editor-plan.md, "The pipe rule"): an
 * empty cell at the edge of a row written without outer pipes would vanish (` | b` reads as one
 * cell), so that row gets its outer pipes in the same edit (`|  | b |`). `shift` is how far the
 * row's cells moved right (2 when a leading pipe went in). Null when even so the row's cells
 * would change. Positions are absolute: `from` is the line's start.
 */
export function keepCells(
  text: string,
  from: number,
  edits: LineEdit[],
): { edits: LineEdit[]; shift: number } | null {
  const apply = (list: LineEdit[]) => {
    let out = "";
    let at = 0;
    for (const e of [...list].sort((a, b) => a.from - b.from)) {
      out += text.slice(at, e.from - from) + e.insert;
      at = e.to - from;
    }
    return out + text.slice(at);
  };
  const before = readRow(text, from);
  const count = (t: string) => readRow(t, from).cells.length;
  if (count(apply(edits)) === before.cells.length) return { edits, shift: 0 };
  if (before.leadingPipe && before.trailingPipe) return null;
  // Where the row's content starts and ends, as the reader trims it.
  const { end } = prefixOf(text);
  let start = end;
  let stop = text.length;
  while (start < stop && isSpace(text.charCodeAt(start))) start++;
  while (stop > start && isSpace(text.charCodeAt(stop - 1))) stop--;
  const list = edits.map((e) => ({ ...e }));
  const add = (pos: number, s: string, first: boolean) => {
    const abs = from + pos;
    // Joined to an edit that starts (or ends) there, so no two changes meet at one place.
    const joined = list.find((e) => (first ? e.from === abs : e.to === abs));
    if (joined) joined.insert = first ? s + joined.insert : joined.insert + s;
    else list.push({ from: abs, to: abs, insert: s });
  };
  if (!before.leadingPipe) add(start, "| ", true);
  if (!before.trailingPipe) add(stop, " |", false);
  if (count(apply(list)) !== before.cells.length) return null;
  return { edits: list.sort((a, b) => a.from - b.from), shift: before.leadingPipe ? 0 : 2 };
}
