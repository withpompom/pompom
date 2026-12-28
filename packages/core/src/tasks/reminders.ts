// Reminders (step 19). Every open task with a day and a time is a reminder at that wall-clock
// minute, in this Mac's time zone. Each check looks at the window since the last one, kept in the
// records: a reminder due in it and at most five minutes ago is shown; one due longer ago (the Mac
// asleep, or Pompom stopped) is counted missed, and all missed together make one notification.
// A reminder is claimed in the records before anything is sent, and only the claim that wrote it
// sends, so nothing is ever sent twice. The words go through the strong boundary: a task in a
// private or unknown note sends only "Reminder from Pompom".
import { createHash, randomBytes } from "node:crypto";
import { lineRange } from "../history/reverse.ts";
import {
  BoundaryError,
  comingUp,
  constant,
  morningTasks,
  type Sourced,
  send,
  sourcesOf,
} from "../privacy/boundary.ts";
import type { SearchIndex } from "../search/store.ts";
import { pathHash, readSettings } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { Records, ReminderRow, ReminderState } from "../write/records.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { reachIn } from "./day-link.ts";
import { LEAD_ENDS, LEAD_TIME } from "./lead-time.ts";
import { isQuiet, quietIn } from "./quiet.ts";
import { withoutRepeat } from "./repeat.ts";
import { moveTask, setBracket, tickTask } from "./task-writes.ts";
import { readTasks, type Task, taskParse } from "./tasks.ts";

/** How late a reminder may be and still be shown on its own. */
export const LATE_MS = 5 * 60 * 1000;

/** How far back reminders are put in the bell again when Pompom's records were lost. */
export const RECOVER_MS = 24 * 60 * 60 * 1000;

/** When an unanswered reminder is sent once more (the decision: once, after 10 minutes). */
export const NUDGE_MS = 10 * 60 * 1000;

/** What kind of notice a delivery is: the reminder, its one nudge, or one of the fixed ones. */
/** `morning`: the day's tasks with no time, once each morning (B4). */
export type NoticeKind = "reminder" | "nudge" | "missed" | "held" | "test" | "morning";

/** A notice to deliver: the approved words, and for a reminder its opaque id for answers. */
export type Notice = Approved & {
  kind: NoticeKind;
  key?: string;
  actionId?: string;
  /**
   * A notice before the event (part B): its notification answers the notice only, never the task
   * (docs/reminders-review-plan.md, A4): Got it, and the snoozes that still land before the event.
   */
  before?: true;
  /**
   * The snoozes offered beyond the first answers: for a notice those that land before the event's
   * own time (A4), for a task In 1 hour and, before 17:00, This evening (B2).
   */
  later?: NoticeLater[];
  /** The morning notice: how many tasks it counts, never which (its card says "Show it" or "Show them"). */
  count?: number;
};

/**
 * The snoozes a notification offers beyond its first answers: a notice's In 1 hour and Tomorrow
 * (A4), and a task's own In 1 hour and This evening (B2).
 */
export type NoticeLater = "hour" | "evening" | "tomorrow";

/** How long a morning notice that could not be sent waits before it is tried again (B4). */
const MORNING_RETRY_MS = 10 * 60 * 1000;
/** How many days done the morning notice remembers, against a clock that goes back. */
const MORNING_DAYS_KEPT = 14;

/** This evening, on the wall clock (B2). */
export const EVENING = "18:00";
/** This evening is offered until an hour before it, so it is never a snooze of a few minutes. */
const EVENING_OFFERED_UNTIL = "17:00";

/**
 * Where a snooze would bring a reminder back, on the wall clock: an hour on, this evening at 18:00,
 * or the same time tomorrow.
 */
function laterAt(later: NoticeLater, now: number, zone: string): number {
  if (later === "hour") return now + 3_600_000;
  const [day, time] = wall(now, zone).split("T") as [string, string];
  if (later === "evening") return dueAt(day, EVENING, zone);
  return dueAt(nextDay(day), time.slice(0, 5), zone);
}

/** A task's own reminder's snoozes beyond In 10 minutes: In 1 hour, and This evening before 17:00 (B2). */
export function taskLater(now: number, zone: string): NoticeLater[] {
  const time = (wall(now, zone).split("T")[1] ?? "").slice(0, 5);
  return time < EVENING_OFFERED_UNTIL ? ["hour", "evening"] : ["hour"];
}

/** The snoozes of a notice that come back before its event (the start of its day if untimed). */
export function noticeLater(r: Reminder, now: number, zone: string): NoticeLater[] {
  const event = eventDue(r, zone);
  return (["hour", "tomorrow"] as const).filter((l) => laterAt(l, now, zone) < event);
}

export { dueAt, macZone } from "./clock.ts";

import { dueAt, macZone, nextDay, quietAt, wall } from "./clock.ts";

export interface Reminder {
  key: string;
  task: Task;
  /** The note's text hash when the task was read. */
  hash: string;
  due: number;
  /**
   * What it is (docs/task-reminder-offer-plan.md, part B): a task's own day and time ("event"), a
   * notice before it from the task's reminder bracket ("notice"), or an undated task's bracket
   * ("undated"). Left out, an event.
   */
  kind?: "event" | "notice" | "undated";
  /** The wall-clock day and time it is due at. */
  at: { day: string; time: string };
}

/** A key made from another and some more: a notice's or an undated reminder's own. */
export const subKey = (base: string, ...more: string[]) =>
  createHash("sha256")
    .update([base, ...more].join("\0"))
    .digest("hex")
    .slice(0, 32);

/**
 * A reminder's key: its note (by id, or path), its words, its day and its time. Identical open tasks
 * at the same time in one note are one reminder: ticking or deleting one never changes another's key.
 */
function keysFor(path: string, text: string, tasks: Task[]): Map<Task, string> {
  const id = taskParse(path, text).id;
  const note = typeof id === "string" || typeof id === "number" ? `id:${id}` : `path:${path}`;
  const out = new Map<Task, string>();
  for (const t of tasks) {
    const words = sha256(Buffer.from(t.text, "utf8"));
    out.set(
      t,
      createHash("sha256")
        .update([note, words, t.day, t.time].join("\0"))
        .digest("hex")
        .slice(0, 32),
    );
  }
  return out;
}

