// Your own abbreviations (docs/completion-plan.md, 15.5): how the definitions the index keeps per
// note are read. Each short form has one meaning or none; a Chinese long form counts only when two
// notes define it; a short form that is itself a common word written in capitals counts never. The
// note being written and the notes around it weigh more, as words do (section 3). Then: the rest of
// a long form begun with two of its words, and the definition offered after a short form typed.

import { chineseWords } from "../search/text.ts";
import { FUNCTION_WORDS } from "./phrases.ts";

/** One definition as the index keeps it: a note, a short form and a long form, and its uses there. */
export interface AbbrevRow {
  path: string;
  short: string;
  long: string;
  uses: number;
  zh: boolean;
  /** Whether the note is public; absent counts as public (the rows given are the audience's own). */
  pub?: boolean;
}

/** A short form's meaning, as read. */
export interface Abbreviation {
  short: string;
  /** As written most, in lower case where any note writes it so; the singular where one is written. */
  long: string;
  /** A Chinese long form: never completed from letters, offered only after the short form. */
  zh: boolean;
  /** The notes that define it, by path. */
  notes: string[];
  uses: number;
  /** Its uses weighed by nearness: in the vault, twice more in the context, four times more in the note. */
  weight: number;
}

/** The note being written and the notes around it, by path. */
export interface AbbrevNear {
  note?: string | undefined;
  context?: readonly string[] | undefined;
}

/**
 * Words written in capitals as themselves, not as short forms (15.5, the common-word test, on the
 * short form as written): "IT", "US", "AM", "OK". Function words, and a few words of speech. "AI",
 * "ML" and "LLM" are not refused because a lower-case word exists.
 */
const CAPS_WORDS = new Set([
  "ok",
  "okay",
  "oh",
  "ah",
  "ha",
  "hi",
  "hey",
  "yeah",
  "wow",
  "lol",
  "omg",
]);

/** Whether a short form is a common word written in capitals, and so never an abbreviation. */
export function commonInCapitals(short: string): boolean {
  const w = short.toLowerCase();
  return FUNCTION_WORDS.has(w) || CAPS_WORDS.has(w);
}

/** A short form's plural "s" written after it ("LLMs"). */
const PLURAL = /^(\p{Lu}{2,6})s$/u;

/** Whether a word is a defined short form's plural, for spell check (its capitals alone are never marked). */
export function shortOfPlural(word: string): string | undefined {
  return PLURAL.exec(word)?.[1];
}

/** An English long form's key: in lower case, the last word's plural "s" left out ("models"). */
function keyOf(long: string): string {
  return long
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/([^s])s$/, "$1");
}

/** The weight of a definition's uses by where it is: the note four times more, the context twice. */
function weigher(near: AbbrevNear): (path: string, uses: number) => number {
  const context = new Set(near.context ?? []);
  return (path, uses) =>
    uses * (1 + (path === near.note ? 4 : context.has(path) && path !== near.note ? 2 : 0));
}

interface Group {
  notes: Set<string>;
  uses: number;
  weight: number;
  /** Each way the long form is written, with its weight. */
  forms: Map<string, number>;
}

function add(groups: Map<string, Group>, key: string, row: AbbrevRow, w: number, form: string) {
  const g = groups.get(key) ?? { notes: new Set(), uses: 0, weight: 0, forms: new Map() };
  g.notes.add(row.path);
  g.uses += row.uses;
  g.weight += w;
  g.forms.set(form, (g.forms.get(form) ?? 0) + w);
  groups.set(key, g);
}

/** The form written most: one begun in lower case if any note writes it so, the singular if written. */
function shown(g: Group, key: string): string {
  const forms = [...g.forms].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const lower = forms.filter(([f]) => /^\p{Ll}/u.test(f));
  const pool = lower.length ? lower : forms;
  const singular = pool.filter(([f]) => f.toLowerCase().replace(/\s+/g, " ") === key);
  return ((singular.length ? singular : pool)[0] as [string, number])[0];
}

/**
 * One meaning (15.5): the heaviest of a short form's long forms, only when it weighs at least twice
 * the next; otherwise none.
 */
function oneMeaning(groups: Map<string, Group>): [string, Group] | undefined {
  const sorted = [...groups].sort((a, b) => b[1].weight - a[1].weight);
  const [first, second] = sorted;
  if (!first || (second && first[1].weight < 2 * second[1].weight)) return undefined;
  return first;
}

