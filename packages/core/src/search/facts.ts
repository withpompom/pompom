// What completion's six additions read from each note (docs/completion-plan.md, section 15): its
// tags, its properties' keys and values, its Chinese names and terms, its words in capitals that
// block Pinyin, and the abbreviations it defines. Worked out as a note is indexed, or by the
// background fill for notes indexed before these tables existed, and kept per note in the index
// so every count can be added up for whoever is asking.

import { tag as jiebaTag } from "jieba-wasm";
import type { Nodes } from "mdast";
import type { ParsedNote } from "../markdown/parse.ts";
import { aboutOf } from "../privacy/boundary.ts";
import { FUNCTION_WORDS } from "../spell/phrases.ts";

/**
 * The rules' version: when it changes, every note's facts are worked out again in the background,
 * newest first, with search served as before. Bump it whenever what a note gives changes.
 */
export const FACTS_VERSION = 4;

export interface TagFact {
  /** As written, without `#`. */
  tag: string;
  /** What a start is matched against, in lower case: the tag whole, and each part after a `/`. */
  part: string;
}

export interface PropFact {
  key: string;
  /** A plain value as written, or null for the key itself (so keys can be offered). */
  value: string | null;
  kind: "key" | "text" | "number" | "bool" | "date";
}

export interface AbbrevFact {
  /** The short form in capitals, without a plural "s": "WM", "LLM". */
  short: string;
  /** The long form as written: "world model", "大语言模型". */
  long: string;
  uses: number;
  /** Chinese long forms have no initials to check, so they need two definitions in two notes. */
  zh: boolean;
}

export interface NoteFacts {
  tags: TagFact[];
  props: PropFact[];
  /** Chinese names and terms of two to four characters, with uses and whether they name the note. */
  /**
   * `found` is set when every use of the term in the note is a word jieba put together itself
   * (`x`), not one its dictionary tags as a name: that holds new names (叶文洁, 杨过, 王一博) and
   * terms (三体, 焙火) but also ordinary Chinese (这是, 超棒), so step 13 decides on the realistic
   * vault which of these count (Codex, 4 November 2026: a filter by common characters dropped real
   * names with 过 or 一 in them and still let 超棒 through).
   */
  zh: { term: string; uses: number; named: boolean; person: boolean; found: boolean }[];
  /** Words in capitals of three letters or more, in lower case, that the spelling tables leave out. */
  caps: { word: string; uses: number }[];
  abbrevs: AbbrevFact[];
}

const HAN_TERM = /^\p{Script=Han}{2,4}$/u;
const HAS_HAN = /\p{Script=Han}/u;
/** jieba's tags for a person, a place and another proper noun; and "x", a word it found itself. */
const NAME_TAGS = new Set(["nr", "ns", "nz", "x"]);
/** Kept for the properties' menus: plain values only, of up to 80 characters. */
const MAX_VALUE = 80;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** Not prose: as section 2 reads a note (code, maths, HTML, tables and the like). */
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
  "table",
]);

const LINKS = new Set(["wikiLink", "link", "linkReference"]);

/**
 * A note's prose as text, block by block: links and everything that is not prose become line
 * ends, so nothing in a link counts. Headings are given apart, since abbreviations leave them out.
 */
function proseBlocks(note: ParsedNote): { text: string; heading: boolean }[] {
  const out: { text: string; heading: boolean }[] = [];
  const collect = (node: Nodes, parts: string[]) => {
    if (NOT_PROSE.has(node.type) || LINKS.has(node.type)) {
      parts.push("\n");
      return;
    }
    if (node.type === "text") parts.push(node.value);
    else if (node.type === "break") parts.push("\n");
    else if ("children" in node) for (const c of node.children) collect(c as Nodes, parts);
  };
  const visit = (node: Nodes) => {
    if (NOT_PROSE.has(node.type)) return;
    if (node.type === "paragraph" || node.type === "heading") {
      const parts: string[] = [];
      collect(node, parts);
      out.push({ text: parts.join(""), heading: node.type === "heading" });
      return;
    }
    if ("children" in node) for (const c of node.children) visit(c as Nodes);
  };
  visit(note.tree);
  return out;
}

