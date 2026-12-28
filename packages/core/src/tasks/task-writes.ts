// Adding, ticking and moving tasks (step 18). One set of functions for every caller: Pompom's own
// screens and the terminal holding its grant use them as they are; the terminal without its grant
// uses them restricted, which refuses any note that is private or unknown now and answers only with
// paths, lines and hashes. Every write is a safe write: the note's whole hash is checked first, so
// a list that is out of date can never change the wrong line, and a move is one journalled change.

import { CommandError, PlainError } from "../commands/registry.ts";
import { featuresAtStart } from "../features.ts";
import {
  type PrivacyQuestion,
  planBlockMoves,
  privacyRefusal,
  tokenOf,
} from "../files/block-move.ts";
import { lineRange } from "../history/reverse.ts";
import type { LinkRef } from "../markdown/parse.ts";
import { parseNote, withParseCache } from "../markdown/parse.ts";
import { propertiesAt } from "../markdown/properties-at.ts";
import { type Unit, unitAt } from "../markdown/units.ts";
import { privacyNow as boundaryPrivacy } from "../privacy/boundary.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import { randomId, withNoteId } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { guardOf, type VaultWriter } from "../write/writer.ts";
import { dueAt } from "./clock.ts";
import { readWhen, readWhenPlaced, type When } from "./dates.ts";
import { dayLinkIn, reachIn } from "./day-link.ts";
import { afterLead, closeLead } from "./lead-time.ts";
import { offerFor, splitNotice } from "./offer.ts";
import { reminderKeys, subKey } from "./reminders.ts";
import { describeLong, tailStart } from "./repeat.ts";
import { readChangeWords } from "./repeat-change.ts";
import {
  planChangeRepeat,
  planCompletion,
  planSkip,
  planStopRepeat,
  repeatOfLine,
} from "./repeat-complete.ts";
import {
  CHECKBOX,
  dailyPathOf,
  dayOfPath,
  isLinkBack,
  readTasks,
  type Task,
  taskLine,
  withLineAdded,
  withTick,
} from "./tasks.ts";

export interface TaskDeps {
  vault: Vault;
  index: SearchIndex;
  writer: VaultWriter;
  now?: number;
  /** The terminal without its grant: refuse anything private or unknown. */
  restricted: boolean;
  /** Asked by Pompom's own page, which names the note it shows by its path: no other answers for it. */
  page?: boolean;
  /**
   * Whether a task moved to another day takes other notes' links to its block with it (night
   * filing's piece); otherwise such a task is moved by hand.
   */
  carryLinks?: boolean;
  retract?: (keys: string[]) => void;
  /**
   * Whether a tick of a line with a live repeat also writes its next occurrence (the
   * `repeating-tasks` piece, docs/recurring-tasks-plan.md). Unset: as this process started.
   */
  repeating?: boolean;
}

const AUTHOR = "you";

/** The calendar day after a day, whatever the clocks do. */
function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** A day on this Mac, as YYYY-MM-DD. */
export function dayOn(now: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The same refusal for a note that is private, unknown or missing, so none of them shows. */
/**
 * Each task moved is planned and checked as a block move, which reads the notes it touches again:
 * about 10 to 30 ms a task, more in a long note (a 40 KB note: 100 tasks took 3 s). One change takes this many, so the server is not held
 * for seconds; the rest are left in place and asked for again.
 */
export const MOVE_LIMIT = 50;
const RESTRICTED_REFUSAL = "This task cannot be moved from here. Move it in Pompom.";
const NOT_HERE = "That note cannot be changed from here. Do it in Pompom.";

function readNote(d: TaskDeps, path: string): { bytes: Buffer; text: string } | null {
  const bytes = d.writer.read(path);
  if (!bytes) return null;
  return { bytes, text: bytes.toString("utf8") };
}

/**
 * How private a note is now. For the restricted caller, as core judges what may leave: a note
 * private only by what it cites (a saved answer) counts too, and unknown while the index catches up.
 */
function privacyNow(d: TaskDeps, path: string, text: string | null) {
  if (!d.restricted || text === null) return classifyNote(path, text, readPolicy(d.vault));
  return boundaryPrivacy(d.vault, path, text, d.index);
}

/**
 * The note a name means: an exact path, the path with `.md`, or a title or alias, resolved among
 * public notes for the restricted caller so a private note's name is never matched.
 */
function noteNamed(d: TaskDeps, name: string): string | null {
  const visible = d.restricted ? (p: string) => d.index.privacyOf(p) === "public" : undefined;
  const own = d.page === true && /\.md$/i.test(name);
  for (const p of own ? [name] : [name, `${name}.md`]) {
    try {
      // For the restricted caller a hidden note at that path is passed over, exactly as if it were
      // not there, so its presence never changes which note the name means.
      if (/\.md$/i.test(p) && d.writer.read(p) && (!visible || visible(p))) return p;
    } catch {
      // Not a path the vault allows: try it as a name.
    }
  }
  // A page names the note it shows by its path: gone, no other note of that name is written in.
  if (own) return null;
  return (
    d.index
      .resolver()
      .resolveTarget(name, "", false, visible, visible ? d.index.publicNames() : undefined).to ??
    null
  );
}

/** The ops that make a day's note exist, if it does not yet: so a link to it dates a task. */
function dayNoteOps(d: TaskDeps, day: string) {
  const path = dailyPathOf(day);
  return d.writer.read(path) === null
    ? [{ op: "create" as const, path, content: withNoteId("").text }]
    : [];
}

/** Refuse, for the restricted caller, a note that may not be seen. */
function mayChange(d: TaskDeps, path: string, text: string | null) {
  if (d.restricted && privacyNow(d, path, text) !== "public")
    throw new PlainError("refused", NOT_HERE);
}

/** Words that name a day, read or not: a month and a day, a written date, or a Chinese date. */
const DATE_LIKE =
  /(?<![a-z])(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d{1,2}(?!\d)|(?<!\d)\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\d{4}-\d{1,2}-\d{1,2}|(?<!\d)\d{1,2}\/\d{1,2}(?:\/\d{2,4})?(?!\d)|[〇零一二三四五六七八九十两\d]{1,3}月[〇零一二三四五六七八九十两\d]{1,3}[日号]/i;
/** Words that offer a choice: "friday or saturday", "9am or 10am", 周五或周六. */
const CHOICE = /\bor\b|或|还是/i;

/** Take one exact span out of the words: the occurrence that stands as words of its own. */
function without(text: string, part: string): string {
  const edge = (c: string | undefined) => c === undefined || !/[\p{L}\p{N}]/u.test(c);
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) {
    if (edge(text[at - 1]) && edge(text[at + part.length]))
      return `${text.slice(0, at)} ${text.slice(at + part.length)}`;
  }
  const at = text.indexOf(part);
  return at < 0 ? text : `${text.slice(0, at)} ${text.slice(at + part.length)}`;
}

const tidy = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?，。；：！？])/g, "$1")
    .replace(/^[\s,，]+|[\s,，]+$/g, "")
    .trim();

