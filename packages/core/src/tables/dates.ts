// Dates in tables (docs/table-editor-plan.md, "Dates in tables", decisions D1 and D4): a cell holding
// only a date is a date, and beside it, quietly, how far away it is, amber within 60 days and red
// once past. The cell's text never changes. Browser-safe: plain functions, no clock of their own.

/** The forms read (D4): ISO, dotted, written out (English) and Chinese. */
const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const DOTTED = /^(\d{4})\.(\d{1,2})\.(\d{1,2})\.?$/;
const CHINESE = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]$/;
const DAY_MONTH_YEAR = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/;
const MONTH_DAY_YEAR = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/;

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function monthOf(name: string): number | null {
  const n = name.toLowerCase();
  if (n.length < 3) return null;
  const i = MONTHS.findIndex(
    (m) => m === n || (m.startsWith(n) && (n.length === 3 || n === "sept")),
  );
  return i < 0 ? null : i + 1;
}

const pad = (n: number) => String(n).padStart(2, "0");

function day(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d > last ? null : `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * The day a cell's words are, as YYYY-MM-DD, when the cell holds only a date in one of the forms read
 * (`2026-04-18`, `2026.04.18`, `18 April 2026`, `April 18, 2026`, `2026年4月18日`); otherwise null.
 */
export function cellDate(words: string): string | null {
  const t = words.trim();
  if (t.length < 8 || t.length > 24) return null;
  let m = ISO.exec(t) ?? DOTTED.exec(t) ?? CHINESE.exec(t);
  if (m) return day(Number(m[1]), Number(m[2]), Number(m[3]));
  m = DAY_MONTH_YEAR.exec(t);
  if (m) {
    const month = monthOf(m[2] as string);
    return month ? day(Number(m[3]), month, Number(m[1])) : null;
  }
  m = MONTH_DAY_YEAR.exec(t);
  if (m) {
    const month = monthOf(m[1] as string);
    return month ? day(Number(m[3]), month, Number(m[2])) : null;
  }
  return null;
}

/** The warning window (D1): amber from 60 days before. */
export const DATE_WARNING_DAYS = 60;

export interface Until {
  /** How far away, in words: "today", "in 12 days", "in 4 months", "in 3 years 7 months", "3 weeks ago". */
  words: string;
  /** Within the warning window (today included), or past. */
  state: "far" | "soon" | "past";
  /** The exact number of days away (negative when past), for the hover. */
  days: number;
}

const daysOf = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;

/** Whole calendar months from `a` to `b` (a <= b, both YYYY-MM-DD), never rounded up. */
function wholeMonths(a: string, b: string): number {
  const months = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  return months - (+b.slice(8, 10) < +a.slice(8, 10) ? 1 : 0);
}

/**
 * How far a day is from today (both YYYY-MM-DD), in words, and whether it is soon or past. Never
 * rounded up (1 December 2026: "yes, go with years and months"): 3 years 7 months is never "in
 * 4 years", and 4 months 27 days is "in 4 months". Days under two weeks, whole weeks under two whole
 * months, whole months under a year, then years and months ("0 months" left out). Chinese words
 * ("3年7个月后") for a date written in Chinese.
 */
export function untilDay(target: string, today: string, lang: "en" | "zh" = "en"): Until {
  const n = Math.round(daysOf(target) - daysOf(today));
  const state = n < 0 ? "past" : n <= DATE_WARNING_DAYS ? "soon" : "far";
  const a = Math.abs(n);
  const zh = lang === "zh";
  const said = (span: string) =>
    zh ? `${span}${n > 0 ? "后" : "前"}` : n > 0 ? `in ${span}` : `${span} ago`;
  const unit = (k: number, one: string, cn: string) =>
    zh ? `${k}${cn}` : `${k} ${one}${k === 1 ? "" : "s"}`;
  if (a === 0) return { words: zh ? "今天" : "today", state, days: n };
  if (a === 1)
    return {
      words: zh ? (n > 0 ? "明天" : "昨天") : n > 0 ? "tomorrow" : "yesterday",
      state,
      days: n,
    };
  const months = n > 0 ? wholeMonths(today, target) : wholeMonths(target, today);
  let span: string;
  if (a < 14) span = unit(a, "day", "天");
  else if (months < 2) span = unit(Math.floor(a / 7), "week", "周");
  else if (months < 12) span = unit(months, "month", "个月");
  else {
    const y = Math.floor(months / 12);
    const m = months % 12;
    span = unit(y, "year", "年") + (m ? `${zh ? "" : " "}${unit(m, "month", "个月")}` : "");
  }
  return { words: said(span), state, days: n };
}

const MONTH_NAMES = MONTHS.map((m) => m[0]?.toUpperCase() + m.slice(1));

/**
 * A day (YYYY-MM-DD) written in the same form as `sample`, a cell of the column that holds a date,
 * so a date picked for a new row reads like the rows already there (`2027.03.02`, `2 March 2027`,
 * `Mar 2, 2027`, `2027年3月2日`); ISO when there is no sample or it is not a date.
 */
export function dateLike(day: string, sample?: string): string {
  const y = day.slice(0, 4);
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  const t = sample?.trim() ?? "";
  if (!sample || cellDate(t) === null) return day;
  // Padded as the sample is: a leading zero says so, a lone digit says not; "11.14" says nothing,
  // and is taken as padded.
  const padOf = (ms: string, ds: string) =>
    ms.startsWith("0") || ds.startsWith("0") || (ms.length === 2 && ds.length === 2);
  const both = (sep: string, ms: string, ds: string) =>
    padOf(ms, ds) ? `${pad(m)}${sep}${pad(d)}` : `${m}${sep}${d}`;
  let s = ISO.exec(t);
  if (s) return `${y}-${both("-", s[2] as string, s[3] as string)}`;
  s = DOTTED.exec(t);
  if (s) return `${y}.${both(".", s[2] as string, s[3] as string)}${t.endsWith(".") ? "." : ""}`;
  s = CHINESE.exec(t);
  if (s) return `${y}年${m}月${d}日`;
  const name = (like: string) => {
    const full = MONTH_NAMES[m - 1] as string;
    return like.replace(/\.$/, "").length <= 4 && like.toLowerCase() !== full.toLowerCase()
      ? `${full.slice(0, 3)}${like.endsWith(".") ? "." : ""}`
      : full;
  };
  s = DAY_MONTH_YEAR.exec(t);
  if (s) return `${d} ${name(t.split(/\s+/)[1] as string)} ${y}`;
  s = MONTH_DAY_YEAR.exec(t);
  if (s) return `${name(t.split(/\s+/)[0] as string)} ${d}${t.includes(",") ? "," : ""} ${y}`;
  return day;
}
