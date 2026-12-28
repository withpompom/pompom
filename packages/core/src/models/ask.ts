// Ask (step 16): an answer from your notes, citing them. Two calls through `callModel`, so the
// boundary, the quotation check and the call log apply to each: the question becomes search
// phrases; Pompom chooses passages from public notes; the answer cites them by number. Every
// citation is checked against what was sent, every source is classified again before the answer is
// shown or saved, and the model's words are never treated as markup.

import { randomBytes } from "node:crypto";
import { portableName } from "../files/names.ts";
import { parseNoteKept, withParseCache } from "../markdown/parse.ts";
import { citable, citesFor } from "../privacy/answers.ts";
import {
  type AskPassage,
  aboutOf,
  captureInput,
  depKey,
  depPathNow,
  depPrivacy,
  type History,
  type Locator,
  linkPathNow,
  type MeaningFinder,
  pdfPassageShown,
  privacyNow,
  quotedCells,
  quotedIn,
  type Receipt,
  type RowLocator,
  type SourcedReads,
  today,
  twinsOf,
  warmAskSearches,
  withLinksSaid,
} from "../privacy/boundary.ts";
import {
  classifyNote,
  markedAsScreenshot,
  noteFacts,
  type PrivacyPolicy,
  readPolicy,
} from "../privacy/classify.ts";
import { warmSearchThread } from "../search/search-thread.ts";
import type { SearchIndex } from "../search/store.ts";
import { chineseWords } from "../search/text.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { noteId } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { ThreadOwner } from "../write/ask-threads.ts";
import type { Records } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { stringify as toYaml } from "../yaml-quiet.ts";
import {
  checkChain,
  depsOf,
  identityOf,
  type OriginIdentity,
  originPrivacy,
  routeFor,
} from "./ask-chain.ts";
import {
  AskCancelled,
  callModel,
  type KeyReader,
  type ModelTransport,
  NothingToSend,
} from "./call.ts";

/** How many passages, from how many paragraphs of one note, in how much text. */
const PASSAGES = { max: 12, perNote: 3, maxChars: 40_000, neighbours: 12 };
/** How long an answer can be saved after it was shown. */
const KEEP_MS = 30 * 60 * 1000;

/**
 * A piece of an answer: words, or a citation. A citation's `words` are the passage's own words its
 * quotation named, checked by core (docs/ask-signature-plan.md, part B); words in a sentence with no
 * surviving citation carry `noSource`, so the screen can say "No source cited"; words of a sentence
 * saying what the notes do not hold ("Your notes don't say when the trial ended.") carry `gap`.
 */
export type Segment =
  | { text: string; noSource?: true; gap?: true }
  | { cite: number; words?: string; cells?: CitedCell[] };

/**
 * A cell a citation of a table's row rests on (docs/ask-tables-plan.md, step 4): its column's place,
 * from 1, the range of its shown value the quotation covers, and those words.
 */
export interface CitedCell {
  column: number;
  from: number;
  to: number;
  text: string;
}

/**
 * What Ask has done so far, for the screen that asked (part L): the notes found, then the answer
 * as it streams, up to its last complete sentence, each citation in it checked as the finished
 * answer's are. The finished answer, checked again whole, replaces all of it.
 */
export type AskProgress =
  | { kind: "found"; notes: number; titles: string[] }
  | { kind: "draft"; segments: Segment[] };

/** How often a growing answer is shown again, at most. */
export const DRAFT_MS = 100;

/** Control characters, which never reach a screen or a terminal. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: taking control characters out
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * The part of a growing answer that can be shown, cleaned as a finished answer is: up to the end
 * of its last complete sentence (or line), read with the finished answer's own citation reader, and
 * never at or after a citation whose reading more text could still change (a quotation not yet
 * closed, a number not yet bracketed). Codex: the draft and the finished answer must agree.
 */
