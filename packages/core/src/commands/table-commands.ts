// The table editor's commands (docs/table-editor-plan.md, "Commands, and who may use them"): each
// runs one of core's pure transforms (packages/core/src/tables/) on a note's table. From the
// browser they take the editor's own text, unsaved words included, and give back the changes to
// apply as one edit; from the terminal they read the note, write it through the safe writer with
// the hash read first, and say what changed. Outside clients (guests, MCP) never run them, and the
// terminal without the Private grant is refused (no `scoped`: these read a whole table to change it).
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import {
  forgetIfPrivate,
  notPrivateAfter,
  notPrivateOps,
  notPrivatePaths,
} from "../files/not-private.ts";
import { readPinSnapshot } from "../files/pins.ts";
import { parseTree } from "../markdown/parse.ts";
import { classifyNote, policyFromSettings } from "../privacy/classify.ts";
import {
  type AddedRow,
  addRow,
  alignColumn,
  type Changed,
  convertLines,
  deleteColumn,
  deleteRow,
  duplicateRow,
  insertColumn,
  insertRow,
  makeTable,
  moveColumn,
  moveRow,
  type ReminderRows,
  type RowPlacement,
  remindPlan,
  sortTable,
  type TableResult,
  tidyTable,
} from "../tables/index.ts";
import { tableAt, unavailable, useBlockParser } from "../tables/transform.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { sha256 } from "../write/records.ts";
import { WriteConflict } from "../write/writer.ts";
import type { Context } from "./context.ts";
import { AUTHOR, fileFor, WRITE } from "./file-commands.ts";
import { type Command, CommandError, defineCommand, PlainError } from "./registry.ts";

// Where a table ends, and what a reference means, is core's own parse's to say.
useBlockParser(parseTree);

const base = {
  note: z.string().min(1).describe("A note's title, alias or path"),
  line: z
    .number()
    .int()
    .min(1)
    .describe("The line the table starts on, counted from 1 (for table make, the empty line)"),
  text: z
    .string()
    .optional()
    .describe(
      "The note's text as the editor holds it, unsaved words included: the changes come back and nothing is written",
    ),
  expected: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional()
    .describe(
      "Without text: the hash of the version you read (note headings --json says it), so the row or column you chose is still the one changed",
    ),
};
const row = z.number().int().min(0).describe("A row: 0 is the header, the rows below count from 1");
const column = z.number().int().min(1).describe("A column, counted from 1 on the left");

const output = z.object({
  path: z.string(),
  /** With `text`: the changes to make to it, in its own positions; else what was written. */
  changes: z.array(z.object({ from: z.number(), to: z.number(), insert: z.string() })),
  /** Where the cursor goes after it, in the changed text (table make). */
  cursor: z.number().optional(),
  /** The note's hash once written; absent when nothing was written. */
  hash: z.string().optional(),
  /** Written, and another app changed the file just after: read it again before going on. */
  changedAfter: z.boolean().optional(),
  /** Written, and false if the save may not survive a power cut. */
  durable: z.boolean().optional(),
});
const addedOutput = output.extend({
  row: z.number().int().min(1),
  placed: z.enum(["in order", "at the foot"]),
  by: z.string().optional(),
  direction: z.enum(["asc", "desc"]).optional(),
});
const remindOutput = output.extend({
  added: z.array(z.object({ row: z.number(), line: z.number(), day: z.string() })),
  skipped: z.array(z.object({ row: z.number(), line: z.number() })),
  existing: z.number().optional(),
  message: z.string(),
});
type Reminded = Changed & ReminderRows & { message: string };
type Output = z.infer<typeof output> &
  Partial<RowPlacement> &
  Partial<ReminderRows> & { message?: string };

function remindMessage(result: ReminderRows, before: string, oneRow: boolean): string {
  const n = result.added.length;
  const skipped = result.skipped.length;
  if (!n) {
    if (oneRow && result.existing !== undefined) return "This date already has a reminder";
    return skipped
      ? "Every coming date already has a reminder"
      : "There are no coming dates to remind you about";
  }
  const added = `Added ${n} reminder${n === 1 ? "" : "s"}`;
  if (skipped) return `${added}; ${skipped} row${skipped === 1 ? "" : "s"} already had one`;
  const count = Number(before.slice(0, -1));
  const unit = before.endsWith("m") ? "month" : before.endsWith("w") ? "week" : "day";
  const span = `${count === 1 ? "one" : count === 2 ? "two" : count} ${unit}${count === 1 ? "" : "s"}`;
  return `${added}, ${span} before${n === 1 ? "" : " each date"}`;
}

