// Smart tables' reading commands (docs/smart-table-plan.md, "Commands first" and "Privacy"): each
// column's kind, the rows as a view, a quick sum, and each row as a record. They read only, from the
// note as saved or, from the browser, from the editor's own text (unsaved words included), so a view
// or a sum reads the same words a write would. The terminal without the Private grant runs `scoped`:
// a private note reads as no note at all, as everywhere else. Guests and MCP do not run them yet.
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { notPrivateAsked } from "../files/not-private.ts";
import { parseTree } from "../markdown/parse.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import type { ScopedContext } from "../privacy/scope.ts";
import { valuePinyin } from "../spell/pinyin.ts";
import {
  type ColumnKind,
  columnKinds,
  columnValues,
  type EmptyCells,
  holdsDocumentNumbers,
  MOST_EMPTY_CELLS,
  matchValues,
  sortedRows,
  sumCells,
  type TableCells,
  tableCells,
  tableOrder,
  tableRecords,
  tooSparse,
} from "../tables/index.ts";
import { readTable } from "../tables/reader.ts";
import { sourceLines, tableLines, useBlockParser } from "../tables/transform.ts";
import { sha256 } from "../write/records.ts";
import type { Context } from "./context.ts";
import { fileFor, READ } from "./file-commands.ts";
import { type Command, CommandError, defineCommand, PlainError } from "./registry.ts";

useBlockParser(parseTree);

const which = {
  note: z.string().min(1).describe("A note's title, alias or path"),
  table: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Which table in the note, counted from 1 (the first when neither this nor --line)"),
  line: z.number().int().min(1).optional().describe("The line the table starts on, counted from 1"),
  text: z
    .string()
    .optional()
    .describe("The note's text as the editor holds it, unsaved words included"),
};

const place = z.object({
  /** The note's path. */
  path: z.string(),
  /** Which table, counted from 1, and the line it starts on. */
  table: z.number(),
  line: z.number(),
});

/** The note's text, read as this audience may: everything for Pompom's screens and the granted terminal. */
interface Read {
  path: string;
  text: string;
  /** The hash of the saved bytes; absent when the editor's own text was given. */
  hash?: string;
}

function readFull(ctx: Context, i: { note: string; text?: string | undefined }): Read {
  on(ctx);
  const path = fileFor(ctx, i.note);
  if (i.text !== undefined) return { path, text: i.text };
  const bytes = ctx.writer().read(path);
  if (!bytes) throw new CommandError("not_found", `No note called "${i.note}".`);
  return { path, text: bytes.toString("utf8"), hash: sha256(bytes) };
}

/** Public notes only: a private one is "no such note", as a missing one (rule 8). */
function readScoped(sctx: ScopedContext, i: { note: string; text?: string | undefined }): Read {
  // The terminal's own unsaved words do not exist: only the browser has an editor.
  if (i.text !== undefined)
    throw new PlainError("usage", "Only Pompom's own screens give the note's text.");
  const found = sctx.scope.findNote(i.note);
  const text = sctx.scope.noteText(found.path);
  if (text === undefined) throw new CommandError("not_found", `No note called "${i.note}".`);
  return { path: found.path, text, hash: sha256(Buffer.from(text, "utf8")) };
}

function on(ctx: Context) {
  if (!(ctx.options.features ?? featuresAtStart()).tables)
    throw new PlainError("refused", "The table editing piece is off.");
}

interface Found {
  table: number;
  line: number;
  cells: TableCells;
  kinds: ColumnKind[];
}

/** The table asked for: by its line, by its place, or the first. */
function findTable(
  text: string,
  i: { table?: number | undefined; line?: number | undefined },
): Found {
  const firsts = [...tableLines(text).keys()].sort((a, b) => a - b);
  if (firsts.length === 0) throw new PlainError("refused", "There is no table in that note.");
  const at =
    i.line !== undefined ? firsts.indexOf(i.line) : i.table !== undefined ? i.table - 1 : 0;
  const first = firsts[at];
  if (at < 0 || first === undefined)
    throw new PlainError(
      "refused",
      i.line !== undefined
        ? "There is no table on that line."
        : `That note has ${firsts.length} table${firsts.length === 1 ? "" : "s"}.`,
    );
  const src = sourceLines(text);
  const last = tableLines(text).get(first) ?? src.lines;
  const t = readTable(src, first, last);
  if (!t) throw new PlainError("refused", "There is no table on that line.");
  if (tooSparse(t))
    throw new PlainError(
      "refused",
      "That table is too wide for the few cells it holds to be read.",
    );
  const cells = tableCells(text, t);
  return { table: at + 1, line: first, cells, kinds: columnKinds(cells) };
}

