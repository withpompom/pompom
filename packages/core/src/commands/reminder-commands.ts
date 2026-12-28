// Reminders (step 19): the day's reminders and their state, and a test notification. The reminders
// themselves are sent by the server's own check, never by a command.
import { z } from "zod";
import { macZone } from "../tasks/clock.ts";
import { readWhen } from "../tasks/dates.ts";
import {
  answerReminder,
  dueAt,
  type NoticeLater,
  noticeLater,
  reminders,
  sendFixed,
  subKey,
  taskLater,
} from "../tasks/reminders.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { wordsOf } from "../tasks/tasks.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { defineCommand, PlainError } from "./registry.ts";

type ReminderListState =
  | "waiting"
  | "open"
  | "missed"
  | "held"
  | "snoozed"
  | "answered"
  | "shown"
  | "passed";

const reminder = z.object({
  path: z.string(),
  line: z.number(),
  text: z.string(),
  time: z.string(),
  /** Passed: its time went by before Pompom could remind, as when it was written already late. */
  state: z.enum(["waiting", "open", "missed", "held", "snoozed", "answered", "shown", "passed"]),
  /** A notice before the event, or an undated task's reminder (part B); left out, the task's own. */
  kind: z.enum(["notice", "undated"]).optional(),
});

export const remindersCommand = defineCommand({
  name: "reminders",
  summary: "A day's reminders: waiting, shown, or missed",
  input: z.object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  }),
  output: z.object({
    date: z.string(),
    notifications: z.enum(["on", "off"]),
    /** The morning notice's time, "09:00", or "off" (B4); Pompom's own screens and the terminal. */
    morning: z.string().optional(),
    reminders: z.array(reminder),
  }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  needsVault: true,
  run(ctx: Context, { date }) {
    const day = date ?? dayOn(ctx.now ?? Date.now());
    const states = ctx.writer().records.reminderStates();
    return {
      date: day,
      notifications: readSettings(ctx.vault()).settings.notifications,
      morning: readSettings(ctx.vault()).settings.morning_notice,
      reminders: reminders(ctx.vault(), ctx.index())
        .filter((r) => r.at.day === day)
        .sort((a, b) => a.due - b.due)
        .map((r) => ({
          path: r.task.path,
          line: r.task.line,
          text: r.task.text,
          time: r.at.time,
          state: (states.get(r.key)?.state ??
            (r.due < (ctx.now ?? Date.now()) ? "passed" : "waiting")) as ReminderListState,
          ...(r.kind === "notice" || r.kind === "undated" ? { kind: r.kind } : {}),
        })),
    };
  },
  // The terminal without its grant: only tasks in public notes, read through its scope.
  scoped(sctx, { date }) {
    const day = date ?? dayOn(sctx.now ?? Date.now());
    const states = sctx.reminderStates?.() ?? new Map<string, string>();
    return {
      date: day,
      notifications: sctx.notifications?.() ?? "on",
      // The same reminders as Pompom's own list, from public notes only: the task's own, a notice
      // before it, and an undated task's reminder, each with the key the records keep.
      reminders: sctx.scope
        .tasks()
        .filter((t) => !t.done)
        .flatMap((t) => {
          const out: { t: typeof t; key: string; time: string; kind?: "notice" | "undated" }[] = [];
          if (t.day === day && t.time) out.push({ t, key: t.key, time: t.time });
          const r = t.remind;
          if (r && r.day === day) {
            const moment = `${r.day} ${r.time}`;
            if (!t.day)
              out.push({ t, key: subKey(t.key, "undated", moment), time: r.time, kind: "undated" });
            else if (dueAt(r.day, r.time) < dueAt(t.day, t.time ?? "00:00"))
              out.push({ t, key: subKey(t.key, "notice", moment), time: r.time, kind: "notice" });
          }
          return out;
        })
        .map((x) => ({ ...x, due: dueAt(day, x.time) }))
        .sort((a, b) => a.due - b.due)
        .map((x) => ({
          path: x.t.path,
          line: x.t.line,
          text: x.t.text,
          time: x.time,
          state: (states.get(x.key) ??
            (x.due < (sctx.now ?? Date.now()) ? "passed" : "waiting")) as ReminderListState,
          ...(x.kind ? { kind: x.kind } : {}),
        })),
    };
  },
  format: (o) =>
    [
      `Reminders on ${o.date}${o.notifications === "off" ? " (notifications are off)" : ""}:`,
      ...(o.reminders.length
        ? o.reminders.map((r) => `  ${r.time} ${wordsOf(r.text)}  (${r.state})`)
        : ["  None."]),
    ].join("\n"),
});

