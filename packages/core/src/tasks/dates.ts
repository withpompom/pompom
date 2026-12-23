// Reading a date and a time out of plain words, in English and Chinese, with no model.
//
// The reader finds pieces (a date, a time, or both) in the text, joins a date and a time that sit
// next to each other, and resolves them against "now" in the given time zone. When the words could
// mean two different days or times it returns every reading and lets the caller ask, never a guess.
//
// All sums are done on wall-clock dates (year, month, day, hour, minute) in the given time zone.
// The time zone database built into Node (Intl) is used only to read the wall clock "now" and to
// find clock changes. English comes from chrono-node, plus a few rules of ours for forms it misses
// or reads another way. Chinese is our own: chrono-node's Chinese rules do not cover the spoken
// forms (下周三, 明早八点, 两点一刻, 十月八号), so we do not use them.
import * as chrono from "chrono-node";
import { withoutRepeat } from "./repeat.ts";

export type When = {
  date: string; // YYYY-MM-DD
  time?: string; // HH:MM
  /** The exact part of the text that was read, so the caller can remove it from the task's words. */
  matched: string;
  /**
   * Set when the date and the time were joined from two places in the text, not next to each other
   * ("Friday, call Bob at 9am"). Then `matched` is the date part only and this is the time part.
   */
  matchedTime?: string;
  /** Set when the time does not exist on that day, or happens twice, because the clocks change. */
  clockChange?: "skipped" | "repeated";
};

/** A reading with where it was found (`readWhenPlaced`): for taking exactly those words out. */
export type PlacedWhen = When & {
  /** Where `matched` is in the text, and `matchedTime` when apart. */
  at: { start: number; end: number };
  timeAt?: { start: number; end: number };
  /** Whether the words named a day (not a bare time read as today or tomorrow). */
  named: boolean;
  /** How many pieces of the text name a day: more than one means the words hold two days. */
  days: number;
  /**
   * The day was written as a fixed date, the same whenever it is read: "year" with its year
   * (2026-10-24, 24 Oct 2026), "day" a day and a month alone (24 Oct, 10月24日), read as their next
   * coming (docs/task-reminder-offer-plan.md, part C2).
   */
  fixed?: "year" | "day";
};
export type AmbiguousWhen = { ambiguous: true; choices: When[] };
export type ReadWhenOptions = {
  now: Date;
  timeZone: string;
  /**
   * Read only a time of the day: a clock time (7pm, 19:00) or its words (noon, 下午三点). A length
   * of time, or one counted from now ("a second", "in 5 minutes", "half an hour", 三小时后, "now"),
   * names no time of the day, so it is not read and its words are not read as anything else. For a
   * task's words, read as if at the start of its day, where "a second" became 00:00 (3 December
   * 2026). The command bar reads them from now, as asked for.
   */
  clockOnly?: boolean;
};

type Ymd = { y: number; m: number; d: number };
type Hm = { h: number; m: number; plusDay?: boolean };
type DateSpec = {
  cands: Ymd[];
  /** A bare day name said on that day: today, or the same day next week. */
  sameDay?: boolean;
  /** Written as a fixed date: with its year, or a day and a month alone. */
  fixed?: "year" | "day";
};
type Part = "dawn" | "am" | "noon" | "pm" | "night" | "late";
/** `colon`: written with a colon (8:00), so the 24-hour clock unless a day part is given. */
type TimeSpec = { h: number; m: number; part?: Part; fixed?: boolean; colon?: boolean };
type Piece = {
  start: number;
  end: number;
  /** The place of the time, when it was joined from a separate part of the text. */
  timeAt?: { start: number; end: number };
  date?: DateSpec;
  time?: TimeSpec;
  /** A day part carried by a date word such as 明早 or 今晚, for a bare hour that follows. */
  part?: Part;
  /** A date that was written but does not exist (2026-13-08). It has no days, so it reads as null. */
  invalid?: boolean;
  /** Words that disagree with themselves ("Fri 24 Oct" on a Saturday): nothing is read at all. */
  disagree?: boolean;
};

// ---- calendar helpers on plain year-month-day values ----

const DAY = 86_400_000;
/** Durations reach about 100 years ahead and no further. */
const MAX_DAYS = 36_600;
const MAX_MINUTES = MAX_DAYS * 1440;
const utcDay = (a: Ymd) => Date.UTC(a.y, a.m - 1, a.d);
const fromMs = (ms: number): Ymd => {
  const t = new Date(ms);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const addDays = (a: Ymd, n: number): Ymd => fromMs(utcDay(a) + n * DAY);
const sameYmd = (a: Ymd, b: Ymd) => a.y === b.y && a.m === b.m && a.d === b.d;
const isoWeekday = (a: Ymd) => ((new Date(utcDay(a)).getUTCDay() + 6) % 7) + 1; // Monday is 1
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m);
const monthStart = (a: Ymd, add: number): Ymd => {
  const i = a.y * 12 + (a.m - 1) + add;
  return { y: Math.floor(i / 12), m: (i % 12) + 1, d: 1 };
};
const endOfMonth = (a: Ymd): Ymd => ({ y: a.y, m: a.m, d: daysIn(a.y, a.m) });
const dateText = (a: Ymd) =>
  `${String(a.y).padStart(4, "0")}-${String(a.m).padStart(2, "0")}-${String(a.d).padStart(2, "0")}`;
const timeText = (t: { h: number; m: number }) =>
  `${String(t.h).padStart(2, "0")}:${String(t.m).padStart(2, "0")}`;

/** The next day with this month and day, today included. Looks ahead for 29 February. */
function nextOccurrence(today: Ymd, m: number, d: number): Ymd | null {
  for (let y = today.y; y <= today.y + 8; y++) {
    if (valid(y, m, d) && utcDay({ y, m, d }) >= utcDay(today)) return { y, m, d };
  }
  return null;
}

/** The next day of the month with this number, today included, in this month or the next ones. */
function nextDayOfMonth(today: Ymd, d: number): Ymd | null {
  if (!Number.isInteger(d) || d < 1 || d > 31) return null;
  for (let i = 0; i < 14; i++) {
    const ms = monthStart(today, i);
    if (d <= daysIn(ms.y, ms.m) && utcDay({ ...ms, d }) >= utcDay(today)) return { ...ms, d };
  }
  return null;
}

// ---- time zones ----

type Wall = { day: Ymd; seconds: number; ms: number };

function wallClock(at: Date, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const day = { y: n("year"), m: n("month"), d: n("day") };
  const seconds = n("hour") * 3600 + n("minute") * 60 + n("second");
  return { day, seconds, ms: Date.UTC(day.y, day.m - 1, day.d, 0, 0, seconds) };
}

const offsetMinutes = (ms: number, timeZone: string) =>
  Math.round((wallClock(new Date(ms), timeZone).ms - Math.floor(ms / 1000) * 1000) / 60_000);

/** The real instants (in ms) at which this wall-clock time shows on that day: none, one or two. */
function realInstants(day: Ymd, t: { h: number; m: number }, timeZone: string): number[] {
  const wallMs = Date.UTC(day.y, day.m - 1, day.d, t.h, t.m);
  const offsets = new Set([
    offsetMinutes(wallMs - DAY, timeZone),
    offsetMinutes(wallMs + DAY, timeZone),
  ]);
  const at: number[] = [];
  for (const off of offsets) {
    const ms = wallMs - off * 60_000;
    if (offsetMinutes(ms, timeZone) === off) at.push(ms);
  }
  return at;
}

/** Does this wall-clock time exist on that day, and does it happen once or twice? */
function clockChange(day: Ymd, t: { h: number; m: number }, timeZone: string) {
  const real = realInstants(day, t, timeZone).length;
  return real === 0 ? "skipped" : real > 1 ? "repeated" : undefined;
}

// ---- times of day ----

/**
 * Turn an hour and a day part into 24-hour readings. With no day part, 1 to 11 could be morning or
 * afternoon, so both are returned. A bare 12 is midnight or noon. 0 or 13 and over is already the
 * 24-hour clock, and so is a time with a colon and no day part: 8:00 is 08:00 (21 October 2026).
 */