/** A column named by its place from 1, its letter (A, B…) or its header's words. */
function columnOf(found: Found, name: string): number {
  const n = name.trim();
  if (/^\d+$/.test(n)) {
    const c = Number(n) - 1;
    if (c >= 0 && c < found.kinds.length) return c;
  } else if (/^[A-Z]$/.test(n) && n.charCodeAt(0) - 65 < found.kinds.length)
    return n.charCodeAt(0) - 65;
  const byHeader = found.kinds.findIndex((k) => k.header.trim().toLowerCase() === n.toLowerCase());
  if (byHeader >= 0) return byHeader;
  throw new PlainError("usage", `The table has no column "${name}".`);
}

// ---- table kinds

const kindsOutput = place.extend({
  columns: z.array(
    z.object({
      column: z.number(),
      header: z.string(),
      kind: z.string(),
      why: z.string(),
    }),
  ),
});

function kindsOf(r: Read, i: { table?: number | undefined; line?: number | undefined }) {
  const f = findTable(r.text, i);
  return {
    path: r.path,
    table: f.table,
    line: f.line,
    columns: f.kinds.map((k) => ({
      column: k.column + 1,
      header: k.header,
      kind: k.kind,
      why: k.why,
    })),
  };
}

export const tableKinds = defineCommand({
  name: "table kinds",
  summary: "What each column of a table holds (dates, numbers, choices…), and why",
  input: z.object(which),
  output: kindsOutput,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run: (ctx, i) => kindsOf(readFull(ctx, i), i),
  scoped: (sctx, i) => kindsOf(readScoped(sctx, i), i),
  format: (o) =>
    o.columns
      .map((c) => `${c.column}. ${c.header || "(no name)"}: ${c.kind} (${c.why})`)
      .join("\n"),
});

// ---- table show

const showOutput = place.extend({
  header: z.array(z.string()),
  /** The rows shown, in the view's order: each its place in the file (from 1) and its cells. */
  rows: z.array(z.object({ row: z.number(), cells: z.array(z.string()), match: z.boolean() })),
  /** How many rows the table has, and what the view did, in words. */
  total: z.number(),
  said: z.string(),
  /** The column and direction the rows are already in, if any (the plan's "in order"). */
  order: z.object({ column: z.number(), direction: z.enum(["asc", "desc"]) }).optional(),
});

function showOf(
  r: Read,
  i: {
    table?: number | undefined;
    line?: number | undefined;
    sort?: string | undefined;
    only?: string | undefined;
    find?: string | undefined;
  },
) {
  const f = findTable(r.text, i);
  const { cells, kinds } = f;
  const values = (row: number) => kinds.map((k) => k.cells[row]?.value ?? "");
  let rows = cells.body.map((_, n) => n);
  const said: string[] = [];
  if (i.sort) {
    const [name, dir] = i.sort.split(/:(?=(?:asc|desc)$)/i) as [string, string | undefined];
    const c = columnOf(f, name);
    const direction = dir?.toLowerCase() === "desc" ? "desc" : "asc";
    rows = sortedRows(cells, kinds, c, direction);
    said.push(
      `Sorted by ${kinds[c]?.header || `column ${c + 1}`}${direction === "desc" ? ", falling" : ""}`,
    );
  }
  if (i.only) {
    const eq = i.only.indexOf("=");
    if (eq < 1) throw new PlainError("usage", "Say --only as column=value.");
    const c = columnOf(f, i.only.slice(0, eq));
    const want = i.only
      .slice(eq + 1)
      .trim()
      .toLowerCase();
    const kind = kinds[c] as ColumnKind;
    rows = rows.filter((n) => {
      const cell = kind.cells[n];
      if (!cell) return false;
      const parts = cell.parts.length ? cell.parts : [cell.value];
      return parts.some((p) => p.trim().toLowerCase() === want);
    });
    said.push(`Showing ${rows.length} of ${cells.body.length}`);
  }
  const words = i.find?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const matches = (n: number) => {
    if (!words.length) return true;
    const all = values(n).join(" ").toLowerCase();
    return words.every((w) => all.includes(w));
  };
  if (words.length) said.push(`${rows.filter(matches).length} of ${rows.length} match`);
  const order = tableOrder(cells, kinds);
  return {
    path: r.path,
    table: f.table,
    line: f.line,
    header: kinds.map((k) => k.header),
    rows: rows.map((n) => ({ row: n + 1, cells: values(n), match: matches(n) })),
    total: cells.body.length,
    said: said.join(" · "),
    ...(order ? { order: { column: order.column + 1, direction: order.direction } } : {}),
  };
}

