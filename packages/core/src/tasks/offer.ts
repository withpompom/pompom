// A task's day, offered from its words (docs/task-reminder-offer-plan.md, part A). A task line you
// typed whose words name a day ("call the vet tomorrow 3pm", 明天下午三点) is offered the line it
// would become: those words taken out, the time put at the start, and a link to the day's daily
// note at the end. Nothing is written here: the editor shows the offer, and writes it only when
// accepted. The words are read against the moment the line was typed, so "tomorrow" is the day
// after it was written, and only when they have one clear reading of a time still to come.
import { featuresAtStart } from "../features.ts";
import { ADDRESS_IN_LINE } from "../markdown/address-end.ts";
import { dueAt, macZone, wall } from "./clock.ts";
import { type PlacedWhen, readWhenPlaced } from "./dates.ts";
import { LEAD_ENDS, LEAD_TIME } from "./lead-time.ts";
import { type RemindLength, remindLengthIn } from "./remind-words.ts";
import {
  describeLong,
  describeNotice,
  type Rule,
  untilWords,
  withoutRepeat,
  writeRepeat,
} from "./repeat.ts";
import { type RepeatWords, readRepeatWords, repeatPhrases, startFrom } from "./repeat-read.ts";
import { CHECKBOX, readTasks, timeInWords, timeOf } from "./tasks.ts";
import { dropsTime } from "./unsure.ts";

/** A `!` and a time at the start of a task's words. */
const LEAD = new RegExp(`^(\\s*)(!\\s*)?(${LEAD_TIME}${LEAD_ENDS})?`);
const LEAD_WORDS = new RegExp(`^\\s*!?\\s*${LEAD_TIME}(?![\\d:])`);

export interface OfferInput {
  /** A fresh six-character series id supplied by the caller. Required for a repeat offer. */
  newId?: string;
  /** Whether repeat words are read (the `repeating-tasks` piece). Unset: as this process started. */
  repeating?: boolean;
  /** The line as written in the note. */
  line: string;
  /** When the line was last typed in, in milliseconds. */
  typedAt: number;
  /** Now, in milliseconds: a time already past is not offered. */
  now: number;
  /** The day of the daily note the line is in, if it is in one. */
  noteDay?: string | undefined;
  /** The line already has a link that reaches a daily note. */
  hasDayLink?: boolean;
  /** That link's day, as the editor resolved it: a reminder before it can then be offered (part D). */
  linkedDay?: string | undefined;
  zone?: string;
  /**
   * False for a line Pompom did not see typed (pasted, old, from another app): only a fixed date is
   * offered, read from when the line was written (part C2). True, the default, reads at `typedAt`.
   */
  typed?: boolean;
  /** When a line not typed was written, in milliseconds: from the vault's history, or the paste. */
  writtenAt?: number | undefined;
  /** Asked for by hand (Remind, R): any line, read as of now, relative words included (part C3). */
  asked?: boolean;
  /**
   * For saying why nothing is offered (Remind, R): a reminder before the event that has already
   * passed is still worked out, so its refusal can be told apart from the rest (part D2).
   */
  keepPast?: boolean;
}

export interface Offer {
  repeat?: { rule: Rule; firstDate: string; suffixText: string };
  day: string;
  time?: string;
  /** The line as accepting would leave it. */
  line: string;
  /** What the chip says: "Remind Tue 20 Oct, 15:00", or "Due Sat 24 Oct". */
  says: string;
  /**
   * Repeat words Pompom cannot take yet, beside a date it can: the reason, and the date is offered
   * once, the repeat words kept in the line (docs/reminders-review-plan.md, A5).
   */
  once?: string;
  /**
   * The writer's own ask for a reminder ("remind me", 提醒我), where it is in the line, when the line
   * was typed and the whole reading is certain: the editor sets it by itself, at rest or on leaving
   * the note, if those words were typed in this session (docs/reminders-review-plan.md, A3).
   */
  own?: { start: number; end: number };
}

/** Offers whose day is not in the words: a time alone, read as today (part C5). Never set by itself. */
const GUESSED = new WeakSet<Offer>();

/** Offers whose day link stands where the date was, inside its brackets. */
const IN_PLACE = new WeakSet<Offer>();

/** Words that move a date by years or from now: a line not typed with them is not offered. */
const RELATIVE_YEAR =
  /\b(?:next|last|this)\s+year\b|\byears?\s+(?:ago|from\s+now|later|earlier|on|before|after)\b|\bago\b|\bfrom\s+now\b|(?:明|去|前|后)年|年(?:前|后)/i;

/** Words that offer a choice ("Friday or Saturday", 三点或四点): no guess is made. */
const CHOICE = /\bor\b|或|还是/i;
/** The parts of a line that are not its words to read: kept, never cut. */
const SKIPPED = [
  /`[^`\n]*`/g, // inline code
  /!?\[\[[^\]\n]*\]\]/g, // wikilinks and embeds, labels included
  /!?\[[^\]\n]*\]\([^)\n]*\)/g, // markdown links and images, labels included
  /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/g, // a reminder bracket (part B)
  /\s\^[A-Za-z0-9-]+\s*$/g, // a block anchor
  /(^|\s)#[\p{L}\p{N}_/-]+/gu, // a tag
  new RegExp(ADDRESS_IN_LINE, "g"), // a bare address
];

/**
 * The line with every skipped part blanked out, the same length, so places still match. Its letters
 * become dots, not spaces: a long run of spaces let the date reader join a month across a link to a
 * time after it ("1 Jan [[Project plan]] 3pm" read as 3pm today, with "Jan" taken out).
 */
function readable(text: string): string {
  let out = withoutRepeat(text);
  for (const re of SKIPPED) out = out.replace(re, (m) => m.replace(/\S/g, "·"));
  return out;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tue 20 Oct", in English: the chip speaks as the rest of Pompom does. */
export function dayWords(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAY_NAMES[weekday]} ${d} ${MONTHS[m - 1]}`;
}

