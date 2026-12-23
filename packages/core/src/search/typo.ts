// Typo tolerance with a deletion neighbourhood (SymSpell): a word and its variants with letters
// deleted share a key with each misspelling within the allowed distance.

/** Edits allowed by word length: none up to 3 letters, 1 up to 7, 2 beyond. */
export const allowedEdits = (length: number) => (length <= 3 ? 0 : length <= 7 ? 1 : 2);

export function deletions(word: string, depth: number, out = new Set<string>()): Set<string> {
  if (depth === 0) return out;
  for (let i = 0; i < word.length; i++) {
    const v = word.slice(0, i) + word.slice(i + 1);
    if (!out.has(v)) {
      out.add(v);
      deletions(v, depth - 1, out);
    }
  }
  return out;
}

/** All keys a word is stored under. */
export function keysFor(word: string): string[] {
  return [word, ...deletions(word, allowedEdits(word.length))];
}

/** Damerau-Levenshtein distance with transpositions, stopping early above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) rows.push([i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) (rows[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const row = rows[i] as number[];
    const prev = rows[i - 1] as number[];
    let best = Number.POSITIVE_INFINITY;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, ((rows[i - 2] as number[])[j - 2] as number) + 1);
      }
      row[j] = v;
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
  }
  return (rows[a.length] as number[])[b.length] as number;
}
