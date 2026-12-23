// Whether the words in the command bar look like a question (docs/ask-plan.md, section 3): a plain
// rule, no model, so the Ask row can be put first when you plainly asked. English by whole words,
// Chinese by its question words and marks; mixed text by either.

const EN_FIRST = new Set([
  "what",
  "what's",
  "whats",
  "why",
  "how",
  "when",
  "where",
  "who",
  "which",
  "did",
  "do",
  "does",
  "is",
  "are",
  "can",
  "could",
  "should",
  "would",
]);
/** Requests that start a question without a question word. */
const EN_REQUEST = /^(?:summari[sz]e|compare|list|explain|tell me|find me)(?![\p{L}\p{N}'’-])/iu;

const ZH_END = /[？吗呢吧]\s*$/u;
const ZH_WORDS =
  /什么|为什么|怎么|怎样|如何|谁|是否|有没有|能不能|可不可以|是不是|要不要|何时|几时/u;
/** 哪, but not in 哪怕 ("even if"). */
const ZH_WHICH = /哪(?!怕)/u;
/** 几 or 多少 counting something, or at the end; not 几何, 几乎 or 多少有点. */
const ZH_COUNT = /(?:几|多少)(?:[个次天本篇条年月号点岁人钱块]|\s*$)/u;
const ZH_REQUEST = /^(?:总结|比较|列出|解释)/u;

export function looksLikeQuestion(raw: string): boolean {
  const text = raw.normalize("NFC").trim();
  if (text === "") return false;
  if (/[?？]\s*$/u.test(text)) return true;
  // English: the first word, whole; or a request at the start.
  const first = /^[\p{L}'’]+/u.exec(text)?.[0]?.toLowerCase().replace(/’/g, "'");
  // A whole word: not the start of "how-to" or "is2".
  if (first && EN_FIRST.has(first) && !/^[\p{N}_-]/u.test(text.slice(first.length))) return true;
  if (EN_REQUEST.test(text)) return true;
  // Chinese.
  if (!/\p{Script=Han}/u.test(text)) return false;
  return (
    ZH_END.test(text) ||
    ZH_WORDS.test(text) ||
    ZH_WHICH.test(text) ||
    ZH_COUNT.test(text) ||
    ZH_REQUEST.test(text)
  );
}

/** Whether the words name a note: a title or alias equal to them, ignoring case and a final "?". */
export function titleMatches(text: string, names: string[]): boolean {
  const norm = (s: string) =>
    s
      .normalize("NFC")
      .trim()
      .replace(/[?？]\s*$/u, "")
      .trim()
      .toLowerCase();
  const t = norm(text);
  return t !== "" && names.some((n) => norm(n) === t);
}
