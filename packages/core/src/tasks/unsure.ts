// Whether setting a reminder by itself would drop a time from the words (Stream A, 12 December 2026,
// found by reading main's offers for lines like "dentist tomorrow 3pm remind me at 9am", where the
// 3pm was taken out of the writer's words). Deliberately loose: it never reads the line for what it
// means, and only compares the clock times the words hold with those the new line would hold. A time
// missing there, or a line longer than anyone writes by hand, leaves the chip: the writer says yes.
// Every pattern is read in one pass, with bounded gaps, and never nested.

import { PART_WORDS, partedTimes, wordedTimes } from "./dates.ts";

/** Words naming a day or a part of it, which may stand between a time and its zone or its phrase. */
const DAY_EN =
  "today|tonight|tomorrow|next|this|on|at|by|in|the|please|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|morning|afternoon|evening|night";
const DAY_ZH =
  "今天|明天|后天|今晚|明晚|[这本下]?(?:周|星期|礼拜)[一二三四五六日天]|\\d{1,2}月\\d{1,2}[日号]|早上|早晨|上午|中午|下午|傍晚|晚上|凌晨";
/** What may follow a bare hour ("at 9", the 3 of "2pm - 3"): the end, a mark, a day or the phrase. */
const TAIL = `\\s{0,3}(?:$|[,.;!?)](?!\\d)|[，。；！？）]|remind|提醒|(?:${DAY_EN})(?![a-z])|${DAY_ZH})`;

const PART = PART_WORDS;
const HAN = "零〇一二两三四五六七八九十";
const HOURS = "one two three four five six seven eight nine ten eleven twelve".split(" ");
const HOURS_SAID = HOURS.join("|");
/** Minutes said after an hour: the thirty of "three thirty pm", "twenty-one", "oh five". */
const TENS = ["twenty", "thirty", "forty", "fifty"];
const TEENS =
  "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const UNITS = HOURS.slice(0, 9).join("|");
const MINUTES_SAID = `(?:${TENS.join("|")})(?:[ -](?:${UNITS}))?|oh[ -](?:${UNITS})|${TEENS.join("|")}`;
function minutesSaid(s: string): number {
  const [first = "", unit] = s.toLowerCase().split(/[ -]/);
  const ones = unit ? HOURS.indexOf(unit) + 1 : 0;
  const ten = TENS.indexOf(first);
  return ten >= 0 ? (ten + 2) * 10 + ones : first === "oh" ? ones : TEENS.indexOf(first) + 10;
}
const JOINER = "(?:-|–|—|~|～|to(?![a-z])|till(?![a-z])|until(?![a-z])|到|至)";
const MONTHS = "(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)";
/** A bare hour as a stretch's end: not a day of a month, nor the start of a longer time or number. */
const HOUR = `\\d{1,2}(?![a-z\\d:/-]|\\.\\d|\\s{0,2}[ap]\\.?m|\\s?[点點时時月日号號]|\\s{0,3}(?:of\\s{1,3})?${MONTHS})`;
/**
 * Every way a clock time is written in figures, in one pass; a length (3小时) is none. A price
 * ("£3.30") looks like one and does no harm: it stays in the words, so it is never missed there.
 */
