// Dates become links to the day's note (docs/completion-plan.md, 15.1): the words that end at the
// caret, when they name one day for certain, are offered as a link to that day's note, keeping the
// words as they read. `readWhole` reads the endings of some words with the task reader (`when
// read`) and answers only for an ending read in full; `dateHint` adds the rules that keep a hint
// from being wrong: a single day, never one that may be past, never part of a span or a repeat,
// never today or the note's own day.

import { readWhenPlaced } from "../tasks/dates.ts";
import { readRepeatWords } from "../tasks/repeat-read.ts";

/** A reading of a whole ending: the day, and where the words read begin in the text. */
export interface WholeReading {
  date: string;
  /** The ending read, exactly as written. */
  words: string;
  /** Where it begins in the text given. */
  from: number;
  /** "year" for a date written with its year, "day" for a day and month alone. */
  fixed?: "year" | "day";
}

/** At most this many words back, or this many characters of Chinese ("2027年11月30日" is 11). */
const MOST_WORDS = 5;
const MOST_CHINESE = 12;

const HAN = /\p{Script=Han}/u;

/** A dash or tilde between numbers or between words: a span, never one day. */
const RANGE = /\d\s*[-–—~～]\s*\d|\s[-–—~～]\s/u;
/** A date written 2026-11-05, whose dashes are not a span's. */
const ISO_DAY = /\d{4}-\d{1,2}-\d{1,2}/g;

/** Words that only lead into a date, never begin the words linked: "on 3 Nov" links "3 Nov". */
const LEAD = /^(?:on|at|by|in|for|of|the|from|to|until|till|through|before|after|and|or|在|于)$/i;

/** The noon of a day, as the reader's "now" when reading relative to that day. */
const noonOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
};

/**
 * Where the endings of a text may begin: each word's start, up to five words back, and each
 * character of a run of Chinese at the end, up to eight back; the longest first.
 */
function endingStarts(text: string): number[] {
  const starts = new Set<number>();
  const words = [...text.matchAll(/\S+/g)];
  for (const w of words.slice(-MOST_WORDS)) starts.add(w.index);
  // Chinese has no spaces: every character of its last run may begin a day ("见下周五" → "下周五").
  const last = words[words.length - 1];
  if (last && HAN.test(last[0])) {
    const chars = [...last[0]];
    let at = last.index + last[0].length;
    for (let i = chars.length - 1, n = 0; i >= 0 && n < MOST_CHINESE; i--, n++) {
      const c = chars[i] as string;
      at -= c.length;
      if (!HAN.test(c) && !/\d/.test(c)) break;
      // Never inside a number: "11月3日" may begin at "11", not at its "1".
      if (/\d/.test(chars[i - 1] ?? "")) continue;
      starts.add(at);
    }
  }
  return [...starts].sort((a, b) => a - b);
}

/**
 * The longest ending of `text` that the reader reads in full as one day and no time, relative to
 * `base` (YYYY-MM-DD), or null. `text` is what comes before the caret, its last character the
 * ending's last.
 */
export function readWhole(text: string, base: string): WholeReading | null {
  const o = { now: noonOf(base), timeZone: "UTC" };
  for (const from of endingStarts(text)) {
    const words = text.slice(from);
    if (!words.trim() || words !== words.trim()) continue;
    const first = /^\S+/.exec(words)?.[0] ?? "";
    if (LEAD.test(first)) continue;
    // A repeat is no one day, and no day inside it is either: "every Monday" is not Monday. One in
    // an earlier sentence is left to the sentence rule ("Every Monday. Meet tomorrow").
    if (readRepeatWords(words, o)) {
      if (/[.…!?。！？]/.test(words)) continue;
      return null;
    }
    const r = readWhenPlaced(words, o);
    if (!r || "ambiguous" in r) continue;
    if (r.time || !r.named || r.days !== 1) continue;
    if (r.at.start !== 0 || r.at.end !== words.length) continue;
    // A span read whole as its first day: "3–4 Nov 2026", "3 Nov - 5 Nov 2026" (Codex review).
    if (RANGE.test(words.replace(ISO_DAY, "D"))) return null;
    return { date: r.date, words, from, ...(r.fixed ? { fixed: r.fixed } : {}) };
  }
  return null;
}

/** Words that open a span or a repeat anywhere before the date: then nothing is offered. */
const SPAN_ANYWHERE = /(?:^|[^\p{L}])(?:from|between|every|each)(?![\p{L}])|[从每]/iu;
/**
 * Words that open a span right before the date: "until Friday", "to 4 Nov 2026", "到明天", and a dash
 * after a number, a month or a weekday ("3 Nov –"; not "Call Mei — tomorrow", nor a list item's "- ").
 */
