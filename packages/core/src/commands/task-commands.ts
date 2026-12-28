// Tasks (step 18): the day's lists, and adding, ticking and moving a task. Pompom's own screens
// and the terminal holding its grant see every note; the terminal without it gets the same commands
// through its scope and a restricted task service, which leave private and unknown notes out.
// Outside clients get none of these.

import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { nightFilingOn } from "../filing/feature.ts";
import { writePrivateFile } from "../platform/private.ts";
import {
  type ColumnDates,
  datesOf,
  datesWithin,
  overdueKeys,
  overdueOf,
  tableDateColumns,
} from "../tables/coming.ts";
import { dueAt, macZone, nextDay, wall } from "../tasks/clock.ts";
import { readWhen } from "../tasks/dates.ts";
import { reachIn } from "../tasks/day-link.ts";
import { closeLead } from "../tasks/lead-time.ts";
import { dayWords, type Offer, offerFor, repeatRefusal, splitNotice } from "../tasks/offer.ts";
import { notOwnBoxes } from "../tasks/outside.ts";
import { isQuiet, quietIn } from "../tasks/quiet.ts";
import { missedKeys, reminderKeys, subKey } from "../tasks/reminders.ts";
import { describeLong, describeRepeat, previewDates, stripRepeat } from "../tasks/repeat.ts";
import { nextFor, repeatOfLine } from "../tasks/repeat-line.ts";
import {
  addTask,
  changeRepeat,
  dayOn,
  moveTask,
  moveTasks,
  setAsked,
  skipTask,
  stopRepeat,
  type TaskDeps,
  tickTask,
  whenOf,
} from "../tasks/task-writes.ts";
import {
  dayLists,
  dayOfPath,
  isLate,
  type Now,
  readTasks,
  type Task,
  timeOf,
  withoutTaskTime,
  wordsOf,
} from "../tasks/tasks.ts";
import { randomId, readSettings } from "../vault/settings.ts";

/** The time of day on this Mac's clock, as HH:MM. */
const timeOn = (at: number) =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(at),
  );

import { linesWrittenAt } from "../tasks/written.ts";
import { type OfferLineState, offerLineId, sha256 } from "../write/records.ts";
import type { Context } from "./context.ts";
import { accepted } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const DAY = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("A day, as YYYY-MM-DD");

const task = z.object({
  path: z.string(),
  line: z.number(),
  text: z.string(),
  withoutTime: z
    .string()
    .optional()
    .describe(
      "Only when shorter than text. Use these words when showing the task's time beside them.",
    ),
  done: z.boolean(),
  day: z.string().optional(),
  time: z.string().optional(),
  /** The whole note's hash when listed: tick and move name it, so a stale list changes nothing. */
  hash: z.string(),
  /** In a private or unknown note: shown only on Pompom's own screens. */
  private: z.boolean().optional(),
  /** Its moment has passed, by now: shown as late where it is listed. */
  late: z.boolean().optional(),
  /**
   * A repeating task (the repeating-tasks piece): its rule in words, "Every Monday", and for an
   * open one the date Skip moves it to. Its words (`text`) are shown without the suffix.
   */
  repeat: z.object({ says: z.string(), long: z.string(), skip: DAY.optional() }).optional(),
});

/** A date in a table's row, for Coming up (smart tables, step 9; the table editor's D3). */
const tableDate = z.object({
  path: z.string(),
  title: z.string(),
  line: z.number(),
  tableLine: z.number(),
  heading: z.string().nullable(),
  words: z.string(),
  header: z.string(),
  written: z.string(),
  day: DAY,
  /** Overdue's only: the row's line as written and the column (zero-based), to open it to edit. */
  row: z.string().optional(),
  column: z.number().optional(),
});

/** Coming up's reach for tables' dates: the next 30 days (D3). */
export const TABLE_DATE_DAYS = 30;

type TableDateOut = z.infer<typeof tableDate>;

/** Coming up's and Overdue's dates from tables, across notes. */
interface DatesNow {
  dates: TableDateOut[];
  overdueDates: TableDateOut[];
}

/**
 * Overdue's dates listed before, by note: a date stays listed until its row's date changes, even
 * once its column no longer looks ahead (docs/decisions.md, "Overdue table dates in To do"). Each
 * is a hash of overdueKeys, so the file holds no words of a note.
 */
type KeptOverdue = Map<string, Set<string>>;

const keptHashes = (d: { header: string; words: string; written: string }) =>
  overdueKeys(d).map((k) => sha256(Buffer.from(k)).slice(0, 32));

/** Coming up's dates (today to 30 days on, soonest first) and Overdue's (oldest first). */
function datesNow(
  notes: Iterable<{ path: string; title: string; columns: readonly ColumnDates[] }>,
  today: string,
  kept?: KeptOverdue,
): DatesNow {
  const all: TableDateOut[] = [];
  const overdue: TableDateOut[] = [];
  for (const n of notes) {
    for (const d of datesOf(n.columns)) all.push({ path: n.path, title: n.title, ...d });
    const before = kept?.get(n.path);
    const keys = new Set<string>();
    if (before?.size)
      for (const c of n.columns)
        for (const d of c.dates)
          if (keptHashes(d).some((h) => before.has(h))) for (const k of overdueKeys(d)) keys.add(k);
    const listed = overdueOf(n.columns, today, keys);
    for (const d of listed) overdue.push({ path: n.path, title: n.title, ...d });
    // What is listed now is what stays: a row whose date changed is no longer among them.
    if (kept) {
      if (listed.length) kept.set(n.path, new Set(listed.flatMap(keptHashes)));
      else kept.delete(n.path);
    }
  }
  // Oldest first across notes; a note's own in its order (overdueOf), notes by path.
  overdue.sort((a, b) => a.day.localeCompare(b.day) || a.path.localeCompare(b.path));
  return { dates: datesWithin(all, today, TABLE_DATE_DAYS), overdueDates: overdue };
}