/**
 * The day and time words mean. Refused, never guessed: words that cannot be read, a day that does
 * not exist, readings that could mean two things, and words that offer a choice of day or time.
 */
export function whenOf(
  words: string,
  o: { on?: string | undefined; at?: string | undefined; now: number },
): { when: When | null; words: string } {
  const read = (s: string) => readWhen(s, { now: new Date(o.now), timeZone: timeZone() });
  const one = (s: string, what: string) => {
    const r = read(s);
    if (!r) throw new CommandError("usage", `"${s}" is not a ${what} I can read.`);
    if ("ambiguous" in r)
      throw new CommandError(
        "usage",
        `"${s}" could mean ${r.choices.map((c) => `${c.date}${c.time ? ` ${c.time}` : ""}`).join(", or ")}. Say which.`,
      );
    if (CHOICE.test(s)) throw new CommandError("usage", `"${s}" offers a choice. Say which.`);
    return r;
  };
  const on = o.on?.trim();
  const at = o.at?.trim();
  if (on || at) {
    // A 24-hour time written with two-digit hours, as the command bar sends a preview: exact.
    if (at && /^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
      // With no day: today if that time is still to come on this Mac's clock, otherwise tomorrow.
      const clock = new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(o.now));
      const onDay = on ? one(on, "day") : undefined;
      if (onDay?.time) throw new CommandError("usage", "--on takes a day. Put the time in --at.");
      const date = onDay ? onDay.date : at > clock ? dayOn(o.now) : nextDay(dayOn(o.now));
      return { when: { date, time: at, matched: "" }, words };
    }
    // Each flag read on its own, then put together: the day from --on, the time from --at.
    const day = on ? one(on, "day") : undefined;
    if (day?.time) throw new CommandError("usage", `--on takes a day. Put the time in --at.`);
    const time = at ? one(at, "time") : undefined;
    if (time && !time.time) throw new CommandError("usage", `"${at}" is not a time I can read.`);
    // Both: read together, as "friday at 9" is read, once each has been read on its own.
    const both = day && time ? one(`${on} at ${at}`, "day and time") : undefined;
    const date = both?.date ?? day?.date ?? (time as When).date;
    const t = both?.time ?? time?.time ?? day?.time;
    if (at && !t) throw new CommandError("usage", `"${at}" is not a time I can read.`);
    return { when: { date, ...(t ? { time: t } : {}), matched: "" }, words };
  }
  words = closeLead(words).words;
  const r = read(words);
  if (!r) {
    if (DATE_LIKE.test(words))
      throw new CommandError(
        "usage",
        "That day does not exist, or I could not read it. Say it another way.",
      );
    return { when: null, words };
  }
  if ("ambiguous" in r)
    throw new CommandError(
      "usage",
      `That could mean ${r.choices.map((c) => `${c.date}${c.time ? ` ${c.time}` : ""}`).join(", or ")}. Say which.`,
    );
  // A time first and a day further on are two places, with the task's own words between them: "15:25
  // vet 12 Oct" read as one lost "vet" (19 December 2026).
  const lead = afterLead(words);
  if (lead && lead.time === r.time && !CHOICE.test(words)) {
    const day = read(lead.rest);
    if (day && !("ambiguous" in day) && !day.time && day.date === r.date)
      return { when: r, words: tidy(without(lead.rest, day.matched)) || words };
  }
  // The words that named the day and time come out of the task, each as its own span.
  let rest = without(words, r.matched);
  if (r.matchedTime) rest = without(rest, r.matchedTime);
  // A choice left in the words ("tomorrow at 9am or 10am"): another reading would remain.
  if (CHOICE.test(words) && read(rest))
    throw new CommandError("usage", "That names more than one day or time. Say which.");
  return { when: r, words: tidy(rest) || words };
}

/**
 * Add a task: to that day's daily note, created if needed, linking back to `from` unless that is a
 * day's note (a second day on the line read as the day it is due, 11 December 2026); or, when `from`
 * is private or unknown now, to `from` itself, dated by a link, so its words never leave it.
 */
