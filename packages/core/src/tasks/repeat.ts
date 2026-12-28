import { dueAt } from "./clock.ts";

type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
type Month = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
type MonthDay =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23
  | 24
  | 25
  | 26
  | 27
  | 28
  | 29
  | 30
  | 31;

export type Rule = (
  | { kind: "days"; every: number }
  | { kind: "weeks"; every: number; weekday: Weekday }
  | { kind: "weekdays"; weekdays: Weekday[] }
  | { kind: "month-weekday"; nth: 1 | 2 | 3 | 4 | 5 | "last"; weekday: Weekday }
  | { kind: "month-day"; day: MonthDay; every?: number }
  | { kind: "month-last" }
  | { kind: "year-day"; month: Month; day: MonthDay; every?: number }
) & {
  /** Inclusive final calendar date, written as YYYY-MM-DD in the suffix. */
  until?: string;
};

/**
 * A notice before each occurrence, kept as a length in the suffix after the rule's last ", "
 * (docs/reminders-review-plan.md, A4): "20 days before", "2 hours before", "the day before at
 * 18:00"; 提前20天, 提前2小时, 前一天18:00. Worked out each time the line is read, never written as a
 * bracket, so ticking, Skip and a move need nothing recomputed.
 */
export type Notice = { days: number } | { hours: number } | { dayBefore: string };

export type Repeat = {
  rule: Rule;
  /** The notice before each occurrence, when the suffix has one. */
  notice?: Notice;
  id: string;
  scheduled: string;
  /** UTF-16 offsets, end exclusive, including the marker but not its preceding space. */
  at: { start: number; end: number };
};

type Lang = "en" | "zh";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ZH_WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = 86_400_000;
const LAST_DAY = Date.parse("9999-12-31T00:00:00Z") / DAY;
const FIRST_DAY = Date.parse("0001-01-01T00:00:00Z") / DAY;

/** UTC is used only as a calendar counter, never as the task's time zone. */
export function dayNumber(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000")) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== day) return null;
  return t / DAY;
}

function dateOf(day: number): string | null {
  return day >= FIRST_DAY && day <= LAST_DAY
    ? new Date(day * DAY).toISOString().slice(0, 10)
    : null;
}

function within(n: number, max: number, min = 1): boolean {
  return Number.isInteger(n) && n >= min && n <= max;
}

function validRule(rule: Rule): boolean {
  if (rule.until !== undefined && dayNumber(rule.until) === null) return false;
  switch (rule.kind) {
    case "days":
      return within(rule.every, 999);
    case "weeks":
      return within(rule.every, 999) && within(rule.weekday, 6, 0);
    case "weekdays":
      return (
        rule.weekdays.length > 1 &&
        rule.weekdays.length <= 7 &&
        new Set(rule.weekdays).size === rule.weekdays.length &&
        rule.weekdays.every((d) => within(d, 6, 0))
      );
    case "month-weekday":
      return (rule.nth === "last" || within(rule.nth, 5)) && within(rule.weekday, 6, 0);
    case "month-day":
      return within(rule.day, 31) && within(rule.every ?? 1, 999);
    case "month-last":
      return true;
    case "year-day":
      // Validate against a leap year: 29 February is a rule even when this year lacks it.
      return (
        within(rule.month, 12) &&
        within(rule.day, monthLength(2000, rule.month)) &&
        within(rule.every ?? 1, 999)
      );
    default:
      return false;
  }
}

function ordinal(day: number): string {
  const ending =
    day >= 11 && day <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th");
  return `${day}${ending}`;
}

