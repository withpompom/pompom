// Repeat words are read before dates. Only their exact spans are set aside; nothing is written.
import { ADDRESS_IN_LINE } from "../markdown/address-end.ts";
import { dueAt, nextDay, wall } from "./clock.ts";
import { type ReadWhenOptions, readWhenPlaced } from "./dates.ts";
import { closeLead } from "./lead-time.ts";
import { remindLengthIn } from "./remind-words.ts";
import {
  dayNumber,
  fitsRule,
  type Notice,
  noticeRefusal,
  type Rule,
  withoutRepeat,
} from "./repeat.ts";

export type RepeatSpan = { start: number; end: number; text: string };
export type RepeatWords = {
  rule: Rule;
  firstDate: string;
  time?: string;
  /** Exact UTF-16 spans, end exclusive, in the original text. */
  spans: RepeatSpan[];
  explicitFirst: boolean;
  /** An already accepted task date, retained by the second offer. */
  acceptedDate?: string;
  /** A notice before each occurrence, from "remind me 20 days before" (A4). */
  notice?: Notice;
};
export type Refused = { refused: string };

/** As with date offers, code, links, tags and addresses are data, not words to take out. */
const NOT_OWN = new RegExp(
  String.raw`\x60[^\x60\n]*\x60|!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|${ADDRESS_IN_LINE}|(?:^|\s)#[\p{L}\p{N}_/\-]+|\s\^[A-Za-z0-9\-]+\s*$`,
  "gu",
);
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
// A day's full name in any case, or its short forms with a capital ("Mon", "Tues", "Weds",
// "Thurs"), for "every Mon and Thu": "every sun" and "each wed" stay ordinary words.
const WEEKDAY =
  "(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|(?-i:Sun|Mon|Tues?|Weds?|Thu(?:rs?)?|Fri|Sat)\\b)";
const ZH_DAY = "[日天一二三四五六]";
const AMBIGUOUS = "This repeat could mean two different schedules.";
const UNSUPPORTED = "This repeat is not supported yet.";
const FIRST_DATE = "The first date does not fit the repeat.";
const YEAR_DAY = "Say which day: every year on 13 December";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
// A month and a day must be written, not inferred from "tomorrow" or "Monday".
const NAMED_DATE = new RegExp(
  `\\b(?:${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH})\\b`,
  "i",
);
const ZH_DATE = /([\d一二三四五六七八九十两]+)月([\d一二三四五六七八九十两]+)[日号]/;
const BRACKET = /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/;

const weekday = (s: string) =>
  WEEKDAYS.findIndex((d) => d.startsWith(s.slice(0, 3).toLowerCase())) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
const zhWeekday = (s: string) =>
  (s === "天" ? 0 : "日一二三四五六".indexOf(s)) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
/** "Every three days", "every two weeks": the numbers people write as words. */
const EN_NUMBER = "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
const EN_NUMBERS = EN_NUMBER.split("|");
const count = (s: string | undefined) => {
  const w = s?.toLowerCase();
  if (w === "other") return 2;
  const n = w ? EN_NUMBERS.indexOf(w) : -1;
  return n >= 0 ? n + 2 : s ? chineseNumber(s) : 1;
};

function chineseNumber(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === "两") return 2;
  const digit = (c: string) => "零一二三四五六七八九".indexOf(c);
  if (!s.includes("十")) return s.length === 1 ? digit(s) : NaN;
  const [tens, ones] = s.split("十");
  return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}

function monthDay(n: number): Rule | null {
  return Number.isInteger(n) && n >= 1 && n <= 31
    ? { kind: "month-day", day: n as Extract<Rule, { kind: "month-day" }>["day"] }
    : null;
}

/** The days of a month as words: index + 1 is the day. */
const ORDINALS = [
  ..."first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(
    " ",
  ),
  ..."first second third fourth fifth sixth seventh eighth ninth"
    .split(" ")
    .map((w) => `twenty-${w}`),
  "thirtieth",
  "thirty-first",
];
const ORDINAL_WORD = [...ORDINALS]
  .sort((a, b) => b.length - a.length)
  .join("|")
  .replaceAll("-", "[- ]");
const dayOf = (s: string) =>
  /^\d/.test(s) ? Number.parseInt(s, 10) : ORDINALS.indexOf(s.toLowerCase().replace(" ", "-")) + 1;
