// A table's paragraph as words a person reads, wherever a list quotes it (whole-kind check K6, from
// the user's 23 November 2026 screenshot: a mention in a table showed the whole table flattened with its
// pipes). The index and Related keep a table's text as its rows, cells parted by " | ", one row per
// line, the header first (`textOf` in markdown/parse.ts). A quote shows the one row holding the
// match as its label and value pairs ("Who Elena · When Tuesday"), the way Backlinks and Unlinked
// mentions read a row; a match only in the header shows the column names; with no match, the first row.

const CELL = " | ";

/**
 * Whether `text` has the shape `textOf` gives a table: a header and at least one row, every line
 * parted into the same number of cells (two or more), the last perhaps cut short with "…" (a stored
 * Related preview). Used only where the text's source is not known; the parsed tree or the index's
 * own tables say so elsewhere. Two wrapped lines of prose with pipes in the same places are taken
 * for a table too: rare, and still read as words.
 */
export function looksLikeTable(text: string): boolean {
  const lines = text.split("\n");
  if (lines.length < 2) return false;
  const n = lines[0]?.split(CELL).length ?? 0;
  if (n < 2) return false;
  const last = lines.length - 1;
  return lines.every((l, i) => {
    const k = l.split(CELL).length;
    return k === n || (i === last && l.endsWith("…") && k >= 2 && k < n);
  });
}

/**
 * One line of a table's text as words, with `highlights` (offsets in `text`) moved to match: the
 * line holding `first` (the first match), or the first row when nothing is highlighted. A row whose
 * cells do not line up with the header (a cell holding a line break) reads as its cells parted by
 * " · ", never pipes. Highlights that cross a cell's edge are dropped.
 */
export function tableLineWords(
  text: string,
  first: number,
  highlights: [number, number][],
): { text: string; highlights: [number, number][] } {
  const lines = text.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.length + 1;
  }
  const lineOf = (at: number) => {
    let i = 0;
    while (i + 1 < lines.length && (starts[i + 1] as number) <= at) i++;
    return i;
  };
  let k = 0;
  if (highlights.length === 0) k = lines.length > 1 ? 1 : 0;
  else {
    k = lineOf(first);
    // A match in the header and one in a row: the row, which holds what was asked for; the column
    // names alone say nothing (K5's check, 1 December 2026: "Broadband renewal" showed only
    // "Service · Renewal").
    if (k === 0) {
      const rows = highlights.map(([s]) => lineOf(s)).filter((i) => i > 0);
      if (rows.length) k = Math.min(...rows);
    }
  }
  const cellsOf = (i: number) => {
    const out: { from: number; text: string }[] = [];
    let from = starts[i] as number;
    for (const c of (lines[i] as string).split(CELL)) {
      out.push({ from, text: c });
      from += c.length + CELL.length;
    }
    return out;
  };
  const header = cellsOf(0).map((c) => c.text.trim());
  const cells = cellsOf(k);
  const labelled = k > 0 && cells.length === header.length;
  // Each piece of the words: its text, and where its value came from in `text` (for highlights).
  const pieces: { text: string; from: number; lead: number }[] = [];
  cells.forEach((c, i) => {
    const pad = c.text.length - c.text.trimStart().length;
    const value = c.text.trim();
    if (!value) return;
    const label = labelled ? header[i] : "";
    const lead = label ? label.length + 1 : 0;
    pieces.push({ text: label ? `${label} ${value}` : value, from: c.from + pad, lead });
  });
  let out = "";
  const moved: [number, number][] = [];
  pieces.forEach((p, i) => {
    if (i > 0) out += " · ";
    const base = out.length + p.lead;
    const valueLength = p.text.length - p.lead;
    for (const [s, e] of highlights)
      if (s >= p.from && e <= p.from + valueLength)
        moved.push([base + s - p.from, base + e - p.from]);
    out += p.text;
  });
  return { text: out, highlights: moved.sort((a, b) => a[0] - b[0]) };
}
