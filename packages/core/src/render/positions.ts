// Four kinds of position (docs/rendering-consistency-plan.md, "Blocks drawn from Reading's own
// HTML"): the file's bytes as stored (raw); the parser's copy, with line ends made `\n` and Unicode
// composed (NFC); the editor's document; and places in the rendered page. The render map speaks
// only the editor's positions, in UTF-16 code units as CodeMirror counts them. This file turns the
// parser's positions into the editor's.

/**
 * The note's text as the editor holds it. The editor takes a note written only with Windows line
 * ends (`\r\n`) as such and counts each line end as one character; any other note is split on `\n`
 * alone, so a stray `\r` stays a character of its line. Unicode stays as written.
 */
export function editorText(raw: string): string {
  return raw.includes("\r\n") && !/(^|[^\r])\n/.test(raw) ? raw.replace(/\r\n/g, "\n") : raw;
}

/** A character that composing may join to the one before it: a mark, or a Hangul vowel or final. */
const JOINS = /[\p{M}ᅠ-ᇿힰ-퟿]/u;

/**
 * A line that composing changed, in pieces that compose on their own: each starts at a character
 * that never joins the one before. Where each piece starts, raw and composed, and whether composing
 * changed it. Null if the pieces do not compose to the line's own composed form (then the line maps
 * to its start).
 */
function piecesOf(
  line: string,
): { raw: number[]; composed: number[]; same: boolean[]; length: number } | null {
  const raw: number[] = [];
  const composed: number[] = [];
  const same: boolean[] = [];
  let whole = "";
  let i = 0;
  while (i < line.length) {
    let j = i + ((line.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
    while (j < line.length) {
      const cp = String.fromCodePoint(line.codePointAt(j) ?? 0);
      if (!JOINS.test(cp)) break;
      j += cp.length;
    }
    const piece = line.slice(i, j);
    const c = piece.normalize("NFC");
    raw.push(i);
    composed.push(whole.length);
    same.push(c === piece);
    whole += c;
    i = j;
  }
  return whole === line.normalize("NFC") ? { raw, composed, same, length: whole.length } : null;
}

/** The last index in a sorted list at or below a value. */
function lastAtOrBelow(list: number[], v: number): number {
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((list[mid] as number) <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * A function from the parser's positions to the editor's, for one note. The two differ only where
 * a line end is `\r\n` or `\r` (one character for the parser; one or two for the editor) and where
 * composing a line's Unicode changed its length. A position inside a character that composing
 * merged maps to the start of that character in the editor. Made once per note, in time linear in
 * its length; each lookup is a binary search.
 */
export function parserToEditor(raw: string): (pos: number) => number {
  const crlfOnly = raw.includes("\r\n") && !/(^|[^\r])\n/.test(raw);
  // Per line of the parser's copy: where it starts in the parser's text and in the editor's, and,
  // for a line that composing changed, its pieces.
  const starts: number[] = [];
  const editorStarts: number[] = [];
  const lengths: number[] = [];
  const changed = new Map<number, ReturnType<typeof piecesOf>>();
  let p = 0;
  let e = 0;
  let i = 0;
  while (i <= raw.length) {
    let j = i;
    while (j < raw.length && raw[j] !== "\n" && raw[j] !== "\r") j++;
    const line = raw.slice(i, j);
    const composed = line.normalize("NFC");
    starts.push(p);
    editorStarts.push(e);
    lengths.push(line.length);
    if (composed !== line) changed.set(starts.length - 1, piecesOf(line));
    p += composed.length;
    e += line.length;
    if (j >= raw.length) break;
    // The line end: `\r\n` is one character for the parser, and for the editor only when the note
    // uses it throughout; `\r` alone and `\n` are one for both.
    if (raw[j] === "\r" && raw[j + 1] === "\n") {
      p += 1;
      e += crlfOnly ? 1 : 2;
      i = j + 2;
    } else {
      p += 1;
      e += 1;
      i = j + 1;
    }
  }
  return (pos: number) => {
    const k = lastAtOrBelow(starts, pos);
    const into = pos - (starts[k] as number);
    const start = editorStarts[k] as number;
    if (!changed.has(k)) return start + into;
    const pieces = changed.get(k);
    if (!pieces) return start;
    // The line's end, after a piece that composing changed.
    if (into >= pieces.length) return start + (lengths[k] as number);
    const n = lastAtOrBelow(pieces.composed, into);
    const offset = into - (pieces.composed[n] as number);
    return start + (pieces.raw[n] as number) + (pieces.same[n] ? offset : 0);
  };
}
