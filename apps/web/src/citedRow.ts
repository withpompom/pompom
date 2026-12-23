// A citation of a table's row (docs/ask-tables-plan.md, step 3): where it opens, and the cells it
// rests on, lit with the peek's highlight. The row travels in the address as its table's header line
// and its own line, with each cited cell's column and the words cited in it, as core worked them out
// (`quotedCells`): `row=12-15;1:Pet%20insurance;3:Insurance`. The words are found again in the cell
// as drawn, whose text need not be the shown value character for character (a line break, a
// footnote's mark, maths), and only where they are there once: a row changed since the answer, or
// another row in its place, lights nothing. Nothing is written in the note.

import { wordsOnce } from "./peekWords.ts";

/** A cited cell: its column, from 1, and the words cited in it. */
export interface CitedCell {
  column: number;
  text: string;
}

/**
 * A table's row a citation rests on: the table's header line, the row's line, the cells cited, and
 * the hash of the row's line as written when answered (`lineHash`), when known.
 */
export interface CitedRow {
  table: number;
  line: number;
  cells: CitedCell[];
  hash?: string;
  /**
   * A cell to open ready to edit once the row is found (Overdue's table dates in To do,
   * docs/decisions.md, 23 November 2026), in place of lighting the row: its column (zero-based)
   * and that column's header as written, checked against the table as drawn. `again` makes a second
   * press of the same entry a new address, so it opens the cell again.
   */
  edit?: CellToEdit;
}

/** The cell an address opens to edit (CitedRow.edit). */
export interface CellToEdit {
  column: number;
  header: string;
  again?: string;
}

/**
 * A short hash of a row's line as written (FNV-1a, 32 bits): the row is lit only where a line of
 * the table is still that line, so another row moved to its place lights nothing (Codex review).
 */