function readRule(words: string, scheduledDay: number): Rule | null {
  const end = /(?: until |直到)(\d{4}-\d{2}-\d{2})$/.exec(words);
  if (end) {
    const rule = readRule(words.slice(0, end.index), scheduledDay);
    return rule && !rule.until && dayNumber(end[1] as string) !== null
      ? { ...rule, until: end[1] as string }
      : null;
  }
  if (words === "every weekday" || words === "每个工作日")
    return { kind: "weekdays", weekdays: [1, 2, 3, 4, 5] };
  if (words === "every weekend" || words === "每周末")
    return { kind: "weekdays", weekdays: [0, 6] };
  const enDays = words.startsWith("every ") ? words.slice(6).split(" and ") : [];
  const zhDays = words.startsWith("每周") ? words.slice(2).split("和周") : [];
  if (enDays.length > 1 && enDays.every((d) => WEEKDAYS.includes(d))) {
    const rule: Rule = {
      kind: "weekdays",
      weekdays: enDays.map((d) => WEEKDAYS.indexOf(d) as Weekday),
    };
    return validRule(rule) ? rule : null;
  }
  if (zhDays.length > 1 && zhDays.every((d) => ZH_WEEKDAYS.includes(d))) {
    const rule: Rule = {
      kind: "weekdays",
      weekdays: zhDays.map((d) => ZH_WEEKDAYS.indexOf(d) as Weekday),
    };
    return validRule(rule) ? rule : null;
  }
  const nth =
    /^(?:the (first|second|third|fourth|fifth|last) (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) of every month|每月(第[一二三四五]个|最后一个)周([日一二三四五六]))$/.exec(
      words,
    );
  if (nth)
    return {
      kind: "month-weekday",
      nth:
        nth[1] === "last" || nth[3] === "最后一个"
          ? "last"
          : ((nth[1]
              ? ["first", "second", "third", "fourth", "fifth"].indexOf(nth[1]) + 1
              : "一二三四五".indexOf(nth[3]?.[1] as string) + 1) as 1 | 2 | 3 | 4 | 5),
      weekday: (nth[2]
        ? WEEKDAYS.indexOf(nth[2])
        : ZH_WEEKDAYS.indexOf(nth[4] as string)) as Weekday,
    };
  const interval =
    /^(?:every ([1-9]\d{0,2}) (months|years) on (.+)|每([1-9]\d{0,2})(个月|年)(.+))$/.exec(words);
  if (interval) {
    const monthly = interval[2] === "months" || interval[5] === "个月";
    const base = interval[1]
      ? `every ${monthly ? "month" : "year"} on ${interval[3]}`
      : `每${monthly ? "月" : "年"}${interval[6]}`;
    const rule = readRule(base, scheduledDay);
    const every = Number(interval[1] ?? interval[4]);
    return rule && (rule.kind === "month-day" || rule.kind === "year-day")
      ? { ...rule, ...(every === 1 ? {} : { every }) }
      : null;
  }
  if (words === "每天" || words === "every day") return { kind: "days", every: 1 };
  if (words === "every week") {
    return {
      kind: "weeks",
      every: 1,
      weekday: new Date(scheduledDay * DAY).getUTCDay() as Weekday,
    };
  }
  if (words === "每月最后一天" || words === "every month on the last day")
    return { kind: "month-last" };

  let m = /^every ([1-9]\d{0,2}) (day|days)$/.exec(words);
  if (m && (m[2] === "days" || m[1] === "1")) return { kind: "days", every: Number(m[1]) };
  m = /^每([1-9]\d{0,2})天$/.exec(words);
  if (m) return { kind: "days", every: Number(m[1]) };

  const namedDay = WEEKDAYS.indexOf(words.slice("every ".length));
  if (words.startsWith("every ") && namedDay !== -1) {
    return { kind: "weeks", every: 1, weekday: namedDay as Weekday };
  }
  m =
    /^every(?: ([1-9]\d{0,2}))? (week|weeks) on (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)$/.exec(
      words,
    );
  if (m) {
    const every = Number(m[1] ?? 1);
    if ((m[1] === undefined && m[2] !== "week") || (every !== 1 && m[2] !== "weeks")) return null;
    return { kind: "weeks", every, weekday: WEEKDAYS.indexOf(m[3] as string) as Weekday };
  }
  m = /^每(?:(两|[1-9]\d{0,2})周)?周([日天一二三四五六])$/.exec(words);
  if (m) {
    return {
      kind: "weeks",
      every: m[1] === "两" ? 2 : Number(m[1] ?? 1),
      weekday: (m[2] === "天" ? 0 : ZH_WEEKDAYS.indexOf(m[2] as string)) as Weekday,
    };
  }
  m = /^every month on the ([1-9]\d?)(st|nd|rd|th)$/.exec(words);
  if (m && within(Number(m[1]), 31) && `${m[1]}${m[2]}` === ordinal(Number(m[1]))) {
    return { kind: "month-day", day: Number(m[1]) as MonthDay };
  }
  m = /^每月([1-9]\d?)日$/.exec(words);
  if (m && within(Number(m[1]), 31)) return { kind: "month-day", day: Number(m[1]) as MonthDay };
  m = /^every year on ([1-9]\d?) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/.exec(words);
  if (m) {
    const rule: Rule = {
      kind: "year-day",
      month: (MONTHS.indexOf(m[2] as string) + 1) as Month,
      day: Number(m[1]) as MonthDay,
    };
    return validRule(rule) ? rule : null;
  }
  m = /^每年([1-9]\d?)月([1-9]\d?)日$/.exec(words);
  if (m) {
    const rule: Rule = {
      kind: "year-day",
      month: Number(m[1]) as Month,
      day: Number(m[2]) as MonthDay,
    };
    return validRule(rule) ? rule : null;
  }
  return null;
}

