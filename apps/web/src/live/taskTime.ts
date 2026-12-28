// A task line's time as the task reader would find it, for what the editor draws and offers
// before the server answers (docs/task-reminder-offer-plan.md, part B): a time at the start
// (15:00), or a common time written in its words ("at 3pm", "3:30 pm", "8:00", 下午三点). Core's reader is the
// one that reminds; this only keeps the bell chip and Remind earlier from saying otherwise.

import { closedTime, LEAD_ENDS, LEAD_TIME } from "../../../../packages/core/src/tasks/lead-time.ts";
import { withoutRemindLength } from "../../../../packages/core/src/tasks/remind-words.ts";
import { withoutRepeat } from "../../../../packages/core/src/tasks/repeat.ts";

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
  十: 10,
};
const LEAD = new RegExp(`^(\\s*(?:!\\s*)?)(${LEAD_TIME})${LEAD_ENDS}`);
const zhNumber = (s: string): number | undefined => {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === "十") return 10;
  if (s.startsWith("十")) return 10 + (ZH_DIGITS[s.slice(1)] ?? 0);
  if (s.endsWith("十")) return (ZH_DIGITS[s[0] as string] ?? 0) * 10;
  if (s.length === 3 && s[1] === "十")
    return (ZH_DIGITS[s[0] as string] ?? 0) * 10 + (ZH_DIGITS[s[2] as string] ?? 0);
  return s.length === 1 ? ZH_DIGITS[s] : undefined;
};
const hm = (h: number, m: number) =>
  h > 23 || m > 59 ? undefined : `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

/** The time a task line names, or undefined: its words after the box, a bracket left out. */
export function timeInLine(words: string): string | undefined {
  return timeSpanInLine(words)?.time;
}

/**
 * The time a task line names and where it is in `words` (part C4, for its mark), or undefined. A
 * reminder bracket at the end is left out; "today" and "tonight" name the line's own day, as core
 * reads them.
 */
export function timeSpanInLine(
  written: string,
  /** The line's own day, when known: a day link to another day names that day, as core reads it. */
  day?: string,
): { time: string; from: number; to: number; lead: boolean } | undefined {
  // A repeat suffix is not words to read (docs/recurring-tasks-plan.md, section 4): blanked, as
  // core blanks it, so "every Monday" is no day and its date no date; the places stay.
  // A reminder asked for as a length ("remind me one day before") is blanked too, as core blanks
  // it (part D): it names no time of the event.
  const words = withoutRemindLength(withoutRepeat(written));
  // A link is read as the words it shows, as core reads it ("[[Bob|tomorrow]]" names a day), except
  // the day link a task is given, which names its own day, not another; an embed shows no words.
  const w = words
    .replace(/\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/g, (b) => " ".repeat(b.length))
    .replace(/!?\[\[([^\]\n]*)\]\]/g, (b, inner: string) => {
      if (b.startsWith("!")) return " ".repeat(b.length);
      const daily = /^(?:Daily\/)?(\d{4}-\d{2}-\d{2})$/.exec(inner)?.[1];
      // "follow up [[Daily/2026-10-01]] at 3pm" in another day's note names that earlier day.
      if (daily) return day === undefined || daily === day ? " ".repeat(b.length) : b;
      const bar = inner.indexOf("|");
      const hash = inner.indexOf("#");
      const shown =
        bar >= 0 ? inner.slice(bar + 1) : hash > 0 ? inner.slice(0, hash) : inner.slice(hash + 1);
      return ` ${shown}`.padEnd(b.length);
    });
  // Midnight in the words is already past at the start of the day it is read on, so core reads it
  // as the day after: no time on the line's own day.
  const at = (time: string | undefined, from: number, to: number, lead = false) =>
    time && (lead || time !== "00:00") ? { time, from, to, lead } : undefined;
  // Read from the words as written: a link blanked out before a time does not make it lead.
  // Before any blanking: a phrase blanked in front of a time does not make it lead (review).
  const lead = LEAD.exec(withoutRepeat(written));
  if (lead) {
    const from = (lead[1] as string).length;
    const [h, m] = closedTime(lead[2] as string)
      .split(":")
      .map(Number) as [number, number];
    return at(hm(h, m), from, lead[0].length, true);
  }
  // As core reads it: no time from words that name another day, or offer a choice.
  if (
    /\b(?:or|tomorrow|yesterday|next|this|mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\d{4}-\d{2}-\d{2}|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|或|还是|明天|后天|昨天|周[一二三四五六日天]|星期|礼拜|\d+[月号日]/i.test(
      w,
    )
  )
    return undefined;
  // A length that moves the day ("in 2 days", "one day before the trip", 两天后): core reads another
  // day, or none, so no time on the line's own day.
  if (
    /\b(?:in\s+(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:min(?:ute)?s?|h(?:ou)?rs?|days?|weeks?|months?|years?)|(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|the)\s+(?:days?|weeks?|months?|years?)\s+(?:before|after|later|ago|from|earlier|ahead))\b|[零一二两三四五六七八九十\d]+\s*个?\s*(?:天|日|周|星期|礼拜|月|年)\s*(?:后|前|以后|之后|以前)/i.test(
      w,
    )
  )
    return undefined;
  // A length tied to a clock time ("30 minutes before 3pm", "an hour after 9am"): core counts it from
  // the clock time (14:30, 10:00), so the editor draws none rather than the clock time itself
  // (Stream E's review, 4 December 2026). A length before other words ("an hour before the talk at
  // 3pm") leaves the clock time alone, as in core.
  if (
    /\b(?:\d+(?:\.\d+)?\s*|(?:an?|half\s+an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:a\s+)?few|several|(?:a\s+)?couple\s+of)\s+)(?:min(?:ute)?s?|h(?:ou)?rs?)\s+(?:before|after|from|since)\s+(?:\d|noon\b|midday\b|midnight\b)/i.test(
      w,
    )
  )
    return undefined;
  const tonight = /\btonight\b|今晚/i.test(w);
  const en = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/i.exec(w);
  // Two times in the words: core may read either, or neither beside a day link, so no mark.
  const times = new Set(
    [
      /\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?(?![a-z])/gi,
      /(?<![\d:：])\d{1,2}[:：]\d{2}(?![\d:：])/g,
      /[零一二两三四五六七八九十\d]{1,3}点/g,
      /(?<=\bat\s+)\d{1,2}(?![\d:：])/gi,
    ].flatMap((re) => [...w.matchAll(re)].map((m) => m.index)),
  );
  if (times.size > 1) return undefined;
  if (en) {
    let h = Number(en[1]) % 12;
    if ((en[3] as string).toLowerCase() === "p") h += 12;
    return at(hm(h, Number(en[2] ?? 0)), en.index, en.index + en[0].length);
  }
  // A colon time with no am or pm is the 24-hour clock (21 October 2026), unless a day part
  // says otherwise: 晚上8:00, "tonight 8:00" and "8:00 in the evening" are 20:00.
  const colon =
    /(凌晨|清晨|早晨|早上|上午|中午|午后|下午|傍晚|晚上|夜里|夜间|晚|夜|早)?\s?(?<![\d:：])(\d{1,2})[:：](\d{2})(?![\d:：])/.exec(
      w,
    );
  if (colon) {
    let h = Number(colon[2]);
    const part =
      colon[1] ??
      /\b(morning|afternoon|evening|night)\b/i.exec(w)?.[1] ??
      (tonight ? "night" : undefined);
    if (part && h >= 1 && h < 12) {
      if (/^(?:午后|下午|傍晚|晚上|晚|afternoon|evening|night)$/i.test(part)) h += 12;
      else if (part === "中午" && h < 6) h += 12;
      else if (/^(?:夜里|夜间|夜)$/.test(part) && h > 5) h += 12;
    }
    return at(
      hm(h, Number(colon[3])),
      colon.index + colon[0].search(/\S/),
      colon.index + colon[0].length,
    );
  }
  // Minutes as core reads them: 半, with 分, two digits, or 二十 to 五十九; nothing else may follow
  // ("三点3", "三点一刻" are not read here).
  const zh =
    /(上午|早上|早|中午|下午|晚上|晚)?([零一二两三四五六七八九十\d]{1,3})点(?:(半)|([零一二三四五六七八九十\d]{1,3})分|(\d{2})|([二三四五]十[一二三四五六七八九]?))?(?![\d零一二两三四五六七八九十])/.exec(
      w,
    );
  if (zh) {
    let h = zhNumber(zh[2] as string);
    if (h === undefined) return undefined;
    const part = zh[1] ?? (tonight ? "晚" : undefined);
    // 八点 alone could be morning or evening: core reads two times, so no mark is drawn.
    if (!part && h >= 1 && h <= 12) return undefined;
    if (part && /下午|晚/.test(part) && h < 12) h += 12;
    if (part === "中午" && h < 11) h += 12;
    const m = zh[3] ? 30 : (zhNumber(zh[4] ?? zh[5] ?? zh[6] ?? "0") ?? 0);
    return at(hm(h, m), zh.index, zh.index + zh[0].length);
  }
  return undefined;
}

/** A bracket's day and time, if it is a real day and time. */
export function bracketMoment(
  day: string,
  h?: string,
  m?: string,
): { day: string; time: string } | undefined {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d)
    return undefined;
  const time = h === undefined ? "09:00" : hm(Number(h), Number(m ?? 0));
  return time ? { day, time } : undefined;
}