function expandTime(t: TimeSpec): Hm[] {
  const { h, m, part } = t;
  if (h > 24 || m > 59 || (h === 24 && m > 0)) return [];
  if (h === 24) return [{ h: 0, m, plusDay: true }];
  if (t.fixed || h === 0 || h > 12 || (t.colon && !part)) return [{ h, m }];
  switch (part) {
    case "dawn":
      return [{ h: h === 12 ? 0 : h, m }];
    case "am":
      return [{ h, m }];
    case "noon":
      return [{ h: h < 6 ? h + 12 : h, m }];
    case "pm":
      return [{ h: h === 12 ? 12 : h + 12, m }];
    case "late": // 夜里两点 is 02:00, 夜里十一点 is 23:00
      if (h <= 5) return [{ h, m }];
      return h === 12 ? [{ h: 0, m, plusDay: true }] : [{ h: h + 12, m }];
    case "night":
      return h === 12 ? [{ h: 0, m, plusDay: true }] : [{ h: h + 12, m }];
    default:
      return [
        { h: h === 12 ? 0 : h, m },
        { h: h === 12 ? 12 : h + 12, m },
      ];
  }
}

// ---- Chinese ----

const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 8, 八, 十, 十二, 二十三, 零五, and 二〇二七 read digit by digit. */
function readNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  if (!s.includes("十")) {
    let n = 0;
    for (const ch of s) {
      const d = CN_DIGIT[ch];
      if (d === undefined) return null;
      n = n * 10 + d;
    }
    return s ? n : null;
  }
  const [a = "", b = "", ...rest] = s.split("十");
  if (rest.length || a.length > 1 || b.length > 1) return null;
  const tens = a === "" ? 1 : CN_DIGIT[a];
  const units = b === "" ? 0 : CN_DIGIT[b];
  return tens === undefined || units === undefined ? null : tens * 10 + units;
}

const CN = "零〇一二两三四五六七八九十";
const NUM = `\\d{1,2}|[${CN}]{1,3}`;
/** A number of days, weeks or hours: any run of digits, or up to three Chinese numerals. */
const COUNT = `\\d+|[${CN}]{1,3}`;
/** A number may not start inside a longer one: 100天后 is not 00天后, 第十二点 is not a time. */
const NOT_IN_NUMBER = `(?<![\\d${CN}百千万])`;
const MONTH = `\\d{1,2}|十[一二]?|[一二三四五六七八九]`;
const DAYNUM = `\\d{1,2}|[一二]?十[一二三四五六七八九]?|[一二三四五六七八九]|三十一?`;
const WEEKDAY = "[一二三四五六日天]";
const NOT_PLACE = "(?![楼线门店口院])";
export const PART_WORDS = "凌晨|清晨|早晨|早上|上午|中午|午后|下午|傍晚|晚上|夜里|夜间|晚|夜|早";

function partOf(word: string | undefined): Part | undefined {
  if (!word) return undefined;
  if (word === "凌晨") return "dawn";
  if (/^(清晨|早晨|早上|上午|早)$/.test(word)) return "am";
  if (word === "中午") return "noon";
  if (/^(午后|下午|傍晚)$/.test(word)) return "pm";
  if (/^(夜里|夜间|夜)$/.test(word)) return "late";
  return "night";
}

const weekdayNumber = (ch: string) => (ch === "日" || ch === "天" ? 7 : (CN_DIGIT[ch] ?? 0));

/**
 * The days "next week" can mean when no day is named: its Monday, or the same day of the week.
 * When today is a Monday those are one day, so the Friday of that week is offered instead.
 */
function weekChoices(today: Ymd, weeks: number): Ymd[] {
  const monday = inWeek(today, 1, weeks);
  const same = addDays(today, weeks * 7);
  return [monday, sameYmd(monday, same) ? inWeek(today, 5, weeks) : same];
}

/** The day with this ISO weekday in the Monday-to-Sunday week that is `weeks` from this one. */
function inWeek(today: Ymd, iso: number, weeks: number): Ymd {
  return addDays(today, -(isoWeekday(today) - 1) + weeks * 7 + (iso - 1));
}

type Found = {
  start: number;
  end: number;
  /** A clear date: when it does not exist, a time next to it must not stand in for it. */
  strict?: boolean;
  build: (today: Ymd) => Omit<Piece, "start" | "end"> | null;
};

/** Run each pattern, and keep the match that starts first, the longest among those that tie. */
function earliest<T extends RegExpExecArray>(
  matches: Array<[T, Found["build"], boolean?]>,
): Found | null {
  let best: Found | null = null;
  for (const [m, build, strict] of matches) {
    // A pattern may take the space before what it found ("Thu at 18:00"): the piece starts after it,
    // so a dangling "at" before it is seen and taken out with it.
    const start = m.index + (m[0].length - m[0].trimStart().length);
    const end = m.index + m[0].length;
    if (!best || start < best.start || (start === best.start && end > best.end)) {
      best = { start, end, build, ...(strict ? { strict } : {}) };
    }
  }
  return best;
}