const TIME = new RegExp(
  [
    "(?<![a-z\\d:.])(?<h>\\d{1,2})(?:[:.](?<m>[0-5]\\d))?(?::[0-5]\\d)?\\s{0,2}(?<ap>[ap])\\.?m(?![a-z])\\.?",
    `(?:(?<part>${PART})\\s?)?(?<![a-z\\d:.+])(?<h24>[01]?\\d|2[0-4])(?<mark>[:.])(?<m24>[0-5]\\d)(?::[0-5]\\d)?(?![\\d:]|\\.\\d)`,
    `(?:(?<zpart>${PART})\\s?)?(?<![\\d${HAN}])(?<zh>\\d{1,2}|[${HAN}]{1,3})\\s?[点點时時](?![间間候光代尚常])(?<zm>半|[一三]刻|(?:[0-5]?\\d|[${HAN}]{1,3})(?=分|(?![\\d${HAN}])))?分?(?<sure>[钟鐘整])?`,
    "(?<![a-z])(?<word>noon|midday|midnight)(?![a-z])",
    "(?<![a-z\\d:.])(?<oh>\\d{1,2})\\s?o['’]clock(?![a-z])",
    `(?<![a-z])from\\s{1,3}(?<from>\\d{1,2})(?=\\s{0,3}${JOINER}\\s{0,3}${HOUR})`,
    "(?<=(?:morning|afternoon|evening|night)\\s{1,3})at\\s{1,3}(?<part3>\\d{1,2})(?![\\d:]|\\.\\d|\\s{0,2}[ap]\\.?m)",
    "(?<![a-z])at\\s{1,3}(?<run>(?:[01]\\d|2[0-3])[0-5]\\d)(?![a-z\\d:/-]|\\.\\d)",
    `(?:(?<![a-z])(?<lead>at)\\s{1,3}|(?<![a-z\\d:.]))(?<hs>\\d{1,2}|${HOURS_SAID})\\s{1,3}(?<ms>${MINUTES_SAID})(?:\\s{0,3}(?<aps>[ap])\\.?m)?(?![a-z])`,
    `(?:(?<![a-z])at\\s{1,3}(?<said>${HOURS_SAID})(?:\\s{1,3}(?<sap>[ap])\\.?m|\\s{1,3}o['’]clock)?|(?<![a-z])(?<said2>${HOURS_SAID})\\s{1,3}(?:(?<sap2>[ap])\\.?m|o['’]clock))(?![a-z])`,
    `(?:(?<![a-z])at\\s{1,3}|@\\s?)(?<bare>\\d{1,2})(?=${TAIL}|-?ish)`,
  ].join("|"),
  "giu",
);

const two = (n: number) => String(n).padStart(2, "0");
const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5 };
Object.assign(DIGITS, { 六: 6, 七: 7, 八: 8, 九: 9 });
function numberOf(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const ten = s.indexOf("十");
  if (ten < 0) return [...s].reduce((n, c) => n * 10 + (DIGITS[c] ?? 0), 0);
  return (ten ? (DIGITS[s[0] as string] ?? 1) : 1) * 10 + (DIGITS[s[ten + 1] ?? ""] ?? 0);
}

const hourSaid = (s: string) => (/^\d/.test(s) ? Number(s) : HOURS.indexOf(s.toLowerCase()) + 1);

/** Each time of day an hour and minute may mean; none when there is no such time. */
function readings(h: number, m: number, part = ""): Set<string> {
  if (part.length && !/^[ap]$/.test(part)) return new Set(partedTimes(h, m, part));
  if (h > 24 || m > 59) return new Set();
  const at = (x: number) => `${two(x % 24)}:${two(m)}`;
  if (h === 0 || h > 12) return new Set([at(h)]);
  if (part) return new Set([at((h % 12) + (part === "p" ? 12 : 0))]);
  return new Set([at(h), at(h + 12)]);
}

/** The other end of a stretch written as a bare hour: the 3 of "2pm to 3", the 2 of "2-3pm". */
const END = new RegExp(
  `\\s{0,3}${JOINER}\\s{0,3}(${HOUR})(?:\\s{1,3}in the (morning|afternoon|evening))?`,
  "iy",
);
const START = new RegExp(`(?:^|[^\\d:./-])(\\d{1,2})\\s{0,3}${JOINER}\\s{0,3}$`, "i");
const MONTH = new RegExp(`${MONTHS}[a-z]{0,6}\\.?\\s?$|月\\s?$`, "i");
/** A clock time in the words: where, the times of day it may mean, and the ends of its stretch. */
interface Written {
  start: number;
  end: number;
  at: Set<string>;
  ends: Array<Set<string>>;
  /**
   * May be no time at all: a price ("3.30"), a number ("order 0930"), "at one shop". Never counted
   * against how many times a person writes, and no sign that a sure one is kept.
   */
  loose: boolean;
}

