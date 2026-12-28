// What the story card says about a repeating task (docs/recurring-tasks-plan.md, section 7), in
// plain words: read from the line and the note in the browser, with the same rules core uses.
import { ADDRESS_IN_LINE } from "@pompom/core/address-end";
import { describeLong, describeNotice } from "../../../../packages/core/src/tasks/repeat.ts";
import {
  CHECKBOX,
  isLaterOccurrence,
  repeatOfLine,
} from "../../../../packages/core/src/tasks/repeat-line.ts";

/** Words that ask for a repeat, in English and Chinese. */
export const REPEAT_WORDS =
  /\b(every|each (day|week|month|year)|daily|weekly|monthly|yearly|annually)\b|每(?:天|日|周|星期|礼拜|两周|月|年)|隔周/i;

/** A link ("[[Daily/2026-12-27|…]]"), an address and code: their words are not the task's own. */
const NOT_OWN_WORDS = new RegExp(
  String.raw`\[\[[^[\]\n]*\]\]|\]\([^()\n]*\)|${ADDRESS_IN_LINE}|[\w.+-]{1,64}@[\w-]|(\x60{1,3})[^\x60\n]*\1`,
  "g",
);
const asksRepeat = (text: string) => REPEAT_WORDS.test(text.replace(NOT_OWN_WORDS, " "));

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Mon 2 Nov". */
export function dayWords(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

/** "Sun 13 Dec 2026": the next date named in full, as the card's rule line has it. */
export function fullDayWords(day: string): string {
  return `${dayWords(day)} ${day.slice(0, 4)}`;
}

/** The task's day: the first link to a later day's daily note, or the daily note's own day. */
function dayOfTask(text: string, noteDay: string | undefined): string | undefined {
  const link = /\[\[(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:[|#][^\]]*)?\]\]/.exec(text)?.[1];
  if (!link) return noteDay;
  return !noteDay || link > noteDay ? link : noteDay;
}

export interface StoryInput {
  /** The note's lines, and which one (from 1) the task is on. */
  lines: string[];
  line: number;
  /** The `repeating-tasks` piece. */
  on: boolean;
  noteDay?: string | undefined;
  /** The line has a reminder on the card (a time and a day): these words follow it. */
  withReminder: boolean;
  /** A blue chip offering a repeat shows on the line. */
  offered: boolean;
  /** Why the line's repeat words cannot be taken (A5), when the editor shows a reason. */
  refused?: string | undefined;
}

/**
 * The card's words about a task line's repeat, or null when there is nothing to say. With a
 * reminder, they follow "Reminder at 09:00 on Mon 2 Nov."; without one, they stand alone.
 */
export function repeatStory(o: StoryInput): string | null {
  const text = o.lines[o.line - 1] ?? "";
  const box = CHECKBOX.exec(text);
  if (!box) return null;
  if (!o.on)
    return o.withReminder && asksRepeat(text)
      ? "It does not repeat: repeating tasks are switched off."
      : null;
  const repeat = text.includes("🔁") ? repeatOfLine(text).repeat : null;
  if (!repeat) {
    if (!o.withReminder || !asksRepeat(text)) return null;
    // A refusal says its own reason, never the general sentence (docs/reminders-review-plan.md,
    // Part C).
    if (o.refused) return `Its words ask to repeat, but it does not: ${lower(o.refused)}`;
    // The offer may not have come yet (a line not typed is asked about at rest): said so that it
    // holds either way.
    return o.offered
      ? "Its words ask to repeat. The blue chip makes it repeat."
      : "Its words ask to repeat. When Pompom can read them, a blue chip offers it; say “every Monday” or “每周一”.";
  }
  const lang = /[㐀-鿿]/.test(text.slice(repeat.at.start)) ? "zh" : "en";
  // With its notice before each one, as the suffix says it (docs/reminders-review-plan.md, A4).
  const long = `${describeLong(repeat.rule, lang)}${repeat.notice ? `${lang === "zh" ? "，" : ", "}${describeNotice(repeat.notice, lang)}` : ""}`;
  if (box[2] !== " ") {
    // The next one written for it: the soonest later occurrence in the note.
    let next: { day: string; below: boolean } | null = null;
    o.lines.forEach((other, i) => {
      if (i === o.line - 1 || !isLaterOccurrence(other, repeat)) return;
      const day = repeatOfLine(other).repeat?.scheduled as string;
      if (!next || day < next.day) next = { day, below: i === o.line };
    });
    const found = next as { day: string; below: boolean } | null;
    return found
      ? `Done for ${dayWords(repeat.scheduled)}. The next one is on ${dayWords(found.day)}${found.below ? ", the line below" : ""}.`
      : repeat.rule.until
        ? "Series finished"
        : `Done for ${dayWords(repeat.scheduled)}. Repeats ${long}.`;
  }
  // The rule, the next date and the notice, each named (Part C): "Every year on 13 Dec · next Sun
  // 13 Dec 2026 · notice 20 days before".
  // Next is the series' own date; a line due on another day (a daily note before it, a move) says
  // that day first, so the rule and its next date never disagree.
  const day = dayOfTask(text.slice(0, repeat.at.start), o.noteDay) ?? repeat.scheduled;
  const due = day !== repeat.scheduled ? `Due ${dayWords(day)}. ` : "";
  const rule = describeLong(repeat.rule, lang);
  const notice = repeat.notice
    ? ` · ${lang === "zh" ? "" : "notice "}${describeNotice(repeat.notice, lang)}`
    : "";
  return `${due}${rule.charAt(0).toUpperCase()}${rule.slice(1)} · next ${fullDayWords(repeat.scheduled)}${notice}. Ticking it writes the one after.`;
}

/** A reason as the middle of a sentence: its first letter small, unless a name or "I". */
const lower = (why: string) =>
  /^(?:Pompom|I\b)/.test(why) ? why : `${why.charAt(0).toLowerCase()}${why.slice(1)}`;
