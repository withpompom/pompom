import { describe, expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { cellValue } from "./cells.ts";
import { convertLines, makeTable, tableFromLines } from "./make.ts";
import { tableAt, useBlockParser, words } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);

test("make a three-column table with a selected first header cell", () => {
  expect(makeTable("", 0)).toHaveProperty("selection", { anchor: 2 });
});
test("quoted tabular text is read as literal cells", () => {
  expect(tableFromLines('A,B\n"x,y","two\nlines"')).toHaveProperty("text");
});

function values(source: string) {
  const r = tableFromLines(source);
  if ("refused" in r) throw new Error(r.refused);
  const table = present(tableAt(r.text, 0));
  let applied = source;
  for (const c of [...r.changes].reverse())
    applied = applied.slice(0, c.from) + c.insert + applied.slice(c.to);
  expect(applied).toBe(r.text);
  return [table.header, ...table.body].map((row) => words(r.text, row).map((w) => cellValue(w)));
}
test.each([
  [
    'A,B\n"x,y","two\nlines"',
    [
      ["A", "B"],
      ["x,y", "two\nlines"],
    ],
  ],
  [
    'A\tB\n"x\ty"\t"say ""hello"""',
    [
      ["A", "B"],
      ["x\ty", 'say "hello"'],
    ],
  ],
  [
    'A,B\r\n"x\r\ny",z\r\n',
    [
      ["A", "B"],
      ["x\r\ny", "z"],
    ],
  ],
  [
    ",B\n,",
    [
      ["", "B"],
      ["", ""],
    ],
  ],
  ["A,B", [["A", "B"]]],
  [
    "A\tB\n  padded  \t#secret",
    [
      ["A", "B"],
      ["  padded  ", "#secret"],
    ],
  ],
  [
    'A,B\n"tab\there",other',
    [
      ["A", "B"],
      ["tab\there", "other"],
    ],
  ],
  [
    "A\tB\ncomma,here\tother",
    [
      ["A", "B"],
      ["comma,here", "other"],
    ],
  ],
])("reads quoted fields: %j", (source, expected) =>
  expect(values(source as string)).toEqual(expected),
);
test.each([
  "plain text",
  "one\ntwo",
  "A,B\nx",
  "A\tB\nx\ty\tz",
  'A,B\n"open,x',
  'A,B\n"closed"x,y',
  'A,B\nun"quoted,y',
  "A,B\n\n",
])("refuses malformed or non-tabular input: %j", (source) => {
  expect(tableFromLines(source)).toHaveProperty("refused");
});
test.each(["\nAfter", "\r\nAfter", "Before\n\nAfter", "> \n> After", "- item\n  \n  After"])(
  "make preserves neighbours: %j",
  (source) => {
    const first = source.startsWith("Before") ? 7 : source.startsWith("- item") ? 7 : 0;
    const r = makeTable(source, first);
    if ("refused" in r) throw new Error(r.refused);
    expect(r.text.startsWith(source.slice(0, first))).toBe(true);
    expect(r.text.endsWith(source.slice(source.indexOf("\n", first)))).toBe(true);
    const t = present(tableAt(r.text, first));
    expect(t.columns).toBe(3);
    expect(t.body.length).toBe(1);
    expect(r.selection?.anchor).toBe(present(t.header.cells[0]).textFrom);
    if (source.includes("\r\n")) expect(r.text.replaceAll("\r\n", "")).not.toContain("\n");
  },
);
test("make refuses occupied lines, non-line offsets and a line that would join another table", () => {
  expect(makeTable("occupied", 0)).toHaveProperty("refused");
  expect(makeTable("abc", 1)).toHaveProperty("refused");
  expect(makeTable("| A |\n| - |\n\nAfter", 12)).toHaveProperty("refused");
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}

describe("convertLines: pasted lines of cells become a table", () => {
  const run = (text: string, first: number, last: number) => {
    const r = convertLines(text, first, last);
    if ("refused" in r) return r;
    return { text: r.text, anchor: r.selection?.anchor };
  };
  test("tab-separated lines between paragraphs: cells literal, the header's first cell for the cursor; lines inside a paragraph are refused", () => {
    const text = "Above.\n\nName\tNote\n**x**\t#tag\n\nBelow.\n";
    const r = run(text, 3, 4);
    if ("refused" in r) throw new Error(r.refused);
    expect(r.text.startsWith("Above.\n\n| Name")).toBe(true);
    expect(r.text.endsWith("|\n\nBelow.\n")).toBe(true);
    const at = r.text.indexOf("| Name");
    const t = present(tableAt(r.text, at));
    expect([t.header, ...t.body].map((row) => words(r.text, row).map((w) => cellValue(w)))).toEqual(
      [
        ["Name", "Note"],
        ["**x**", "#tag"],
      ],
    );
    expect(r.anchor).toBe(at + 2);
    // Inside a paragraph the words around would read differently: the editor pastes with blank
    // lines around for this reason.
    expect(convertLines("Above.\nName\tNote\nx\ty\nBelow.\n", 2, 3)).toHaveProperty("refused");
    // A heading below is not taken in: the table goes before a blank line.
    const h = run("a\tb\nc\td\n# Next\n", 1, 2);
    if ("refused" in h) throw new Error(h.refused);
    expect(h.text).toMatch(/\|\n\n# Next\n$/);
  });
  test("on lines of their own nothing is added; CRLF kept", () => {
    const r = run("\r\na\tb\r\nc\td\r\n\r\nEnd", 2, 3);
    if ("refused" in r) throw new Error(r.refused);
    expect(r.text).toMatch(/^\r\n\| a +\| b +\|\r\n\| -+ \| -+ \|\r\n\| c +\| d +\|\r\n\r\nEnd$/);
  });
  test("refused: uneven lines, plain words, a quote, an empty line inside, a range past the end", () => {
    expect(convertLines("a\tb\nc", 1, 2)).toHaveProperty("refused");
    expect(convertLines("just words\nmore", 1, 2)).toHaveProperty("refused");
    expect(convertLines("> a\tb\n> c\td", 1, 2)).toHaveProperty("refused");
    expect(convertLines("a\tb\n\nc\td", 1, 3)).toHaveProperty("refused");
    expect(convertLines("a\tb", 1, 2)).toHaveProperty("refused");
  });
});
