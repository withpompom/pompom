// The Contents filter: plain-text matching over the note's own text. Case and full-width
// characters are folded (NFKC, then lower case), so "ＡＢＣ" finds "abc" and Chinese, which has no
// spaces, is found as plain text with nothing to load. Pure, so it is tested without a browser.

/** The text as matching sees it. */
export const foldText = (s: string) => s.normalize("NFKC").toLowerCase();

export interface FilterHeading {
  /** The words a reader sees. */
  label: string;
  level: number;
  /** Where the heading starts in the text. */
  from: number;
}

export interface Hit {
  /** 1-based line in the note. */
  line: number;
  /** The words around the match, for the row. */
  before: string;
  match: string;
  after: string;
}

export interface Matches {
  /** Rows to show: headings that match, hold a match, or are above one. */
  rows: Set<number>;
  /** Matches inside each section's own text, at most `max` of them. */
  hits: Map<number, Hit[]>;
  /** How many more there are in each section than shown. */
  more: Map<number, number>;
  /** Headings whose own words match. */
  named: Set<number>;
  /** All matches counted, headings included. */
  total: number;
}

const LEAD = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(?:\[[ xX]\]\s+)?/;
const SIDE = 28;

/** The part of a line around a match, with the match apart. */
export function excerpt(line: string, at: number, length: number): Omit<Hit, "line"> {
  const lead = LEAD.exec(line)?.[0].length ?? 0;
  const start = Math.max(lead, at - SIDE);
  const end = Math.min(line.length, at + length + SIDE);
  return {
    before: (start > lead ? "…" : "") + line.slice(start, at),
    match: line.slice(at, at + length),
    after: line.slice(at + length, end) + (end < line.length ? "…" : ""),
  };
}

/**
 * Which headings and lines match a query. Matches are the query's words as a plain run, found in
 * a heading's own words or in a line of text under it (the line belongs to the nearest heading
 * above it). An empty query matches nothing: the list shows as it is.
 */
export function matchSections(
  heads: readonly FilterHeading[],
  text: string,
  query: string,
  max = 3,
): Matches {
  const out: Matches = {
    rows: new Set(),
    hits: new Map(),
    more: new Map(),
    named: new Set(),
    total: 0,
  };
  const q = foldText(query.trim());
  if (!q) return out;
  const keepAbove = (i: number) => {
    // Every heading above it that holds it, so a match shows where it sits.
    let level = (heads[i] as FilterHeading).level;
    out.rows.add(i);
    for (let j = i - 1; j >= 0 && level > 1; j--) {
      const h = heads[j] as FilterHeading;
      if (h.level < level) {
        out.rows.add(j);
        level = h.level;
      }
    }
  };
  heads.forEach((h, i) => {
    if (foldText(h.label).includes(q)) {
      out.named.add(i);
      out.total++;
      keepAbove(i);
    }
  });
  // The lines, each given to the heading above it: headings' own lines are the headings' words.
  let section = -1;
  let next = 0;
  let pos = 0;
  const lines = text.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n] as string;
    while (next < heads.length && (heads[next] as FilterHeading).from <= pos) {
      section = next;
      next++;
    }
    const isHeadingLine = section >= 0 && (heads[section] as FilterHeading).from === pos;
    pos += raw.length + 1;
    if (isHeadingLine || !raw.trim()) continue;
    const f = foldText(raw);
    const at = f.indexOf(q);
    if (at < 0) continue;
    out.total++;
    if (section < 0) continue;
    keepAbove(section);
    const list = out.hits.get(section) ?? [];
    if (list.length < max) {
      // Positions line up when folding kept the length; otherwise the line is shown from its start.
      const ex = f.length === raw.length ? excerpt(raw, at, q.length) : excerpt(raw, 0, 0);
      list.push({ line: n + 1, ...ex });
      out.hits.set(section, list);
    } else out.more.set(section, (out.more.get(section) ?? 0) + 1);
  }
  return out;
}