export function addTask(
  d: TaskDeps,
  o: {
    words: string;
    on?: string | undefined;
    at?: string | undefined;
    from?: string | undefined;
    remind?: string | undefined;
  },
): { path: string; line: number; hash: string; day: string; time?: string; text: string } {
  const now = d.now ?? Date.now();
  // "vet Wed 3pm, remind me Tue 9am": the notice before the event, read apart (part B).
  const split = !o.on && !o.at ? splitNotice(o.words, now) : null;
  const { when, words } = whenOf(split ? split.words : o.words, { ...o, now });
  if (!words.trim()) throw new CommandError("usage", "A task needs some words.");
  const day = when?.date ?? dayOn(now);
  const time = when?.time;
  const given = o.remind ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(o.remind) : null;
  const remind = given ? { day: given[1] as string, time: given[2] as string } : split?.notice;
  if (remind) {
    const at = dueAt(remind.day, remind.time);
    if (at >= dueAt(day, time ?? "00:00"))
      throw new CommandError("usage", "The reminder must come before the task.");
    if (at <= now) throw new CommandError("usage", "That reminder's time has passed.");
  }
  const extra = remind ? { remind } : {};
  let target = dailyPathOf(day);
  let line: string;
  // A day's note asked from before it exists, or the very note the task goes to: no link back.
  const fromDay = o.from && dayOfPath(o.from);
  const from =
    // The restricted caller's missing note is refused below, exactly as a private one.
    o.from &&
    (fromDay && !d.restricted ? d.writer.read(o.from) !== null : true) &&
    o.from !== target
      ? o.from
      : undefined;
  if (from) {
    const fromPath = noteNamed(d, from);
    const fromNote = fromPath ? readNote(d, fromPath) : null;
    if (!fromNote) {
      if (d.restricted) throw new PlainError("refused", NOT_HERE);
      throw new CommandError("not_found", `No note called "${from}".`);
    }
    mayChange(d, fromPath as string, fromNote.text);
    if (privacyNow(d, fromPath as string, fromNote.text) !== "public") {
      // Stays in the private note, dated by a link to the day.
      target = fromPath as string;
      line = taskLine(words, { ...(time ? { time } : {}), day, ...extra });
    } else {
      const back = dayOfPath(fromPath as string) ? {} : { from: fromPath as string };
      line = taskLine(words, { ...(time ? { time } : {}), ...back, ...extra });
    }
  } else line = taskLine(words, { ...(time ? { time } : {}), ...extra });
  const existing = readNote(d, target);
  // A note not made yet is judged by its folder alone: empty, it has no tags.
  mayChange(d, target, existing?.text ?? "");
  const content = existing
    ? withLineAdded(existing.text, line)
    : withNoteId(withLineAdded("", line)).text;
  const lineNo = content.replace(/[\r\n]+$/, "").split(/\r\n|\n|\r/).length;
  const dated = target !== dailyPathOf(day) ? dayNoteOps(d, day) : [];
  let hash: string;
  if (dated.length && existing) {
    // Kept in a private note, dated by a link: the day's note is made in the same change, empty,
    // so the link reaches it and the task has its day. None of the task's words go there.
    d.writer.change({
      kind: "task add",
      author: AUTHOR,
      reason: "Added a task",
      ops: [...dated, { op: "write", path: target, content, expected: sha256(existing.bytes) }],
    });
    hash = sha256(d.writer.read(target) ?? Buffer.from(""));
  } else
    hash = d.writer.write({
      path: target,
      content,
      expected: existing ? sha256(existing.bytes) : null,
      author: AUTHOR,
      reason: "Added a task",
    }).hash;
  return { path: target, line: lineNo, hash, day, ...(time ? { time } : {}), text: line };
}

/** Read the task at a line of a note whose hash is still the one given. */
function taskAt(d: TaskDeps, path: string, line: number, hash: string) {
  const note = readNote(d, path);
  if (!note) {
    // Missing reads like private to the restricted caller, so neither shows.
    if (d.restricted) throw new PlainError("refused", NOT_HERE);
    throw new CommandError("not_found", `No note called "${path}".`);
  }
  mayChange(d, path, note.text);
  if (sha256(note.bytes) !== hash)
    throw new PlainError("conflict", "The note changed since the list was made. Look again.");
  const source = note.text.split(/\r\n|\n|\r/)[line - 1];
  // A checkbox inside the properties is a property's words, never a task.
  const at = propertiesAt(note.text);
  if (
    source === undefined ||
    !CHECKBOX.test(source) ||
    (at.kind === "block" && lineRange(note.text, line, line).from < at.end)
  )
    throw new CommandError("usage", "There is no task on that line.");
  return { note, source };
}

/** What a tick of a repeating task did besides the tick (docs/recurring-tasks-plan.md, section 3). */
export interface RepeatOutcome {
  /** The next occurrence's day, written below; or, with `already`, nothing was written for it. */
  next?: string;
  /** Dates of the series that had passed, skipped. */
  skipped?: string[];
  /** The next occurrence was already in the note, so only the tick was written. */
  already?: boolean;
  /** The inclusive end was reached: only the final tick was written. */
  finished?: boolean;
  /** The journalled change that wrote the tick and the next occurrence, for `change undo`. */
  change?: number;
}

export function tickTask(
  d: TaskDeps,
  o: { path: string; line: number; hash: string; done: boolean },
): { path: string; hash: string; repeat?: RepeatOutcome } {
  const { note } = taskAt(d, o.path, o.line, o.hash);
  if (o.done && repeatingOn(d)) {
    const plan = planCompletion(note.text, o.line, dayOn(d.now ?? Date.now()), lineDays(d, o.path));
    if (plan.kind === "refused") throw new PlainError("refused", plan.reason);
    if (plan.kind === "already") {
      if (plan.content === null) return { path: o.path, hash: o.hash, repeat: { already: true } };
      const r = d.writer.write({
        path: o.path,
        content: plan.content,
        expected: o.hash,
        author: AUTHOR,
        reason: "Ticked a task",
      });
      return { path: o.path, hash: r.hash, repeat: { already: true } };
    }
    if (plan.kind === "done" || plan.kind === "finished") {
      // The tick and the next occurrence as one journalled change in one note: hash first, history
      // snapshot, atomic write; `change undo` takes both back, as the Do card's Undo line does.
      const r = d.writer.change({
        kind: "task complete",
        author: AUTHOR,
        reason: "Ticked a repeating task",
        ops: [{ op: "write", path: o.path, content: plan.content, expected: o.hash }],
      });
      return {
        path: o.path,
        hash: sha256(d.writer.read(o.path) ?? Buffer.from("")),
        repeat: {
          change: r.id,
          ...(plan.kind === "finished"
            ? { finished: true }
            : {
                next: plan.next,
                ...(plan.skipped.length ? { skipped: plan.skipped } : {}),
              }),
        },
      };
    }
  }
  const content = withTick(note.text, o.line, o.done);
  if (content === null) throw new CommandError("usage", "There is no task on that line.");
  const r = d.writer.write({
    path: o.path,
    content,
    expected: o.hash,
    author: AUTHOR,
    reason: o.done ? "Ticked a task" : "Unticked a task",
  });
  return { path: o.path, hash: r.hash };
}

/** How a repeating task's line in `path` is dated by its links, read through the vault. */
const lineDays = (d: TaskDeps, path: string) => {
  const noteDay = dayOfPath(path);
  return {
    isDay: (l: LinkRef) => linkDay(d, l, path) !== undefined,
    ...(noteDay ? { noteDay } : {}),
  };
};

/** Whether the repeating-tasks piece is on for these task writes. */
const repeatingOn = (d: TaskDeps) => d.repeating ?? featuresAtStart()["repeating-tasks"];

/**
 * Skip one occurrence of a repeating task (docs/recurring-tasks-plan.md, section 3): the open line
 * moves to the series' next date still to come, in place, checked against the note's hash. The user's
 * own action, so his line changes without a proposal, as a tick does. A reminder of the skipped
 * occurrence that is still open is answered, so it does not wait in Missed.
 */