/** A part of the day after a time ("9.30 in the evening", "10 at night"), as the reader takes it. */
const AFTER =
  /\s{1,3}(?:in\s{1,3}the\s{1,3}|at\s{1,3})?(morning|afternoon|evening|night)(?![a-z])/iy;
function partAfter(words: string, at: number): string {
  AFTER.lastIndex = at;
  const part = AFTER.exec(words)?.[1]?.toLowerCase();
  return part ? (PART_SAID[part] as string) : "";
}
const PART_SAID: Record<string, string> = { morning: "早上", night: "晚上" };
Object.assign(PART_SAID, { afternoon: "下午", evening: "下午" });
/** The same before it: "in the morning at 3"; a night's small hours may be either side of it. */
function partBefore(before: string, hour: number): string {
  const part = /(morning|afternoon|evening|night)\s{1,3}$/i.exec(before)?.[1]?.toLowerCase();
  return part && (part !== "night" || hour > 5) ? (PART_SAID[part] as string) : "";
}

/** Each clock time in the words, in their order. */
function timesIn(typed: string): Written[] {
  // A Chinese keyboard's colon is the same colon.
  const colons = typed.replaceAll("：", ":");
  const out: Written[] = [];
  // Those in words ("half past 3pm") first, by the date reader's own rules, and then left out: the
  // 3pm there is not another time.
  const worded = wordedTimes(colons).sort((a, b) => a.start - b.start);
  let words = "";
  for (const w of worded)
    if (w.start >= words.length)
      words += colons.slice(words.length, w.start) + "#".repeat(w.end - w.start);
  words += colons.slice(words.length);
  /** A time found, with the other ends of its stretch, written as bare hours: "2pm to 3". */
  const add = (at: number, to: number, choices: Set<string>, loose = false) => {
    const before = words.slice(Math.max(0, at - 24), at);
    const ends: Array<Set<string>> = [];
    const start = START.exec(before);
    if (start && !MONTH.test(before.slice(0, start.index + 1)))
      ends.push(readings(Number(start[1]), 0));
    END.lastIndex = to;
    const end = END.exec(words);
    if (end) {
      const part = end[2] && (/^m/i.test(end[2]) ? "a" : "p");
      const last = readings(Number(end[1]), 0, part);
      // A stretch ends at another time than it starts: "7pm to 7" ends at 7 in the morning.
      if (choices.size === 1) for (const c of choices) last.delete(c);
      ends.push(last);
    }
    out.push({ start: at, end: to, at: choices, ends, loose });
  };
  for (const w of worded)
    add(w.start, w.end, new Set(w.times), /^\d{4}/.test(colons.slice(w.start, w.end)));
  for (const m of words.matchAll(TIME)) {
    const g = m.groups as Record<string, string | undefined>;
    const to = m.index + m[0].length;
    const after = partAfter(words, to);
    let choices: Set<string>;
    if (g.h) {
      choices = readings(Number(g.h), Number(g.m ?? 0), g.ap?.toLowerCase());
    } else if (g.h24) {
      // "09:30" and "14:00" are exact; "3:30" may be the afternoon's, and "11:30 in the evening" is.
      choices =
        g.h24.length === 2 && !g.part && (!after || g.h24.startsWith("0"))
          ? new Set([`${two(Number(g.h24) % 24)}:${g.m24}`])
          : readings(Number(g.h24), Number(g.m24), g.part ?? after);
    } else if (g.zh) {
      // 一点 alone, or after 早 or 晚, is "a little": 早一点提醒我.
      if (g.zh === "一" && !/../.test(g.zpart ?? "") && !g.zm && !g.sure) continue;
      const zm = g.zm;
      const quarter = zm === "半" ? 30 : zm === "一刻" ? 15 : zm === "三刻" ? 45 : undefined;
      choices = readings(numberOf(g.zh), quarter ?? (zm ? numberOf(zm) : 0), g.zpart);
    } else if (g.word) choices = new Set([/^n|^midday/i.test(g.word) ? "12:00" : "00:00"]);
    else if (g.run) choices = new Set([`${g.run.slice(0, 2)}:${g.run.slice(2)}`]);
    else if (g.hs) {
      if (!g.lead && !g.aps) continue; // "two ten pound notes"
      choices = readings(hourSaid(g.hs), minutesSaid(g.ms ?? ""), g.aps?.toLowerCase() ?? after);
    } else if (g.said ?? g.said2)
      choices = readings(
        hourSaid(g.said ?? g.said2 ?? ""),
        0,
        (g.sap ?? g.sap2)?.toLowerCase() ?? after,
      );
    else {
      const h = Number(g.oh ?? g.from ?? g.part3 ?? g.bare);
      choices = readings(
        h,
        0,
        after || partBefore(words.slice(Math.max(0, m.index - 24), m.index), h),
      );
    }
    if (!choices.size) continue;
    const loose = g.mark === "." || !!g.run || (!!g.said && !g.sap && !/clock$/i.test(m[0]));
    add(m.index, to, choices, loose);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Each clock time in the words, as the times of day it may mean; `figures`: only sure ones. */
export const clockTimes = (words: string, figures = false): Array<Set<string>> =>
  timesIn(words)
    .filter((t) => !(figures && t.loose))
    .flatMap((t) => [t.at, ...t.ends])
    .filter((t) => t.size);

const DAYS = new RegExp(`(?<![a-z])(?:${DAY_EN})(?![a-z])|@|${DAY_ZH}`, "gi");
/**
 * The time the reminder itself asks for, straight against its own words (`ask`, never the same
 * words in a link): "remind me at 9am", 上午9点提醒我. Undefined when it names none there ("remind me
 * of lunch at 1pm").
 */
function askedTime(words: string, ask: { start: number; end: number }): Set<string> | undefined {
  if (!words.startsWith("提醒", ask.start)) {
    const after = words.slice(ask.end, ask.end + 80);
    const time = timesIn(after)[0];
    return time && !after.slice(0, time.start).replace(DAYS, "").trim() ? time.at : undefined;
  }
  const before = words
    .slice(Math.max(0, ask.start - 40), ask.start)
    .replace(/(?:的时候|时|再|就)?\s{0,9}$/, "")
    .trimEnd();
  const time = timesIn(before).at(-1);
  return time && time.end === before.length ? time.at : undefined;
}

/** Longer, or with more times, than anyone writes by hand: never set by itself. */
const LONG = 300;
const MANY = 4;

/**
 * Whether a line set by itself would drop a clock time its writer wrote, or ring at another time
 * than the reminder asks for. `own`: the places of the reminder's own words in the line, and the times
 * the new line rings at; none given for a repeat.
 */
export function dropsTime(
  written: string,
  set: string,
  own?: { asks: Array<{ start: number; end: number }>; rings: string[] },
): boolean {
  if (written.length > LONG) return true;
  const times = timesIn(written);
  const count = times.reduce((n, t) => n + (t.loose ? 0 : 1 + t.ends.length), 0);
  if (count > MANY) return true;
  // Asked twice ("…remind me an hour before，上午9点提醒我"), each is answered or it waits.
  for (const ask of own?.asks ?? []) {
    const asked = askedTime(written, ask);
    if (asked && !own?.rings.some((r) => asked.has(r))) return true;
  }
  const each = (found: Written[]) =>
    found.flatMap((t) => [t.at, ...t.ends].map((at) => ({ at, loose: t.loose })));
  const all = each(times).filter((t) => t.at.size);
  if (all.length < 2) return false;
  const kept = each(timesIn(set));
  return all.some(
    (t) => !kept.some((k) => (t.loose || !k.loose) && [...k.at].some((x) => t.at.has(x))),
  );
}