/** A notice's written words, in either language; null when they are not one of the forms. */
function readNotice(words: string): Notice | null {
  let m = /^([1-9]\d{0,2}) (day|days|hour|hours) before$/.exec(words);
  if (m) {
    const n = Number(m[1]);
    // "1 day before", "2 days before": the plural follows the number, as Pompom writes it.
    if ((n === 1) !== !m[2]?.endsWith("s")) return null;
    return m[2]?.startsWith("day") ? { days: n } : { hours: n };
  }
  m = /^提前([1-9]\d{0,2})(天|小时)$/.exec(words);
  if (m) return m[2] === "天" ? { days: Number(m[1]) } : { hours: Number(m[1]) };
  m = /^(?:the day before at |前一天)([01]\d|2[0-3]):([0-5]\d)$/.exec(words);
  if (m) return { dayBefore: `${m[1]}:${m[2]}` };
  return null;
}

/** A notice in the suffix's words, in the rule's language. */
export function describeNotice(notice: Notice, lang: Lang): string {
  if ("dayBefore" in notice)
    return lang === "zh" ? `前一天${notice.dayBefore}` : `the day before at ${notice.dayBefore}`;
  if ("days" in notice)
    return lang === "zh"
      ? `提前${notice.days}天`
      : `${notice.days} ${notice.days === 1 ? "day" : "days"} before`;
  return lang === "zh"
    ? `提前${notice.hours}小时`
    : `${notice.hours} ${notice.hours === 1 ? "hour" : "hours"} before`;
}

/** The shortest time between two occurrences, in days: a notice must be shorter. */
function periodDays(rule: Rule): number {
  switch (rule.kind) {
    case "days":
      return rule.every;
    case "weeks":
      return rule.every * 7;
    case "weekdays": {
      const days = [...rule.weekdays].sort((a, b) => a - b);
      return Math.min(
        ...days.map((d, i) => ((days[(i + 1) % days.length] as number) - d + 7) % 7 || 7),
      );
    }
    case "month-weekday":
      return 28;
    case "month-day":
      return 28 * (rule.every ?? 1);
    case "month-last":
      // February's 28 days: the 31st and the last day land at most 28 days apart.
      return 28;
    case "year-day":
      return 365 * (rule.every ?? 1);
  }
}

/**
 * Why a notice cannot go with a rule, or null when it can: a length as long as the repeat's period
 * or longer, or hours on a task with no time of its own (A4).
 */
export function noticeRefusal(rule: Rule, notice: Notice, taskTime?: string): string | null {
  const days = "days" in notice ? notice.days : "hours" in notice ? notice.hours / 24 : 1;
  // The suffix writes at most three digits, so a longer notice could not be read back (Codex's
  // review, 6 November 2026).
  if (("days" in notice && notice.days > 999) || ("hours" in notice && notice.hours > 999))
    return "A notice must be shorter than the time between repeats.";
  if (days >= periodDays(rule)) return "A notice must be shorter than the time between repeats.";
  if ("hours" in notice && !taskTime) return "Give the task a time for a notice in hours.";
  return null;
}

/**
 * When the notice before an occurrence on `day` rings, on the wall clock: days before at the
 * task's own time (09:00 for a task with none), hours before its time, or the day before at the
 * time it names. Null when it cannot go with the rule or the task (`noticeRefusal`).
 */
