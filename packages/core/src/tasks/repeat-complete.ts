// Completing one occurrence of a repeating task (docs/recurring-tasks-plan.md, section 3). Pure: it
// works out what the note becomes, and the caller writes it as one safe write. The tick and the next
// occurrence are one change in one note, so one undo takes both back.
import { type LinkRef, parseNote } from "../markdown/parse.ts";
import { unitAt } from "../markdown/units.ts";
import { type Repeat, readRepeat, skippedBetween } from "./repeat.ts";
import {
  anchorOf,
  bracketReads,
  CHECKBOX,
  changedLine,
  isLaterOccurrence,
  nextFor,
  type RepeatChange,
  repeatOfLine,
  stoppedLine,
  successorOf as successorLine,
  withoutDayPathLinks,
} from "./repeat-line.ts";
import { withTick } from "./tasks.ts";

export { repeatOfLine } from "./repeat-line.ts";

export type Completion =
  /** The line has no live repeat: an ordinary tick. */
  | { kind: "plain" }
  /** The line may not be completed as a repeat, for this reason; nothing is written. */
  | { kind: "refused"; reason: string }
  /**
   * The next occurrence (or a later one) is already in the note: only the tick is written, or
   * nothing when the line is already ticked (`content` null).
   */
  | { kind: "already"; content: string | null }
  | { kind: "finished"; content: string }
  | { kind: "done"; content: string; next: string; skipped: string[]; successorLine: number };

/**
 * How a caller with the vault reads a line's links: whether a link dates a task (it reaches a daily
 * note, or a daily note's path before that note is made), and the day of the note the line is in.
 */
export interface LineDays {
  isDay?: (link: LinkRef) => boolean;
  noteDay?: string;
}

/** The task's words without the links that date it, an embed and an origin `([[...]])` kept. */
function withoutDayLinks(words: string, isDay?: (link: LinkRef) => boolean): string {
  // Without the vault: links written as a daily note's full path.
  if (!isDay) return withoutDayPathLinks(words);
  // The parser's offsets are into composed text (an accent as one character, not two): they are
  // mapped back to the words as written, so nothing else in them changes, code and addresses
  // included. Where they cannot be mapped, links written as a daily note's full path go.
  const at = composedOffsets(words);
  if (!at) return withoutDayPathLinks(words);
  const nfc = words.normalize("NFC");
  let out = words;
  const links = parseNote("line.md", nfc).links.filter(
    (l) => l.source !== "property" && !l.embed && l.start !== undefined && l.end !== undefined,
  );
  for (const l of links.reverse()) {
    const s0 = at.get(l.start as number);
    const e0 = at.get(l.end as number);
    if (s0 === undefined || e0 === undefined) continue;
    if (words[s0 - 1] === "(" && words[e0] === ")") continue;
    if (!isDay(l)) continue;
    const from = /\s/.test(out[s0 - 1] ?? "") ? s0 - 1 : s0;
    out = out.slice(0, from) + out.slice(e0);
  }
  return out;
}

/**
 * Offsets into the composed form of `text`, mapped to offsets into `text` as written, at every
 * boundary between a character and the marks that follow it. Null when composing pieces one by one
 * does not give the whole text's composed form.
 */
function composedOffsets(text: string): Map<number, number> | null {
  const map = new Map<number, number>([[0, 0]]);
  let nfc = "";
  let raw = 0;
  for (const piece of text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? []) {
    nfc += piece.normalize("NFC");
    raw += piece.length;
    map.set(nfc.length, raw);
  }
  return nfc === text.normalize("NFC") ? map : null;
}

/** The successor line: unticked, the day link moved to `next`, the suffix's date `next`, no anchor. */
export function successorOf(
  source: string,
  repeat: Repeat,
  next: string,
  days: LineDays = {},
): string {
  return successorLine(source, repeat, next, (words) => withoutDayLinks(words, days.isDay));
}

/**
 * What ticking line `line` (from 1) of `text` does when its words carry a live repeat. `today` is
 * the day of the tick on this Mac: dates of the series that have passed are skipped.
 */
export function planCompletion(
  text: string,
  line: number,
  today: string,
  days: LineDays = {},
): Completion {
  const parts = text.split(/(\r\n|\n|\r)/);
  const source = parts[(line - 1) * 2];
  const box = source === undefined ? null : CHECKBOX.exec(source);
  if (!source || !box) return { kind: "refused", reason: "There is no task on that line." };
  // A bracket belongs to this occurrence only: the next one is written without it, and the
  // suffix's own notice, if any, rings for it (docs/reminders-review-plan.md, A4).
  const { repeat } = repeatOfLine(source);
  if (!repeat) return { kind: "plain" };
  const ticked = box[2] !== " ";
  // A later occurrence of the same series anywhere in the note: it was already written (a second
  // click, a retry, a tick from another place), or the user completed or skipped ahead. Never a copy.
  if (laterInNote(parts, (line - 1) * 2, repeat))
    return { kind: "already", content: ticked ? null : withTick(text, line, true) };
  if (ticked) return { kind: "already", content: null };
  const next = nextFor(repeat, today, days.noteDay);

  const unit = unitAt(text, line);
  if (unit?.kind !== "item" || unit.first !== line)
    return { kind: "refused", reason: "There is no task on that line." };
  const tickedText = withTick(text, line, true);
  if (tickedText === null) return { kind: "refused", reason: "There is no task on that line." };
  if (!next)
    return repeat.rule.until
      ? { kind: "finished", content: tickedText }
      : { kind: "refused", reason: "This repeat has no date after this one." };
  const eol = /\r\n/.test(text) ? "\r\n" : /\n/.test(text) || !/\r/.test(text) ? "\n" : "\r";
  const out = tickedText.split(/(\r\n|\n|\r)/);
  // After the done line's whole list item, its sub-tasks included, so none of them becomes the
  // successor's child.
  out.splice((unit.last - 1) * 2 + 1, 0, eol, successorOf(source, repeat, next, days));
  return {
    kind: "done",
    content: out.join(""),
    next,
    skipped: skippedBetween(repeat.rule, repeat.scheduled, next),
    successorLine: unit.last + 1,
  };
}