export function skipTask(
  d: TaskDeps,
  o: { path: string; line: number; hash: string },
): { path: string; hash: string; next: string; skipped?: string[] } {
  if (!repeatingOn(d))
    throw new PlainError("refused", "Repeating tasks are turned off on this computer.");
  const { note } = taskAt(d, o.path, o.line, o.hash);
  const plan = planSkip(note.text, o.line, dayOn(d.now ?? Date.now()), lineDays(d, o.path));
  if (plan.kind === "refused") throw new PlainError("refused", plan.reason);
  const before = openKeysOf(d, o.path, note.text, (t) => t.line === o.line);
  const r = d.writer.write({
    path: o.path,
    content: plan.content,
    expected: o.hash,
    author: AUTHOR,
    reason: "Skipped a repeating task",
  });
  for (const key of openKeysOf(d, o.path, plan.content, () => true)) before.delete(key);
  answerGone(d, before);
  return {
    path: o.path,
    hash: r.hash,
    next: plan.next,
    ...(plan.skipped.length ? { skipped: plan.skipped } : {}),
  };
}

/**
 * Stop a series (docs/recurring-tasks-plan.md, section 3): the repeat's words and identity come out
 * of the line, which stays an ordinary task on its day. Works with the piece off too, so a line can
 * always be made plain again.
 */
export function stopRepeat(
  d: TaskDeps,
  o: { path: string; line: number; hash: string },
): { path: string; hash: string } {
  const { note } = taskAt(d, o.path, o.line, o.hash);
  const plan = planStopRepeat(note.text, o.line);
  if (plan.kind === "refused") throw new PlainError("refused", plan.reason);
  // A reminder's key is made from the line's words, so the line without its suffix has a new one:
  // the old key's open reminder is answered, so the task does not ring twice.
  const before = openKeysOf(d, o.path, note.text, (t) => t.line === o.line);
  const r = d.writer.write({
    path: o.path,
    content: plan.content,
    expected: o.hash,
    author: AUTHOR,
    reason: "Stopped a task repeating",
  });
  for (const key of openKeysOf(d, o.path, plan.content, () => true)) before.delete(key);
  answerGone(d, before);
  return { path: o.path, hash: r.hash };
}

/**
 * Change a series' repeat (docs/reminders-review-plan.md, Part C): the open line's suffix rewritten
 * from words ("every year on 14 Dec, 20 days before"), from the next occurrence on, its series id
 * kept, in place and checked against the note's hash. The user's own action, as Skip and Stop are, so
 * written with history and one undo; with the piece off it is refused, as Skip is.
 */
export function changeRepeat(
  d: TaskDeps,
  o: { path: string; line: number; hash: string; words: string },
): { path: string; hash: string; next: string; repeat: string; change: number } {
  if (!repeatingOn(d))
    throw new PlainError("refused", "Repeating tasks are turned off on this computer.");
  const { note } = taskAt(d, o.path, o.line, o.hash);
  const now = d.now ?? Date.now();
  const source = note.text.split(/\r\n|\n|\r/)[o.line - 1] ?? "";
  const { repeat } = repeatOfLine(source);
  if (!repeat) throw new PlainError("refused", "This task does not repeat.");
  const to = readChangeWords(o.words, repeat.scheduled, {
    now: new Date(now),
    timeZone: timeZone(),
  });
  if ("refused" in to) throw new PlainError("refused", to.refused);
  // The task's time as the task reader reads it, at the start or in its words, for a notice in hours.
  const task = readTasks(o.path, note.text, reachIn(d.index, o.path)).find(
    (t) => t.line === o.line,
  );
  const plan = planChangeRepeat(note.text, o.line, to, dayOn(now), lineDays(d, o.path), task?.time);
  if (plan.kind === "refused") throw new PlainError("refused", plan.reason);
  // The line's words change, and with them its reminder's key: the old key's open reminder is
  // answered, as on Skip, so the task does not ring twice or for a date it left.
  const before = openKeysOf(d, o.path, note.text, (t) => t.line === o.line);
  // One journalled change: hash first, history snapshot, atomic write; `change undo` takes it back.
  const r = d.writer.change({
    kind: "task change-repeat",
    author: AUTHOR,
    reason: "Changed a task's repeat",
    ops: [{ op: "write", path: o.path, content: plan.content, expected: o.hash }],
  });
  for (const key of openKeysOf(d, o.path, plan.content, () => true)) before.delete(key);
  answerGone(d, before);
  return {
    path: o.path,
    hash: sha256(d.writer.read(o.path) ?? Buffer.from("")),
    next: plan.next,
    repeat: describeLong(to.rule, to.lang),
    change: r.id,
  };
}

/** The reminder keys (and earlier-notice keys) of the open tasks in a note's text that pass `pick`. */
function openKeysOf(d: TaskDeps, path: string, text: string, pick: (t: Task) => boolean) {
  const tasks = readTasks(path, text, reachIn(d.index, path));
  const keys = reminderKeys(path, text, tasks);
  const out = new Set<string>();
  for (const task of tasks) {
    const key = !task.done && pick(task) ? keys.get(task) : undefined;
    if (!key) continue;
    out.add(key);
    if (task.remind)
      out.add(
        subKey(key, task.day ? "notice" : "undated", `${task.remind.day} ${task.remind.time}`),
      );
  }
  return out;
}

/** Answer the reminders of tasks that no longer exist as they were, and tell the notifier. */
function answerGone(d: TaskDeps, keys: Iterable<string>) {
  const answered: string[] = [];
  for (const key of keys) {
    try {
      if (
        d.writer.records.moveReminder(key, ["open", "missed", "held", "snoozed"], "answered", {
          at: d.now ?? Date.now(),
        })
      )
        answered.push(key);
    } catch {
      /* The next reminder check answers it as gone. */
    }
  }
  if (answered.length) d.retract?.(answered);
}

/**
 * Set a task's reminder bracket to another moment, as Tomorrow does on an undated task's reminder
 * (docs/task-reminder-offer-plan.md, part B): the line keeps everything else, and the write checks
 * the note's hash first, as every task write does.
 */