/** The link a task's day is written with: always the full path, so no namesake takes it over. */
export const dayLink = (day: string) => `[[Daily/${day}]]`;

/**
 * What a task line would become, if its words name a day to come, or, on a task whose day is already
 * its own, ask for a reminder before it (part D); otherwise null.
 */
export function offerFor(o: OfferInput): Offer | null {
  const off = offerDay(o) ?? datedNotice(o);
  // Set by itself only for a line typed, read with certainty: a day named (or the note's own), no
  // repeat words refused beside it (A3, card 9). Asked for by hand (R), the chip stays the answer.
  if (!off || o.typed === false || o.asked || off.once || GUESSED.has(off)) return off;
  // A day with no time and no notice does not ring until the morning notification (B4): until
  // then it keeps its chip, so a reminder asked for is never set silent.
  const rings =
    off.time !== undefined ||
    off.says.startsWith("Reminder") ||
    (off.repeat !== undefined && /\bbefore\b|提前|前一天/.test(off.repeat.suffixText));
  const own = rings ? ownReminderAsk(o.line) : null;
  if (!own) return off;
  const shown = off;
  // Set, the ask has done its work: a bare "remind me" or 提醒我 left just before the day link, a
  // bracket or the line's end goes too (A3); one that leads on to words ("remind me to …") stays.
  // Just before a day's link that stands in its brackets, it stays as written ("(remind me [[…]])").
  const before = IN_PLACE.has(shown) ? "" : "\\s\\[\\[|";
  const gone = (ask: string) => new RegExp(`${ask}(?=${before}\\s\\(@|\\s\\^|$)`, "i");
  const line = shown.line
    .replace(gone("[\\s,，、;；]*\\bremind me\\b[\\s,.;!]*"), "")
    .replace(gone("[\\s,，、;；]*提醒我?[\\s，。；！]*"), "");
  // Kept when nothing else would name the task: "15:00 remind me tomorrow" is not left as a time.
  const head = CHECKBOX.exec(line);
  const words = (head?.[3] ?? "")
    .replace(/\[\[[^\]\n]*\]\]|\(@[^)\n]*\)|\s\^[A-Za-z0-9-]+\s*$/g, " ")
    .replace(LEAD_WORDS, " ");
  const offer = head && /[\p{L}\p{N}]/u.test(words) ? { ...shown, line } : shown;
  // Offered, not set, when that would drop a time from the words, or ring at another than the
  // reminder asks for ("dentist tomorrow 3pm remind me at 9am").
  const ringsAt = off.repeat
    ? undefined
    : [off.time, /\(@\S+ (\d\d:\d\d)\)/.exec(off.line)?.[1]].filter((t) => t !== undefined);
  return dropsTime(o.line, offer.line, ringsAt && { asks: allAsks(o.line), rings: ringsAt })
    ? offer
    : { ...offer, own };
}