/**
 * A Chinese long form's candidates (15.5): the whole words jieba cuts at the end of the characters
 * before the bracket, from two characters to eight ("大语言模型" from "我们用大语言模型"), so
 * definitions written after different words still meet on the term.
 */
function zhEndings(long: string): string[] {
  const known = endingsSeen.get(long);
  if (known) return known;
  const out = endingsOf(long);
  if (endingsSeen.size >= 4000) endingsSeen.clear();
  endingsSeen.set(long, out);
  return out;
}
/** Each long form's endings, kept, so a short form defined in many notes is not cut again each pause. */
const endingsSeen = new Map<string, string[]>();

function endingsOf(long: string): string[] {
  const words = chineseWords(long);
  const out: string[] = [];
  let tail = "";
  for (let i = words.length - 1; i >= 0; i--) {
    tail = (words[i] as string) + tail;
    if ([...tail].length > 8) break;
    // A term is written whole where it is all the characters since the mark before it; the
    // other endings, in whole words as jieba cuts them, only let definitions written after other
    // words meet on it ("我们用大语言模型" and "大语言模型"). So two definitions that only end
    // alike (操作系统 and 推荐系统) never make their shared end 系统 a meaning (Codex recheck).
    const whole = i === 0;
    if ([...tail].length >= 2) out.push(whole ? tail : `${tail}\u0000`);
  }
  return out;
}

/**
 * How the definitions read, for one audience (the rows given are already its own): per short form,
 * its English meaning and its Chinese one, each by the one-meaning rule among its own language's
 * long forms (an English and a Chinese long form are the same meaning in two languages, not rivals:
 * decided 5 November 2026). A Chinese long form needs two notes.
 */
export function readAbbrevs(rows: readonly AbbrevRow[], near: AbbrevNear = {}): Abbreviation[] {
  const weigh = weigher(near);
  const byShort = new Map<string, AbbrevRow[]>();
  for (const r of rows) {
    if (commonInCapitals(r.short)) continue;
    const list = byShort.get(r.short) ?? [];
    list.push(r);
    byShort.set(r.short, list);
  }
  const out: Abbreviation[] = [];
  for (const [short, list] of byShort) {
    const en = new Map<string, Group>();
    const zh = new Map<string, Group>();
    const wholeTerms = new Set<string>();
    for (const r of list) {
      const w = weigh(r.path, r.uses);
      if (!r.zh) add(en, keyOf(r.long), r, w, r.long.replace(/\s+/g, " "));
      else
        for (const e of zhEndings(r.long)) {
          // A term written whole here is marked so; the others count towards meeting only.
          const term = e.replace("\u0000", "");
          add(zh, term, r, w, term);
          if (e === term) wholeTerms.add(term);
        }
    }
    // jieba may join a term's first character to the word before it ("我们用大语言模型" cuts as
    // 我们 用大 语言 模型), so the cut alone misses the term there. A term written whole in
    // another note, which jieba itself cuts into two words or more, also meets a long form ending
    // in it; a one-word term only where the cut says so, so 系统 never meets 操作系统.
    for (const r of list) {
      if (!r.zh) continue;
      const cutHere = new Set(zhEndings(r.long).map((e) => e.replace("\u0000", "")));
      for (const term of wholeTerms) {
        if (cutHere.has(term) || !r.long.endsWith(term) || chineseWords(term).length < 2) continue;
        add(zh, term, r, weigh(r.path, r.uses), term);
      }
    }
    const english = oneMeaning(en);
    if (english) {
      const [key, g] = english;
      out.push(meaning(short, shown(g, key), false, g));
    }
    const chinese = zhMeaning(zh, wholeTerms);
    if (chinese) out.push(meaning(short, chinese[0], true, chinese[1]));
  }
  return out.sort((a, b) => b.weight - a.weight || (a.short < b.short ? -1 : 1));
}

/**
 * A short form's Chinese meaning (15.5): of the terms two notes define, one of them writing it whole
 * (all the characters since a mark), the heaviest by section 3's
 * weights, then the one more notes share, then the longest. From there, a longer term ending in it
 * that two notes define is taken when it weighs at least half as much, so 大语言模型 is taken over
 * 模型; where two such longer terms are close, neither (操作系统 and 推荐系统 over 系统). Then the
 * one-meaning rule: another term, not part of the one taken, weighing half as much leaves none.
 */