const KEPT_FILE = "overdue-kept.json";
/**
 * The most the kept file may hold, read or written: about 100,000 notes' worth of kept dates fit well
 * inside it, and a set that would not is kept in memory for the run instead, so the file is never one
 * this process would refuse to read back (Codex recheck).
 */
const KEPT_MOST = 64 * 1024 * 1024;

/** The kept dates of this vault's cache, as last written; none if the file is missing or unreadable. */
function readKept(dir: string): KeptOverdue {
  const out: KeptOverdue = new Map();
  let fd: number;
  try {
    // Never through a link (O_NOFOLLOW where the system has it), and never waiting on a pipe or a
    // device put in its place (O_NONBLOCK, then only a plain file is read: Codex recheck).
    fd = openSync(
      join(dir, KEPT_FILE),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return out;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return out;
    const size = stat.size;
    if (size > KEPT_MOST) return out;
    const bytes = Buffer.alloc(size);
    let at = 0;
    while (at < size) {
      const n = readSync(fd, bytes, at, size - at, at);
      if (n <= 0) break;
      at += n;
    }
    const data = JSON.parse(bytes.subarray(0, at).toString("utf8")) as unknown;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [path, keys] of Object.entries(data as Record<string, unknown>))
        if (Array.isArray(keys))
          out.set(path, new Set(keys.filter((k): k is string => typeof k === "string")));
    }
  } catch {
    // A damaged file is let go: the dates whose columns still look ahead are listed as ever.
  } finally {
    closeSync(fd);
  }
  return out;
}

const sameKept = (a: KeptOverdue, b: KeptOverdue) =>
  a.size === b.size &&
  [...a].every(([p, k]) => {
    const o = b.get(p);
    return o !== undefined && o.size === k.size && [...k].every((x) => o.has(x));
  });

/** Overdue's kept dates by cache folder, read from the file once per process. */
const keptByCache = new Map<string, KeptOverdue>();

/**
 * Each note's table date columns, kept by its path with the hash of the text they were read from: a
 * note is read and parsed again only when the index says its text changed, so Today's cost follows
 * what changed (Codex and Claude review). Notes gone from the index are let go.
 */
const datesKept = new Map<string, { hash: string; columns: ColumnDates[] }>();

/** Coming up's and Overdue's dates in these notes' tables. */
function comingDates(
  notes: Iterable<{ path: string; title: string; text: string }>,
  today: string,
): DatesNow {
  const read = [...notes].map((n) => ({ ...n, columns: tableDateColumns(n.text) }));
  return datesNow(read, today);
}

/** Today's dates from every note holding a table, read only where the index has a new hash. */
function keptDates(ctx: Context, today: string): DatesNow {
  const notes: { path: string; title: string; columns: ColumnDates[] }[] = [];
  const seen = new Set<string>();
  for (const t of ctx.index().tablesRead()) {
    if (seen.has(t.path)) continue;
    seen.add(t.path);
    let kept = datesKept.get(t.path);
    if (!kept || kept.hash !== t.hash) {
      let bytes: Buffer;
      try {
        bytes = ctx.vault().readBytes(t.path);
      } catch {
        datesKept.delete(t.path);
        continue;
      }
      // Kept only when the text read is the version the index read, so a change since (even one
      // undone before the index caught up) is never kept under the old hash (Codex recheck).
      kept = { hash: sha256(bytes), columns: tableDateColumns(bytes.toString("utf8")) };
      if (kept.hash === t.hash) datesKept.set(t.path, kept);
      else datesKept.delete(t.path);
    }
    notes.push({ path: t.path, title: t.title, columns: kept.columns });
  }
  for (const path of datesKept.keys()) if (!seen.has(path)) datesKept.delete(path);
  // Overdue's kept dates, in the cache, written only when they change; notes gone are let go.
  const dir = ctx.cacheDir();
  let before = keptByCache.get(dir);
  if (!before) {
    before = readKept(dir);
    keptByCache.set(dir, before);
  }
  const kept: KeptOverdue = new Map([...before].filter(([path]) => seen.has(path)));
  const out = datesNow(notes, today, kept);
  if (!sameKept(kept, before)) {
    try {
      const data = Object.fromEntries([...kept].map(([path, keys]) => [path, [...keys].sort()]));
      const text = `${JSON.stringify(data)}\n`;
      if (Buffer.byteLength(text) <= KEPT_MOST) writePrivateFile(join(dir, KEPT_FILE), text);
    } catch {
      // Unwritten, it is kept in memory for this run: Today is never refused for it.
    }
    keptByCache.set(dir, kept);
  }
  return out;
}

const lists = z.object({
  date: z.string(),
  /** Reminders missed while the Mac was asleep or off, still open: shown first in Do. */
  missed: z.array(task),
  today: z.array(task),
  overdue: z.array(task),
  timed: z.array(task),
  /**
   * Tasks whose notice has come (a reminder bracket before the event, docs/task-reminder-offer-plan.md
   * part B) and whose day has not: "Ahead", until the day comes or the task is ticked.
   */
  ahead: z.array(task),
  /**
   * Later (docs/reminders-review-plan.md, B3), asked for with `ahead`: open tasks due in the next
   * days after today, and notices to come for tasks further on, each once, by the day it is listed
   * under (`on`). A repeating task shows once, at its next date, the only one written.
   */
  later: z
    .array(
      task.extend({
        on: DAY,
        /** Listed under its notice's day: the task itself is due later, on `day`. */
        notice: z.literal(true).optional(),
      }),
    )
    .optional(),
  /**
   * Coming up's dates from tables (smart tables, step 9), asked for with `ahead` on today's page:
   * each date in a table's date column from today to 30 days on, a date with a reminder under its
   * table left out, so a renewal never shows twice.
   */
  dates: z.array(tableDate).optional(),
  /**
   * Overdue's dates from tables (docs/decisions.md, "Overdue table dates in To do", 23 November
   * 2026), given with `dates`: each date before today in a column that looks ahead (a date still to
   * come, or a header naming a deadline), a date with a reminder under its table left out, oldest
   * first; it stays until the row's date changes.
   */
  overdueDates: z.array(tableDate).optional(),
  /**
   * Not dated, asked for with `ahead` on today's page: open tasks with no day, in ordinary notes, by
   * note and line, so every open task has a place in To do (28 November 2026: "a for both", before
   * Files' task counts went).
   */
  undated: z.array(task).optional(),
  /** How many Not dated tasks there are, the ones listed (`undated`) the first of them. */
  undatedTotal: z.number().optional(),
});