export const notificationsTest = defineCommand({
  name: "notifications test",
  summary: "Send one test notification, to allow Pompom's notifications on this computer",
  input: z.object({}),
  output: z.object({ sent: z.boolean() }),
  effects: { vault: "read", cache: "none" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  async run(ctx) {
    const notify = ctx.options.notifier;
    if (!notify)
      throw new PlainError(
        "refused",
        "Notifications are sent by Pompom's server. Start it with pompom serve, or pompom start.",
      );
    await sendFixed({ vault: ctx.vault() }, "notification.test", notify);
    return { sent: true };
  },
  format: () =>
    "Sent. If nothing showed, look in Notification Centre (a Focus keeps them there), or run pompom notifications settings.",
});

const openOne = z.object({
  /** The opaque id each answer names. */
  id: z.string(),
  path: z.string(),
  line: z.number(),
  text: z.string(),
  day: z.string(),
  time: z.string(),
  state: z.enum(["open", "missed", "held", "snoozed"]),
  important: z.boolean(),
  snoozeUntil: z.number().optional(),
  private: z.boolean().optional(),
  /** A notice before the event (no Tomorrow), or an undated task's reminder (part B). */
  kind: z.enum(["notice", "undated"]).optional(),
  /**
   * The snoozes offered beyond In 10 minutes: for a notice those that still land before the event
   * (A4), for a task In 1 hour and, before 17:00, This evening (B2).
   */
  later: z.array(z.enum(["hour", "evening", "tomorrow"])).optional(),
});

const focusState = z.object({
  active: z.boolean(),
  started: z.number().optional(),
  ends: z.number().optional(),
});

export const reminderOpen = defineCommand({
  name: "reminder open",
  summary: "Reminders not yet answered: open, missed, held while you focus, or snoozed",
  input: z.object({}),
  output: z.object({ reminders: z.array(openOne), focus: focusState }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  needsVault: true,
  run(ctx: Context) {
    const records = ctx.writer().records;
    const now = ctx.now ?? Date.now();
    const out: z.infer<typeof openOne>[] = [];
    const byPath = new Map<
      string,
      Map<
        string,
        { text: string; line: number; kind?: "event" | "notice" | "undated"; later?: NoticeLater[] }
      >
    >();
    for (const row of records.openReminders()) {
      if (!row.actionId || row.state === "answered" || row.state === "shown") continue;
      let found = byPath.get(row.path);
      if (!found) {
        const made = new Map<
          string,
          {
            text: string;
            line: number;
            kind?: "event" | "notice" | "undated";
            later?: NoticeLater[];
          }
        >();
        for (const r of reminders(ctx.vault(), ctx.index()))
          if (r.task.path === row.path)
            made.set(r.key, {
              text: r.task.text,
              line: r.task.line,
              ...(r.kind ? { kind: r.kind } : {}),
              later:
                r.kind === "notice" ? noticeLater(r, now, macZone()) : taskLater(now, macZone()),
            });
        found = made;
        byPath.set(row.path, made);
      }
      const t = found.get(row.key);
      if (!t) continue;
      out.push({
        id: row.actionId,
        path: row.path,
        line: t.line,
        text: wordsOf(t.text),
        day: row.day,
        time: row.time,
        state: row.state as "open" | "missed" | "held" | "snoozed",
        important: row.important,
        ...(row.snoozeUntil ? { snoozeUntil: row.snoozeUntil } : {}),
        ...(ctx.index().privacyOf(row.path) !== "public" ? { private: true } : {}),
        ...(t.kind === "notice" || t.kind === "undated" ? { kind: t.kind } : {}),
        ...(t.later ? { later: t.later } : {}),
      });
    }
    const f = records.focusAt(now);
    return {
      reminders: out,
      focus: f ? { active: true, started: f.started, ends: f.ends } : { active: false },
    };
  },
  // The terminal without its grant: only reminders in public notes, read through its scope.
  scoped(sctx) {
    const rows = sctx.openReminders?.() ?? [];
    // Every reminder of a public task by its key: the task's own, a notice before it, an undated
    // task's (part B), so a public notice shows here as any public reminder does.
    const tasks = new Map<string, (typeof all)[number] & { kind?: "notice" | "undated" }>();
    const all = sctx.scope.tasks();
    for (const t of all) {
      tasks.set(t.key, t);
      if (t.remind) {
        const moment = `${t.remind.day} ${t.remind.time}`;
        tasks.set(subKey(t.key, t.day ? "notice" : "undated", moment), {
          ...t,
          kind: t.day ? "notice" : "undated",
        });
      }
    }
    const out: z.infer<typeof openOne>[] = [];
    for (const row of rows) {
      const t = tasks.get(row.key);
      if (!t || !row.actionId) continue;
      out.push({
        id: row.actionId,
        path: t.path,
        line: t.line,
        text: wordsOf(t.text),
        day: row.day,
        time: row.time,
        state: row.state as "open" | "missed" | "held" | "snoozed",
        important: row.important,
        ...(row.snoozeUntil ? { snoozeUntil: row.snoozeUntil } : {}),
        ...(t.kind ? { kind: t.kind } : {}),
      });
    }
    const f = sctx.focus?.();
    return {
      reminders: out,
      focus: f ? { active: true, started: f.started, ends: f.ends } : { active: false },
    };
  },
  format: (o) =>
    [
      ...(o.focus.active
        ? [`Focusing until ${new Date(o.focus.ends as number).toTimeString().slice(0, 5)}.`]
        : []),
      ...(o.reminders.length
        ? o.reminders.map(
            (r) =>
              `  ${r.time} ${r.text}  (${r.state}${r.important ? ", may interrupt" : ""})  id ${r.id}`,
          )
        : ["No open reminders."]),
    ].join("\n"),
});

/**
 * The moment a time typed in the bell names ("Fri 9am", "tomorrow 3pm", "18:30"), read by the
 * same reader as a task's words; a day with no time is 9:00 (B2).
 */
export function snoozeUntil(when: string, now: number, zone: string): number {
  const read = readWhen(when, { now: new Date(now), timeZone: zone });
  if (!read || "ambiguous" in read)
    throw new PlainError(
      "usage",
      `Pompom could not read "${when}" as a time. Try "Fri 9am" or "tomorrow 3pm".`,
    );
  const until = dueAt(read.date, read.time ?? "09:00", zone);
  if (until <= now) throw new PlainError("refused", `${when} has passed. Pick a time ahead.`);
  return until;
}

export const reminderAnswer = defineCommand({
  name: "reminder answer",
  summary:
    "Answer a reminder: done, snooze, hour, evening or tomorrow; a notice: got it, hour or tomorrow; or at a time you type",
  input: z.object({
    id: z.string().min(8).max(64).describe("The reminder's id, from reminder open"),
    action: z
      .enum(["done", "snooze", "tomorrow", "gotit", "hour", "evening", "at"])
      .describe("A notice before the event answers with gotit, hour or tomorrow; at needs when"),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(10)
      .describe("For snooze"),
    when: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe('For at: when it comes back, as you would say it ("Fri 9am")'),
  }),
  output: z.object({
    outcome: z.enum(["done", "noted", "snoozed", "moved", "already", "open in Pompom", "unknown"]),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  needsVault: true,
  run(ctx, { id, action, minutes, when }) {
    const now = ctx.now ?? Date.now();
    if (action === "at" && !when)
      throw new PlainError("usage", 'Say when it comes back, for example --when "Fri 9am".');
    const until = action === "at" && when ? snoozeUntil(when, now, macZone()) : undefined;
    const r = answerReminder(
      {
        vault: ctx.vault(),
        index: ctx.index(),
        records: ctx.writer().records,
        writer: ctx.writer(),
        now,
      },
      id,
      action,
      minutes,
      until,
    );
    if (r.key) ctx.options.retract?.([r.key]);
    return { outcome: r.outcome };
  },
  format: (o) =>
    o.outcome === "unknown" ? "No reminder with that id." : `Reminder: ${o.outcome}.`,
});

export const focusStart = defineCommand({
  name: "focus start",
  summary: "Focus for a while: reminders not marked ! wait until it ends",
  input: z.object({
    minutes: z
      .number()
      .int()
      .min(1)
      .max(8 * 60)
      .default(45),
  }),
  output: focusState,
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { minutes }) {
    const f = ctx.writer().records.startFocus(ctx.now ?? Date.now(), minutes);
    ctx.options.focusChanged?.();
    return { active: true, started: f.started, ends: f.ends };
  },
  format: (o) => `Focusing until ${new Date(o.ends as number).toTimeString().slice(0, 5)}.`,
});

export const focusStop = defineCommand({
  name: "focus stop",
  summary: "End the Focus session now",
  input: z.object({}),
  output: focusState,
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx) {
    ctx.writer().records.stopFocus(ctx.now ?? Date.now());
    ctx.options.focusChanged?.();
    return { active: false };
  },
  format: () => "Focus ended.",
});

export const focusStatus = defineCommand({
  name: "focus status",
  summary: "Whether a Focus session is on, and until when",
  input: z.object({}),
  output: focusState,
  effects: { vault: "none", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx) {
    const f = ctx.writer().records.focusAt(ctx.now ?? Date.now());
    return f ? { active: true, started: f.started, ends: f.ends } : { active: false };
  },
  format: (o) =>
    o.active
      ? `Focusing until ${new Date(o.ends as number).toTimeString().slice(0, 5)}.`
      : "Not focusing.",
});

export const notifierRoute = defineCommand({
  name: "notifications route",
  summary: "On a Mac: how reminders reach you, by Pompom's notifier or Script Editor",
  input: z.object({}),
  output: z.object({
    route: z.enum(["notifier", "script editor", "none"]),
    notifier: z.enum(["absent", "starting", "allowed", "denied", "undecided", "gone"]),
  }),
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: false,
  run(ctx) {
    const s = ctx.options.notifierState?.();
    if (!s) return { route: "none" as const, notifier: "absent" as const };
    const notifier = (s.installed ? s.state : "absent") as
      | "absent"
      | "starting"
      | "allowed"
      | "denied"
      | "undecided"
      | "gone";
    return {
      route:
        notifier === "allowed"
          ? ("notifier" as const)
          : notifier === "denied"
            ? ("none" as const)
            : ("script editor" as const),
      notifier,
    };
  },
  format: (o) =>
    o.route === "notifier"
      ? "Reminders come from Pompom's notifier."
      : o.notifier === "absent"
        ? "Reminders come through Script Editor. pompom notifier install gives them Pompom's own name and buttons."
        : o.notifier === "denied"
          ? "Pompom's notifier is turned off on this Mac: reminders show only in Pompom. Turn it on in System Settings › Notifications › Pompom."
          : "Reminders come through Script Editor for now.",
});

export const REMINDER_COMMANDS = [
  notifierRoute,
  remindersCommand,
  notificationsTest,
  reminderOpen,
  reminderAnswer,
  focusStart,
  focusStop,
  focusStatus,
];