export function draftOf(text: string): string {
  const clean = text.replace(CONTROL, "");
  let limit = clean.length;
  // "[2" or "[2 " at the very end: a citation still being written.
  const open = /\[\d*[ \t]*[:：]?[ \t]*$/.exec(clean);
  if (open) limit = open.index;
  const cites = citationsIn(clean);
  for (const c of cites) {
    if (!c.malformed) continue;
    // A quotation read as unclosed only because nothing has ended it yet (no line's end, no next
    // quoted citation): more text may close it, and then all of it is the citation's.
    // Read from just after its opening quote, as the reader does.
    const opening = /^\[\d+[ \t]*[:：]?[ \t]*["“「]/.exec(clean.slice(c.start));
    const rest = clean.slice(c.start + (opening ? opening[0].length : 1));
    if (
      !rest.includes("\n") &&
      !new RegExp(QUOTED_START.source).test(rest) &&
      !new RegExp(QUOTE_END.source).test(rest)
    )
      limit = Math.min(limit, c.start);
  }
  let cut = 0;
  let k = 0;
  for (let i = 0; i < limit; i++) {
    const c = cites[k];
    if (c && i >= c.start) {
      if (c.end > limit) break;
      i = c.end - 1;
      k++;
      continue;
    }
    const ch = clean[i] as string;
    if (ch !== "\n" && !/[.!?。！？]/.test(ch)) continue;
    // A full stop inside a number ("3.5") is not an end: one is followed by a space or a line's
    // end; Chinese stops end where they are.
    const next = clean[i + 1];
    if (ch === "\n" || /[。！？]/.test(ch) || next === " " || next === "\n") cut = i + 1;
  }
  return clean.slice(0, cut);
}

export interface AskSource {
  n: number;
  path: string;
  title: string;
  headingPath: string[];
  /** The paragraph's position in its note when it was sent. */
  pos: number;
  /** The paragraph's first line in its note as it is now, to open it there. */
  line?: number;
  /** Verified: the paragraph is where it was. Moved: elsewhere in the note, or the note moved. */
  status: "verified" | "moved";
  /** Where the note is now, if it moved. */
  now?: string;
  /** Yours, a clip, or an answer Pompom saved before (inferred, never your own words), or a PDF. */
  kind: "yours" | "clip" | "answer" | "agent" | "pdf";
  /**
   * An agent's note: who made it (its `created_by`, else the history's first author), and whether
   * you have written in it since, from the origins record that flags a note until you write in it
   * (23 November 2026, "a": "Made by <name>, edited by you").
   */
  madeBy?: string;
  editedByYou?: true;
  /** A PDF's page the passage came from (docs/capture-step4-1b-plan.md, section 8). */
  page?: number;
  /** When its note was last changed, ms. */
  modified?: number;
  /**
   * A table's row (docs/ask-tables-plan.md, step 5): `line` is the row's line, and the table's
   * header line, so the note opens with the row in view and the cited cells lit; `text`, the row's
   * line as written now, so the screen lights the row only while that line is still it (Codex
   * review: two rows swapped since the answer).
   */
  row?: { line: number; tableLine: number; text: string };
}

export interface AskAnswer {
  id: string;
  /** The thread it belongs to, when follow-ups are on. */
  thread?: string;
  /** Its turn in the thread, from 1. */
  turn?: number;
  /** "Also what the model knows" was on: a paragraph citing nothing is the model's. */
  withModelKnowledge?: boolean;
  question: string;
  /** Words quoted from a public note by "Ask about this", kept apart from the typed question. */
  about?: string;
  phrases: string[];
  segments: Segment[];
  sources: AskSource[];
  /** Citations the model made to passages that were not sent, taken out of the text. */
  removed: number;
  /** Citations with no quotation (kept, with no words to light). */
  unquoted?: number;
  /** Citations whose quotation is not in the passage sent, taken out of the text (part B). */
  quotesDropped?: number;
  /** How many notes went to the model in the answer call. */
  notesSent: number;
  costMicro?: number;
  /**
   * Text from screenshots was found but left out, the screenshots setting being off
   * (docs/capture-step5-plan.md, part B item 5): the answer says so, the setting one click away.
   */
  screenshotsLeftOut?: true;
}

/** Withheld: a source changed since the call, so the answer may not be shown or saved. */
export class AskChanged extends Error {
  constructor() {
    super("A note this answer used has changed since. Ask again.");
    this.name = "AskChanged";
  }
}

/** Nothing in your notes to answer from. */
export class AskNothingFound extends Error {
  readonly phrases: string[];
  constructor(phrases: string[]) {
    super("Nothing in your notes to answer that from.");
    this.name = "AskNothingFound";
    this.phrases = phrases;
  }
}

/** Words that say little about what a question is about. */
const STOP = new Set(
  "the and for are was were what which who whom whose when where why how does did done has have had with from into onto about that this these those there their then than they them you your yours mine our ours its it's can could should would will shall may might must not any all some more most much many very just also only like such over under after before while been being per via say said says tell told get got make made use used using one two way ways thing things something according should".split(
    " ",
  ),
);
const STOP_ZH = new Set([
  "什么",
  "为什么",
  "怎么",
  "怎样",
  "哪些",
  "哪几种",
  "是不是",
  "有没有",
  "关系",
  "问题",
  "时候",
  "那个",
  "这个",
  "我们",
  "他们",
  "应该",
  "可以",
  "多少",
  "最难",
  "地方",
]);

/**
 * The words of a question worth searching for alone: Latin words of three letters or more that say
 * something, and Chinese words of two characters or more.
 */
export function keywordsOf(question: string): string[] {
  const out: string[] = [];
  for (const m of question
    .normalize("NFKC")
    .matchAll(/[\p{Script=Han}]+|[\p{L}\p{N}][\p{L}\p{N}_'-]*/gu)) {
    const w = m[0];
    if (/\p{Script=Han}/u.test(w)) {
      for (const z of chineseWords(w)) if (z.length >= 2 && !STOP_ZH.has(z)) out.push(z);
    } else if (w.length >= 3 && !STOP.has(w.toLowerCase())) out.push(w);
  }
  return [...new Set(out)].slice(0, 8);
}

/** What Ask searches for: the question, the model's phrases, and the question's keywords alone. */
export const queriesFor = (question: string, phrases: string[]) => [
  question,
  ...phrases,
  ...keywordsOf(question),
];

/**
 * Search phrases taken from the model's reply: five in the question's language and two again in
 * the other of English and Chinese, so a question finds notes written in either (the
 * cross-language diagnosis, 14 November 2026: an English question's phrases found no Chinese note).
 */
export const ASK_PHRASES = 7;

/** Search phrases from the model's reply: plain lines, at most `ASK_PHRASES`, each short. */
export function phrasesOf(reply: string): string[] {
  // A phrase the reply gives twice is searched once: case and spacing aside, so "Pet insurance"
  // and "pet  insurance" are one (Ask, 23 November 2026: "Searched for" listed repeats).
  const seen = new Set<string>();
  return reply
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/^["'“”]+|["'“”]+$/g, "")
        .replace(/[\p{Cc}]/gu, "")
        .trim(),
    )
    .filter((l) => l.length > 0 && l.length <= 120)
    .filter((l) => {
      const key = l.toLowerCase().replace(/\s+/g, "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, ASK_PHRASES);
}

/** The answer's text, split at its citations; numbers not in the receipt are taken out. */
export function segmentsOf(
  text: string,
  valid: Set<number>,
  /**
   * The passage's own words a quotation names (with the cells they cover, for a table's row), or
   * null: a citation whose quotation is not there is dropped.
   */
  quotedBy?: (n: number, quote: string) => string | { words: string; cells: CitedCell[] } | null,
  /** A growing answer's draft: "No source cited" waits for the finished answer. */
  draft?: boolean,
): { segments: Segment[]; removed: number; unquoted: number; dropped: number } {
  // Control characters never reach a screen or a terminal.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: taking control characters out
  const clean = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
  const segments: Segment[] = [];
  let removed = 0;
  let unquoted = 0;
  let dropped = 0;
  let last = 0;
  const cites = citationsIn(clean);
  // Any run of digits: a number outside the receipt, however long, is taken out. A quotation may
  // follow the number, in straight, curly or corner quotes: [2 "words"], [2 “words”], [2 「words」].
  for (const c of cites) {
    const before = clean.slice(last, c.start);
    if (before) segments.push({ text: before });
    last = c.end;
    if (!valid.has(c.n)) {
      removed++;
      continue;
    }
    if (c.quote === undefined && !c.malformed) {
      if (quotedBy) unquoted++;
      segments.push({ cite: c.n });
      continue;
    }
    if (!quotedBy) {
      segments.push({ cite: c.n });
      continue;
    }
    // A quotation that cannot be one drops its citation whole: it never stays in the words.
    const got = c.malformed || c.quote === undefined ? null : quotedBy(c.n, c.quote);
    if (got === null) {
      dropped++;
      continue;
    }
    // A citation inside a sentence whose quotation holds the fact ("renews on [1 "3 March"] each
    // year") would leave a gap where the fact is: the passage's words the sentence has not said
    // yet stay in it, then the marker (Ask, 23 November 2026).
    const words = typeof got === "string" ? got : got.words;
    if (!/…|\.\.\./.test(c.quote ?? "") && midSentence(clean, c.start, c.end, cites)) {
      const shown = segments.map((s) => ("text" in s ? s.text : "")).join("");
      const add = unsaid(shown, words);
      const spaced =
        /(?:(?!\p{Script=Han})[\p{L}\p{N}])$/u.test(shown) &&
        /^(?:(?!\p{Script=Han})[\p{L}\p{N}]|[-−+±~$€£¥])/u.test(add);
      if (add) segments.push({ text: spaced ? ` ${add}` : add });
    }
    if (typeof got === "string") segments.push({ cite: c.n, words });
    else
      segments.push({
        cite: c.n,
        words: got.words,
        ...(got.cells.length ? { cells: got.cells } : {}),
      });
  }
  if (last < clean.length) segments.push({ text: clean.slice(last) });
  return {
    segments: quotedBy && !draft ? markUnsourced(segments) : segments,
    removed,
    unquoted,
    dropped,
  };
}

/**
 * Whether a citation sits inside a sentence: not just after one's end, and words (a letter or a
 * number) follow it, past any citations beside it, before the sentence's or the line's end. "in [1
 * "May"] each year" is inside; "in May [1 "May"]." and "…[1 "May"], and" are not (a comma ends the
 * clause the citation supports).
 */
function midSentence(
  text: string,
  start: number,
  end: number,
  cites: { start: number; end: number }[],
): boolean {
  // Just after a sentence's end (". [1 "…"] Next"), it belongs to the sentence before.
  if (/(?:[.!?。！？]["'”’」)）]*|\n)[\p{Zs}\t]*$/u.test(text.slice(Math.max(0, start - 8), start)))
    return false;
  let at = end;
  for (;;) {
    while (/[\p{Zs}\t]/u.test(text[at] ?? "")) at++;
    const next = cites.find((c) => c.start === at);
    if (!next) break;
    at = next.end;
  }
  return /^[\p{L}\p{N}]/u.test(text.slice(at, at + 2));
}

/** Whole words (letters and numbers, not Chinese) and single Chinese characters. */
const TOKEN = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu;
const tokensOf = (t: string) => (t.match(TOKEN) ?? []).map((x) => x.toLocaleLowerCase("en"));

/**
 * What of a passage's quoted words a sentence has not said yet, to put before its marker; empty
 * when it has said them, or when they cannot sit in a sentence: over 40 characters, or holding a
 * line's end, a sentence's end or a bracket (which could read as a citation). Said: every word and
 * Chinese character of them is among the last 80 characters shown. Partly said: the shown words end
 * with the quotation's first words ("pet insurance renews on [4 "Pet insurance renews on 3
 * March"]"), and only the rest is put in.
 */
export function unsaid(shown: string, words: string): string {
  const w = words.trim();
  if (!w || [...w].length > 40 || /[\n[\]]|[!?。！？]|\.(?!\p{N})/u.test(w)) return "";
  // Only the sentence being written, never one before it.
  const sentence = shown.split(/[.!?。！？](?!\p{N})|\n/u).pop() ?? "";
  const near = tokensOf(sentence);
  const want = tokensOf(w);
  if (want.length === 0) return "";
  // Said: the quotation's words in order, together, in this sentence.
  for (let i = 0; i + want.length <= near.length; i++)
    if (want.every((t, j) => near[i + j] === t)) return "";
  for (let k = want.length - 1; k >= 1; k--) {
    const tail = near.slice(-k);
    if (tail.length === k && want.slice(0, k).every((t, i) => t === tail[i])) {
      // The passage's own characters after its k-th word.
      let cut = 0;
      const re = new RegExp(TOKEN.source, "gu");
      for (let i = 0; i < k; i++) {
        const m = re.exec(w);
        if (m) cut = m.index + m[0].length;
      }
      return w.slice(cut).trim();
    }
  }
  return w;
}

/** Where a citation may start: its bracket and number, and what may come before a quotation. */
const CITE_START = /\[(\d+)([ \t]*[:：]?[ \t]*)/g;
/** Another citation with a quotation starting: a quotation never runs into one. */
const QUOTED_START = /\[\d+[ \t]*[:：]?[ \t]*["“「]/g;
/** A quotation's end: its closing quote just before the bracket. */
const QUOTE_END = /["”」][ \t]*\]/g;
/** The longest quotation read: a short phrase is asked for. */
const QUOTE_MAX = 400;

/**
 * The citations in an answer's words, in order: `[2]`, or `[2 "words"]` whose quotation runs to the
 * first closing quote just before a bracket, so quotes and brackets inside it are its own. A
 * quotation that cannot be one (empty, over 400 characters, never closed, across lines) is
 * `malformed`: closed, it ends at its close; otherwise at its first bracket, or where it can run no further (a line's end, another quoted
 * citation, the answer's end), so neither its words stay in the answer nor the words after it go.
 */
export function citationsIn(
  text: string,
): { start: number; end: number; n: number; quote?: string; malformed?: true }[] {
  const out: { start: number; end: number; n: number; quote?: string; malformed?: true }[] = [];
  CITE_START.lastIndex = 0;
  for (let m = CITE_START.exec(text); m; m = CITE_START.exec(text)) {
    const start = m.index;
    const after = start + m[0].length;
    const n = Number(m[1]);
    if (text[after] === "]") {
      out.push({ start, end: after + 1, n });
      CITE_START.lastIndex = after + 1;
      continue;
    }
    // "[2 apples]" is not a citation.
    if (!'"“「'.includes(text[after] ?? "")) {
      CITE_START.lastIndex = start + 1;
      continue;
    }
    const from = after + 1;
    QUOTED_START.lastIndex = from;
    const next = QUOTED_START.exec(text)?.index ?? text.length;
    const line = text.indexOf("\n", from);
    const stop = Math.min(next, line < 0 ? text.length : line);
    QUOTE_END.lastIndex = from;
    const close = QUOTE_END.exec(text);
    let end: number;
    if (close && close.index < stop) {
      // Closed: all of it is the citation's, and it is a quotation only if short and not empty.
      end = close.index + close[0].length;
      const quote = text.slice(from, close.index);
      if (quote.length > 0 && quote.length <= QUOTE_MAX) out.push({ start, end, n, quote });
      else out.push({ start, end, n, malformed: true });
    } else {
      const bracket = text.indexOf("]", from);
      end = bracket >= 0 && bracket < stop ? bracket + 1 : stop;
      out.push({ start, end, n, malformed: true });
    }
    CITE_START.lastIndex = end;
  }
  return out;
}

/**
 * Where a sentence ends: a Chinese closing mark (no space follows it), or another closing mark and
 * the space after it, or a line's end.
 */
const SENTENCE_END = /[。！？]+[”’」』)）]*|[.!?]+["'”’」)]*(?:[ \t]+|(?=\n)|$)|\n+/g;

/**
 * A full stop that does not end a sentence: after an initial, a short title or a common
 * abbreviation ("J. Smith", "Dr. Li", "approx. 180", "e.g. this"), or a list's number. Initials of
 * two letters or more ("U.S.") end it when a capital follows, since a sentence may end on them and
 * an uncited sentence must not hide inside the next.
 */
const NOT_AN_END =
  /(?:^|[\s(])(?:(?:\p{L}\.)*\p{L}|Dr|Mr|Mrs|Ms|Prof|St|vs|cf|ca|approx|vol|pp|al|Fig|No)$|(?:^|\n)[ \t]*\d+$/u;
const INITIALS = /(?:^|[\s(])\p{L}(?:\.\p{L})+$/u;
const notAnEnd = (before: string, after: string) =>
  NOT_AN_END.test(before) && !(INITIALS.test(before) && /^\p{Lu}/u.test(after));

/**
 * A sentence saying what the notes do not hold, as the answer call is asked to begin it (part B):
 * "Your notes don't say …", or in Chinese "你的笔记没有写…".
 */
const NOT_SAID =
  /^\s*(?:your notes (?:don['’]t|do not|never) say|你的笔记(?:里|中)?(?:没有|没)(?:写|说|提到|记))/i;

/**
 * Each sentence with no citation left marked `noSource` (part B): decided here from the citations
 * that survived, never from the model's own words. A citation just after a sentence's end (". [2]")
 * belongs to that sentence.
 */
export function markUnsourced(segments: Segment[]): Segment[] {
  // Split the words at sentence ends, keeping the citations in place.
  const sentences: Segment[][] = [[]];
  const current = () => sentences[sentences.length - 1] as Segment[];
  const blank = (ss: Segment[]) => ss.every((s) => "text" in s && s.text.trim() === "");
  for (const s of segments) {
    if ("cite" in s) {
      // Only space since the last end, even a line's: the citation closes the sentence before.
      let k = sentences.length - 1;
      while (k > 0 && blank(sentences[k] as Segment[])) k--;
      if (k < sentences.length - 1 && !blank(sentences[k] as Segment[])) {
        const prev = sentences[k] as Segment[];
        for (const later of sentences.splice(k + 1)) prev.push(...later);
        prev.push(s);
        sentences.push([]);
      } else current().push(s);
      continue;
    }
    let from = 0;
    for (const m of s.text.matchAll(SENTENCE_END)) {
      // "Dr. Li", "e.g. this", "1. First": a full stop inside a sentence.
      if (
        m[0].startsWith(".") &&
        notAnEnd(s.text.slice(0, m.index), s.text.slice((m.index ?? 0) + m[0].length))
      )
        continue;
      const to = (m.index ?? 0) + m[0].length;
      current().push({ text: s.text.slice(from, to) });
      sentences.push([]);
      from = to;
    }
    if (from < s.text.length) current().push({ text: s.text.slice(from) });
  }
  const out: Segment[] = [];
  for (const sentence of sentences) {
    const sourced = sentence.some((s) => "cite" in s);
    const first = sentence.find((s) => "text" in s && s.text.trim() !== "");
    const gap = first !== undefined && "text" in first && NOT_SAID.test(first.text);
    for (const s of sentence) {
      if ("text" in s && s.text.trim() !== "" && (!sourced || gap))
        out.push({
          text: s.text,
          ...(sourced ? {} : { noSource: true }),
          ...(gap ? { gap: true } : {}),
        });
      else out.push(s);
    }
  }
  // Neighbouring words of one kind joined again.
  return out.reduce<Segment[]>((acc, s) => {
    const prev = acc[acc.length - 1];
    if (
      prev &&
      "text" in prev &&
      "text" in s &&
      (prev.noSource === true) === (s.noSource === true) &&
      (prev.gap === true) === (s.gap === true)
    )
      acc[acc.length - 1] = { ...prev, text: prev.text + s.text };
    else acc.push(s);
    return acc;
  }, []);
}

/** A maker's name as shown: one short line, never control characters; none if empty. */
const nameOf = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const name = [...v.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()].slice(0, 40).join("");
  if (!name || name.toLowerCase() === "you") return undefined;
  return AGENT_NAMES[name.toLowerCase()] ?? name;
};

/** The agents' own ids as people say them. */
const AGENT_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  claude: "Claude",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  "gemini-cli": "Gemini CLI",
  antigravity: "Antigravity",
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  pompom: "Pompom",
};

/** Whose words a source is, as bundles label them: from properties and folder, never the text. */
const kindOf = (path: string, properties: Record<string, unknown>): AskSource["kind"] => {
  const a = aboutOf(path, "", [], properties);
  return a.from === "outside"
    ? "clip"
    : a.inferred
      ? "answer"
      : a.from === "agent"
        ? "agent"
        : "yours";
};

/** Where a sent passage is now, if it may still be shown. */
interface Where {
  path: string;
  pos: number;
  line: number;
  headingPath: string[];
  status: "verified" | "moved";
  /** A table's row: its line, its table's first line and its line as written, as they are now. */
  row?: { line: number; tableLine: number; text: string };
}

/**
 * Where a sent passage's note is now, and whether it may still be shown: null if it is gone, is no
 * longer public under the current settings, or another note has taken its place. A note with an id
 * is followed by its id, wherever it is; one at the old path with another id is not it.
 */
function locate(
  vault: Vault,
  index: SearchIndex,
  locator: Locator,
  id: string | undefined,
  policy: PrivacyPolicy,
): Where | null {
  const read = (path: string) => {
    try {
      // Exact: a folder swapped for a link would show another file's headings as this path's.
      return { path, text: vault.readExact(path).toString("utf8") };
    } catch {
      return null;
    }
  };
  let found = read(locator.path);
  // At the old path, but not the same note: the note sent is looked for by its id.
  if (found && id && noteFacts(found.path, found.text).id !== id) found = null;
  if (!found && id) {
    const rows = index.db.prepare("select path from notes where note_id = ?").all(id) as {
      path: string;
    }[];
    // Exactly one note with that id, and it really has it: otherwise it cannot be told which.
    const there = rows.length === 1 && rows[0] ? read(rows[0].path) : null;
    found = there && noteFacts(there.path, there.text).id === id ? there : null;
  }
  if (!found) return null;
  // The file, and what the index knows that a file alone cannot show (a clash of names, a saved
  // answer's sources and whether the index is current for them): public as the boundary judges.
  if (classifyNote(found.path, found.text, policy) !== "public") return null;
  if (privacyNow(vault, found.path, found.text, index) !== "public") return null;
  const parsed = parseNoteKept(found.path, found.text);
  if (locator.row) return locateRow(found.path, found.text, parsed, locator, locator.row);
  const same = parsed.paragraphs.find((p) => p.hash === locator.hash);
  if (!same) return null;
  return {
    path: found.path,
    pos: same.pos,
    line: same.line,
    headingPath: [...same.headingPath],
    status: found.path !== locator.path || same.pos !== locator.pos ? "moved" : "verified",
  };
}

/**
 * A table's row where it is now (docs/ask-tables-plan.md, step 3), looked for only in tables with the
 * same column names in order: the row at the same line when its values are the same, else the one
 * row with those values in such tables. Several, or none: null, never a guess. A table's other rows
 * changing does not change it; a changed cell or column name does.
 */
function locateRow(
  path: string,
  text: string,
  parsed: ReturnType<typeof parseNoteKept>,
  locator: Locator,
  row: RowLocator,
): Where | null {
  const tables = parsed.tables.filter((t) => t.table === row.table);
  const at = (t: (typeof tables)[number]) => t.rows.filter((r) => r.hash === row.hash);
  let found: { table: (typeof tables)[number]; line: number } | undefined;
  // A row that had a twin when read is the one at its line only in the same place among them.
  const twins = row.twin !== undefined ? twinsOf(parsed.tables, row.table, row.hash) : [];
  for (const t of tables) {
    const r = t.rows.find((x) => x.line === row.line && x.hash === row.hash);
    if (r && (row.twin === undefined || twins.indexOf(r) === row.twin))
      found = { table: t, line: r.line };
  }
  if (!found && row.twin === undefined) {
    const all = tables.flatMap((t) => at(t).map((r) => ({ table: t, line: r.line })));
    if (all.length !== 1) return null;
    found = all[0];
  }
  if (!found) return null;
  const para = parsed.paragraphs.find((p) => p.pos === found.table.pos);
  if (!para) return null;
  return {
    path,
    pos: para.pos,
    line: found.line,
    headingPath: [...para.headingPath],
    status: path !== locator.path || found.line !== row.line ? "moved" : "verified",
    row: {
      line: found.line,
      tableLine: found.table.firstLine,
      text: (text.split("\n")[found.line - 1] ?? "").replace(/\r$/, ""),
    },
  };
}

/** Every source of a receipt may still be shown, as it is now; otherwise the answer is withheld. */
function stillShown(vault: Vault, index: SearchIndex, receipt: Receipt): Map<number, Where> {
  // One synchronous pass: a note behind several passages and earlier turns is parsed once.
  return withParseCache(() => stillShownOnce(vault, index, receipt));
}

function stillShownOnce(vault: Vault, index: SearchIndex, receipt: Receipt): Map<number, Where> {
  const out = new Map<number, Where>();
  // The settings as they are at this pass, read once for all it checks (it ran once per passage
  // and twice per earlier turn's note).
  const policy = readPolicy(vault);
  // Earlier turns' items share their notes: each is checked once in this pass.
  const checked = new Set<string>();
  for (const item of receipt.items) {
    // Earlier turns it was given: every note behind them must be public now, or it is withheld.
    for (const d of item.deps ?? []) {
      // The name a link gave is no note's words: nothing on Pompom's own screens is withheld for it.
      if (d.kind === "link") continue;
      const key = depKey(d);
      if (checked.has(key)) continue;
      if (depPrivacy(vault, d, index, policy) !== "public") throw new AskChanged();
      checked.add(key);
    }
    if (item.field !== "passages" || !item.locator) continue;
    // A PDF's page, by the source the boundary made: checked as an attachment, never as a note
    // (docs/capture-step4-1b-plan.md, section 8).
    const source = item.sources[0];
    // A file of another kind (a picture's words, not sent to Ask before merge 2d): refused.
    if (source?.kind !== undefined && source.kind !== "pdf") throw new AskChanged();
    if (source?.kind === "pdf") {
      const at = {
        path: source.path,
        hash: source.hash,
        page: item.locator.pos,
        para: item.locator.hash,
      };
      if (item.locator.path !== source.path || !pdfPassageShown(vault, index, at))
        throw new AskChanged();
      out.set(item.n, {
        path: source.path,
        pos: at.page,
        line: 0,
        headingPath: [],
        status: "verified",
      });
      continue;
    }
    const where = locate(vault, index, item.locator, item.sources[0]?.id, policy);
    if (!where) throw new AskChanged();
    out.set(item.n, where);
  }
  return out;
}

/** Sources as they are now: where each is, at which paragraph and heading. */
function sourcesNow(
  index: SearchIndex,
  chosen: {
    title: string;
    path: string;
    headingPath: string[];
    pos: number;
    kind: AskSource["kind"];
    page?: number;
    madeBy?: string;
  }[],
  cited: number[],
  where: Map<number, Where>,
): AskSource[] {
  const mtime = index.db.prepare("select mtime from notes where path = ?");
  // A PDF has no row in notes: its time is its file's.
  const fileTime = index.db.prepare("select mtime from files where path = ?");
  return cited.map((n) => {
    const p = chosen[n - 1] as (typeof chosen)[number];
    const w = where.get(n);
    const path = w?.path ?? p.path;
    const modified = (
      (p.kind === "pdf" ? fileTime : mtime).get(path) as { mtime: number } | undefined
    )?.mtime;
    const origin = p.kind === "agent" ? index.origin(path) : undefined;
    const madeBy = p.kind === "agent" ? (p.madeBy ?? nameOf(origin?.creator)) : undefined;
    return {
      n,
      path: p.path,
      title: p.title,
      headingPath: w?.headingPath ?? p.headingPath,
      pos: w?.pos ?? p.pos,
      ...(w && w.line > 0 ? { line: w.line } : {}),
      ...(w?.row ? { row: { ...w.row } } : {}),
      status: w?.status ?? "verified",
      ...(path !== p.path ? { now: path } : {}),
      kind: p.kind,
      ...(madeBy ? { madeBy } : {}),
      ...(origin?.byYou ? { editedByYou: true as const } : {}),
      ...(p.kind === "pdf" && p.page !== undefined ? { page: p.page } : {}),
      ...(modified !== undefined ? { modified } : {}),
    };
  });
}

/**
 * The words of a passage sent that a quotation names, in the passage's own characters; for a
 * table's row, with the cells they cover (docs/ask-tables-plan.md, step 4). Null when not there.
 */
function quotedBy(
  p: AskPassage | undefined,
  quote: string,
): string | { words: string; cells: CitedCell[] } | null {
  if (!p) return null;
  return p.row ? quotedCells(p.passage, quote, p.row.cells) : quotedIn(p.passage, quote);
}

/** The question as the model reads it: the quoted words, then what was typed. */
export const questionWith = (typed: string, about: string | undefined) =>
  about ? `About "${about.replace(/"/g, "'")}": ${typed}` : typed;

/**
 * The question as a name, a title or a heading: what was typed, after the start of the quoted words.
 * The words sent may be a whole passage (up to 4,000 characters), so names, the kept note's
 * `question`, headings and lists show only their first few words (E's review of card 1, 4 December
 * 2026); the model and the thread keep them whole.
 */
export function questionTitle(typed: string, about: string | undefined): string {
  if (!about) return typed;
  const flat = about.replace(/\s+/g, " ").trim().replace(/"/g, "'");
  const MAX = 40;
  let start = flat;
  if ([...flat].length > MAX) {
    const cut = [...flat].slice(0, MAX).join("");
    // At a space if there is one late enough; Chinese has none, so it is cut by characters.
    const at = cut.lastIndexOf(" ");
    start = `${(at > MAX / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
  }
  return `About "${start}": ${typed}`;
}

export { originPrivacy };

/** What a follow-up adds to Ask's two calls: earlier turns, and passages carried from them. */
export interface FollowUp {
  /** Earlier turns for the search phrases: only what helps tell what the question refers to. */
  searches: (reads: SourcedReads) => History[];
  /** Earlier turns and carried passages for the answer, packed around the fresh passages. */
  answer: (
    reads: SourcedReads,
    fresh: AskPassage[],
  ) => { history: History[]; carried: AskPassage[] };
}

/** What an answer was made from, for a thread to keep with its turn. */
export interface AskMade {
  answer: AskAnswer;
  receipt: Receipt;
  /** Every passage sent, numbered as sent: fresh first, then carried. */
  passages: { n: number; title: string; path: string }[];
  /** The note "Ask about this" quoted from, as it was when asked. */
  origin?: { path: string } & OriginIdentity;
  /** Screenshot text was sent (the setting on): each later send of the thread checks it again. */
  screenshotDerived: boolean;
}

/** A step of one Ask, as a bench's clock is told it (`AskSpeed.timed`). */
export type AskStep =
  | "phrases"
  | "early.text"
  | "early.meaning"
  | "search"
  | "search.text"
  | "search.meaning"
  | "answer"
  | "answer.passages"
  | "shown"
  | "citations"
  | "sources"
  | "whole";

/**
 * Ask's speed, measured and tried behind flags (docs/ask-signature-plan.md, "L first, and Ask's
 * speed"). All are off unless a bench or a test turns one on: Ask is as it was without them.
 */
export interface AskSpeed {
  /**
   * (b) The search starts with the question's own words, and by meaning, while the model writes
   * its search phrases; the phrases' searches join it after, at the same state of the index and
   * the same time, so the passages sent are those of searching all together. Nothing is sent
   * sooner or differently: the searches are this computer's, and every hit is still read and
   * checked in the request's build.
   */
  searchEarly?: boolean;
  /**
   * (c) To measure only: no search phrases are asked for. Ask searches with the question's own
   * words and by meaning, and makes one call, the answer.
   */
  noPhrases?: boolean;
  /** A bench's clock: each step as it ends and how long it took, in milliseconds. */
  timed?: (step: AskStep, ms: number) => void;
}

export async function ask(o: {
  /** The user left: nothing more is sent. */
  signal?: AbortSignal | undefined;
  question: string;
  /**
   * Words the user sent with "Ask about this", and the note or opened file they came from. They go as the user chose them, from any note (docs/private-strictness-plan.md, card 3);
   * where they came from decides only where a kept answer is saved.
   */
  about?: string;
  from?: string;
  vault: Vault;
  index: SearchIndex;
  keychain: KeyReader;
  transport: ModelTransport;
  records: Records;
  now?: number;
  /** Earlier turns of a thread, carried through the boundary's history input. */
  followUp?: FollowUp;
  /** "Also what the model knows": no passages is not "nothing found", and the model may add. */
  withModelKnowledge?: boolean;
  /** Told what the answer was made from, before it is returned. */
  made?: (m: AskMade) => void;
  /** Part D2: notes close in meaning to the question, public only; absent, Ask is text only. */
  meaning?: MeaningFinder;
  /** Ask's speed, measured and tried behind flags: all off unless a bench turns one on. */
  speed?: AskSpeed;
  /** Told what is found and the answer as it grows (part L): for Pompom's own screen only. */
  progress?: (p: AskProgress) => void;
}): Promise<AskAnswer> {
  const timed = o.speed?.timed;
  const lap = (step: AskStep, from: number) => timed?.(step, performance.now() - from);
  const began = performance.now();
  const typed = o.question.trim();
  const about = o.about?.replace(/\s+/g, " ").trim() || undefined;
  // Where the user's selected words came from, as it was when asked: never a reason to refuse them, only
  // what Keep needs to save the answer privately when that note is private (or cannot be told).
  // Words with no place given count as from somewhere that cannot be told: never a public note.
  const origin = about
    ? o.from
      ? { path: o.from, ...identityOf(o.vault, o.from) }
      : { path: "" }
    : undefined;
  const question = questionWith(typed, about);
  // The user's question, with any words the user sent from a note, as one value: it goes as written.
  const questionInput = () => captureInput("question", question);
  // The model has no clock: today's date, in this Mac's time zone, goes with every Ask.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const common = {
    vault: o.vault,
    index: o.index,
    keychain: o.keychain,
    transport: o.transport,
    records: o.records,
    signal: o.signal,
    ...(o.now !== undefined ? { now: o.now } : {}),
  };
  // The search worker starts now, while the model finds the search phrases, so retrieval's
  // searches do not wait for it to start (docs/ask-followups-plan.md, section 6).
  warmSearchThread(o.index);
  if (o.signal?.aborted) throw new AskCancelled();
  const audience = { kind: "cloud-model" } as const;
  const meaning = o.meaning
    ? { find: o.meaning, query: [typed, about ?? ""].join(" ").trim() }
    : undefined;
  // (b), behind its flag: the question's own searches begin now, beside the phrases call. One that
  // fails is as none begun: all are searched after the phrases, as without the flag.
  const early = o.speed?.searchEarly
    ? warmAskSearches(
        o.index,
        queriesFor(question, []),
        audience,
        meaning,
        timed ? { timed: (what, ms) => timed(`early.${what}`, ms) } : undefined,
      ).catch(() => undefined)
    : undefined;
  // 1. Search phrases from the question ((c), to measure only: none asked for).
  let from = performance.now();
  const searches = o.speed?.noPhrases
    ? undefined
    : await callModel({
        ...common,
        purpose: "ask.searches",
        build: (reads) => {
          const history = o.followUp?.searches(reads) ?? [];
          return {
            question: questionInput(),
            today: today(o.now ?? Date.now(), timeZone),
            ...(history.length ? { history } : {}),
          };
        },
      });
  lap("phrases", from);
  const phrases = searches ? phrasesOf(searches.reply.text) : [];
  // 2 and 3. Passages, then the answer. If none is found, nothing is sent.
  let chosen: AskPassage[] = [];
  let leftOut = 0;
  let result: Awaited<ReturnType<typeof callModel>>;
  // Retrieval's searches first, in a worker thread, so typing elsewhere is not held while they
  // run (docs/ask-plan.md, section 8); the request still checks everything it takes.
  from = performance.now();
  const begun = early ? await early : undefined;
  const warm = await warmAskSearches(o.index, queriesFor(question, phrases), audience, meaning, {
    ...(begun ? { early: begun } : {}),
    ...(timed ? { timed: (what, ms) => timed(`search.${what}`, ms) } : {}),
  });
  lap("search", from);
  if (o.signal?.aborted) throw new AskCancelled();
  from = performance.now();
  // The answer as it streams (part L): shown up to its last complete sentence, each citation
  // checked against the passage sent under its number, at most every DRAFT_MS.
  const progress = o.progress;
  let streamed = "";
  let shownTo = 0;
  let lastDraft = 0;
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  const showDraft = () => {
    draftTimer = undefined;
    const prefix = draftOf(streamed);
    if (!progress || prefix.length <= shownTo) return;
    shownTo = prefix.length;
    lastDraft = Date.now();
    // Run from a timer: a failure here must never take the server down; the finished answer
    // still comes (Claude review).
    try {
      const sent = new Set(chosen.map((_, i) => i + 1));
      const { segments } = segmentsOf(
        prefix,
        sent,
        (n, quote) => quotedBy(chosen[n - 1], quote),
        true,
      );
      progress({ kind: "draft", segments });
    } catch {
      // No draft this time.
    }
  };
  const onText = progress
    ? (delta: string) => {
        streamed += delta;
        if (draftTimer) return;
        draftTimer = setTimeout(showDraft, Math.max(0, lastDraft + DRAFT_MS - Date.now()));
      }
    : undefined;
  try {
    result = await callModel({
      warm,
      ...common,
      purpose: o.withModelKnowledge ? "ask.open" : "ask.answer",
      ...(onText ? { onText } : {}),
      build: (reads) => {
        const building = performance.now();
        const fresh = reads.askPassages(queriesFor(question, phrases), PASSAGES);
        lap("answer.passages", building);
        const more = o.followUp?.answer(reads, fresh);
        chosen = [...fresh, ...(more?.carried ?? [])];
        // Of this attempt, the one sent (an attempt built again counts afresh).
        leftOut = reads.screenshotsLeftOut;
        // Nothing from the notes: with the switch on, the model answers alone, and says so.
        if (chosen.length === 0 && !o.withModelKnowledge) throw new NothingToSend();
        // A fresh attempt starts the answer afresh.
        streamed = "";
        shownTo = 0;
        progress?.({
          kind: "found",
          notes: new Set(chosen.map((p) => p.path)).size,
          titles: [...new Set(chosen.map((p) => p.title))].slice(0, 12),
        });
        return {
          question: questionInput(),
          passages: chosen.map((p) => p.passage),
          today: today(o.now ?? Date.now(), timeZone),
          ...(more?.history.length ? { history: more.history } : {}),
        };
      },
    });
  } catch (error) {
    if (error instanceof NothingToSend) throw new AskNothingFound(phrases);
    throw error;
  } finally {
    // The finished answer replaces every draft: none is shown after it.
    clearTimeout(draftTimer);
  }
  lap("answer", from);
  // 4. Citations checked against what was sent; 5. every source checked again before showing.
  from = performance.now();
  const where = stillShown(o.vault, o.index, result.receipt);
  lap("shown", from);
  from = performance.now();
  // Each quotation checked against the very passage sent under its number (part B).
  const { segments, removed, unquoted, dropped } = segmentsOf(
    result.reply.text,
    new Set(where.keys()),
    (n, quote) => quotedBy(chosen[n - 1], quote),
  );
  lap("citations", from);
  const cited = [...new Set(segments.flatMap((s) => ("cite" in s ? [s.cite] : [])))].sort(
    (a, b) => a - b,
  );
  const meta = chosen.map((p) => ({
    title: p.title,
    path: p.path,
    headingPath: p.headingPath,
    pos: p.pos,
    // A PDF's page is from outside, whatever its path: never "yours".
    ...(p.kind === "pdf"
      ? { kind: "pdf" as const, ...(p.page !== undefined ? { page: p.page } : {}) }
      : (() => {
          const kind = kindOf(p.path, p.properties);
          const madeBy = kind === "agent" ? nameOf(p.properties.created_by) : undefined;
          return { kind, ...(madeBy ? { madeBy } : {}) };
        })()),
  }));
  const cost =
    result.costMicro === undefined
      ? undefined
      : !searches
        ? result.costMicro
        : searches.costMicro !== undefined
          ? searches.costMicro + result.costMicro
          : undefined;
  from = performance.now();
  const sources = sourcesNow(o.index, meta, cited, where);
  lap("sources", from);
  const answer: AskAnswer = {
    id: randomBytes(12).toString("base64url"),
    ...(o.withModelKnowledge ? { withModelKnowledge: true } : {}),
    question: typed,
    ...(about ? { about } : {}),
    phrases,
    segments,
    sources,
    removed,
    ...(unquoted > 0 ? { unquoted } : {}),
    ...(dropped > 0 ? { quotesDropped: dropped } : {}),
    notesSent: new Set(result.receipt.sources.map((s) => s.path)).size,
    ...(cost !== undefined ? { costMicro: cost } : {}),
    ...(leftOut > 0 ? { screenshotsLeftOut: true as const } : {}),
  };
  const screenshotDerived = chosen.some((p) => p.screenshot || markedAsScreenshot(p.properties));
  // Of the links that went, only those the answer names: nothing else of them goes again.
  const receipt = withLinksSaid(
    result.receipt,
    result.reply.text,
    segments.map((s) => ("text" in s ? s.text : "")).join(""),
  );
  keep(o.vault.root, answer, meta, receipt, o.now ?? Date.now(), origin, {
    screenshot: screenshotDerived,
  });
  o.made?.({
    answer,
    receipt,
    passages: meta.map((m, i) => ({ n: i + 1, title: m.title, path: m.path })),
    ...(origin ? { origin } : {}),
    screenshotDerived,
  });
  lap("whole", began);
  return answer;
}

/**
 * Answers kept for saving: by an unguessable id (a bearer token, known only to the browser that was
 * shown the answer), bound to the vault that made it, for 30 minutes, at most 20 at once. Expired
 * ones are dropped whenever the store is used, and all of a vault's when its server stops.
 */
interface Kept {
  root: string;
  answer: AskAnswer;
  meta: Parameters<typeof sourcesNow>[1];
  receipt: Receipt;
  at: number;
  /** The note or opened file "Ask about this" sent words from, as it was when asked. */
  origin?: { path: string } & OriginIdentity;
  /** The thread it is a turn of, whose privacy saving honours. */
  thread?: { id: string; owner: ThreadOwner };
  /** Answered from screenshot text: saved only to `Private/Answers/`, so it keeps its mark. */
  screenshot?: true;
}
const kept = new Map<string, Kept>();

/** Record which thread a kept answer belongs to, so saving honours the thread's privacy. */
export function bindThread(answerId: string, id: string, owner: ThreadOwner): void {
  const k = kept.get(answerId);
  if (k) k.thread = { id, owner };
}
const MAX_KEPT = 20;

function sweep(now: number): void {
  for (const [id, k] of kept) if (now - k.at > KEEP_MS) kept.delete(id);
}

function keep(
  root: string,
  answer: AskAnswer,
  meta: Kept["meta"],
  receipt: Receipt,
  at: number,
  origin?: Kept["origin"],
  marks: { screenshot: boolean } = { screenshot: false },
) {
  sweep(at);
  kept.set(answer.id, {
    root,
    answer,
    meta,
    receipt,
    at,
    ...(origin ? { origin } : {}),
    ...(marks.screenshot ? { screenshot: true as const } : {}),
  });
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
}

/**
 * A check, for the terminal, that every note an answer's model call was sent may still be shown:
 * run just before the answer is written out. Throws AskChanged when one is now private, unknown or
 * gone. Taken while the answer is kept, so it still works after the answer is saved.
 */
export function answerCheck(vault: Vault, index: SearchIndex, id: string): () => void {
  const k = kept.get(id);
  if (!k || k.root !== vault.root) throw new AskExpired();
  const receipt = k.receipt;
  return () => {
    stillShown(vault, index, receipt);
  };
}

/** Forget every answer a vault's server kept: called when it stops. */
export function forgetAnswers(root: string): void {
  for (const [id, k] of kept) if (k.root === root) kept.delete(id);
}

/**
 * Text that stays plain in a note, escaping only what can make markup, so it reads as written:
 * the marks that open or close markup anywhere, and list and quote marks at the start of a line.
 * Bare web and email addresses, tags and block ids are broken with a word joiner; no line is
 * indented, so nothing becomes code, and none ends in spaces, so nothing becomes a line break.
 */
export const plainText = (text: string) =>
  text
    // What forms from bare text after escapes are applied (https://, www., an email address, a
    // #tag, a ^block-id) is broken by an invisible word joiner: the text reads the same.
    .replace(/[:@#^]|(?<=www)(?=\.)/gi, (c) => `${c}\u2060`)
    .replace(/[\\`*_[\]<|$=~%]|&(?=#?\w+;)/g, (c) => `\\${c}`)
    .replace(/^[ \t]+/gm, "")
    .replace(/[ \t]+(?=\n)/g, "")
    // A quote, a list item, a numbered item, a rule or a heading's underline.
    .replace(/^(?:>|[-+](?=[-\s]|$)|(\d{1,9})([.)])(?=\s|$))/gm, (m, n, mark) =>
      n === undefined ? `\\${m}` : `${n}\\${mark}`,
    );

/** A wikilink target that cannot break out of `[[…]]`: none of the characters that end or split one. */
const safeTarget = (t: string) => t !== "" && !/[[\]|#^\n\r]/.test(t);

/** A link to a source, made only from what can be written safely; null when it cannot. */
function linkTo(s: AskSource, label?: string): string | null {
  const target = (s.now ?? s.path).replace(/\.md$/i, "");
  if (!safeTarget(target)) return null;
  const last = s.headingPath[s.headingPath.length - 1];
  const heading = last && last !== s.title && safeTarget(last) ? `#${last}` : "";
  return `[[${target}${heading}${label ? `|${label}` : ""}]]`;
}

/** A file name from the question: no path separators or reserved characters, not too long. */
export function fileNameOf(question: string): string {
  const base = question
    .replace(/[\\/:*?"<>|#^[\]\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return portableName(base) || "Answer";
}

/**
 * The number each cited source is shown by: its place among the sources cited, 1, 2, 3 in the
 * order they were sent, so an answer citing only the fourth note sent says [1], not [4] (Ask
 * finding (c), 7 December 2026). A cite keeps the number it was sent under, which follow-ups and
 * the checks use; only what is shown is renumbered. A cite with no source keeps its own number.
 * The screen has the same rule in apps/web/src/askThread.ts.
 */
export function shownNumbers(sources: readonly { n: number }[]): (n: number) => number {
  const order = [...new Set(sources.map((s) => s.n))].sort((a, b) => a - b);
  const shown = new Map(order.map((n, i) => [n, i + 1]));
  return (n) => shown.get(n) ?? n;
}

/**
 * An answer as Markdown that stays plain text: its words escaped, each citation a link to its
 * source where it can be written safely, and the list of sources. Citations to no source are
 * dropped first and the text around them joined, so escaping sees the text as it will be written:
 * nothing can form across where a citation was. A citation's brackets stay plain text: no link
 * definition can be written here. Text after one never starts with `(`, which would make the
 * citation a link, and text before one never ends with `!`, which would make it a picture.
 */
export function answerMarkdown(
  segments: Segment[],
  sources: AskSource[],
): { body: string; list: string } {
  const byN = new Map(sources.map((s) => [s.n, s]));
  const shown = shownNumbers(sources);
  const joined: Segment[] = [];
  for (const seg of segments) {
    const kept = !("cite" in seg) || byN.has(seg.cite) ? seg : null;
    if (!kept) continue;
    const prev = joined[joined.length - 1];
    if (!("cite" in kept) && prev && !("cite" in prev))
      joined[joined.length - 1] = { ...prev, text: prev.text + kept.text };
    else joined.push(kept);
  }
  const body = joined
    .map((seg, i) => {
      if (!("cite" in seg)) {
        // After a citation the words go on along the same line, so the space before them stays:
        // plainText takes a line's leading spaces off, which here would join "[1] and" into "[1]and".
        const lead = i > 0 && /^[ \t]+\S/.test(seg.text) ? " " : "";
        return lead + plainText(seg.text).replace(/^\(/, "\\(").replace(/!$/, "\\!");
      }
      const src = byN.get(seg.cite);
      const l = src ? linkTo(src, String(shown(seg.cite))) : null;
      return `[${l ?? shown(seg.cite)}]`;
    })
    .join("");
  // A PDF's page is said in plain words after its link, never inside it.
  const list = sources
    .map(
      (s) =>
        `- [${shown(s.n)}] ${linkTo(s) ?? plainText(s.title)}${s.kind === "pdf" && s.page ? plainText(`, page ${s.page}`) : ""}`,
    )
    .join("\n");
  return { body, list };
}

/**
 * Save an answer shown in the last 30 minutes as a new note in `Answers/`, written by "Ask". It
 * carries `created_by: pompom`, `kind: answer`, `evidence: inferred`, the question and the notes it
 * cites, so it is never later taken for your own words. Every source is checked again first, and
 * linked where it is now.
 */
export function saveAnswer(o: {
  id: string;
  vault: Vault;
  index: SearchIndex;
  writer: VaultWriter;
  now?: number;
}): { path: string; private: boolean } {
  const at = o.now ?? Date.now();
  sweep(at);
  const k = kept.get(o.id);
  if (!k || k.root !== o.vault.root || at - k.at > KEEP_MS) throw new AskExpired();
  const where = stillShown(o.vault, o.index, k.receipt);
  const a = k.answer;
  // The question as saved is the words the user sent from a note and the typed words. It goes to
  // Private/Answers/ if the note those words came from is private now or cannot be told (an opened
  // file outside the vault included). Typed words are the user's: they decide nothing (card 1).
  const asked = questionTitle(a.question, a.about);
  // Every note whose words the answer may hold (docs/answer-privacy-plan.md, section 5): each
  // passage sent, cited or not, and the passage "Ask about this" quoted, where each is now.
  // Where each passage sent this turn is now, by the note it was read from (its path, id and
  // bytes), never by path alone: an earlier turn's note since moved, carried in the history, and a
  // fresh passage from the note that took its path are two notes, and the history's is left to the
  // chain check, which finds it by its id (Codex recheck #4). Two places for one note: the check.
  const sameNote = (d: { path: string; id?: string; hash?: string }) =>
    JSON.stringify([d.path, d.id ?? "", d.hash ?? ""]);
  const nowOf = new Map<string, string>();
  const split = new Set<string>();
  for (const item of k.receipt.items) {
    const at = where.get(item.n);
    const from = item.sources[0];
    if (!from) continue;
    const key = sameNote(from);
    const was = nowOf.get(key);
    if (!at || (was !== undefined && was !== at.path)) split.add(key);
    else nowOf.set(key, at.path);
  }
  for (const key of split) nowOf.delete(key);
  const all = depsOf(k.receipt);
  const deps = all?.filter((d) => d.kind !== "link") ?? null;
  // A name a link gave stays in the saved words: the note it leads to is cited, so the answer is
  // private once that note is.
  const linked = (all ?? []).flatMap((d) =>
    d.kind === "link" ? [linkPathNow(o.vault, d, o.index)] : [],
  );
  // Each where the chain check finds it now, by its id if it moved, never a note that took its old
  // path; one that cannot be told sends the answer to Private/Answers/.
  const depPaths = (deps ?? []).map(
    (dep) => nowOf.get(sameNote(dep)) ?? depPathNow(o.vault, dep, o.index),
  );
  const written = citesFor([
    ...[...depPaths, ...linked].filter((p): p is string => typeof p === "string"),
    ...(k.origin && citable(k.origin.path) ? [k.origin.path] : []),
  ]);
  const toPrivate =
    deps === null ||
    depPaths.includes(null) ||
    linked.includes(null) ||
    !written.exact ||
    k.screenshot === true ||
    threadNotPublic(o.vault, o.index, o.writer, k, at) ||
    (k.origin !== undefined &&
      originPrivacy(o.vault, o.index, k.origin.path, k.origin) !== "public");
  const sources = sourcesNow(
    o.index,
    k.meta,
    a.sources.map((s) => s.n),
    where,
  );
  const { body, list } = answerMarkdown(a.segments, sources);
  const props = {
    // An id, as every note Pompom makes has, so a citation or a reminder follows it through renames.
    id: noteId(),
    created_by: "pompom",
    kind: "answer",
    evidence: "inferred",
    question: asked,
    cites_version: 2,
    cites: [...new Set([...citesFor(sources.map((s) => s.now ?? s.path)).cites, ...written.cites])],
    asked: dayOn(at),
  };
  const content = `---\n${toYaml(props).trimEnd()}\n---\n\n${body.trim()}\n\n## Sources\n\n${list}\n`;
  const name = fileNameOf(asked);
  const folder = toPrivate ? "Private/Answers" : "Answers";
  for (let i = 1; i < 100; i++) {
    const path = `${folder}/${i === 1 ? name : `${name} ${i}`}.md`;
    if (o.writer.hashOf(path) !== null) continue;
    o.writer.write({ path, content, expected: null, author: "Ask", reason: "Saved an answer" });
    return { path, private: toPrivate };
  }
  throw new Error("Too many answers with this name.");
}

/**
 * Whether the thread an answer is a turn of is not wholly public now: a turn marked private for
 * good, or one private, unknown or gone by the chain check; a thread no longer there counts too.
 */
function threadNotPublic(
  vault: Vault,
  index: SearchIndex,
  writer: VaultWriter,
  k: Kept,
  at: number,
): boolean {
  if (!k.thread) return false;
  const t = writer.records.threads.get(k.thread.id, k.thread.owner, at);
  if (!t) return true;
  try {
    return routeFor(checkChain(vault, index, t.turns)) !== "cloud";
  } catch {
    return true;
  }
}

/** The answer is no longer kept: more than 30 minutes old, or not shown by this server. */
export class AskExpired extends Error {
  constructor() {
    super("That answer is no longer kept. Ask again to save it.");
    this.name = "AskExpired";
  }
}