const deps = (ctx: Context): TaskDeps => ({
  vault: ctx.vault(),
  index: ctx.index(),
  writer: ctx.writer(),
  restricted: false,
  ...(ctx.options.client === "browser" ? { page: true } : {}),
  carryLinks: nightFilingOn(ctx),
  ...(ctx.options.retract ? { retract: ctx.options.retract } : {}),
  ...(ctx.now !== undefined ? { now: ctx.now } : {}),
});

/** Every open task in the vault, each note read as it is now. */
function allTasks(
  ctx: Context,
): (Task & { hash: string; private: boolean; key: string; notOwn?: true })[] {
  const index = ctx.index();
  const rows = index.db
    .prepare(
      "select distinct n.path from tasks t join notes n on n.id = t.note where t.done = 0 order by n.path",
    )
    .all() as { path: string }[];
  const out: (Task & { hash: string; private: boolean; key: string; notOwn?: true })[] = [];
  for (const { path } of rows) {
    let bytes: Buffer;
    try {
      bytes = ctx.vault().readBytes(path);
    } catch {
      continue;
    }
    const hash = sha256(bytes);
    const hidden = index.privacyOf(path) !== "public";
    const text = bytes.toString("utf8");
    const tasks = readTasks(path, text, reachIn(index, path));
    const keys = reminderKeys(path, text, tasks);
    const notOwn = notOwnBoxes(path, text);
    for (const t of tasks)
      out.push({
        ...t,
        hash,
        private: hidden,
        key: keys.get(t) as string,
        ...(notOwn ? { notOwn: true as const } : {}),
      });
  }
  return out;
}

/** Each note's series, by path and identity: the latest scheduled date written there. */
const latestOf = (all: Task[]): Map<string, string> => {
  const latest = new Map<string, string>();
  for (const t of all) {
    if (!t.source.includes("🔁")) continue;
    const r = repeatOfLine(t.source).repeat;
    if (!r) continue;
    const k = `${t.path}\0${r.id}`;
    if ((latest.get(k) ?? "") < r.scheduled) latest.set(k, r.scheduled);
  }
  return latest;
};