/**
 * A later occurrence of the line's series anywhere else in the note, among its real task lines: an
 * example in a code block or a quoted line that is not a task does not count.
 */
function laterInNote(parts: string[], index: number, repeat: Repeat): boolean {
  const tasks = new Set(parseNote("note.md", parts.join("")).tasks.map((t) => (t.line - 1) * 2));
  for (let i = 0; i < parts.length; i += 2) {
    if (i === index || !tasks.has(i)) continue;
    if (isLaterOccurrence(parts[i] ?? "", repeat)) return true;
  }
  return false;
}

export type Skip =
  | { kind: "refused"; reason: string }
  | { kind: "done"; content: string; next: string; skipped: string[] };

/**
 * Skipping one occurrence (section 3, "Skip"): the open line moves to its next scheduled date still
 * to come, its day link and the suffix's date changed; nothing is ticked and no line is added. A
 * block anchor stays the line's last word, since it is the same line.
 */
export function planSkip(text: string, line: number, today: string, days: LineDays = {}): Skip {
  const parts = text.split(/(\r\n|\n|\r)/);
  const source = parts[(line - 1) * 2];
  const box = source === undefined ? null : CHECKBOX.exec(source);
  if (!source || !box) return { kind: "refused", reason: "There is no task on that line." };
  // A bracket belongs to this occurrence only: the next one is written without it, and the
  // suffix's own notice, if any, rings for it (docs/reminders-review-plan.md, A4).
  const { repeat } = repeatOfLine(source);
  if (!repeat) return { kind: "refused", reason: "This task does not repeat." };
  if (box[2] !== " ")
    return { kind: "refused", reason: "This task is done: there is nothing to skip." };
  if (!bracketReads(source))
    return {
      kind: "refused",
      reason: "The reminder in brackets does not read: correct or delete it, then skip.",
    };
  if (laterInNote(parts, (line - 1) * 2, repeat))
    return {
      kind: "refused",
      reason: "The next one is already in this note: tick or delete this one instead.",
    };
  const next = nextFor(repeat, today, days.noteDay);
  if (!next)
    return {
      kind: "refused",
      reason: repeat.rule.until
        ? "This is the last one: tick it or stop repeating"
        : "This repeat has no date after this one.",
    };
  const anchor = anchorOf(source);
  parts[(line - 1) * 2] = `${successorOf(source, repeat, next, days)}${anchor ? ` ${anchor}` : ""}`;
  return {
    kind: "done",
    content: parts.join(""),
    next,
    skipped: skippedBetween(repeat.rule, repeat.scheduled, next),
  };
}

/**
 * Stopping a series (section 3, "Stopping a series"): the suffix, rule and identity, comes out of
 * the line and everything else stays, an earlier-notice bracket and a block anchor after it
 * included. The line is then an ordinary task on the day it was already on.
 */
export function planStopRepeat(
  text: string,
  line: number,
): { kind: "refused"; reason: string } | { kind: "done"; content: string } {
  const parts = text.split(/(\r\n|\n|\r)/);
  const source = parts[(line - 1) * 2];
  if (!source || !CHECKBOX.test(source))
    return { kind: "refused", reason: "There is no task on that line." };
  const stopped = stoppedLine(source);
  if (stopped === null) return { kind: "refused", reason: "This task does not repeat." };
  parts[(line - 1) * 2] = stopped;
  return { kind: "done", content: parts.join("") };
}

export type ChangeRepeat =
  | { kind: "refused"; reason: string }
  | { kind: "done"; content: string; next: string };

/**
 * Changing a series' repeat (docs/reminders-review-plan.md, Part C): the open line's suffix
 * rewritten from the next occurrence on, by the rules the editor's block menu uses
 * (`changedLine`). Refused where Skip is for the same reason: the next one already in the note.
 */
export function planChangeRepeat(
  text: string,
  line: number,
  to: RepeatChange,
  today: string,
  days: LineDays = {},
  taskTime?: string,
): ChangeRepeat {
  const parts = text.split(/(\r\n|\n|\r)/);
  const source = parts[(line - 1) * 2];
  if (!source || !CHECKBOX.test(source))
    return { kind: "refused", reason: "There is no task on that line." };
  const { repeat } = repeatOfLine(source);
  if (repeat && laterInNote(parts, (line - 1) * 2, repeat))
    return {
      kind: "refused",
      reason: "The next one is already in this note: change that one instead.",
    };
  const r = changedLine(
    source,
    to,
    today,
    days.noteDay,
    (words) => withoutDayLinks(words, days.isDay),
    taskTime,
  );
  if (r.kind === "refused") return r;
  if (r.kind === "same") return { kind: "refused", reason: "That is the repeat already." };
  parts[(line - 1) * 2] = r.line;
  return { kind: "done", content: parts.join(""), next: r.next };
}
