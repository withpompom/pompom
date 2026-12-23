import { z } from "zod";
import { readWhole } from "../spell/date-hint.ts";
import { macZone, wall } from "../tasks/clock.ts";
import { readWhen } from "../tasks/dates.ts";
import { describeLong, describeNotice, type Notice, type Rule } from "../tasks/repeat.ts";
import { readChangeWords } from "../tasks/repeat-change.ts";
import { readRepeatWords } from "../tasks/repeat-read.ts";
import { defineCommand } from "./registry.ts";

const choice = z.object({
  date: z.string().describe("The day, as YYYY-MM-DD"),
  time: z.string().optional().describe("The time, as HH:MM, when the words gave one"),
  matched: z.string().describe("The part of the text that was read"),
});

export const ruleSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("days"), every: z.number().int().min(1).max(999) }),
    z.object({
      kind: z.literal("weeks"),
      every: z.number().int().min(1).max(999),
      weekday: z.number().int().min(0).max(6),
    }),
    z.object({
      kind: z.literal("weekdays"),
      weekdays: z.array(z.number().int().min(0).max(6)).min(2).max(7),
    }),
    z.object({
      kind: z.literal("month-weekday"),
      nth: z.union([z.number().int().min(1).max(5), z.literal("last")]),
      weekday: z.number().int().min(0).max(6),
    }),
    z.object({
      kind: z.literal("month-day"),
      day: z.number().int().min(1).max(31),
      every: z.number().int().min(1).max(999).optional(),
    }),
    z.object({ kind: z.literal("month-last") }),
    z.object({
      kind: z.literal("year-day"),
      every: z.number().int().min(1).max(999).optional(),
      month: z.number().int().min(1).max(12),
      day: z.number().int().min(1).max(31),
    }),
  ])
  .and(z.object({ until: z.string().optional() }));

/** Whether YYYY-MM-DD is a day of the calendar (not 2026-02-30). */
const realDay = (d: string) => {
  const t = new Date(`${d}T12:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};

export const whenRead = defineCommand({
  name: "when read",
  summary: "Read a day, time or repeat rule out of plain words, in English or Chinese",
  input: z.object({
    text: z.string().min(1).max(200).describe('Words such as "next Monday" or "明天"'),
    base: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((d) => realDay(d), "Not a day of the calendar.")
      .optional()
      .describe("Read relative to this day (YYYY-MM-DD) instead of now, as a daily note's own day"),
    whole: z
      .boolean()
      .default(false)
      .describe(
        "Read only an ending of the words, up to five words or eight Chinese characters, read in full as one day",
      ),
  }),
  output: z.object({
    found: z.boolean(),
    choices: z.array(choice).describe("One reading, or several when the words could mean more"),
    repeat: z
      .object({ rule: ruleSchema, firstDate: z.string(), explicitFirst: z.boolean() })
      .optional(),
    refused: z.string().optional(),
  }),
  positional: ["text"],
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: false,
  run(ctx, { text, base, whole }) {
    if (whole) {
      const r = readWhole(text, base ?? wall(ctx.now, macZone()).slice(0, 10));
      return r
        ? { found: true, choices: [{ date: r.date, matched: r.words }] }
        : { found: false, choices: [] };
    }
    const options = base
      ? { now: new Date(`${base}T12:00:00Z`), timeZone: "UTC" }
      : { now: new Date(ctx.now), timeZone: macZone() };
    const repeat = readRepeatWords(text, options);
    if (repeat) {
      if ("refused" in repeat) return { found: false, choices: [], refused: repeat.refused };
      return {
        found: true,
        choices: [
          {
            date: repeat.firstDate,
            ...(repeat.time ? { time: repeat.time } : {}),
            matched: repeat.spans.map((s) => s.text).join(" "),
          },
        ],
        repeat: {
          rule: repeat.rule,
          firstDate: repeat.firstDate,
          explicitFirst: repeat.explicitFirst,
        },
      };
    }
    const r = readWhen(text, options);
    if (!r) return { found: false, choices: [] };
    const list = "ambiguous" in r ? r.choices : [r];
    return {
      found: true,
      choices: list.map((w) => ({
        date: w.date,
        ...(w.time ? { time: w.time } : {}),
        matched: w.matched,
      })),
    };
  },
  format: (o) =>
    o.found
      ? o.choices.map((c) => `${c.date}${c.time ? ` ${c.time}` : ""}`).join("\n")
      : (o.refused ?? "No day found."),
});

const notice = z.union([
  z.object({ days: z.number().int().min(1).max(999) }),
  z.object({ hours: z.number().int().min(1).max(999) }),
  z.object({ dayBefore: z.string().regex(/^\d{2}:\d{2}$/) }),
]);

/**
 * Change repeat's reading (docs/reminders-review-plan.md, Part C): the words typed into the block
 * menu's field, read as `task change-repeat` reads them, so the editor writes the same line itself
 * and one Cmd-Z takes it back. Reads only; nothing in the vault.
 */
export const repeatRead = defineCommand({
  name: "task read-repeat",
  summary: "Read a new repeat for a repeating task out of plain words, as Change repeat does",
  input: z.object({
    words: z
      .string()
      .min(1)
      .max(200)
      .describe('Words such as "every year on 14 Dec, 20 days before"'),
    anchor: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((d) => realDay(d), "Not a day of the calendar.")
      .describe("The series' current date, an interval's first date (YYYY-MM-DD)"),
  }),
  output: z.object({
    rule: ruleSchema.optional(),
    notice: notice.optional(),
    lang: z.enum(["en", "zh"]).optional(),
    first: z.string().optional(),
    refused: z.string().optional(),
  }),
  positional: ["words"],
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: false,
  run(ctx, { words, anchor }) {
    return readChangeWords(words, anchor, { now: new Date(ctx.now), timeZone: macZone() });
  },
  format: (o) =>
    o.refused ??
    (o.rule
      ? `${describeLong(o.rule as Rule, o.lang ?? "en")}${o.notice ? `, ${describeNotice(o.notice as Notice, o.lang ?? "en")}` : ""}${o.first ? ` from ${o.first}` : ""}`
      : ""),
});