export function lineHash(text: string): string {
  let h = 0x811c9dc5;
  for (const ch of text.replace(/\r$/, "")) {
    const c = ch.codePointAt(0) as number;
    h ^= c & 0xffff;
    h = Math.imul(h, 0x01000193);
    if (c > 0xffff) {
      h ^= c >>> 16;
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The most cells an address carries, and the most characters of each: a quotation is short. */
const MAX_CELLS = 32;
const MAX_TEXT = 300;

/** The row as the address carries it. */
export function rowParam(r: CitedRow): string {
  const cells = r.cells
    .slice(0, MAX_CELLS)
    .map(
      (c) => `;${c.column}:${encodeURIComponent(Array.from(c.text).slice(0, MAX_TEXT).join(""))}`,
    );
  const edit = r.edit
    ? `@${r.edit.column},${encodeURIComponent(Array.from(r.edit.header).slice(0, MAX_TEXT).join(""))}${
        r.edit.again ? `,${r.edit.again}` : ""
      }`
    : "";
  return `${r.table}-${r.line}${r.hash ? `~${r.hash}` : ""}${edit}${cells.join("")}`;
}

const whole = (s: string | undefined) => (s && /^\d{1,7}$/.test(s) ? Number(s) : Number.NaN);

/** The row an address names, or null when it names none that could be. */
export function parseRow(s: string | null | undefined): CitedRow | null {
  if (!s) return null;
  const [placeEdit = "", ...rest] = s.split(";");
  // The cell to edit, after the place: `@`, its column, its header encoded (no `;`, `~`, `@` or
  // `,` in it, an empty header allowed) and a press's own mark: `@2,Renewal,k3x9`.
  const [place = "", editPart, ...extraEdit] = placeEdit.split("@");
  if (extraEdit.length) return null;
  let edit: CellToEdit | undefined;
  if (editPart !== undefined) {
    const [c, h, again, ...over] = editPart.split(",");
    const column = whole(c);
    if (over.length || !(column >= 0) || h === undefined) return null;
    if (again !== undefined && !/^[0-9a-z]{1,12}$/.test(again)) return null;
    let header: string;
    try {
      header = decodeURIComponent(h);
    } catch {
      return null;
    }
    header = Array.from(header).slice(0, MAX_TEXT).join("");
    edit = { column, header, ...(again ? { again } : {}) };
  }
  const [head = "", hash, ...extra] = place.split("~");
  if (extra.length || (hash !== undefined && !/^[0-9a-f]{8}$/.test(hash))) return null;
  const [t, l, ...more] = head.split("-");
  const table = whole(t);
  const line = whole(l);
  // A body row is two lines below its header at least (the header, then its delimiter row).
  if (more.length || !(table >= 1) || !(line >= table + 2)) return null;
  const cells: CitedCell[] = [];
  for (const part of rest.slice(0, MAX_CELLS)) {
    const at = part.indexOf(":");
    const column = whole(at < 0 ? undefined : part.slice(0, at));
    let text = "";
    try {
      text = decodeURIComponent(part.slice(at + 1));
    } catch {
      return null;
    }
    if (!(column >= 1) || !text) return null;
    cells.push({ column, text: Array.from(text).slice(0, MAX_TEXT).join("") });
  }
  return { table, line, cells, ...(hash ? { hash } : {}), ...(edit ? { edit } : {}) };
}

/** A header's words as compared: spaces run together, ends trimmed. */
const headerWords = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The cell of a drawn row to edit: the address's column while its header is still the one written
 * there; else the one column whose header is (a column added or moved since); none, or several,
 * gives nothing, never a guess.
 */
export function cellToEdit(heads: readonly string[], edit: CellToEdit): number | null {
  const want = headerWords(edit.header);
  if (headerWords(heads[edit.column] ?? "\u0000") === want) return edit.column;
  const found = heads.flatMap((h, i) => (headerWords(h) === want ? [i] : []));
  return found.length === 1 ? (found[0] as number) : null;
}

/**
 * The line of the cited row in `lines` (a note's lines from 1, read by `lineAt`), as it is now: its
 * own line while that is still the row as answered; else the one line from `first` to `last` (the
 * table's) that is, when there is exactly one; else null, and nothing is lit. An address with no
 * hash (an answer kept from before) keeps its line.
 */
export function rowLineNow(
  r: CitedRow,
  lineAt: (n: number) => string | undefined,
  first = r.line,
  last = r.line,
): number | null {
  if (!r.hash) return r.line;
  if (lineAt(r.line) !== undefined && lineHash(lineAt(r.line) as string) === r.hash) return r.line;
  let found: number | null = null;
  for (let n = first; n <= last; n++) {
    const t = lineAt(n);
    if (t === undefined || lineHash(t) !== r.hash) continue;
    if (found !== null) return null;
    found = n;
  }
  return found;
}

/** A table's delimiter row, after any quote or list marks: `| --- | :-: |`. */
const DELIMITER = /^[\s>*+\-\d.)]*?\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * The cited row in a note's text as it is now (`lines`, its lines from 0), with its table's header
 * line as it is now: at its own line while that line is still the row as answered, else at the one
 * line of the note that is; its header found above it, past its rows, above the table's delimiter row. None, or
 * several, or no table above: null. An address with no hash keeps its places. For the peek, whose
 * rendered rows are counted from their table's header (Codex recheck: a row kept at its line while
 * its table moved down was lit one row off).
 */
export function rowInText(r: CitedRow, lines: readonly string[]): CitedRow | null {
  if (!r.hash) return r;
  let line: number | null = null;
  if (lines[r.line - 1] !== undefined && lineHash(lines[r.line - 1] as string) === r.hash)
    line = r.line;
  else
    for (let n = 1; n <= lines.length; n++) {
      if (lineHash(lines[n - 1] as string) !== r.hash) continue;
      if (line !== null) return null;
      line = n;
    }
  if (line === null) return null;
  // Up through the table's lines to its first: the topmost delimiter row, so a row of dashes
  // below it is never taken for it.
  let delimiter = 0;
  for (let n = line - 1; n >= 2; n--) {
    const t = lines[n - 1] as string;
    if (!t.includes("|")) break;
    if (DELIMITER.test(t)) delimiter = n;
  }
  return delimiter ? { ...r, table: delimiter - 1, line } : null;
}

/** The row's place among the table's rows, the header 0: as `tr[data-row]` counts them. */
export const rowIndex = (r: CitedRow, line = r.line) => line - r.table - 1;

/**
 * The ranges of the cited words in a drawn row: in each cited cell, the words where its shown text
 * holds them exactly once (text hidden from view, such as a web column's address behind its site's
 * name, is not looked in). A cell missing, or not holding them once, gives nothing: never a guess.
 */
export function cellRanges(tr: HTMLTableRowElement, cells: readonly CitedCell[]): Range[] {
  const out: Range[] = [];
  for (const c of cells) {
    const td = tr.cells[c.column - 1];
    if (!td) continue;
    const nodes: Text[] = [];
    const starts: number[] = [];
    let all = "";
    const walk = document.createTreeWalker(td, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement && n.parentElement.getClientRects().length > 0
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT,
    });
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      nodes.push(n as Text);
      starts.push(all.length);
      all += (n as Text).data;
    }
    const found = wordsOnce(all, c.text);
    if (!found) continue;
    const place = (offset: number, end: boolean): [Text, number] => {
      let k = nodes.length - 1;
      while (k > 0 && (end ? (starts[k] as number) >= offset : (starts[k] as number) > offset)) k--;
      return [nodes[k] as Text, offset - (starts[k] as number)];
    };
    const range = document.createRange();
    range.setStart(...place(found[0], false));
    range.setEnd(...place(found[1], true));
    out.push(range);
  }
  return out;
}

