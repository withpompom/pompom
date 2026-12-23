import { expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { alignColumn, deleteColumn, insertColumn, moveColumn } from "./columns.ts";
import { tableAt, useBlockParser, words } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);

const text = "|A|B|\n|:-|-:|\n|x|y|extra|";
test("column operations return a note", () => {
  for (const r of [
    insertColumn(text, 0, 0, "left"),
    moveColumn(text, 0, 0, "right"),
    deleteColumn(text, 0, 0),
    alignColumn(text, 0, 0, "centre"),
  ])
    expect(r).toHaveProperty("text");
});

const inspect = (r: ReturnType<typeof insertColumn>) => {
  if ("refused" in r) throw new Error(r.refused);
  const t = present(tableAt(r.text, 0));
  return {
    align: t.align,
    rows: [t.header, ...t.body].map((row) => words(r.text, row)),
    text: r.text,
  };
};
test("alignment moves with the column and overflow stays after real cells", () => {
  const r = inspect(moveColumn(text, 0, 0, "right"));
  expect(r.align).toEqual(["right", "left"]);
  expect(r.rows).toEqual([
    ["B", "A"],
    ["y", "x", "extra"],
  ]);
  expect(inspect(insertColumn(text, 0, 1, "right")).align).toEqual(["left", "right", null]);
  expect(inspect(deleteColumn(text, 0, 0)).align).toEqual(["right"]);
  expect(inspect(deleteColumn(text, 0, 0)).rows).toEqual([["B"], ["y", "extra"]]);
});
test("missing real cells are filled before editing, never from overflow", () => {
  const s = "| A | B | C |\n| - | - | - |\n| x |\n| a | b | c |  extra   | tail  |";
  const r = inspect(moveColumn(s, 0, 0, "right"));
  expect(r.rows[1]).toEqual(["", "x", ""]);
  expect(r.text).toContain("|  extra   | tail  |");
  expect(inspect(insertColumn(s, 0, 2, "right")).rows[2]).toEqual([
    "a",
    "b",
    "c",
    "",
    "extra",
    "tail",
  ]);
});
test.each(["left", "centre", "right"] as const)("align %s changes colons", (align) => {
  expect(inspect(alignColumn(text, 0, 0, align)).align[0]).toBe(
    align === "centre" ? "center" : align,
  );
});
test("invalid targets, edge moves and deleting the last column refuse", () => {
  for (const col of [-1, 2, 99, NaN, Infinity, 0.5]) {
    expect(insertColumn(text, 0, col, "right")).toHaveProperty("refused");
    expect(moveColumn(text, 0, col, "left")).toHaveProperty("refused");
    expect(deleteColumn(text, 0, col)).toHaveProperty("refused");
    expect(alignColumn(text, 0, col, "left")).toHaveProperty("refused");
  }
  expect(deleteColumn("| A |\n| - |", 0, 0)).toEqual({
    refused: "The last column cannot be deleted",
  });
  expect(moveColumn(text, 0, 0, "left")).toEqual({ refused: "Already the first column" });
  expect(moveColumn(text, 0, 1, "right")).toEqual({ refused: "Already the last column" });
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}
test("an overflow cell ending in a backslash keeps its bytes without an outer pipe", () => {
  const source = "A | B\n-- | --\nx | y | extra\\";
  for (const r of [
    insertColumn(source, 0, 0, "left"),
    moveColumn(source, 0, 0, "right"),
    deleteColumn(source, 0, 0),
    alignColumn(source, 0, 0, "right"),
  ]) {
    const result = inspect(r);
    expect(result.rows[1]?.at(-1)).toBe("extra\\");
    expect(result.text.endsWith("| extra\\")).toBe(true);
  }
});

test("a column dropped on another column's place takes it, with its alignment, overflow kept after", () => {
  const three = "|A|B|C|\n|:-|:-:|-:|\n|a|b|c|over|";
  const r = inspect(moveColumn(three, 0, 0, 2));
  expect(r.align).toEqual(["center", "right", "left"]);
  expect(r.rows).toEqual([
    ["B", "C", "A"],
    ["b", "c", "a", "over"],
  ]);
  expect(inspect(moveColumn(three, 0, 2, 0)).rows[0]).toEqual(["C", "A", "B"]);
  expect(moveColumn(three, 0, 1, 1)).toEqual({ refused: "The column is already there" });
  for (const to of [-1, 3, 0.5]) expect(moveColumn(three, 0, 0, to)).toHaveProperty("refused");
});