// The parser keeps link labels and code without their marks. A plain day link or a link
// like [[Guide]] cannot contain the clock. Leave other marked lines alone if in doubt.
function markedTime(source: string): boolean {
  const words = source.slice(source.indexOf("]") + 1);
  const rest = words.replace(/\[\[([^[\]]+)\]\]/g, (link, label: string) => {
    if (/^(?:Daily\/)?\d{4}-\d{2}-\d{2}$/.test(label)) return "";
    return /[\d点时時]|noon|midday/i.test(label) ? link : "";
  });
  return /[[`<]/.test(rest);
}

const shownTask = (
  t: Task & { hash: string; private?: boolean },
  today: string,
  latest: Map<string, string>,
) => {
  const read = featuresAtStart()["repeating-tasks"] ? repeatOfLine(t.source) : null;
  const repeat = read?.repeat ?? null;
  const lang = repeat && /[㐀-鿿]/.test(t.source.slice(repeat.at.start)) ? "zh" : "en";
  // Skip only where `task skip` would make it: open, and no later one of the series already in
  // the note (planSkip's refusals). A notice bracket goes with this occurrence (A4).
  const skip =
    repeat && !t.done && (latest.get(`${t.path}\0${repeat.id}`) ?? "") <= repeat.scheduled
      ? nextFor(repeat, today, dayOfPath(t.path))
      : null;
  const text = repeat ? stripRepeat(t.text) : t.text;
  const withoutTime =
    t.time && !text.includes("\n") && (timeOf(text) === t.time || !markedTime(t.source))
      ? withoutTaskTime(text, t.day, t.time)
      : text;
  return {
    path: t.path,
    line: t.line,
    text,
    ...(withoutTime !== text ? { withoutTime } : {}),
    done: t.done,
    hash: t.hash,
    ...(t.day ? { day: t.day } : {}),
    ...(t.time ? { time: t.time } : {}),
    ...(t.private ? { private: true } : {}),
    ...(repeat
      ? {
          repeat: {
            says: describeRepeat(repeat.rule, lang),
            long: describeLong(repeat.rule, lang),
            ...(skip ? { skip } : {}),
          },
        }
      : {}),
  };
};

/** Notes and tasks moved in quietly (the migration plan's decision 1), by their hashes. */
const quietOf = (ctx: Context) => quietIn(readSettings(ctx.vault()).settings.migrations);

/** Not dated's first ones, listed unless more are asked for. */
const UNDATED_SHOWN = 20;

const listsOf = (
  all: (Task & { hash: string; private?: boolean; key: string; notOwn?: true })[],
  date: string,
  missed: Set<string>,
  at: number,
  quiet: Set<string> = new Set(),
  /** Later's length in days after today (B3); none, no Later. */
  aheadDays?: number,
  /** How many Not dated tasks to list: the rest are counted, so a vault of thousands sends few. */
  undatedShown = UNDATED_SHOWN,
) => {
  const now: Now = { day: dayOn(at), time: timeOn(at) };
  const latest = latestOf(all);
  const shown = (t: Task & { hash: string; private?: boolean }) => ({
    ...shownTask(t, now.day, latest),
    ...(isLate(t, now) ? { late: true } : {}),
  });
  const l = dayLists(all, date, now) as {
    today: typeof all;
    overdue: typeof all;
    timed: typeof all;
  };
  // A task's notice or undated reminder (part B) has a key of its own.
  const ownKey = (t: { key: string; day?: string; remind?: { day: string; time: string } }) =>
    t.remind
      ? subKey(t.key, t.day ? "notice" : "undated", `${t.remind.day} ${t.remind.time}`)
      : undefined;
  // Missed reminders up to the day asked for; a later day's are not that day's business. A missed
  // notice shows here, not Ahead.
  const isMissed = (t: { key: string; day?: string; remind?: { day: string; time: string } }) => {
    if (missed.has(t.key) && t.day !== undefined && t.day <= date) return true;
    const k = ownKey(t);
    return k !== undefined && missed.has(k) && (t.remind as { day: string }).day <= date;
  };
  const gone = all.filter((t) => !t.done && isMissed(t));
  // Ahead: a notice's moment passed, by the clock, and the event's day still to come.
  const nowMs = at;
  // Shown on today's page only: what is coming, as of now.
  const ahead = (date === now.day ? all : [])
    .filter(
      (t) =>
        !t.done &&
        t.day !== undefined &&
        t.remind !== undefined &&
        t.day > now.day &&
        !missed.has(ownKey(t) as string) &&
        !isQuiet(quiet, t) &&
        dueAt(t.remind.day, t.remind.time) <= nowMs &&
        dueAt(t.remind.day, t.remind.time) < dueAt(t.day, t.time ?? "00:00"),
    )
    .sort((a, b) => `${a.day} ${a.time ?? ""}`.localeCompare(`${b.day} ${b.time ?? ""}`));
  // Later (B3), on today's page only: from tomorrow to the last day asked for. A task with a notice
  // still to come in those days is listed under the notice's day when it is itself due after them,
  // else under its own day; one already Coming up or missed is not listed again.
  let later: (ReturnType<typeof shown> & { on: string; notice?: true })[] | undefined;
  if (aheadDays !== undefined && date === now.day) {
    let last = now.day;
    for (let i = 0; i < aheadDays; i++) last = nextDay(last);
    const listed = new Set([...ahead, ...gone]);
    later = all
      .flatMap((t) => {
        if (t.done || t.day === undefined || listed.has(t)) return [];
        if (isQuiet(quiet, t)) return [];
        if (t.day > now.day && t.day <= last) return [{ ...shown(t), on: t.day }];
        const r = t.remind;
        if (t.day > last && r && r.day > now.day && r.day <= last && dueAt(r.day, r.time) > nowMs)
          return [{ ...shown(t), on: r.day, notice: true as const }];
        return [];
      })
      .sort((a, b) =>
        `${a.on} ${a.time ?? ""} ${a.path} ${a.line}`.localeCompare(
          `${b.on} ${b.time ?? ""} ${b.path} ${b.line}`,
        ),
      );
  }
  // Not dated, with Later: open tasks with no day, a missed reminder's already listed above; a
  // clip's, an Inbox's or a saved answer's boxes are not the person's list (notOwnBoxes).
  const undatedAll =
    later === undefined
      ? undefined
      : all
          .filter(
            (t) =>
              !t.done && t.day === undefined && !t.notOwn && !isMissed(t) && !isQuiet(quiet, t),
          )
          .sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1));
  const undated = undatedAll?.slice(0, undatedShown).map(shown);
  return {
    date,
    missed: gone.map(shown),
    today: l.today.filter((t) => !isMissed(t)).map(shown),
    overdue: l.overdue.filter((t) => !isMissed(t)).map(shown),
    timed: l.timed.filter((t) => !isMissed(t)).map(shown),
    ahead: ahead.map(shown),
    ...(later ? { later } : {}),
    ...(undated ? { undated, undatedTotal: undatedAll?.length ?? 0 } : {}),
  };
};

const line = (t: z.infer<typeof task>) =>
  `  ${t.time ? `${t.time} ` : ""}${wordsOf(t.text)}  (${t.path.replace(/\.md$/i, "")}${t.day ? `, ${t.day}` : ""})`;

export const todayCommand = defineCommand({
  name: "today",
  summary: "Today's tasks: due today, overdue, and at a time; with --ahead, the days after it too",
  input: z.object({
    date: DAY.optional(),
    ahead: z
      .number()
      .int()
      .min(1)
      .max(60)
      .optional()
      .describe(
        "Also list what is due in this many days after today (Later), as Today does with 14",
      ),
    undated: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "With ahead: list this many of the open tasks with no day (default 20); all are counted",
      ),
  }),
  output: lists,
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { date, ahead, undated }) {
    const at = ctx.now ?? Date.now();
    const out = listsOf(
      allTasks(ctx),
      date ?? dayOn(at),
      missedKeys(ctx.writer().records),
      at,
      quietOf(ctx),
      ahead,
      undated,
    );
    // Tables' dates on today's page only, with the tables piece on.
    return ahead !== undefined &&
      out.date === dayOn(at) &&
      (ctx.options.features ?? featuresAtStart()).tables
      ? { ...out, ...keptDates(ctx, out.date) }
      : out;
  },
  scoped(sctx, { date, ahead, undated }) {
    const at = sctx.now ?? Date.now();
    const out = listsOf(
      sctx.scope.tasks(),
      date ?? dayOn(at),
      sctx.missedKeys?.() ?? new Set(),
      at,
      sctx.quiet?.() ?? new Set(),
      ahead,
      undated,
    );
    // Without the Private grant: public notes only, each read now and its bytes deciding.
    return ahead !== undefined && out.date === dayOn(at) && featuresAtStart().tables
      ? { ...out, ...comingDates(sctx.scope.tableNotes(), out.date) }
      : out;
  },
  format: (o) =>
    [
      ...(o.missed.length ? ["Missed reminders:", ...o.missed.map(line)] : []),
      `Today, ${o.date}:`,
      ...(o.today.length ? o.today.map(line) : ["  Nothing due."]),
      ...(o.timed.length ? ["At a time:", ...o.timed.map(line)] : []),
      ...(o.overdue.length ? ["Overdue:", ...o.overdue.map(line)] : []),
      ...(o.overdueDates?.length
        ? [
            "Overdue in tables:",
            ...o.overdueDates.map(
              (d) => `  ${d.words}, ${d.header} ${d.written}  (${d.path.replace(/\.md$/i, "")})`,
            ),
          ]
        : []),
      ...(o.ahead.length ? ["Ahead:", ...o.ahead.map(line)] : []),
      ...(o.dates?.length
        ? [
            "Coming up in tables:",
            ...o.dates.map(
              (d) => `  ${d.words}, ${d.header} ${d.written}  (${d.path.replace(/\.md$/i, "")})`,
            ),
          ]
        : []),
      ...(o.later
        ? [
            "Later:",
            ...(o.later.length
              ? o.later.map((t) => `${line(t)}${t.notice ? `  reminder on ${t.on}` : ""}`)
              : ["  Nothing in those days."]),
          ]
        : []),
      ...(o.undated && o.undatedTotal
        ? [
            `Not dated: ${o.undatedTotal === 1 ? "1 task" : `${o.undatedTotal} tasks`}`,
            ...o.undated.map(line),
            ...((o.undatedTotal ?? 0) > o.undated.length
              ? [
                  `  and ${(o.undatedTotal ?? 0) - o.undated.length} more (--undated <n> lists more)`,
                ]
              : []),
          ]
        : []),
    ].join("\n"),
});

const added = z.object({
  path: z.string(),
  line: z.number(),
  hash: z.string(),
  day: z.string(),
  time: z.string().optional(),
  text: z.string(),
});

export const taskAdd = defineCommand({
  name: "task add",
  summary: "Add a task to a day's daily note, reading the day and time from your words",
  input: z.object({
    words: z.string().min(1).max(2000).describe("What to do, with a day or time if you like"),
    on: z.string().max(200).optional().describe("The day, in words: thursday, 周四, 2026-10-12"),
    at: z.string().max(200).optional().describe("The time, in words: 9, 9:30am, 上午九点"),
    from: z
      .string()
      .max(1000)
      .optional()
      .describe("The note it is added from: linked back from the task, unless it is a day's note"),
    remind: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
      .optional()
      .describe("A reminder before it, YYYY-MM-DD HH:MM, as the preview read it"),
  }),
  output: added,
  positional: ["words"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, o) {
    return addTask(deps(ctx), o);
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be added here.");
    return sctx.taskWrites.add(o);
  },
  format: (o) => `Added to ${o.path}, ${o.day}${o.time ? ` at ${o.time}` : ""}:\n${o.text}`,
});

const named = {
  path: z.string().min(1).max(1000).describe("The task's note"),
  line: z.number().int().min(1).describe("The task's line"),
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .describe("The note's hash when the task was listed"),
};

export const taskTick = defineCommand({
  name: "task tick",
  summary: "Tick a task, or untick it with --undo",
  input: z.object({ ...named, undo: z.boolean().default(false) }),
  output: z.object({
    path: z.string(),
    hash: z.string(),
    /** A repeating task: the next occurrence written below it, or already there. */
    repeat: z
      .object({
        next: z.string().optional(),
        skipped: z.array(z.string()).optional(),
        already: z.boolean().optional(),
        finished: z.boolean().optional(),
        change: z.number().optional(),
      })
      .optional(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, o) {
    return tickTask(deps(ctx), { ...o, done: !o.undo });
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be ticked here.");
    return sctx.taskWrites.tick({ ...o, done: !o.undo });
  },
  format: (o) =>
    o.repeat?.finished
      ? `Saved ${o.path}. Series finished.`
      : o.repeat?.next
        ? `Saved ${o.path}. Next: ${o.repeat.next}${o.repeat.skipped?.length ? ` (${o.repeat.skipped.join(", ")} passed)` : ""}.`
        : `Saved ${o.path}.`,
});

export const taskSkip = defineCommand({
  name: "task skip",
  summary: "Skip a repeating task to its next date",
  input: z.object(named),
  output: z.object({
    path: z.string(),
    hash: z.string(),
    next: DAY,
    /** Dates of the series that had passed as well, skipped with it. */
    skipped: z.array(DAY).optional(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, o) {
    return skipTask(deps(ctx), o);
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be changed here.");
    return sctx.taskWrites.skip(o);
  },
  format: (o) =>
    `Skipped to ${o.next}${o.skipped?.length ? ` (${o.skipped.join(", ")} passed too)` : ""}.`,
});

export const taskStopRepeat = defineCommand({
  name: "task stop-repeat",
  summary: "Stop a task repeating; it stays a task on its day",
  input: z.object(named),
  output: z.object({ path: z.string(), hash: z.string() }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, o) {
    return stopRepeat(deps(ctx), o);
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be changed here.");
    return sctx.taskWrites.stopRepeat(o);
  },
  format: (o) => `Stopped repeating, in ${o.path}.`,
});

export const taskChangeRepeat = defineCommand({
  name: "task change-repeat",
  summary: "Change how a repeating task repeats, from its next date on",
  input: z.object({
    ...named,
    words: z
      .string()
      .min(1)
      .max(200)
      .describe('The new repeat in words, such as "every year on 14 Dec, 20 days before"'),
  }),
  output: z.object({
    path: z.string(),
    hash: z.string(),
    /** The occurrence's date under the new repeat. */
    next: DAY,
    /** The new repeat, as the suffix says it. */
    repeat: z.string(),
    /** The journalled change, which `change undo` takes back. */
    change: z.number(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, o) {
    return changeRepeat(deps(ctx), o);
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be changed here.");
    return sctx.taskWrites.changeRepeat(o);
  },
  format: (o) => `Now repeats ${o.repeat}; next ${o.next}.`,
});

const PRIVACY = {
  privacy: z
    .enum(["accept"])
    .optional()
    .describe("accept: go ahead when the move takes words from a private day to one that is not"),
  confirm: z
    .string()
    .optional()
    .describe("The token the privacy question gave: the acceptance holds only if nothing changed"),
};

export const taskMove = defineCommand({
  name: "task move",
  summary: "Move a task to another day",
  input: z.object({ ...named, to: DAY, ...PRIVACY }),
  output: z.object({
    from: z.string(),
    to: z.string(),
    change: z.number().optional(),
    hash: z.string(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, o) {
    await ctx.options.settle?.();
    const { privacy, confirm, ...task } = o;
    return moveTask(deps(ctx), {
      ...task,
      answer: (token) => accepted(ctx, privacy, confirm, token),
    });
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be moved here.");
    // A guest's move has no privacy question to answer: the planner's refusal stands.
    const { privacy: _p, confirm: _c, ...task } = o;
    return sctx.taskWrites.move(task);
  },
  format: (o) =>
    o.from === o.to
      ? `Moved, in ${o.from}.`
      : `Moved to ${o.to}.${o.change !== undefined ? ` pompom change undo ${o.change} moves it back.` : ""}`,
});

export const taskMoveAll = defineCommand({
  name: "task move all",
  summary: "Move several tasks to one day, as one change",
  input: z.object({
    tasks: z
      .array(z.object({ path: z.string(), line: z.number(), hash: z.string() }))
      .min(1)
      .max(500)
      .describe("Each task's note, line and the note's hash when it was listed"),
    to: DAY,
    ...PRIVACY,
  }),
  output: z.object({
    moved: z.number(),
    to: DAY,
    left: z.array(z.object({ path: z.string(), line: z.number(), reason: z.string() })),
    change: z.number().optional(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, o) {
    await ctx.options.settle?.();
    const { privacy, confirm, ...move } = o;
    const { results: _results, ...r } = moveTasks(deps(ctx), {
      ...move,
      answer: (token) => accepted(ctx, privacy, confirm, token),
    });
    return r;
  },
  scoped(sctx, o) {
    if (!sctx.taskWrites) throw new CommandError("refused", "Tasks cannot be moved here.");
    const { privacy: _p, confirm: _c, ...move } = o;
    const { results: _results, ...r } = sctx.taskWrites.moveAll(move);
    return r;
  },
  format: (o) =>
    [
      o.moved
        ? `Moved ${o.moved} task${o.moved === 1 ? "" : "s"} to ${o.to}.${o.change !== undefined ? ` pompom change undo ${o.change} moves ${o.moved === 1 ? "it" : "them"} back.` : ""}`
        : "No task was moved.",
      ...o.left.map((l) => `Left ${l.path}:${l.line}: ${l.reason}`),
    ].join("\n"),
});

export const taskWhen = defineCommand({
  name: "task when",
  summary: "Read a day and time from plain words, as task add would",
  input: z.object({ words: z.string().min(1).max(200) }),
  output: z.object({ day: z.string(), time: z.string().optional() }),
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: false,
  run(ctx, { words }) {
    const { when } = whenOf("", { on: words, now: ctx.now ?? Date.now() });
    if (!when) throw new CommandError("usage", `"${words}" is not a day I can read.`);
    return { day: when.date, ...(when.time ? { time: when.time } : {}) };
  },
  format: (o) => `${o.day}${o.time ? ` ${o.time}` : ""}`,
});

export const taskPreview = defineCommand({
  name: "task preview",
  summary: "The task line words would make, if they name a day or time; nothing is written",
  input: z.object({ words: z.string().min(1).max(2000) }),
  output: z.object({
    found: z.boolean(),
    day: z.string().optional(),
    time: z.string().optional(),
    text: z.string().optional(),
    /** A reminder before it, from "remind me" and an earlier moment: YYYY-MM-DD HH:MM. */
    remind: z.string().optional(),
    /**
     * The words are a day and nothing else ("jan 29", 明天): no task, but that day, so the command
     * bar can offer its daily note (22 October 2026).
     */
    onlyDay: z.string().optional(),
    /**
     * A weekday said alone on that weekday could mean today or the same day next week: `onlyDay`
     * is today and this the week after, both offered, today first (26 October 2026).
     */
    alsoDay: z.string().optional(),
  }),
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: false,
  run(ctx, { words }) {
    try {
      const now = ctx.now ?? Date.now();
      const both = readWhen(words, { now: new Date(now), timeZone: macZone() });
      if (
        both &&
        "ambiguous" in both &&
        both.choices.length === 2 &&
        both.choices.every((c) => !c.time && c.matched.trim() === words.trim())
      ) {
        const [first, second] = both.choices;
        if (first && second) return { found: false, onlyDay: first.date, alsoDay: second.date };
      }
      const split = splitNotice(words, now);
      const { when, words: rest } = whenOf(split ? split.words : words, { now });
      if (!split && when && !when.time && when.matched.trim() === words.trim())
        return { found: false, onlyDay: when.date };
      if (!when || !rest.trim()) return { found: false };
      // A reminder asked for that cannot be (after the task, or passed): no task is offered, so
      // the words asking for it are never silently dropped.
      if (
        split &&
        (dueAt(split.notice.day, split.notice.time) >= dueAt(when.date, when.time ?? "00:00") ||
          dueAt(split.notice.day, split.notice.time) <= now)
      )
        return { found: false };
      const remind = split ? `${split.notice.day} ${split.notice.time}` : undefined;
      return {
        found: true,
        day: when.date,
        ...(when.time ? { time: when.time } : {}),
        text: rest,
        ...(remind ? { remind } : {}),
      };
    } catch {
      // Words that could mean two days: no preview; adding it says why.
      return { found: false };
    }
  },
  format: (o) => (o.found ? `${o.day}${o.time ? ` ${o.time}` : ""}: ${o.text}` : "No day or time."),
});

/** An offer as the editor is sent it: a repeat's rule left out, its first three dates in. */
function shownOffer(o: Offer) {
  const { repeat, ...rest } = o;
  return repeat
    ? { ...rest, dates: [repeat.firstDate, ...previewDates(repeat.rule, repeat.firstDate, 2)] }
    : rest;
}

export const taskOffer = defineCommand({
  name: "task offer",
  summary: "What a task line would become if its words name a day to come; nothing is written",
  input: z.object({
    line: z.string().min(1).max(2000).describe("The task line, as written"),
    typedAt: z
      .number()
      .int()
      .optional()
      .describe("When the line was last typed in, in milliseconds (now if left out)"),
    noteDay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The day of the daily note the line is in"),
    hasDayLink: z.boolean().default(false).describe("The line already links to a daily note"),
    linkedDay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The day that link names, for a reminder before it"),
  }),
  output: z.object({
    found: z.boolean(),
    day: z.string().optional(),
    time: z.string().optional(),
    line: z.string().optional(),
    says: z.string().optional(),
    /** A repeat offered: its first dates, for the chip's tooltip. */
    dates: z.array(z.string()).optional(),
    /** Repeat words not taken yet beside the date offered: why, the date offered once (A5). */
    once: z.string().optional(),
    /** Nothing offered for words that name a day or a repeat: why, said at the line's end (A5). */
    why: z.string().optional(),
    /**
     * The writer's own ask for a reminder ("remind me"), where it is in the line, when the reading
     * is certain: set by itself if those words were typed in this session (A3).
     */
    own: z.object({ start: z.number().int(), end: z.number().int() }).optional(),
  }),
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: false,
  positional: ["line"],
  run(ctx, { line, typedAt, noteDay, hasDayLink, linkedDay }) {
    const now = ctx.now ?? Date.now();
    const o = offerFor({
      line,
      typedAt: typedAt ?? now,
      now,
      noteDay,
      hasDayLink: hasDayLink || linkedDay !== undefined,
      linkedDay,
      newId: randomId(6),
    });
    if (o) return { found: true, ...shownOffer(o) };
    const why =
      hasDayLink || linkedDay !== undefined
        ? datedRepeatReason(line, typedAt ?? now, macZone(), linkedDay)
        : lineReason(line, typedAt ?? now);
    return why ? { found: false, why } : { found: false };
  },
  format: (o) => (o.found ? `${o.says}\n${o.line}` : "Nothing to offer."),
});

const offerOut = z.object({
  found: z.boolean(),
  day: z.string().optional(),
  time: z.string().optional(),
  line: z.string().optional(),
  says: z.string().optional(),
  /** A repeat offered: its first dates, for the chip's tooltip. */
  dates: z.array(z.string()).optional(),
  /** Repeat words not taken yet beside the date offered: why, the date offered once (A5). */
  once: z.string().optional(),
  /**
   * Nothing offered: why, in plain words. For a line asked about by hand, always; otherwise only
   * when its words name a day or a repeat Pompom cannot take, said at the line's end (A5).
   */
  why: z.string().optional(),
});

export const taskOffers = defineCommand({
  name: "task offers",
  summary:
    "What each of a note's task lines would become, typed or not; for lines not typed, a date without a year is read from when the vault's history first has the line",
  input: z.object({
    path: z.string().min(1).max(1000).optional().describe("The note the lines are in"),
    noteDay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The day of the daily note the lines are in"),
    lines: z
      .array(
        z.object({
          line: z.string().min(1).max(2000),
          typed: z.boolean().default(true),
          typedAt: z.number().int().optional(),
          writtenAt: z.number().int().optional(),
          asked: z.boolean().default(false),
          hasDayLink: z.boolean().default(false),
          linkedDay: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        }),
      )
      .max(500),
  }),
  output: z.object({ offers: z.array(offerOut) }),
  effects: { vault: "read", cache: "none" },
  // Only the editor offers chips; a line's history is read for it alone (part C).
  clients: ["browser"],
  needsVault: true,
  async run(ctx, { path, noteDay, lines }) {
    const now = ctx.now ?? Date.now();
    const zone = macZone();
    const offerOf = (l: (typeof lines)[number], writtenAt?: number, keepPast?: boolean) =>
      offerFor({
        ...(keepPast ? { keepPast } : {}),
        line: l.line,
        typedAt: l.typedAt ?? now,
        now,
        noteDay,
        hasDayLink: l.hasDayLink || l.linkedDay !== undefined,
        linkedDay: l.linkedDay,
        typed: l.typed,
        asked: l.asked,
        writtenAt: l.writtenAt ?? writtenAt,
        zone,
        newId: randomId(6),
      });
    // A line not typed whose date has no year: offered only once it is known when it was written.
    const needs = lines.filter(
      (l) =>
        !l.typed &&
        !l.asked &&
        l.writtenAt === undefined &&
        noteDay === undefined &&
        offerOf(l) === null &&
        offerOf(l, now) !== null,
    );
    let written = new Map<string, number>();
    if (path && needs.length)
      try {
        written = await linesWrittenAt(
          ctx.history(),
          path,
          needs.map((l) => l.line),
        );
      } catch {
        // Without history, such a line is not offered.
      }
    return {
      offers: lines.map((l) => {
        const o = offerOf(l, written.get(l.line));
        if (o) return { found: true, ...shownOffer(o) };
        if (l.asked)
          return {
            found: false,
            // A reminder asked for before the event, worked out but already past (part D2).
            why: offerOf(l, written.get(l.line), true)
              ? "Already past"
              : (datedRepeatReason(l.line, now, zone, l.linkedDay) ??
                lineReason(l.line, now, zone) ??
                whyNoOffer(l.line, now, zone, noteDay)),
          };
        // Only a line you typed says why at its end: an old or imported note stays quiet (A5).
        const why = !l.typed
          ? undefined
          : l.hasDayLink || l.linkedDay !== undefined
            ? datedRepeatReason(l.line, l.typedAt ?? now, zone, l.linkedDay)
            : lineReason(l.line, l.typedAt ?? now, zone);
        return why ? { found: false, why } : { found: false };
      }),
    };
  },
  format: (o) => `${o.offers.filter((x) => x.found).length} of ${o.offers.length} offered`,
});

/**
 * A line with its day already says why its repeat words cannot keep that day (B1), and nothing
 * else: any other reason was said with the date's own offer (A5), so it is not said again for good.
 */
function datedRepeatReason(
  line: string,
  at: number,
  zone: string,
  firstDate?: string,
): string | undefined {
  if (!featuresAtStart()["repeating-tasks"]) return undefined;
  const why = repeatRefusal(line, {
    now: new Date(at),
    timeZone: zone,
    ...(firstDate ? { firstDate } : {}),
  });
  return why && DATE_REASONS.has(why) ? why : undefined;
}
const DATE_REASONS = new Set([
  "The first date does not fit the repeat.",
  "The repeat ends before its first date.",
]);

/**
 * Why a line's words that name a repeat or a day cannot be taken (docs/reminders-review-plan.md,
 * A5): core's own refusal, or a day with two readings; nothing for words that name no day. A line
 * with a day already accepted checks its repeat separately, keeping that date (B1).
 */
function lineReason(line: string, at: number, zone = macZone()): string | undefined {
  const words = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[.\]\s*/, "");
  const o = { now: new Date(at), timeZone: zone };
  if (featuresAtStart()["repeating-tasks"]) {
    const refused = repeatRefusal(words, o);
    if (refused) return refused;
  }
  try {
    const r = readWhen(words, o);
    // As whyNoOffer: "Friday or Saturday" reads as one day, but the words name two.
    if (r && ("ambiguous" in r || /\bor\b|或|还是/i.test(words)))
      return "Its words could mean more than one day";
  } catch {
    // Unreadable words say nothing.
  }
  return undefined;
}

/** Why a line asked about by hand has nothing to offer (part C3), in the words the editor shows. */
function whyNoOffer(line: string, now: number, zone: string, noteDay?: string): string {
  const { words } = closeLead(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[.\]\s*/, ""));
  let r: ReturnType<typeof readWhen> = null;
  try {
    r = readWhen(words, { now: new Date(now), timeZone: zone });
  } catch {
    r = null;
  }
  if (!r) return "No day or time in its words";
  if ("ambiguous" in r || /\bor\b|或|还是/i.test(words))
    return "Its words could mean more than one day";
  if (noteDay && r.time && r.date === noteDay)
    return `It already reminds ${noteDay === wall(now, zone).slice(0, 10) ? "today" : `on ${dayWords(noteDay)}`} at ${r.time}`;
  if (r.date < wall(now, zone).slice(0, 10) || (r.time && dueAt(r.date, r.time, zone) <= now))
    return "That time has passed";
  return "Nothing to offer for this line";
}

const offerLine = z.object({
  line: z.string().min(1).max(2000).describe("The line's exact text, without its line ending"),
  copy: z.number().int().min(0).describe("Which copy of that text in the note it is, from 0"),
});

export const taskTyped = defineCommand({
  name: "task typed",
  summary:
    "The kept offers of a note's typed task lines, so a chip not answered comes back after a reload; only hashes and times are kept",
  input: z.discriminatedUnion("op", [
    z.object({
      op: z.literal("find"),
      path: z.string().min(1).max(1000),
      lines: z.array(offerLine).max(2000),
    }),
    z.object({
      op: z.enum(["keep", "leave", "answer"]),
      path: z.string().min(1).max(1000),
      lines: z
        .array(
          offerLine.extend({
            typedAt: z.number().int(),
            day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          }),
        )
        .max(200),
    }),
  ]),
  output: z.object({
    lines: z.array(
      offerLine.extend({
        typedAt: z.number().int(),
        state: z.enum(["offered", "left", "answered"]),
      }),
    ),
  }),
  // It writes Pompom's records, not the vault's notes nor the index.
  effects: { vault: "write", cache: "read" },
  // The editor's alone: a client that could ask could test guesses about a private note's lines.
  clients: ["browser"],
  needsVault: true,
  run(ctx, input) {
    const records = ctx.writer().records;
    if (input.op === "find") {
      const found = records.offerLines(input.path, input.lines, ctx.now ?? Date.now());
      return {
        lines: input.lines.flatMap((l) => {
          const r = found.get(offerLineId(l));
          return r ? [{ ...l, typedAt: r.typedAt, state: r.state }] : [];
        }),
      };
    }
    const now = ctx.now ?? Date.now();
    const today = wall(now, macZone()).slice(0, 10);
    const state: OfferLineState =
      input.op === "keep" ? "offered" : input.op === "leave" ? "left" : "answered";
    for (const l of input.lines) records.keepOfferLine(input.path, { ...l, state }, now, today);
    return { lines: [] };
  },
  format: (o) => `${o.lines.length} kept`,
});

export const taskSet = defineCommand({
  name: "task set",
  summary:
    'Set the reminder a typed task line asks for ("remind me"), as the editor does on leaving the note; refused unless the words ask and are read with certainty',
  input: z.object({
    ...named,
    text: z.string().min(1).max(2000).describe("The line exactly as typed"),
    typedAt: z.number().int().describe("When the line was last typed in, in milliseconds"),
    typed: z
      .array(z.tuple([z.number().int().min(0), z.number().int().min(0)]))
      .max(500)
      .describe("The runs of the line typed by hand in this session, as offsets in its text"),
    hasDayLink: z.boolean().default(false).describe("The line already links to a daily note"),
    linkedDay: DAY.optional().describe("The day that link names"),
  }),
  output: z.object({
    set: z.boolean(),
    path: z.string(),
    hash: z.string().optional(),
    line: z.string().optional(),
    says: z.string().optional(),
    change: z.number().optional(),
    /** Not set: why. The line stays as typed, with its chip. */
    why: z.string().optional(),
  }),
  effects: { vault: "write", cache: "read" },
  // Only the editor, for words typed in it this session: no agent and no terminal sets one by itself.
  clients: ["browser"],
  needsVault: true,
  run(ctx, o) {
    return setAsked(deps(ctx), o);
  },
  format: (o) => (o.set ? `${o.says}\n${o.line}` : (o.why ?? "Nothing set.")),
});

export const TASK_COMMANDS = [
  todayCommand,
  taskAdd,
  taskTick,
  taskSkip,
  taskStopRepeat,
  taskChangeRepeat,
  taskMove,
  taskMoveAll,
  taskWhen,
  taskPreview,
  taskOffer,
  taskOffers,
  taskTyped,
  taskSet,
];
