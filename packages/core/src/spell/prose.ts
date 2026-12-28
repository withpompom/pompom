// Spelling (docs/spelling-plan.md): the words of a note's own prose, with where each is. Only
// prose is checked, so the marks mean something: never code, maths, raw HTML, properties, link
// targets, tags, addresses or paths, and never Chinese, Japanese or Korean text. A link's shown
// words are prose, since you wrote them.

import type { Nodes, Root } from "mdast";
import { ADDRESS_ENDS } from "../markdown/address-end.ts";
import { parseTree } from "../markdown/parse.ts";

export interface ProseWord {
  /** The word as written. */
  word: string;
  /** Where it is in the text given, from and to as offsets. */
  from: number;
  to: number;
  /** Written with a capital after a word, not at a sentence's or a line's start: a name's sign. */
  midCap: boolean;
}

/** Nodes whose text is never prose. */
const NOT_PROSE = new Set([
  "code",
  "inlineCode",
  "math",
  "inlineMath",
  "html",
  "yaml",
  "toml",
  "tag",
  "image",
  "imageReference",
  "definition",
]);

/** Words of Latin letters, with an apostrophe or a hyphen inside ("don't", "well-read"). */
const WORD =
  /\p{Script=Latin}[\p{Script=Latin}\p{M}]*(?:['’-]\p{Script=Latin}[\p{Script=Latin}\p{M}]*)*/gu;
/** What may stand beside a word and make it part of something else: a digit, a path, a name. */
const JOINED = /[\p{N}_/\\@#.]/u;
/** Addresses, emails and paths inside running text, never words to check. */
const NOT_WORDS = new RegExp(
  String.raw`\b(?:https?:\/\/|www\.)[^\s${ADDRESS_ENDS}]+|\S+@\S+\.\S+|(?:\.{0,2}\/)?(?:[\w\-]+\/)+[\w.\-]+|\b[\w\-]+\.(?:md|png|jpe?g|gif|pdf|txt|ts|js|json|html?|css|py)\b`,
  "giu",
);
/**
 * Emoji short names (docs/emoji-plan.md, section 3): `:tada:` from GitHub or Slack, and a `:name`
 * being typed at a trigger, are names, not prose, so they are never marked or counted as your words.
 */
const SHORT_NAMES = /(?<=^|[\s([（]):(?:[A-Za-z0-9+][\w+-]*:|[A-Za-z0-9+][\w+-]+(?=\s|$))/gu;
/** Ends a sentence: a full stop, question or exclamation mark, in English or Chinese. */
const SENTENCE_END = /[.!?。！？]/;

/**
 * Whether a word is one to check at all: of three letters or more, no capitals inside it (iPhone,
 * GitHub) and not all capitals (NASA, GPU). Digits and paths are ruled out by what stands beside it.
 */
export function checkable(word: string): boolean {
  const letters = word.replace(/['’-]/g, "");
  if ([...letters].length <= 2) return false;
  if (letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return false;
  if (/\p{Ll}.*\p{Lu}/u.test(letters)) return false;
  return true;
}

/** The checkable words in a span of the text, from `from` to `to`. */
function wordsIn(text: string, from: number, to: number, out: ProseWord[]) {
  const blank = (m: string) => " ".repeat(m.length);
  const span = text.slice(from, to).replace(NOT_WORDS, blank).replace(SHORT_NAMES, blank);
  for (const m of span.matchAll(WORD)) {
    const start = from + (m.index ?? 0);
    const end = start + m[0].length;
    const before = text[start - 1] ?? "";
    const after = text[end] ?? "";
    if (
      JOINED.test(before) ||
      (JOINED.test(after) && !/^[.]\s|^[.]$/.test(text.slice(end, end + 2)))
    )
      continue;
    // A trailing apostrophe or hyphen is not the word's own.
    const word = m[0].replace(/['’-]+$/, "");
    if (!checkable(word)) continue;
    out.push({ word, from: start, to: start + word.length, midCap: midCapital(text, start, word) });
  }
}

/** Whether a word starting with a capital stands in the middle of a sentence. */
function midCapital(text: string, at: number, word: string): boolean {
  if (!/^\p{Lu}/u.test(word)) return false;
  let i = at - 1;
  while (i >= 0 && /[\s"'“‘(（「《*_~]/.test(text[i] ?? "") && text[i] !== "\n") i--;
  if (i < 0 || text[i] === "\n") return false;
  return !SENTENCE_END.test(text[i] ?? "");
}

/**
 * The spans of a Markdown text that are its own prose, in order, as [from, to] offsets: text, and a
 * link's shown words, never code, maths, raw HTML, properties, tags, pictures or link targets. A
 * bare address made a link is left out. Spelling reads words from these (`proseWords`), and emoji
 * counting reads emoji from them (`spell/words.ts`, `noteEmoji`).
 */
export function proseSpans(text: string, tree: Root = parseTree(text)): [number, number][] {
  const out: [number, number][] = [];
  const walk = (node: Nodes) => {
    if (NOT_PROSE.has(node.type)) return;
    const pos = node.position;
    if (node.type === "wikiLink") {
      // Only the words shown in place of the target: [[note|shown words]].
      if (
        !node.embed &&
        node.display &&
        pos?.start.offset !== undefined &&
        pos.end.offset !== undefined
      ) {
        // The words after the last | as written, spaces and all: the parser trims them.
        const end = pos.end.offset - 2;
        const bar = text.lastIndexOf("|", end);
        if (bar > pos.start.offset) out.push([bar + 1, end]);
      }
      return;
    }
    // A bare address made a link by GFM shows the address itself: not words.
    if (node.type === "link" && node.children.length === 1) {
      const only = node.children[0];
      if (only?.type === "text" && (only.value === node.url || `mailto:${only.value}` === node.url))
        return;
    }
    if (node.type === "text") {
      if (pos?.start.offset !== undefined && pos.end.offset !== undefined)
        out.push([pos.start.offset, pos.end.offset]);
      return;
    }
    if ("children" in node) for (const child of node.children) walk(child as Nodes);
  };
  walk(tree);
  return out;
}

/** The words of a Markdown text's prose, in order. */
export function proseWords(text: string, tree: Root = parseTree(text)): ProseWord[] {
  const out: ProseWord[] = [];
  for (const [from, to] of proseSpans(text, tree)) wordsIn(text, from, to, out);
  return out;
}