/** What may follow a bare day: the line's end, a pause, or the rest of the schedule, not more words. */
const SCHEDULE_ENDS = "(?=\\s*(?:$|[,.;:!?·)]|(?:at|by|from|starting|until|ending|remind)\\b|\\d))";
const DIGIT_DAY = "\\d{1,2}(?:st|nd|rd|th)";
/** A day written first, with "every month" still to come. */
const DAY_FIRST = `(?:${DIGIT_DAY}|${ORDINAL_WORD})`;
/** A day after "every month": a word only where nothing more follows ("on the first floor" is not one). */
const DAY_AFTER = `(?:${DIGIT_DAY}(?!\\s+of\\b)|(?:${ORDINAL_WORD})\\b${SCHEDULE_ENDS})`;
const MONTH_COUNT = `(?:(other|\\d+|${EN_NUMBER}) )?`;
const ZH_NUM = "[\\d一二三四五六七八九十两]+";
/** Where a bare 每日, 每月 or 每周 stops: 每日新闻, 每月报告 and 每周两次 are not schedules. */
const ZH_END = "(?=$|[\\s，。,.;；:：!！?？])";
const PAUSE_ZH = `(?:${ZH_END}|(?=\\d{1,2}[点:：]|早上|上午|中午|下午|晚上|凌晨))`;

// "Yearly report" is ordinary prose; "review yearly" asks the task to repeat.
const YEARLY =
  /\byearly\b(?=\s*(?:$|[,.;:!?·)]|(?:(?:on|in|from|starting|at|by|before|after|tomorrow|today|tonight|next|this|every|each|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|\d)))/i;
// "Daily standup notes" is ordinary prose; "water the plants daily" asks the task to repeat.
// "Send the daily by 5pm" names a thing: after an article, never a repeat.
const DAILY = new RegExp(
  `(?<!\\b(?:the|a|my|your|our|their|this|that)\\s+)${YEARLY.source.replace("yearly", "daily")}`,
  "i",
);
const YEAR =
  /\b(?:every|each) (?:(other|\d+) |single )?years?\b(?:\s+on\b)?|\bannually\b(?:\s+on\b)?|每([两\d一二三四五六七八九十]+)?年(?:的)?/i;
const EVERY_DATE = new RegExp(`\\b(?:every|each)\\s+(?=${NAMED_DATE.source})`, "i");
const yearlyIntent = (text: string) =>
  YEAR.test(text) || YEARLY.test(text) || EVERY_DATE.test(text);

/**
 * "Every first Monday" or "the first Monday of every month": a weekday within a month repeats only
 * when the words say so. "Call mum last Friday" and "the first Monday in December" are one day.
 */
const NTH = "first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th";
const MONTH_WEEKDAY = new RegExp(
  `\\b(?:every|each)\\s+(first|second|third|fourth|fifth|last)\\s+(${WEEKDAY})\\b(?:\\s+of\\s+(?:the|every|each)\\s+month\\b)?|\\b(?:the\\s+)?(${NTH})\\s+(${WEEKDAY})\\s+(?:of\\s+(?:the|every|each)|every|each)\\s+month\\b|\\b(?:monthly|(?:every|each)\\s+month)\\s+on\\s+(?:the\\s+)?(${NTH})\\s+(${WEEKDAY})\\b`,
  "i",
);
/** 工作日 alone repeats; "下个工作日" (the next working day) and "三个工作日" (three of them) do not. */
const PART_OF_DAY = "(?:morning|afternoon|evening|night)";
const WORKDAY = /每(?:个)?工作日|(?<![下上这本个几两一二三四五六七八九十\d])工作日/;