type Highlights = Map<string, unknown>;
const highlights = () =>
  (globalThis as { CSS?: { highlights?: Highlights } }).CSS?.highlights ?? undefined;

/**
 * Light `ranges` with the peek's highlight. Returns what takes the light off: only this light, never
 * one set since (the peek's own words).
 */
export function lightRanges(ranges: Range[]): () => void {
  const reg = highlights();
  if (!reg || typeof Highlight === "undefined" || !ranges.length) return () => {};
  const mine = new Highlight(...ranges);
  reg.set("pompom-cited", mine);
  return () => {
    if (reg.get("pompom-cited") === mine) reg.delete("pompom-cited");
  };
}

/**
 * The cited row in a rendered note (the peek): the row at its place in every table, kept only where
 * every cited cell holds its words, and lit only when exactly one table's row does, so a value
 * repeated in another row, or another table, is never lit by mistake. Null when not found once: the
 * peek then looks for the words as it does for any citation.
 */
export function rowRanges(root: HTMLElement, r: CitedRow): Range[] | null {
  if (!r.cells.length) return null;
  let found: Range[] | null = null;
  for (const table of root.querySelectorAll("table")) {
    const tr = table.rows[rowIndex(r)];
    if (!tr || tr.parentElement?.tagName === "THEAD") continue;
    const ranges = cellRanges(tr, r.cells);
    if (ranges.length !== r.cells.length) continue;
    if (found) return null;
    found = ranges;
  }
  return found;
}

/**
 * The cited row's cells lit in the peek (`root`, its rendered note) and scrolled to, with a line
 * above for context, again as its pictures load, as the peek does for words.
 */
export function lightRowIn(root: HTMLElement, ranges: Range[]): () => void {
  const off = lightRanges(ranges);
  const first = ranges[0] as Range;
  const scroll = () => {
    const box = root.getBoundingClientRect();
    const at = first.getBoundingClientRect();
    root.scrollTop = Math.max(0, root.scrollTop + at.top - box.top - 28);
  };
  scroll();
  root.addEventListener("load", scroll, true);
  return () => {
    root.removeEventListener("load", scroll, true);
    off();
  };
}