/** The weekday named just before or after a date in the text (Fri, Friday, 周五, 星期五), 1 to 7, with a comma between or none. */
function weekdayBeside(text: string, start: number, end: number): number | undefined {
  const before = text.slice(Math.max(0, start - 14), start);
  const after = text.slice(end, end + 14);
  const en =
    /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?[,，、]?\s*$/i.exec(before)?.[1] ??
    /^\s*[,，、]?\s*[(（]?\s*(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i.exec(after)?.[1];
  if (en) return DAY_NAMES.indexOf(en.toLowerCase()) + 1;
  const zh =
    /(?:周|星期|礼拜)([一二三四五六日天])\s*[，,、]?\s*$/.exec(before)?.[1] ??
    /^\s*[,，、]?\s*[（(]?\s*(?:周|星期|礼拜)([一二三四五六日天])/.exec(after)?.[1];
  return zh ? weekdayNumber(zh) : undefined;
}

/** 10月24日（周五）or 周五 10月24日 when the 24th is a Saturday: the words disagree. */
function weekdayDisagrees(text: string, m: RegExpExecArray, d: Ymd): boolean {
  const after = /^\s*[,，、]?\s*[（(]?\s*(?:周|星期|礼拜)([一二三四五六日天])/.exec(
    text.slice(m.index + m[0].length),
  );
  const before = /(?:周|星期|礼拜)([一二三四五六日天])\s*[，,、]?\s*$/.exec(text.slice(0, m.index));
  const named = (after ?? before)?.[1];
  return named !== undefined && weekdayNumber(named) !== isoWeekday(d);
}

function chineseDate(text: string): Found | null {
  const found: Array<[RegExpExecArray, Found["build"], boolean?]> = [];
  const add = (
    re: RegExp,
    build: (m: RegExpExecArray, today: Ymd) => ReturnType<Found["build"]>,
    strict = false,
  ) => {
    const m = re.exec(text);
    if (m) found.push([m, (today) => build(m, today), strict]);
  };
  const dayWord = { 今: 0, 明: 1, 后: 2, 大后: 3, 昨: -1, 前: -2, 大前: -3 } as Record<
    string,
    number
  >;

  // 周五 10月24日: a weekday before a month and day is one date, read as the month and day, and
  // nothing at all when the two disagree.
  add(
    new RegExp(
      `(?:周|星期|礼拜)(${WEEKDAY})\\s*[，,、]?\\s*(?:(\\d{4})年)?(${MONTH})月(${DAYNUM})[日号號]${NOT_PLACE}`,
    ),
    (m, today) => {
      const month = readNumber(m[3] ?? "");
      const day = readNumber(m[4] ?? "");
      if (month === null || day === null) return null;
      const d = m[2]
        ? valid(Number(m[2]), month, day)
          ? { y: Number(m[2]), m: month, d: day }
          : null
        : nextOccurrence(today, month, day);
      if (!d) return null;
      if (weekdayNumber(m[1] ?? "") !== isoWeekday(d)) return { invalid: true, disagree: true };
      return { date: { cands: [d], fixed: m[2] ? "year" : "day" } };
    },
    true,
  );

  // 2027年10月8日, 十月八号, 明年十月八日
  add(
    new RegExp(
      `${NOT_IN_NUMBER}(?:(\\d{4}|[零〇一二三四五六七八九]{4}|今|明|后|去)年)?(${MONTH})月(${DAYNUM})[日号號]${NOT_PLACE}`,
    ),
    (m, today) => {
      const month = readNumber(m[2] ?? "");
      const day = readNumber(m[3] ?? "");
      if (month === null || day === null) return null;
      const yearWord = m[1];
      if (yearWord === undefined) {
        const d = nextOccurrence(today, month, day);
        if (d && weekdayDisagrees(text, m, d)) return { invalid: true, disagree: true };
        return d ? { date: { cands: [d], fixed: "day" } } : null;
      }
      const rel = { 今: 0, 明: 1, 后: 2, 去: -1 }[yearWord];
      const year = rel === undefined ? readNumber(yearWord) : today.y + rel;
      // 明年 and 今年 name a year from now, so only a written year makes the date fixed.
      if (year !== null && valid(year, month, day)) {
        if (weekdayDisagrees(text, m, { y: year, m: month, d: day }))
          return { invalid: true, disagree: true };
      }
      return year !== null && valid(year, month, day)
        ? {
            date: {
              cands: [{ y: year, m: month, d: day }],
              ...(rel === undefined ? { fixed: "year" } : {}),
            },
          }
        : null;
    },
    true,
  );

  // 8号, 本月八号, 下个月15号
  add(
    new RegExp(
      `(?<![月\\d${CN}百千万])((?:本|这个?|下个?|上个?)月)?(${DAYNUM})[日号號]${NOT_PLACE}`,
    ),
    (m, today) => {
      const day = readNumber(m[2] ?? "");
      if (day === null) return null;
      const prefix = m[1];
      if (prefix === undefined) {
        const d = nextDayOfMonth(today, day);
        return d ? { date: { cands: [d] } } : null;
      }
      const add = prefix.startsWith("下") ? 1 : prefix.startsWith("上") ? -1 : 0;
      const ms = monthStart(today, add);
      return valid(ms.y, ms.m, day) ? { date: { cands: [{ ...ms, d: day }] } } : null;
    },
  );

  // 月底, 本月底, 下个月底
  add(/((?:本|这个?|下个?|上个?)月|月)[底末]/, (m, today) => {
    const prefix = m[1] ?? "";
    const add = prefix.startsWith("下") ? 1 : prefix.startsWith("上") ? -1 : 0;
    return { date: { cands: [endOfMonth(monthStart(today, add))] } };
  });

  // 11月底: the end of that month, the next time it comes round
  add(new RegExp(`${NOT_IN_NUMBER}(${MONTH})月[底末]`), (m, today) => {
    const month = readNumber(m[1] ?? "");
    if (month === null || month < 1 || month > 12) return null;
    const y = month < today.m ? today.y + 1 : today.y;
    return { date: { cands: [{ y, m: month, d: daysIn(y, month) }] } };
  });

  // 周末, 这周末, 下周末: the Saturday of that week, with no time
  add(/(?<!每)(下下|下|上|本|这)?个?(?:周|星期|礼拜)末/, (m, today) => {
    const weeks = { 下下: 2, 下: 1, 上: -1, 本: 0, 这: 0 }[m[1] ?? ""] ?? 0;
    const saturday = inWeek(today, 6, weeks);
    // On a Sunday, a bare 周末 is the next one.
    const day =
      m[1] === undefined && utcDay(saturday) < utcDay(today) ? addDays(saturday, 7) : saturday;
    return { date: { cands: [day] } };
  });

  // 下个月 on its own: the first, or the same day, of next month
  add(/(?<!每)下个?月(?![底末\d一二三四五六七八九十]+[日号號])/, (_m, today) => {
    const first = monthStart(today, 1);
    const same = Math.min(today.d, daysIn(first.y, first.m));
    return { date: { cands: [first, { ...first, d: same }] } };
  });

  // 周四, 星期四, 礼拜四, 下周三, 下下周三, 本周五, 下个星期三
  add(new RegExp(`(?<!每)(下下|下|上|本|这)?个?(?:周|星期|礼拜)(${WEEKDAY})`), (m, today) => {
    const iso = weekdayNumber(m[2] ?? "");
    const prefix = m[1];
    if (prefix === undefined) {
      const ahead = (iso - isoWeekday(today) + 7) % 7;
      return { date: { cands: [addDays(today, ahead)], sameDay: ahead === 0 } };
    }
    const weeks = { 下下: 2, 下: 1, 上: -1, 本: 0, 这: 0 }[prefix] ?? 0;
    return { date: { cands: [inWeek(today, iso, weeks)] } };
  });

  // 下周 and 下个星期 with no day: the Monday, or the same day, of next week
  add(new RegExp(`(?<!每)(下下|下)个?(?:周|星期|礼拜)(?!${WEEKDAY})`), (m, today) => {
    const weeks = m[1] === "下下" ? 2 : 1;
    return { date: { cands: weekChoices(today, weeks) } };
  });

  // 今天, 明日, 后天, 大后天, 昨天
  add(/(大后|大前|今|明|昨|后|前)[天日](?!子)/, (m, today) => ({
    date: { cands: [addDays(today, dayWord[m[1] ?? ""] ?? 0)] },
  }));

  // 明早, 今晚, 明晨, 今夜: a day and a part of the day
  add(/(今|明|昨)(早|晨|晚|夜)/, (m, today) => {
    const part = partOf(m[2] === "晨" ? "早" : m[2] === "夜" ? "夜" : m[2]);
    return {
      date: { cands: [addDays(today, dayWord[m[1] ?? ""] ?? 0)] },
      ...(part ? { part } : {}),
    };
  });

  // 三天后, 两周后, 一个星期后
  add(
    new RegExp(`${NOT_IN_NUMBER}(${COUNT})\\s?个?(天|日|周|星期|礼拜)(?:以后|之后|后)`),
    (m, today) => {
      const n = readNumber(m[1] ?? "");
      if (n === null) return null;
      const days = m[2] === "天" || m[2] === "日" ? n : n * 7;
      if (!(days <= MAX_DAYS)) return { invalid: true };
      return { date: { cands: [addDays(today, days)] } };
    },
  );

  return earliest(found);
}

/** 差一刻六点, 下午差五分三点, 六点差一刻: some minutes before the hour. */
const BEFORE_HOUR = new RegExp(
  `(${PART_WORDS})?\\s?(?:差(?:([一三])刻|(${NUM})分)(${NUM})\\s?[点时]钟?|(?<![\\d${CN}百千万第])(${NUM})\\s?[点时]钟?差(?:([一三])刻|(${NUM})分))`,
);
function beforeHour(m: RegExpExecArray): { time: TimeSpec } | null {
  const h = readNumber(m[4] ?? m[5] ?? "");
  const quarter = m[2] ?? m[6];
  const mins = quarter ? (quarter === "一" ? 15 : 45) : readNumber(m[3] ?? m[7] ?? "");
  if (h === null || mins === null || mins < 1 || mins > 59 || h < 1 || h > 24) return null;
  const part = partOf(m[1]);
  return { time: { h: h === 1 ? 12 : h - 1, m: 60 - mins, ...(part ? { part } : {}) } };
}
/**
 * 午夜 is the midnight at the end of today; 正午 is noon. 半夜 is left out: it means late at night,
 * not a clock time.
 */
const NOON_MIDNIGHT = /(?<![上下中])(午夜|正午)(?![\d一二三四五六七八九十两点])/;
const noonMidnight = (m: RegExpExecArray): { time: TimeSpec } => ({
  time: m[1] === "正午" ? { h: 12, m: 0, fixed: true } : { h: 24, m: 0 },
});

function chineseTime(text: string): Found | null {
  const found: Array<[RegExpExecArray, Found["build"]]> = [];
  // The minutes are read whole: 四十五分 is 45, never 四十 with 五分 left over.
  const mm = `(?:(\\d{1,2}|[${CN}]{1,3})分|(\\d{2})|([二三四五]十[一二三四五六七八九]?)(?![\\d${CN}]))`;
  // 九点, 上午九点半, 九点一刻, 九点三刻, 九点十五分, 9点30, 两点一刻
  const clock = new RegExp(
    `(${PART_WORDS})?\\s?(?<![\\d${CN}百千万第])(${NUM})\\s?[点時时](?!点)钟?(?:(半)|([一三])刻|${mm}|整)?(?!\\d)`,
  );
  const c = clock.exec(text);
  if (c) {
    found.push([
      c,
      () => {
        const h = readNumber(c[2] ?? "");
        if (h === null) return null;
        let minute = 0;
        if (c[3]) minute = 30;
        else if (c[4]) minute = c[4] === "一" ? 15 : 45;
        else if (c[5] ?? c[6] ?? c[7]) {
          const n = readNumber(c[5] ?? c[6] ?? c[7] ?? "");
          if (n === null) return null;
          minute = n;
        }
        const part = partOf(c[1]);
        return { time: { h, m: minute, ...(part ? { part } : {}) } };
      },
    ]);
  }
  const before = BEFORE_HOUR.exec(text);
  if (before) found.push([before, () => beforeHour(before)]);
  const word = NOON_MIDNIGHT.exec(text);
  if (word) found.push([word, () => noonMidnight(word)]);
  // 21:00, 晚上8:30, 1:30pm
  const colon = new RegExp(
    `(?<![\\d:：])(${PART_WORDS})?\\s?(\\d{1,2})[:：](\\d{2})(?:\\s?([ap])\\.?m\\b\\.?)?(?![\\d:：])(?:\\s+(?:in\\s+the\\s+)?(morning|afternoon|evening|night)\\b)?`,
    "i",
  ).exec(text);
  if (colon) {
    found.push([
      colon,
      () => {
        // A day part after it in English, as in mixed words: "8:00 in the evening 下周五" is 20:00.
        const part =
          partOf(colon[1]) ?? (colon[5] ? PART_ENGLISH[colon[5].toLowerCase()] : undefined);
        const h = Number(colon[2]);
        const bare24 = /^0\d$/.test(colon[2] ?? "");
        const suffix = colon[4]?.toLowerCase();
        if (suffix) {
          // 1:30pm: the English am or pm decides, and 13:30pm is nothing.
          if (h < 1 || h > 12) return null;
          return {
            time: { h: (h % 12) + (suffix === "p" ? 12 : 0), m: Number(colon[3]), fixed: true },
          };
        }
        return {
          time: {
            h,
            m: Number(colon[3]),
            ...(part ? { part } : {}),
            ...(bare24 ? { fixed: true } : { colon: true }),
          },
        };
      },
    ]);
  }
  return earliest(found);
}

// ---- English helpers ----

const NUMBER_WORD = "\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
/** Two plain numbers joined by "to" or a dash, with no am, pm, colon or day: a range. */
const BARE_RANGE = new RegExp(
  `^(?:${NUMBER_WORD})\\s*(?:to|till|until|-|–)\\s*(?:${NUMBER_WORD})$`,
  "i",
);
/** "3 hours", "ten minutes" on their own: how long, not when. "In 3 hours" is read elsewhere. */
const BARE_DURATION = new RegExp(
  `^(?:${NUMBER_WORD}|\\d+)\\s*(?:hours?|hrs?|minutes?|mins?)$`,
  "i",
);
const WEEKDAY_ABBR = /^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)$/i;
/**
 * "Weds", "Thurs", "Tues" on their own ("send the draft Thurs"): the day they name. Not beside a
 * date ("Tue 29 Feb", "Thurs Oct 29", "Thurs 2026-10-22"), which is read with its weekday checked,
 * and not with a word that moves it ("next Thurs", "Tues next week"), which the readers after this
 * one take whole, as before.
 */
const SHORT_DAY =
  /(?<!\b(?:next|this|last|coming|following)\s+)\b(weds|tues|thurs?)\b(?![\s,，]*(?:\d{4}-\d|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\d{1,2}\/|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d|(?:after\s+)?(?:next\s+|this\s+)?week\b))/i;
/** Tomorrow as people text it. */
const TOMORROW_SHORT = /\b(?:2moro|2morrow|tmrw|tmr|tmw)\b/i;
/** "In a fortnight": fourteen days on. */
const IN_FORTNIGHT = /\bin\s+a\s+fortnight\b/i;
const PART_ENGLISH: Record<string, Part> = {
  morning: "am",
  afternoon: "pm",
  evening: "pm",
  night: "night",
  tonight: "night",
};

// Not "the 1st of" or "the 1st January": a month after it makes it a date of that month.
const ORDINAL =
  /\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:of\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b))/i;
// 29 February with the year before or after it, and a full stop or comma after the month. The year
// is part of the date: groups 1, 2 and 3 are the year before, and the year after in each order.
const LEAP_DAY = new RegExp(
  [
    "(?<![a-z\\d.])(?:(\\d{4})\\s+)?(?:",
    "feb(?:ruary)?\\.?\\s*29(?:th)?\\b(?:,?\\s*(\\d{4})(?![\\d:]))?",
    "|29(?:th)?\\s+(?:of\\s+)?feb(?:ruary)?\\b(?:\\.?,?\\s*(\\d{4})(?![\\d:]))?",
    ")",
  ].join(""),
  "i",
);
// A month and a day it never has: 30 or 31 February, 31 April, June, September or November.
// chrono-node drops these with the time beside them and reads a later time alone, so we find them.
const SHORT_MONTH = "apr(?:il)?|june?|sept?(?:ember)?|nov(?:ember)?";
const NO_SUCH_DAY = new RegExp(
  [
    "(?<![a-z\\d.])(?:",
    `(?:feb(?:ruary)?\\.?\\s*3[01]|(?:${SHORT_MONTH})\\.?\\s*31)(?:st|th)?\\b(?![\\d:])`,
    `|(?:3[01](?:st|th)?\\s+(?:of\\s+)?feb(?:ruary)?|31(?:st)?\\s+(?:of\\s+)?(?:${SHORT_MONTH}))\\b`,
    ")",
  ].join(""),
  "i",
);
const DAY_AFTER = /\b(?:the\s+)?day\s+after\s+tomorrow\b/i;
const IN_CLOCK =
  /\bin\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|\d{1,3})\s+(minutes?|mins?|hours?|hrs?)\b/i;