export function setBracket(
  d: TaskDeps,
  o: { path: string; line: number; hash: string; day: string; time: string },
): { path: string; hash: string } {
  const { note } = taskAt(d, o.path, o.line, o.hash);
  // Counted as `taskAt` counts them, or another task's reminder is the one changed.
  const parts = note.text.split(/(\r\n|\n|\r)/);
  const at = (o.line - 1) * 2;
  const body = parts[at] ?? "";
  const next = body.replace(
    /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)(?=\s*(?:\^[A-Za-z0-9-]+)?\s*$)/,
    `(@${o.day} ${o.time})`,
  );
  if (next === body) throw new CommandError("usage", "There is no reminder on that line.");
  parts[at] = next;
  const r = d.writer.write({
    path: o.path,
    content: parts.join(""),
    expected: o.hash,
    author: AUTHOR,
    reason: "Moved a reminder",
  });
  return { path: o.path, hash: r.hash };
}

/**
 * The day a link in a task's line gives it, as `readTasks` reads it: the daily note it reaches, or
 * a daily note's path before that note is made (a repeating task's next occurrence links to one).
 */
function linkDay(d: TaskDeps, l: LinkRef, path: string): string | undefined {
  return dayLinkIn(d.index, path)(l);
}

/** What moving one task does: change a link in its line, or carry the line to the day's note. */
type MovePlan = { kind: "relink"; line: string } | { kind: "carry"; line: string };

/**
 * A line with a link to its day added: at the end, before a reminder bracket and a block anchor,
 * which stay last (docs/task-reminder-offer-plan.md).
 */
export function withDayLink(source: string, link: string): string {
  const at = tailStart(source);
  const rest = source.slice(at);
  return `${source.slice(0, at)} ${link}${rest ? ` ${rest.trimStart()}` : ""}`;
}

/**
 * Work out one task's move from the note as it was listed, or refuse in plain words. The checks
 * for what may move are here once, so one task and many are refused alike.
 */
