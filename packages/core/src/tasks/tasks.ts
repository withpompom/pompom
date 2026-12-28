// Tasks (step 18). A task is a checkbox line in a note. Its day is the daily note it sits in, or the
// first link in its line that resolves to a daily note, read through a resolver the caller gives:
// the whole vault's for Pompom's own screens, only what the terminal may see for the terminal. A
// time at the start of its text, such as 09:00, is when it is due. Nothing is stored: tasks are read
// from each note's current text, so a list never shows a task as it was.

import { createHash } from "node:crypto";
import { type LinkRef, parseNote } from "../markdown/parse.ts";
import { wordsFrom } from "../markdown/properties-at.ts";
import { dueAt, macZone } from "./clock.ts";
import { readWhen, readWhenPlaced } from "./dates.ts";
import { closedTime, LEAD_ENDS, LEAD_TIME } from "./lead-time.ts";
import { withoutRemindLength } from "./remind-words.ts";
import { noticeMoment, readRepeat, stripRepeat, withoutRepeat } from "./repeat.ts";
import { CHECKBOX } from "./repeat-line.ts";
import { clockTimes } from "./unsure.ts";

export interface Task {
  path: string;
  /** The task's line, counted from 1 as the editor and the parser count them. */
  line: number;
  /** The line exactly as written. */
  source: string;
  /** The task's words, as the parser reads them. */
  text: string;
  done: boolean;
  /** YYYY-MM-DD, from the daily note it is in or a link to one. */
  day?: string;
  /** HH:MM, from the start of its words. */
  time?: string;
  /** Its block id, if its line ends with `^id`. */
  block?: string;
  /**
   * When to be reminded, from a bracket at the line's end as Obsidian's Reminder plugin writes it,
   * `(@2026-10-20 09:00)`, or `(@2026-10-20)` for 09:00 (docs/task-reminder-offer-plan.md, part B).
   * Its words (`text`) are read without it.
   */
  remind?: { day: string; time: string };
  /**
   * Set when `remind` is worked out from the repeat suffix's notice ("20 days before"), not
   * written as a bracket (docs/reminders-review-plan.md, A4): nothing in the line to take out.
   */
  remindFromRepeat?: true;
  /**
   * Marked to interrupt a Focus: its words start with `!`, as `- [ ] !14:30 Call the bank`. Not a
   * priority: tasks are never ranked by it.
   */
  important?: boolean;
}

const DAILY = /^Daily\/(\d{4})-(\d{2})-(\d{2})\.md$/;

/** The day a daily note's path names, if it is a real calendar day. */
export function dayOfPath(path: string): string | undefined {
  const m = DAILY.exec(path);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d)
    return undefined;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * The day a link names when it reaches no note: the path of a daily note not made yet, or the bare
 * date (15 December 2026: such a task had no day until that note was made, and nothing said so).
 */
export function dayOfUnmade(target: string): string | undefined {
  const path = `${target.trim().replace(/\.md$/i, "")}.md`;
  return dayOfPath(path.includes("/") ? path : `Daily/${path}`);
}

/**
 * The day a link gives a task, from its target and the note it reaches, if any: a daily note's day, or
 * the day it names while nothing answers to it. Another note with a date for its name is no day.
 */
export const dayOfLink = (target: string, to: string | undefined): string | undefined =>
  to ? dayOfPath(to) : dayOfUnmade(target);

/**
 * Whether a link in a task's line is one back to where the task was added from, `([[Note]])`: it says
 * where it came from, never when it is due (a task added from tomorrow's note into today's).
 */
export const isLinkBack = (line: string, l: Pick<LinkRef, "raw">): boolean =>
  line.includes(`([[${l.raw}]])`);

export const dailyPathOf = (day: string) => `Daily/${day}.md`;

const LEAD = new RegExp(`^(${LEAD_TIME})${LEAD_ENDS}`);
const LEAD_AND_SPACE = new RegExp(`${LEAD.source}\\s*`);
const LEAD_ALONE = new RegExp(`^${LEAD_TIME}(?!\\d)\\s*`);

/**
 * A task's words as shown: without its `!` mark and the time at its start, both shown apart, and
 * without a repeat suffix, shown as its mark (docs/recurring-tasks-plan.md, section 7).
 */