const IN_HALF = /\bin\s+(?:a\s+)?half\s+(?:an?\s+)?hour\b/i;
const EN_COUNT: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};
const NEXT_WEEK = /\bnext\s+week\b/i;
/** "Thursday next week" is that day of next week; "Wednesday week" is too easily misread, so it asks. */
const DAY_OF_WEEK =
  /\b(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\s+(next\s+)?week\b(?!\s*(?:'s|s\b|ly\b))/i;
const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
/** "This morning", "this afternoon", "this evening": today, with that part of the day. */
const THIS_PART = /\bthis\s+(morning|afternoon|evening)\b/i;
const HOUR_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const MINUTE_WORDS: Record<string, number> = {
  five: 5,
  ten: 10,
  quarter: 15,
  "a quarter": 15,
  twenty: 20,
  "twenty-five": 25,
  "twenty five": 25,
  half: 30,
};
/**
 * "Half past four", "quarter to six pm", "ten past 2 in the afternoon". Nothing followed by a unit
 * of time, a count or another number is read, so "five to ten minutes" is not a time.
 */
const SPOKEN = new RegExp(
  [
    // Digits count as minutes only with the word: "5 to 10" is far more often a range than 09:55.
    "\\b(?:(half|a\\s+quarter|quarter|twenty[-\\s]five|twenty|ten|five)|(\\d{1,2})\\s+(?:minutes?|mins?))",
    "\\s+(past|to)\\s+",
    "(\\d{1,2}(?!\\d)|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\b)",
    "(?:\\s*([ap])\\.?m\\b\\.?)?",
    "(?:\\s+(?:in\\s+the\\s+)?(morning|afternoon|evening|night)\\b)?",
    "(?!\\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|people|times|%|\\d))",
  ].join(""),
  "i",
);
/** "0800", "0930 hrs": a four-figure 24-hour time before ten in the morning, standing alone. */
const FOUR_FIGURE = /(?<![\d:./-]\s?)\b(0\d)([0-5]\d)(?:\s?h(?:rs?|ours)?)?\b(?!\s?[\d:./-])/i;
function spokenTime(m: RegExpExecArray): { time: TimeSpec } | null {
  const minutes = m[1] ? MINUTE_WORDS[m[1].toLowerCase().replace(/\s+/g, " ")] : Number(m[2]);
  const hour = HOUR_WORDS[(m[4] ?? "").toLowerCase()] ?? Number(m[4]);
  if (minutes === undefined || !(minutes >= 1 && minutes <= 59) || !(hour >= 1 && hour <= 12))
    return null;
  const to = m[3]?.toLowerCase() === "to";
  if (to && minutes === 30) return null; // "half to" is not English
  const suffix = m[5]?.toLowerCase();
  if (suffix) {
    // The am or pm belongs to the hour named: "quarter to one pm" is 12:45.
    const named = (hour % 12) + (suffix === "p" ? 12 : 0);
    const total = (named * 60 + (to ? -minutes : minutes) + 1440) % 1440;
    return { time: { h: Math.floor(total / 60), m: total % 60, fixed: true } };
  }
  const part = m[6] ? PART_ENGLISH[m[6].toLowerCase()] : undefined;
  return {
    time: {
      h: to ? (hour === 1 ? 12 : hour - 1) : hour,
      m: to ? 60 - minutes : minutes,
      ...(part ? { part } : {}),
    },
  };
}
const fourFigure = (m: RegExpExecArray): { time: TimeSpec } => ({
  time: { h: Number(m[1]), m: Number(m[2]), fixed: true },
});
/** The clock times written in words or run together, each with what reads it. */
const WORDED: Array<[RegExp, (m: RegExpExecArray) => { time: TimeSpec } | null]> = [
  [SPOKEN, spokenTime],
  [FOUR_FIGURE, fourFigure],
  [BEFORE_HOUR, beforeHour],
  [NOON_MIDNIGHT, noonMidnight],
];
/**
 * Every clock time in the text written in words or run together ("half past 3pm", "0930",
 * 差一刻六点, 正午), read by this reader's own rules, for the check that a line set by itself loses no
 * time (unsure.ts): two lists of the same forms had drifted apart (15 December 2026).
 */
export function wordedTimes(text: string): Array<{ start: number; end: number; times: string[] }> {
  const out: Array<{ start: number; end: number; times: string[] }> = [];
  const two = (n: number) => String(n).padStart(2, "0");
  for (const [re, build] of WORDED)
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      const time = build(m as RegExpExecArray)?.time;
      const times = time ? expandTime(time).map((t) => `${two(t.h)}:${two(t.m)}`) : [];
      if (times.length) out.push({ start: m.index, end: m.index + m[0].length, times });
    }
  return out;
}
/** The times of day an hour and its Chinese day part may mean, as this reader takes them. */
export const partedTimes = (h: number, m: number, part: string): string[] =>
  expandTime({ h, m, part: partOf(part) as Part }).map(
    (t) => `${String(t.h).padStart(2, "0")}:${String(t.m).padStart(2, "0")}`,
  );
const NEXT_MONTH = /\bnext\s+month\b/i;
const MONTH_NAME =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
const WEEKDAY_NAME = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i;
const END_OF_MONTH = /\b(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?month\b/i;

// ---- numeric dates (any language) ----

/**
 * 2026-10-08 and 2026/10/8 are clear. 3/11 is 3 November or 11 March, so both are returned. Every
 * numeric date in the text is returned, in order, so the ones that do not exist can all be masked.
 */
function numericDates(text: string): Found[] {
  const found: Found[] = [];
  const isoRe = /(?<![\d/.-])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d])/g;
  for (const iso of text.matchAll(isoRe)) {
    found.push({
      start: iso.index,
      end: iso.index + iso[0].length,
      strict: true,
      build: () => {
        const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])] as [
          number,
          number,
          number,
        ];
        return valid(y, m, d) ? { date: { cands: [{ y, m, d }], fixed: "year" } } : null;
      },
    });
  }
  const shortRe = /(?<![\d/.-])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g;
  for (const short of text.matchAll(shortRe)) {
    found.push({
      start: short.index,
      end: short.index + short[0].length,
      strict: true,
      build: (today) => {
        const a = Number(short[1]);
        const b = Number(short[2]);
        const yr =
          short[3] === undefined ? null : Number(short[3]) + (short[3].length === 2 ? 2000 : 0);
        const readings: Array<[number, number]> = []; // [month, day]
        if (a >= 1 && a <= 12) readings.push([a, b]);
        if (b >= 1 && b <= 12 && b !== a) readings.push([b, a]);
        const cands: Ymd[] = [];
        for (const [m, d] of readings) {
          const day =
            yr === null ? nextOccurrence(today, m, d) : valid(yr, m, d) ? { y: yr, m, d } : null;
          if (day) cands.push(day);
        }
        // Only with its year is 24/10/2026 fixed: without one, 3/11 has two readings.
        return cands.length
          ? { date: { cands, ...(yr !== null && cands.length === 1 ? { fixed: "year" } : {}) } }
          : null;
      },
    });
  }
  // Where two overlap, the one that starts first stands.
  found.sort((x, y) => x.start - y.start);
  return found.filter((f, i) => i === 0 || f.start >= (found[i - 1] as Found).end);
}