function zhMeaning(zh: Map<string, Group>, whole: Set<string>): [string, Group] | undefined {
  const two = [...zh]
    .filter(([t, g]) => g.notes.size >= 2 && whole.has(t))
    .sort(
      (a, b) =>
        b[1].weight - a[1].weight || b[1].notes.size - a[1].notes.size || b[0].length - a[0].length,
    );
  let cur = two[0];
  while (cur) {
    const at = cur;
    const longer = two.filter(([t]) => t.length > at[0].length && t.endsWith(at[0]));
    const first = longer[0];
    if (!first || first[1].weight * 2 < at[1].weight) break;
    const other = longer.find(
      ([t]) => t !== first[0] && !t.endsWith(first[0]) && !first[0].endsWith(t),
    );
    if (other && other[1].weight * 2 > first[1].weight) return undefined;
    cur = first;
  }
  if (!cur) return undefined;
  const taken = cur;
  const rival = two.find(
    ([t, g]) => !taken[0].endsWith(t) && !t.endsWith(taken[0]) && g.weight * 2 > taken[1].weight,
  );
  return rival ? undefined : taken;
}

const meaning = (short: string, long: string, zh: boolean, g: Group): Abbreviation => ({
  short,
  long,
  zh,
  notes: [...g.notes].sort(),
  uses: g.uses,
  weight: g.weight,
});

/** The runs a long form may be begun with: two to six words at the end of the start, longest first. */
export function longStarts(start: string): string[] {
  const m = /((?:[\p{Script=Latin}\p{M}\p{N}'’-]+ )+[\p{Script=Latin}\p{M}]+)$/u.exec(start);
  if (!m) return [];
  const words = (m[1] as string).split(" ");
  const out: string[] = [];
  for (let k = Math.min(6, words.length); k >= 2; k--) {
    const typed = words.slice(-k);
    // At least one begun word is not a function word: "the m" offers nothing.
    if (typed.every((w) => FUNCTION_WORDS.has(w.toLowerCase()))) continue;
    out.push(typed.join(" "));
  }
  return out;
}

/**
 * The rest of an English long form begun with two of its words or more, the last of them begun
 * and not finished ("world m" then "odel"), when one long form alone goes on from the longest run
 * that any does, and the rest adds three letters or more. Written with the long form's own letters.
 */
export function longFormRest(
  typed: string,
  list: readonly Abbreviation[],
): { rest: string; abbrev: Abbreviation } | undefined {
  const lower = typed.toLowerCase();
  const found = list.filter((a) => {
    if (a.zh) return false;
    const l = a.long.toLowerCase();
    // The last word typed is begun, not finished: what follows it is more of the same word.
    return l.length > lower.length && l.startsWith(lower) && /\S/.test(l[lower.length] as string);
  });
  const longs = new Set(found.map((a) => a.long.toLowerCase()));
  if (longs.size !== 1) return undefined;
  const abbrev = found[0] as Abbreviation;
  const rest = abbrev.long.slice(typed.length);
  return [...rest.replace(/\s/g, "")].length >= 3 ? { rest, abbrev } : undefined;
}

/** A short form just typed, then a space: "WM ", "LLMs ". */
const SHORT_TYPED = /(?<![\p{L}\p{N}_/\\@#.[`'’-])(\p{Lu}{2,6})(s?) $/u;

/** The short form a start ends in, followed by a space, and whether it was written as a plural. */
export function shortTyped(
  start: string,
): { short: string; plural: boolean; at: number } | undefined {
  const m = SHORT_TYPED.exec(start);
  if (!m) return undefined;
  return { short: m[1] as string, plural: m[2] === "s", at: m.index };
}

/**
 * The definition offered after a short form typed and a space (15.5): "(world model) ". The Chinese
 * long form where the words just before are Chinese, otherwise the English, either when only it is
 * known; a plural short form takes a plural long form.
 */
export function definitionAfter(
  start: string,
  list: readonly Abbreviation[],
): { rest: string; abbrev: Abbreviation } | undefined {
  const typed = shortTyped(start);
  if (!typed) return undefined;
  const mine = list.filter((a) => a.short === typed.short);
  const en = mine.find((a) => !a.zh);
  const zh = mine.find((a) => a.zh);
  const chinese = /\p{Script=Han}/u.test(start.slice(Math.max(0, typed.at - 12), typed.at));
  const abbrev = chinese ? (zh ?? en) : (en ?? zh);
  if (!abbrev) return undefined;
  const long =
    typed.plural && !abbrev.zh && !/s$/i.test(abbrev.long) ? `${abbrev.long}s` : abbrev.long;
  return { rest: `(${long}) `, abbrev };
}