/** Every ask of the writer's own in the line, not only the first. */
function allAsks(line: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  // Code in two or three backticks too, which `readable` sees only in one.
  const bare = line.replace(/(?<!`)(`{2,3})(?!`)[^\n]{0,300}?(?<!`)\1(?!`)/g, (c) =>
    "_".repeat(c.length),
  );
  let rest = bare;
  for (let n = 0; n < 5; n++) {
    const ask = ownReminderAsk(rest);
    if (!ask) break;
    // After the first, only "remind me": "the alarm should remind at 3pm" is no ask of the writer's.
    if (!out.length || /me$|^提醒/i.test(rest.slice(ask.start, ask.end))) out.push(ask);
    rest = rest.slice(0, ask.start) + "_".repeat(ask.end - ask.start) + rest.slice(ask.end);
  }
  return out;
}

/** "Don't remind me", 不用提醒我: words that ask for no reminder. */
const NOT_ASKED_EN = /\b(?:don['’]?t|do\s+not|never|no\s+need\s+to|not)\s+$/i;
const NOT_ASKED_ZH = /(?:不要|不用|别|勿|无需|不必)\s*$/;

/**
 * The writer's own ask for a reminder in a task line, and where it is: "remind me", or "remind"
 * then its moment or a length ("remind tomorrow 9am", "remind 2 days before"); 提醒我, or 提醒 at a
 * pause. Never "remind Sam", 提醒小王, words in code, a link or a tag, nor "don't remind me".
 */
export function ownReminderAsk(line: string): { start: number; end: number } | null {
  const seen = readable(line);
  for (const m of seen.matchAll(/\bremind(\s+me)?\b/gi)) {
    if (NOT_ASKED_EN.test(seen.slice(0, m.index))) continue;
    const from = seen.slice(m.index);
    if (
      m[1] ||
      // "remind" then its moment, never then a person: "remind 3 students", "remind this team".
      /^remind\s+(?:at\s+\d|on\s+(?:\d|(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b)|tomorrow\b|today\b|tonight\b|in\s+\d+\s+(?:min|hour|day|week)|\d{1,2}(?::\d{2})?\s*[ap]\.?m\b|\d{1,2}:\d{2}\b|(?:next|this)\s+(?:week|month|year|weekend|morning|afternoon|evening|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*)\b|(?:mon|tue|wed|thu|fri|sat|sun)(?:day)?\b|(?:mon|tues|wednes|thurs|fri|satur|sun)day\b)/i.test(
        from,
      ) ||
      remindLengthIn(from)?.start === 0
    )
      return { start: m.index, end: m.index + m[0].length };
  }
  // 提醒我, never 提醒我妈 or 提醒我们: someone else, or more than the writer.
  for (const m of seen.matchAll(
    /提醒(?:我(?![们妈爸哥姐弟妹的家爷奶老儿女])|(?=$|[\s，。；;,.!！]))/g,
  )) {
    if (NOT_ASKED_ZH.test(seen.slice(0, m.index))) continue;
    return { start: m.index, end: m.index + m[0].length };
  }
  return null;
}

function offerDay(o: OfferInput): Offer | null {
  const zone = o.zone ?? macZone();
  const m = CHECKBOX.exec(o.line);
  if (m?.[2] !== " ") return null;
  const head = m[1] as string;
  const box = `${head}[ ]`;
  const body = m[3] as string;
  if (withoutRepeat(body) !== body) return null;
  // With the repeating-tasks piece off, repeat words are ordinary words, read as dates were before.
  const repeat =
    (o.repeating ?? featuresAtStart()["repeating-tasks"])
      ? readRepeatWords(body, {
          now: new Date(o.asked ? o.now : o.typedAt),
          timeZone: zone,
          ...(o.linkedDay ? { firstDate: o.linkedDay } : {}),
        })
      : null;
  if (repeat && !("refused" in repeat)) {
    if (o.hasDayLink && !repeat.acceptedDate) return null;
    return repeatOffer(o, box, body, repeat, zone);
  }
  if (o.hasDayLink) return null;
  // Repeat words it cannot take never hide a date it can (A5): offered once, the words kept.
  if (repeat) {
    const plain = offerDay({ ...o, repeating: false });
    // Only a date beside the repeat words: one read out of them would break them.
    const kept = plain && repeatPhrases(body).every((p) => plain.line.includes(p));
    return kept ? { ...plain, once: repeat.refused } : null;
  }
  // A `!` and a time at the start stay where they are, and are not read again.
  const lead = LEAD.exec(body) as RegExpExecArray;
  const leadLen = lead[0].length;
  const leadTime = lead[3] ? timeOf(lead[3]) : undefined;
  const words = body.slice(leadLen);
  const seenAll = readable(words);
  if (CHOICE.test(seenAll)) return null;
  // A reminder asked for as a length ("remind me one day before", part D) names no moment of the
  // event: read without it, and the notice worked out from the event.
  // Read on the words with code, links and tags masked, so a phrase inside them is never cut.
  const ask = remindLengthIn(seenAll);
  const seen = ask ? blankOut(seenAll, ask.start, ask.end) : seenAll;

  const typed = o.typed !== false || o.asked === true;
  // A line not typed is read from when it was written: in a daily note, from its day. A date with
  // its year needs no moment; one without needs to know it, or nothing is offered.
  const written =
    o.writtenAt ?? (o.noteDay !== undefined ? dueAt(o.noteDay, "00:00", zone) : undefined);
  const readAt = o.asked ? o.now : typed ? o.typedAt : (written ?? o.now);
  const reading = (text: string): PlacedWhen | null => {
    try {
      const r = readWhenPlaced(text, { now: new Date(readAt), timeZone: zone });
      return r && !("ambiguous" in r) && r.days <= 1 && !r.clockChange ? r : null;
    } catch {
      return null;
    }
  };
  const read = (text: string): PlacedWhen | null => {
    const r = reading(text);
    return r?.named && r.days === 1 ? r : null;
  };
  // "vet Wed 3pm, remind me Tue 9am", 周三下午三点看兽医，周二早上九点提醒我 (part B): the moment
  // beside the reminder phrase is a notice before the event, the other the event itself.
  const earlier = ask ? null : noticeIn(seen, read);
  const today = wall(o.now, zone).slice(0, 10);
  // A time with no day (part C5): today, in a note that is not a daily note, typed today or asked
  // for now, while the time is still to come.
  const timeOnly = (): PlacedWhen | null => {
    if (!typed || o.noteDay !== undefined || leadTime) return null;
    const r = reading(seen);
    if (!r || r.named || !r.time || r.date !== today) return null;
    if (!o.asked && wall(o.typedAt, zone).slice(0, 10) !== today) return null;
    // "At 8" read at 10:00 is 20:00 only because 08:00 has passed: read from the day's start, a bare
    // hour shows its two readings, and gives nothing.
    try {
      const early = readWhenPlaced(seen, {
        now: new Date(dueAt(today, "00:00", zone)),
        timeZone: zone,
      });
      if (!early || "ambiguous" in early) return null;
    } catch {
      return null;
    }
    return r;
  };
  const found = earlier ? earlier.event : (read(seen) ?? timeOnly());
  if (!found) return null;
  // The date reader may take a bracket beside its words with them ("(due Friday)" as "Friday)").
  const dayAlone = unbracketed(seenAll, found.at);
  const timeAlone = found.timeAt && unbracketed(seenAll, found.timeAt);
  // Read across a bracket ("(due Friday) today"): there is no taking it out whole.
  if (!dayAlone || timeAlone === null) return null;
  // Nor any of a reminder's words, which are cut by themselves: cut twice, they took what follows.
  const asks = [...(earlier ? [earlier.cut] : []), ...(ask ? [ask] : [])];
  // What the span holds past them ("Dec 26 remind me one day before 3pm") is cut by itself too.
  const past: { start: number; end: number }[] = [];
  const apart = (at: { start: number; end: number }) => {
    let { start, end } = at;
    for (const a of [...asks].sort((x, y) => y.start - x.start))
      if (start < a.start && end > a.start) {
        const said = words.slice(a.end, end);
        const from = a.end + (/^[\s,，、;；]*/.exec(said)?.[0].length ?? 0);
        if (/[\p{L}\p{N}]/u.test(said)) past.push({ start: from, end });
        // The ask's cut takes the spaces and marks before it: a span ending in them would reach on.
        end = start + words.slice(start, a.start).replace(/[\s,，、;；]+$/, "").length;
      } else if (start >= a.start && start < a.end) start = Math.min(a.end, end);
    return { start, end };
  };
  const when = {
    ...found,
    at: apart(dayAlone),
    ...(timeAlone ? { timeAt: apart(timeAlone) } : {}),
  };
  // A line not typed: only a fixed date, and one without its year only when it is known when the
  // line was written.
  if (!typed && (!when.fixed || (when.fixed === "day" && written === undefined))) return null;
  if (
    !typed &&
    earlier &&
    (!earlier.notice.fixed || (earlier.notice.fixed === "day" && written === undefined))
  )
    return null;
  // "24 Oct 2 years ago", "24 Oct next year": a fixed date moved by words beside it is no fixed date.
  if (!typed && RELATIVE_YEAR.test(seen)) return null;

  // In a daily note, only a later day: its own day's time already counts, an earlier day is a
  // reference to it.
  if (o.noteDay !== undefined && when.date <= o.noteDay) return null;
  // Only what is still to come.
  if (when.date < today) return null;
  if (when.time && dueAt(when.date, when.time, zone) <= o.now) return null;
  // A time already at the start: the same one needs only the day; another is not guessed between.
  if (leadTime && when.time && leadTime !== when.time) return null;
  const eventAt = dueAt(when.date, when.time ?? leadTime ?? "00:00", zone);
  // With a time at the start and only a day in the words, that time must still be to come too.
  if ((when.time ?? leadTime) && eventAt <= o.now) return null;
  // A notice must come before the event, and be still to come.
  let notice: { day: string; time: string } | undefined;
  if (earlier) {
    notice = { day: earlier.notice.date, time: earlier.notice.time ?? "09:00" };
    const at = dueAt(notice.day, notice.time, zone);
    if (at >= eventAt || (at <= o.now && !o.keepPast)) return null;
  }
  if (ask) {
    notice = lessLength(when.date, when.time ?? leadTime, ask, zone) ?? undefined;
    if (!notice) return null;
    const at = dueAt(notice.day, notice.time, zone);
    if (at >= eventAt || (at <= o.now && !o.keepPast)) return null;
  }
  // A bracket the line already has must still come before the new day and time, or accepting
  // would quietly turn that reminder off.
  const had = /\(@(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?\)/.exec(words);
  if (had && notice) return null;
  if (had) {
    const at = dueAt(
      had[1] as string,
      had[2] ? `${had[2].padStart(2, "0")}:${had[3]}` : "09:00",
      zone,
    );
    if (at >= eventAt) return null;
  }

  // Take out exactly the words read, with a dangling "at" or "on" before them, and tidy spaces only
  // where they were.
  const moment = [when.at, ...(when.timeAt ? [when.timeAt] : []), ...past];
  // Words read inside brackets that say more ("(check on Dec 26)", （12月26日看看）) stay where they
  // are, the day as its link: taken out, they left the brackets torn ("(check )").
  const placed = saysMore(shutBrackets(seenAll, words), when.at, [...moment, ...asks]);
  const time = when.time && !leadTime ? when.time : undefined;
  const timeStays =
    !!when.timeAt && saysMore(shutBrackets(seenAll, words), when.timeAt, [...moment, ...asks]);
  const link = dayLink(when.date);
  // Read as one ("3pm on Dec 26"), only the day's own words become the link.
  const dayAt =
    placed && when.time && !when.timeAt && !past.length
      ? dayPart(words, when, when.time, read, zone)
      : when.at;
  const rest = cutWords(
    words,
    [
      ...(placed ? [{ ...dayAt, put: link }] : [when.at]),
      ...(when.timeAt && !timeStays ? [when.timeAt] : []),
      ...past,
      ...asks.map((a) => ({ ...a, tidy: true })),
    ],
    true,
  );
  // A time kept in the brackets must read as the same time there; else it is put at the start too.
  const timeRead =
    (timeStays || dayAt !== when.at) &&
    readTasks("", `- [ ] ${rest}${placed ? "" : ` ${link}`}`, () => undefined)[0]?.time === time;

  // The day link at the end, before a reminder bracket and a block anchor.
  // An anchor with nothing before it is still the anchor ("tomorrow ^id" leaves "^id").
  const tail =
    /(\s*\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\))?((?:^|\s+)\^[A-Za-z0-9-]+)?\s*$/.exec(rest);
  const tailText = tail?.[0] ?? "";
  const main = rest
    .slice(0, rest.length - tailText.length)
    .replace(ask ? /[\s,，、;；]+$/ : /\s+$/, "");
  // Words must be left, and nothing left open where the day was cut from inside it.
  if (!main.replace(/[\s!]/g, "")) return null;
  if (/\*\*\s*\*\*|__\s*__|\(\s*\)|\[\s*\]|[（【]\s*[）】]|<(\w+)[^>]*>\s*<\/\1>/.test(main))
    return null;
  const bang = lead[2] ? "!" : "";
  // A time already at the start stays as written ("9:00" is not made "09:00").
  const startTime = lead[3] ?? (timeRead ? undefined : time);
  const bracket = notice ? ` (@${notice.day} ${notice.time})` : "";
  const newBody = `${bang}${startTime ? `${startTime} ` : ""}${main}${placed ? "" : ` ${link}`}${bracket}${tailText.replace(/^\s*/, (s) => (s ? " " : ""))}`;
  const line = `${box} ${newBody}`;
  const at = when.time ?? leadTime;
  const offered: Offer = {
    day: when.date,
    ...(at ? { time: at } : {}),
    line,
    says: notice
      ? `Reminder ${dayWords(notice.day)}, ${notice.time} · due ${dayWords(when.date)}${at ? `, ${at}` : ""}`
      : at
        ? `Remind ${when.named ? dayWords(when.date) : "today"}, ${at}`
        : `Due ${dayWords(when.date)}`,
  };
  if (!when.named) GUESSED.add(offered);
  if (placed) IN_PLACE.add(offered);
  return offered;
}

/** The reason a repeat cannot be offered, using the same reading as the offer. */
export function repeatRefusal(
  line: string,
  o: { now: Date; timeZone: string; firstDate?: string },
): string | null {
  const r = readRepeatWords(line, o);
  return r && "refused" in r ? r.refused : null;
}

function repeatOffer(
  o: OfferInput,
  box: string,
  body: string,
  read: RepeatWords,
  zone: string,
): Offer | null {
  if (!o.newId || !/^[a-z0-9]{6}$/.test(o.newId)) return null;
  // Read as of when it was typed; a first date not named moves on to the next matching day now.
  const repeat = { ...read, firstDate: startFrom(read, o.now, zone) };
  const today = wall(o.now, zone).slice(0, 10);
  if (
    (repeat.rule.until !== undefined && repeat.firstDate > repeat.rule.until) ||
    repeat.firstDate < today ||
    (repeat.time && dueAt(repeat.firstDate, repeat.time, zone) <= o.now)
  )
    return null;
  const rest = cutWords(body, repeat.spans);
  const anchor = /(?:^|\s+)\^[A-Za-z0-9-]+\s*$/.exec(rest);
  const main = (anchor ? rest.slice(0, anchor.index) : rest).trim();
  if (
    !main.replace(/[\s!]/g, "") ||
    /\*\*\s*\*\*|__\s*__|\(\s*\)|\[\s*\]|[（【]\s*[）】]/.test(main)
  )
    return null;
  const bang = /^!\s*/.exec(main);
  const words = bang ? main.slice(bang[0].length) : main;
  const lang = repeat.spans.some((s) => /每|隔周|工作日/.test(s.text)) ? "zh" : "en";
  const suffixText = writeRepeat(repeat.rule, o.newId, repeat.firstDate, lang, repeat.notice);
  const hasLink = repeat.acceptedDate !== undefined;
  const shortRule =
    hasLink && repeat.rule.kind === "year-day"
      ? `every ${(repeat.rule.every ?? 1) === 1 ? "year" : `${repeat.rule.every} years`}${repeat.rule.until ? ` until ${untilWords(repeat.rule.until, "en")}` : ""}`
      : describeLong(repeat.rule, "en");
  return {
    day: repeat.firstDate,
    ...(repeat.time ? { time: repeat.time } : {}),
    repeat: { rule: repeat.rule, firstDate: repeat.firstDate, suffixText },
    line: `${box} ${bang ? "!" : ""}${repeat.time ? `${repeat.time} ` : ""}${words}${hasLink ? "" : ` ${dayLink(repeat.firstDate)}`} ${suffixText}${anchor ? ` ${anchor[0].trim()}` : ""}`,
    says: `Repeat ${shortRule}${repeat.time ? `, ${repeat.time}` : ""}${repeat.notice ? `, ${describeNotice(repeat.notice, "en")}` : ""}${hasLink ? " from " : " · from "}${dayWords(repeat.firstDate)}`,
  };
}

/**
 * Whether a span stands inside round brackets whose words say more than the spans read: letters or
 * figures, a link, code or an emoji left in the innermost pair once those, and an "at", "on" or "by" before them, are out.
 */
function saysMore(
  seen: string,
  at: { start: number; end: number },
  spans: { start: number; end: number }[],
): boolean {
  const open: number[] = [];
  let pair: { from: number; to: number } | undefined;
  for (let i = 0; i < seen.length && !pair; i++) {
    const c = seen[i] as string;
    if (/[(（【]/.test(c)) open.push(i);
    else if (/[)）】]/.test(c)) {
      const from = open.pop();
      if (from !== undefined && from < at.start && i >= at.end) pair = { from, to: i };
    }
  }
  if (!pair) return false;
  let left = seen.slice(0, pair.to);
  for (const s of spans)
    if (s.start < pair.to) {
      const end = Math.min(s.end, pair.to);
      left = blankOut(left, s.start, end);
      const before = /\b(?:at|on|by)\s+$/i.exec(left.slice(0, s.start));
      if (before) left = blankOut(left, before.index, s.start);
    }
  // A dot is a skipped part's letter (`readable`).
  return /[\p{L}\p{N}\p{Extended_Pictographic}·]/u.test(left.slice(pair.from + 1));
}

/**
 * The words as `readable` gives them, but a bare address ends before a bracket that is not its own:
 * "(see https://a.com), then" shuts there, "https://a.com/x_(y)" keeps both of its.
 */
function shutBrackets(seen: string, words: string): string {
  return seen.replace(/·+/g, (run, at: number) => {
    const was = words.slice(at, at + run.length);
    if (!/^https?:/i.test(was)) return run;
    let open = 0;
    for (let i = 0; i < was.length; i++)
      if (/[(（【]/.test(was[i] as string)) open++;
      else if (/[)）】]/.test(was[i] as string) && --open < 0)
        return run.slice(0, i) + was.slice(i);
    return run;
  });
}

/** A span without a bracket at its edge whose other half is outside it; null with one inside it. */
function unbracketed(
  text: string,
  at: { start: number; end: number },
): { start: number; end: number } | null {
  let { start, end } = at;
  const count = (re: RegExp) => text.slice(start, end).match(re)?.length ?? 0;
  while (count(/[(（【]/g) !== count(/[)）】]/g)) {
    const more = count(/[(（【]/g) > count(/[)）】]/g);
    if (more && /[(（【]/.test(text[start] ?? "")) start++;
    else if (!more && /[)）】]/.test(text[end - 1] ?? "")) end--;
    else return null;
  }
  while (start < end && /\s/.test(text[start] as string)) start++;
  while (end > start && /\s/.test(text[end - 1] as string)) end--;
  return { start, end };
}

/**
 * The day's own words in a day and time read as one: the longest piece at either end that reads as
 * that day alone, with the rest as the time.
 */
function dayPart(
  words: string,
  when: PlacedWhen,
  time: string,
  read: (text: string) => PlacedWhen | null,
  zone: string,
): { start: number; end: number } {
  const { start, end } = when.at;
  /** The piece without the marks and the "on" at its edges, which stay between it and the time. */
  const bare = (from: number, to: number) => {
    const piece = words.slice(from, to);
    const lead = /^[\s,，、.;；:：–—-]*(?:(?:on|at|by)\s+)?/i.exec(piece)?.[0].length ?? 0;
    const tail = /[\s,，、;；:：–—-]*$/.exec(piece.slice(lead))?.[0].length ?? 0;
    return { start: from + lead, end: to - tail };
  };
  const fits = (day: string, clock: string) => {
    const r = read(day);
    return r?.date === when.date && !r.time && timeInWords(clock, when.date, zone) === time;
  };
  /** Whether a word goes on across a place. */
  const within = (i: number) => /^[a-z\d]{2}$/i.test(words.slice(i - 1, i + 1));
  for (let n = end - start - 1; n > 1; n--) {
    const first = words.slice(start, start + n);
    if (
      !within(start + n) &&
      !/(?:\s|\b(?:on|at|by))$/i.test(first) &&
      fits(first, words.slice(start + n, end))
    )
      return bare(start, start + n);
    const last = words.slice(end - n, end);
    if (
      !within(end - n) &&
      !/^(?:\s|(?:on|at|by)\b)/i.test(last) &&
      fits(last, words.slice(start, end - n))
    )
      return bare(end - n, end);
  }
  return when.at;
}

/**
 * Cut right to left so offsets stay exact; tidy only the joins made by those cuts. One with `put`
 * is written in the place of its words, nothing beside it touched. One with `tidy`, a reminder's
 * words, takes the marks left against a bracket too: "([[…]], )" is "([[…]])".
 */
function cutWords(
  words: string,
  spans: { start: number; end: number; put?: string; tidy?: boolean }[],
  dateJoiners = false,
): string {
  let rest = words;
  for (const c of [...spans].sort((a, b) => b.start - a.start)) {
    if (c.put !== undefined) {
      rest = rest.slice(0, c.start) + c.put + rest.slice(c.end);
      continue;
    }
    let start = c.start;
    if (dateJoiners) {
      const before = /\b(?:at|on|by)\s+$/i.exec(rest.slice(0, start));
      if (before) start -= before[0].length;
    }
    let left = rest.slice(0, start).replace(/[ \t]+$/, "");
    let right = rest
      .slice(c.end)
      .replace(/^['’]s\b/, "")
      .replace(/^[ \t]+/, "");
    const shuts = c.tidy && /^[)）】]/.test(right);
    if (shuts) left = left.replace(/[\s,，、;；]+$/, "");
    const opens = c.tidy && /[(（【]$/.test(left);
    // Between two marks, one goes with the words: "([[…]], bring card)", never ",,".
    if (opens || (c.tidy && /[,，、;；]$/.test(left))) right = right.replace(/^[\s,，、;；]+/, "");
    const joiner =
      !shuts &&
      !opens &&
      left &&
      right &&
      !/^[,.;:!?，。；：！？、]/.test(right) &&
      /[^\s]$/.test(left) &&
      isSpaced(left, right)
        ? " "
        : "";
    rest = left + joiner + right;
  }
  return rest.replace(/^[\s,，、:;：；]+/, "").replace(/[\s,，、:;：；]+$/, "");
}

/** A comma that ends a part of the words: not the one before a date's year ("January 1st, 2027"). */
const YEAR_COMMA = /,(?!\s*\d{4}\b)/;

/** The text with a part blanked out, in place, so the places of the rest stay. */
const blankOut = (text: string, from: number, to: number) =>
  text.slice(0, from) + " ".repeat(to - from) + text.slice(to);

const two = (n: number) => String(n).padStart(2, "0");
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${two(t.getUTCMonth() + 1)}-${two(t.getUTCDate())}`;
}

/**
 * Whether a day and time come round exactly once: not in a clock change's gap, and not in the hour
 * (or half hour, as at Lord Howe) the clocks repeat, which a bracket's wall time cannot tell apart.
 */
function onceOnly(day: string, time: string, zone: string): boolean {
  const target = `${day}T${time}`;
  const at = dueAt(day, time, zone);
  if (wall(at, zone) !== target) return false;
  for (let m = 15; m <= 180; m += 15) if (wall(at + m * 60_000, zone) === target) return false;
  return true;
}

/**
 * The notice a length asks for before an event (part D2): days and weeks on the calendar, at the
 * event's time of day (09:00 for a day alone) or the words' own; minutes and hours on the clock, and
 * only before an event with a time. A notice that does not come round exactly once: none.
 */
function lessLength(
  day: string,
  time: string | undefined,
  ask: RemindLength,
  zone: string,
): { day: string; time: string } | null {
  let n: { day: string; time: string };
  if (ask.minutes !== undefined) {
    if (!time) return null;
    const w = wall(dueAt(day, time, zone) - ask.minutes * 60_000, zone);
    n = { day: w.slice(0, 10), time: w.slice(11) };
    if (dueAt(n.day, n.time, zone) !== dueAt(day, time, zone) - ask.minutes * 60_000) return null;
  } else n = { day: addDays(day, -(ask.days ?? 0)), time: ask.at ?? time ?? "09:00" };
  return onceOnly(n.day, n.time, zone) ? n : null;
}

/**
 * A reminder before a task whose day is already its own (part D): a task in a daily note on that
 * note's day, or a line with a day link, its time at the start or in its words. The words ask for it
 * with the reminder phrase and a moment ("remind me at 2pm", "remind me Tue 9am", 周二早上九点提醒我)
 * or a length ("remind me one day before", 提前一天提醒我). Accepting takes those words out and writes
 * the bracket; the task's day and time stay as written.
 */
function datedNotice(o: OfferInput): Offer | null {
  const zone = o.zone ?? macZone();
  const m = CHECKBOX.exec(o.line);
  if (m?.[2] !== " ") return null;
  const box = `${m[1] as string}[ ]`;
  const body = m[3] as string;
  if (withoutRepeat(body) !== body) return null;
  // A reminder bracket anywhere, outside code: a second one would turn both off.
  if (/\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)/.test(body.replace(/`[^`\n]*`/g, "")))
    return null;
  // Only a line typed, or asked about by hand: an old line's "remind me Tue" was read when written.
  if (o.typed === false && !o.asked) return null;
  const day = o.hasDayLink ? o.linkedDay : o.noteDay;
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const lead = LEAD.exec(body) as RegExpExecArray;
  const leadLen = lead[0].length;
  const leadTime = lead[3] ? timeOf(lead[3]) : undefined;
  const words = body.slice(leadLen);
  const seen = readable(words);
  if (CHOICE.test(seen)) return null;
  const readAt = o.asked ? o.now : o.typedAt;

  let cut: { start: number; end: number };
  let asked: { day?: string; time?: string } | RemindLength;
  const ask = remindLengthIn(seen);
  if (ask) {
    cut = ask;
    asked = ask;
  } else {
    const seg = phraseSegment(seen);
    if (!seg) return null;
    // The writer's own reminder: "remind me", or "remind" then its moment; never "remind Sam at
    // 2pm", nor 提醒小王.
    const from = seen.slice(seg.cutStart);
    if (
      /^remind/i.test(from) &&
      !/^remind\s+(?:me\b|at\b|on\b|tomorrow\b|today\b|tonight\b|next\b|this\b|\d|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b)/i.test(
        from,
      )
    )
      return null;
    if (
      seg.cutEnd >= 0 &&
      !/提醒我$/.test(seen.slice(0, seg.cutEnd)) &&
      /^[^\s，。；;,.!！·]/.test(seen.slice(seg.cutEnd))
    )
      return null;
    // "remind me before 3pm" says when the task is due by, not when to be reminded.
    if (/^\s*(?:before|by|until)\b/i.test(seen.slice(seg.segStart, seg.segEnd))) return null;
    const only =
      " ".repeat(seg.segStart) +
      seen.slice(seg.segStart, seg.segEnd) +
      " ".repeat(seen.length - seg.segEnd);
    let r: ReturnType<typeof readWhenPlaced>;
    try {
      r = readWhenPlaced(only, { now: new Date(readAt), timeZone: zone });
    } catch {
      return null;
    }
    if (!r || "ambiguous" in r || r.days > 1 || r.clockChange || (!r.named && !r.time)) return null;
    let cutEnd = seg.cutEnd;
    let cutStart = seg.cutStart;
    if (cutEnd < 0) cutEnd = Math.max(r.at.end, r.timeAt?.end ?? 0);
    else {
      // 周四上午十点提醒我: only the moment and the phrase come out, and the moment must lead
      // straight into the phrase, so the task's own words before it stay.
      cutStart = Math.min(r.at.start, r.timeAt?.start ?? r.at.start);
      const phraseAt = PHRASE_ZH.exec(seen.slice(cutStart))?.index;
      if (phraseAt === undefined) return null;
      // Nothing but the moment's own pieces between its start and the phrase ("周四开会上午十点提醒我"
      // keeps 开会, so it is not this shape).
      let span = seen.slice(0, cutStart + phraseAt);
      span = blankOut(span, r.at.start, Math.min(r.at.end, span.length));
      if (r.timeAt) span = blankOut(span, r.timeAt.start, Math.min(r.timeAt.end, span.length));
      if (span.slice(cutStart).trim()) return null;
    }
    cut = { start: cutStart, end: cutEnd };
    // A bare time is on the task's own day; a named day is that day.
    asked = { day: r.named ? r.date : day, time: r.time ?? "09:00" };
  }

  // The event: the task's day, its time at the start or in the rest of the words, read as the task
  // reader reads them; words that name another day are not this task's day.
  const rest = blankOut(seen, cut.start, cut.end);
  // Only the reminder's words come out: none may follow them ("remind me at 2pm to bring slides",
  // where they say what it is for), no second reminder may stay, and no mark may be left open.
  if (/[\p{L}\p{N}]/u.test(seen.slice(cut.end))) return null;
  if (PHRASE_EN.test(rest) || PHRASE_ZH.test(rest) || remindLengthIn(rest)) return null;
  if (
    /^\s*(?:\*|_|~|\)|）|\]|`)/.test(words.slice(cut.end)) ||
    /(?:\(|（|\[)\s*$/.test(words.slice(0, cut.start))
  )
    return null;
  let ev: ReturnType<typeof readWhenPlaced> = null;
  try {
    // Clock times only, as the task reader: a length is no time of the day (3 December 2026).
    ev = readWhenPlaced(rest, {
      now: new Date(dueAt(day, "00:00", zone)),
      timeZone: zone,
      clockOnly: true,
    });
  } catch {
    return null;
  }
  if (ev && ("ambiguous" in ev || ev.date !== day || ev.days > 1 || ev.clockChange)) return null;
  if (leadTime && ev?.time && ev.time !== leadTime) return null;
  // Two times in the words ("at 3pm and 5pm"): which one the event is, is not guessed.
  if (ev?.time) {
    let other: ReturnType<typeof readWhenPlaced> = null;
    const span = ev.timeAt ?? ev.at;
    try {
      // Clock times only: "at 3pm for an hour" holds one time (review, 4 December 2026).
      other = readWhenPlaced(blankOut(rest, span.start, span.end), {
        now: new Date(dueAt(day, "00:00", zone)),
        timeZone: zone,
        clockOnly: true,
      });
    } catch {
      return null;
    }
    if (other && ("ambiguous" in other || other.time)) return null;
  }
  const eventTime = leadTime ?? ev?.time;
  const notice =
    "start" in asked
      ? lessLength(day, eventTime, asked, zone)
      : { day: asked.day as string, time: asked.time as string };
  if (!notice || !onceOnly(notice.day, notice.time, zone)) return null;
  const eventAt = dueAt(day, eventTime ?? "00:00", zone);
  const at = dueAt(notice.day, notice.time, zone);
  // Saying why (keepPast): a notice past only while the event is still to come; a past event is
  // not "Already past" for its reminder alone.
  if (at >= eventAt || (at <= o.now && !(o.keepPast && eventAt > o.now))) return null;

  const left = cutWords(words, [cut]);
  const anchor = /(?:^|\s+)\^[A-Za-z0-9-]+\s*$/.exec(left);
  const main = (anchor ? left.slice(0, anchor.index) : left)
    .replace(/[\s,，、;；]+$/, "")
    .trimStart();
  const start = `${lead[2] ? "!" : ""}${lead[3] ? `${lead[3]} ` : ""}`;
  if (!main.replace(/[\s!]/g, "")) return null;
  if (/\*\*\s*\*\*|__\s*__|\(\s*\)|\[\s*\]|[（【]\s*[）】]|<(\w+)[^>]*>\s*<\/\1>/.test(main))
    return null;
  const line = `${box} ${start}${main} (@${notice.day} ${notice.time})${anchor ? ` ${anchor[0].trim()}` : ""}`;
  return {
    day,
    ...(eventTime ? { time: eventTime } : {}),
    line,
    says: `Reminder ${dayWords(notice.day)}, ${notice.time} · due ${dayWords(day)}${eventTime ? `, ${eventTime}` : ""}`,
  };
}

/**
 * Where the reminder phrase's moment is looked for: just after "remind me" (up to a comma, "to",
 * "about" or "for"), or just before 提醒我 (from the last comma); and where the words to take out
 * start and, for 提醒我, end (-1: after the moment, once it is read).
 */
function phraseSegment(
  seen: string,
): { segStart: number; segEnd: number; cutStart: number; cutEnd: number } | null {
  const en = PHRASE_EN.exec(seen);
  const zh = PHRASE_ZH.exec(seen);
  if (en) {
    const segStart = en.index + en[0].length;
    const stop = new RegExp(`[，;；]|${YEAR_COMMA.source}|\\s(?:to|about|for)\\s`, "i").exec(
      seen.slice(segStart),
    );
    return {
      segStart,
      segEnd: stop ? segStart + stop.index : seen.length,
      cutStart: en.index,
      cutEnd: -1,
    };
  }
  if (!zh) return null;
  let lastStop = -1;
  for (const m of seen
    .slice(0, zh.index)
    .matchAll(new RegExp(`[，;；。]|${YEAR_COMMA.source}`, "g")))
    lastStop = m.index;
  return {
    segStart: lastStop + 1,
    segEnd: zh.index,
    cutStart: lastStop + 1,
    cutEnd: zh.index + zh[0].length,
  };
}

/** "remind me" or "remind", and 提醒我 or 提醒: what asks for a notice before the event. */
const PHRASE_EN = /\bremind(?:\s+me)?\b/i;
const PHRASE_ZH = /提醒我?/;

/**
 * A notice asked for beside the reminder phrase: the moment just after "remind me" (up to a comma,
 * "to", "about" or "for"), or just before 提醒我 (from the last comma); the rest of the words must name
 * the event's day, exactly one. Returns the two readings and the words to take out (the phrase and
 * the notice's moment); null when the line is not that shape, so it is read as an ordinary offer.
 */
function noticeIn(
  seen: string,
  read: (text: string) => PlacedWhen | null,
): { notice: PlacedWhen; event: PlacedWhen; cut: { start: number; end: number } } | null {
  let segStart: number;
  let segEnd: number;
  let cutStart: number;
  let cutEnd: number;
  const en = PHRASE_EN.exec(seen);
  const zh = PHRASE_ZH.exec(seen);
  if (en) {
    segStart = en.index + en[0].length;
    const stop = new RegExp(`[，;；]|${YEAR_COMMA.source}|\\s(?:to|about|for)\\s`, "i").exec(
      seen.slice(segStart),
    );
    segEnd = stop ? segStart + stop.index : seen.length;
    cutStart = en.index;
    cutEnd = -1;
  } else if (zh) {
    segEnd = zh.index;
    let lastStop = -1;
    for (const m of seen
      .slice(0, zh.index)
      .matchAll(new RegExp(`[，;；。]|${YEAR_COMMA.source}`, "g")))
      lastStop = m.index;
    segStart = lastStop + 1;
    cutStart = segStart;
    cutEnd = zh.index + zh[0].length;
  } else return null;
  // Read the notice's part alone, in place (the rest blanked), so its places are the line's.
  const only =
    " ".repeat(segStart) + seen.slice(segStart, segEnd) + " ".repeat(seen.length - segEnd);
  const notice = read(only);
  if (!notice) return null;
  if (cutEnd < 0) {
    cutEnd = Math.max(notice.at.end, notice.timeAt?.end ?? 0);
    // "remind me Tue 9am about vet Wed 3pm": the word that led on to the task goes too.
    const lead = /^\s*(?:about|to|for)\b/i.exec(seen.slice(cutEnd));
    if (lead) cutEnd += lead[0].length;
  }
  const event = read(blankOut(seen, cutStart, cutEnd));
  if (!event) return null;
  return { notice, event, cut: { start: cutStart, end: cutEnd } };
}

/** Whether words meeting here are written with a space between them: not Chinese against Chinese. */
function isSpaced(left: string, right: string): boolean {
  const cjk = /[　-鿿＀-￯]/;
  return !(cjk.test(left.slice(-1)) && cjk.test(right.slice(0, 1)));
}

/**
 * Words asking for a notice before the event, as the command bar's task add reads them (part B):
 * the words without the reminder phrase and the notice's moment, and the notice; null when they are
 * not that shape.
 */
export function splitNotice(
  words: string,
  now: number,
  zone: string = macZone(),
): { words: string; notice: { day: string; time: string } } | null {
  const read = (text: string): PlacedWhen | null => {
    try {
      const r = readWhenPlaced(text, { now: new Date(now), timeZone: zone });
      return r && !("ambiguous" in r) && r.named && r.days === 1 && !r.clockChange ? r : null;
    } catch {
      return null;
    }
  };
  const seen = readable(words);
  const found = noticeIn(seen, read);
  if (!found) return null;
  const left = words.slice(0, found.cut.start).replace(/[\s,，、;；]+$/, "");
  const right = words.slice(found.cut.end).replace(/^[\s,，、;；]+/, "");
  const joined =
    left && right ? `${left}${isSpaced(left, right) ? " " : ""}${right}` : left + right;
  return {
    words: joined,
    notice: { day: found.notice.date, time: found.notice.time ?? "09:00" },
  };
}
