// Spelling (docs/spelling-plan.md, "Where suggestions come from"): what a misspelt word may have
// meant. Candidates come from the chosen English word list and from your own words, each at most
// two letters away (a letter missing, extra, wrong, or two swapped). They are ranked by distance,
// then by keys that sit next to each other, then by whether the note in front of you uses the
// word, then by how often you use it, then by the word list's own order; a spelling chosen for the
// same typo before comes first.

import { type Dictionaries, type English, plainWord, SLIPS } from "./check.ts";

export interface SuggestSources {
  /** Your words near this one, as written, with how often you use each (for the caller's audience). */
  yours: ReadonlyMap<string, number>;
  /** Words the note in front of you uses, in lower case. */
  inNote?: ReadonlySet<string>;
  /** A spelling chosen for this typo before (Pompom's own screens only). */
  chosen?: string;
}

/** Rows of a QWERTY keyboard: a slip to a key beside the meant one is likelier than to one across. */
const ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const PLACE = new Map<string, [number, number]>();
ROWS.forEach((row, r) => {
  [...row].forEach((ch, c) => {
    PLACE.set(ch, [r, c + r * 0.5]);
  });
});
const beside = (a: string, b: string) => {
  const p = PLACE.get(a);
  const q = PLACE.get(b);
  return !!p && !!q && Math.abs(p[0] - q[0]) <= 1 && Math.abs(p[1] - q[1]) <= 1;
};

/** Edits from one word to another, a swap of two letters side by side counting as one. */
export function distance(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const d: number[][] = Array.from({ length: x.length + 1 }, (_, i) =>
    Array.from({ length: y.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= x.length; i++)
    for (let j = 1; j <= y.length; j++) {
      const row = d[i] as number[];
      const up = d[i - 1] as number[];
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      row[j] = Math.min(
        (up[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (up[j - 1] as number) + cost,
      );
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1])
        row[j] = Math.min(row[j] as number, ((d[i - 2] as number[])[j - 2] as number) + 1);
    }
  return (d[x.length] as number[])[y.length] as number;
}

/** How many of the differences between two words of one length are slips to a neighbouring key. */
function keySlips(a: string, b: string): number {
  if (a.length !== b.length) return 0;
  let n = 0;
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i] && beside(a[i] as string, b[i] as string)) n++;
  return n;
}

/** A suggestion written as the typo was: "Teh" gives "The". */
function inCapitals(typo: string, word: string): string {
  if (/^\p{Lu}/u.test(typo) && /^\p{Ll}/u.test(word))
    return word.charAt(0).toUpperCase() + word.slice(1);
  return word;
}

/** Letters tried for a letter missing or wrong: the word list's own, an apostrophe included. */
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz'"];

/**
 * Words one edit from a word (two letters side by side swapped, a wrong letter, a letter extra or
 * missing) that `known` accepts, as written in the word's capitals, the likeliest slip first: a
 * swap, then a key beside the meant one, then a letter extra, then one missing, then any other
 * wrong letter. Each is a lookup, never the word list's own search for suggestions, which can take
 * seconds on a long word that is no word at all (Hunt P, 12 November 2026).
 */
export function oneEditAway(word: string, known: (w: string) => boolean): string[] {
  const lower = word.toLowerCase();
  const x = [...lower];
  const rank = new Map<string, number>();
  const add = (c: string, r: number) => {
    if (c === lower || c === "" || (rank.get(c) ?? Number.POSITIVE_INFINITY) <= r) return;
    if (rank.has(c)) rank.set(c, r);
    else if (known(c)) rank.set(c, r);
    else if (known(c.charAt(0).toUpperCase() + c.slice(1)))
      // A name the word list knows only with its capital: "lodnon" means "London".
      rank.set(c.charAt(0).toUpperCase() + c.slice(1), r);
  };
  const join = (a: string[]) => a.join("");
  for (let i = 0; i + 1 < x.length; i++)
    if (x[i] !== x[i + 1])
      add(join([...x.slice(0, i), x[i + 1] as string, x[i] as string, ...x.slice(i + 2)]), 0);
  for (let i = 0; i < x.length; i++)
    for (const ch of LETTERS)
      if (ch !== x[i])
        add(join([...x.slice(0, i), ch, ...x.slice(i + 1)]), beside(x[i] as string, ch) ? 1 : 4);
  for (let i = 0; i < x.length; i++) add(join([...x.slice(0, i), ...x.slice(i + 1)]), 2);
  for (let i = 0; i <= x.length; i++)
    for (const ch of LETTERS) add(join([...x.slice(0, i), ch, ...x.slice(i)]), 3);
  return [...rank]
    .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([c]) =>
      [...word].length > 1 && word === word.toUpperCase() && word !== word.toLowerCase()
        ? c.toUpperCase()
        : inCapitals(word, c),
    );
}

/** Up to five spellings for a word, the likeliest first. */
export function suggest(
  d: Dictionaries,
  english: English,
  word: string,
  sources: SuggestSources,
  limit = 5,
): string[] {
  const typo = plainWord(word);
  const lower = typo.toLowerCase();
  const list = english === "british" ? d.british : d.american;
  const fromList = list.suggest(typo);
  const order = new Map<string, number>();
  fromList.forEach((w, i) => {
    const k = w.toLowerCase();
    if (!order.has(k)) order.set(k, i);
  });
  const candidates = new Map<string, string>();
  const add = (w: string) => {
    const k = w.toLowerCase();
    if (k !== lower && !candidates.has(k) && distance(lower, k) <= 2) candidates.set(k, w);
  };
  const uses = new Map([...sources.yours].map(([w, n]) => [w.toLowerCase(), n]));
  const slip = SLIPS[lower];
  if (slip) candidates.set(slip, slip);
  for (const w of fromList) add(w);
  for (const w of sources.yours.keys()) add(w);
  if (sources.chosen) candidates.set(sources.chosen.toLowerCase(), sources.chosen);
  const score = (k: string) => [
    k === sources.chosen?.toLowerCase() ? 0 : 1,
    k === slip ? 0 : 1,
    distance(lower, k),
    -keySlips(lower, k),
    sources.inNote?.has(k) ? 0 : 1,
    -(uses.get(k) ?? 0),
    order.get(k) ?? Number.MAX_SAFE_INTEGER,
  ];
  const ranked = [...candidates.keys()].sort((a, b) => {
    const p = score(a);
    const q = score(b);
    for (let i = 0; i < p.length; i++)
      if (p[i] !== q[i]) return (p[i] as number) - (q[i] as number);
    return a < b ? -1 : 1;
  });
  return ranked.slice(0, limit).map((k) => inCapitals(word, candidates.get(k) as string));
}