function planMove(
  d: TaskDeps,
  o: { path: string; line: number },
  note: { text: string },
  source: string,
  to: string,
): MovePlan {
  const unit = unitAt(note.text, o.line);
  if (unit?.kind !== "item" || unit.first !== o.line || unit.label !== "Task")
    throw new CommandError("usage", "There is no task on that line.");
  const own = dayOfPath(o.path);
  const reach = reachIn(d.index, o.path);
  const task = readTasks(o.path, note.text, reach).find((t) => t.line === o.line);
  const byHand = () =>
    new PlainError(
      "refused",
      "This task's day is written in a way I cannot change. Change it by hand.",
    );
  // The link in its line that dates it, with what it is written as: once in the line, and to no
  // heading of the day's note, which another day's has not.
  const dating = () => {
    const link = parseNote(o.path, note.text).links.find(
      (l) =>
        l.line === o.line &&
        !l.embed &&
        !isLinkBack(source, l) &&
        linkDay(d, l, o.path) === task?.day,
    );
    const wrote = link?.source === "body" ? `[[${link.raw}]]` : undefined;
    if (!link || !wrote || link.anchor || source.split(wrote).length !== 2) throw byHand();
    const bar = link.raw.indexOf("|");
    return { wrote, label: bar < 0 ? undefined : link.raw.slice(bar + 1) };
  };
  // The task is read again with the line as it will be: due on the day asked for and its `!` as it
  // was, or nothing is changed. A second link to a day would date it once the first is gone, one
  // taken from before a `!` would let it through a Focus, and one added inside a code span that ends
  // on a later line is no link: a line with a mark that may run on is read in its whole note.
  const relink = (line: string): MovePlan => {
    const right = (text: string, at: number) => {
      const after = readTasks(o.path, text, reach).find((t) => t.line === at);
      return after?.day === to && !!after.important === !!task?.important;
    };
    const alone = !/[`$<%\\]/.test(line) && right(`${line.trimStart()}\n`, 1);
    if (!alone) {
      const rows = note.text.split("\n");
      rows[o.line - 1] = line;
      if (!right(rows.join("\n"), o.line)) throw byHand();
    }
    return { kind: "relink", line };
  };
  // In a daily note, a task moved on by a link to a later day (docs/task-reminder-offer-plan.md):
  // to a day after the note's own, that link changes in place; to the note's own day or an earlier
  // one, the link goes and the line moves as any daily task does, so it is never left due on the
  // later day.
  const forward = own && task?.day && task.day !== own ? task.day : undefined;
  if (!own || (forward && to > own)) {
    // Dated by a link: the wikilink that reaches its day's note becomes one to the new day; an
    // undated task gets one. A day given any other way is changed by hand.
    const target = dailyPathOf(to).replace(/\.md$/i, "");
    if (task?.day) {
      const { wrote, label } = dating();
      // The words it shows are the user's and stay; words that name a day would name the old one.
      const named =
        label === undefined
          ? null
          : readWhenPlaced(label, { now: new Date(d.now ?? Date.now()), timeZone: timeZone() });
      if (named && ("ambiguous" in named || named.named)) throw byHand();
      const next = `[[${target}${label === undefined ? "" : `|${label}`}]]`;
      return relink(source.replace(wrote, () => next));
    }
    // An undated task with a reminder: the reminder moves to that day, at its time, and the task
    // stays undated (docs/task-reminder-offer-plan.md, part B).
    if (task?.remind)
      return {
        kind: "relink",
        line: source.replace(
          /\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\)(?=\s*(?:\^[A-Za-z0-9-]+)?\s*$)/,
          `(@${to} ${task.remind.time})`,
        ),
      };
    return relink(withDayLink(source, `[[${target}]]`));
  }
  if (forward) {
    const { wrote, label } = dating();
    if (label !== undefined) throw byHand();
    // The link goes, with one of the two spaces round it, or the one before it where the line or a
    // clause ends there. Every other space stays, the line's indent too, and two words it stood
    // between are never joined, but in Chinese and Japanese, which put no space there.
    const at = source.indexOf(wrote);
    const before = source.slice(0, at);
    const after = source.slice(at + wrote.length);
    const spaced = /[ \t]$/.test(before);
    if (spaced && /^[ \t]/.test(after)) source = before + after.slice(1);
    else if (/[^\s\]][ \t]$/.test(before) && /^(?:$|[,.;:!?，。；：！？、)）])/.test(after))
      source = before.slice(0, -1) + after;
    else if (
      /(?![\p{scx=Han}\p{scx=Hira}\p{scx=Kana}])[\p{L}\p{M}\p{N}]$/u.test(before) &&
      /^(?![\p{scx=Han}\p{scx=Hira}\p{scx=Kana}])[\p{L}\p{M}\p{N}]/u.test(after)
    )
      source = `${before} ${after}`;
    else source = before + after;
    // Back to the note's own day: the line stays where it is, without the link.
    if (to === own) return relink(source);
  }
  // Already here, including its descendants: no carry and no cross-note checks are needed.
  if (dailyPathOf(to) === o.path) return { kind: "carry", line: source };
  // Check all descendant ids before consulting backlinks, so a restricted caller cannot learn
  // anything about hidden referring notes. The feature switch still gates carried backlinks.
  const ids = note.text
    .split(/\r\n|\n|\r/)
    .slice(unit.first - 1, unit.last)
    .flatMap((line) => /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/.exec(line)?.[1] ?? []);
  if (ids.length && d.restricted && dailyPathOf(to) !== o.path)
    throw new PlainError(
      "refused",
      "Tasks with a block id are moved in Pompom, which keeps their links.",
    );
  if (
    d.restricted &&
    dailyPathOf(to) !== o.path &&
    parseNote(o.path, note.text).headings.some((h) => h.line >= unit.first && h.line <= unit.last)
  )
    throw new PlainError(
      "refused",
      "Tasks with headings are moved in Pompom, which keeps their links.",
    );
  if (dailyPathOf(to) !== o.path && !d.carryLinks)
    for (const id of ids) {
      const linked = d.index.db
        .prepare("select 1 from links where dest = ? and (anchor = ? or anchor = ?) limit 1")
        .get(o.path, `^${id}`, id);
      if (linked)
        throw new PlainError(
          "refused",
          "Other notes link to this task, so it was not moved. Move it by hand to keep their links.",
        );
    }
  // Unselected open descendants travel too. Refuse an incompatible later day as a whole.
  const descendants = readTasks(o.path, note.text, reachIn(d.index, o.path)).filter(
    (t) => !t.done && t.line > unit.first && t.line <= unit.last,
  );
  if (dailyPathOf(to) !== o.path && descendants.some((t) => t.day && t.day > to))
    throw new PlainError(
      "refused",
      "A task in this block links to a later day. Move it by hand to keep its day.",
    );
  // Carried into the day's note, a link in the line to a later day would make it due then, not on
  // the day asked for (the later-day rule): moved by hand instead.
  const rows = note.text.split(/\r\n|\n|\r/);
  const later = [source, ...descendants.map((t) => rows[t.line - 1] as string)].some((line) =>
    parseNote(o.path, `${line.trimStart()}\n`).links.some((l) => {
      if (l.embed || isLinkBack(line, l)) return false;
      // A daily note not made yet counts too: it would date the task once it is.
      const day = linkDay(d, l, o.path);
      return day !== undefined && day > to;
    }),
  );
  if (later)
    throw new PlainError(
      "refused",
      "This task links to a later day, so in that day's note it would be due then. Move it by hand.",
    );
  return { kind: "carry", line: source };
}

/**
 * Move several tasks to one day as ONE journalled change: each source note is written once with
 * all its subtrees gone or lines relinked, the day's note once with every subtree added, so
 * one undo puts every task back. A task that cannot move (private, unsafe structure, linked by its
 * block id and so on) stays where it is and comes back in `left` with its reason; the rest still
 * move. A note that changed since it was listed refuses the whole change, so the screen reads again.
 */
export function moveTasks(
  d: TaskDeps,
  o: {
    tasks: { path: string; line: number; hash: string }[];
    to: string;
    /**
     * Whether the privacy question with this token was answered (Private I21): a task in a private
     * note moves into a private day at once, and into a public one only once asked and accepted.
     */
    answer?: (token: string) => boolean;
  },
): {
  moved: number;
  /** The day the tasks were sent to. */
  to: string;
  left: { path: string; line: number; reason: string }[];
  change?: number;
  /** Where each moved task went and its source note's hash after, for one task's answer. */
  results: { from: string; to: string; hash: string }[];
} {
  return withParseCache(() => moveTasksUncached(d, o));
}

function moveTasksUncached(
  d: TaskDeps,
  o: {
    tasks: { path: string; line: number; hash: string }[];
    to: string;
    /**
     * Whether the privacy question with this token was answered (Private I21): a task in a private
     * note moves into a private day at once, and into a public one only once asked and accepted.
     */
    answer?: (token: string) => boolean;
  },
): {
  moved: number;
  /** The day the tasks were sent to. */
  to: string;
  left: { path: string; line: number; reason: string }[];
  change?: number;
  /** Where each moved task went and its source note's hash after, for one task's answer. */
  results: { from: string; to: string; hash: string }[];
} {
  const to = dayOfPath(dailyPathOf(o.to));
  if (!to) throw new CommandError("usage", `"${o.to}" is not a day (YYYY-MM-DD).`);
  const target = dailyPathOf(to);
  const left: { path: string; line: number; reason: string }[] = [];
  const policy = readPolicy(d.vault);
  const batch = planBlockMoves({
    index: {
      nameData: () => d.index.nameData(),
      privacyByKey: (path) => d.index.privacyByKey(path),
      privacyOf: (path) => d.index.privacyOf(path),
      publicNames: () => d.index.publicNames(),
      attachmentLeaving: (path) => d.index.attachmentLeaving(path),
      linkSources: (keys, dest) =>
        d.index
          .linkSources(keys, dest)
          // Judged on the bytes now, not the index's last word: a note made private since is hidden.
          .filter(
            (path) =>
              !d.restricted ||
              (d.index.privacyOf(path) === "public" &&
                privacyNow(d, path, d.writer.read(path)?.toString("utf8") ?? null) === "public"),
          ),
    },
    writer: d.writer,
    policy,
  });
  type Selection = { path: string; line: number; hash: string; unit: Unit; text: string };
  const selections: Selection[] = [];
  const seen = new Set<string>();
  const refuse = (t: { path: string; line: number }, e: unknown) => {
    if (e instanceof CommandError && e.code === "refused") {
      if (!left.some((l) => l.path === t.path && l.line === t.line))
        left.push({ path: t.path, line: t.line, reason: e.message });
    } else throw e;
  };
  // Validate every supplied hash, even a duplicate or a child that an ancestor will cover.
  // No planning result may hide a stale selection or make a partial write on conflict.
  for (const t of o.tasks) {
    try {
      const bytes = batch.read(t.path);
      const text = bytes?.toString("utf8") ?? null;
      if (d.restricted && (!bytes || privacyNow(d, t.path, text) !== "public"))
        throw new PlainError("refused", NOT_HERE);
      if (!bytes) throw new CommandError("not_found", `${t.path} is not there.`);
      if (sha256(bytes) !== t.hash)
        throw new PlainError("conflict", "The note changed since the list was made. Look again.");
      const key = `${t.path}:${t.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // A task in a private note moves too (Private I21, 23 November 2026): dated by a link in
      // place, its words never leave the note; carried from a private day, the move below asks
      // before the words are no longer private, and moves into a private day at once.
      const unit = unitAt(text as string, t.line);
      if (unit?.kind !== "item" || unit.first !== t.line || unit.label !== "Task")
        throw new CommandError("usage", "There is no task on that line.");
      selections.push({ ...t, unit, text: text as string });
    } catch (e) {
      refuse(t, e);
    }
  }
  // Each source retains input order except that an ancestor is considered before its children.
  // Failed ancestors do not cover anything: their selected descendants get their own attempt.
  const ordered: Selection[] = [];
  const add = (t: Selection) => {
    if (ordered.includes(t)) return;
    const parent = selections.find(
      (p) => p.path === t.path && p.line < t.line && p.unit.last >= t.unit.last,
    );
    if (parent) add(parent);
    ordered.push(t);
  };
  for (const t of selections) add(t);
  const carried: Selection[] = [];
  let steps = 0;
  const done: Array<{ path: string; carried: boolean }> = [];
  /** The reminder keys (and earlier-notice keys) of the open tasks in a note's text that pass `pick`. */
  const reminderKeysOf = (path: string, text: string, pick: (t: Task) => boolean) =>
    openKeysOf(d, path, text, pick);
  const reminders = new Set<string>();
  /** Questions a carried task's move asks before anything is no longer private. */
  const asked: { q: PrivacyQuestion; task: [string, number, string] }[] = [];
  /**
   * Notes whose privacy a judged move may change, the move's own source and day: "asked" when the
   * question below covers them, "private" when they may only become private (at once).
   */
  const judged = new Map<string, "asked" | "private">();
  const existing = batch.read(target);
  for (const t of ordered) {
    try {
      if (
        carried.some((p) => p.path === t.path && p.line <= t.line && p.unit.last >= t.unit.last)
      ) {
        done.push({ path: t.path, carried: true });
        continue;
      }
      const source = t.text.split(/\r\n|\n|\r/)[t.line - 1] as string;
      // Before any planning, so what is past the limit costs nothing.
      if (steps >= MOVE_LIMIT && t.path !== target)
        throw new PlainError(
          "refused",
          `One move takes ${MOVE_LIMIT} tasks, and this was past them. Move the rest again.`,
        );
      const plan = planMove(d, t, { text: t.text }, source, to);
      if (plan.kind === "carry" && t.path === target) continue;
      steps++;
      if (plan.kind === "carry") {
        if (existing) mayChange(d, target, existing.toString("utf8"));
        else batch.create(target, withNoteId("").text);
        try {
          const mine: { q: PrivacyQuestion; task: [string, number, string] }[] = [];
          const paths: Array<[string, "asked" | "private"]> = [];
          batch.move(
            {
              from: t.path,
              line: t.line,
              to: target,
              leave: "nothing",
              expected: t.hash,
              span: [t.unit.first, t.unit.last],
              taskTop: true,
            },
            // The terminal without the Private grant never gets this far with a private note;
            // for it the planner's refusal stands.
            d.restricted
              ? undefined
              : (q, both) => {
                  // Into Private at once, said with Undo; anything else asks (23 November).
                  const how = q.becomes === "private" ? "private" : "asked";
                  if (how === "asked") mine.push({ q, task: [t.path, t.line, t.hash] });
                  for (const p of both) paths.push([p, how]);
                },
          );
          asked.push(...mine);
          for (const [p, how] of paths) if (judged.get(p) !== "asked") judged.set(p, how);
        } catch (e) {
          // What a planner says can name a note the caller may not see: it gets one fixed answer.
          if (d.restricted && e instanceof CommandError && e.code === "refused")
            throw new PlainError("refused", RESTRICTED_REFUSAL);
          throw e;
        }
        carried.push(t);
      } else {
        // Re-plan on the current line so earlier block-link edits cannot be overwritten.
        batch.replaceLine(t.path, t.line, (current) => {
          const rows = t.text.split(/\r\n|\n|\r/);
          rows[t.line - 1] = current;
          return planMove(d, t, { text: rows.join("\n") }, current, to).line;
        });
        if (!existing) batch.create(target, withNoteId("").text);
      }
      for (const key of reminderKeysOf(
        t.path,
        t.text,
        (task) =>
          task.line >= t.line && task.line <= (plan.kind === "carry" ? t.unit.last : t.line),
      ))
        reminders.add(key);
      done.push({ path: t.path, carried: plan.kind === "carry" });
    } catch (e) {
      if (e instanceof PlainError && e.message === NOT_HERE) throw e;
      refuse(t, e);
    }
  }
  const position = (t: { path: string; line: number }) =>
    o.tasks.findIndex((x) => x.path === t.path && x.line === t.line);
  left.sort((a, b) => position(a) - position(b));
  if (!done.length) return { moved: 0, to, left, results: [] };
  const ops = batch.ops();
  if (!ops.length) return { moved: 0, to, left, results: [] };
  // One question for the whole move, bound to every task's own (Private I21): the words of each
  // carried from a private day that would no longer be private, asked before anything is written.
  if (asked.length) {
    // Bound to what the caller saw: every task of the move (note, line and hash), the day as it
    // was (a day the move creates gets a fresh note id, so never its text) and the policy.
    // And to what the question said: which tasks asked and why, so a task that could not move
    // when asked (and so said nothing) asks again once it can (Codex, 1 December 2026).
    const key = (t: { path: string; line: number; hash: string }) =>
      `${t.path}\u0000${t.line}\u0000${t.hash}`;
    const token = tokenOf({
      asked: asked
        .map(
          (a) =>
            `${key({ path: a.task[0], line: a.task[1], hash: a.task[2] })}\u0000${a.q.becomes}\u0000${a.q.message}`,
        )
        .sort(),
      taskMove: o.tasks.map(key).sort(),
      to,
      day: existing ? sha256(existing) : null,
      policy,
    });
    if (!o.answer?.(token))
      throw privacyRefusal(
        {
          message: [...new Set(asked.map((a) => a.q.message))].join(" "),
          becomes: asked.some((a) => a.q.becomes === "public") ? "public" : "unknown",
          token,
        },
        "move",
      );
  }
  // Source, destination and rewritten links keep their classification under this policy, but for
  // the notes a judged move changes: those the question above covers, or that become private.
  for (const op of ops) {
    if (op.op !== "write" && op.op !== "create") continue;
    const text =
      typeof op.content === "string" ? op.content : Buffer.from(op.content).toString("utf8");
    const before = d.writer.read(op.path);
    const after = classifyNote(op.path, text, policy);
    const how = judged.get(op.path);
    if (how === "asked" || (how === "private" && after === "private")) continue;
    if (after !== classifyNote(op.path, before?.toString("utf8") ?? "", policy))
      throw new PlainError(
        "refused",
        "This move would change a note's privacy. Use the block menu.",
      );
  }
  if (guardOf(readPolicy(d.vault)) !== guardOf(policy))
    throw new PlainError("conflict", "The notes changed just now; nothing was moved. Try again.");
  // Destination first, including when an in-place date edit there joined incoming subtrees.
  ops.sort((a, b) => Number(b.path === target) - Number(a.path === target));
  const r = d.writer.change({
    kind: "task move",
    mayOpen: "asked",
    author: AUTHOR,
    reason: `Moved ${done.length} task${done.length === 1 ? "" : "s"} to ${to}`,
    ops,
    guard: guardOf(policy),
  });
  // A task left behind that reads the same keeps its reminder: only keys nothing still uses go.
  for (const path of new Set(done.map((x) => x.path)))
    for (const key of reminderKeysOf(
      path,
      (batch.read(path) as Buffer).toString("utf8"),
      () => true,
    ))
      reminders.delete(key);
  answerGone(d, reminders);
  const results = [...new Set(done.map((t) => t.path))].map((from) => ({
    from,
    to: done.some((t) => t.path === from && t.carried) ? target : from,
    hash: sha256(d.writer.read(from) as Buffer),
  }));
  return { moved: done.length, to, left, change: r.id, results };
}

/**
 * Move a task to another day. A task in a daily note moves to that day's note in one journalled
 * change; a task dated by a link has the link changed in place. A private or unknown note's task,
 * and a task other notes link to by its block id, are not moved in Phase 1: Pompom says so.
 */
export function moveTask(
  d: TaskDeps,
  o: {
    path: string;
    line: number;
    hash: string;
    to: string;
    answer?: (token: string) => boolean;
  },
): { from: string; to: string; change?: number; hash: string } {
  const r = moveTasks(d, { tasks: [o], to: o.to, ...(o.answer ? { answer: o.answer } : {}) });
  const why = r.left[0];
  if (why) throw new PlainError("refused", why.reason);
  const res = r.results[0];
  // Already in that day's note: nothing to do.
  if (!res) return { from: o.path, to: o.path, hash: o.hash };
  return {
    from: res.from,
    to: res.to,
    ...(r.change !== undefined ? { change: r.change } : {}),
    hash: res.hash,
  };
}

/**
 * Set a reminder your own words asked for, on leaving the note (docs/reminders-review-plan.md, A3):
 * the editor has saved the line as typed, so history holds your words; here core reads that line
 * again, as it was typed, and writes the line its offer would, in one journalled change, the day's
 * note made with it if missing. Nothing is set when the line is not there as typed (it changed
 * meanwhile), when the note's hash is not the one given, or when the reading is not certain and
 * the writer's own ("remind me"): the chip is then still there when the note is next opened.
 */
/** What `task set` did: set, with the change to undo, or not, and why. */
export type SetAsked =
  | { set: true; path: string; hash: string; line: string; says: string; change: number }
  | { set: false; path: string; why: string };

export function setAsked(
  d: TaskDeps,
  o: {
    path: string;
    line: number;
    hash: string;
    text: string;
    typedAt: number;
    /** The runs of the line typed by hand in this session, as offsets in its text. */
    typed: [number, number][];
    hasDayLink?: boolean | undefined;
    linkedDay?: string | undefined;
  },
): SetAsked {
  const no = (why: string): SetAsked => ({ set: false, path: o.path, why });
  const note = readNote(d, o.path);
  if (!note) throw new CommandError("not_found", `No note called "${o.path}".`);
  mayChange(d, o.path, note.text);
  if (sha256(note.bytes) !== o.hash) return no("The note changed meanwhile, so nothing was set.");
  // The line number is the editor's, not the parser's: there a stray `\r` ends no line.
  const source = note.text.split(/\r?\n/)[o.line - 1];
  if (source !== o.text) return no("The line changed meanwhile, so nothing was set.");
  const noteDay = dayOfPath(o.path);
  const offer = offerFor({
    line: o.text,
    typedAt: o.typedAt,
    now: d.now ?? Date.now(),
    ...(noteDay ? { noteDay } : {}),
    hasDayLink: o.hasDayLink === true || o.linkedDay !== undefined,
    linkedDay: o.linkedDay,
    newId: randomId(6),
    repeating: repeatingOn(d),
  });
  if (!offer?.own) return no("These words do not ask for a reminder to set.");
  // Only words you typed give that authority: every character of the ask typed in this session.
  if (!coveredBy(o.typed, offer.own.start, offer.own.end))
    return no("Those words were not typed here, so nothing was set.");
  // The line replaced in place, its line ending kept.
  const parts = note.text.split(/(\r?\n)/);
  parts[(o.line - 1) * 2] = offer.line;
  const content = parts.join("");
  const r = d.writer.change({
    kind: "task set",
    author: AUTHOR,
    reason: "Set the reminder you asked for",
    ops: [
      ...(dailyPathOf(offer.day) === o.path ? [] : dayNoteOps(d, offer.day)),
      { op: "write", path: o.path, content, expected: o.hash },
    ],
  });
  return {
    set: true,
    path: o.path,
    hash: sha256(d.writer.read(o.path) ?? Buffer.from("")),
    line: offer.line,
    says: offer.says,
    change: r.id,
  };
}

/** Whether runs cover every character from `from` to `to`. */
function coveredBy(runs: [number, number][], from: number, to: number): boolean {
  let reached = from;
  for (const [a, b] of [...runs].sort((x, y) => x[0] - y[0]))
    if (a <= reached && b > reached) reached = b;
  return reached >= to;
}
