import { expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import * as tables from "./index.ts";
import { tableAt, useBlockParser, words } from "./transform.ts";

useBlockParser(parseTree);

const dates = (values: string[]) =>
  `| Name | Renewal date |\n| --- | --- |\n${values.map((v, i) => `| ${["c", "a", "b", "d"][i]} | ${v} |`).join("\n")}\n`;
const add = (file: string, cells: string[]) => {
  const table = tableAt(file, 0);
  if (!table) throw new Error("Missing test table");
  return tables.addRow(table, file, cells);
};
const changed = (file: string, cells: string[]) => {
  const result = add(file, cells);
  if ("refused" in result) throw new Error(result.refused);
  const table = tableAt(result.text, 0);
  if (!table) throw new Error("Lost table");
  return { ...result, body: table.body.map((r) => words(result.text, r)) };
};

test.each([
  ["asc", ["2026-01-01", "2026-03-01", "2026-05-01"]],
  ["desc", ["2026-05-01", "2026-03-01", "2026-01-01"]],
] as const)("adds in %s date order without moving existing rows", (direction, values) => {
  const file = dates([...values]);
  const result = changed(file, ["1=new", "2=2026-04-01"]);
  expect(result).toMatchObject({
    placed: "in order",
    by: "Renewal date",
    direction,
    row: direction === "asc" ? 3 : 2,
  });
  expect(result.body[result.row - 1]).toEqual(["new", "2026-04-01"]);
  expect(result.body.filter((r) => r[0] !== "new").map((r) => r[1])).toEqual(values);
});

test("adds at the foot when no column is in order", () => {
  const result = changed(dates(["2026-05-01", "2026-01-01", "2026-03-01"]), ["1=new"]);
  expect(result).toMatchObject({ placed: "at the foot", row: 4 });
  expect(result).not.toHaveProperty("by");
  expect(result.body[3]).toEqual(["new", ""]);
});

test("adds after ties, and an empty ordering cell goes last", () => {
  const file = dates(["2026-01-01", "2026-03-01", "2026-03-01", "2026-05-01"]);
  expect(changed(file, ["2=2026-03-01"]).row).toBe(4);
  expect(changed(file, ["1=new"]).row).toBe(5);
});

test("escapes pipes and replaces line breaks, keeping equals signs in a value", () => {
  const result = changed("| A | B |\n| --- | --- |\n", ["1=a|b=c\r\nd\re\nf", "2=tail\\"]);
  expect(result.body).toEqual([["a\\|b=c d e f", "tail\\"]]);
});

test.each([
  ["| Left     | Right | Mid   |\n| :------- | ----: | :---: |\n", "| x        |     2 |   z   |"],
  ["|A|B|\n|-|-|\n|q|r|\n", "| x | y |"],
])("uses the delimiter's padding and alignment", (file, row) => {
  const result = changed(file, [
    "1=x",
    `2=${file.includes("Right") ? "2" : "y"}`,
    ...(file.includes("Mid") ? ["3=z"] : []),
  ]);
  expect(result.text).toBe(`${file}${row}\n`);
});

test("accepts trimmed, case-insensitive header names", () => {
  expect(
    changed(dates(["2026-01-01", "2026-03-01", "2026-05-01"]), ["  reNEWal DATE =2026-04-01"]).row,
  ).toBe(3);
});

test("a header written as a number is named by its place, and the refusal says so", () => {
  expect(add("| Item | 2027 |\n| --- | --- |\n", ["2027=x"])).toEqual({
    refused: "2027 is read as a column's place; give 2 for the column headed 2027",
  });
  expect(add("| Item | 2027 |\n| --- | --- |\n| a | b |\n", ["2=x"])).toMatchObject({
    placed: "at the foot",
  });
});

test.each(["Missing", "0", "3", "-1", "1.5"])("refuses unknown column %s", (column) => {
  expect(add("| A | B |\n| --- | --- |\n", [`${column}=x`])).toEqual({
    refused: `No column named ${column}`,
  });
});

test("refuses a cell without an equals sign", () => {
  expect(add("| A |\n| --- |\n", ["A"])).toEqual({ refused: "Give each cell as column=value" });
});

test("adds to a one-column table, after ties", () => {
  const result = changed("| Name |\n| ---- |\n| a |\n| c |\n| e |\n", ["Name=c"]);
  expect(result.row).toBe(3);
  expect(result.body).toEqual([["a"], ["c"], ["c"], ["e"]]);
});

test("keeps every other byte: a note of mixed line breaks keeps each, the new line taking its neighbour's (Codex review)", () => {
  // CRLF in the front matter, LF in the table: the table's breaks stay LF.
  const file = "---\r\ntitle: x\r\n---\r\n| A | B |\n| --- | --- |\n| x | y |\n";
  const table = tableAt(file, file.indexOf("| A"));
  if (!table) throw new Error("Missing test table");
  const result = tables.addRow(table, file, ["1=zz"]);
  if ("refused" in result) throw new Error(result.refused);
  expect(result.text).toBe(`${file}| zz |  |\n`);
  // Mixed within the table: each break kept; the new line takes the break after the row above.
  const mixed = "| A | B |\r\n| --- | --- |\n| x | y |\r\n| z | w |\n";
  expect(changed(mixed, ["1=zz"]).text).toBe(`${mixed}| zz |  |\n`);
});

test("keeps CRLF, quote prefixes, and surrounding words", () => {
  const file = "> | A | B |\r\n> | --- | --- |\r\n> | x | y |\r\n\r\nAfter.\r\n";
  const result = changed(file, ["1=new"]);
  expect(result.text).toBe(file.replace("\r\n\r\nAfter", "\r\n> | new |  |\r\n\r\nAfter"));
});

test("an untidied table's row is written as its rows are, a space each side; a tidied one is padded", () => {
  const loose = "| Run | Score |\n| --- | ---: |\n| a | 10 |\n";
  expect(changed(loose, ["1=c", "2=4"]).text).toBe(`${loose}| c | 4 |\n`);
  const tidy = "| Run | Score |\n| --- | ----: |\n| a   |    10 |\n";
  expect(changed(tidy, ["1=c", "2=4"]).text).toBe(`${tidy}| c   |     4 |\n`);
});
