// Quotation checking for Ask's citations (docs/ask-signature-plan.md, part B): the model quotes, for
// each citation, the few words of the passage that support its sentence; core finds those words in
// the passage it sent and keeps the passage's own characters, never the model's. This proves the
// words are in the note, not that they back the claim.

/** Characters that never decide a match: spaces, punctuation and symbols. */
const IGNORED = /[\s\p{P}\p{S}]/u;

/** Characters as a reader sees them: a letter with its marks, a Korean syllable in its pieces. */
const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Text folded for matching, with where each folded character's character starts and ends. */
export interface Folded {
  chars: string[];
  /** Where in the original the character this folded one comes from starts. */
  at: number[];
  /** And where it ends. */
  to: number[];
}

/**
 * Text folded for matching: width and compatibility forms (NFKC, over each character as a reader
 * sees it, marks and all), case, and spaces, punctuation and symbols left out. Chinese is matched
 * character by character, as every character is kept.
 */
export function folded(text: string): Folded {
  const chars: string[] = [];
  const at: number[] = [];
  const to: number[] = [];
  for (const g of GRAPHEMES.segment(text)) {
    for (const f of g.segment.normalize("NFKC").toLocaleLowerCase("en")) {
      if (IGNORED.test(f)) continue;
      chars.push(f);
      at.push(g.index);
      to.push(g.index + g.segment.length);
    }
  }
  return { chars, at, to };
}

/** The shortest quotation, folded, that counts: two characters (one Chinese word) or more. */
const MIN = 2;
/**
 * Each piece of a quotation cut with an ellipsis: four characters, or two Chinese ones, so a piece
 * as short as "a" cannot stretch the words over most of the passage.
 */
const pieceCounts = (p: string[]) =>
  p.length >= 4 || (p.length >= 2 && p.every((c) => /\p{Script=Han}/u.test(c)));

/**
 * Where `needle` first occurs in `hay` at or after `from`, or -1: only from a character's start to
 * a character's end, so "2" never matches inside "½" nor "fi" inside "ﬃ".
 */
export function findIn(hay: Folded, needle: string[], from: number): number {
  const n = needle.length;
  outer: for (let i = from; i + n <= hay.chars.length; i++) {
    if (i > 0 && hay.at[i - 1] === hay.at[i]) continue;
    const end = i + n - 1;
    if (end + 1 < hay.chars.length && hay.at[end + 1] === hay.at[end]) continue;
    for (let j = 0; j < n; j++) if (hay.chars[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * The passage's own words that a quotation names, or null when they are not there. A quotation cut
 * with an ellipsis ("…" or "...") matches its pieces in order. What is returned runs from the first
 * piece's first character to the last piece's last, in the passage's own characters.
 */
export function quoted(passage: string, quote: string): string | null {
  // Folding leaves signs out, so "−€12" also matches the "12" of "−12 °C": the first place whose
  // edge signs are the quotation's is taken, else the first place, as before.
  const signs = (t: string) => t.replace(/[^-−+±~$€£¥%‰°℃℉]/gu, "");
  const q = quote.trim();
  const want =
    signs(q.match(/^[^\p{L}\p{N}]*/u)?.[0] ?? "") + signs(q.match(/[^\p{L}\p{N}]*$/u)?.[0] ?? "");
  let first: string | null = null;
  for (let offset = 0, tries = 0; offset < passage.length && tries < 8; tries++) {
    const r = quotedPieces(passage.slice(offset), quote);
    if (!r) break;
    const { from, to } = withEdgeSigns(
      passage,
      offset + (r.pieces[0] as { from: number }).from,
      offset + (r.pieces[r.pieces.length - 1] as { to: number }).to,
      quote,
    );
    const words = passage.slice(from, to);
    first ??= words;
    const got =
      signs(words.match(/^[^\p{L}\p{N}]*/u)?.[0] ?? "") +
      signs(words.match(/[^\p{L}\p{N}]*$/u)?.[0] ?? "");
    if (got === want) return words;
    offset += (r.pieces[0] as { from: number }).from + 1;
  }
  return first;
}

/**
 * The signs at found words' edges that the quotation also has, which folding leaves out: "12 °C"
 * for "−12 °C", "12" for "−€12" or "100" for "100%" would change the fact when Ask shows the words
 * (Codex, 23 November 2026). Only the passage's own characters, and only signs the quotation has
 * at the same edge.
 */
export function withEdgeSigns(
  text: string,
  from: number,
  to: number,
  quote: string,
): { from: number; to: number } {
  const q = quote.trim();
  const lead = q.match(/^[^\p{L}\p{N}]*/u)?.[0] ?? "";
  const trail = q.match(/[^\p{L}\p{N}]*$/u)?.[0] ?? "";
  const at = (i: number) => text[i] as string;
  while (from > 0 && /[-−+±~$€£¥]/u.test(at(from - 1)) && lead.includes(at(from - 1))) from--;
  while (to < text.length && /[%‰°℃℉]/u.test(at(to)) && trail.includes(at(to))) to++;
  return { from, to };
}

/**
 * As `quoted`, with where each piece of the quotation is in the passage, by its own characters'
 * places (end exclusive): a row's record maps them to its cells (docs/ask-tables-plan.md, step 4).
 */
export function quotedPieces(
  passage: string,
  quote: string,
): { words: string; pieces: { from: number; to: number }[] } | null {
  const pieces = quote
    .split(/…|\.{3,}/)
    .map((p) => folded(p).chars)
    .filter((p) => p.length > 0);
  if (pieces.length === 0) return null;
  if (pieces.reduce((n, p) => n + p.length, 0) < MIN) return null;
  if (pieces.length > 1 && !pieces.every(pieceCounts)) return null;
  const hay = folded(passage);
  let from = 0;
  let start = -1;
  let end = -1;
  const places: { from: number; to: number }[] = [];
  for (const piece of pieces) {
    const i = findIn(hay, piece, from);
    if (i < 0) return null;
    if (start < 0) start = i;
    end = i + piece.length - 1;
    from = i + piece.length;
    places.push({ from: hay.at[i] as number, to: hay.to[end] as number });
  }
  // The last character whole, with its marks, even when it is two UTF-16 units.
  return { words: passage.slice(hay.at[start] as number, hay.to[end] as number), pieces: places };
}