type Shape = { re: RegExp; rule: (m: RegExpExecArray) => Rule | null };
const shapes: Shape[] = [
  {
    re: new RegExp(`\\b(?:every|each) weekdays?\\b|\\bon weekdays\\b|${WORKDAY.source}`, "gi"),
    rule: () => ({ kind: "weekdays", weekdays: [1, 2, 3, 4, 5] }),
  },
  {
    re: /\b(?:every|each) weekends?\b|每周末/gi,
    rule: () => ({ kind: "weekdays", weekdays: [0, 6] }),
  },
  {
    re: new RegExp(
      `\\b(?:every|each) (${WEEKDAY}(?:\\s*(?:,\\s*(?:and\\s+)?|and\\s+|&\\s*)${WEEKDAY})+)\\b`,
      "gi",
    ),
    rule: (m) => ({
      kind: "weekdays",
      weekdays: [...new Set((m[1]?.match(new RegExp(WEEKDAY, "gi")) ?? []).map(weekday))].sort(
        (a, b) => a - b,
      ),
    }),
  },
  {
    re: new RegExp(
      `\\b(${WEEKDAY}(?:\\s*(?:,\\s*(?:and\\s+)?|and\\s+|&\\s*)${WEEKDAY})+)\\s+(?:every|each)\\s+week\\b`,
      "gi",
    ),
    rule: (m) => ({
      kind: "weekdays",
      weekdays: [...new Set((m[1]?.match(new RegExp(WEEKDAY, "gi")) ?? []).map(weekday))].sort(
        (a, b) => a - b,
      ),
    }),
  },
  {
    re: new RegExp(
      `每(?:周|星期|礼拜)${ZH_DAY}(?:(?:[、和及与](?:周|星期|礼拜)?|周|星期|礼拜)${ZH_DAY})+`,
      "g",
    ),
    rule: (m) => ({
      kind: "weekdays",
      weekdays: [...new Set((m[0].match(new RegExp(ZH_DAY, "g")) ?? []).map(zhWeekday))].sort(
        (a, b) => a - b,
      ),
    }),
  },
  {
    re: new RegExp(MONTH_WEEKDAY.source, "gi"),
    rule: (m) => {
      const [said = "", day = ""] = m.slice(1).filter(Boolean);
      const nth = said.toLowerCase();
      const place = /^\d/.test(nth)
        ? Number.parseInt(nth, 10)
        : ["first", "second", "third", "fourth", "fifth"].indexOf(nth) + 1;
      return {
        kind: "month-weekday",
        nth: nth === "last" ? "last" : (place as 1 | 2 | 3 | 4 | 5),
        weekday: weekday(day),
      };
    },
  },
  {
    re: new RegExp(
      `每个?月的?(?:第([一二三四五1-5])(?:个|周的?)?|最后(?:一个|一周的?)?)(?:周|星期|礼拜)(${ZH_DAY})`,
      "g",
    ),
    rule: (m) => ({
      kind: "month-weekday",
      nth: m[1] ? (chineseNumber(m[1]) as 1 | 2 | 3 | 4 | 5) : "last",
      weekday: zhWeekday(m[2] as string),
    }),
  },
  {
    re: new RegExp(
      `\\b(?:every|each) (other|\\d+|${EN_NUMBER}) months? on (?:the )?(${DAY_AFTER})`,
      "gi",
    ),
    rule: (m) => {
      const rule = monthDay(dayOf(m[2] as string));
      return rule ? { ...rule, ...(count(m[1]) === 1 ? {} : { every: count(m[1]) }) } : null;
    },
  },
  // "Every quarter on the 1st", "quarterly on the 1st": every three months.
  {
    re: new RegExp(`\\b(?:(?:every|each) quarter|quarterly) on (?:the )?(${DAY_AFTER})`, "gi"),
    rule: (m) => {
      const rule = monthDay(dayOf(m[1] as string));
      return rule ? { ...rule, every: 3 } : null;
    },
  },
  // "On the 1st of every month", "8th every month": the day first, then the month.
  // A day as a word needs "the" or "of": "put family first every month" is not the 1st.
  ...[
    `\\b(?:on )?(?:the )?(${DIGIT_DAY}) (?:day )?(?:of )?(?:every|each) ${MONTH_COUNT}months?\\b`,
    `\\b(?:on )?the (${ORDINAL_WORD}) (?:day )?(?:of )?(?:every|each) ${MONTH_COUNT}months?\\b`,
    `\\b(${ORDINAL_WORD}) (?:day )?of (?:every|each) ${MONTH_COUNT}months?\\b`,
  ].map(
    (source): Shape => ({
      re: new RegExp(source, "gi"),
      rule: (m) => {
        const rule = monthDay(dayOf(m[1] as string));
        const n = count(m[2]);
        return rule ? { ...rule, ...(n === 1 ? {} : { every: n }) } : null;
      },
    }),
  ),
  // "Every 8th of the month": "every 8th" alone could mean every eighth one.
  {
    re: new RegExp(`\\b(?:every|each) (${DAY_FIRST}) of (?:the|every|each) month\\b`, "gi"),
    rule: (m) => monthDay(dayOf(m[1] as string)),
  },
  // "Day 8 of every month", "on 8 every month": a plain number needs "on" or "day" before it, since
  // "take 2 every month" is a count.
  {
    re: /\b(?:on (?:day )?|day )(\d{1,2}) (?:of )?(?:every|each) month\b/gi,
    rule: (m) => monthDay(Number(m[1])),
  },
  // "8th monthly", as "weekly" and "daily": never before more words ("8th monthly report").
  {
    re: new RegExp(`\\b(?:on )?(?:the )?(${DIGIT_DAY}) monthly\\b${SCHEDULE_ENDS}`, "gi"),
    rule: (m) => monthDay(dayOf(m[1] as string)),
  },
  // 每季度 is three months.
  {
    re: new RegExp(`每个?季度的?(${ZH_NUM})[日号]`, "g"),
    rule: (m) => {
      const rule = monthDay(chineseNumber(m[1] as string));
      return rule ? { ...rule, every: 3 } : null;
    },
  },
  { re: new RegExp(`每日${PAUSE_ZH}`, "g"), rule: () => ({ kind: "days", every: 1 }) },
  {
    re: /每([\d一二三四五六七八九十两]+)个月(?:的)?([\d一二三四五六七八九十两]+)[日号]/g,
    rule: (m) => {
      const rule = monthDay(chineseNumber(m[2] as string));
      return rule ? { ...rule, ...(count(m[1]) === 1 ? {} : { every: count(m[1]) }) } : null;
    },
  },
  // The month and day come from the date reader below, after the repeat words are hidden.
  ...[YEAR, YEARLY, EVERY_DATE].map(
    (re): Shape => ({
      re: new RegExp(re.source, "gi"),
      rule: (m) => ({
        kind: "year-day",
        month: 1,
        day: 1,
        ...(count(m[1] ?? m[2]) === 1 ? {} : { every: count(m[1] ?? m[2]) }),
      }),
    }),
  ),
  {
    re: /\b(?:on )?(?:the )?last day of (?:every|each) month\b/gi,
    rule: () => ({ kind: "month-last" }),
  },
  {
    re: /\b(?:(?:at )?(?:the )?end of (?:every|each) month|(?:every|each) month[- ]end|(?:every|each) last day of (?:the|every|each) month)\b/gi,
    rule: () => ({ kind: "month-last" }),
  },
  {
    re: /\b(?:(?:every|each) month|monthly) on (?:the )?last day\b/gi,
    rule: () => ({ kind: "month-last" }),
  },
  {
    re: new RegExp(`\\b(?:(?:every|each) month|monthly),? (?:on )?(?:the )?(${DAY_AFTER})`, "gi"),
    rule: (m) => monthDay(dayOf(m[1] as string)),
  },
  // "Every month on 8": a plain number needs "on", and nothing more after it.
  {
    re: new RegExp(
      `\\b(?:(?:every|each) month|monthly),? on (?:the )?(\\d{1,2})\\b${SCHEDULE_ENDS}`,
      "gi",
    ),
    rule: (m) => monthDay(Number(m[1])),
  },
  {
    re: new RegExp(
      `\\b(?:every|each) (?:(other|\\d+|${EN_NUMBER}) )?weeks? on (${WEEKDAY})s?\\b`,
      "gi",
    ),
    rule: (m) => ({
      kind: "weeks",
      every: count(m[1]?.toLowerCase()),
      weekday: weekday(m[2] as string),
    }),
  },
  {
    re: new RegExp(`\\b(?:every|each) (other )?(${WEEKDAY})s?\\b`, "gi"),
    rule: (m) => ({ kind: "weeks", every: m[1] ? 2 : 1, weekday: weekday(m[2] as string) }),
  },
  {
    re: new RegExp(`\\bweekly on (${WEEKDAY})s?\\b`, "gi"),
    rule: (m) => ({ kind: "weeks", every: 1, weekday: weekday(m[1] as string) }),
  },
  {
    re: new RegExp(`\\bfortnightly on (${WEEKDAY})s?\\b`, "gi"),
    rule: (m) => ({ kind: "weeks", every: 2, weekday: weekday(m[1] as string) }),
  },
  {
    re: new RegExp(`\\b(?:every|each) (?:(other|\\d+|${EN_NUMBER}) )?days?\\b`, "gi"),
    rule: (m) => ({ kind: "days", every: count(m[1]) }),
  },
  { re: new RegExp(DAILY.source, "gi"), rule: () => ({ kind: "days", every: 1 }) },
  // "Every morning at 8", "every evening at 7": every day. With a time after it, only "every" is the
  // rule's span, so the part of the day stays to place the time ("at 7" in the evening is 19:00);
  // with none ("take vitamins every morning"), the part of the day goes with the rule.
  {
    re: new RegExp(
      `\\b(?:every|each)(?=\\s+${PART_OF_DAY}\\s+(?:at\\s+\\d|\\d{1,2}(?::\\d{2}|\\s*[ap]\\.?m\\b)))|\\b(?:every|each)\\s+${PART_OF_DAY}\\b`,
      "gi",
    ),
    rule: () => ({ kind: "days", every: 1 }),
  },
  { re: /每个?月(?:最后一天|月?底)/g, rule: () => ({ kind: "month-last" }) },
  {
    re: new RegExp(`每个?月的?(${ZH_NUM})[日号]|(${ZH_NUM})[日号]每个?月`, "g"),
    rule: (m) => monthDay(chineseNumber((m[1] ?? m[2]) as string)),
  },
  {
    re: new RegExp(`每个?(?:(两|\\d+)周的?)?(?:周|星期|礼拜)(${ZH_DAY})`, "g"),
    rule: (m) => ({ kind: "weeks", every: count(m[1]), weekday: zhWeekday(m[2] as string) }),
  },
  {
    re: new RegExp(`隔周(?:周|星期|礼拜)?(${ZH_DAY})`, "g"),
    rule: (m) => ({ kind: "weeks", every: 2, weekday: zhWeekday(m[1] as string) }),
  },
  {
    re: /每([\d一二三四五六七八九十两]+)?天/g,
    rule: (m) => ({ kind: "days", every: m[1] ? chineseNumber(m[1]) : 1 }),
  },
  // 每隔一天 is every other day, one day between; 每隔三天 is read both ways, so it asks (below).
  { re: /每隔[一1]天/g, rule: () => ({ kind: "days", every: 2 }) },
];