/** What a typed start is matched against for a tag, in lower case: the tag whole, and each part after a `/`. */
export function tagStarts(tag: string): string[] {
  const lower = tag.normalize("NFC").toLowerCase();
  return [lower, ...lower.split("/").slice(1).filter(Boolean)];
}

function tagFacts(tags: readonly string[]): TagFact[] {
  const out = new Map<string, TagFact>();
  for (const tag of tags) {
    const t = tag.normalize("NFC");
    for (const part of tagStarts(t)) out.set(`${t}\u0000${part}`, { tag: t, part });
  }
  return [...out.values()];
}

function plainValue(v: unknown): Omit<PropFact, "key"> | undefined {
  if (typeof v === "boolean") return { value: String(v), kind: "bool" };
  if (typeof v === "number" && Number.isFinite(v)) return { value: String(v), kind: "number" };
  if (typeof v !== "string") return undefined;
  const s = v.normalize("NFC");
  if (!s.trim() || s.length > MAX_VALUE || /[\r\n]/.test(s)) return undefined;
  return { value: s, kind: ISO_DATE.test(s) ? "date" : "text" };
}

/** The properties' keys, and their plain values (one level of list), tags left to the tag rows. */
function propFacts(properties: Record<string, unknown>): PropFact[] {
  const out = new Map<string, PropFact>();
  for (const [rawKey, v] of Object.entries(properties)) {
    const key = rawKey.normalize("NFC");
    if (!key.trim() || key.length > MAX_VALUE) continue;
    out.set(`${key}\u0000`, { key, value: null, kind: "key" });
    // Tags, in any capitals, as the parser reads them (parse.ts): not ordinary values.
    if (/^tags?$/i.test(key)) continue;
    for (const item of Array.isArray(v) ? v : [v]) {
      const p = plainValue(item);
      if (p) out.set(`${key}\u0000${p.kind}\u0000${p.value}`, { key, ...p });
    }
  }
  return [...out.values()];
}

/** Chinese runs of a text, each with what stands before it. */
const HAN_RUN = /\p{Script=Han}+/gu;

function zhFacts(note: ParsedNote, prose: string[]): NoteFacts["zh"] {
  const out = new Map<string, NoteFacts["zh"][number]>();
  const put = (term: string, named: boolean, person: boolean, found = false) => {
    const row = out.get(term) ?? { term, uses: 0, named: false, person: false, found: true };
    if (named) row.named = true;
    else row.uses++;
    if (person) row.person = true;
    if (named || !found) row.found = false;
    out.set(term, row);
  };
  for (const name of [note.title, ...note.aliases]) {
    const n = name.normalize("NFC").trim();
    if (HAN_TERM.test(n)) put(n, true, false);
  }
  for (const text of prose) {
    if (!HAS_HAN.test(text)) continue;
    for (const run of text.match(HAN_RUN) ?? []) {
      if (run.length < 2) continue;
      for (const { word, tag } of jiebaTag(run, true))
        if (NAME_TAGS.has(tag) && HAN_TERM.test(word))
          put(word, false, tag === "nr" || tag === "x", tag === "x");
    }
  }
  return [...out.values()];
}

/** Words in capitals (NPM, SSH): the spelling tables leave them out, so Pinyin keeps its own. */
function capsFacts(prose: string[]): NoteFacts["caps"] {
  const out = new Map<string, number>();
  for (const text of prose)
    for (const m of text.matchAll(
      /(?<![\p{Script=Latin}\p{N}])\p{Lu}{3,16}(?![\p{Script=Latin}\p{N}])/gu,
    )) {
      const w = m[0].toLowerCase();
      if (/^[a-z]+$/.test(w)) out.set(w, (out.get(w) ?? 0) + 1);
    }
  return [...out].map(([word, uses]) => ({ word, uses }));
}

