// Periods of time read out of the Graph's filter box, in English and Chinese, with no model:
// "since March", "this week", "2025", "last 30 days", "三月以来", "今年", "本周", "2025年3月".
// Only the past is meant: a month or a day without a year is the last one that has begun. Every
// period is worked out on the wall clock of the given time zone, weeks starting on Monday.

import {
  CN_NUM,
  cnNumber,
  MONTH_NAMES,
  MONTH_RE,
  MONTHS,
  monthOf,
  WEEKDAYS,
} from "../search/date-words.ts";
import { chineseWords } from "../search/text.ts";

export interface Period {
  /** Where the words sit in the text. */
  start: number;
  end: number;
  /** Milliseconds; `from` inclusive, `to` exclusive. Null for an open end. */
  from: number | null;
  to: number | null;
  /** How the box shows it: "since 1 March 2026", "March 2025", "this week". */
  label: string;
  /** The same as words that follow a verb: "since 1 March 2026", "in March 2025", "on 4 March 2026". */
  phrase: string;
  /** Since, before, or within the period. */
  kind: "in" | "since" | "before";
}

interface Ymd {
  y: number;
  m: number;
  d: number;
}

// Wall-clock days in a time zone.

/** One formatter per zone: making one costs far more than using it, and dates are read per note. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function zoneOffset(at: number, timeZone: string): number {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, f);
  }
  const parts = f.formatToParts(new Date(at));
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wall = Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second"));
  return wall - Math.floor(at / 1000) * 1000;
}

/** The instant a wall-clock day begins in the zone. */
function startOf(day: Ymd, timeZone: string): number {
  const guess = Date.UTC(day.y, day.m - 1, day.d);
  let at = guess - zoneOffset(guess, timeZone);
  at = guess - zoneOffset(at, timeZone);
  return at;
}

/** The instant a wall-clock time falls at in the zone. */
export function zonedTime(
  y: number,
  m: number,
  d: number,
  h: number,
  mi: number,
  timeZone: string,
): number {
  // The zone's offset at that wall time, not at its midnight: a day the clocks change on.
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let at = guess - zoneOffset(guess, timeZone);
  at = guess - zoneOffset(at, timeZone);
  return at;
}

function today(now: number, timeZone: string): Ymd {
  const wall = new Date(now + zoneOffset(now, timeZone));
  return { y: wall.getUTCFullYear(), m: wall.getUTCMonth() + 1, d: wall.getUTCDate() };
}