// "Every one of them" and "weekly review notes" are ordinary words, not a rule shape.
const INTENT = new RegExp(
  `\\b(?:every|each)\\s+(?:(?:other|\\d+(?:st|nd|rd|th)?|first|last|${EN_NUMBER})\\s+)?(?:days?|weeks?|months?|years?|weekdays?|weekends?|${WEEKDAY})\\b|\\b(?:every|each)\\s+${PART_OF_DAY}\\b|\\bof\\s+(?:every|each)\\s+month\\b|\\b(?:every|each)\\s+quarter\\b|\\bquarterly\\b|\\bon\\s+weekdays\\b|\\b(?:weekly|monthly|fortnightly)\\s+on\\b|${DIGIT_DAY}\\s+monthly\\b${SCHEDULE_ENDS}|\\bmonthly,?\\s+${DIGIT_DAY}|\\b(?:every|each)\\s+${DIGIT_DAY}\\s+of\\s+the\\s+month\\b|每日${PAUSE_ZH}|每个?季度|每隔[\\d一二三四五六七八九十两]+天|每个?(?:天|周|星期|礼拜|月|年|[两\\d一二三四五六七八九十]+(?:天|周|个月|月|年))|隔周`,
  "i",
);
const blank = (text: string, start: number, end: number) =>
  // Dots prevent the date reader joining a time and date across the hidden rule.
  text.slice(0, start) + "·".repeat(end - start) + text.slice(end);