export const wordsOf = (text: string) =>
  stripRepeat(text).replace(/^!\s*/, "").replace(LEAD_AND_SPACE, "");

/**
 * A time at the start of a task's words: `9:00`, `09:00` or `15: 25`, as HH:MM. Not `3:30 pm`: with its am or pm
 * it is the words' time, read with them (the cloud's random testing, 22 October 2026).
 */
export function timeOf(text: string): string | undefined {
  text = withoutRepeat(text);
  const m = LEAD.exec(text);
  if (!m) return undefined;
  const [hour = "", minute = ""] = closedTime(m[1] as string).split(":");
  const h = Number(hour);
  const min = Number(minute);
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, "0")}:${minute}`;
}

/** Times read from words, remembered by words, day and zone: the reader is slow, the answer fixed. */
type WordTime = { time: string; at: { start: number; end: number } | undefined };
const WORD_TIMES = new Map<string, WordTime | undefined>();

/**
 * A time written anywhere in a task's words, such as "at 2:48 pm" or 下午三点, for a task due on
 * `day`: read by the same reader as the command bar, as if at the start of that day. Nothing when
 * the words name another day ("tomorrow at 3pm" in today's note), could mean two times, or have none.
 */
export function timeInWords(
  text: string,
  day: string,
  zone: string = macZone(),
): string | undefined {
  return wordTime(text, day, zone)?.time;
}

function wordTime(text: string, day: string, zone: string): WordTime | undefined {
  // A repeat suffix and a reminder asked for as a length ("remind me one day before") name no time
  // of the event (part D): blanked, so they never make the event's own time unreadable.
  text = withoutRemindLength(withoutRepeat(text));
  const key = `${zone}\0${day}\0${text}`;
  if (WORD_TIMES.has(key)) return WORD_TIMES.get(key);
  const got = readTimeInWords(text, day, zone);
  if (WORD_TIMES.size >= 50_000) WORD_TIMES.delete(WORD_TIMES.keys().next().value as string);
  WORD_TIMES.set(key, got);
  return got;
}

/**
 * Words that count from now rather than name a clock: "now", "2 hours from now", "an hour later",
 * "after 2 hours", "within the hour", "in a few minutes". Minutes or hours before past, to or after
 * a number ("5 minutes past 3") are a clock.
 */
function fromNow(words: string): boolean {
  if (/\b(?:now|later|ago|within)\b/i.test(words)) return true;
  const units =
    /\b(?:minutes?|mins?|hours?|hrs?)\b(?!\s+(?:past|to|before|after)\s+(?:\d|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midday|midnight)\b))/i;
  return units.test(words);
}

function readTimeInWords(text: string, day: string, zone: string): WordTime | undefined {
  let r: ReturnType<typeof readWhenPlaced>;
  try {
    // Clock times only: a length of time ("a second", "half an hour") read from the day's start
    // would be a time just after midnight (3 December 2026).
    r = readWhenPlaced(text, {
      now: new Date(dueAt(day, "00:00", zone)),
      timeZone: zone,
      clockOnly: true,
    });
  } catch {
    return undefined;
  }
  if (!r || "ambiguous" in r || !r.time || r.date !== day) return undefined;
  // Words counted from now ("now", "in 2 hours", 两小时后) name no clock time for a task: read
  // from the start of its day they gave 00:00 or 02:00, a false "late" and a bell (3 December
  // 2026). The words read are looked at: chrono-node counts "now", "2 hours from now", "an hour
  // later" or "in a few minutes" from the start of the day whatever the hour (dates.ts,
  // chronoPieces), so a reading with no clock in it is dropped ("5 minutes past 3" keeps its
  // clock). Pompom's own readers ("in 2 hours", 两小时后) count from the hour given: the same
  // words read from noon move, while a clock time stays (after noon, on the next day).
  // Both readings are clock-only (main's task lengths, 4 December 2026), so a length tied to a clock
  // keeps it ("leave 30 minutes before 3pm" 14:30, "leave an hour before the talk at 3pm" 15:00); the
  // noon re-read now only catches a bare time settled differently ("at 12"), and fromNow with
  // clockOnly is what drops words counted from now.
  if (fromNow((r.matchedTime ?? r.matched).trim())) return undefined;
  let noon: ReturnType<typeof readWhen>;
  try {
    noon = readWhen(text, {
      now: new Date(dueAt(day, "12:00", zone)),
      timeZone: zone,
      clockOnly: true,
    });
  } catch {
    return undefined;
  }
  // "At 12" read from noon could be noon or midnight: a choice is no sign the time moved.
  if (!noon) return undefined;
  if ("ambiguous" in noon) {
    if (!noon.choices.some((c) => c.time === r.time)) return undefined;
  } else if (noon.time !== r.time) return undefined;
  // Words that offer a choice ("9am or 10am", 三点或四点): no guess.
  if (/\bor\b|或|还是/i.test(text)) {
    const now = new Date(dueAt(day, "00:00", zone));
    const blank = (t: string, f: { start: number; end: number }) =>
      t.slice(0, f.start) + " ".repeat(f.end - f.start) + t.slice(f.end);
    // The clock time's own place, kept so every place found after it is a place in the line.
    const said = r.matchedTime ?? r.matched;
    const from = text.indexOf(said);
    const clock = { start: Math.max(0, from), end: Math.max(0, from) + said.length };
    let rest = from >= 0 ? blank(text, clock) : text.replace(said, " ");
    const other = readWhen(rest, { now, timeZone: zone, clockOnly: true });
    if (other && ("ambiguous" in other || other.time)) return undefined;
    // A length is a choice against the clock time only when an "or" joins the two ("9am or in an
    // hour", "9am or maybe in an hour", 下午三点或者半小时后, "in an hour or 9am"). An "or" elsewhere
    // in the line leaves the time alone: "Call Ann or Tom at 3pm about a second test machine",
    // 和小王或小李下午三点开会，半小时后结束 (Claude's bug hunt, 4 December 2026), as does a length that
    // says how long: "takes an hour or so", "an hour or two of reading at 7pm" (review round 2).
    const joined =
      /^[\s,，、]*(?:or|或者?|还是)[\s,，、]*(?:(?:maybe|perhaps|possibly)[\s,，、]*)?(?:(?:in|after)\s*)?$/i;
    for (let i = 0; i < 5; i++) {
      const length = readWhenPlaced(rest, { now, timeZone: zone });
      if (!length) break;
      if ("ambiguous" in length) return undefined;
      if (!length.time) break;
      if (from >= 0) {
        const between =
          length.at.start >= clock.end
            ? text.slice(clock.end, length.at.start)
            : length.at.end <= clock.start
              ? text.slice(length.at.end, clock.start)
              : undefined;
        if (between !== undefined && joined.test(between)) return undefined;
      }
      rest = blank(rest, length.at);
      if (length.timeAt) rest = blank(rest, length.timeAt);
    }
  }
  // Only keep a place that does not take a date with it.
  return { time: r.time, at: r.timeAt ?? (r.named ? undefined : r.at) };
}

const SHOWN_WORDS = new Map<string, string>();

/** For a row with a time beside it. Keep the task itself exactly as it was read. */
export function withoutTaskTime(text: string, day: string | undefined, time: string): string {
  const zone = macZone();
  const key = `${zone}\0${day}\0${time}\0${text}`;
  const kept = SHOWN_WORDS.get(key);
  if (kept !== undefined) return kept;
  const bang = /^!\s*/.exec(text)?.[0] ?? "";
  const words = text.slice(bang.length);
  const shown = bang + besideTime(words, day, time, zone);
  if (SHOWN_WORDS.size >= 50_000) SHOWN_WORDS.delete(SHOWN_WORDS.keys().next().value as string);
  SHOWN_WORDS.set(key, shown);
  return shown;
}

// Check the whole place the reader found. A sum or a range can have the right time too.
const PLAIN_CLOCK =
  /^(?:at\s+)?(?:noon|midday|\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|(?:凌晨|早上|上午|中午|下午|晚上)?\s*(?:\d{1,2}[:：]\d{2}|[\d零〇一二两三四五六七八九十]{1,3}[点时時]钟?(?:半|[一三]刻|[\d零〇一二两三四五六七八九十]{1,3}分?)?))$/i;
const ZONE_AFTER = /^\(?(?:UTC|GMT|CET|CEST|[ECMP][SD]T)\b/i;
// A bare hour elsewhere may name a second time.
const OTHER_HOUR =
  /\b(?:at|by|before|after|from|until|till|around|about)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const BEFORE_TIME =
  /\b(?:by|before|after|from|until|till|to|since|around|about|between|past|for|of|than|is|was|are|be|and|not|on|in|only|near|approx\.?|circa)$|[约前后起到至差于是为定改排晚早不和与:：/~～&+=\p{Pd}]$/iu;
const AFTER_TIME =
  /^(?:(?:to|till|until|and|sharp|onwards?|ish|or|o['’]?clock|hrs?|h|latest|at the latest|at the earliest|on the dot|exactly|precisely)\b|[前后起到至差的整准多许和与&+/~～\p{Pd}]|[以之][前后]|左右)/iu;

function besideTime(text: string, day: string | undefined, time: string, zone: string): string {
  // A time the words start with has always stood apart, whatever follows it, unless what follows
  // needs it ("14:00 to 16:00 shift").
  const first = LEAD_ALONE.exec(text)?.[0];
  if (first && timeOf(text) === time) {
    const rest = text.slice(first.length).replace(/^[,，]\s*/, "");
    return AFTER_TIME.test(rest) || ZONE_AFTER.test(rest) || !/[\p{L}\p{N}]/u.test(rest)
      ? text
      : rest;
  }
  if (/[[\]`"“”‘’'「」『』]|\bor\b|或|还是|:\/\//i.test(text)) return text;
  const clocks = clockTimes(text.replaceAll("：", ":"), true);
  if (clocks.length !== 1 || !clocks[0]?.has(time)) return text;
  const read = day ? wordTime(text, day, zone) : undefined;
  if (read?.time !== time || !read.at) return text;
  const { start, end } = read.at;
  const said = text.slice(start, end).trim();
  if (!PLAIN_CLOCK.test(said)) return text;

  const left = text.slice(0, start).trimEnd();
  if (/[现正]在$/.test(left)) return text;
  let before = left.replace(/(?:\bat|@|在)$/i, "").trimEnd();
  let after = text.slice(end).trimStart();
  if (
    OTHER_HOUR.test(`${before} ${after}`) ||
    BEFORE_TIME.test(before) ||
    AFTER_TIME.test(after) ||
    ZONE_AFTER.test(after) ||
    (/\.m$/i.test(said) && /^\.\s+\S/.test(after)) ||
    (/[（(]$/.test(before) && /^[）)]/.test(after)) ||
    (/\b(?:the|a|my|our)$/i.test(before) && /^[\p{L}\p{N}]/u.test(after))
  )
    return text;

  before = before.replace(/[,，]$/, "").trimEnd();
  if (!before) after = after.replace(/^[,，]\s*/, "");
  const gap = text.slice(before.length, text.length - after.length);
  const space = before && after && /^\s|\s$/.test(gap) && !/^[,.;:!?)\]，。；：！？）]/.test(after);
  const shown = before + (space ? " " : "") + after;
  return /[\p{L}\p{N}]/u.test(shown) ? shown : text;
}