const showInput = z.object({
  ...which,
  sort: z
    .string()
    .optional()
    .describe("Sort by a column, for now: its place, letter or name, with :desc to fall"),
  only: z
    .string()
    .optional()
    .describe("Show only the rows whose column holds a value: column=value"),
  find: z
    .string()
    .optional()
    .describe("Mark the rows that hold these words; the rest stay, as not a match"),
});

export const tableShow = defineCommand({
  name: "table show",
  summary: "A table's rows as a view: sorted, some only, or found, for now; nothing is written",
  input: showInput,
  output: showOutput,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run: (ctx, i) => showOf(readFull(ctx, i), i),
  scoped: (sctx, i) => showOf(readScoped(sctx, i), i),
  format: (o) =>
    [
      o.header.join(" | "),
      ...o.rows.map((r) => `${r.match ? "" : "(not a match) "}${r.cells.join(" | ")}`),
      o.said,
    ]
      .filter(Boolean)
      .join("\n"),
});

// ---- table sum

const sumOutput = place.extend({
  count: z.number(),
  excluded: z.number(),
  sum: z.string().optional(),
  average: z.string().optional(),
  mixedCurrencies: z.boolean(),
  said: z.string(),
});

/** `B`, `B2:B7` or `B2:C7`: columns by letter, rows counted from 1 below the header. */
function rangeOf(found: Found, range: string): { column: number; row: number }[] {
  const m = /^([A-Z])(\d+)?(?::([A-Z])(\d+))?$/.exec(range.trim().toUpperCase());
  if (!m) throw new PlainError("usage", "Say the cells as a column (B) or a range (B2:B7).");
  const c1 = (m[1] as string).charCodeAt(0) - 65;
  const c2 = m[3] ? m[3].charCodeAt(0) - 65 : c1;
  const rows = found.cells.body.length;
  // Rows past the table's ends are left out before counting, so a huge number costs nothing
  // (Codex review: 2^53 never ended).
  const within = (r: number) => Math.min(Math.max(r, 1), rows + 1);
  const r1 = within(m[2] ? Number(m[2]) : 1);
  const r2 = within(m[4] ? Number(m[4]) : m[2] ? r1 : rows);
  const out: { column: number; row: number }[] = [];
  for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++)
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++)
      if (c < found.kinds.length && r >= 1 && r <= rows) out.push({ column: c, row: r - 1 });
  if (!out.length) throw new PlainError("usage", "Those cells are not in the table.");
  return out;
}

function sumOf(
  r: Read,
  i: { table?: number | undefined; line?: number | undefined; cells: string },
) {
  const f = findTable(r.text, i);
  const picked = rangeOf(f, i.cells).map(({ column, row }) => {
    const kind = f.kinds[column] as ColumnKind;
    const cell = kind.cells[row];
    return { source: cell?.source ?? "", value: cell?.value ?? "", column: kind };
  });
  const s = sumCells(picked);
  return {
    path: r.path,
    table: f.table,
    line: f.line,
    count: s.count,
    excluded: s.excluded,
    ...(s.display ? { sum: s.display.sum, average: s.display.average } : {}),
    mixedCurrencies: s.mixedCurrencies,
    said: s.why,
  };
}

