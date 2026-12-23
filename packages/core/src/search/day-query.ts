// A whole search query read as date parts. No vault, index or reminder-date semantics.
import { CN_NUM, cnNumber, MONTH_NAMES, MONTH_RE, monthOf, WEEKDAYS } from "./date-words.ts";

export interface DayQuery {
  year?: number;
  month?: number;
  day?: number;
  /** Sunday is 0. A yearless date keeps this constraint for the caller to apply. */
  weekday?: number;
  /** Inclusive wall-clock dates, YYYY-MM-DD. */
  range?: { from: string; to: string };
  /** Present only when the query names one particular calendar day. */
  single?: string;
  label: string;
}

const EN_WEEKDAY = `(?:${WEEKDAYS.map((w) => `${w.slice(0, 3)}(?:${w.slice(3)})?`).join("|")})\\.?`;
const CN_WEEKDAY = "(?:周|星期|礼拜)[一二三四五六日天]";
const weekdayOnly = new RegExp(`^(?:${EN_WEEKDAY}|${CN_WEEKDAY})$`, "i");
const weekdayPrefix = new RegExp(`^(${EN_WEEKDAY})\\s+|^(${CN_WEEKDAY})\\s*`, "i");
const lastWeekday = new RegExp(`^(?:last\\s+(${EN_WEEKDAY})|上(${CN_WEEKDAY}))$`, "i");
const dayMonth = new RegExp(`^(\\d{1,2})\\s+(${MONTH_RE})(?:,?\\s+(\\d{4}))?$`, "i");
const monthDay = new RegExp(`^(${MONTH_RE})\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?$`, "i");
const monthYear = new RegExp(`^(${MONTH_RE})(?:\\s+(\\d{4}))?$`, "i");
const chineseDate = new RegExp(
  `^(?:(\\d{4})\\s*年\\s*)?(${CN_NUM})\\s*月(?:\\s*(${CN_NUM})\\s*[日号])?$`,
);

function weekdayOf(word: string): number {
  const chinese = /[一二三四五六日天]$/.exec(word);
  if (chinese) return "日一二三四五六".indexOf(chinese[0].replace("天", "日"));
  return (WEEKDAYS.findIndex((w) => w.startsWith(word.toLowerCase().slice(0, 3))) + 1) % 7;
}

function weekdayLabel(weekday: number): string {
  const word = WEEKDAYS[(weekday + 6) % 7] as string;
  return word[0]?.toUpperCase() + word.slice(1);
}

// UTC is just a container for calendar arithmetic after Intl supplies the zone's date.
// setUTCFullYear avoids Date.UTC's special handling of years 0 through 99.
function calendarDay(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

function shifted(date: Date, days: number): Date {
  return calendarDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate() + days);
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

function today(now: Date, zone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const part = (name: string) => Number(parts.find((p) => p.type === name)?.value);
  return calendarDay(part("year"), part("month"), part("day"));
}

function named(date: Date, label: string): DayQuery {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    single: iso(date),
    label,
  };
}

function dateParts(
  year: number | undefined,
  month: number,
  day?: number,
  weekday?: number,
): DayQuery | null {
  if (year !== undefined && (year < 1 || year > 9999)) return null;
  if (month < 1 || month > 12) return null;
  if (weekday !== undefined && day === undefined) return null;
  // A yearless 29 February is valid. Every real month/day can fall on every weekday
  // over the Gregorian cycle; do not test a yearless weekday against today's year.
  const date = calendarDay(year ?? 2000, month, day ?? 1);
  if (day !== undefined && (date.getUTCDate() !== day || date.getUTCMonth() + 1 !== month))
    return null;
  if (year !== undefined && weekday !== undefined && date.getUTCDay() !== weekday) return null;
  const label = [
    weekday === undefined ? undefined : weekdayLabel(weekday),
    day,
    MONTH_NAMES[month - 1],
    year,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
  return {
    ...(year === undefined ? {} : { year }),
    month,
    ...(day === undefined ? {} : { day }),
    ...(weekday === undefined ? {} : { weekday }),
    ...(year !== undefined && day !== undefined ? { single: iso(date) } : {}),
    label,
  };
}

/** Read only a whole query. Unrecognised or ambiguous words stay ordinary text search. */
export function dayQuery(text: string, now: Date, zone: string): DayQuery | null {
  const query = text
    .normalize("NFKC")
    .trim()
    .replace(/[\s.,!?;:，。！？；：、…]+$/u, "")
    .trim();
  // A short form that is also an English word stays an ordinary search ("may", "sat", "sun", "wed",
  // "mar"); others alone name every one ("Oct" is every October, 31 October 2026; "Fri").
  if (!query || /^(?:may|sat|sun|wed|mar)$/i.test(query)) return null;

  const relative = /^(today|yesterday|last\s+week|今天|昨天|上周)$/i.exec(query);
  const last = lastWeekday.exec(query);
  if (relative || last) {
    const current = today(now, zone);
    if (/^(today|今天)$/i.test(query)) return named(current, "today");
    if (/^(yesterday|昨天)$/i.test(query)) return named(shifted(current, -1), "yesterday");
    // As in graph/period.ts: Monday is day zero when finding the start of a week.
    const monday = shifted(current, -((current.getUTCDay() + 6) % 7) - 7);
    if (last) {
      const weekday = weekdayOf((last[1] ?? last[2]) as string);
      return named(shifted(monday, (weekday + 6) % 7), `last ${weekdayLabel(weekday)}`);
    }
    return { range: { from: iso(monday), to: iso(shifted(monday, 6)) }, label: "last week" };
  }

  if (weekdayOnly.test(query)) {
    const weekday = weekdayOf(query);
    return { weekday, label: weekdayLabel(weekday) };
  }
  const prefix = weekdayPrefix.exec(query);
  const weekday = prefix ? weekdayOf((prefix[1] ?? prefix[2]) as string) : undefined;
  const rest = prefix ? query.slice(prefix[0].length) : query;
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rest);
  if (match) return dateParts(Number(match[1]), Number(match[2]), Number(match[3]), weekday);

  match = dayMonth.exec(rest);
  if (match)
    return dateParts(
      match[3] ? Number(match[3]) : undefined,
      monthOf(match[2] as string),
      Number(match[1]),
      weekday,
    );
  match = monthDay.exec(rest);
  if (match)
    return dateParts(
      match[3] ? Number(match[3]) : undefined,
      monthOf(match[1] as string),
      Number(match[2]),
      weekday,
    );
  match = monthYear.exec(rest);
  if (match)
    return dateParts(
      match[2] ? Number(match[2]) : undefined,
      monthOf(match[1] as string),
      undefined,
      weekday,
    );
  match = chineseDate.exec(rest);
  if (match)
    return dateParts(
      match[1] ? Number(match[1]) : undefined,
      cnNumber(match[2] as string) ?? 0,
      match[3] ? (cnNumber(match[3]) ?? 0) : undefined,
      weekday,
    );

  match = /^(\d{1,2})\s*\/\s*(\d{1,2})$/.exec(rest);
  if (match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    if (a <= 12 && b <= 12) return null;
    return dateParts(undefined, a > 12 ? b : a, a > 12 ? a : b, weekday);
  }
  return null;
}