type RepeatOptions = ReadWhenOptions & {
  firstDate?: string;
  /** The task has a time of its own (Change repeat): a notice in hours is checked against it later. */
  taskHasTime?: boolean;
};

export function readRepeatWords(written: string, o: RepeatOptions): RepeatWords | Refused | null {
  const { words, back } = closeLead(written);
  const r = readClosed(words, o);
  if (!r || "refused" in r || words === written) return r;
  const spans = r.spans.map((s) => {
    const [start, end] = [back(s.start), back(s.end)];
    return { start, end, text: written.slice(start, end) };
  });
  return { ...r, spans };
}

function readClosed(text: string, o: RepeatOptions): RepeatWords | Refused | null {
  // Already accepted: never offer the live rule again, or read its scheduled date as a first date.
  if (withoutRepeat(text) !== text) return null;
  const links = [
    ...text
      .replace(/`[^`\n]*`|!\[\[[^\]\n]*\]\]|\(\[\[[^\]\n]*\]\]\)/g, "")
      .matchAll(/\[\[(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:\.md)?(?:[|#][^\]]*)?\]\]/g),
  ];
  let seen = text.replace(NOT_OWN, (m) => m.replace(/\S/g, "·"));
  if (
    /\bbiweekly\b|\bevery\s+\d+(?:st|nd|rd|th)\s+\w*day\b|双周|每隔(?![一1]天)[\d一二三四五六七八九十两]+天/i.test(
      seen,
    )
  )
    return { refused: AMBIGUOUS };
  if (
    /\bhourly\b|\b(?:every|each)\s+(?:\d+\s+)?hours?\b|每(?:[\d一二三四五六七八九十两]+)?小时/i.test(
      seen,
    )
  )
    return { refused: "Hourly repeats are not supported yet." };
  if (
    !INTENT.test(seen) &&
    !yearlyIntent(seen) &&
    !DAILY.test(seen) &&
    !/\b(?:every|each)\s+[\w.-]+\s+years?\b/i.test(seen) &&
    !WORKDAY.test(seen) &&
    !/每个?月的?(?:第|最后)/.test(seen) &&
    !MONTH_WEEKDAY.test(seen)
  )
    return null;
  // Two days of the month are two rules; reading one of them would drop the other without a word.
  if (
    new RegExp(
      `\\b(?:${DAY_FIRST}|\\d{1,2})\\s*(?:and|or|&|,|/)\\s*(?:the\\s+)?${DAY_FIRST}\\s+(?:(?:of\\s+)?(?:every|each)\\s+(?:(?:other|\\d+|${EN_NUMBER})\\s+)?months?\\b|monthly\\b)|\\b(?:(?:every|each)\\s+month|monthly),?\\s+(?:on\\s+)?(?:the\\s+)?${DAY_FIRST}\\s*(?:and|or|&|,|/)\\s*(?:the\\s+)?${DAY_FIRST}\\b`,
      "i",
    ).test(seen)
  )
    return { refused: "Use one repeat rule per task." };
  // Checked only once the words ask to repeat: a line naming two days and no repeat stays quiet.
  const accepted = o.firstDate ?? links[0]?.[1];
  if (accepted && (dayNumber(accepted) === null || links.some((l) => l[1] !== accepted)))
    return { refused: FIRST_DATE };
  if (/\bwhen\s+done\b|\bafter\s+(?:completion|completing|done)\b|完成后|做完后/i.test(seen))
    return { refused: "Repeats from completion are not supported yet." };
  if (BRACKET.test(seen)) return { refused: "A task with an earlier notice cannot repeat yet." };

  const matches: { start: number; end: number; rule: Rule | null }[] = [];
  for (const shape of shapes) {
    for (const m of seen.matchAll(shape.re)) {
      if (!matches.some((p) => m.index < p.end && m.index + m[0].length > p.start))
        matches.push({ start: m.index, end: m.index + m[0].length, rule: shape.rule(m) });
    }
  }
  // A bare week uses the explicit first date's weekday, as the imported Tasks form does.
  let bareMonth = false;
  if (!matches.length) {
    // The day comes from a date in the line; "every 2 months on the first Monday" names none.
    const m = new RegExp(
      `\\b(?:every|each) (\\d+|${EN_NUMBER}) months?\\b|每(${ZH_NUM})个月`,
      "i",
    ).exec(seen);
    if (m && !new RegExp(`\\b(?:${NTH})\\s+${WEEKDAY}`, "i").test(seen)) {
      bareMonth = true;
      const every = count(m[1] ?? m[2]);
      matches.push({
        start: m.index,
        end: m.index + m[0].length,
        rule: { kind: "month-day", day: 1, ...(every === 1 ? {} : { every }) },
      });
    }
  }
  let bareWeek = false;
  if (!matches.length) {
    const m = new RegExp(
      `\\b(?:every|each) (?:(other|\\d+|${EN_NUMBER}) )?weeks?\\b|每个?(?:周|星期|礼拜)${ZH_END}`,
      "i",
    ).exec(seen);
    if (m) {
      bareWeek = true;
      matches.push({
        start: m.index,
        end: m.index + m[0].length,
        rule: { kind: "weeks", every: count(m[1]?.toLowerCase()), weekday: 0 },
      });
    }
  }
  // Asking to repeat with no day, and nothing else in the line taken for one: say what to write.
  if (!matches.length) {
    const m = new RegExp(
      `\\b(?:every|each) ${MONTH_COUNT}months?\\b|\\b(?:every|each) quarter\\b|\\bquarterly\\b${SCHEDULE_ENDS}|每个?月${ZH_END}|每个?季度${ZH_END}`,
      "i",
    ).exec(seen);
    if (m) {
      const n = /quarter|季度/i.test(m[0]) ? 3 : count(m[1]);
      return { refused: `Say which day: every ${n > 1 ? `${n} months` : "month"} on the 15th` };
    }
  }
  if (matches.length !== 1)
    return { refused: matches.length > 1 ? "Use one repeat rule per task." : UNSUPPORTED };
  const match = matches[0];
  if (!match) return { refused: UNSUPPORTED };
  const rule = match.rule;
  if (
    !rule ||
    ("every" in rule &&
      (!Number.isInteger(rule.every ?? 1) || (rule.every ?? 1) < 1 || (rule.every ?? 1) > 999))
  )
    return { refused: UNSUPPORTED };
  const spans: RepeatSpan[] = [];
  const take = (start: number, end: number) => {
    spans.push({ start, end, text: text.slice(start, end) });
    seen = blank(seen, start, end);
  };
  // A hand-written marker is words, not a live identity. It goes with the accepted rule.
  const marker = /🔁\s*$/.exec(seen.slice(0, match.start));
  take(marker?.index ?? match.start, match.end);
  if (rule.kind === "weekdays" && rule.weekdays.length < 2) return { refused: UNSUPPORTED };
  if (INTENT.test(seen) || yearlyIntent(seen) || DAILY.test(seen)) return { refused: UNSUPPORTED };
  // "Every morning and evening" is twice a day: not one rule.
  if (
    new RegExp(
      `\\b(?:every|each)\\s+${PART_OF_DAY}\\s*(?:,|and|or|&|/)\\s*${PART_OF_DAY}\\b`,
      "i",
    ).test(text)
  )
    return { refused: UNSUPPORTED };
  if (
    new RegExp(
      `^\\s*(?:,|and|or|&|/|、|和|及|与)\\s*(?:${WEEKDAY}|(?:周|星期|礼拜)?${ZH_DAY})`,
      "i",
    ).test(seen.slice(match.end))
  )
    return { refused: AMBIGUOUS };

  // A reminder asked for as a length before the event is the notice before each occurrence (A4):
  // its words go with the rule, and never read as the first date or its time.
  let notice: Notice | undefined;
  const length = remindLengthIn(seen);
  if (length) {
    if (length.minutes !== undefined && length.minutes % 60 !== 0)
      return { refused: "A notice in minutes cannot repeat yet: say hours or days before." };
    if (length.at !== undefined && length.days !== 1)
      return { refused: "Say the day before at a time, or a number of days before." };
    notice =
      length.at !== undefined
        ? { dayBefore: length.at }
        : length.minutes !== undefined
          ? { hours: length.minutes / 60 }
          : { days: length.days as number };
    take(length.start, length.end);
  } else {
    // The notice as Pompom writes it after a rule, at the end after a comma: "every year on 13 Dec,
    // 20 days before", "每年12月13日续保，提前20天". Without "remind", only in that place.
    const own =
      /[,，]\s*(\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(days?|hours?)\s+(?:before|ahead|earlier)\s*[.。]?\s*$/i.exec(
        seen,
      ) ??
      /[,，、]\s*提前\s*([\d一二三四五六七八九十两]{1,3})\s*个?\s*(天|小时|钟头)\s*[.。]?\s*$/.exec(
        seen,
      );
    if (own) {
      const word = (own[1] ?? "").toLowerCase();
      const n = /^\d+$/.test(word)
        ? Number(word)
        : word === "a" || word === "an" || word === "one"
          ? 1
          : EN_NUMBERS.indexOf(word) >= 0
            ? EN_NUMBERS.indexOf(word) + 2
            : chineseNumber(word);
      if (!Number.isInteger(n) || n < 1 || n > 999) return { refused: UNSUPPORTED };
      notice = /^(?:days?|天)$/i.test(own[2] ?? "") ? { days: n } : { hours: n };
      take(own.index, own.index + own[0].length);
    }
  }

  const ending = /\b(?:until|ending)\b\s*|直到|截至/i.exec(seen);
  if (ending) {
    const tail = seen.slice(ending.index + ending[0].length);
    const end = readWhenPlaced(tail, o);
    if (
      !end ||
      "ambiguous" in end ||
      !end.named ||
      !end.fixed ||
      end.days !== 1 ||
      end.time ||
      tail.slice(0, end.at.start).trim() ||
      /\b(?:until|ending|or)\b|直到|截至|或|还是/i.test(tail)
    )
      return { refused: "Give one clear end date after until." };
    rule.until = end.date;
    take(ending.index, ending.index + ending[0].length + end.at.end);
  }

  const first = /\b(?:from|starting)\s+|从|📅\s*/i.exec(seen);
  if (first) seen = blank(seen, first.index, first.index + first[0].length);
  // Reading at midnight keeps a bare hour ambiguous even after its morning reading has passed.
  // Clock times only: a length ("for a minute", "half an hour") read from midnight would be a time
  // just after it (3 December 2026).
  const today = wall(+o.now, o.timeZone).slice(0, 10);
  const readOptions = {
    ...o,
    now: new Date(dueAt(today, "00:00", o.timeZone)),
    clockOnly: true,
  };
  if (rule.kind === "year-day") {
    // Invalid month/day pairs must refuse even if a valid time or another date follows them.
    const named = new RegExp(NAMED_DATE.source, "gi");
    const chinese = new RegExp(ZH_DATE.source, "g");
    for (const m of [...seen.matchAll(named), ...seen.matchAll(chinese)]) {
      const zh = ZH_DATE.exec(m[0]);
      const month = zh
        ? chineseNumber(zh[1] as string)
        : MONTHS.indexOf((new RegExp(MONTH, "i").exec(m[0])?.[0] ?? "").slice(0, 3).toLowerCase()) +
          1;
      const day = zh ? chineseNumber(zh[2] as string) : Number(/\d+/.exec(m[0])?.[0]);
      const date = new Date(Date.UTC(2000, month - 1, day));
      if (date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day)
        return { refused: "That month does not have that day." };
    }
  }
  const when = readWhenPlaced(seen, readOptions);
  if (when && "ambiguous" in when) return { refused: "Give one clear first date and time." };
  if (when && when.days > 1) return { refused: "Give just one first date." };
  if (
    first &&
    (!when?.named ||
      when.at.start < first.index + first[0].length ||
      seen.slice(first.index + first[0].length, when.at.start).trim())
  )
    return { refused: "Give a clear first date after from or starting." };
  if (rule.kind === "year-day") {
    if ((!when?.named || !when.fixed) && !accepted) return { refused: YEAR_DAY };
    const date = when?.named && when.fixed ? when.date : (accepted as string);
    rule.month = Number(date.slice(5, 7)) as typeof rule.month;
    rule.day = Number(date.slice(8, 10)) as typeof rule.day;
  }
  if (bareMonth && rule.kind === "month-day") {
    const date = when?.named ? when.date : accepted;
    if (!date)
      return {
        refused: `Say which day: every ${rule.every ? `${rule.every} months` : "month"} on the 15th`,
      };
    rule.day = Number(date.slice(8, 10)) as typeof rule.day;
  }
  if (accepted && when?.named && when.date !== accepted) return { refused: FIRST_DATE };
  // A day named without "from" is the first date too: "every Monday, review on 9 Nov"
  // (docs/reminders-review-plan.md, A2). "From" is needed only to say it plainly.
  const named = rule.kind !== "year-day" && !!when?.named;
  if (when) {
    let end = when.at.end;
    if (first && text.slice(end).startsWith("起")) end++;
    take(first?.index ?? when.at.start, end);
    if (when.timeAt) take(when.timeAt.start, when.timeAt.end);
    if (readWhenPlaced(seen, readOptions))
      return { refused: "Give one clear first date and time." };
  }
  const time = when?.time;
  const fixedYear = rule.kind === "year-day" && when?.fixed === "year";
  let firstDate = (first || named || fixedYear) && when ? when.date : today;
  // A yearless 29 February in the date reader means the next leap year. A yearly rule instead
  // visits February in every year, including the clamped 28th, even after "from".
  // "From" with a yearless date keeps that date (today included), as the other repeats do,
  // except 29 February, which the date reader places in the next leap year.
  const yearFrom =
    rule.kind === "year-day" && !!first && !!when && !(rule.month === 2 && rule.day === 29);
  if (rule.kind === "year-day" && !fixedYear && !yearFrom) firstDate = today;
  if (accepted) firstDate = accepted;
  if (bareWeek && rule.kind === "weeks")
    rule.weekday = new Date(`${firstDate}T00:00:00Z`).getUTCDay() as typeof rule.weekday;
  if (accepted || fixedYear || yearFrom || ((first || named) && rule.kind !== "year-day")) {
    if (!fitsRule(rule, firstDate)) return { refused: FIRST_DATE };
  } else {
    // The next matching day by itself, today included while its time, if any, is still ahead
    // (A2, 5 November 2026): a repeat written on its own day starts that day.
    if (time && dueAt(today, time, o.timeZone) <= +o.now) firstDate = nextDay(today);
    // The next matching calendar day, clamped at month end where needed.
    for (let n = 0; !fitsRule(rule, firstDate) && n < 3000; n++) firstDate = nextDay(firstDate);
    if (!fitsRule(rule, firstDate)) return { refused: FIRST_DATE };
  }
  if (rule.until && firstDate > rule.until)
    return { refused: "The repeat ends before its first date." };
  if (notice) {
    const refused = noticeRefusal(rule, notice, time ?? (o.taskHasTime ? "00:00" : undefined));
    if (refused) return { refused };
  }
  return {
    rule,
    firstDate,
    ...(time ? { time } : {}),
    spans: spans.sort((a, b) => a.start - b.start),
    explicitFirst: !!accepted || !!first || named || fixedYear,
    ...(accepted ? { acceptedDate: accepted } : {}),
    ...(notice ? { notice } : {}),
  };
}

/**
 * A first date not named, moved on to the first that fits from now: a line read as of when it was
 * typed and offered a day or more later (a kept chip after a reload, a line typed at 23:59) still
 * starts on its next matching day, never in the past (A2; the Claude review, 6 November 2026).
 */
export function startFrom(r: RepeatWords, now: number, timeZone: string): string {
  if (r.explicitFirst) return r.firstDate;
  const today = wall(now, timeZone).slice(0, 10);
  let day = r.firstDate < today ? today : r.firstDate;
  if (r.time && dueAt(day, r.time, timeZone) <= now) day = nextDay(day);
  // At most a few years to a supported calendar date, as the reading itself.
  for (let n = 0; !fitsRule(r.rule, day) && n < 3000; n++) day = nextDay(day);
  return day;
}

/**
 * Where repeat words are in a line, refused or not: a guard for the date offered once beside
 * refused ones (A5), which must leave every one of them whole ("every Monday when done" never
 * becomes "every [[Daily/…]] when done").
 */
const REPEAT_PHRASE = new RegExp(
  [
    String.raw`\b(?:every|each)\s+(?:other\s+|single\s+|\d+(?:st|nd|rd|th)?\s+|(?:first|second|third|fourth|last)\s+)?(?:\w+\s+)?(?:days?|weeks?|months?|years?|weekdays?|weekends?|${WEEKDAY}s?)\b`,
    String.raw`\b(?:bi)?(?:daily|weekly|fortnightly|monthly|yearly|annually)\b`,
    String.raw`\b(?:first|second|third|fourth|last)\s+${WEEKDAY}\s+of\s+(?:the|every|each)\s+month\b`,
    String.raw`每[^\s，,。；;]{0,4}?(?:天|日|周[一二三四五六日天]?|星期[一二三四五六日天]?|礼拜[一二三四五六日天]?|月|年)|双周|隔周`,
  ].join("|"),
  "giu",
);
export function repeatPhrases(text: string): string[] {
  return [...text.matchAll(REPEAT_PHRASE)].map((m) => m[0]);
}
