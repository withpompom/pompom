// One matcher for the words a note shows (docs/find-replace-plan.md, 4.2): the page's find bar, the
// marks inside blocks drawn whole and, later, `note find` all use it, so they agree. It works on
// segments (a line of a block, a table's cell), never across one's edge, and folds case with a map
// back to what is shown, so a letter that grows as it is folded ("İ") never throws the rest of the
// note out. Pure, with no Node or browser dependency.

import { type ShownRun, sourceLength } from "./spans.ts";

export interface FindOptions {
  /** Compare as written; otherwise case is folded. */
  matchCase?: boolean;
  /** A match must not have a letter or figure just before or after it (none beside Chinese). */
  wholeWords?: boolean;
}

/** Why a match is found but never replaced: a tag, a note's name, or one across formatting. */
export type LeftReason = "tag" | "name" | "across";

/** A match, in the positions the runs are in (the editor's, for the bar). */
export interface Match {
  from: number;
  to: number;
  /** Found and counted, never replaced. */
  left?: LeftReason;
  /** In a code block's line: replaced as typed, never escaped. */
  code?: boolean;
}

/**
 * A segment of shown words: its text, and where its pieces are, as flat quadruples
 * `[shown index, source from, source to, kind]`: kind 0 is one character for one, 1 a piece that
 * cannot be cut, 2 words that are never matched.
 */
export interface Segment {
  text: string;
  chunks: number[];
  /** Words found but never replaced, as flat triples `[shown from, shown to, 0 tag | 1 name]`. */
  lefts?: number[];
  /** Where each run of the segment starts in the shown words, for matches across two. */
  runs?: number[];
  /** A code block's line. */
  code?: boolean;
}

/** A character that composing may join to the one before it: a mark, or a Hangul vowel or final. */
const JOINS = /[\p{M}ᅠ-ᇿힰ-퟿]/u;
/**
 * Nothing that composes, or changes length as it is folded: Latin-1, Greek, Cyrillic and the common
 * Chinese and Japanese blocks, each without its combining marks and the few letters composing turns
 * into others (Greek's ano teleia and question mark). Compared as it is, one for one.
 */
const PLAIN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are plain text too.
  /^[\u0000-\u00ff\u0370-\u0373\u0375-\u037d\u037f-\u0386\u0388-\u03ff\u0400-\u0482\u048a-\u04ff\u3000-\u3098\u309b-\u9fff\uff00-\uffef]*$/;
/** A letter or figure, for Whole words. */
const WORDISH = /[\p{L}\p{N}]/u;
/** Chinese, Japanese and Korean: no spaces between words, so Whole words has no effect beside them. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Runs of shown words as segments: a new one at each line end and wherever a run says so. */
export function segmentsOf(runs: readonly ShownRun[]): Segment[] {
  const out: Segment[] = [];
  let parts: string[] = [];
  let len = 0;
  let chunks: number[] = [];
  let lefts: number[] = [];
  let starts: number[] = [];
  let code = false;
  const close = () => {
    if (len)
      out.push({
        text: parts.join(""),
        chunks,
        ...(lefts.length ? { lefts } : {}),
        ...(starts.length > 1 ? { runs: starts } : {}),
        ...(code ? { code } : {}),
      });
    parts = [];
    len = 0;
    chunks = [];
    lefts = [];
    starts = [];
    code = false;
  };
  const add = (shown: string, from: number, to: number, kind: number) => {
    chunks.push(len, from, to, kind);
    parts.push(shown);
    len += shown.length;
  };
  for (const run of runs) {
    if (run.seg) close();
    if (run.code) code = true;
    starts.push(len);
    const leftFrom = len;
    const pieces = run.pieces ?? [];
    let j = 0;
    let p = run.at;
    let k = 0;
    while (k < run.text.length) {
      if (j < pieces.length && pieces[j] === k) {
        const shown = pieces[j + 1] as number;
        const stored = pieces[j + 2] as number;
        const src = sourceLength(stored);
        j += 3;
        const words = run.text.slice(k, k + shown);
        // A line end, written as two characters: the segment ends there.
        if (words === "\n") close();
        else if (shown) add(words, p, p + src, stored < 0 ? 2 : 1);
        p += src;
        k += shown;
        continue;
      }
      if (run.text[k] === "\n") {
        close();
        p++;
        k++;
        continue;
      }
      // Up to the next piece or line end, one for one.
      const next = j < pieces.length ? (pieces[j] as number) : run.text.length;
      let stop = run.text.indexOf("\n", k);
      if (stop < 0 || stop > next) stop = next;
      add(run.text.slice(k, stop), p, p + (stop - k), 0);
      p += stop - k;
      k = stop;
    }
    if (run.left && len > leftFrom) lefts.push(leftFrom, len, run.left === "tag" ? 0 : 1);
  }
  close();
  return out;
}

