import { expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { deleteRow, duplicateRow, insertRow, moveRow } from "./rows.ts";
import { rowPrefix, tableAt, useBlockParser, words } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);

const text = "|A|B|\n|-|-|\n|x|y|\n|p|q|";
test("row operations return a note", () => {
  for (const r of [
    insertRow(text, 0, 1, "above"),
    moveRow(text, 0, 2, "up"),
    duplicateRow(text, 0, 1),
    deleteRow(text, 0, 1),
  ])
    expect(r).toHaveProperty("text");
  expect(moveRow(text, 0, 0, "down")).toEqual({ refused: "The header row cannot move" });
  expect(moveRow(text, 0, 1, "up")).toEqual({ refused: "Already the first row" });
});

const read = (r: ReturnType<typeof insertRow>) => {
  if ("refused" in r) throw new Error(r.refused);
  const t = present(tableAt(r.text, 0));
  return [t.header, ...t.body].map((row) => words(r.text, row));
};
test("the header stays first, can be copied, and cannot be deleted", () => {
  expect(insertRow(text, 0, 0, "above")).toEqual({
    refused: "Nothing can go above the header row",
  });
  expect(deleteRow(text, 0, 0)).toEqual({ refused: "The header row cannot be deleted" });
  expect(moveRow(text, 0, 2, "down")).toEqual({ refused: "Already the last row" });
  expect(moveRow(text, 0, 2, "bottom")).toEqual({ refused: "Already the last row" });
  expect(read(duplicateRow(text, 0, 0))).toEqual([
    ["A", "B"],
    ["A", "B"],
    ["x", "y"],
    ["p", "q"],
  ]);
  expect(read(deleteRow("|A|\n|-|\n|one|", 0, 1))).toEqual([["A"]]);
  expect(read(insertRow("|A|\n|-|", 0, 0, "below"))).toEqual([["A"], [""]]);
});
test("new rows copy the line above's exact prefix and moves carry each prefix", () => {
  const source = "> | A | B |\n >   | - | - |\n>  | x | y |\n > | p | q |";
  const r = insertRow(source, 0, 1, "above");
  if ("refused" in r) throw new Error(r.refused);
  expect(rowPrefix(r.text, present(present(tableAt(r.text, 0)).body[0]))).toBe(" >   ");
  const moved = moveRow(source, 0, 2, "up");
  if ("refused" in moved) throw new Error(moved.refused);
  expect(present(tableAt(moved.text, 0)).body.map((row) => rowPrefix(moved.text, row))).toEqual([
    " > ",
    ">  ",
  ]);
});
test("unavailable row targets refuse rather than throwing", () => {
  for (const row of [-1, 9, NaN, Infinity, 0.5]) {
    expect(insertRow(text, 0, row, "below")).toHaveProperty("refused");
    expect(moveRow(text, 0, row, "up")).toHaveProperty("refused");
    expect(duplicateRow(text, 0, row)).toHaveProperty("refused");
    expect(deleteRow(text, 0, row)).toHaveProperty("refused");
  }
  expect(moveRow(text, 0, 2, "down")).toHaveProperty("refused");
});
test("a separator added inside a quote keeps the quote's marks", () => {
  const source = "> | A |\n> | - |\n> | x |\n> # After";
  const r = insertRow(source, 0, 1, "below");
  if ("refused" in r) throw new Error(r.refused);
  expect(r.text).toContain("\n> \n> # After");
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}

test("a row dropped on another row's place takes it, the rows between closing up", () => {
  const four = "|A|\n|-|\n|1|\n|2|\n|3|\n|4|";
  expect(read(moveRow(four, 0, 1, 3))).toEqual([["A"], ["2"], ["3"], ["1"], ["4"]]);
  expect(read(moveRow(four, 0, 4, 2))).toEqual([["A"], ["1"], ["4"], ["2"], ["3"]]);
  expect(read(moveRow(four, 0, 2, 4))).toEqual([["A"], ["1"], ["3"], ["4"], ["2"]]);
  expect(moveRow(four, 0, 2, 2)).toEqual({ refused: "The row is already there" });
  expect(moveRow(four, 0, 0, 2)).toEqual({ refused: "The header row cannot move" });
  for (const to of [0, 5, 1.5, NaN]) expect(moveRow(four, 0, 1, to)).toHaveProperty("refused");
});