const SPAN_BEFORE =
  /(?:(?:^|[^\p{L}])(?:to|until|till|through|thru)|[到至]|(?:\d|[日号]|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun)[a-z]*)\s*[-–—~～])\s*$/iu;
/** Words that make a day one past or this one, which the reader does not read: none offered. */
const MODIFIER_BEFORE = /(?:(?:^|[^\p{L}])(?:last|this|past|previous)|[上本这])\s*$/iu;
/** "today", "now", "tonight": in daily writing nearly always the note's own day. */
const TODAY = /^(?:today|tonight|now|this (?:morning|afternoon|evening)|今天|今晚|今日|现在)$/i;

/** Days named relative to the base, which are certain whichever way they point. */
const RELATIVE =
  /^(?:(?:the )?day after tomorrow|(?:the )?day before yesterday|tomorrow|yesterday|明天|明日|后天|大后天|昨天|昨日|前天)$/i;
/** "next Friday", "下周五": certain, and to come. */
const NEXT_DAY =
  /^(?:next (?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*|(?:下周|下个?星期|下个?礼拜)[一二三四五六日天])$/i;

/** A weekday's short form written as an ordinary word: "sat", "sun", "wed", "mon". */
const SHORT_DAY_WORD = /^(?:mon|tue|wed|thu|fri|sat|sun)$/i;

/** How many days after the note's day a day and month with no year may fall to count. */
const NEAR_DAYS = 31;

/** A sentence's start: after its last full stop, mark or line break. */
const SENTENCE_END = /[.…!?。！？\n]/g;

/** At most this much of the sentence before the date is looked at; a longer one fails closed. */
const SENTENCE_LOOK = 80;

const dayMs = (day: string) => noonOf(day).getTime();

export interface DateHint {
  date: string;
  words: string;
  from: number;
}

/**
 * The date hint for the text before the caret (its line, or its last 200 characters): the day the
 * words ending there name, where they begin, and the words. `today` is today's day; `noteDay` the
 * note's own day when it is a daily note, which days are read relative to. Null when it is not
 * certain: the rules are in docs/completion-plan.md, 15.1.
 */
export function dateHint(text: string, o: { today: string; noteDay?: string }): DateHint | null {
  // After the words, one space or one mark may follow them: a writer pauses there.
  const trail = /(?:[  ]|[.,;:!?，。；：！？、])$/u.exec(text)?.[0] ?? "";
  const before = text.slice(0, text.length - trail.length);
  if (!before || /\s$/.test(before)) return null;
  // Not in a task line, which has its own offer for a day, nor in a heading.
  if (/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/.test(before) || /^#{1,6}\s/.test(before)) return null;
  const base = o.noteDay ?? o.today;
  const r = readWhole(before, base);
  if (!r) return null;
  if (TODAY.test(r.words) || r.date === o.noteDay) return null;
  const lead = before.slice(0, r.from);
  // Certain: tomorrow, yesterday, 明天; next Friday, 下周五; a full date with its year; a day and a
  // month alone only in a daily note, falling within a month after its day, read forward.
  const certain =
    RELATIVE.test(r.words) ||
    NEXT_DAY.test(r.words) ||
    r.fixed === "year" ||
    (r.fixed === "day" &&
      o.noteDay !== undefined &&
      dayMs(r.date) - dayMs(o.noteDay) <= NEAR_DAYS * 86_400_000);
  if (!certain) return null;
  if (MODIFIER_BEFORE.test(lead) || SPAN_BEFORE.test(lead)) return null;
  // The end of a longer date the reader did not take whole, as "约2027年11月3日": its year would be
  // lost (Codex review).
  if (/\d[年月]?$/u.test(lead)) return null;
  // The sentence before the words: a word opening a span or a repeat, or another day, and nothing
  // is offered; nor when the sentence is longer than is looked at.
  let start = 0;
  for (const m of lead.matchAll(SENTENCE_END)) start = m.index + 1;
  const sentence = lead.slice(start);
  if (sentence.length > SENTENCE_LOOK) return null;
  if (SPAN_ANYWHERE.test(sentence)) return null;
  if (sentence.trim()) {
    const other = readWhenPlaced(sentence, { now: noonOf(base), timeZone: "UTC" });
    // A short weekday word alone ("sat", "sun", "wed") is read as a day only by the reader: in a
    // sentence it is a word, and silencing every hint after it would cost more than it saves.
    const word = other && !("ambiguous" in other) && SHORT_DAY_WORD.test(other.matched);
    if (other && !word) return null;
  }
  return { date: r.date, words: r.words, from: r.from };
}