/** The chunk a shown index is in. */
function chunkAt(chunks: number[], k: number): number {
  let lo = 0;
  let hi = chunks.length / 4 - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((chunks[mid * 4] as number) <= k) lo = mid;
    else hi = mid - 1;
  }
  return lo * 4;
}

/** Where a shown character starts in the source, if a match may begin there; else -1. */
function startOf(s: Segment, k: number): number {
  const c = chunkAt(s.chunks, k);
  const kind = s.chunks[c + 3];
  const at = s.chunks[c] as number;
  if (kind === 0) return (s.chunks[c + 1] as number) + (k - at);
  return kind === 1 && k === at ? (s.chunks[c + 1] as number) : -1;
}

/** Where the source is just after a shown character, if a match may end there; else -1. */
function endOf(s: Segment, k: number): number {
  const c = chunkAt(s.chunks, k);
  const kind = s.chunks[c + 3];
  const at = s.chunks[c] as number;
  if (kind === 0) return (s.chunks[c + 1] as number) + (k - at) + 1;
  const next = c + 4 < s.chunks.length ? (s.chunks[c + 4] as number) : s.text.length;
  return kind === 1 && k === next - 1 ? (s.chunks[c + 2] as number) : -1;
}

/** Text as compared: composed a sequence at a time, and folded unless case matters. */
interface Folded {
  text: string;
  /** For a folded index at a sequence's edge, the shown index there; absent inside one. */
  shownAt: ((i: number) => number | undefined) | null;
}

/** Lower case, with Greek's final sigma as any sigma, so "οδοσ" and "οδος" are one word. */
const lower = (t: string) => t.toLowerCase().replace(/ς/g, "σ");

