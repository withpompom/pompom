import { expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { cellWidth, tidyTable } from "./tidy.ts";
import { tableAt, useBlockParser, words } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);

test("source widths count graphemes, wide characters and emoji", () => {
  expect(cellWidth("e\u0301中🐹👨‍👩‍👧‍👦")).toBe(7);
  expect(cellWidth("·ΩＡ©️1️⃣🇮🇪")).toBe(10);
  expect(cellWidth("\u0301\u200d\ufe0f")).toBe(0);
});
test("tidy aligns columns and is idempotent", () => {
  const r = tidyTable("|a|中|\n|-|:-:|\n|bb|x|", 0);
  expect(r).toHaveProperty("text", "| a   |  中   |\n| --- | :---: |\n| bb  |   x   |");
  if ("text" in r) expect(tidyTable(r.text, 0)).toEqual({ text: r.text, changes: [] });
});

test("tabs anywhere in the table prevent tidying", () => {
  for (const source of ["|a\tb|z|\n|-|-|\n|x|y|", "|a|b|\n|-|-|\n|x|y|\textra|", ">\t|a|\n> |-|"]) {
    expect(tidyTable(source, 0)).toEqual({ text: source, changes: [] });
  }
});
test("overflow spaces are never padded or removed", () => {
  const source = "|a|b|\n|-|-|\n|x|y|   overflow |end  |";
  const r = tidyTable(source, 0);
  if ("refused" in r) throw new Error(r.refused);
  expect(r.text).toContain("|   overflow |end  |");
});
test("only spaces beside pipes change, preserving the row's edges and prefixes", () => {
  const source = "  A | B   \n  -- | --   \n  x\\|y  | z   ";
  const r = tidyTable(source, 0);
  if ("refused" in r) throw new Error(r.refused);
  expect(r.text.split("\n").every((line) => line.startsWith("  ") && line.endsWith("   "))).toBe(
    true,
  );
  expect(r.text).not.toMatch(/^\s*\|/);
  expect(words(r.text, present(present(tableAt(r.text, 0)).body[0]))).toEqual(["x\\|y", "z"]);
});
test("over 200 columns uses one space each side, at 200 it still pads", () => {
  const input = (size: number) => `|${"x".repeat(size)}|B|\n|:-:|-:|\n|z|q|`;
  const at = tidyTable(input(189), 0);
  if ("refused" in at) throw new Error(at.refused);
  expect(present(at.text.split("\n")[2]).length).toBe(200);
  const over = tidyTable(input(190), 0);
  if ("refused" in over) throw new Error(over.refused);
  expect(over.text.split("\n")[1]).toBe("| :---: | ---: |");
  expect(over.text.split("\n")[2]).toBe("| z | q |");
  expect(tidyTable(over.text, 0)).toEqual({ text: over.text, changes: [] });
});
test("unescaped pipe positions line up for Chinese, combining text and emoji", () => {
  const source = "|a|b|c|\n|:-|:-:|-:|\n|中|🐹|e\u0301|\n|x|👩🏽‍💻|長長|";
  const r = tidyTable(source, 0);
  if ("refused" in r) throw new Error(r.refused);
  const positions = r.text
    .split("\n")
    .map((line) => [...line.matchAll(/\|/g)].map((m) => cellWidth(line.slice(0, m.index))));
  expect(positions.every((p) => JSON.stringify(p) === JSON.stringify(positions[0]))).toBe(true);
});
test.each([
  ["©", 1],
  ["©️", 2],
  ["☀", 1],
  ["☀️", 2],
  ["\ufe0f", 0],
  ["\u{e0100}", 0],
  ["👩🏽‍💻", 2],
  ["🇨🇳", 2],
  ["·", 1],
  ["界", 2],
  ["Ａ", 2],
  ["a\u0301", 1],
  ["\u{20000}", 2],
] as const)("width of %j is %i", (s, n) => expect(cellWidth(s)).toBe(n));

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}
