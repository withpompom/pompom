// Words as Pompom compares them across texts: normalised (NFKC, full case folding) and split while
// word boundaries are still there. A Latin word, a run of digits, and each Chinese, Japanese or
// Korean character are one token each; spaces and punctuation are dropped. Ask's searches and
// citations use it to tell which words a passage shares with a question.

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
const TOKEN = new RegExp(`[${CJK}]|\\p{N}+|[[\\p{L}\\p{M}]--[${CJK}]]+`, "gv");

/**
 * Case folding: lower case, then the foldings lower case leaves out that matter here: ß and ẞ fold
 * to ss, and final sigma to sigma. Dotless ı stays itself, as folding keeps it.
 */
const fold = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/ß/g, "ss").replace(/ς/g, "σ").normalize("NFKC");

/** The tokens of a text. */
export function tokens(text: string): string[] {
  return fold(text).match(TOKEN) ?? [];
}