function fold(text: string, matchCase: boolean): Folded {
  const spaced = text.includes(" ") ? text.replace(/ /g, " ") : text;
  // Most text: nothing composes or changes length as it is folded, so every index is its own.
  if (PLAIN.test(spaced)) return { text: matchCase ? spaced : lower(spaced), shownAt: null };
  // Sequences: a character with the marks and Hangul parts that compose onto it.
  const pieces: string[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < spaced.length) {
    let j = i + ((spaced.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
    while (j < spaced.length) {
      const cp = String.fromCodePoint(spaced.codePointAt(j) ?? 0);
      if (!JOINS.test(cp)) break;
      j += cp.length;
    }
    const seq = spaced.slice(i, j);
    const composed = j - i > 1 || seq.charCodeAt(0) > 0x7f ? seq.normalize("NFC") : seq;
    pieces.push(matchCase ? composed : lower(composed));
    ends.push(j);
    i = j;
  }
  const edges = new Map<number, number>([[0, 0]]);
  let at = 0;
  pieces.forEach((p, n) => {
    at += p.length;
    edges.set(at, ends[n] as number);
  });
  return { text: pieces.join(""), shownAt: (x) => edges.get(x) };
}

/** Where a folded query is in one string of shown words, as shown indices. */
function matchFolded(
  text: string,
  q: string,
  matchCase: boolean,
  wholeWords: boolean,
): { from: number; to: number }[] {
  const f = fold(text, matchCase);
  const out: { from: number; to: number }[] = [];
  let i = f.text.indexOf(q);
  while (i >= 0) {
    const end = i + q.length;
    const a = f.shownAt ? f.shownAt(i) : i;
    const b = f.shownAt ? f.shownAt(end) : end;
    if (a !== undefined && b !== undefined && b > a && (!wholeWords || wholeAt(text, a, b))) {
      out.push({ from: a, to: b });
      i = f.text.indexOf(q, end);
      continue;
    }
    i = f.text.indexOf(q, i + 1);
  }
  return out;
}

/**
 * Where a query is in one string of shown words, as shown indices. A match must begin and end at
 * the edges of what was folded (never half of "İ"), and at Whole words' edges when asked.
 */
export function matchText(
  text: string,
  query: string,
  options: FindOptions = {},
): { from: number; to: number }[] {
  const matchCase = options.matchCase === true;
  const q = fold(query, matchCase).text;
  if (!q.trim()) return [];
  return matchFolded(text, q, matchCase, options.wholeWords === true);
}

/** No letter or figure just outside the match, unless Chinese, Japanese or Korean is at that edge. */
export function wholeAt(text: string, from: number, to: number): boolean {
  // The characters either side, and the match's own first and last, a pair of code units whole.
  const low = from > 1 && /[\udc00-\udfff]/.test(text[from - 1] as string);
  const prev = from > 0 ? String.fromCodePoint(text.codePointAt(from - (low ? 2 : 1)) ?? 0) : "";
  const first = String.fromCodePoint(text.codePointAt(from) ?? 0);
  const after = to < text.length ? String.fromCodePoint(text.codePointAt(to) ?? 0) : "";
  const lastUnit = text[to - 1] as string;
  const last = /[\udc00-\udfff]/.test(lastUnit) ? text.slice(to - 2, to) : lastUnit;
  const okStart = !prev || !WORDISH.test(prev) || CJK.test(prev) || CJK.test(first);
  const okEnd = !after || !WORDISH.test(after) || CJK.test(after) || CJK.test(last);
  return okStart && okEnd;
}

/** Where a query is in segments of shown words, in the runs' positions; only at pieces' edges. */
export function findInSegments(
  segments: readonly Segment[],
  query: string,
  options: FindOptions = {},
): Match[] {
  const matchCase = options.matchCase === true;
  const q = fold(query, matchCase).text;
  if (!q.trim()) return [];
  const out: Match[] = [];
  for (const s of segments) {
    for (const m of matchFolded(s.text, q, matchCase, options.wholeWords === true)) {
      const placed = placeMatch(s, m.from, m.to);
      if (placed) out.push(placed);
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/**
 * A match in a segment's shown words (from `matchText` or a pattern), in the runs' positions; null
 * where it would begin or end inside a piece that cannot be cut. It says why it is left, if it is.
 */
export function placeMatch(s: Segment, a: number, b: number): Match | null {
  if (b <= a) return null;
  const from = startOf(s, a);
  const to = endOf(s, b - 1);
  if (from < 0 || to < 0 || to <= from) return null;
  const m: Match = { from, to };
  const lefts = s.lefts ?? [];
  for (let i = 0; i < lefts.length; i += 3)
    if ((lefts[i] as number) < b && (lefts[i + 1] as number) > a) {
      m.left = lefts[i + 2] === 0 ? "tag" : "name";
      break;
    }
  // From one run into another: across a link's edge or formatting (a match in one text node and a
  // tag beside it is the tag's).
  if (!m.left && s.runs?.some((r) => r > a && r < b)) m.left = "across";
  if (s.code) m.code = true;
  return m;
}
