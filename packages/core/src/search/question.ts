// A question's own words (bug, 24 November 2026: "宽带什么时候续?" found nothing by its words,
// though Renewal Table has a 宽带 row). Words search asks for every word typed, and a question's
// asking words (什么时候, 吗, what, when, is) are seldom in the note that answers it, so they are
// left out of the words search when the text reads as a question. What is left must still hold a
// letter or a number; otherwise the text is searched as typed. A title is still matched by the
// words as typed (search.ts), so "How to Read a Book" keeps its own title's place.

/**
 * Whether the words look like a question: the same plain rule as the bar's own
 * (`apps/web/src/question.ts`, docs/ask-plan.md, section 3), which puts the Ask row first; the web
 * app cannot import core, so `question.test.ts` checks the two agree.
 */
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
const EN_REQUEST = /^(?:summari[sz]e|compare|list|explain|tell me|find me)(?![\p{L}\p{N}'’-])/iu;
const ZH_END = /[？吗呢吧]\s*$/u;
const ZH_WORDS =
  /什么|为什么|怎么|怎样|如何|谁|是否|有没有|能不能|可不可以|是不是|要不要|何时|几时/u;
const ZH_WHICH = /哪(?!怕)/u;
const ZH_COUNT = /(?:几|多少)(?:[个次天本篇条年月号点岁人钱块]|\s*$)/u;
const ZH_REQUEST = /^(?:总结|比较|列出|解释)/u;

export function looksLikeQuestion(raw: string): boolean {
  const text = raw.normalize("NFC").trim();
  if (text === "") return false;
  if (/[?？]\s*$/u.test(text)) return true;
  const first = /^[\p{L}'’]+/u.exec(text)?.[0]?.toLowerCase().replace(/’/g, "'");
  if (first && EN_FIRST.has(first) && !/^[\p{N}_-]/u.test(text.slice(first.length))) return true;
  if (EN_REQUEST.test(text)) return true;
  if (!/\p{Script=Han}/u.test(text)) return false;
  return (
    ZH_END.test(text) ||
    ZH_WORDS.test(text) ||
    ZH_WHICH.test(text) ||
    ZH_COUNT.test(text) ||
    ZH_REQUEST.test(text)
  );
}

/**
 * Chinese asking words, longest first so 什么时候 goes before 什么. Not after 没, 任, 无, 不 or 论
 * (没什么 "nothing much", 任何时候 "any time", 不怎么 "not very", 无论如何 "anyway"), and 多少 or 几
 * only when counting (not 多少有点, 几乎, 几何).
 */
const CJK_ASKING =
  /(?<![没任无不论])(?:什么时候|可不可以|为什么|怎么样|怎么办|是不是|有没有|能不能|要不要|什么|怎么|怎样|哪里|哪儿|哪个|哪些|哪天|几时|何时|如何|(?:多少|几)(?=[个次天本篇条年月号点岁人钱块]|\s|$))/gu;
/**
 * Small words left at the edges once the asking words go: 宽带是…续的 is 宽带 and 续. Only where
 * they are grammar, not part of a word (Codex round 2: 知了 is a word): 我, 我的, 你的 or 是 at the
 * start of the question, 是 just before an asking word, and the closing particles only at the very
 * end of the question.
 */
const CJK_EDGE_START = /^(?:我的|你的|我|是)+/u;
const CJK_BEFORE_ASKING = /是+$/u;
/** Particles that end a question and never a word; 了 can (知了), so it stays (Codex round 3). */
const CJK_EDGE_END = /(?:呢|吗|吧|啊|呀)+$/u;
/** 的 closing 是…的 (宽带是什么时候续的), only when a 是 stood before the asking word. */
const CJK_SHI_DE = /的$/u;

/** English words that open a question. */
const EN_OPENING = new Set([
  "what",
  "what's",
  "whats",
  "when",
  "when's",
  "where",
  "where's",
  "which",
  "who",
  "who's",
  "whom",
  "whose",
  "why",
  "how",
  "how's",
]);
/** The helping word after the opening word (one only, so "Who is Will Smith" keeps Will). */
const EN_HELPING = new Set([
  "is",
  "are",
  "was",
  "were",
  "am",
  "do",
  "does",
  "did",
  "can",
  "could",
  "should",
  "would",
  "will",
  "shall",
  "has",
  "have",
  "had",
  "to",
]);
/** Then the small words before what the question is about. */
const EN_SMALL = new Set([
  "the",
  "a",
  "an",
  "i",
  "me",
  "my",
  "we",
  "our",
  "you",
  "your",
  "it",
  "its",
]);

const worded = (s: string) => /[\p{L}\p{N}]/u.test(s);

/**
 * The text to search by words: a question without its asking words, or the text as typed. A quoted
 * phrase is the user's own exact words, so text with a quote mark is never changed. A question
 * that ended with its mark or a space ends with a space, so its last word reads as finished, not as
 * one still being typed ("due?" and "due " never match "duel").
 */
export function withoutAskingWords(query: string): string {
  if (query.includes('"') || !looksLikeQuestion(query)) return query;
  const trimmed = query.trim();
  const marked = /[?？]$/u.test(trimmed);
  // A last word followed by its mark or a space is finished (Codex round 2: "due " never "duel").
  const finished = marked || /\s$/u.test(query);
  let out = trimmed.replace(/[?？]+/gu, " ");
  // Chinese: the asking words, then the small words left at the edges of each run.
  const pieces = out.replace(CJK_ASKING, " \u0000 ").split(/\s+/).filter(Boolean);
  const shiDe = pieces.some((p, n) => pieces[n + 1] === "\u0000" && /是$/u.test(p));
  out = pieces
    .map((piece, n) => {
      if (piece === "\u0000" || !/\p{Script=Han}/u.test(piece)) return piece;
      let cut = piece;
      if (n === 0) cut = cut.replace(CJK_EDGE_START, "");
      if (n === pieces.length - 1) {
        cut = cut.replace(CJK_EDGE_END, "");
        if (shiDe) cut = cut.replace(CJK_SHI_DE, "");
      } else if (pieces[n + 1] === "\u0000") cut = cut.replace(CJK_BEFORE_ASKING, "");
      return worded(cut) ? cut : piece;
    })
    .filter((piece) => piece !== "\u0000")
    .join(" ");
  // English: the opening word, one helping word, then small words; never words further on.
  const words = out.split(/\s+/).filter(Boolean);
  const at = (n: number) => words[n]?.toLowerCase().replace(/’/g, "'") ?? "";
  let i = 0;
  if (EN_OPENING.has(at(0))) {
    i = 1;
    if (EN_HELPING.has(at(i))) i++;
  } else if (marked && EN_HELPING.has(at(0))) i = 1;
  // Small words only as typed in small letters ("I" excepted): a capital is likely a name, as in
  // "When did It premiere?" (Codex round 2).
  // Written all in capitals, case says nothing about names (WHEN IS MY PASSPORT DUE?).
  const shouting = !/\p{Ll}/u.test(out);
  const small = (n: number) =>
    EN_SMALL.has(at(n)) && (shouting || words[n] === "I" || words[n] === at(n));
  if (i > 0) while (i < words.length - 1 && small(i)) i++;
  out = words.slice(i).join(" ").trim();
  if (!worded(out)) return query;
  return finished ? `${out} ` : out;
}