const WORD_RE = /\p{L}[\p{L}\p{M}'’-]*/gu;

/**
 * The long form whose initials are the short form's letters, from the words just before (or, for
 * the reverse form, all of the words in the brackets): a function word gives its letter or is
 * skipped; the long form begins and ends with a word that gives a letter. Undefined when none fits.
 */
export function longFormFor(
  words: readonly string[],
  letters: string,
  whole: boolean,
): string | undefined {
  const L = letters.toLowerCase();
  if (L.length < 2 || L.length > 6) return undefined;
  const take = words.slice(-12);
  // Match from the end: i letters left, j words left; returns the index where the long form starts.
  const memo = new Map<string, number | undefined>();
  const match = (i: number, j: number, started: boolean): number | undefined => {
    if (i === 0) return whole ? (j === 0 ? 0 : undefined) : j;
    if (j === 0) return undefined;
    const id = `${i}:${j}:${started}`;
    if (memo.has(id)) return memo.get(id);
    const w = (take[j - 1] as string).toLowerCase();
    let r: number | undefined;
    if (w[0] === L[i - 1]) r = match(i - 1, j - 1, true);
    // A function word inside the long form may give no letter; never at its ends.
    if (r === undefined && started && FUNCTION_WORDS.has(w) && i > 0) {
      const skipped = match(i, j - 1, true);
      if (skipped !== undefined) r = skipped;
    }
    memo.set(id, r);
    return r;
  };
  const start = match(L.length, take.length, false);
  if (start === undefined) return undefined;
  const long = take.slice(start);
  if (long.length < 2 || long.length > 6 + 4) return undefined;
  if (FUNCTION_WORDS.has((long[0] as string).toLowerCase())) return undefined;
  return long.join(" ");
}

const OPEN = "[(（]";
const CLOSE = "[)）]";
const SHORT = "(\\p{Lu}{2,6})(s?)";
const FORWARD = new RegExp(`${OPEN}\\s*${SHORT}\\s*${CLOSE}`, "gu");
const REVERSE = new RegExp(
  `(?<![\\p{Script=Latin}\\p{N}])${SHORT}\\s*${OPEN}([^()（）\\n]{3,80})${CLOSE}`,
  "gu",
);
const ZH_BEFORE = /(\p{Script=Han}{2,})$/u;
const MARKS = /[\n.,;:!?()（）。，；：！？、「」《》"“”]/u;

function abbrevFacts(prose: string[]): AbbrevFact[] {
  const out = new Map<string, AbbrevFact>();
  const put = (short: string, long: string, zh: boolean) => {
    const id = `${short}\u0000${long}`;
    const row = out.get(id) ?? { short, long, uses: 0, zh };
    row.uses++;
    out.set(id, row);
  };
  for (const text of prose) {
    for (const m of text.matchAll(FORWARD)) {
      const short = m[1] as string;
      // The words before the bracket, back to the last mark or line end: a long form never
      // runs back over one.
      const before = text.slice(0, m.index).replace(/[ \t]+$/, "");
      const clause = before.slice(lastMark(before) + 1);
      const zh = ZH_BEFORE.exec(clause);
      if (zh) {
        put(short, (zh[1] as string).slice(-8), true);
        continue;
      }
      const words = [...clause.matchAll(WORD_RE)].map((w) => w[0].replace(/['’-]+$/, ""));
      const long = longFormFor(words, short, false);
      if (long) put(short, long, false);
    }
    for (const m of text.matchAll(REVERSE)) {
      const short = m[1] as string;
      const words = [...(m[3] as string).matchAll(WORD_RE)].map((w) => w[0]);
      const long = longFormFor(words, short, true);
      if (long) put(short, long, false);
    }
  }
  return [...out.values()];
}

/** Where the last mark or line end of a text is (-1 when none): a long form starts after it. */
function lastMark(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) if (MARKS.test(text[i] as string)) return i;
  return -1;
}

/** Everything a note gives towards the six additions. */
export function noteFacts(note: ParsedNote): NoteFacts {
  const tags = tagFacts(note.tags);
  const props = propFacts(note.properties);
  // Terms, words in capitals and abbreviations come from your own prose only (section 2): not
  // clips, captures or agents' notes. A note's own name counts whoever wrote it.
  const yours = aboutOf(note.path, note.title, [], note.properties).from === "yours";
  const blocks = yours ? proseBlocks(note) : [];
  const all = blocks.map((b) => b.text);
  const noHeadings = blocks.filter((b) => !b.heading).map((b) => b.text);
  return {
    tags,
    props,
    zh: zhFacts(note, all),
    caps: capsFacts(all),
    abbrevs: abbrevFacts(noHeadings),
  };
}