// ---- finding pieces ----

/**
 * A piece already read, blanked out at the same length. Its letters become dots, not spaces:
 * chrono-node reads "1 Jan" followed by a run of spaces as a month with no day ("1 Jan周五" lost its
 * date once 周五 was blanked).
 */
const mask = (text: string, f: { start: number; end: number }) =>
  text.slice(0, f.start) + text.slice(f.start, f.end).replace(/\S/g, "·") + text.slice(f.end);

function relativeClock(text: string, o: ReadWhenOptions): Piece | null {
  const m = new RegExp(
    `${NOT_IN_NUMBER}(?:(${COUNT})个半|半|(${COUNT}))\\s?个?(小时|钟头|分钟)(?:以后|之后|后)`,
  ).exec(text);
  if (!m) return null;
  const whole = m[1] ?? m[2];
  const n = whole === undefined ? 0.5 : readNumber(whole);
  if (n === null) return null;
  const minutes = Math.round((m[1] === undefined ? n : n + 0.5) * (m[3] === "分钟" ? 1 : 60));
  return clockPiece(m.index, m.index + m[0].length, o, minutes);
}

const invalidPiece = (f: { start: number; end: number }): Piece => ({
  ...f,
  invalid: true,
  date: { cands: [] },
});

/** A time a number of minutes from now: added to the real instant, then read on the wall clock. */
function clockPiece(start: number, end: number, o: ReadWhenOptions, minutes: number): Piece {
  // Checked before any date sum: too far ahead, or not a number, reads as nothing.
  if (!(minutes >= 0 && minutes <= MAX_MINUTES)) return invalidPiece({ start, end });
  const w = wallClock(new Date(o.now.getTime() + minutes * 60_000), o.timeZone);
  return {
    start,
    end,
    date: { cands: [w.day] },
    time: { h: Math.floor(w.seconds / 3600), m: Math.floor((w.seconds % 3600) / 60), fixed: true },
  };
}

/**
 * Names of days in the year that hold a day of the week: "Black Friday" names no Friday of its own,
 * so "order the iMac on 27 Nov - Black Friday gift card" reads one day, not two (19 November
 * 2026: no chip came).
 */
const NAMED_DAYS =
  /\b(?:black|good|cyber|easter|whit|palm|ash|maundy|holy|shrove|super|giving|mothering|remembrance|small\s+business)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;