/** One note's reminders, read as it is now; null when it cannot be read. */
export function remindersIn(
  vault: Vault,
  index: SearchIndex,
  path: string,
  zone: string,
): Reminder[] | null {
  let bytes: Buffer;
  try {
    bytes = vault.readBytes(path);
  } catch {
    return null;
  }
  return remindersOfText(path, bytes.toString("utf8"), zone, reachIn(index, path));
}

/** One note's reminders from its text: notices and undated reminders with their own keys. */
export function remindersOfText(
  path: string,
  text: string,
  zone: string,
  resolve: Parameters<typeof readTasks>[2],
): Reminder[] {
  const tasks = readTasks(path, text, resolve);
  const keys = keysFor(path, text, tasks);
  const hash = sha256(Buffer.from(text, "utf8"));
  const out: Reminder[] = [];
  for (const t of tasks) {
    if (t.done) continue;
    const key = keys.get(t) as string;
    if (t.day && t.time)
      out.push({
        key,
        task: t,
        hash,
        due: dueAt(t.day, t.time, zone),
        kind: "event",
        at: { day: t.day, time: t.time },
      });
    if (!t.remind) continue;
    const due = dueAt(t.remind.day, t.remind.time, zone);
    const moment = `${t.remind.day} ${t.remind.time}`;
    if (t.day) {
      // A notice comes before the event: its time, or the start of its day when it has none.
      if (due >= dueAt(t.day, t.time ?? "00:00", zone)) continue;
      out.push({
        key: subKey(key, "notice", moment),
        task: t,
        hash,
        due,
        kind: "notice",
        at: t.remind,
      });
    } else
      out.push({
        key: subKey(key, "undated", moment),
        task: t,
        hash,
        due,
        kind: "undated",
        at: t.remind,
      });
  }
  return out;
}

/** Every open task with a day and a time, as a reminder, each note read as it is now. */
export function reminders(vault: Vault, index: SearchIndex, zone: string = macZone()): Reminder[] {
  return readReminders(vault, index, zone).found;
}

/** As `reminders`, saying too whether any note with open tasks could not be read. */
function readReminders(
  vault: Vault,
  index: SearchIndex,
  zone: string,
): { found: Reminder[]; unreadable: string[] } {
  const rows = index.db
    .prepare(
      "select distinct n.path from tasks t join notes n on n.id = t.note where t.done = 0 order by n.path",
    )
    .all() as { path: string }[];
  const out: Reminder[] = [];
  const unreadable: string[] = [];
  // Notes moved in from another notebook keep their tasks quiet unless the user chose otherwise (the
  // migration plan's decision 1), for as long as that move in is not undone.
  const quiet = quietIn(readSettings(vault).settings.migrations);
  for (const { path } of rows) {
    if (quiet.size && quiet.has(pathHash(path))) continue;
    const got = remindersIn(vault, index, path, zone);
    if (got === null) unreadable.push(path);
    else out.push(...got.filter((r) => !isQuiet(quiet, r.task)));
  }
  // Identical tasks in one note are one reminder: found once.
  const seen = new Set<string>();
  return {
    found: out.filter((r) => {
      if (seen.has(r.key)) return false;
      seen.add(r.key);
      return true;
    }),
    unreadable,
  };
}

/**
 * The reminder as its note reads now, found again by its key: the same task, still open, at that day
 * and time, whatever else in the note changed. Null if it is gone; "unread" if the note cannot be
 * read now, to be tried again.
 */
function freshen(
  vault: Vault,
  index: SearchIndex,
  r: Reminder,
  zone: string,
): Reminder | null | "unread" {
  const now = remindersIn(vault, index, r.task.path, zone);
  if (now === null) return "unread";
  return now.find((x) => x.key === r.key) ?? null;
}

/** What a notification says, as the boundary approved it. */
export interface Approved {
  title: string;
  body: string;
}

const UNSHOWN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** Kept aside while marks are read: a code span's words, and a character escaped with a backslash. */
const KEPT = /\uE000(\d+)\uE001/g;

/**
 * A task's words as they read, not as they are written (15 November 2026: the Today card showed
 * "[Example](https://console.example.com/…)"): a link reads as its text, a picture as its
 * description, a wikilink as its shown name, and emphasis, code, highlight and strike marks and HTML
 * tags go. It only ever removes, so nothing a notification may not carry can come of it.
 */
