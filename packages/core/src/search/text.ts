// Turning text into what the search index stores: Chinese split into words and into character
// pairs, CamelCase split into its parts. Accents are folded by SQLite's tokenizer.
import { cut } from "jieba-wasm";

const CJK_RUN = /[㐀-鿿豈-﫿]+/g;
export const HAS_CJK = /[㐀-鿿豈-﫿]/;

/** Chinese words in a run of Chinese text. jieba loads its dictionary on first use (about 150 ms). */
export function chineseWords(run: string): string[] {
  return cut(run, true).filter((w) => w.trim() !== "");
}

/** The text with every Chinese run split into words by spaces. */
export function segment(text: string): string {
  if (!HAS_CJK.test(text)) return text;
  return text.replace(CJK_RUN, (run) => ` ${chineseWords(run).join(" ")} `);
}

/** Overlapping two-character pairs of every Chinese run, in order. A lone character stands alone. */
export function pairs(text: string): string[] {
  const out: string[] = [];
  for (const run of text.match(CJK_RUN) ?? []) {
    if (run.length === 1) out.push(run);
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  }
  return out;
}

/** Every Chinese character once per occurrence, so one character can be found anywhere. */
export function chars(text: string): string[] {
  return (text.match(CJK_RUN) ?? []).flatMap((run) => [...run]);
}

/** Extra words for CamelCase and snake_case identifiers: getWorldModelState → get world model state. */
export function identifierParts(text: string): string {
  const out: string[] = [];
  for (const m of text.matchAll(/\b[A-Za-z][A-Za-z0-9]*(?:[A-Z][a-z0-9]+|_[A-Za-z0-9]+)+\b/g)) {
    out.push(
      m[0]
        .replace(/_/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .toLowerCase(),
    );
  }
  return out.join(" ");
}

/** Latin words of 4 to 20 letters, lower-case and without accents: the vocabulary for typo matching. */
export function typoWords(text: string): string[] {
  const words =
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/\p{Script=Latin}{4,20}/gu) ?? [];
  return words;
}

/** Text prepared for one FTS5 column: words, plus identifier parts. */
export function forIndex(text: string): string {
  const parts = identifierParts(text);
  return parts ? `${segment(text)} ${parts}` : segment(text);
}
