// A reminder asked for as a length of time before the event, in a task's words: "remind me one day
// before", "remind 2 hours earlier", 提前一天提醒我, 前一天提醒 (docs/task-reminder-offer-plan.md,
// part D). Its words name no day or time of the event, so every reader of the event's day and time
// (core's task reader, part A's offer and the editor's mark) reads the line with them blanked, in
// place, so the places of the other words stay. Imports nothing: the editor uses it too.

const EN_NUMBER = "\\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
const EN_UNIT = "min(?:ute)?s?|h(?:ou)?rs?|days?|weeks?";
const EN_LENGTH = `(?:(?:${EN_NUMBER})\\s+(?:${EN_UNIT})|half\\s+an\\s+hour|the\\s+(?:day|night|week))`;
/** "remind me one day before", "remind 2 hours earlier", "remind me the day before". */
const EN = new RegExp(
  `\\bremind(?:\\s+me)?\\s+${EN_LENGTH}\\s+(?:before|earlier|early|ahead)\\b(?:\\s+at\\s+\\d{1,2}(?::\\d{2})?(?:\\s*[ap]\\.?m\\.?(?![a-z]))?)?`,
  "gi",
);

const ZH_NUMBER = "[零一二两三四五六七八九十\\d]{1,3}|半";
const ZH_UNIT = "分钟|小时|钟头|天|日|周|星期|礼拜";
/** 提醒我, or 提醒 with nothing after it: not 提醒小王, a reminder for someone else. */
const ZH_OWN = "提醒(?:我|(?=$|[\\s，。；;,.!！^]))";
/** 提前一天提醒我, 提前两个小时提醒, 提前半小时提醒我, 前一天提醒我, 前一晚提醒. */
const ZH = new RegExp(
  `(?:提前\\s*(?:${ZH_NUMBER})\\s*个?\\s*(?:${ZH_UNIT})|前一(?:天|晚))\\s*${ZH_OWN}`,
  "g",
);

/** The words with a reminder asked for as a length of time blanked out, each place kept. */
export function withoutRemindLength(text: string): string {
  if (!/remind|提醒/i.test(text)) return text;
  // With its own time ("the day before at 6pm"), that time goes too: it is the notice's, not the event's.
  const r = remindLengthIn(text);
  if (r) text = text.slice(0, r.start) + " ".repeat(r.end - r.start) + text.slice(r.end);
  return text.replace(EN, (m) => " ".repeat(m.length)).replace(ZH, (m) => " ".repeat(m.length));
}

/** A length asked for before the event: whole days (kept at a time of day) or minutes on the clock. */
export interface RemindLength {
  /** Where the words are, to take them out on accepting. */
  start: number;
  end: number;
  days?: number;
  minutes?: number;
  /** The notice's own time of day, when the words give one ("the day before at 6pm", "the night before"). */
  at?: string;
}

const EN_WORDS: Record<string, number> = {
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
  eleven: 11,
  twelve: 12,
};
const ZH_DIGITS: Record<string, number> = {
  零: 0,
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
function zhNumber(s: string): number | undefined {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === "十") return 10;
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m)
    return (m[1] ? (ZH_DIGITS[m[1]] as number) : 1) * 10 + (m[2] ? (ZH_DIGITS[m[2]] as number) : 0);
  return s.length === 1 ? ZH_DIGITS[s] : undefined;
}

const two = (n: number) => String(n).padStart(2, "0");

/**
 * The length a task's words ask to be reminded before the event, and where it is; undefined when
 * there is none, or when it is not plainly about the event ("remind me 2 days before the deadline",
 * where the words after it name another moment).
 */
export function remindLengthIn(text: string): RemindLength | undefined {
  if (!/remind|提醒/i.test(text)) return undefined;
  const en = new RegExp(
    `\\bremind(?:\\s+me)?\\s+(?:(${EN_NUMBER})\\s+(${EN_UNIT})|(half\\s+an\\s+hour)|the\\s+(day|night|week))\\s+(?:before|earlier|early|ahead)\\b`,
    "i",
  ).exec(text);
  if (en) {
    let end = en.index + en[0].length;
    const after = text.slice(end);
    // "the day before at 6pm": the notice's own time.
    let at: string | undefined;
    const time =
      /^\s+at\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])|^\s+at\s+(\d{1,2}):(\d{2})(?![\d:])/i.exec(
        after,
      );
    if (time) {
      let h = Number(time[1] ?? time[4]);
      const min = Number(time[2] ?? time[5] ?? 0);
      if (time[3]) h = (h % 12) + (time[3].toLowerCase() === "p" ? 12 : 0);
      if (h > 23 || min > 59) return undefined;
      at = `${two(h)}:${two(min)}`;
      end += time[0].length;
    }
    // Words after it that name what it is before: not the event's length.
    if (
      /^\s+(?!at\b)[a-z]/i.test(text.slice(end)) &&
      !/^\s+(?:and|then|please)\b/i.test(text.slice(end))
    )
      return undefined;
    const r: RemindLength = { start: en.index, end };
    if (en[3]) r.minutes = 30;
    else if (en[4]) {
      const unit = en[4].toLowerCase();
      r.days = unit === "week" ? 7 : 1;
      if (unit === "night" && !at) at = "20:00";
    } else {
      const n = /^\d+$/.test(en[1] as string)
        ? Number(en[1])
        : EN_WORDS[(en[1] as string).toLowerCase()];
      if (!n) return undefined;
      const unit = (en[2] as string).toLowerCase();
      if (unit.startsWith("m")) r.minutes = n;
      else if (unit.startsWith("h")) r.minutes = n * 60;
      else if (unit.startsWith("w")) r.days = n * 7;
      else r.days = n;
    }
    if (at) {
      if (r.minutes !== undefined) return undefined;
      r.at = at;
    }
    return r;
  }
  const zh = new RegExp(
    `(?:提前\\s*(${ZH_NUMBER})\\s*个?\\s*(${ZH_UNIT})|前一(天|晚))\\s*${ZH_OWN}`,
  ).exec(text);
  if (!zh) return undefined;
  const r: RemindLength = { start: zh.index, end: zh.index + zh[0].length };
  if (zh[3]) {
    r.days = 1;
    if (zh[3] === "晚") r.at = "20:00";
    return r;
  }
  const unit = zh[2] as string;
  if (zh[1] === "半") {
    if (unit === "小时" || unit === "钟头") r.minutes = 30;
    else return undefined;
    return r;
  }
  const n = zhNumber(zh[1] as string);
  if (!n) return undefined;
  if (unit === "分钟") r.minutes = n;
  else if (unit === "小时" || unit === "钟头") r.minutes = n * 60;
  else if (unit === "天" || unit === "日") r.days = n;
  else r.days = n * 7;
  return r;
}