/** A day moved by some days or months, kept a real date (31 January plus a month is 28 February). */
function addDays(day: Ymd, n: number): Ymd {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
function addMonths(day: Ymd, n: number): Ymd {
  const first = new Date(Date.UTC(day.y, day.m - 1 + n, 1));
  const y = first.getUTCFullYear();
  const m = first.getUTCMonth() + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { y, m, d: Math.min(day.d, last) };
}
const weekday = (day: Ymd) => (new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay() + 6) % 7;
const realDay = (y: number, m: number, d: number) =>
  m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const before = (a: Ymd, b: Ymd) => a.y * 10000 + a.m * 100 + a.d < b.y * 10000 + b.m * 100 + b.d;

const dayLabel = (d: Ymd) => `${d.d} ${MONTH_NAMES[d.m - 1]} ${d.y}`;

/** A stretch of whole days, [from, to). */
interface Span {
  from: Ymd;
  to: Ymd;
  label: string;
  /** Said relative to today ("this week"), so "since" keeps the words rather than a date. */
  relative?: boolean;
}

/** Ways to say a stretch of time on its own ("this week", "March 2025", "上个月"). */
function spans(t: Ymd): { re: RegExp; read: (m: RegExpExecArray) => Span | null }[] {
  const year = (y: number, said?: string): Span | null =>
    y >= 1970 && y <= t.y
      ? {
          from: { y, m: 1, d: 1 },
          to: { y: y + 1, m: 1, d: 1 },
          label: said ?? `${y}`,
          ...(said ? { relative: true } : {}),
        }
      : null;
  const month = (y: number | null, m: number): Span | null => {
    if (m < 1 || m > 12) return null;
    const yy = y ?? (m > t.m ? t.y - 1 : t.y);
    if (yy < 1970 || yy > t.y || (yy === t.y && m > t.m)) return null;
    const from = { y: yy, m, d: 1 };
    return { from, to: addMonths(from, 1), label: `${MONTH_NAMES[m - 1]} ${yy}` };
  };
  const day = (y: number | null, m: number, d: number): Span | null => {
    let yy = y ?? t.y;
    if (y === null && before(t, { y: yy, m, d })) yy -= 1;
    if (!realDay(yy, m, d) || before(t, { y: yy, m, d }) || yy < 1970) return null;
    const from = { y: yy, m, d };
    return { from, to: addDays(from, 1), label: dayLabel(from) };
  };
  const weekStart = addDays(t, -weekday(t));
  const monthStart = { y: t.y, m: t.m, d: 1 };
  const lastN = (n: number, unit: string): Span | null => {
    if (!Number.isFinite(n) || n < 1 || n > 1000) return null;
    const u = unit.toLowerCase();
    const from = /^(day|天|日)/.test(u)
      ? addDays(t, -(n - 1))
      : /^(week|周|星期|个星期|个礼拜|礼拜)/.test(u)
        ? addDays(t, -7 * n + 1)
        : /^(month|月|个月)/.test(u)
          ? addDays(addMonths(t, -n), 1)
          : addDays({ y: t.y - n, m: t.m, d: t.d }, 1);
    const unitWord = /^(day|天|日)/.test(u)
      ? "day"
      : /^(week|周|星期|个星期|个礼拜|礼拜)/.test(u)
        ? "week"
        : /^(month|月|个月)/.test(u)
          ? "month"
          : "year";
    return {
      from,
      to: addDays(t, 1),
      label: n === 1 ? `the last ${unitWord}` : `the last ${n} ${unitWord}s`,
      relative: true,
    };
  };
  const named = (from: Ymd, to: Ymd, label: string): Span => ({ from, to, label, relative: true });
  return [
    // English
    { re: /^today\b/i, read: () => named(t, addDays(t, 1), "today") },
    { re: /^yesterday\b/i, read: () => named(addDays(t, -1), t, "yesterday") },
    { re: /^this\s+week\b/i, read: () => named(weekStart, addDays(t, 1), "this week") },
    { re: /^last\s+week\b/i, read: () => named(addDays(weekStart, -7), weekStart, "last week") },
    { re: /^this\s+month\b/i, read: () => named(monthStart, addDays(t, 1), "this month") },
    {
      re: /^last\s+month\b/i,
      read: () => named(addMonths(monthStart, -1), monthStart, "last month"),
    },
    {
      re: /^this\s+year\b/i,
      read: () => named({ y: t.y, m: 1, d: 1 }, addDays(t, 1), "this year"),
    },
    { re: /^last\s+year\b/i, read: () => year(t.y - 1, "last year") },
    {
      re: /^(?:the\s+)?(?:last|past)\s+(\d{1,4})\s+(days?|weeks?|months?|years?)\b/i,
      read: (m) => lastN(Number(m[1]), m[2] as string),
    },
    {
      re: /^(\d{4})-(\d{1,2})-(\d{1,2})\b/,
      read: (m) => day(Number(m[1]), Number(m[2]), Number(m[3])),
    },
    { re: /^(\d{4})-(\d{1,2})\b/, read: (m) => month(Number(m[1]), Number(m[2])) },
    {
      re: new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_RE})(?:,?\\s+(\\d{4}))?\\b`, "i"),
      read: (m) => day(m[3] ? Number(m[3]) : null, monthOf(m[2] as string), Number(m[1])),
    },
    {
      re: new RegExp(`^(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, "i"),
      read: (m) => day(m[3] ? Number(m[3]) : null, monthOf(m[1] as string), Number(m[2])),
    },
    {
      re: new RegExp(`^(${MONTH_RE})(?:,?\\s+(\\d{4}))?\\b`, "i"),
      read: (m) => month(m[2] ? Number(m[2]) : null, monthOf(m[1] as string)),
    },
    { re: /^(\d{4})\b/, read: (m) => year(Number(m[1])) },
    // Chinese
    { re: /^今天/, read: () => named(t, addDays(t, 1), "today") },
    { re: /^昨天/, read: () => named(addDays(t, -1), t, "yesterday") },
    {
      re: /^(?:本周|这周|这个?星期|本星期|这个?礼拜)/,
      read: () => named(weekStart, addDays(t, 1), "this week"),
    },
    {
      re: /^(?:上周|上个?星期|上个?礼拜)/,
      read: () => named(addDays(weekStart, -7), weekStart, "last week"),
    },
    { re: /^(?:本月|这个月)/, read: () => named(monthStart, addDays(t, 1), "this month") },
    {
      re: /^(?:上个月|上月)/,
      read: () => named(addMonths(monthStart, -1), monthStart, "last month"),
    },
    { re: /^今年/, read: () => named({ y: t.y, m: 1, d: 1 }, addDays(t, 1), "this year") },
    { re: /^去年/, read: () => year(t.y - 1, "last year") },
    { re: /^前年/, read: () => year(t.y - 2) },
    {
      re: new RegExp(
        `^(?:最近|近|过去(?:的)?)(${CN_NUM})(天|日|周|个星期|星期|个礼拜|礼拜|个月|月|年)`,
      ),
      read: (m) => lastN(cnNumber(m[1] as string) ?? Number.NaN, m[2] as string),
    },
    {
      re: new RegExp(`^(\\d{4})年(${CN_NUM})月(${CN_NUM})[日号]`),
      read: (m) => day(Number(m[1]), cnNumber(m[2] as string) ?? 0, cnNumber(m[3] as string) ?? 0),
    },
    {
      re: new RegExp(`^(\\d{4})年(${CN_NUM})月`),
      read: (m) => month(Number(m[1]), cnNumber(m[2] as string) ?? 0),
    },
    { re: /^(\d{4})年/, read: (m) => year(Number(m[1])) },
    {
      re: new RegExp(`^([〇零一二三四五六七八九]{4})年(?:(${CN_NUM})月)?`),
      read: (m) => {
        const y = cnNumber(m[1] as string) ?? 0;
        return m[2] ? month(y, cnNumber(m[2]) ?? 0) : year(y);
      },
    },
    {
      re: new RegExp(`^(${CN_NUM})月(${CN_NUM})[日号]`),
      read: (m) => day(null, cnNumber(m[1] as string) ?? 0, cnNumber(m[2] as string) ?? 0),
    },
    {
      re: new RegExp(`^(${CN_NUM})月份?`),
      read: (m) => month(null, cnNumber(m[1] as string) ?? 0),
    },
  ];
}