export const tableSum = defineCommand({
  name: "table sum",
  summary: "The sum, average and count of a table's cells; nothing is written",
  input: z.object({
    ...which,
    cells: z
      .string()
      .min(1)
      .describe("A column (B) or a range (B2:B7), rows counted below the header"),
  }),
  output: sumOutput,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run: (ctx, i) => sumOf(readFull(ctx, i), i),
  scoped: (sctx, i) => sumOf(readScoped(sctx, i), i),
  format: (o) =>
    o.sum !== undefined
      ? `Sum ${o.sum} · Average ${o.average} · Count ${o.count}${o.excluded ? ` (${o.said})` : ""}`
      : o.said,
});

// ---- table values

const valuesOutput = place.extend({
  column: z.number(),
  header: z.string(),
  kind: z.string(),
  /** Most used first: each value, how many cells use it, and the Pinyin it is found by. */
  values: z.array(z.object({ value: z.string(), count: z.number(), pinyin: z.array(z.string()) })),
});

function valuesOf(
  r: Read,
  i: {
    table?: number | undefined;
    line?: number | undefined;
    column: string;
    typed?: string | undefined;
  },
) {
  const f = findTable(r.text, i);
  const c = columnOf(f, i.column);
  const kind = f.kinds[c] as ColumnKind;
  const all = columnValues(kind).map((v) => ({
    value: v.value,
    count: v.count,
    pinyin: /\p{Script=Han}/u.test(v.value) ? valuePinyin(v.value) : [],
  }));
  return {
    path: r.path,
    table: f.table,
    line: f.line,
    column: c + 1,
    header: kind.header,
    kind: kind.kind,
    values: i.typed === undefined ? all : matchValues(all, i.typed),
  };
}

export const tableValues = defineCommand({
  name: "table values",
  summary: "A column's values, most used first, found by their start or their Pinyin as typed",
  input: z.object({
    ...which,
    column: z.string().min(1).describe("The column: its place from 1, its letter or its name"),
    typed: z
      .string()
      .optional()
      .describe("Only the values these letters start, or start a word of, or their Pinyin"),
  }),
  output: valuesOutput,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run: (ctx, i) => valuesOf(readFull(ctx, i), i),
  scoped: (sctx, i) => valuesOf(readScoped(sctx, i), i),
  format: (o) => o.values.map((v) => `${v.value} (${v.count})`).join("\n") || "No values.",
});

// ---- table rows

const rowsOutput = z.object({
  path: z.string(),
  /** The hash of the note's text the rows were read from, so a citation binds to that version. */
  hash: z.string().optional(),
  tables: z.array(
    z.object({
      table: z.number(),
      line: z.number(),
      heading: z.string().optional(),
      rows: z.array(
        z.object({
          line: z.number(),
          words: z.string(),
          cells: z.array(z.object({ column: z.number(), header: z.string(), value: z.string() })),
        }),
      ),
    }),
  ),
});

function rowsOf(r: Read) {
  return {
    path: r.path,
    ...(r.hash ? { hash: r.hash } : {}),
    tables: tableRecords(r.text).map((t) => ({
      table: t.index + 1,
      line: t.firstLine,
      ...(t.heading ? { heading: t.heading } : {}),
      rows: t.rows,
    })),
  };
}

export const tableRows = defineCommand({
  name: "table rows",
  summary: "Each row of a note's tables as a record, with the note's hash, for Ask and agents",
  input: z.object({ note: which.note, text: which.text }),
  output: rowsOutput,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run: (ctx, i) => rowsOf(readFull(ctx, i)),
  scoped: (sctx, i) => rowsOf(readScoped(sctx, i)),
  format: (o) =>
    o.tables
      .map((t) =>
        [
          `Table ${t.table}${t.heading ? ` under ${t.heading}` : ""} (line ${t.line})`,
          ...t.rows.map((r) => `  ${r.line}: ${r.words}`),
        ].join("\n"),
      )
      .join("\n") || "No tables.",
});