export function asRead(s: string): string {
  const kept: string[] = [];
  const keep = (t: string) => `\uE000${kept.push(t) - 1}\uE001`;
  const url = String.raw`(?:[^()\s]|\([^()\s]*\))*(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?`;
  // A label may hold brackets of its own, a few deep: "Read [the [second] draft](address)".
  let label = String.raw`[^\[\]]`;
  for (let deep = 0; deep < 3; deep++) label = String.raw`(?:[^\[\]]|\[${label}*\])`;
  return (
    s
      .replace(/[\uE000\uE001]/g, "")
      .replace(/(`+)(.+?)\1/g, (_, _m, code: string) => keep(code.trim()))
      .replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => keep(c))
      .replace(new RegExp(String.raw`!\[(${label}*)\]\(${url}\)`, "g"), "$1")
      .replace(new RegExp(String.raw`\[(${label}+)\]\(${url}\)`, "g"), "$1")
      // A picture or a link inside that one's label, its address gone too.
      .replace(new RegExp(String.raw`!?\[(${label}*)\]\(${url}\)`, "g"), "$1")
      .replace(/!?\[\[([^\]|#^]*)(?:[#^]([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (m, t: string, h, a) => {
        const shown = a?.trim() || t.split("/").pop()?.trim() || h?.trim();
        return shown || m;
      })
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/<((?:https?|mailto):[^>\s]+)>/gi, "$1")
      // Only HTML's own inline tags: "do <not> pay" keeps its words.
      .replace(
        /<\/?(?:a|abbr|b|br|cite|code|del|div|em|font|i|ins|kbd|mark|p|q|s|small|span|strike|strong|sub|sup|u)(?:\s[^<>]*)?\/?>/gi,
        "",
      )
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(~~|==)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/\*(?=\S)(.+?)(?<=\S)\*/g, "$1")
      .replace(/(?<![\p{L}\p{N}])_(?=\S)(.+?)(?<=\S)_(?![\p{L}\p{N}])/gu, "$1")
      .replace(KEPT, (_, i: string) => kept[Number(i)] ?? "")
  );
}

/** A file's key as a notification may hold it: with marks in it whose other half was cut off too. */
const SHOWN_KEY = /((?:[?&;]|%3f|%26)(?:k|%6b)(?:=|%3d))[\w*~=`\\-]{43,}/gi;

/**
 * Note text as a notification reads it, on one line. A file's key is written over again here: one
 * with marks in or around it is whole only once they are out, and before anything is cut.
 */
const shownWords = (s: string) =>
  asRead(s)
    .replace(UNSHOWN, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(SHOWN_KEY, `$1${"x".repeat(43)}`);

/**
 * The task's words as they read, control characters out, one line, at most 200 characters: what a
 * notification may show.
 */
export const plainBody = (s: string) =>
  // Cut before reading: a very long line of unclosed marks takes no longer than a short one.
  shownWords(s.slice(0, 2000)).slice(0, 200);

/**
 * The morning notice's words as a notification shows them, at most 200 characters (B4): shortened
 * in the names, as read, never in the counts at its end, and never inside a character
 * (Codex's review, 19 November 2026: a long name once cut "· 5 from earlier days" off; "· 5 overdue" since 22 November 2026).
 */
export function morningBody(s: string): string {
  const all = shownWords(s.slice(0, 4000));
  if (all.length <= 200) return all;
  // The counts at its end are kept whole: ", and 2 more", "· 5 overdue".
  const end = /(?:, and \d+ more)?(?: · \S+ overdue)?$/.exec(all)?.[0] ?? "";
  let head = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
    all,
  )) {
    if (head.length + segment.length > 200 - end.length - 1) break;
    head += segment;
  }
  return `${head.trimEnd()}…${end}`;
}

/** A task's line up to its words: its box, a `!`, a time at the start. */
const BEFORE_WORDS = new RegExp(
  `^\\s*(?:[-*+]|\\d+[.)])\\s+\\[[ xX]\\]\\s*(?:!\\s*)?(?:${LEAD_TIME}${LEAD_ENDS}\\s*)?`,
);

/**
 * The words a reminder shows: the task's line after its checkbox and its time, ending before a day
 * link, a reminder bracket and a block anchor at its end, which mean nothing read aloud.
 */
function wordsSpan(text: string, line: number): { start: number; end: number } | null {
  // Counted as the tasks are, at a lone `\r` too: by `\n` alone the line was another's, or none.
  const { from: start, to } = lineRange(text, line, line);
  const src = text.slice(start, to).replace(/[\r\n]+$/, "");
  const m = BEFORE_WORDS.exec(src);
  if (!m) return null;
  // A repeat suffix is never in a notification (docs/recurring-tasks-plan.md, section 7): read
  // blanked, the same length, so it falls in the tail with the day link before it.
  const tail =
    /(?:\s*\[\[(?:[^\]|#]*\/)?\d{4}-\d{2}-\d{2}(?:[|#][^\]]*)?\]\])?(?:\s*\(@\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?\))?(?:\s+\^[A-Za-z0-9-]+)?\s*$/.exec(
      withoutRepeat(src),
    );
  const end = Math.max(m[0].length, tail ? tail.index : src.length);
  return { start: start + m[0].length, end: start + end };
}

/**
 * Send one reminder through the boundary: the task's words if its note may go to a notification
 * now and is still exactly the text the task was read from, otherwise "Reminder from Pompom".
 */
export async function sendReminder(
  o: { vault: Vault; index: SearchIndex; vaultId?: string },
  r: Reminder,
  deliver: (a: Approved) => void | Promise<void>,
): Promise<void> {
  await send({
    audience: { kind: "notification" },
    vault: o.vault,
    index: o.index,
    ...(o.vaultId ? { vaultId: o.vaultId } : {}),
    request: "notification",
    build: (reads) => {
      const note = reads.note(r.task.path);
      const same = note && sourcesOf(note)[0]?.hash === r.hash;
      let body = constant("notification.private");
      // A private note's notice keeps today's words: "Pompom", "Reminder from Pompom".
      let title: ReturnType<typeof constant> | ReturnType<typeof comingUp> =
        constant("notification.title");
      if (note && same) {
        let text: string;
        try {
          text = o.vault.readBytes(r.task.path).toString("utf8");
        } catch {
          text = "";
        }
        const span =
          sha256(Buffer.from(text, "utf8")) === r.hash ? wordsSpan(text, r.task.line) : null;
        const words = span && reads.notificationWords(r.task.path, r.hash, span.start, span.end);
        if (words) body = words as never;
        // A notice says what is coming, from the event's day and time (part B).
        if (span && r.kind === "notice" && r.task.day)
          title = comingUp(note, r.task.day, r.task.time);
      }
      return { title, body };
    },
    sink: async (bytes) => {
      const f = JSON.parse(bytes.toString("utf8")) as { title: string; body: string };
      await deliver({
        title: plainBody(f.title),
        body: plainBody(f.body) || "Reminder from Pompom",
      });
    },
  });
}

/** A task due on a day with no time, as the morning notice counts it (B4). */
export interface UntimedTask {
  path: string;
  line: number;
  /** The whole note's hash when read: its words are sent only if the note is still that text. */
  hash: string;
}

/**
 * The open tasks due on a day with no time of their own, in every note but those moved in quietly,
 * in the order of their notes' paths and lines (B4). A task with a time reminds by itself. `earlier`
 * counts the open ones with no time from days before it, overdue on Today (19 November 2026).
 */
export function untimedOn(
  vault: Vault,
  index: SearchIndex,
  day: string,
): { tasks: UntimedTask[]; earlier: number; unreadable: boolean } {
  const rows = index.db
    .prepare(
      "select distinct n.path from tasks t join notes n on n.id = t.note where t.done = 0 order by n.path",
    )
    .all() as { path: string }[];
  const quiet = quietIn(readSettings(vault).settings.migrations);
  const out: UntimedTask[] = [];
  let earlier = 0;
  let unreadable = false;
  for (const { path } of rows) {
    if (quiet.size && quiet.has(pathHash(path))) continue;
    let bytes: Buffer;
    try {
      bytes = vault.readBytes(path);
    } catch {
      unreadable = true;
      continue;
    }
    const hash = sha256(bytes);
    const tasks = readTasks(path, bytes.toString("utf8"), reachIn(index, path));
    for (const t of tasks) {
      if (t.done || !t.day || t.time || isQuiet(quiet, t)) continue;
      if (t.day === day) out.push({ path, line: t.line, hash });
      else if (t.day < day) earlier++;
    }
  }
  return { tasks: out, earlier, unreadable };
}

/**
 * The morning notice through the boundary (B4): "4 tasks today: Call the bank, Order the force
 * sensor, and 2 more". The words of the first two tasks whose notes a notification may carry and
 * that are still the text they were read from; every other task, private ones included, only
 * counted. If the boundary refuses (a note made private as it was sent), the plain words go.
 */
export async function sendMorning(
  o: { vault: Vault; index: SearchIndex; vaultId?: string },
  tasks: UntimedTask[],
  deliver: (a: Approved) => void | Promise<void>,
  earlier = 0,
): Promise<void> {
  const out = (f: Approved) =>
    deliver({
      title: plainBody(f.title),
      body: morningBody(f.body) || "Tasks for today are in Pompom.",
    });
  const go = (plain: boolean) =>
    send({
      audience: { kind: "notification" },
      vault: o.vault,
      index: o.index,
      ...(o.vaultId ? { vaultId: o.vaultId } : {}),
      request: "notification",
      build: (reads) => {
        const titles: Sourced[] = [];
        for (const t of plain ? [] : tasks) {
          if (titles.length === 2) break;
          const note = reads.note(t.path);
          if (!note || sourcesOf(note)[0]?.hash !== t.hash) continue;
          let text: string;
          try {
            text = o.vault.readBytes(t.path).toString("utf8");
          } catch {
            continue;
          }
          if (sha256(Buffer.from(text, "utf8")) !== t.hash) continue;
          const span = wordsSpan(text, t.line);
          const words =
            span && text.slice(span.start, span.end).trim()
              ? reads.notificationWords(t.path, t.hash, span.start, span.end)
              : null;
          if (words) titles.push(words);
        }
        return {
          title: constant("notification.title"),
          body: plain
            ? constant("notification.morning")
            : morningTasks(tasks.length, titles, earlier),
        };
      },
      sink: async (bytes) => out(JSON.parse(bytes.toString("utf8")) as Approved),
    });
  try {
    await go(false);
  } catch (e) {
    // Refused by the boundary: the plain words instead. A failed delivery is the caller's to retry.
    if (!(e instanceof BoundaryError)) throw e;
    await go(true);
  }
}

/** One fixed notification: the missed summary or the test. */
export async function sendFixed(
  o: { vault: Vault; index?: SearchIndex },
  which: "notification.missed" | "notification.test" | "notification.held",
  deliver: (a: Approved) => void | Promise<void>,
): Promise<void> {
  await send({
    audience: { kind: "notification" },
    vault: o.vault,
    ...(o.index ? { index: o.index } : {}),
    request: "notification",
    build: () => ({ title: constant("notification.title"), body: constant(which) }),
    sink: async (bytes) => {
      const f = JSON.parse(bytes.toString("utf8")) as Approved;
      await deliver({ title: plainBody(f.title), body: plainBody(f.body) });
    },
  });
}

export interface CheckResult {
  shown: number;
  missed: number;
  /** Reminders a Focus session held, released when it ended. */
  released?: number;
  /** Open reminders closed because their task changed. */
  answered?: number;
  /** Notifications that could not be sent: claimed, so never tried again. */
  failed: number;
}

/**
 * Look for reminders due since the last check, claim them, and send what was claimed. Run one at a
 * time: the caller queues checks. A reminder whose note cannot be read just now is left for the next
 * check: the window does not move past it.
 */
export async function checkReminders(o: {
  vault: Vault;
  index: SearchIndex;
  records: Records;
  vaultId?: string;
  now: number;
  /** False when notifications are off: reminders are still claimed, and nothing is sent. */
  notify: boolean;
  deliver: (a: Notice) => void | Promise<void>;
  /** Told the notes whose reminders were claimed, so an open Today shows them, sent or not. */
  claimed?: (paths: string[]) => void;
  /** Told the reminders answered or gone, so delivered notifications can be taken back. */
  retract?: (keys: string[]) => void;
  /** The time zone, this Mac's unless a test gives one. */
  zone?: string;
  /** Quiet hours from the settings, such as "22:00-07:30". */
  quietHours?: string;
  /** The clock as it is during the check, for holds that begin part way; `now` unless given. */
  clock?: () => number;
  /** The morning notice's time from the settings, "09:00", or "off" (B4); none, no notice. */
  morningNotice?: string;
}): Promise<CheckResult> {
  const zone = o.zone ?? macZone();
  const last = o.records.lastReminderCheck();
  const lastZone = o.records.reminderZone();
  // The first check with these records starts its window now. If the records were lost, the
  // reminders of the last day still waiting are put back in the bell as missed, without a notice.
  if (last === undefined || last > o.now) {
    let back = 0;
    const backPaths = new Set<string>();
    if (last === undefined) {
      const all = readReminders(o.vault, o.index, zone);
      o.records.inTransaction(() => {
        for (const r of all.found)
          if (r.due <= o.now && r.due > o.now - RECOVER_MS && claimMissed(o.records, r, o.now)) {
            back++;
            backPaths.add(r.task.path);
          }
        // A note that cannot be read now waits with the day it would have been looked at for.
        for (const path of all.unreadable)
          o.records.pendReminderNote(path, o.now - RECOVER_MS, zone);
      });
    }
    o.records.setLastReminderCheck(o.now, zone);
    // Brackets are read from the start with these records: nothing to claim on an upgrade.
    o.records.setMeta("reminder_brackets", "1");
    // Open tabs are told, as for any claim, so the bell lists them now, not at the next change.
    if (backPaths.size) o.claimed?.([...backPaths]);
    return { shown: 0, missed: back, failed: 0 };
  }
  // The first check that reads reminder brackets (part B): those already due are claimed as
  // answered without a notice, so a bracket written before, in Pompom or another app, never rings
  // late on the upgrade.
  if (o.records.meta("reminder_brackets") !== "1") {
    const all = readReminders(o.vault, o.index, zone);
    // From the first try on: one that comes due while a note still cannot be read rings as usual.
    const from = Number(o.records.meta("reminder_brackets_from") ?? o.now);
    const since = Number.isFinite(from) ? from : o.now;
    o.records.inTransaction(() => {
      // Every reminder from a line with a bracket: its words are read without it now, so its
      // key, and perhaps its time, are new.
      for (const r of all.found)
        if (r.task.remind && r.due <= since)
          o.records.claimReminder({
            key: r.key,
            state: "answered",
            at: o.now,
            path: r.task.path,
            day: r.at.day,
            time: r.at.time,
            line: r.task.line,
          });
      // Done once every note was read; one that could not be is looked at again next time.
      if (!all.unreadable.length) o.records.setMeta("reminder_brackets", "1");
      o.records.setMeta("reminder_brackets_from", all.unreadable.length ? String(since) : null);
    });
  }
  /**
   * Whether a reminder is due in a window: since `from`, in the zone then in force, and by now. A
   * reminder still to come under the old zone and due under the new one is due now, never lost.
   */
  const inWindow = (r: Reminder, from: number, fromZone: string | undefined) =>
    r.due <= o.now &&
    (r.due > from ||
      (fromZone !== undefined && fromZone !== zone && dueAt(r.at.day, r.at.time, fromZone) > from));
  const read = readReminders(o.vault, o.index, zone);
  const due = read.found.filter((r) => inWindow(r, last, lastZone));
  /** Where each reminder's window began: lateness counts from then, if it came due before it. */
  const from = new Map<string, number>(due.map((r) => [r.key, last]));
  /** Notes read again this time: their waiting windows go only once their reminders are claimed. */
  const recovered: string[] = [];
  /** Notes that could not be read again during this check: they keep waiting. */
  const pendingAgain = new Set<string>();
  // Notes that could not be read before: their own window, from when they first could not be.
  for (const p of o.records.pendingReminderNotes()) {
    if (read.unreadable.includes(p.path)) continue;
    const got = read.found.filter((r) => r.task.path === p.path && inWindow(r, p.since, p.zone));
    for (const r of got)
      if (!due.includes(r)) {
        due.push(r);
        from.set(r.key, p.since);
      }
    recovered.push(p.path);
  }
  // Notes that cannot be read now wait with the window they missed; the shared window moves on,
  // so a task added later with a time already past is never taken for a missed one.
  for (const path of read.unreadable) o.records.pendReminderNote(path, last, lastZone ?? zone);
  let shown = 0;
  let failed = 0;
  const paths = new Set<string>();
  // A Focus session or quiet hours hold every reminder not marked to interrupt them. Looked at
  // again, on the clock as it is, before each send: a session started during a check counts.
  const clock = o.clock ?? (() => o.now);
  const holding = () => {
    const t = Math.max(o.now, clock());
    return o.records.focusAt(t) !== null || quietAt(t, zone, o.quietHours);
  };
  const holds = (r: Reminder) => !r.task.important && holding();
  const send = o.notify;
  const missed: Reminder[] = [];
  /** Reminders sent or tried in this check: one that fails waits for the next check. */
  const tried = new Set<string>();
  /**
   * Send one notice. It was recorded as waiting to be sent when it was claimed; it is marked sent
   * only if it went and the reminder is still that sending. One that fails, or is cut short by a
   * stop, is sent at a later check, under the same key, so the Mac replaces rather than repeats it.
   */
  const attempt = async (
    rows: { key: string; actionId?: string | undefined }[],
    f: () => Promise<void>,
    summary?: "missed" | "held",
    nudgeAfter?: number,
  ) => {
    for (const r of rows) tried.add(r.key);
    try {
      await f();
      for (const r of rows) o.records.markSent(r.key, r.actionId, summary, nudgeAfter);
    } catch {
      failed++;
    }
  };
  const remind = (r: Reminder, kind: "reminder" | "nudge", actionId: string) =>
    attempt(
      [{ key: r.key, actionId }],
      () =>
        sendReminder(o, r, (a) =>
          o.deliver({
            ...a,
            kind,
            key: r.key,
            actionId,
            ...(r.kind === "notice"
              ? { before: true as const, later: noticeLater(r, o.now, zone) }
              : { later: taskLater(o.now, zone) }),
          }),
        ),
      undefined,
      kind === "reminder" ? o.now + NUDGE_MS : undefined,
    );
  /**
   * One summary for what still waits on it, looked at just before sending: members answered,
   * snoozed or sent meanwhile drop out, and nothing goes while a hold is on or none are left.
   */
  /**
   * The morning notice (B4): once a day, from its time until This evening, of the day's tasks with
   * no time; held, like any reminder, while a Focus or quiet hours hold, and sent when they end;
   * nothing on a day with none, nor any left from earlier days. Marked done for the day only once it went, or when there was
   * nothing to say or notifications are off; one that fails goes at the next check.
   */
  const morning = async () => {
    const at = o.morningNotice;
    if (!at || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return;
    // The clock as it is now: earlier sends in this check may have taken a while (Codex's review).
    const now = Math.max(o.now, clock());
    const today = wall(now, zone).slice(0, 10);
    if (now < dueAt(today, at, zone) || now >= dueAt(today, EVENING, zone)) return;
    // The days done lately: a clock or zone that goes back to one sends nothing again, and a day
    // done by a clock set ahead by mistake holds only that day, never the ones before it.
    const doneDays = (o.records.meta("morning_notice") ?? "").split(" ").filter(Boolean);
    if (doneDays.includes(today)) return;
    const done = () =>
      o.records.setMeta("morning_notice", [...doneDays, today].slice(-MORNING_DAYS_KEPT).join(" "));
    if (send && holding()) return;
    // One that failed is tried again after 10 minutes, three times in all, then left for the day,
    // so a notifier that never answers is not asked, nor every note read, at each check.
    const [triedDay, triedAt, tries] = (o.records.meta("morning_notice_try") ?? "").split(" ");
    const before = triedDay === today ? Number(tries) || 0 : 0;
    if (before && now - (Number(triedAt) || 0) < MORNING_RETRY_MS) return;
    if (before >= 3) {
      done();
      return;
    }
    const { tasks, earlier, unreadable } = untimedOn(o.vault, o.index, today);
    // A note that cannot be read just now is looked at again after 10 minutes, twice, never taken
    // for having none: its tasks are not left out of a notice that goes once a day. Still unread
    // then, the notice says what could be read.
    if (send && unreadable && before < 2) {
      o.records.setMeta("morning_notice_try", `${today} ${now} ${before + 1}`);
      return;
    }
    if (!send || !(tasks.length || earlier)) {
      done();
      return;
    }
    try {
      await sendMorning(
        o,
        tasks,
        (a) => {
          // Before it goes: a send that fails on the Mac has already shown its card in Pompom.
          o.records.setMeta("morning_notice_up", JSON.stringify([today, tasks.length, earlier]));
          return o.deliver({
            ...a,
            kind: "morning",
            key: `pompom-morning-${today}`,
            // How many, never which: the card says "Show it" or "Show them".
            count: tasks.length + earlier,
          });
        },
        earlier,
      );
      done();
    } catch {
      failed++;
      o.records.setMeta("morning_notice_try", `${today} ${now} ${before + 1}`);
    }
  };
  /**
   * The morning notice taken back once what it says is no longer so: a task it counted ticked, moved
   * or gone, or its day over. Left up, it still said "1 overdue task" in the afternoon about a task
   * moved to today in the morning (23 December 2026). Tasks added since change nothing.
   */
  const morningOver = () => {
    const up = o.records.meta("morning_notice_up");
    if (!up) return;
    const [day, tasks, earlier, read] = JSON.parse(up) as [string, number, number, string?];
    const today = wall(Math.max(o.now, clock()), zone).slice(0, 10);
    if (day === today) {
      // Read again only once a note with an open task has changed, never at each check.
      const rows = o.index.db
        .prepare(
          "select distinct n.path, n.hash from tasks t join notes n on n.id = t.note where t.done = 0 order by n.path",
        )
        .all();
      const notes = sha256(Buffer.from(JSON.stringify(rows), "utf8"));
      if (notes === read) return;
      const now = untimedOn(o.vault, o.index, today);
      // A note that cannot be read just now is no task gone.
      if (now.unreadable) return;
      if (now.tasks.length >= tasks && now.earlier >= earlier) {
        o.records.setMeta("morning_notice_up", JSON.stringify([day, tasks, earlier, notes]));
        return;
      }
    }
    o.records.setMeta("morning_notice_up", null);
    o.retract?.([`pompom-morning-${day}`]);
  };
  const summary = async (which: "missed" | "held", keys: string[]) => {
    if (holding()) return;
    const rows = keys
      .map((k) => o.records.reminderRow(k))
      .filter((r): r is ReminderRow => r !== null && r.unsent === which && r.state !== "snoozed");
    if (!rows.length) return;
    await attempt(
      rows.map((r) => ({ key: r.key, actionId: r.actionId })),
      () =>
        sendFixed(o, `notification.${which}`, (a) =>
          o.deliver({ ...a, kind: which, key: `pompom-${which}` }),
        ),
      which,
    );
  };
  /** The task as its note reads now, just before a send: null if it is gone or cannot be read. */
  const live = (key: string, path: string) =>
    remindersIn(o.vault, o.index, path, zone)?.find((x) => x.key === key) ?? null;
  // A reminder that came due before its window began (the zone changed) counts from the window.
  const late = (r: Reminder) => o.now - Math.max(r.due, from.get(r.key) ?? r.due) > LATE_MS;
  for (const found of due) {
    // Found again just before claiming: an edit elsewhere in the note changes nothing; a task
    // ticked, moved or reworded since is gone; a note that cannot be read is tried next time.
    const r = freshen(o.vault, o.index, found, zone);
    if (r === "unread") {
      o.records.pendReminderNote(found.task.path, last, lastZone ?? zone);
      pendingAgain.add(found.task.path);
      continue;
    }
    if (!r) continue;
    const held = holds(r);
    // Late and not held: counted missed. Late during a Focus or quiet hours: held like the rest.
    if (late(r) && !held) {
      missed.push(r);
      continue;
    }
    // A notice first looked at once its event has begun (the Mac slept): the event reminds now.
    if (r.kind === "notice" && o.now >= eventDue(r, zone)) {
      o.records.claimReminder({
        key: r.key,
        state: "answered",
        at: o.now,
        path: r.task.path,
        day: r.at.day,
        time: r.at.time,
        line: r.task.line,
      });
      continue;
    }
    const actionId = newActionId();
    const claimed = o.records.claimReminder({
      key: r.key,
      state: held ? "held" : "open",
      at: o.now,
      path: r.task.path,
      day: r.at.day,
      time: r.at.time,
      line: r.task.line,
      important: r.task.important === true,
      actionId,
      nudgeAfter: o.now + NUDGE_MS,
      ...(send && !held ? { unsent: "reminder" as const } : {}),
    });
    if (!claimed) continue;
    shown++;
    paths.add(r.task.path);
    if (send && !held) await remind(r, "reminder", actionId);
  }
  // All missed reminders together, each found again at the moment of claiming; told below in one
  // notification, with any from before that still wait.
  const claimedMissed = o.records.inTransaction(() =>
    missed.filter((found) => {
      const r = freshen(o.vault, o.index, found, zone);
      if (r === "unread") {
        o.records.pendReminderNote(found.task.path, last, lastZone ?? zone);
        pendingAgain.add(found.task.path);
        return false;
      }
      return r !== null && claimMissed(o.records, r, o.now, send ? "missed" : undefined);
    }),
  );
  for (const r of claimedMissed) paths.add(r.task.path);
  // Reminders already open: closed when their task is gone, sent if a send is still waiting,
  // back from a snooze, nudged once, and released when every hold has ended.
  const current = new Map(read.found.map((r) => [r.key, r]));
  const gone: string[] = [];
  let released = 0;
  const waiting = { missed: [] as ReminderRow[], held: [] as ReminderRow[] };
  for (const listed of o.records.openReminders()) {
    // Looked at again now: an answer during this check's earlier sends wins.
    let row = o.records.reminderRow(listed.key);
    if (!row || tried.has(row.key)) continue;
    const r = current.get(row.key);
    // Its note renamed or moved since: found by the note's id, so its place is put right. Not while
    // the task is still where it was: another note with the same id is only a copy of it.
    if (
      r &&
      r.task.path !== row.path &&
      !read.unreadable.includes(row.path) &&
      !live(row.key, row.path)
    ) {
      o.records.placeReminder(row.key, r.task.path);
      row = { ...row, path: r.task.path };
    }
    if (!r) {
      // Ticked, moved, reworded or deleted: answered by that. A note that cannot be read is left.
      if (
        !read.unreadable.includes(row.path) &&
        o.records.moveReminder(row.key, [row.state], "answered", { at: o.now })
      )
        gone.push(row.key);
      continue;
    }
    // A notice whose event has come (a snooze, a hold or a failed send reached it): the event
    // reminds now, so the notice is over, never sent on top of it (part B). A missed one stays in
    // Missed.
    if (r.kind === "notice" && row.state !== "missed" && o.now >= eventDue(r, zone)) {
      if (o.records.moveReminder(row.key, [row.state], "answered", { at: o.now }))
        gone.push(row.key);
      continue;
    }
    const actionId = row.actionId ?? "";
    if (row.unsent === "missed" || row.unsent === "held") {
      if (row.state !== "snoozed") waiting[row.unsent].push(row);
      continue;
    }
    if (row.unsent && row.state === "open") {
      const now = live(row.key, row.path);
      if (send && now && !holds(now)) await remind(now, row.unsent, actionId);
      continue;
    }
    if (row.state === "snoozed" && row.snoozeUntil !== undefined && row.snoozeUntil <= o.now) {
      // As its note reads now: ticked during an earlier send, it is closed at the next check.
      const now = live(row.key, row.path);
      if (!now) continue;
      const held = holds(now);
      // A new id: answers from the notification before the snooze lapse. Only if the snooze is
      // still the one read here: one set again meanwhile wins.
      const fresh = newActionId();
      if (
        o.records.moveReminder(
          row.key,
          ["snoozed"],
          held ? "held" : "open",
          {
            nudged: false,
            nudgeAfter: o.now + NUDGE_MS,
            snoozeUntil: null,
            actionId: fresh,
            unsent: send && !held ? "reminder" : null,
          },
          row.snoozeUntil,
        )
      ) {
        paths.add(now.task.path);
        if (send && !held) await remind(now, "reminder", fresh);
      }
      continue;
    }
    // A notice is never nudged: ten minutes on could be the event's own minute.
    if (
      r.kind !== "notice" &&
      row.state === "open" &&
      !row.nudged &&
      (row.nudgeAfter ?? Infinity) <= o.now &&
      !holds(r)
    ) {
      const now = live(row.key, row.path);
      if (now && o.records.claimNudge(row.key, send ? "nudge" : undefined) && send)
        await remind(now, "nudge", actionId);
      continue;
    }
    if (row.state === "held" && !holds(r)) {
      if (
        o.records.moveReminder(row.key, ["held"], "open", {
          nudgeAfter: o.now + NUDGE_MS,
          unsent: send ? "held" : null,
        })
      ) {
        released++;
        paths.add(r.task.path);
        waiting.held.push({ ...row, state: "open" });
      }
    }
  }
  // Everything held, in one quiet notice, and a missed notice still waiting: each once, and
  // only when nothing holds them.
  if (send) {
    if (waiting.held.length)
      await summary(
        "held",
        waiting.held.map((r) => r.key),
      );
    if (waiting.missed.length)
      await summary(
        "missed",
        waiting.missed.map((r) => r.key),
      );
  }
  if (gone.length) o.retract?.(gone);
  morningOver();
  await morning();
  // Every reminder of a recovered note is claimed by now (or waits again): its window can go. A
  // crash before this keeps it, and the next check finds the same reminders, claimed or not.
  for (const path of recovered)
    if (!pendingAgain.has(path)) o.records.clearPendingReminderNote(path);
  if (paths.size) o.claimed?.([...paths]);
  o.records.setLastReminderCheck(o.now, zone);
  return { shown, missed: claimedMissed.length, failed, released, answered: gone.length };
}

/** When a notice's event is due: its time, or the start of its day when it has none. */
const eventDue = (r: Reminder, zone: string) =>
  dueAt(r.task.day as string, r.task.time ?? "00:00", zone);

/** A new opaque id for answering a reminder. */
const newActionId = () => randomBytes(12).toString("base64url");

/** Claim a reminder as missed, with an id for answering it. */
function claimMissed(records: Records, r: Reminder, now: number, unsent?: "missed"): boolean {
  return records.claimReminder({
    key: r.key,
    state: "missed",
    at: now,
    path: r.task.path,
    day: r.at.day,
    time: r.at.time,
    line: r.task.line,
    important: r.task.important === true,
    actionId: newActionId(),
    ...(unsent ? { unsent } : {}),
  });
}

/** The keys of reminders counted missed, for the Do zone's Missed list. */
export function missedKeys(records: Records): Set<string> {
  return new Set(
    [...records.reminderStates()].filter(([, s]) => s.state === "missed").map(([k]) => k),
  );
}

/** Each task's reminder key, for tasks read from one note: the Do zone matches missed ones. */
export function reminderKeys(path: string, text: string, tasks: Task[]): Map<Task, string> {
  return keysFor(path, text, tasks);
}

/** What answering a reminder did: fixed outcomes, never text from the note. */
export type AnswerOutcome =
  | "done"
  | "noted"
  | "snoozed"
  | "moved"
  | "already"
  | "open in Pompom"
  | "unknown";

/**
 * Every answer a reminder takes: the task's Done, In 10 minutes, In 1 hour, This evening and
 * Tomorrow (B2), a notice's Got it (A4), and a time typed in the bell, `at` (B2).
 */
export type AnswerAction = "done" | "snooze" | "tomorrow" | "gotit" | "hour" | "evening" | "at";

/**
 * Answer a reminder by its opaque id, from a notification, the bell or a card. Each id answers
 * once: a second click, a second tab or the helper finds it already answered. Done ticks the task
 * and Tomorrow moves it, through the safe-write path, found again by its key in its note as it is
 * now; when that cannot be done (the task changed, is in a private note for a move, or sits under
 * another), nothing is written and the answer is to open it in Pompom. Snooze writes no note.
 */
export function answerReminder(
  o: {
    vault: Vault;
    index: SearchIndex;
    records: Records;
    writer: VaultWriter;
    now: number;
    zone?: string;
  },
  actionId: string,
  action: AnswerAction,
  snoozeMinutes = 10,
  /** For `at`: the moment a time typed in the bell names. */
  until?: number,
): { outcome: AnswerOutcome; key?: string } {
  const row = o.records.reminderByAction(actionId);
  if (!row) return { outcome: "unknown" };
  if (row.state === "answered") return { outcome: "already", key: row.key };
  const live: ReminderState[] = ["open", "missed", "held", "snoozed"];
  // What a notification's own snooze may move: once per sending, so one snoozed already stays so.
  const waiting: ReminderState[] = ["open", "missed", "held"];
  const zone = o.zone ?? macZone();
  // No note there to read: it was renamed or moved since, and is found by its id wherever it is now.
  const there =
    remindersIn(o.vault, o.index, row.path, zone) ?? readReminders(o.vault, o.index, zone).found;
  const found = there.find((r) => r.key === row.key);
  // The snoozes kept in Pompom's records, the file unchanged: In 10 minutes, a task's In 1 hour
  // and This evening (B2), and a time typed in the bell (B2). A notice's own are below.
  const snoozeTo =
    action === "snooze"
      ? o.now + snoozeMinutes * 60_000
      : action === "at"
        ? until
        : found && found.kind !== "notice" && (action === "hour" || action === "evening")
          ? laterAt(action, o.now, zone)
          : undefined;
  // A task gone or changed since: In 1 hour, This evening and a typed time open Pompom, as the
  // other answers do, never a snooze checked against nothing (the Claude review, 6 November 2026).
  if (!found && (action === "at" || action === "hour" || action === "evening"))
    return { outcome: "open in Pompom", key: row.key };
  if (snoozeTo !== undefined || action === "at") {
    // A time already past (This evening answered after 18:00, a typed time gone by): Pompom
    // opens instead, so the answer is never a snooze that rings at once.
    if (snoozeTo === undefined || snoozeTo <= o.now)
      return { outcome: "open in Pompom", key: row.key };
    // An older helper's In 10 minutes on a notice, or a typed time, landing at the task or after:
    // answered, as the task reminds then (Codex's review, 6 November 2026).
    if (found?.kind === "notice" && snoozeTo >= eventDue(found, zone)) {
      const from = action === "at" ? live : waiting;
      const ok = o.records.moveReminder(row.key, from, "answered", { at: o.now });
      return { outcome: ok ? "noted" : "already", key: row.key };
    }
    // Once per sending: a snoozed reminder is not snoozed again by the same notification, and
    // when it comes back it has a new id. A typed time is the bell's own, asked for on purpose,
    // so it moves a snoozed reminder too.
    const from = action === "at" ? live : waiting;
    const ok = o.records.moveReminder(row.key, from, "snoozed", {
      snoozeUntil: snoozeTo,
      nudged: false,
      unsent: null,
    });
    return { outcome: ok ? "snoozed" : "already", key: row.key };
  }
  // Got it and Done each belong to one kind: Got it to a notice, Done to the task's own reminder.
  // Asked of the other (an older helper's Done on a notice, or the command line), Pompom opens
  // instead, so a renewal is never ticked 20 days early (the Claude review, 6 November 2026).
  if (found?.kind === "notice" && action === "done")
    return { outcome: "open in Pompom", key: row.key };
  if (found && found.kind !== "notice" && action === "gotit")
    return { outcome: "open in Pompom", key: row.key };
  // Got it answers the notice and nothing else: no file is written, whatever became of the task.
  if (action === "gotit") {
    const ok = o.records.moveReminder(row.key, live, "answered", { at: o.now });
    return { outcome: ok ? "noted" : "already", key: row.key };
  }
  if (!found) return { outcome: "open in Pompom", key: row.key };
  // A notice's In 1 hour and Tomorrow are snoozes kept in Pompom's records, the file unchanged
  // (A4); one that would land at the event or after answers the notice, as the event reminds then.
  if (found.kind === "notice" && (action === "hour" || action === "tomorrow")) {
    const until = laterAt(action, o.now, zone);
    if (until >= eventDue(found, zone)) {
      const ok = o.records.moveReminder(row.key, waiting, "answered", { at: o.now });
      return { outcome: ok ? "noted" : "already", key: row.key };
    }
    const ok = o.records.moveReminder(row.key, waiting, "snoozed", {
      snoozeUntil: until,
      nudged: false,
      unsent: null,
    });
    return { outcome: ok ? "snoozed" : "already", key: row.key };
  }
  // This evening is a task's answer only (B2); on a notice it opens Pompom.
  if (action === "hour" || action === "evening") return { outcome: "open in Pompom", key: row.key };
  const deps = { vault: o.vault, index: o.index, writer: o.writer, now: o.now, restricted: false };
  try {
    if (action === "done")
      tickTask(deps, {
        path: found.task.path,
        line: found.task.line,
        hash: found.hash,
        done: true,
      });
    else if (found.kind === "notice")
      // On a notice, Tomorrow would move the event: it is answered in Pompom (part B).
      return { outcome: "open in Pompom", key: row.key };
    else if (found.kind === "undated") {
      // An undated task's reminder moves to the same time tomorrow; the task stays undated.
      const today = wall(o.now, zone).slice(0, 10);
      setBracket(deps, {
        path: found.task.path,
        line: found.task.line,
        hash: found.hash,
        day: nextDay(today),
        time: found.at.time,
      });
    } else {
      // Tomorrow as of now, not the day after the task's own day, which may be long past.
      const today = wall(o.now, zone).slice(0, 10);
      const day = found.task.day as string;
      const to = nextDay(day > today ? day : today);
      moveTask(deps, { path: found.task.path, line: found.task.line, hash: found.hash, to });
    }
  } catch {
    return { outcome: "open in Pompom", key: row.key };
  }
  o.records.moveReminder(row.key, live, "answered", { at: o.now });
  return { outcome: action === "done" ? "done" : "moved", key: row.key };
}