/** Where line `n` (from 1) starts, or undefined past the end. */
export function lineStart(text: string, n: number): number | undefined {
  let at = 0;
  for (let i = 1; i < n; i++) {
    const lf = text.indexOf("\n", at);
    if (lf < 0) return undefined;
    at = lf + 1;
  }
  return at;
}

function apply(
  ctx: Context,
  input: { note: string; line: number; text?: string | undefined; expected?: string | undefined },
  reason: string,
  transform: (text: string, first: number, path: string) => TableResult | AddedRow | Reminded,
): Output {
  if (!(ctx.options.features ?? featuresAtStart()).tables)
    throw new PlainError("refused", "The table editing piece is off.");
  const path = fileFor(ctx, input.note);
  const writer = ctx.writer();
  const bytes = input.text === undefined ? writer.read(path) : null;
  if (input.text === undefined && !bytes)
    throw new CommandError("not_found", `No note called "${input.note}".`);
  if (input.text === undefined) {
    // A row or column is named by its place: on a newer version that place may hold another one.
    if (input.expected === undefined)
      throw new PlainError(
        "usage",
        "Give the hash of the version you read (--expected), so the right row or column is changed.",
      );
    if (sha256(bytes as Buffer) !== input.expected)
      throw new PlainError("conflict", "The note changed since you read it, so nothing was done.");
  }
  const text = input.text ?? (bytes as Buffer).toString("utf8");
  const first = lineStart(text, input.line);
  if (first === undefined) throw new PlainError("refused", "There is no table on that line.");
  const result = transform(text, first, path);
  if ("refused" in result) throw new PlainError("refused", result.refused);
  const cursor = result.selection?.anchor;
  const out: Output = {
    path,
    changes: result.changes,
    ...(cursor === undefined ? {} : { cursor }),
    ...("added" in result
      ? {
          added: result.added,
          skipped: result.skipped,
          ...(result.existing === undefined ? {} : { existing: result.existing }),
          message: result.message,
        }
      : {}),
    ...("placed" in result
      ? {
          row: result.row,
          ...(result.placed === "in order"
            ? { placed: result.placed, by: result.by, direction: result.direction }
            : { placed: result.placed }),
        }
      : {}),
  };
  if (input.text !== undefined || result.changes.length === 0) return out;
  const written = writer.write({
    path,
    content: result.text,
    expected: sha256(bytes as Buffer),
    author: AUTHOR,
    reason,
  });
  return {
    ...out,
    hash: written.hash,
    changedAfter: written.changedAfter,
    durable: written.durable,
  };
}

const said = (o: Output) =>
  [
    o.message
      ? !o.hash && o.changes.length
        ? `${o.message.replace(/^Added/, "Ready to add")}; not written.`
        : o.message
      : o.placed && !o.hash && o.changes.length
        ? // From --text: the changes, not written (the browser applies them to its own words).
          `Ready to add ${o.placed === "in order" ? `in ${o.by} order` : "at the foot of the table"}; not written.`
        : o.placed === "in order"
          ? `Added in ${o.by} order`
          : o.placed === "at the foot"
            ? "Added at the foot of the table"
            : o.changes.length === 0
              ? "Nothing to change."
              : o.hash
                ? "Changed the table."
                : "Changes ready.",
    o.changedAfter ? "Another app changed it just after; read it again before going on." : "",
    o.durable === false ? "The disk did not confirm the save; it may not survive a power cut." : "",
  ]
    .filter(Boolean)
    .join("\n");

