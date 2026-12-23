// The words a note shows, piece by piece, with where each piece is in the file (docs/find-replace-plan.md,
// 4.2). A run of shown words mostly sits in the file one character for one; where it does not (an
// escape `\*`, an entity `&amp;`, code's line end folded to a space, a continuation line's indent the
// page does not show, a line end written `\r\n`), the run carries a piece that cannot be cut: a match may
// begin or end only at a piece's edge, so nothing is ever found, or replaced, inside one.
//
// Pieces are a flat list of triples `[shown, shownLength, sourceLength]`, kept only where the run
// differs from its source; everything between them is one character for one. A source length below
// zero (`-1 - length`) marks words the walk could not place: they are shown, but never matched. Pure,
// with no Node or browser dependency: the page's find bar uses it too.

import { decodeNamedCharacterReference } from "decode-named-character-reference";

/** A run of shown words: where it starts in the source, its words, and its uneven pieces. */
export interface ShownRun {
  at: number;
  text: string;
  /** Flat triples `[shown index, shown length, source length]`, in order; absent when even. */
  pieces?: number[];
  /** Starts a segment of its own: a new line, or a table's next cell. */
  seg?: boolean;
  /** Found but never replaced: a tag, or a note's name in a link (docs/find-replace-plan.md, 4.3). */
  left?: "tag" | "name";
  /** A line of a code block: replaced as typed, never escaped. */
  code?: boolean;
}

/** A piece's source length, whether or not it can be matched. */
export const sourceLength = (src: number) => (src < 0 ? -1 - src : src);
/** The source length a piece the walk could not place is stored as. */
const unplaced = (src: number) => -1 - src;

/** An entity as written: named, decimal or hexadecimal. */
const ENTITY = /^&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/;
/** What a backslash may escape in markdown: ASCII punctuation. */
const ESCAPABLE = /[!-/:-@[-`{-~]/;

/** What an entity shows, as markdown reads it; null if it is not one (then `&` is itself). */
function entityText(m: RegExpExecArray): string | null {
  if (m[3] !== undefined) {
    const named = decodeNamedCharacterReference(m[3]);
    return named === false ? null : named;
  }
  const code = m[1] !== undefined ? Number.parseInt(m[1], 10) : Number.parseInt(m[2] ?? "", 16);
  // As CommonMark: nothing, a surrogate or past Unicode shows the replacement character.
  if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
  return String.fromCodePoint(code);
}

/**
 * Where a run's shown words sit in the source (the parser's copy), as pieces. `code` for code in a
 * line, whose line ends show as spaces and whose padding is not shown. Anything the walk cannot
 * explain makes the rest of the run one piece that is never matched.
 */
export function piecesOf(
  source: string,
  at: number,
  end: number,
  text: string,
  code = false,
): number[] | undefined {
  const out: number[] = [];
  const piece = (k: number, shown: number, src: number) => {
    const n = out.length;
    // Source the page does not show, next to more of it: one piece.
    if (shown === 0 && n >= 3 && out[n - 2] === 0 && out[n - 3] === k) {
      out[n - 1] = (out[n - 1] as number) + src;
      return;
    }
    out.push(k, shown, src);
  };
  let i = at;
  let k = 0;
  while (k < text.length) {
    const c = text[k] as string;
    const s = source[i];
    if (s === undefined || i >= end) {
      // Past the source the run came from: the rest is shown but never matched.
      piece(k, text.length - k, unplaced(0));
      return out;
    }
    if (s === "&" && !code) {
      const m = ENTITY.exec(source.slice(i, i + 40));
      const shown = m ? entityText(m) : null;
      if (m && shown !== null && text.startsWith(shown, k)) {
        piece(k, shown.length, m[0].length);
        i += m[0].length;
        k += shown.length;
        continue;
      }
    }
    if (s === c || (c === " " && s === " ")) {
      i++;
      k++;
      continue;
    }
    // Code in a line: a line end shows as a space, never cut.
    if (code && c === " " && s === "\n") {
      piece(k, 1, 1);
      i++;
      k++;
      continue;
    }
    // An escape; in code only a table's `\|`, which the cell shows as `|`.
    if ((!code || c === "|") && s === "\\" && source[i + 1] === c && ESCAPABLE.test(c)) {
      piece(k, 1, 2);
      i += 2;
      k++;
      continue;
    }
    // What the page does not show: indent and padding, a `\r`, a quote's marks.
    if (s === " " || s === "\t" || s === "\r" || (!code && s === ">")) {
      piece(k, 0, 1);
      i++;
      continue;
    }
    // Not explained: the rest of the run is shown, never matched.
    piece(k, text.length - k, unplaced(Math.max(0, end - i)));
    return out;
  }
  return out.length ? out : undefined;
}

/** A run with no uneven pieces, at a place. */
function even(run: ShownRun, at: number): ShownRun {
  const { pieces: _, ...rest } = run;
  return { ...rest, at };
}

/**
 * The same pieces in other positions (the editor's), from a function that maps the source's
 * positions there. Where a stretch that was one for one is no longer (composing changed a letter's
 * length, a line end is two characters there), it becomes pieces too.
 */
export function piecesIn(run: ShownRun, map: (pos: number) => number): ShownRun {
  const at = map(run.at);
  const pieces = run.pieces ?? [];
  // Fast path: nothing uneven, and the map moves the run as one at each line's end and its own.
  if (!pieces.length) {
    let same = map(run.at + run.text.length) - at === run.text.length;
    for (let n = run.text.indexOf("\n"); same && n >= 0; n = run.text.indexOf("\n", n + 1))
      same = map(run.at + n) - at === n && map(run.at + n + 1) - at === n + 1;
    if (same) return even(run, at);
  }
  const out: number[] = [];
  let p = run.at;
  let k = 0;
  let j = 0;
  const step = (shown: number, src: number, stored: number | null) => {
    const e0 = map(p);
    const e1 = map(p + src);
    if (stored !== null) out.push(k, shown, stored < 0 ? unplaced(e1 - e0) : e1 - e0);
    else if (e1 - e0 !== shown) out.push(k, shown, e1 - e0);
    p += src;
    k += shown;
  };
  while (k < run.text.length || j < pieces.length) {
    if (j < pieces.length && (pieces[j] as number) < k) {
      j += 3;
      continue;
    }
    if (j < pieces.length && pieces[j] === k) {
      const stored = pieces[j + 2] as number;
      step(pieces[j + 1] as number, sourceLength(stored), stored);
      j += 3;
      continue;
    }
    if (k >= run.text.length) break;
    // A character: a pair of code units counts as one.
    const w = (run.text.codePointAt(k) ?? 0) > 0xffff ? 2 : 1;
    step(w, w, null);
  }
  return out.length ? { ...run, at, pieces: out } : even(run, at);
}
