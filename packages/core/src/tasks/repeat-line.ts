// The pure line rules of completing a repeating task (docs/recurring-tasks-plan.md, section 3),
// shared by core's `task complete` and the editor's own tick, so both write the same successor. It
// imports only the rule module, so the editor's bundle takes it as it takes `markdown/pictures.ts`:
// nothing here reads the vault, parses a note or needs Node.
import {
  dayNumber,
  fitsRule,
  type Notice,
  nextScheduled,
  noticeRefusal,
  type Repeat,
  type Rule,
  readRepeat,
  writeRepeat,
} from "./repeat.ts";

/** A checkbox at the start of a list line, with what comes before and after it. */
export const CHECKBOX = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](.*)$/;

const ANCHOR = /\s+\^[A-Za-z0-9-]+\s*$/;
const BRACKET = /\s*\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)\s*$/;
/**
 * A link to a daily note in the task's words, not an embed and not the `([[...]])` that says where
 * the task came from: the successor's own day link replaces every one of these.
 */
const DAY_LINK =
  /\s*(?<![(!])\[\[(?:Daily\/)?\d{4}-\d{2}-\d{2}(?:\.md)?(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;

/** The block anchor at a line's end, if any (`^review`), without its space. */
export const anchorOf = (source: string): string | undefined => ANCHOR.exec(source)?.[0].trim();

/** The repeat of a line read apart from a block anchor and an earlier-notice bracket after it. */
export function repeatOfLine(source: string): { repeat: Repeat | null; bracket: boolean } {
  const body = source.replace(ANCHOR, "");
  const bare = body.replace(BRACKET, "");
  return { repeat: readRepeat(bare.trimEnd()), bracket: bare !== body };
}

/**
 * Whether a bracket after the suffix, if any, is one Pompom reads as this occurrence's notice: a real
 * date and a time on the clock. One that does not read is the writer's own text, so Skip, which
 * rewrites the line, leaves it alone and says why (Codex's review, 6 November 2026).
 */
export function bracketReads(source: string): boolean {
  const m = /\(@(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?\)\s*$/.exec(
    source.replace(ANCHOR, ""),
  );
  if (!m) return true;
  if (dayNumber(m[1] as string) === null) return false;
  return m[2] === undefined || (Number(m[2]) < 24 && Number(m[3]) < 60);
}

/** A suffix's series id and scheduled date at the end of its line, whatever its rule's words. */
const IDENTITY = /🔁 [^\r\n]*?( · [a-z0-9]{6} · \d{4}-\d{2}-\d{2})$/;

/**
 * Where a line's series id and scheduled date are, from the " · " before the id to the end of the
 * date: what the editor keeps hidden while the rule's words show (docs/reminders-review-plan.md,
 * Part C). Found whether or not the rule reads yet, so editing "every Monday" into "every Monday
 * and Thursday" never shows the id part way. Null on a line with no suffix.
 */
export function identityOf(source: string): { from: number; to: number; rule: number } | null {
  if (!source.includes("🔁")) return null;
  const bare = source.replace(ANCHOR, "").replace(BRACKET, "").trimEnd();
  const m = IDENTITY.exec(bare);
  if (!m) return null;
  const to = bare.length;
  return { from: to - (m[1] as string).length, to, rule: m.index };
}

/** The task's words without links written as a daily note's path or its date alone (`[[2026-11-02]]`). */
export const withoutDayPathLinks = (words: string): string => words.replace(DAY_LINK, "");

/**
 * The successor line: unticked, the day link moved to `next`, the suffix's date `next`, no anchor.
 * `strip` takes the links that date the task out of its words; by default, links written as a
 * daily note's full path, which is how Pompom writes them.
 */
export function successorOf(
  source: string,
  repeat: Repeat,
  next: string,
  strip: (words: string) => string = withoutDayPathLinks,
  language?: "en" | "zh",
): string {
  const bare = source.replace(ANCHOR, "").replace(BRACKET, "").trimEnd();
  const suffix = bare.slice(repeat.at.start);
  const lang = language ?? (/[㐀-鿿]/.test(suffix) ? "zh" : "en");
  const m = CHECKBOX.exec(bare.slice(0, repeat.at.start).trimEnd());
  if (!m) throw new Error("not a task line");
  const words = strip(m[3] ?? "").trimEnd();
  return `${m[1]}[ ]${words} [[Daily/${next}]] ${writeRepeat(repeat.rule, repeat.id, next, lang, repeat.notice)}`;
}

/**
 * The series' next date still to come. In a daily note it is never before the note's own day, since
 * a link to an earlier day would not date the line there (a line moved forward into a later note).
 */
export function nextFor(repeat: Repeat, today: string, noteDay?: string): string | null {
  let after = today;
  if (noteDay) {
    const before = new Date(Date.parse(`${noteDay}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (before > after) after = before;
  }
  return nextScheduled(repeat.rule, repeat.scheduled, { after });
}

/** An earlier-notice bracket and a block anchor after a suffix, as `withoutRepeat` sets them aside. */
const TAIL = /(?:\s+\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\))?(?:\s+\^[A-Za-z0-9-]+)?\s*$/;

/**
 * A task line with its repeat stopped (section 3, "Stopping a series"): the suffix, rule and
 * identity, out; everything else stays, a notice bracket and a block anchor after it included.
 * Null when the line has no live suffix.
 */
export function stoppedLine(source: string): string | null {
  const tail = TAIL.exec(source);
  const end = tail?.index ?? source.length;
  const main = source.slice(0, end);
  const repeat = readRepeat(main);
  if (!repeat) return null;
  return main.slice(0, repeat.at.start).trimEnd() + source.slice(end);
}

/**
 * Whether `other`, a task line elsewhere in the note, is a later occurrence of `repeat`'s series:
 * it was already written (a second click, a retry, a tick from another place), or the user completed or
 * skipped ahead. The caller decides which lines are real task lines.
 */
export function isLaterOccurrence(other: string, repeat: Repeat): boolean {
  if (!other.includes("🔁") || !CHECKBOX.test(other)) return false;
  const r = repeatOfLine(other).repeat;
  return !!r && r.id === repeat.id && r.scheduled > repeat.scheduled;
}

/**
 * The rule's words in a line's suffix, its notice included ("every year on 13 Dec, 20 days
 * before"), without the series id and date: what Change repeat's field starts with. Null on a line
 * with no live suffix.
 */
export function repeatWordsOf(source: string): string | null {
  const { repeat } = repeatOfLine(source);
  if (!repeat) return null;
  const bare = source.replace(ANCHOR, "").replace(BRACKET, "").trimEnd();
  return /^🔁 ([^·]+) · /.exec(bare.slice(repeat.at.start))?.[1] ?? null;
}

/**
 * Words written as Pompom writes a suffix's rule ("every Monday", "每年12月13日，提前20天"), read
 * exactly as the suffix is read, with `anchor` as an interval's first date. Null when they are not
 * in that form; the field then reads them as words (core's `readChangeWords`).
 */
export function readOwnRepeatWords(
  words: string,
  anchor: string,
): { rule: Rule; notice?: Notice } | null {
  const w = words.trim();
  if (!w || /[·\r\n]/.test(w)) return null;
  const r = readRepeat(`🔁 ${w} · aaaaaa · ${anchor}`);
  return r ? { rule: r.rule, ...(r.notice ? { notice: r.notice } : {}) } : null;
}

/** A repeat to change a line's to: its rule, its notice, the language its words are written in. */
export type RepeatChange = {
  rule: Rule;
  notice?: Notice;
  lang: "en" | "zh";
  /** A first date the words named ("every Monday from 7 Dec"). */
  first?: string;
};

/** The day after `day`, on the calendar. */
const dayAfter = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * A repeating task's line with its repeat changed (docs/reminders-review-plan.md, Part C, Change
 * repeat): the suffix rewritten from the next occurrence on, its series id kept, so ticks, Skip and
 * reminders go on as one series. The open occurrence keeps its date when that date still fits the
 * new rule and has not passed; otherwise it moves to the new rule's first date on or after it (from
 * today when it is overdue, never before a daily note's own day), its day link with it, and a
 * bracket notice for the old date goes, as on Skip. It never moves earlier. Pure, so core's `task change-repeat` and the editor's block menu write the same line.
 */
export function changedLine(
  source: string,
  to: RepeatChange,
  today: string,
  noteDay?: string,
  strip: (words: string) => string = withoutDayPathLinks,
  /** The task's time as the task reader reads it (at the start or in its words), for a notice in hours. */
  taskTime?: string,
):
  | { kind: "refused"; reason: string }
  | { kind: "same" }
  | { kind: "done"; line: string; next: string } {
  const box = CHECKBOX.exec(source);
  if (!box) return { kind: "refused", reason: "There is no task on that line." };
  const { repeat } = repeatOfLine(source);
  if (!repeat) return { kind: "refused", reason: "This task does not repeat." };
  if (box[2] !== " ")
    return { kind: "refused", reason: "This one is done: change the repeat on the next one." };
  if (to.notice) {
    const why = noticeRefusal(to.rule, to.notice, taskTime);
    if (why) return { kind: "refused", reason: why };
  }
  // Never earlier than the occurrence was, nor in the past, nor before a daily note's own day.
  const floor = [today, noteDay ?? today, repeat.scheduled].reduce((a, b) => (b > a ? b : a));
  let next: string | null = null;
  if (to.first) {
    // A date the words name is taken as said, if it has not passed.
    if (to.first < today) return { kind: "refused", reason: "That first date has passed." };
    if (noteDay && to.first < noteDay)
      return { kind: "refused", reason: "That first date is before this daily note's day." };
    if (!fitsRule(to.rule, to.first))
      return { kind: "refused", reason: "The first date does not fit the repeat." };
    next = to.first;
  } else {
    // At most a few years to a supported calendar date, as the reader's own search.
    let day = floor;
    for (let n = 0; n < 3000 && !fitsRule(to.rule, day); n++) day = dayAfter(day);
    next = fitsRule(to.rule, day) ? day : null;
  }
  if (!next || (to.rule.until && next > to.rule.until))
    return { kind: "refused", reason: "This repeat ends before its next date." };
  const changed: Repeat = {
    rule: to.rule,
    ...(to.notice ? { notice: to.notice } : {}),
    id: repeat.id,
    scheduled: next,
    at: repeat.at,
  };
  let line: string;
  if (next === repeat.scheduled) {
    // Only the suffix changes: the words, their day link and a bracket for this date all stay.
    const suffix = writeRepeat(changed.rule, changed.id, next, to.lang, changed.notice);
    line = source.slice(0, repeat.at.start) + suffix + source.slice(repeat.at.end);
  } else {
    const anchor = anchorOf(source);
    line = `${successorOf(source, changed, next, strip, to.lang)}${anchor ? ` ${anchor}` : ""}`;
  }
  return line === source ? { kind: "same" } : { kind: "done", line, next };
}