function findPieces(text: string, o: ReadWhenOptions): Piece[] {
  const now = wallClock(o.now, o.timeZone);
  const pieces: Piece[] = [];
  let rest = text.replace(NAMED_DAYS, (m) => m.replace(/\S/g, "·"));
  const take = (f: Found | null) => {
    if (!f) return;
    const built = f.build(now.day);
    if (!built) {
      // A clear date that was recognised but is not a real day is never handed on to chrono-node,
      // and a time beside it is not read on its own: it stays as a date with no days.
      if (f.strict) {
        pieces.push(invalidPiece(f));
        rest = mask(rest, f);
      }
      return;
    }
    pieces.push(
      built.invalid
        ? { ...invalidPiece(f), ...(built.disagree ? { disagree: true } : {}) }
        : { start: f.start, end: f.end, ...built },
    );
    rest = mask(rest, f);
  };

  // Every numeric date is looked at, so that none that does not exist reaches chrono-node. The
  // first real one is read; the others are left, as before.
  let numeric = false;
  for (const f of numericDates(rest)) {
    if (!numeric || !f.build(now.day)) {
      if (f.build(now.day)) numeric = true;
      take(f);
    }
  }

  const cjk = /[\u3400-\u9fff]/.test(rest);
  if (cjk) {
    const rel = relativeClock(rest, o);
    if (rel) {
      if (!o.clockOnly) pieces.push(rel);
      rest = mask(rest, rel);
    }
    // Every date word is found, so that words naming two days ("10月24日…10月25日") are seen as two,
    // and then every time, so that chrono-node never reads 晚上8:00 as 8:00 without its 晚上. The
    // dates come first so that a day part inside a date word (明早) is not read again as the start
    // of a time.
    for (const find of [chineseDate, chineseTime]) {
      for (let f = find(rest), before = ""; f && rest !== before; f = find(rest)) {
        before = rest;
        take(f);
      }
    }
  }

  // English rules of ours, before chrono-node sees the text.
  const own = (
    re: RegExp,
    build: (m: RegExpExecArray, today: Ymd) => ReturnType<Found["build"]>,
  ) => {
    const m = re.exec(rest);
    if (m) take({ start: m.index, end: m.index + m[0].length, build: (today) => build(m, today) });
  };
  own(DAY_AFTER, (_m, today) => ({ date: { cands: [addDays(today, 2)] } }));
  own(TOMORROW_SHORT, (_m, today) => ({ date: { cands: [addDays(today, 1)] } }));
  own(IN_FORTNIGHT, (_m, today) => ({ date: { cands: [addDays(today, 14)] } }));
  // As a bare day name is read below: the next one to come, today's own counted as the same day.
  own(SHORT_DAY, (m, today) => {
    const iso = DAY_NAMES.indexOf((m[1] ?? "").slice(0, 3).toLowerCase()) + 1;
    if (iso === 0) return null;
    const ahead = (iso - isoWeekday(today) + 7) % 7;
    return { date: { cands: [addDays(today, ahead)], ...(ahead === 0 ? { sameDay: true } : {}) } };
  });
  own(END_OF_MONTH, (_m, today) => ({ date: { cands: [endOfMonth(today)] } }));
  own(DAY_OF_WEEK, (m, today) => {
    const iso = DAY_NAMES.indexOf((m[1] ?? "").slice(0, 3).toLowerCase()) + 1;
    if (iso === 0) return null;
    // "Thursday next week" is in next week; "Thursday week" could be that or the one after.
    return m[2]
      ? { date: { cands: [inWeek(today, iso, 1)] } }
      : { date: { cands: [inWeek(today, iso, 1), inWeek(today, iso, 2)] } };
  });
  own(THIS_PART, (m, today) => ({
    date: { cands: [today] },
    part: PART_ENGLISH[(m[1] ?? "").toLowerCase()] as Part,
  }));
  own(SPOKEN, spokenTime);
  own(FOUR_FIGURE, fourFigure);
  // "Next week" could be the Monday or the same day of the week (see weekChoices). "Next month" the
  // first or the same day.
  own(NEXT_WEEK, (_m, today) => ({
    date: { cands: weekChoices(today, 1) },
  }));
  own(NEXT_MONTH, (_m, today) => {
    const first = monthStart(today, 1);
    return {
      date: { cands: [first, { ...first, d: Math.min(today.d, daysIn(first.y, first.m)) }] },
    };
  });
  // "In two hours" is worked out from the clock now.
  for (const re of [IN_CLOCK, IN_HALF]) {
    const m = re.exec(rest);
    if (!m) continue;
    const n = re === IN_HALF ? 0.5 : (EN_COUNT[(m[1] ?? "").toLowerCase()] ?? Number(m[1]));
    const hours = re === IN_HALF || (m[2] ?? "").toLowerCase().startsWith("h");
    const f = { start: m.index, end: m.index + m[0].length };
    if (!o.clockOnly) pieces.push(clockPiece(f.start, f.end, o, Math.round(n * (hours ? 60 : 1))));
    rest = mask(rest, f);
  }
  // A day the month never has is a date with no days, so a time beside it is not read on its own.
  const none = NO_SUCH_DAY.exec(rest);
  if (none) {
    take({ start: none.index, end: none.index + none[0].length, strict: true, build: () => null });
  }
  // chrono-node drops 29 February when it is not in the year it looks at. Same rule as 2月29日:
  // the next one to come, which may be years away, when no year is written. A year that is written
  // is kept, and one that is no leap year is no date.
  const leap = LEAP_DAY.exec(rest);
  if (leap) {
    const f: Found = {
      start: leap.index,
      end: leap.index + leap[0].length,
      strict: true,
      build: (today) => {
        const years = [leap[1], leap[2], leap[3]].filter((y) => y !== undefined);
        if (years.length > 1) return null; // "2024 Feb 29 2025" is no date
        const year = years[0];
        if (year === undefined) {
          const d = nextOccurrence(today, 2, 29);
          return d ? { date: { cands: [d], fixed: "day" } } : null;
        }
        return valid(Number(year), 2, 29)
          ? { date: { cands: [{ y: Number(year), m: 2, d: 29 }], fixed: "year" } }
          : null;
      },
    };
    take(f);
  }
  own(ORDINAL, (m, today) => {
    const d = nextDayOfMonth(today, Number(m[1]));
    return d ? { date: { cands: [d] } } : null;
  });

  pieces.push(...chronoPieces(rest, text, now, o.clockOnly === true));

  // A lone number is an hour: "9" as the whole text, as in --at 9.
  if (pieces.length === 0) {
    const lone = /^\s*(\d{1,2})\s*$/.exec(text);
    if (lone) {
      const h = Number(lone[1]);
      if (h <= 24) {
        const start = text.indexOf(lone[1] ?? "");
        pieces.push({ start, end: start + (lone[1]?.length ?? 0), time: { h, m: 0 } });
      }
    }
  }
  return pieces.sort((a, b) => a.start - b.start);
}

/** A clock time in words chrono-node read: 3pm, 9 a.m., 19:00, noon, midnight. */
const CLOCK_WORDS = /\d{1,2}[:：]\d{2}|\b\d{1,2}\s*[ap]\.?m\b|\b(?:noon|midday|midnight)\b/i;

/** A length before or after a clock time, as chrono-node joins them: "30 minutes before 3pm". */
const LENGTH_THEN_CLOCK = /^(.*?\b(?:before|from|after|since))\s+(\S.*)$/is;

/** A result's day and time as a wall clock, counted as if it were UTC. */
function wallOf(c: chrono.ParsedComponents): number {
  return Date.UTC(
    c.get("year") ?? 0,
    (c.get("month") ?? 1) - 1,
    c.get("day") ?? 1,
    c.get("hour") ?? 0,
    c.get("minute") ?? 0,
    c.get("second") ?? 0,
  );
}

/**
 * chrono-node sums "30 minutes before 3pm" in this Mac's own time zone (its merge reads the clock
 * time back with getHours), so the answer moved with the Mac: 15:30 in British Summer Time, 22:30
 * in Shanghai (Stream E's review, 4 December 2026). Read the two halves on their own, each on the
 * wall clock we give chrono-node, and add the length to the clock time here: the day and time to
 * read in place of chrono-node's, or undefined when the halves are not one length and one clock time.
 */
