// Questions made from a vault's own notes (Whiskers kind 8, docs/hand-checks-plan.md, part 8): for
// each note, a question in English, Chinese or both, built around words the note holds, as someone
// would type it into the command bar ("宽带什么时候续?", "When is my passport due?"). A core check
// searches each by words and expects its note back; Stream A's walker types them into the bar.
// The asking words in the templates are the ones words search leaves out of a question
// (packages/core/src/search/question.ts), so what is left is exactly the note's own words.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Random } from "./random.ts";
import { ZH_WORDS } from "./words.ts";

export interface NoteText {
  /** The note's path in the vault, with forward slashes. */
  path: string;
  text: string;
}

export interface GeneratedQuestion {
  /**
   * The note's path and the kind, `Notes/Passport.md#en`: the same question for the same note and
   * seed whatever other notes the vault holds, so a known failure can name it.
   */
  id: string;
  /** The question as typed. */
  query: string;
  /** The note whose words it asks about. */
  path: string;
  /** The note's own words in it, in the order the question has them. */
  keys: string[];
  kind: "en" | "zh" | "mixed";
}

export interface QuestionOptions {
  seed?: number;
  /** Questions per note at most (default 3: one of each kind the note's words allow). */
  perNote?: number;
  /**
   * Chinese words in a run of Chinese text, as someone would type them: core passes its own
   * segmenter (jieba). Without one, a short run is a word and a longer one gives the test kit's
   * vocabulary words inside it. Two characters cut from the middle of two words are never a key.
   */
  words?: (run: string) => string[];
  /**
   * The note's text as the index reads it: core passes its own parser's, so a key is always a word
   * search holds (Codex's review, 27 November 2026: a copy of the parser's rules drifts). Without
   * one, the kit's own approximation (`prose`) is used.
   */
  readable?: (note: NoteText) => string;
}

/** Every Markdown note under `folder`, skipping dot folders (.git, .pompom). */
export function readNotes(folder: string): NoteText[] {
  const out: NoteText[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.md$/i.test(entry.name))
        out.push({
          path: relative(folder, full).split(sep).join("/"),
          text: readFileSync(full, "utf8"),
        });
    }
  };
  walk(folder);
  return out;
}

// English: opening word, at most one helping word, then small words (all left out of the search).
const EN_TEMPLATES: ((a: string, b: string) => string)[] = [
  (a) => `When is my ${a}?`,
  (a) => `What is the ${a}?`,
  (a) => `Where is ${a}?`,
  (a) => `how do I ${a}`,
  (a, b) => `Who has the ${a} ${b}?`,
  (a, b) => `Is the ${a} ${b}?`,
  (a) => `why are ${a} `,
];
// Chinese: asking words between or around the note's words, never a word that stays.
const ZH_TEMPLATES: ((a: string, b: string) => string)[] = [
  (a, b) => `${a}什么时候${b}?`,
  (a) => `${a}是什么？`,
  (a) => `我的${a}怎么样`,
  (a) => `${a}吗？`,
  (a) => `有没有${a}？`,
  (a) => `为什么${a}`,
  (a, b) => `${a}能不能${b}`,
  (a) => `哪个${a}`,
  (a, b) => `${a}如何${b}？`,
];
const MIXED_TEMPLATES: ((en: string, zh: string) => string)[] = [
  (en, zh) => `${en}什么时候${zh}?`,
  (_en, zh) => `What is ${zh}?`,
  (en, zh) => `${zh}是不是${en}`,
  (en, zh) => `how do I ${en} ${zh}`,
];

/** Words a question leaves out, or that read as grammar: never a key. */
const EN_SKIP = new Set(
  `about above after again against because before being below between could doing during
  further having other their there these those through under until where which while whose
  would should shall might every since still though within without`.split(/\s+/),
);
/** Characters an asking word or an edge rule may take or join: a key holds none of them. */
const ZH_SKIP = /[什么谁哪几多少怎如何吗呢吧啊呀是的了我你他她它这那有没不任无论为可以能要样时候]/u;

const LATIN_WORD = /(?<![\p{L}\p{N}_'’-])\p{Script=Latin}{5,}(?![\p{L}\p{N}_'’-])/gu;
const HAN_RUN = /\p{Script=Han}{2,}/gu;