/** A reminder bracket at the end of a line, before a block anchor: `(@2026-10-20 09:00)`. */
export const BRACKET =
  /\s*\(@(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?\)(?=\s*(?:\^[A-Za-z0-9-]+)?\s*$)/;
const ANY_BRACKET = /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/g;

/**
 * A line's reminder bracket, read: its day and time (09:00 when it has none), and the words without
 * it. Only one bracket, at the end: a second, or one elsewhere, is plain text.
 */
export function bracketOf(text: string): { remind?: { day: string; time: string }; words: string } {
  const seen = withoutRepeat(text);
  const m = BRACKET.exec(seen);
  if (!m || (seen.match(ANY_BRACKET)?.length ?? 0) !== 1) return { words: text };
  const day = m[1] as string;
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d)
    return { words: text };
  const h = m[2] === undefined ? 9 : Number(m[2]);
  const min = m[3] === undefined ? 0 : Number(m[3]);
  if (h > 23 || min > 59) return { words: text };
  const time = `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  // The masked suffix is spaces too. Trim only the real whitespace before the bracket,
  // keeping the original suffix in the task's words.
  const start = m.index + m[0].indexOf("(@");
  return {
    remind: { day, time },
    words: (text.slice(0, start).trimEnd() + text.slice(m.index + m[0].length)).trimEnd(),
  };
}

export { CHECKBOX };

/** The notice a repeat suffix asks for before the occurrence on `day`, if any (A4). */
function repeatNotice(
  words: string,
  day: string | undefined,
  time: string | undefined,
): { day: string; time: string } | undefined {
  if (!words.includes("🔁")) return undefined;
  const r = readRepeat(words.replace(/\s+\^[A-Za-z0-9-]+\s*$/, "").trimEnd());
  // Only for a task with its day: an undated one's reminder is a bracket of its own, moved and
  // answered as one, which a notice worked out from the suffix is not.
  if (!r?.notice || !day) return undefined;
  return noticeMoment(r.rule, r.notice, day, time) ?? undefined;
}

/** What reading tasks needs from a note's parse: kept small, so many notes' can be remembered. */
interface TaskParse {
  tasks: { line: number; text: string; done: boolean }[];
  links: LinkRef[];
  id: unknown;
}

/** Parses remembered by note and exact text: a note is parsed again only when its text changes. */
const PARSES = new Map<string, TaskParse>();
const PARSES_KEPT = 50_000;

/**
 * A note's tasks, links and id as parsed, remembered for its exact text. Parsing is most of the
 * cost of listing tasks, and most notes have not changed since the last list.
 */
export function taskParse(path: string, text: string): TaskParse {
  const key = `${path}\0${createHash("sha1").update(text).digest("base64")}`;
  const kept = PARSES.get(key);
  if (kept) return kept;
  const p = parseNote(path, text);
  const got: TaskParse = {
    tasks: p.tasks.map((t) => ({ line: t.line, text: t.text, done: t.done })),
    links: p.tasks.length ? p.links : [],
    id: p.properties.id,
  };
  if (PARSES.size >= PARSES_KEPT) PARSES.delete(PARSES.keys().next().value as string);
  PARSES.set(key, got);
  return got;
}

/** The tasks in one note, as its text is now. `resolve` gives a link's target path, or nothing. */
export function readTasks(
  path: string,
  text: string,
  resolve: (link: LinkRef) => string | undefined,
): Task[] {
  const parsed = taskParse(path, text);
  if (parsed.tasks.length === 0) return [];
  const lines = text.split(/\r\n|\n|\r/);
  const own = dayOfPath(path);
  const out: Task[] = [];
  for (const t of parsed.tasks) {
    const source = lines[t.line - 1];
    // The parser counts a task where its list item starts; only a line that is a checkbox counts.
    if (source === undefined || !CHECKBOX.test(source)) continue;
    // Its daily note's day; in any other note, the first link to a daily note. In a daily note, a
    // link to a later daily note moves the task on to that day (docs/task-reminder-offer-plan.md):
    // a link to an earlier day stays a reference to it.
    let day = own;
    for (const l of parsed.links) {
      if (l.line !== t.line || l.embed) continue;
      if (isLinkBack(source, l)) continue;
      const to = resolve(l);
      // A day counts before its note is made, as a repeating task's next occurrence links to it
      // (docs/recurring-tasks-plan.md, section 3).
      const d = dayOfLink(l.target, to);
      if (!d || (own && d <= own)) continue;
      day = d;
      break;
    }
    // A reminder bracket at its end is read apart, and never as its day or time (part B).
    const { remind, words: text } = bracketOf(t.text);
    // A `!` first marks it to interrupt a Focus; the words are read without it.
    const important = /^!/.test(text);
    const words = important ? text.replace(/^!\s*/, "") : text;
    // A time at the start, as 09:00; otherwise one written anywhere in the words, for a dated task.
    const time = timeOf(words) ?? (day ? timeInWords(words, day) : undefined);
    const block = /\s\^([A-Za-z0-9-]+)\s*$/.exec(source)?.[1];
    // No bracket of its own: a repeat's notice, worked out for this occurrence (A4). A bracket
    // takes its place for this occurrence only, so there is still one notice per task. Only when the
    // line as written is a live repeat: outside words are made plain there, and marks that the
    // parser takes away (`· *k7q2xd* ·`) must not bring one back.
    const fromRepeat =
      remind || stripRepeat(source) === source ? undefined : repeatNotice(text, day, time);
    out.push({
      path,
      line: t.line,
      source,
      text,
      done: t.done,
      ...(day ? { day } : {}),
      ...(time ? { time } : {}),
      ...(block ? { block } : {}),
      ...(important ? { important: true } : {}),
      ...(remind ? { remind } : {}),
      ...(fromRepeat ? { remind: fromRepeat, remindFromRepeat: true as const } : {}),
    });
  }
  return out;
}

export interface DayLists {
  /** Open tasks due that day, untimed first in note order, then timed by time. */
  today: Task[];
  /** Open tasks from other days whose moment has passed, by now, oldest first. */
  overdue: Task[];
  /** That day's open tasks with a time, by time. */
  timed: Task[];
}

const byPlace = (a: Task, b: Task) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line;

/** The moment now, as the day and the time of day on this Mac's clock. */
export interface Now {
  day: string;
  time: string;
}

/**
 * Whether a task's moment has passed, by now, whichever day's page is open: its time if it has
 * one, otherwise the end of its day, so an untimed task is overdue only once its day is over.
 */
export function isLate(t: Task, now: Now): boolean {
  if (t.done || !t.day) return false;
  if (t.day < now.day) return true;
  return t.day === now.day && t.time !== undefined && t.time < now.time;
}

/**
 * The Do zone's lists for a day's page. Overdue goes by now, not by the page's day: viewing
 * tomorrow never makes today's tasks overdue, and viewing a past day shows what is overdue now.
 */
export function dayLists(tasks: Task[], day: string, now: Now = { day, time: "00:00" }): DayLists {
  const open = tasks.filter((t) => !t.done && t.day);
  const due = open.filter((t) => t.day === day);
  return {
    today: due.filter((t) => !t.time).sort(byPlace),
    overdue: open
      .filter((t) => t.day !== day && isLate(t, now))
      .sort((a, b) =>
        (a.day as string) < (b.day as string) ? -1 : a.day === b.day ? byPlace(a, b) : 1,
      ),
    timed: due
      .filter((t) => t.time)
      .sort((a, b) =>
        (a.time as string) < (b.time as string) ? -1 : a.time === b.time ? byPlace(a, b) : 1,
      ),
  };
}

export { taskLine } from "./task-line.ts";

/**
 * A note's text with one line added at its end: straight after a list line, so tasks stay one list;
 * otherwise as a paragraph of its own. The note's own line ending is kept.
 */
export function withLineAdded(existing: string, line: string): string {
  const nl = !existing.includes("\n")
    ? existing.includes("\r")
      ? "\r"
      : "\n"
    : existing.includes("\r\n") && !/(^|[^\r])\n/.test(existing)
      ? "\r\n"
      : "\n";
  if (existing === "") return `${line}${nl}`;
  const body = existing.replace(/[\r\n]+$/, "");
  const last = body.split(/\r\n|\n|\r/).pop() ?? "";
  const gap = /^\s*(?:[-*+]|\d+[.)])\s/.test(last) ? nl : `${nl}${nl}`;
  return `${body}${gap}${line}${nl}`;
}

/**
 * A note's text with task lines added at its top (21 October 2026): after its properties and a
 * title heading, at the end of the task list its words start with, or else as a list of their own
 * before the first words, a blank line after it. Tasks moved to a day land there, where they are
 * seen, never under the words being written at the end. Every other line keeps its own bytes and
 * line ending; a byte order mark stays first.
 *
 * A first heading is the title only when it repeats `title`, the note's name, as the editor folds
 * it away; any other is a section the note's writer started, and the tasks go above it, never into
 * it (24 October 2026).
 */
export function withTasksOnTop(existing: string, add: readonly string[], title?: string): string {
  return placeTasksOnTop(existing, add, title).text;
}

/** The width of a run of text in columns, a tab going to the next stop of four. */
function columnsOf(text: string): number {
  let cols = 0;
  for (const ch of text) cols = ch === "\t" ? cols + 4 - (cols % 4) : cols + 1;
  return cols;
}

/** The same placement, including the inserted span for the block mover's read-back checks. */
export function placeTasksOnTop(existing: string, add: readonly string[], title?: string) {
  if (!add.length) return { text: existing, first: 0, last: 0, lines: [], joined: false };
  const bom = existing.startsWith("\uFEFF") ? "\uFEFF" : "";
  if (existing.slice(bom.length) === "")
    return {
      text: `${bom}${add.join("\n")}\n`,
      first: 1,
      last: add.length,
      lines: [...add],
      joined: false,
    };
  const parts = existing.slice(bom.length).split(/(\r\n|\n|\r)/);
  // Lines and the ending after each ("" for a last line without one).
  const rows: string[] = [];
  const ends: string[] = [];
  for (let k = 0; k < parts.length; k += 2) {
    rows.push(parts[k] as string);
    ends.push(parts[k + 1] ?? "");
  }
  if (rows.length > 1 && rows[rows.length - 1] === "") {
    rows.pop();
    ends.pop();
  }
  const nl = ends.find((e) => e !== "") ?? "\n";
  const blank = (k: number) => k >= rows.length || (rows[k] ?? "").trim() === "";
  let i = 0;
  // Below the properties, where the parser reads them (below their opening line, when nothing
  // closes them: never above it, where they would become words).
  for (let at = wordsFrom(existing) - bom.length; at > 0 && i < rows.length; i++)
    at -= (rows[i] as string).length + (ends[i] as string).length;
  while (i < rows.length && blank(i)) i++;
  // The title heading stays first, written with # or underlined with =.
  const hash = /^#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(rows[i] ?? "");
  const underlined = !hash && !blank(i) && /^=+\s*$/.test(rows[i + 1] ?? "");
  const named = (hash?.[1] ?? (underlined ? rows[i] : undefined))?.trim();
  if (title !== undefined && named !== undefined && named === title.trim()) {
    i += hash ? 1 : 2;
    while (i < rows.length && blank(i)) i++;
  }
  // A block id on a line of its own names the block before it: it stays with that block.
  const blockId = (k: number) => /^\^[\w-]+[ \t]*$/.test(rows[k] ?? "");
  if (i > 0 && blockId(i)) {
    i++;
    while (i < rows.length && blank(i)) i++;
  }
  const item = /^(?:[-*+]|(\d+)[.)])[ \t]+\[[ xX]\](?:[ \t]|$)/;
  // A line straight after an item is its words only if it reads as words: anything that may
  // start a block of its own (HTML, a comment, maths, a table, a footnote, a heading, a fence, a
  // quote, a rule) ends the list.
  const words = /^[\p{L}\p{N}"'“‘(（「《]/u;
  let at = i;
  let lines = [...add];
  let after = true;
  let joined = false;
  const first = item.exec(rows[i] ?? "");
  if (first) {
    // The list's end: its items, what is indented under them or follows them as their words,
    // and items after a blank line; it ends at a blank line before anything else, or a new block.
    let k = i;
    let last = i;
    let clear = true;
    while (k < rows.length) {
      const r = rows[k] ?? "";
      if (blank(k)) {
        let j = k;
        while (j < rows.length && blank(j)) j++;
        if (j < rows.length && (item.test(rows[j] ?? "") || /^[ \t]+\S/.test(rows[j] ?? ""))) {
          k = j;
          continue;
        }
        break;
      }
      if (k > i && !item.test(r) && !/^[ \t]+\S/.test(r) && !words.test(r)) {
        // A heading, a fence or a quote surely starts a block of its own; anything else may not.
        clear = /^(?:#{1,6}(?:[ \t]|$)|```|~~~|>)/.test(r);
        break;
      }
      if (item.test(r)) last = k;
      k++;
    }
    at = k;
    // Straight after the list's last line. Where the list runs straight into something that may
    // be its words or a block of its own, nothing is put between them: the tasks go above it.
    if (!clear) at = i;
    after = !clear || (at < rows.length && !blank(at));
    // Joining the list: in its own marker, so they join it rather than start another.
    if (clear) {
      joined = true;
      const bullet = /^([-*+])/.exec(rows[last] ?? "")?.[1];
      // Numbered: the new items count on from the list's last.
      const n = first[1] !== undefined ? Number(item.exec(rows[last] ?? "")?.[1] ?? first[1]) : NaN;
      const delim = /^\d+([.)])/.exec(rows[i] ?? "")?.[1] ?? ".";
      let count = 0;
      let shift = 0;
      lines = lines.map((l) => {
        const mark = /^(?:[-*+]|\d+[.)])(?=[ \t])/.exec(l)?.[0];
        if (mark) {
          const next = bullet ?? `${n + ++count}${delim}`;
          // The words' column under each marker, counting what follows it (a tab goes to the next
          // stop of four): the lines under the item move by the difference.
          const gap = /^[ \t]*/.exec(l.slice(mark.length))?.[0] ?? "";
          shift = columnsOf(next + gap) - columnsOf(mark + gap);
          return next + l.slice(mark.length);
        }
        if (!l.trim() || !/^[ \t]/.test(l) || !shift) return l;
        // By columns, tab stops of four: a tab in the indent becomes the spaces it stood for, so
        // the line reads at the same depth under the new marker.
        const lead = /^[ \t]*/.exec(l)?.[0] ?? "";
        return " ".repeat(Math.max(0, columnsOf(lead) + shift)) + l.slice(lead.length);
      });
    }
  }
  // Before the first words, or at the end of a note with none.
  let firstAdded = at + 1;
  if (at >= rows.length) {
    if (rows.length && ends[rows.length - 1] === "") ends[rows.length - 1] = nl;
    const gap = rows.length && !blank(rows.length - 1) && !first ? [""] : [];
    firstAdded += gap.length;
    rows.push(...gap, ...lines);
    ends.push(...gap.map(() => nl), ...lines.map(() => nl));
  } else {
    // Past the blank line, a list in the same marker would take the tasks' last list in as its own
    // items (and turn loose): that list takes another marker of the same width, one the list
    // before it in the tasks does not use either, so the tasks' own lists stay apart.
    if (after && !joined) {
      const kindOf = (l: string) => {
        const m = /^ {0,3}(?:([-*+])|\d+([.)]))(?:[ \t]|$)/.exec(l);
        return m ? (m[1] ?? `1${m[2]}`) : undefined;
      };
      const next = kindOf(rows[at] ?? "");
      const tops = lines.map((l, k) => [k, /^[ \t]/.test(l) ? undefined : kindOf(l)] as const);
      const marked = tops.filter(([, kind]) => kind !== undefined);
      const last = marked[marked.length - 1]?.[1];
      if (next && last === next) {
        let s = marked.length - 1;
        while (s > 0 && marked[s - 1]?.[1] === last) s--;
        const before = marked[s - 1]?.[1];
        const pick = (last.length === 1 ? ["-", "*", "+"] : ["1.", "1)"]).find(
          (c) => c !== next && c !== before,
        );
        if (pick)
          for (const [k] of marked.slice(s)) {
            const l = lines[k] as string;
            lines[k] =
              pick.length === 1 ? pick + l.slice(1) : l.replace(/^(\d+)[.)]/, `$1${pick[1]}`);
          }
      }
    }
    const put = after ? [...lines, ""] : lines;
    rows.splice(at, 0, ...put);
    ends.splice(at, 0, ...put.map(() => nl));
  }
  let out = bom;
  for (let k = 0; k < rows.length; k++) out += `${rows[k]}${ends[k]}`;
  return { text: out, first: firstAdded, last: firstAdded + lines.length - 1, lines, joined };
}

/** A note's text with one line taken out, keeping its line endings. */
export function withLineRemoved(text: string, line: number): string {
  const parts = text.split(/(\r\n|\n|\r)/);
  // parts alternate line, ending, line, ending…
  const i = (line - 1) * 2;
  if (i >= parts.length) return text;
  parts.splice(i, 2);
  return parts.join("");
}

/** A note's text with one task line ticked or unticked; null when that line is not a checkbox. */
export function withTick(text: string, line: number, done: boolean): string | null {
  const parts = text.split(/(\r\n|\n|\r)/);
  const i = (line - 1) * 2;
  const source = parts[i];
  if (source === undefined) return null;
  const m = CHECKBOX.exec(source);
  if (!m) return null;
  parts[i] = `${m[1]}[${done ? "x" : " "}]${m[3]}`;
  return parts.join("");
}