export function noticeMoment(
  rule: Rule,
  notice: Notice,
  day: string,
  taskTime?: string,
): { day: string; time: string } | null {
  const n = dayNumber(day);
  if (n === null || noticeRefusal(rule, notice, taskTime)) return null;
  if ("dayBefore" in notice) {
    const d = dateOf(n - 1);
    return d ? { day: d, time: notice.dayBefore } : null;
  }
  if ("days" in notice) {
    const d = dateOf(n - notice.days);
    return d ? { day: d, time: taskTime ?? "09:00" } : null;
  }
  const [h, m] = (taskTime as string).split(":").map(Number) as [number, number];
  // Counted on the wall clock, as the task's own time is: a clock change never moves it by an hour.
  const minutes = n * 1440 + h * 60 + m - notice.hours * 60;
  const d = dateOf(Math.floor(minutes / 1440));
  const left = ((minutes % 1440) + 1440) % 1440;
  return d
    ? {
        day: d,
        time: `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`,
      }
    : null;
}

/** The words of a marker: its rule, and a notice after its ", " (or "，"); no rule's own words have either. */
function readWords(words: string, day: number): { rule: Rule; notice?: Notice } | null {
  const cut = /, |，/.exec(words);
  const rule = readRule(cut ? words.slice(0, cut.index) : words, day);
  if (!rule) return null;
  const notice = cut ? readNotice(words.slice(cut.index + cut[0].length)) : undefined;
  if (notice === null) return null;
  return { rule, ...(notice ? { notice } : {}) };
}

/** Read an exact live suffix at the line's end. A caller must first set aside any notice or anchor. */
export function readRepeat(line: string): Repeat | null {
  if (/[\r\n]/.test(line)) return null;
  const m = /(?:^| )(🔁 ([^·\r\n]+) · ([a-z0-9]{6}) · (\d{4}-\d{2}-\d{2}))$/.exec(line);
  if (!m) return null;
  const scheduled = m[4] as string;
  const day = dayNumber(scheduled);
  if (day === null) return null;
  const read = readWords(m[2] as string, day);
  if (!read) return null;
  const { rule, notice } = read;
  return {
    rule,
    ...(notice ? { notice } : {}),
    id: m[3] as string,
    scheduled,
    at: { start: line.length - (m[1] as string).length, end: line.length },
  };
}

/** Canonical words, including the identity. Invalid arguments are programmer errors. */
export function writeRepeat(
  rule: Rule,
  id: string,
  scheduled: string,
  lang: Lang,
  notice?: Notice,
): string {
  if (!/^[a-z0-9]{6}$/.test(id) || dayNumber(scheduled) === null)
    throw new RangeError("Invalid repeat identity or scheduled date");
  const after = notice ? `${lang === "zh" ? "，" : ", "}${describeNotice(notice, lang)}` : "";
  return `🔁 ${suffixWords(rule, lang)}${after} · ${id} · ${scheduled}`;
}

export function removeRepeat(line: string): string {
  const repeat = readRepeat(line);
  return repeat ? line.slice(0, Math.max(0, repeat.at.start - 1)) : line;
}

/**
 * A notice bracket and a block anchor at the end. Never begun inside a run of spaces: a long run
 * before other words was read again from each of them.
 */
const TAIL =
  /(?<!\s)(?:\s+\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\))?(?:\s+\^[A-Za-z0-9-]+)?\s*$/;

/** Hide a live suffix from word readers. Spaces keep every remaining UTF-16 offset intact.
 * A notice and a block anchor may follow the suffix; neither is part of the rule.
 */
export function withoutRepeat(text: string): string {
  if (!text.includes("🔁")) return text;
  const tail = TAIL.exec(text);
  const end = tail?.index ?? text.length;
  const repeat = readRepeat(text.slice(0, end));
  return repeat
    ? text.slice(0, repeat.at.start) + " ".repeat(repeat.at.end - repeat.at.start) + text.slice(end)
    : text;
}

/**
 * Words as shown anywhere but the note itself (the Do card, a notification, the terminal): the live
 * suffix taken out, rule, series id and date, so "· k7q2xd · 2026-11-02" is never shown; a notice
 * bracket and a block anchor after it stay, one space before them.
 */
export function stripRepeat(text: string): string {
  if (!text.includes("🔁")) return text;
  const tail = TAIL.exec(text);
  const end = tail?.index ?? text.length;
  const repeat = readRepeat(text.slice(0, end));
  if (!repeat) return text;
  const rest = text.slice(end).trim();
  return `${text.slice(0, repeat.at.start).trimEnd()}${rest ? ` ${rest}` : ""}`;
}

/**
 * Outside text (a clipped page, an imported note) with its repeat markers made plain words: the
 * series id and scheduled date after a `🔁` rule come out, so a crafted `· k7q2xd · 2026-11-02` is
 * only an offer, never a live repeat (docs/recurring-tasks-plan.md, section 2; rule 9).
 */