function sumOnWallClock(
  r: chrono.ParsedResult,
  instant: Date,
): Partial<Record<chrono.Component, number>> | undefined {
  const halves = LENGTH_THEN_CLOCK.exec(r.text);
  if (!halves) return undefined;
  const [said, clockSaid] = [halves[1] ?? "", halves[2] ?? ""];
  const ref = { instant, timezone: 0 };
  const length = chrono.parse(said, ref, { forwardDate: true });
  const clock = chrono.parse(clockSaid, ref, { forwardDate: true });
  const [l, c] = [length[0], clock[0]];
  if (length.length !== 1 || clock.length !== 1 || !l || !c) return undefined;
  if (l.index !== 0 || l.text !== said || c.index !== 0 || !c.start.isCertain("hour")) {
    return undefined;
  }
  const at = new Date(wallOf(c.start) + (wallOf(l.start) - instant.getTime()));
  return {
    year: at.getUTCFullYear(),
    month: at.getUTCMonth() + 1,
    day: at.getUTCDate(),
    hour: at.getUTCHours(),
    minute: at.getUTCMinutes(),
    second: at.getUTCSeconds(),
    meridiem: at.getUTCHours() < 12 ? chrono.Meridiem.AM : chrono.Meridiem.PM,
  };
}

function chronoPieces(rest: string, original: string, now: Wall, clockOnly: boolean): Piece[] {
  // Give chrono-node the wall clock as if it were UTC, so no time zone sums happen inside it.
  // The start of today, so that the time of day never moves a date forward.
  const instant = new Date(Date.UTC(now.day.y, now.day.m - 1, now.day.d));
  const results = chrono.parse(rest, { instant, timezone: 0 }, { forwardDate: true });
  const pieces: Piece[] = [];
  let lastEnd = 0;
  for (const r of results) {
    // A length of time counted from now ("a second", "half an hour", "5 minutes from now", "now"):
    // no time of the day when only those are read. A length tied to a clock time ("30 minutes
    // before 3pm", "an hour after 9am") is read from that time, so it is one, and names no day
    // unless it crosses midnight (review, 4 December 2026).
    const tags = r.start.tags();
    const length = tags.has("result/relativeDateAndTime") || tags.has("casualReference/now");
    if (clockOnly && length && !CLOCK_WORDS.test(r.text)) continue;
    // A length of days before a clock time ("2 days before 11pm") is joined the same way, for its day.
    const tied = length || tags.has("result/relativeDate");
    const summed = tied && CLOCK_WORDS.test(r.text) ? sumOnWallClock(r, instant) : undefined;
    const get = (c: chrono.Component): number | null => summed?.[c] ?? r.start.get(c);
    const sameDay =
      get("year") === now.day.y && get("month") === now.day.m && get("day") === now.day.d;
    const hasDay =
      (r.start.isCertain("day") || r.start.isCertain("weekday")) &&
      !(clockOnly && length && sameDay);
    const hasHour = r.start.isCertain("hour");
    if (!hasDay && !hasHour) continue;

    const start = r.index;
    if (start < lastEnd) continue; // the "noon" of "12 noon", already read with the 12
    let end = r.index + r.text.length;
    // chrono-node may take a trailing comma or full stop.
    while (end > start && /[,.;:!?]/.test(original[end - 1] ?? "")) end--;
    // chrono-node takes a word after a time as its time zone ("3pm vet" in Venezuela's, "at 3pm
    // eat lunch" in East Africa's): times are read on this Mac's clock, so the word stays a word.
    // Not for a length read from a clock time: "an hour after noon" keeps its "noon" (review).
    if (r.start.isCertain("timezoneOffset") && !(clockOnly && length)) {
      const zone = /\s+(?!(?:hours?|hrs?|mins?|days?|weeks?|years?)\b)\(?[a-z]{2,5}\)?$/i.exec(
        original.slice(start, end),
      );
      if (zone) end = start + zone.index;
    }
    const body = original.slice(start, end);
    // "5 to 10", "2 to 3 hours", "five to ten minutes": a range of numbers, not a time.
    if (BARE_RANGE.test(body.trim()) || BARE_DURATION.test(body.trim())) continue;
    if (WEEKDAY_ABBR.test(body.trim())) {
      // "sat", "sun" and "mon" are words in their own right. Keep them only when they are all the text.
      if (original.trim().toLowerCase() !== body.trim().toLowerCase()) continue;
    }

    const piece: Piece = { start, end };
    if (hasDay) {
      const day = {
        y: get("year") ?? 0,
        m: get("month") ?? 0,
        d: get("day") ?? 0,
      };
      if (
        r.start.isCertain("weekday") &&
        !r.start.isCertain("day") &&
        !r.start.isCertain("month")
      ) {
        // Day names are worked out here, not by chrono-node, which moves "friday" to next week
        // once the afternoon has begun. The rule is in the comment above readWhen().
        const weekday = get("weekday") ?? 0;
        const iso = weekday === 0 ? 7 : weekday;
        if (/\bnext\b/i.test(body)) piece.date = { cands: [inWeek(now.day, iso, 1)] };
        else if (/\blast\b/i.test(body)) piece.date = { cands: [inWeek(now.day, iso, -1)] };
        else {
          const ahead = (iso - isoWeekday(now.day) + 7) % 7;
          const bare = !/\b(?:this|coming)\b/i.test(body);
          piece.date = {
            cands: [addDays(now.day, ahead)],
            ...(bare && ahead === 0 ? { sameDay: true } : {}),
          };
        }
      } else {
        piece.date = { cands: [day] };
        // A month named beside a day number: fixed. chrono-node is as certain of "tomorrow".
        const yearWord = /\b(?:next|last|this)\s+year\b/i.test(
          original.slice(Math.max(0, start - 12), end + 12),
        );
        const dayAndMonth = MONTH_NAME.test(body) && /\d/.test(body.replace(/\d{1,2}:\d{2}/g, ""));
        // It would be this year's day, whatever the year word says ("24 Oct next year" in March
        // read as this October), and a weekday beside it went unchecked: no day is read at all.
        if (yearWord && dayAndMonth) {
          pieces.push({ ...invalidPiece({ start, end }), disagree: true });
          lastEnd = end;
          continue;
        }
        if (dayAndMonth) {
          piece.date.fixed = r.start.isCertain("year") ? "year" : "day";
          // "Fri 23 Oct" when the 23rd is a Thursday: the words disagree, so no day is read.
          const named = WEEKDAY_NAME.exec(body)?.[1];
          if (named) {
            const iso = DAY_NAMES.indexOf(named.slice(0, 3).toLowerCase()) + 1;
            if (iso !== isoWeekday(day)) {
              pieces.push({ ...invalidPiece({ start, end }), disagree: true });
              lastEnd = end;
              continue;
            }
          }
        }
      }
      // "Tomorrow morning", "Friday night": the part of the day, for a time beside it.
      const dayPart = /\b(morning|afternoon|evening|tonight|night)\b/i.exec(body)?.[1];
      if (!hasHour && dayPart) piece.part = PART_ENGLISH[dayPart.toLowerCase()] as Part;
    }
    if (hasHour) {
      const h = get("hour") ?? 0;
      const minute = get("minute") ?? 0;
      let part: Part | undefined;
      const trailing = /^\s+(?:in\s+the\s+)?(morning|afternoon|evening|night)\b/i.exec(
        original.slice(end),
      );
      const word =
        /\b(morning|afternoon|evening|tonight|night)\b/i.exec(body)?.[1] ?? trailing?.[1];
      if (trailing) end += trailing[0].length;
      if (word) part = PART_ENGLISH[word.toLowerCase()];
      const meridiem = r.start.isCertain("meridiem");
      const twentyFour = /(?<!\d)0\d:\d\d/.test(body);
      const colon = /(?<!\d)\d{1,2}:\d\d/.test(body);
      let noon = /\b(?:noon|midday)\b/i.test(body);
      let hour = h;
      // "12 noon", "12 midday" and "12 midnight": the word settles which 12 it is.
      const spoken = /^\s*(noon|midday|midnight)\b/i.exec(original.slice(end));
      if (spoken && h === 12 && minute === 0 && !meridiem && !part) {
        end += spoken[0].length;
        noon = true;
        hour = spoken[1]?.toLowerCase() === "midnight" ? 0 : 12;
      }
      piece.time = {
        h: hour,
        m: minute,
        ...(part ? { part } : {}),
        ...(meridiem || twentyFour || noon ? { fixed: true } : colon ? { colon: true } : {}),
      };
    }
    piece.end = end;
    // "In 900000 hours": a duration more than about 100 years ahead is not read.
    const [first] = piece.date?.cands ?? [];
    if (first && /^\s*in\s/i.test(body) && !(utcDay(first) - utcDay(now.day) <= MAX_DAYS * DAY)) {
      pieces.push(invalidPiece(piece));
    } else pieces.push(piece);
    lastEnd = end;
  }
  return pieces;
}

