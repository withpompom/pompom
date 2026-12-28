import { ChangeSet, Text } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { type Column, carryColumns, tableAfter } from "./tableNewRow.ts";

// A row of fields open while its table's columns change. Found by an outside read of the code
// (OpenAI, 19 December 2026): the words stood by their place, so they went in under other names.
// Two of one name, and a rename to a name already there, by Claude's review (20 December 2026).
describe("each field's words go on with their column", () => {
  /** Columns written `Name` or `Name:cells`. */
  const columns = (text: string): Column[] =>
    text.split(" ").map((c) => {
      const [name = "", cells = ""] = c.split(":");
      return { name, cells };
    });
  test.each([
    ["the same columns", "Item Type Date", "Item Type Date", [0, 1, 2]],
    ["one in the middle deleted", "Item Type Date", "Item Date", [0, 2]],
    ["the first deleted", "Item Type Date", "Type Date", [1, 2]],
    ["one added in the middle", "Item Date", "Item New Date", [0, -1, 1]],
    ["two that changed places", "Item Type Date", "Date Type Item", [2, 1, 0]],
    ["one renamed", "Item Type Date", "Item Kind Date", [0, 1, 2]],
    ["one renamed to another's name", "Item:a Type:b Date:c", "Item:a Date:b Date:c", [0, 1, 2]],
    ["two of one name, the first deleted", "A:a X:b X:c", "A:a X:c", [0, 2]],
    ["two of one name, the last deleted", "A:a X:b X:c", "A:a X:b", [0, 1]],
    ["two of one name that changed places", "A:a X:b X:c", "A:a X:c X:b", [0, 2, 1]],
    ["two of one name, a cell changed in one", "A:a X:b X:c", "A:a X:new X:c", [0, 1, 2]],
    ["a cell changed in every column", "A:a B:b", "A:x B:y", [0, 1]],
    ["the only one renamed", "A:a", "B:a", [0]],
    ["all others", "A B", "C D E", [-1, -1, -1]],
    ["another table put over it, as wide", "Item:a Type:b", "Book:c By:d", [-1, -1]],
  ])("%s", (_, was, now, from) => {
    expect(carryColumns(columns(was), columns(now))).toEqual(from);
  });
});

describe("the open row's table after a change (Claude's review, 20 December 2026)", () => {
  const A = "| A |\n| - |\n| a |\n\n";
  const B = "| B |\n| - |\n| b |\n";
  const doc = Text.of(`${A}${B}`.split("\n"));
  const after = (changes: { from: number; to?: number; insert?: Text }[], from = 0) =>
    tableAfter(doc, ChangeSet.of(changes, doc.length), from);
  const lines = (text: string) => Text.of(text.split("\n"));

  test("taken out, with the next table come up into its place: gone", () => {
    expect(after([{ from: 0, to: A.length }])).toBeNull();
  });
  test("moved below by the same change: there", () => {
    const at = after([
      { from: 0, to: A.length },
      { from: doc.length, insert: lines(`\n${A}`) },
    ]);
    expect(at).toBe(B.length + 1);
  });
  test("written again whole, as a column change does: where it was", () => {
    expect(after([{ from: 0, to: A.length - 2, insert: lines("| A | C |\n| - | - |") }])).toBe(0);
  });
  test("words before it: it goes down with them", () => {
    expect(after([{ from: 0, insert: lines("Words.\n\n") }])).toBe(8);
  });
  test("the table above it taken out: up with the rest", () => {
    expect(after([{ from: 0, to: A.length }], A.length)).toBe(0);
  });
});