export function defuseRepeats(text: string): string {
  if (!text.includes("🔁")) return text;
  // One pass, in step with the text's length: a connected app may send a long note, and a pattern
  // that stepped over the same spaces again and again held the whole app (18 December 2026). After
  // a `🔁` and the words of a rule, each identity goes while what is left before it still reads as
  // one, so taking one out never leaves another that is live (`· a · date · b · date`). Anything
  // else after a `🔁` is someone's own words, kept as they are (`🔁 stock · abc123 · 2026-11-02`).
  const MARKS = /🔁(?=[^\S\r\n])|[·\r\n]/gu;
  const PAIR = /·[^\S\r\n]*[a-z0-9]{6}[^\S\r\n]*·[^\S\r\n]*(\d{4}-\d{2}-\d{2})/y;
  let out = "";
  let from = 0;
  /** The words since the marker, without the identities taken out; null with no marker before. */
  let words: string | null = null;
  let since = 0;
  for (let m = MARKS.exec(text); m; m = MARKS.exec(text)) {
    if (m[0] === "🔁") {
      words = "";
      since = MARKS.lastIndex;
      continue;
    }
    // No rule is this long: never read again and again for each `·` of a long line.
    if (m[0] !== "·" || words === null || words.length + m.index - since > 300) {
      words = null;
      continue;
    }
    words += text.slice(since, m.index);
    PAIR.lastIndex = m.index;
    const day = dayNumber(PAIR.exec(text)?.[1] ?? "");
    // Read as the page shows it: the marks of bold, code and links are no part of a rule's words.
    const plain = words
      .replace(/[*_~`[\]\\]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (day === null || !readWords(plain, day)) {
      words = null;
      continue;
    }
    let end = m.index;
    while (end > from && /[^\S\r\n]/.test(text[end - 1] as string)) end--;
    out += text.slice(from, end);
    from = PAIR.lastIndex;
    since = from;
    MARKS.lastIndex = from;
  }
  return out + text.slice(from);
}

/**
 * Where a task line's words end and its tail begins: a live repeat suffix, an earlier-notice
 * bracket and a block anchor, in that order, stay last. A day link added to a line goes here.
 */
export function tailStart(line: string): number {
  const t = /(?:\s+\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\))?(?:\s+\^[A-Za-z0-9-]+)?\s*$/.exec(
    line,
  );
  let end = t?.index ?? line.length;
  const repeat = readRepeat(line.slice(0, end));
  if (repeat) end = repeat.at.start;
  while (end > 0 && /\s/.test(line[end - 1] as string)) end--;
  return end;
}

function monthLength(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * The next occurrence, strictly after both dates. Dates range from 0001-01-01 to 9999-12-31;
 * invalid input or an exhausted calendar returns null. A mismatching weekly start first moves
 * to the next named weekday; subsequent dates count N weeks from that aligned date.
 */
function nextUnbounded(rule: Rule, scheduled: string, opts?: { after?: string }): string | null {
  if (!validRule(rule)) return null;
  const start = dayNumber(scheduled);
  const after = opts?.after === undefined ? start : dayNumber(opts.after);
  if (start === null || after === null) return null;
  const threshold = Math.max(start, after);

  if (rule.kind === "days" || rule.kind === "weeks") {
    const period = rule.every * (rule.kind === "weeks" ? 7 : 1);
    const weekday = new Date(start * DAY).getUTCDay();
    const align = rule.kind === "weeks" ? (rule.weekday - weekday + 7) % 7 : 0;
    const first = start + (align || period);
    const steps = Math.max(0, Math.floor((threshold - first) / period) + 1);
    return dateOf(first + steps * period);
  }

  const limit = dateOf(threshold) as string;
  if (rule.kind === "weekdays") {
    for (let offset = 1; offset <= 7; offset++) {
      const candidate = dateOf(threshold + offset);
      if (candidate && fitsRule(rule, candidate)) return candidate;
    }
    return null;
  }
  if (rule.kind === "year-day") {
    const every = rule.every ?? 1;
    const origin = Number(scheduled.slice(0, 4));
    const thresholdYear = Number(limit.slice(0, 4));
    let year = origin + Math.max(1, Math.floor((thresholdYear - origin) / every)) * every;
    for (; year <= 9999; year += every) {
      const day = Math.min(rule.day, monthLength(year, rule.month));
      const candidate = calendarDate(year, rule.month, day);
      if (candidate > limit) return candidate;
    }
    return null;
  }
  const every = rule.kind === "month-day" ? (rule.every ?? 1) : 1;
  const origin = Number(scheduled.slice(0, 4)) * 12 + Number(scheduled.slice(5, 7)) - 1;
  const thresholdMonth = Number(limit.slice(0, 4)) * 12 + Number(limit.slice(5, 7)) - 1;
  let monthIndex = origin + Math.max(1, Math.floor((thresholdMonth - origin) / every)) * every;
  for (; monthIndex < 10_000 * 12; monthIndex += every) {
    const year = Math.floor(monthIndex / 12);
    const month = (monthIndex % 12) + 1;
    const last = monthLength(year, month);
    const day =
      rule.kind === "month-last"
        ? last
        : rule.kind === "month-weekday"
          ? weekdayInMonth(year, month, rule)
          : Math.min(rule.day, last);
    if (day > last) continue;
    const candidate = calendarDate(year, month, day);
    if (candidate > limit) return candidate;
  }
  return null;
}

function calendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function weekdayInMonth(
  year: number,
  month: number,
  rule: Extract<Rule, { kind: "month-weekday" }>,
): number {
  const last = monthLength(year, month);
  const anchor = rule.nth === "last" ? last : 1;
  const weekday = new Date(`${calendarDate(year, month, anchor)}T00:00:00Z`).getUTCDay();
  return rule.nth === "last"
    ? last - ((weekday - rule.weekday + 7) % 7)
    : 1 + ((rule.weekday - weekday + 7) % 7) + (rule.nth - 1) * 7;
}

/** Calendar membership; an interval's origin is its first accepted date. */
export function fitsRule(rule: Rule, day: string): boolean {
  if (!validRule(rule) || dayNumber(day) === null) return false;
  const date = new Date(`${day}T00:00:00Z`);
  const month = date.getUTCMonth() + 1;
  const last = monthLength(date.getUTCFullYear(), month);
  switch (rule.kind) {
    case "days":
      return true;
    case "weeks":
      return date.getUTCDay() === rule.weekday;
    case "weekdays":
      return rule.weekdays.includes(date.getUTCDay() as Weekday);
    case "month-day":
      return date.getUTCDate() === Math.min(rule.day, last);
    case "month-last":
      return date.getUTCDate() === last;
    case "month-weekday":
      return date.getUTCDate() === weekdayInMonth(date.getUTCFullYear(), month, rule);
    case "year-day":
      return month === rule.month && date.getUTCDate() === Math.min(rule.day, last);
  }
}

/** The next date, with an inclusive series end applied to every caller. */
export function nextScheduled(
  rule: Rule,
  scheduled: string,
  opts?: { after?: string },
): string | null {
  const next = nextUnbounded(rule, scheduled, opts);
  return next && (!rule.until || next <= rule.until) ? next : null;
}

/** Occurrences strictly between the two endpoints, for naming the dates passed over. */
export function skippedBetween(rule: Rule, scheduled: string, next: string): string[] {
  if (dayNumber(next) === null || next <= scheduled) return [];
  const skipped: string[] = [];
  let date = nextScheduled(rule, scheduled);
  while (date !== null && date < next) {
    skipped.push(date);
    date = nextScheduled(rule, date);
  }
  return skipped;
}

/** The rule as the suffix writes it: the end as YYYY-MM-DD, so the file reads back exactly. */
function suffixWords(rule: Rule, lang: Lang): string {
  if (!rule.until) return describeLong(rule, lang);
  const { until, ...base } = rule;
  return `${describeLong(base, lang)}${lang === "zh" ? "直到" : " until "}${until}`;
}

/** The end as a reader says it: "31 Mar 2027", "2027年3月31日". */
export function untilWords(until: string, lang: Lang): string {
  const [y, m, d] = until.split("-").map(Number) as [number, number, number];
  return lang === "zh" ? `${y}年${m}月${d}日` : `${d} ${MONTHS[m - 1]} ${y}`;
}

export function describeLong(rule: Rule, lang: Lang): string {
  if (!validRule(rule)) throw new RangeError("Invalid repeat rule");
  if (rule.until) {
    const { until, ...base } = rule;
    return `${describeLong(base, lang)}${lang === "zh" ? "，直到" : " until "}${untilWords(until, lang)}`;
  }
  switch (rule.kind) {
    case "weekdays": {
      const days = [...rule.weekdays].sort((a, b) => a - b);
      if (days.join() === "1,2,3,4,5") return lang === "zh" ? "每个工作日" : "every weekday";
      if (days.join() === "0,6") return lang === "zh" ? "每周末" : "every weekend";
      return lang === "zh"
        ? `每周${days.map((d) => ZH_WEEKDAYS[d]).join("和周")}`
        : `every ${days.map((d) => WEEKDAYS[d]).join(" and ")}`;
    }
    case "month-weekday": {
      const nth =
        rule.nth === "last"
          ? "last"
          : ["first", "second", "third", "fourth", "fifth"][rule.nth - 1];
      return lang === "zh"
        ? `每月${rule.nth === "last" ? "最后一个" : `第${"一二三四五"[rule.nth - 1]}个`}周${ZH_WEEKDAYS[rule.weekday]}`
        : `the ${nth} ${WEEKDAYS[rule.weekday]} of every month`;
    }
    case "days":
      return lang === "zh"
        ? rule.every === 1
          ? "每天"
          : `每${rule.every}天`
        : rule.every === 1
          ? "every day"
          : `every ${rule.every} days`;
    case "weeks":
      return lang === "zh"
        ? rule.every === 1
          ? `每周${ZH_WEEKDAYS[rule.weekday]}`
          : `每${rule.every === 2 ? "两" : rule.every}周周${ZH_WEEKDAYS[rule.weekday]}`
        : rule.every === 1
          ? `every ${WEEKDAYS[rule.weekday]}`
          : `every ${rule.every} weeks on ${WEEKDAYS[rule.weekday]}`;
    case "month-day":
      return lang === "zh"
        ? `每${(rule.every ?? 1) === 1 ? "月" : `${rule.every}个月`}${rule.day}日`
        : `every ${(rule.every ?? 1) === 1 ? "month" : `${rule.every} months`} on the ${ordinal(rule.day)}`;
    case "month-last":
      return lang === "zh" ? "每月最后一天" : "every month on the last day";
    case "year-day":
      return lang === "zh"
        ? `每${(rule.every ?? 1) === 1 ? "年" : `${rule.every}年`}${rule.month}月${rule.day}日`
        : `every ${(rule.every ?? 1) === 1 ? "year" : `${rule.every} years`} on ${rule.day} ${MONTHS[rule.month - 1]}`;
  }
}

export function describeRepeat(rule: Rule, lang: Lang): string {
  if (rule.until) {
    // The chip keeps the rule's own short form and names the last day as a reader says it.
    const { until, ...base } = rule;
    return lang === "zh"
      ? `${describeRepeat(base, lang)}，直到${untilWords(until, lang)}`
      : `${describeRepeat(base, lang)} · until ${untilWords(until, lang)}`;
  }
  const long = describeLong(rule, lang);
  if (lang === "zh") return long;
  const every = "every" in rule ? (rule.every ?? 1) : 1;
  if (rule.kind === "month-day")
    return `Every ${every > 1 ? `${every} months` : "month"} · ${ordinal(rule.day)}`;
  if (rule.kind === "year-day")
    return `Every ${every > 1 ? `${every} years` : "year"} · ${rule.day} ${MONTHS[rule.month - 1]}`;
  if (rule.kind === "month-weekday")
    return `Every month · ${rule.nth === "last" ? "last" : ["first", "second", "third", "fourth", "fifth"][rule.nth - 1]} ${WEEKDAYS[rule.weekday]?.slice(0, 3)}`;
  if (rule.kind === "weeks" && rule.every > 1)
    return `Every ${rule.every} weeks · ${WEEKDAYS[rule.weekday]?.slice(0, 3)}`;
  if (rule.kind === "month-last") return "Every month · last day";
  return long.charAt(0).toUpperCase() + long.slice(1);
}

/** The next n dates, excluding from; invalid counts produce an empty preview. */
export function previewDates(rule: Rule, from: string, n: number): string[] {
  if (!Number.isSafeInteger(n) || n < 1) return [];
  const dates: string[] = [];
  let date: string | null = from;
  for (let i = 0; i < n; i++) {
    date = nextScheduled(rule, date);
    if (date === null) break;
    dates.push(date);
  }
  return dates;
}

export function dueOf(repeat: Repeat, time: string, zone: string): number {
  return dueAt(repeat.scheduled, time, zone);
}