function tableCommand<I extends z.ZodRawShape>(
  name: string,
  summary: string,
  extra: I,
  reason: string,
  transform: (
    input: z.infer<z.ZodObject<typeof base & I>>,
    text: string,
    first: number,
    ctx: Context,
    path: string,
  ) => TableResult | AddedRow | Reminded,
): Command {
  const input = z.object({ ...base, ...extra });
  return defineCommand({
    name,
    summary,
    input,
    output,
    positional: ["note"],
    effects: WRITE,
    forAgents: "ask",
    clients: ["cli", "browser"],
    needsVault: true,
    feature: "tables",
    run: (ctx, i) =>
      apply(
        ctx,
        i as { note: string; line: number; text?: string; expected?: string },
        reason,
        (text, first, path) =>
          transform(i as z.infer<z.ZodObject<typeof base & I>>, text, first, ctx, path),
      ),
    format: said,
  }) as unknown as Command;
}

export const TABLE_COMMANDS: Command[] = [
  defineCommand({
    name: "table not-private",
    summary: "Keep your answer to the table's Private suggestion, or undo that answer",
    input: z.object({ note: base.note, undo: z.boolean().default(false) }),
    output: z.object({
      path: z.string(),
      added: z.literal(true).optional(),
      removed: z.literal(true).optional(),
      unchanged: z.literal(true).optional(),
    }),
    effects: WRITE,
    forAgents: "ask",
    clients: ["cli", "browser"],
    needsVault: true,
    feature: "tables",
    run(ctx, i) {
      if (!(ctx.options.features ?? featuresAtStart()).tables)
        throw new PlainError("refused", "The table editing piece is off.");
      const w = ctx.writer();
      for (let attempt = 0; attempt <= 3; attempt++) {
        try {
          const path = fileFor(ctx, i.note);
          if (!/\.md$/i.test(path)) throw new PlainError("refused", "That file is not a note.");
          const snap = readPinSnapshot(w, { publicOnly: true });
          const bytes = w.read(path);
          if (!bytes) throw new CommandError("not_found", `No note called "${i.note}".`);
          const policy = policyFromSettings(
            snap.settings.hash === null ? null : Buffer.from(snap.settings.text),
          );
          if (classifyNote(path, bytes.toString("utf8"), policy) !== "public")
            throw new PlainError("refused", "This note is already private");
          const before = notPrivatePaths(snap);
          const has = before.includes(path);
          if (has === !i.undo) return { path, unchanged: true as const };
          const kept = notPrivateAfter({ index: ctx.index(), vault: w.vault, policy }, snap, []);
          const paths = i.undo ? kept.filter((p) => p !== path) : [...kept, path];
          w.change({
            kind: "settings",
            author: AUTHOR,
            reason: "Changed the answer to the table's Private suggestion",
            ops: notPrivateOps(paths, snap),
          });
          // The note made private while this was written (another editor tagged it): taken out
          // again at once, so its path does not stay in the public settings file.
          if (!i.undo) forgetIfPrivate(w, { index: ctx.index(), vault: w.vault }, path, AUTHOR);
          return i.undo ? { path, removed: true as const } : { path, added: true as const };
        } catch (error) {
          if (!(error instanceof WriteConflict)) throw error;
        }
      }
      throw new PlainError("conflict", "The settings kept changing; try again.");
    },
    format: (o) =>
      o.unchanged ? "Nothing to change." : o.added ? "Kept Not this note." : "Undid Not this note.",
  }) as unknown as Command,

  {
    ...tableCommand(
      "table remind",
      "Add reminders under a table for coming dates, or for one row",
      {
        column: z
          .union([z.number().int().min(1), z.string().min(1)])
          .describe("A column's number from 1 or header name"),
        row: z.number().int().min(1).optional().describe("One body row, counted from 1"),
        before: z
          .string()
          .default("1m")
          .describe("How long before: days, weeks or months, such as 2w or 1m"),
      },
      "Added reminders from a table",
      (i, text, first, ctx, path) => {
        const table = tableAt(text, first);
        if (!table) return unavailable;
        const ownDay = dayOfPath(path);
        const result = remindPlan(text, table, {
          column: i.column,
          ...(i.row === undefined ? {} : { row: i.row }),
          before: i.before,
          today: dayOn(ctx.options.now ?? Date.now()),
          ...(ownDay === undefined ? {} : { ownDay }),
        });
        return "refused" in result
          ? result
          : { ...result, message: remindMessage(result, i.before, i.row !== undefined) };
      },
    ),
    output: remindOutput,
  },
  tableCommand(
    "table make",
    "Make a table of 3 columns on an empty line",
    {},
    "Made a table",
    (_, t, f) => makeTable(t, f),
  ),
  tableCommand(
    "table convert",
    "Turn lines of cells separated by tabs or commas into a table, the first line its header",
    {
      lines: z
        .number()
        .int()
        .min(1)
        .default(1)
        .describe("How many lines, from --line on, hold the cells"),
    },
    "Made a table of lines of cells",
    (i, t) => convertLines(t, i.line, i.line + i.lines - 1),
  ),
  tableCommand("table tidy", "Line up a table's pipes", {}, "Tidied a table", (_, t, f) =>
    tidyTable(t, f),
  ),
  tableCommand(
    "table row insert",
    "Add an empty row above or below a row",
    { row, where: z.enum(["above", "below"]).default("below") },
    "Added a row to a table",
    (i, t, f) => insertRow(t, f, i.row, i.where),
  ),
  {
    ...tableCommand(
      "table row add",
      "Add a row in its place when the table is in order, otherwise at the foot",
      { cells: z.array(z.string()).describe("Cells as column=value, by column number or header") },
      "Added a row to a table",
      (i, text, first) => {
        const table = tableAt(text, first);
        return table ? addRow(table, text, i.cells) : unavailable;
      },
    ),
    output: addedOutput,
    repeated: { cell: "cells" },
  },
  tableCommand(
    "table row move",
    "Move a row up, down, to the top or to the bottom, or to another row's place",
    {
      row,
      where: z.enum(["up", "down", "top", "bottom"]).optional(),
      to: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Instead of where: the body row whose place it takes, counted from 1"),
    },
    "Moved a row in a table",
    (i, t, f) => {
      const where = i.to ?? i.where;
      return where === undefined || (i.to !== undefined && i.where !== undefined)
        ? { refused: "Say where the row goes: --where, or --to a row" }
        : moveRow(t, f, i.row, where);
    },
  ),
  tableCommand(
    "table row duplicate",
    "Copy a row just below itself",
    { row },
    "Duplicated a row in a table",
    (i, t, f) => duplicateRow(t, f, i.row),
  ),
  tableCommand(
    "table row delete",
    "Delete a row",
    { row },
    "Deleted a row from a table",
    (i, t, f) => deleteRow(t, f, i.row),
  ),
  tableCommand(
    "table column insert",
    "Add an empty column left or right of a column",
    { column, where: z.enum(["left", "right"]).default("right") },
    "Added a column to a table",
    (i, t, f) => insertColumn(t, f, i.column - 1, i.where),
  ),
  tableCommand(
    "table column move",
    "Move a column left or right, or to another column's place",
    {
      column,
      where: z.enum(["left", "right"]).optional(),
      to: column
        .optional()
        .describe("Instead of where: the column whose place it takes, counted from 1 on the left"),
    },
    "Moved a column in a table",
    (i, t, f) => {
      if (i.to !== undefined && i.where !== undefined)
        return { refused: "Say where the column goes: --where, or --to a column" };
      if (i.to !== undefined) return moveColumn(t, f, i.column - 1, i.to - 1);
      return i.where === undefined
        ? { refused: "Say where the column goes: --where, or --to a column" }
        : moveColumn(t, f, i.column - 1, i.where);
    },
  ),
  tableCommand(
    "table column delete",
    "Delete a column",
    { column },
    "Deleted a column from a table",
    (i, t, f) => deleteColumn(t, f, i.column - 1),
  ),
  tableCommand(
    "table column align",
    "Align a column left, centre or right",
    { column, align: z.enum(["left", "centre", "right"]) },
    "Aligned a column in a table",
    (i, t, f) => alignColumn(t, f, i.column - 1, i.align),
  ),
  tableCommand(
    "table sort",
    "Sort a table's rows by a column, A to Z or Z to A",
    { column, direction: z.enum(["asc", "desc"]).default("asc") },
    "Sorted a table",
    (i, t, f) => sortTable(t, f, i.column - 1, i.direction),
  ),
];