// ---- tables list

const listOutput = z.object({
  tables: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      /** Its place in the note, counted from 1, as `--table`. */
      table: z.number(),
      line: z.number(),
      heading: z.string().optional(),
      columns: z.array(z.string()),
      rows: z.number(),
    }),
  ),
});

const listInput = z.object({
  find: z
    .string()
    .optional()
    .describe("Words of the note's title or the heading above the table, e.g. Renewals"),
  limit: z.number().int().min(1).max(500).default(50).describe("How many tables at most"),
});

export const tablesList = defineCommand({
  name: "tables list",
  summary: "The vault's tables by note and heading, with their columns, for Add to …",
  input: listInput,
  output: listOutput,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run: (ctx, i) => {
    on(ctx);
    return { tables: ctx.index().tables(i.find).slice(0, i.limit) };
  },
  async scoped(sctx, i) {
    // Every change seen so far taken in first, so a table just written is listed.
    await sctx.settle?.();
    return { tables: sctx.scope.tables(i.find, i.limit) };
  },
  format: (o) =>
    o.tables
      .map(
        (t) =>
          `${t.title}${t.heading ? ` › ${t.heading}` : ""}: table ${t.table} (line ${t.line}), ${t.rows} row${t.rows === 1 ? "" : "s"}; ${t.columns.join(", ")}  ${t.path}`,
      )
      .join("\n") || "No tables.",
});

/** All top-level tables, with the same privacy boundary as every table read. */
function privateHints(r: Read, asked: boolean, privateNote: boolean) {
  const src = sourceLines(r.text);
  const allowance: EmptyCells = { left: MOST_EMPTY_CELLS };
  const tables = parseTree(r.text).children.flatMap((node) => {
    if (node.type !== "table" || !node.position) return [];
    const line = node.position.start.line;
    const table = readTable(src, line, node.position.end.line);
    // One far too wide for the few cells it holds is not read, and so not named: this is advice alone.
    if (!table || tooSparse(table, allowance)) return [];
    const cells = tableCells(r.text, table);
    return [
      {
        line,
        holdsDocumentNumbers: !privateNote && holdsDocumentNumbers(cells, columnKinds(cells)),
      },
    ];
  });
  return { path: r.path, asked, private: privateNote, tables };
}

export const tablePrivateHint = defineCommand({
  name: "table private-hint",
  summary: "Whether a note's tables hold document numbers, and whether you already answered",
  input: z.object({ note: which.note, text: which.text }),
  output: z.object({
    path: z.string(),
    asked: z.boolean(),
    private: z.boolean(),
    tables: z.array(z.object({ line: z.number(), holdsDocumentNumbers: z.boolean() })),
  }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "tables",
  run(ctx, i) {
    const r = readFull(ctx, i);
    if (!/\.md$/i.test(r.path)) throw new PlainError("refused", "That file is not a note.");
    // Saved privacy still applies when the editor supplies unsaved words without the private tag.
    const saved = ctx.writer().read(r.path);
    const policy = readPolicy(ctx.vault());
    const privateNote =
      !saved ||
      classifyNote(r.path, saved.toString("utf8"), policy) !== "public" ||
      classifyNote(r.path, r.text, policy) !== "public";
    return privateHints(r, notPrivateAsked(ctx.vault()).has(r.path), privateNote);
  },
  scoped(sctx, i) {
    const r = readScoped(sctx, i);
    return privateHints(r, sctx.scope.notPrivateAsked(r.path), false);
  },
  format: (o) =>
    o.private
      ? "This note is already private"
      : o.asked
        ? "You chose Not this note"
        : o.tables
            .filter((t) => t.holdsDocumentNumbers)
            .map((t) => `Line ${t.line}: holds document numbers`)
            .join("\n") || "No table holds document numbers",
});

export const TABLE_READ_COMMANDS: Command[] = [
  tablesList,
  tablePrivateHint,
  tableKinds,
  tableShow,
  tableSum,
  tableValues,
  tableRows,
] as unknown as Command[];
