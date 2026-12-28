// A small note with a very wide header and a cell a line under it (25 December 2026): read for the
// index, for Today's dates and for the tables' commands without filling every line up.
import { expect, test } from "vitest";
import { tableDateColumns } from "./coming.ts";
import { tooSparse } from "./kinds.ts";
import { readTable } from "./reader.ts";
import { tableRecords } from "./records.ts";
import { sourceLines } from "./transform.ts";

const wide = (columns: number, rows: string) =>
  `${"|a".repeat(columns)}|\n${"|-".repeat(columns)}|\n${rows}`;
const table = (text: string) => {
  const t = readTable(sourceLines(text), 1);
  if (!t) throw new Error("no table");
  return t;
};

test("its records keep every cell written, and its dates are left out", () => {
  const text = wide(8_000, Array.from({ length: 6_000 }, (_, i) => `|r${i}|s${i}|\n`).join(""));
  const [t] = tableRecords(text);
  expect(t?.columns).toHaveLength(8_000);
  expect(t?.rows).toHaveLength(6_000);
  expect(t?.rows.every((r, i) => r.words.startsWith(`a: r${i}; a: s${i}`))).toBe(true);
  expect(t?.rows.at(-1)?.cells.map((c) => c.value)).toEqual(["r5999", "s5999"]);
  expect(tooSparse(table(text))).toBe(true);
  expect(tableDateColumns(text)).toEqual([]);
}, 30_000);

test("a real long table with cells missing is read as before", () => {
  const text = `| Due | Who | Where |\n|-|-|-|\n${"| 2027-01-05 | Ann |\n".repeat(5_000)}`;
  const [t] = tableRecords(text);
  expect(t?.rows.every((r) => r.cells.length === 3)).toBe(true);
  expect(tooSparse(table(text))).toBe(false);
  expect(tableDateColumns(text)[0]?.dates).toHaveLength(5_000);
}, 30_000);

test("many sparse tables share one allowance", () => {
  const one = wide(1_000, `${"|2027-01-05|Ann|\n".repeat(150)}`);
  expect(tooSparse(table(one))).toBe(false);
  const tables = tableRecords(`${one}\nwords\n\n`.repeat(4));
  const cells = tables.map((t) => t.rows.reduce((n, r) => n + r.cells.length, 0));
  expect(cells[0]).toBe(150_000);
  // Every cell written is kept, 300 a table; the empty ones stop at the allowance.
  expect(cells.slice(2)).toEqual([300, 300]);
  expect(tableDateColumns(`${one}\nwords\n\n`.repeat(4))).toHaveLength(1);
}, 30_000);

test("a long header is not written into every row until its words are asked for", () => {
  // 60 KB: made for each row at once, these were 200 million characters.
  const text = `|${"n".repeat(20_000)}|\n|-|\n${"|x|\n".repeat(10_000)}`;
  const [t] = tableRecords(text);
  expect(t?.rows).toHaveLength(10_000);
  expect(Object.getOwnPropertyDescriptor(t?.rows[0] ?? {}, "words")?.get).toBeDefined();
  expect(t?.rows[0]?.words).toHaveLength(20_003);
  expect(JSON.parse(JSON.stringify(t?.rows[0]))).toHaveProperty("words");
}, 30_000);