/** The note's readable text: no properties, code, link targets, addresses or HTML. */
function prose(text: string): string {
  return (
    text
      // As the index reads it: composed letters, so "pre\u0301paration" is one word (Codex).
      .normalize("NFC")
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
      .replace(/^(```|~~~)[\s\S]*?^\1/gm, " ")
      .replace(/`[^`\n]*`/g, " ")
      .replace(/!?\[\[[^\]\n]*\]\]/g, " ")
      // Reference definitions and reference pictures say nothing; a reference link keeps its words,
      // not its label (Codex, 27 November 2026).
      .replace(/^ {0,3}\[[^\]\n]+\]:.*$/gm, " ")
      .replace(/!\[[^\]\n]*\]\[[^\]\n]*\]/g, " ")
      .replace(/\]\[[^\]\n]*\]/g, "] ")
      // An entity is one character in the index (&hellip; is …), never a word.
      .replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, " ")
      .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
      .replace(/\]\([^)\n]*\)/g, "] ")
      // Raw HTML blocks, pictures' descriptions and callout markers are words search leaves out (27 November 2026).
      // A comment, and a pre, script or style block, run to their end past blank lines, as the
      // parser reads them (Claude's review, 27 November 2026).
      .replace(/<!--[\s\S]*?(?:-->|$(?![\s\S]))/g, " ")
      .replace(/<(pre|script|style|textarea)\b[\s\S]*?(?:<\/\1>|$(?![\s\S]))/gi, " ")
      .replace(/^[ \t>]*<[\s\S]*?(?:\r?\n[ \t]*\r?\n|$(?![\s\S]))/gm, "\n")
      .replace(/<[^>]*>/g, " ")
      .replace(/\[![\p{L}-]+\][+-]?/gu, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, " ")
      .replace(/%%[\s\S]*?%%/g, " ")
      .replace(/(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_/-]+/gu, " ")
  );
}

function englishKeys(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(LATIN_WORD)) {
    const w = m[0];
    if (!EN_SKIP.has(w.toLowerCase())) seen.add(w);
  }
  return [...seen];
}

const VOCABULARY = ZH_WORDS.filter((w) => [...w].length >= 2);

function vocabularyWords(run: string): string[] {
  const n = [...run].length;
  if (n <= 4) return [run];
  return VOCABULARY.filter((w) => run.includes(w));
}

function chineseKeys(text: string, words: (run: string) => string[]): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(HAN_RUN))
    for (const w of words(m[0])) {
      const n = [...w].length;
      if (n >= 2 && n <= 4 && /^\p{Script=Han}+$/u.test(w) && !ZH_SKIP.test(w)) seen.add(w);
    }
  return [...seen];
}

/** FNV-1a of a note's path, so each note draws from its own stream for one seed. */
function pathHash(path: string): number {
  let h = 0x811c9dc5;
  for (const c of new TextEncoder().encode(path)) h = Math.imul(h ^ c, 0x01000193);
  return h >>> 0;
}

/**
 * Questions about the notes, the same for the same note and seed whatever other notes there are. A
 * note with English words gets an English question, one with Chinese a Chinese one, one with both
 * a mixed one too.
 */
export function questionsFrom(notes: NoteText[], o: QuestionOptions = {}): GeneratedQuestion[] {
  const seed = o.seed ?? 8;
  const perNote = o.perNote ?? 3;
  const out: GeneratedQuestion[] = [];
  for (const note of notes) {
    const random = new Random((seed ^ pathHash(note.path)) >>> 0);
    const text = o.readable ? o.readable(note) : prose(note.text);
    const en = englishKeys(text);
    const zh = chineseKeys(text, o.words ?? vocabularyWords);
    const made: GeneratedQuestion[] = [];
    const two = (keys: string[]) => {
      const a = random.pick(keys);
      const rest = keys.filter((k) => k !== a);
      return [a, rest.length > 0 ? random.pick(rest) : a] as const;
    };
    if (en.length > 0) {
      const [a, b] = two(en);
      const t = random.pick(EN_TEMPLATES);
      const query = t(a, b);
      made.push({
        id: `${note.path}#en`,
        query,
        path: note.path,
        keys: t.length > 1 && a !== b ? [a, b] : [a],
        kind: "en",
      });
    }
    if (zh.length > 0) {
      const [a, b] = two(zh);
      const t = random.pick(ZH_TEMPLATES);
      const query = t(a, b);
      made.push({
        id: `${note.path}#zh`,
        query,
        path: note.path,
        keys: t.length > 1 && a !== b ? [a, b] : [a],
        kind: "zh",
      });
    }
    if (en.length > 0 && zh.length > 0) {
      const a = random.pick(en);
      const b = random.pick(zh);
      const t = random.pick(MIXED_TEMPLATES);
      const query = t(a, b);
      const keys = (query.includes(a) ? [a, b] : [b]).sort(
        (x, y) => query.indexOf(x) - query.indexOf(y),
      );
      made.push({ id: `${note.path}#mixed`, query, path: note.path, keys, kind: "mixed" });
    }
    out.push(...made.slice(0, perNote));
  }
  return out;
}