/** A day of the week said after "since" or "before": the last one, today included. */
function lastWeekday(t: Ymd, name: string): Span | null {
  const i = WEEKDAYS.findIndex((w) => w.startsWith(name.toLowerCase().slice(0, 3)));
  if (i < 0) return null;
  const from = addDays(t, -((weekday(t) - i + 7) % 7));
  return { from, to: addDays(from, 1), label: dayLabel(from) };
}

const WEEKDAY_RE = new RegExp(
  `^(${WEEKDAYS.map((w) => `${w.slice(0, 3)}(?:${w.slice(3)})?`).join("|")})\\b`,
  "i",
);

/** The longest stretch of time said at the start of the text, if any. */
function spanAt(text: string, t: Ymd, weekdays: boolean): { span: Span; length: number } | null {
  let best: { span: Span; length: number } | null = null;
  for (const s of spans(t)) {
    const m = s.re.exec(text);
    if (!m || (best && m[0].length <= best.length)) continue;
    const span = s.read(m);
    if (span) best = { span, length: m[0].length };
  }
  if (weekdays) {
    const m = WEEKDAY_RE.exec(text);
    const span = m ? lastWeekday(t, m[1] as string) : null;
    if (m && span && (!best || m[0].length > best.length)) best = { span, length: m[0].length };
  }
  return best;
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
const isHan = (ch: string | undefined) => !!ch && /\p{Script=Han}/u.test(ch);

/**
 * Every period said in the text, left to right, none overlapping. English words must stand as
 * words; Chinese needs no spaces. "May" alone, and a bare number that is not a past year, stay words.
 */
export function findPeriods(text: string, o: { now: number; timeZone: string }): Period[] {
  const t = today(o.now, o.timeZone);
  const out: Period[] = [];
  // Inside Chinese, a period starts only where a word does (如今天气 holds no 今天).
  const starts = new Set<number>();
  for (const m of text.matchAll(/\p{Script=Han}+/gu)) {
    let at = m.index;
    for (const w of chineseWords(m[0])) {
      starts.add(at);
      at += w.length;
    }
  }
  let i = 0;
  while (i < text.length) {
    const prev = text[i - 1];
    const ch = text[i];
    const startsWord =
      isHan(ch) && isHan(prev) ? starts.has(i) : !isWordChar(prev) || isHan(ch) || isHan(prev);
    if (!startsWord || /\s/.test(ch ?? "")) {
      i++;
      continue;
    }
    const found = readAt(text, i, t, o.timeZone);
    if (found) {
      out.push(found);
      i = found.end;
    } else i++;
  }
  return out;
}

function readAt(text: string, i: number, t: Ymd, timeZone: string): Period | null {
  const rest = text.slice(i);
  const ends = (n: number) => {
    const after = text[i + n];
    return !isWordChar(after) || isHan(after) || isHan(text[i + n - 1]);
  };
  const at = (s: Span, kind: "in" | "since" | "before", length: number): Period => ({
    start: i,
    end: i + length,
    from: kind === "before" ? null : startOf(s.from, timeZone),
    to: kind === "since" ? null : startOf(kind === "before" ? s.from : s.to, timeZone),
    label: kind === "in" ? s.label : `${kind} ${s.relative ? s.label : dayLabel(s.from)}`,
    phrase:
      kind !== "in"
        ? `${kind} ${s.relative ? s.label : dayLabel(s.from)}`
        : s.relative
          ? /^the last/.test(s.label)
            ? `in ${s.label}`
            : s.label
          : before(addDays(s.from, 1), s.to)
            ? `in ${s.label}`
            : `on ${s.label}`,
    kind,
  });
  // English: since or from X, before or until X, in or during X.
  const lead = /^(since|from|before|until|till|in|during)\s+/i.exec(rest);
  if (lead) {
    const word = (lead[1] as string).toLowerCase();
    const kind = ["before", "until", "till"].includes(word)
      ? "before"
      : ["in", "during"].includes(word)
        ? "in"
        : "since";
    const s = spanAt(rest.slice(lead[0].length), t, kind !== "in");
    if (s && ends(lead[0].length + s.length)) {
      const first = lead[0].length + s.length;
      // From X to Y: the two together.
      const joint =
        word === "from" ? /^\s*(?:to|until|till|-|–)\s*/i.exec(rest.slice(first)) : null;
      const second = joint ? spanAt(rest.slice(first + joint[0].length), t, true) : null;
      if (
        joint &&
        second &&
        ends(first + joint[0].length + second.length) &&
        before(s.span.from, second.span.to)
      ) {
        const p = at(s.span, "in", first + joint[0].length + second.length);
        const said = (x: Span) => (x.relative ? x.label : dayLabel(x.from));
        const lastDay = (x: Span) => (x.relative ? x.label : dayLabel(addDays(x.to, -1)));
        return {
          ...p,
          to: startOf(second.span.to, timeZone),
          label: `${said(s.span)} to ${lastDay(second.span)}`,
          phrase: `from ${said(s.span)} to ${lastDay(second.span)}`,
        };
      }
      return at(s.span, kind, first);
    }
  }
  // Chinese: (自|从) X (以来|起|开始|至今), X (之前|以前), or 自 X on its own.
  const cnLead = /^(?:自从|自|从)/.exec(rest);
  const lead0 = cnLead?.[0].length ?? 0;
  const body = rest.slice(lead0);
  const cs = spanAt(body, t, false);
  if (cs) {
    const after = body.slice(cs.length);
    const since = /^(?:以来|起|开始|至今|到现在)/.exec(after);
    if (since) return at(cs.span, "since", lead0 + cs.length + since[0].length);
    const until = /^(?:之前|以前)/.exec(after);
    if (until) return at(cs.span, "before", lead0 + cs.length + until[0].length);
    if (cnLead) return at(cs.span, "since", lead0 + cs.length);
  }
  if (!cs || !ends(cs.length)) return null;
  // "may" on its own is a word, and so is a month's short name ("dec", "mar") on its own.
  const said = rest.slice(0, cs.length);
  if (/^may\.?$/i.test(said)) return null;
  const word = said.toLowerCase().replace(/\.$/, "");
  if (MONTHS.some((m) => m !== word && m.startsWith(word))) return null;
  return at(cs.span, "in", cs.length);
}