// ---- joining and resolving ----

/** Words allowed between a date and a time that are read as one: "Friday at 9", "周四，上午九点". */
const JOIN = /^[\s,，、:：-]*(?:(?:at|on|@|的)\s*)?$/i;

/** A full stop, an ellipsis, !, ?, their Chinese forms, or a line break. */
const SENTENCE_END = /[.…!?。！？\n\r]/;
/**
 * Abbreviations whose full stop does not end a sentence: "see Dr. Smith at 9am". "etc." is left
 * out, since it so often ends one.
 */
const ABBREVIATION = /\b(?:dr|mrs?|ms|mx|prof|st|jr|sr|vs|e\.g|i\.e)\./gi;

/** The words that make the next clock time the reminder's own. */
const REMIND_CUE = /\bremind(?:er)?(?:\s+me)?\s*$/i;

function choosePiece(pieces: Piece[], text: string): Piece | null {
  // A date with its own clock time, then "remind me at 18:00" ("Expires Oct 29 7:26 PM, remind me at
  // 18:00"): the reminder's time is the one asked for; the first clock time is part of what the
  // note says. The date is kept.
  if (pieces.length === 2) {
    const [a, b] = pieces as [Piece, Piece];
    if (
      a.date &&
      a.time &&
      b.time &&
      !b.date &&
      b.start >= a.end &&
      REMIND_CUE.test(text.slice(0, b.start))
    ) {
      const part = b.part ?? a.part;
      return {
        start: a.start,
        end: a.end,
        date: a.date,
        time: b.time,
        timeAt: { start: b.start, end: b.end },
        ...(part ? { part } : {}),
      };
    }
  }
  for (let i = 0; i < pieces.length - 1; i++) {
    const a = pieces[i] as Piece;
    const b = pieces[i + 1] as Piece;
    const complete =
      (a.date && b.time && !a.time && !b.date) || (a.time && b.date && !a.date && !b.time);
    if (complete && JOIN.test(text.slice(a.end, b.start))) {
      const date = a.date ?? b.date;
      const time = a.time ?? b.time;
      const part = a.part ?? b.part;
      return {
        start: a.start,
        end: b.end,
        ...(date ? { date } : {}),
        ...(time ? { time } : {}),
        ...(part ? { part } : {}),
      };
    }
  }
  // One date and one time, apart from each other ("Friday, call Bob at 9am"): read them together.
  // `matched` covers only the date, and the time keeps its own place.
  const dates = pieces.filter((p) => p.date && !p.time);
  const times = pieces.filter((p) => p.time && !p.date);
  const [d] = dates;
  const [t] = times;
  // Only when nothing between them ends a sentence: "Tomorrow, call Bob. At 9am call Alice." is two
  // instructions, so the date and the time stay apart and the first piece is read.
  const between = d && t ? text.slice(Math.min(d.end, t.end), Math.max(d.start, t.start)) : "";
  const plain = between.replace(ABBREVIATION, "");
  if (
    d &&
    t &&
    dates.length === 1 &&
    times.length === 1 &&
    pieces.length === 2 &&
    !SENTENCE_END.test(plain)
  ) {
    const part = d.part ?? t.part;
    return {
      start: d.start,
      end: d.end,
      date: d.date as DateSpec,
      time: t.time as TimeSpec,
      timeAt: { start: t.start, end: t.end },
      ...(part ? { part } : {}),
    };
  }
  // A date that does not exist is only the answer when nothing else was found.
  const real = pieces.filter((p) => !p.invalid);
  return real.find((p) => p.date) ?? real[0] ?? pieces[0] ?? null;
}

export function readWhen(text: string, o: ReadWhenOptions): When | AmbiguousWhen | null {
  text = withoutRepeat(text);
  const r = readWhenPlaced(text, o);
  if (!r) return null;
  const plain = ({ at, timeAt, named, days, fixed, ...w }: PlacedWhen): When => w;
  return "ambiguous" in r ? { ambiguous: true, choices: r.choices.map(plain) } : plain(r);
}

/** As `readWhen`, with where in the text each reading was found, and how many days it names. */
export function readWhenPlaced(
  text: string,
  o: ReadWhenOptions,
): PlacedWhen | { ambiguous: true; choices: PlacedWhen[] } | null {
  text = withoutRepeat(text);
  const now = wallClock(o.now, o.timeZone);
  const today = now.day;
  const pieces = findPieces(text, o);
  if (pieces.some((p) => p.disagree)) return null;
  const piece = choosePiece(pieces, text);
  if (!piece) return null;
  const days = pieces.filter((p) => p.date && !p.invalid).length;

  const matched = text.slice(piece.start, piece.end);
  const matchedTime = piece.timeAt && text.slice(piece.timeAt.start, piece.timeAt.end);
  const time = piece.time
    ? {
        ...piece.time,
        ...(piece.time.part === undefined && piece.part ? { part: piece.part } : {}),
      }
    : undefined;
  const times = time ? expandTime(time) : undefined;
  if (time && times?.length === 0) return null;

  // Still to come today: some real instant of that wall-clock time is ahead of now. This keeps the
  // second 01:30 of a day when the clocks go back. A time that never happens uses the wall clock.
  const isFuture = (t: Hm) => {
    if (t.plusDay === true) return true;
    const real = realInstants(today, t, o.timeZone);
    if (real.length > 0) return real.some((ms) => ms > o.now.getTime());
    return t.h * 3600 + t.m * 60 > now.seconds;
  };
  const readings: Array<{ day: Ymd; at?: Hm }> = [];

  if (!piece.date) {
    if (!times) return null;
    // A time with no date is today if it is still to come, otherwise tomorrow.
    const coming = times.filter(isFuture);
    const [pool, day] = coming.length > 0 ? [coming, today] : [times, addDays(today, 1)];
    for (const at of pool) readings.push({ day: at.plusDay ? addDays(day, 1) : day, at });
  } else {
    let cands = piece.date.cands;
    if (piece.date.sameDay && times?.every((t) => !isFuture(t))) {
      cands = [addDays(today, 7)];
    } else if (piece.date.sameDay) {
      cands = [today, addDays(today, 7)];
    }
    for (const day of cands) {
      if (!times) {
        readings.push({ day });
        continue;
      }
      const coming = sameYmd(day, today) ? times.filter(isFuture) : times;
      for (const at of coming.length > 0 ? coming : times) {
        readings.push({ day: at.plusDay ? addDays(day, 1) : day, at });
      }
    }
  }

  const seen = new Set<string>();
  const choices: PlacedWhen[] = [];
  for (const { day, at } of readings) {
    if (!valid(day.y, day.m, day.d)) continue;
    const key = `${dateText(day)} ${at ? timeText(at) : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const change = at ? clockChange(day, at, o.timeZone) : undefined;
    choices.push({
      date: dateText(day),
      ...(at ? { time: timeText(at) } : {}),
      matched,
      ...(matchedTime ? { matchedTime } : {}),
      ...(change ? { clockChange: change } : {}),
      at: { start: piece.start, end: piece.end },
      ...(piece.timeAt ? { timeAt: { ...piece.timeAt } } : {}),
      named: !!piece.date,
      days,
      ...(piece.date?.fixed ? { fixed: piece.date.fixed } : {}),
    });
  }
  // A fixed date with a weekday beside it that is not that day's ("Fri 2026-10-24", "Fri 29 Feb"):
  // the words disagree, so nothing is read, whichever reader found the date.
  if (piece.date?.fixed) {
    const named = weekdayBeside(text, piece.start, piece.end);
    if (
      named !== undefined &&
      choices.some((c) => {
        const [y, m, d] = c.date.split("-").map(Number) as [number, number, number];
        return isoWeekday({ y, m, d }) !== named;
      })
    )
      return null;
  }
  choices.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
  if (choices.length === 0) return null;
  const [only] = choices;
  return choices.length === 1 && only ? only : { ambiguous: true, choices };
}
