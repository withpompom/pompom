// Completion's phrases (docs/completion-plan.md, section 2): the runs of two and three words in a
// note's own prose, counted per paragraph so that a context can tell paragraphs apart and count a
// paragraph copied into many notes once. Read from the Markdown itself, not the index's flattened
// paragraphs: code, maths, properties, links' targets and HTML are left out, sentences and lines
// end runs, and every word is kept, short ones and function words too.
//
// The rules that decide what shows are in `nextWords`; the notes around one note, held and kept
// current, are in `phrase-context.ts`.

import { createHash } from "node:crypto";
import type { Nodes, Root } from "mdast";
import { parseNote, parseTree } from "../markdown/parse.ts";
import { aboutOf } from "../privacy/boundary.ts";
import { isSlip } from "./check.ts";
import { COMPLETION_RULES } from "./rules.ts";

/** Nodes whose text is never prose, as for spelling, plus headings' own markers. */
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

/** The blocks whose text is one paragraph of prose. */
const BLOCKS = new Set(["paragraph", "heading", "tableCell"]);

/** A word of Latin letters, an apostrophe or hyphen inside it ("don't", "well-read"). */
const WORD =
  /\p{Script=Latin}[\p{Script=Latin}\p{M}]*(?:['’-]\p{Script=Latin}[\p{Script=Latin}\p{M}]*)*/uy;
/** Space between two words of one run: spaces and tabs only (a line break ends a run). */
const GAP = /[ \t ]+/y;

/** "Nothing": what follows a context that ended a sentence or a line. */
export const END = "";

/**
 * About 150 English function words: a context of these alone never leads, and a ghost of these
 * alone never shows.
 */
export const FUNCTION_WORDS = new Set(
  (
    "a an the and or but nor so yet for of in on at by to from with without into onto upon over under " +
    "about above below across after before behind beneath beside between beyond during except " +
    "inside near off out outside since through throughout till toward towards until up via within " +
    "i me my mine myself you your yours yourself we us our ours ourselves he him his himself she her " +
    "hers herself it its itself they them their theirs themselves this that these those who whom " +
    "whose which what whatever whichever whoever is am are was were be been being have has had having " +
    "do does did doing will would shall should can could may might must ought not no yes " +
    "as if then than too very just also only even still again ever never always often here there " +
    "when where why how all any both each few more most other some such own same s t don't isn't " +
    "aren't wasn't weren't can't couldn't won't wouldn't shouldn't didn't doesn't hasn't haven't " +
    "i'm you're we're they're it's that's there's let's"
  ).split(" "),
);

/** One paragraph's runs: each context (one word or two) and what followed it, with how often. */
export interface ParagraphPhrases {
  /** The hash of the paragraph's own text, so the same paragraph in two notes counts once. */
  hash: string;
  /** `context` then `\u0001` then the next word (or END): how many times. Words lower-cased. */
  counts: Map<string, number>;
  /** How many words the paragraph's prose holds. */
  words: number;
  /** Its first and last line in the note, counted from 1, to leave out the paragraph at the caret. */
  from: number;
  to: number;
}

/** The text segments of one block's prose, each a run of inline text with no prose break. */
function segments(text: string, block: Nodes, out: string[]) {
  const walk = (node: Nodes) => {
    if (NOT_PROSE.has(node.type)) {
      out.push("\n");
      return;
    }
    const pos = node.position;
    if (node.type === "wikiLink") {
      if (
        !node.embed &&
        node.display &&
        pos?.start.offset !== undefined &&
        pos.end.offset !== undefined
      ) {
        const end = pos.end.offset - 2;
        const bar = text.lastIndexOf("|", end);
        if (bar > pos.start.offset) out.push(text.slice(bar + 1, end));
        else out.push("\n");
      } else out.push("\n");
      return;
    }
    if (node.type === "link" && node.children.length === 1) {
      const only = node.children[0];
      if (
        only?.type === "text" &&
        (only.value === node.url || `mailto:${only.value}` === node.url)
      ) {
        out.push("\n");
        return;
      }
    }
    if (node.type === "text") {
      out.push(node.value);
      return;
    }
    if (node.type === "break") {
      out.push("\n");
      return;
    }
    if ("children" in node) for (const child of node.children) walk(child as Nodes);
  };
  walk(block);
}

/** The runs of words in a stretch of prose: words joined by spaces only, anything else ends one. */
export function runsOf(prose: string): string[][] {
  const runs: string[][] = [];
  let run: string[] = [];
  let i = 0;
  const close = () => {
    if (run.length) runs.push(run);
    run = [];
  };
  while (i < prose.length) {
    WORD.lastIndex = i;
    const m = WORD.exec(prose);
    if (m) {
      run.push(m[0].replace(/’/g, "'").toLowerCase());
      i = WORD.lastIndex;
      GAP.lastIndex = i;
      const gap = GAP.exec(prose);
      if (gap) {
        i = GAP.lastIndex;
        // Two words with only space between them stay in one run.
        WORD.lastIndex = i;
        if (WORD.test(prose)) continue;
      }
      close();
      continue;
    }
    // Anything that is not a word or a space between words ends the run: punctuation, digits,
    // Chinese, a line break.
    close();
    i++;
  }
  close();
  return runs;
}

/**
 * The words of the sentence so far that a phrase may go on from: the run of words that reaches the
 * end of the text, with nothing but spaces after its last word. None after punctuation, a line
 * break or anything else that ends a run ("dark forest. " has none).
 */
export function wordsBefore(text: string): string[] {
  if (!/[ \t\u00a0]$/.test(text)) return [];
  const last = runsOf(text).at(-1);
  const word = last?.at(-1);
  if (!last || !word) return [];
  const trimmed = text
    .replace(/[ \t\u00a0]+$/, "")
    .replace(/’/g, "'")
    .toLowerCase();
  return trimmed.endsWith(word) ? last : [];
}

/**
 * Each context of a run (the word before, and the two before) and what followed it. A phrase
 * holding a word on the list of common slips is not counted (section 2, "Not counted"), so a
 * repeated typo never becomes a phrase.
 */
function countRun(run: string[], counts: Map<string, number>) {
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const slip = run.map((w) => isSlip(w));
  for (let k = 0; k < run.length; k++) {
    const next = run[k + 1] ?? END;
    const w = run[k] as string;
    if (slip[k] || slip[k + 1]) continue;
    add(`${w}\u0001${next}`);
    if (k > 0 && !slip[k - 1]) add(`${run[k - 1]} ${w}\u0001${next}`);
  }
}

/** A note's paragraphs of prose, in order: each block's prose (breaks as line ends) and its hash. */
export function proseParagraphs(
  text: string,
  tree: Root = parseTree(text),
): { prose: string; hash: string; from: number; to: number }[] {
  const out: { prose: string; hash: string; from: number; to: number }[] = [];
  const visit = (node: Nodes) => {
    if (NOT_PROSE.has(node.type)) return;
    if (BLOCKS.has(node.type)) {
      const parts: string[] = [];
      segments(text, node, parts);
      const start = node.position?.start.offset ?? 0;
      const end = node.position?.end.offset ?? start;
      const hash = createHash("sha256")
        .update(text.slice(start, end))
        .digest("base64url")
        .slice(0, 16);
      out.push({
        prose: parts.join(""),
        hash,
        from: node.position?.start.line ?? 1,
        to: node.position?.end.line ?? node.position?.start.line ?? 1,
      });
      return;
    }
    if ("children" in node) for (const child of node.children) visit(child as Nodes);
  };
  visit(tree);
  return out;
}

/** One paragraph's phrases from its prose, or none when it holds no run of words. */
export function paragraphPhrases(
  prose: string,
  hash: string,
  from = 1,
  to = from,
): ParagraphPhrases | undefined {
  const counts = new Map<string, number>();
  let words = 0;
  for (const run of runsOf(prose)) {
    words += run.length;
    countRun(run, counts);
  }
  return counts.size ? { hash, counts, words, from, to } : undefined;
}

/** A note's phrases, paragraph by paragraph, from its Markdown. */
export function notePhrases(text: string, tree: Root = parseTree(text)): ParagraphPhrases[] {
  const out: ParagraphPhrases[] = [];
  for (const { prose, hash, from, to } of proseParagraphs(text, tree)) {
    const p = paragraphPhrases(prose, hash, from, to);
    if (p) out.push(p);
  }
  return out;
}

/**
 * The phrases a note gives towards completion: none when it is not your words (a clip, a capture,
 * an agent's note), decided as for your words in spelling (`aboutOf`).
 */
export function yourPhrases(path: string, text: string): ParagraphPhrases[] {
  const note = parseNote(path, text);
  if (aboutOf(path, note.title, [], note.properties).from !== "yours") return [];
  // The tree's places are in the text as the parser saw it: one form of Unicode, "\n" line ends.
  return notePhrases(text.normalize("NFC").replace(/\r\n?/g, "\n"), note.tree);
}

/** What a context's notes hold together: per context and next word, the uses and the paragraphs. */
export interface ContextCounts {
  /** Each context to what followed it: next word (or END) to [uses, distinct paragraphs]. */
  byContext: Map<string, Map<string, [number, number]>>;
  /** Each context seen, with how many times. */
  seen: Map<string, number>;
  /** Words counted. */
  words: number;
  /** Notes counted (before the word cap stopped it, when built by `contextCounts`). */
  notes: number;
  /**
   * Each paragraph counted, by its hash, with how many of the notes counted hold it: a paragraph
   * in several notes counts once, and still counts when one copy goes.
   */
  paragraphs: Map<string, number>;
}

export const emptyCounts = (): ContextCounts => ({
  byContext: new Map(),
  seen: new Map(),
  words: 0,
  notes: 0,
  paragraphs: new Map(),
});

/**
 * The counts of the notes around one note, nearest first, until the word cap. A paragraph counted
 * once whatever number of notes hold it.
 */
export function contextCounts(notes: Iterable<ParagraphPhrases[]>, cap = 60_000): ContextCounts {
  const counts = emptyCounts();
  for (const note of notes) {
    if (counts.words >= cap) break;
    addNote(counts, note);
  }
  return counts;
}

/** One note's paragraphs added to a context's, each paragraph counted once however many hold it. */
export function addNote(counts: ContextCounts, note: readonly ParagraphPhrases[]) {
  counts.notes++;
  for (const p of note) {
    const held = counts.paragraphs.get(p.hash) ?? 0;
    counts.paragraphs.set(p.hash, held + 1);
    if (!held) addParagraph(counts, p);
  }
}

/** One note's paragraphs taken away again: a paragraph goes when no note counted holds it. */
export function removeNote(counts: ContextCounts, note: readonly ParagraphPhrases[]) {
  counts.notes--;
  for (const p of note) {
    const held = counts.paragraphs.get(p.hash) ?? 0;
    if (held > 1) counts.paragraphs.set(p.hash, held - 1);
    else if (held === 1) {
      counts.paragraphs.delete(p.hash);
      addParagraph(counts, p, -1);
    }
  }
}

/** One paragraph's counts added to a context's (or, with `sign` -1, taken away). */
export function addParagraph(counts: ContextCounts, p: ParagraphPhrases, sign: 1 | -1 = 1) {
  counts.words += sign * p.words;
  for (const [key, n] of p.counts) {
    const cut = key.indexOf("\u0001");
    const ctx = key.slice(0, cut);
    const next = key.slice(cut + 1);
    let row = counts.byContext.get(ctx);
    if (!row) {
      if (sign < 0) continue;
      row = new Map();
      counts.byContext.set(ctx, row);
    }
    const got = row.get(next);
    if (got) {
      got[0] += sign * n;
      got[1] += sign;
      if (got[0] <= 0 || got[1] <= 0) row.delete(next);
    } else if (sign > 0) row.set(next, [n, 1]);
    if (!row.size) counts.byContext.delete(ctx);
    const seen = (counts.seen.get(ctx) ?? 0) + sign * n;
    if (seen > 0) counts.seen.set(ctx, seen);
    else counts.seen.delete(ctx);
  }
}

/** A word that may follow a context: its weight for ranking, and the raw counts the tests use. */
export interface Follower {
  next: string;
  /** Uses weighted by nearness: the note in front of you counting double. */
  weight: number;
  /** Raw uses, before any weighting. */
  uses: number;
  /** Distinct paragraphs it followed the context in. */
  paras: number;
}

/** What the rules read: the followers of a context, and how often the context was seen. */
export interface PhraseView {
  followers(ctx: string): Follower[];
  seen(ctx: string): number;
}

/**
 * A context's counts, with the note in front of you laid over them counting double for ranking
 * (section 2, "Weights come after the thresholds"): the thresholds read raw uses and paragraphs,
 * the twice-as-likely test reads weights.
 */
export function viewOf(base: ContextCounts, own?: ContextCounts, ownWeight = 2): PhraseView {
  return {
    followers(ctx) {
      const by = new Map<string, Follower>();
      for (const [next, [uses, paras]] of base.byContext.get(ctx) ?? [])
        by.set(next, { next, weight: uses, uses, paras });
      for (const [next, [uses, paras]] of own?.byContext.get(ctx) ?? []) {
        const f = by.get(next);
        if (f) {
          f.weight += ownWeight * uses;
          f.uses += uses;
          f.paras += paras;
        } else by.set(next, { next, weight: ownWeight * uses, uses, paras });
      }
      return [...by.values()].sort(
        (a, b) => b.weight - a.weight || (a.next < b.next ? -1 : a.next > b.next ? 1 : 0),
      );
    },
    seen: (ctx) => (base.seen.get(ctx) ?? 0) + (own?.seen.get(ctx) ?? 0),
  };
}

/**
 * A view less what Tab wrote (section 2, "Not counted": a phrase taken from a ghost is no evidence
 * for itself for 30 days). `taken(ctx, next)` says how many of a follower's uses Tab wrote, and
 * their weight; they come off its uses and weight, off its paragraphs as far as they go (each use
 * taken may have been a paragraph of its own), and off how often the context was seen.
 */
export function lessTaken(
  view: PhraseView,
  taken: (ctx: string, next: string) => { uses: number; weight: number } | undefined,
): PhraseView {
  const memo = new Map<string, { out: Follower[]; gone: number }>();
  const less = (ctx: string) => {
    const kept = memo.get(ctx);
    if (kept) return kept;
    const out: Follower[] = [];
    let gone = 0;
    for (const f of view.followers(ctx)) {
      const t = taken(ctx, f.next);
      if (!t) {
        out.push(f);
        continue;
      }
      const uses = f.uses - Math.min(f.uses, t.uses);
      gone += f.uses - uses;
      if (uses <= 0) continue;
      out.push({
        next: f.next,
        uses,
        weight: Math.max(uses, f.weight - t.weight),
        paras: Math.max(1, f.paras - t.uses),
      });
    }
    out.sort((a, b) => b.weight - a.weight || (a.next < b.next ? -1 : a.next > b.next ? 1 : 0));
    const got = { out, gone };
    memo.set(ctx, got);
    return got;
  };
  return {
    followers: (ctx) => less(ctx).out,
    seen: (ctx) => Math.max(0, view.seen(ctx) - less(ctx).gone),
  };
}

/**
 * The counts a phrase Tab wrote added (section 2, "Not counted"): for each word it gave, the word
 * before and the two before, with it; `before` the sentence's words before the ghost and `words`
 * the ghost's own, lower-cased, as `nextWords` gives them.
 */
export function phraseKeysOf(before: readonly string[], words: readonly string[]): string[] {
  const seq = [...before, ...words];
  const keys: string[] = [];
  for (let i = before.length; i < seq.length; i++) {
    const w = seq[i] as string;
    if (i >= 1) keys.push(`${seq[i - 1]}\u0001${w}`);
    if (i >= 2) keys.push(`${seq[i - 2]} ${seq[i - 1]}\u0001${w}`);
  }
  return keys;
}

/**
 * The one word that clearly follows a context, by section 2's rules, or none. With letters typed,
 * only words beginning with them are candidates (and rivals), and the context cannot end there.
 */
function clearNext(view: PhraseView, words: string[], typed = ""): string | undefined {
  const two = words.slice(-2).join(" ");
  const one = words.at(-1) ?? "";
  const fits = (f: Follower) =>
    !typed || (f.next !== END && f.next.startsWith(typed) && f.next !== typed);
  const followers = (ctx: string) => view.followers(ctx).filter(fits);
  const pick = (ctx: string, share = COMPLETION_RULES.phraseShare): string | undefined | null => {
    const all = followers(ctx);
    const [lead, rival] = all;
    if (!lead) return undefined;
    if (share > 0) {
      const total = all.reduce((n, f) => n + f.weight, 0);
      if (lead.weight < share * total) return null;
    }
    if (rival && lead.weight < COMPLETION_RULES.phraseLead * rival.weight) return null;
    if (lead.uses < COMPLETION_RULES.phraseUses || lead.paras < COMPLETION_RULES.phraseParas)
      return undefined;
    return lead.next;
  };
  // A context of function words only never leads ("of the", "and"): neither it nor the one word
  // inside it is asked.
  if (FUNCTION_WORDS.has(one) && (words.length < 2 || FUNCTION_WORDS.has(words.at(-2) ?? "")))
    return undefined;
  const seenTwo = words.length >= 2 ? view.seen(two) : 0;
  // Seen three times or more, the two-word context alone decides.
  if (seenTwo >= COMPLETION_RULES.phraseSeen) return pick(two) ?? undefined;
  // Seen less, the one word is asked, unless the two words have shown rivals or disagree with it.
  const twoFollow = seenTwo ? followers(two) : [];
  if (twoFollow.length > 1) return undefined;
  if (FUNCTION_WORDS.has(one)) return undefined;
  const got =
    pick(one, Math.max(COMPLETION_RULES.phraseShare, COMPLETION_RULES.phraseOneShare)) ?? undefined;
  if (got !== undefined && twoFollow[0] && twoFollow[0].next !== got) return undefined;
  return got;
}

/**
 * The next words of a phrase after the words given (a sentence's words so far, lower-cased), up
 * to three, or none: each passing section 2's tests, the whole adding at least four letters and
 * holding one word that is not a function word. With `typed`, the letters of the next word begun
 * (lower-cased): the first word shown begins with them, and only the rest of it is new.
 */
export function nextWords(
  counts: PhraseView | ContextCounts,
  before: string[],
  typed = "",
): string[] {
  const view = "byContext" in counts ? viewOf(counts) : counts;
  const shown: string[] = [];
  const words = [...before];
  while (shown.length < 3) {
    const next = clearNext(view, words, shown.length ? "" : typed);
    if (!next) break;
    shown.push(next);
    words.push(next);
  }
  const letters = shown.join("").length - (shown.length ? typed.length : 0);
  if (letters < 4 || shown.every((w) => FUNCTION_WORDS.has(w))) return [];
  return shown;
}
