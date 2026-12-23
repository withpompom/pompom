import { describe, expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import {
  type Cell,
  cellOf,
  cellWrite,
  columnAt,
  escapePipes,
  keepCells,
  linesOf,
  readRow,
  readTable,
  rowAt,
  splitsAt,
  type Table,
} from "./reader.ts";
import { useBlockParser } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);

/** Each cell's words, as written. */
const words = (text: string, cells: Cell[]) => cells.map((c) => text.slice(c.textFrom, c.textTo));
const table = (text: string, first = 1) => readTable(linesOf(text), first) as Table;
const rowWords = (text: string, t: Table) => [
  words(text, t.header.cells),
  ...t.body.map((r) => words(text, r.cells)),
];

describe("table reader", () => {
  test("a plain table: header, alignment, body, positions in the text", () => {
    const text = "Before\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\nAfter\n";
    const t = table(text, 3);
    expect(t.columns).toBe(2);
    expect(t.firstLine).toBe(3);
    expect(t.lastLine).toBe(6);
    expect(text.slice(t.from, t.to)).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
    expect(rowWords(text, t)).toEqual([
      ["A", "B"],
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(t.header.leadingPipe && t.header.trailingPipe).toBe(true);
    // Between the pipes, spaces included.
    const c = t.body[0]?.cells[1] as Cell;
    expect(text.slice(c.from, c.to)).toBe(" 2 ");
  });

  test("no table: one line, no alignment row, a bad alignment cell, counts that differ", () => {
    expect(table("| A | B |")).toBeNull();
    expect(table("| A | B |\n| 1 | 2 |")).toBeNull();
    expect(table("| A | B |\n| --- | -x- |")).toBeNull();
    expect(table("| A | B |\n| --- |")).toBeNull();
    expect(table("A\n---")).toBeNull();
    expect(table("# A | B\n| --- | --- |")).toBeNull();
    // Core's parse reads `- | -` as a list item, and a header pipe with no pipe below as a heading.
    expect(table("A | B\n- | -")).toBeNull();
    expect(table("A |\n---")).toBeNull();
    // A one-column table needs no pipe on its header line (Codex, 13 November 2026).
    expect(table("A\n--- |\nx")?.columns).toBe(1);
  });

  test("alignment row: colons, one dash, no outer pipes", () => {
    const t = table("a | b | c | d\n:- | -: | :-: | -\nw | x | y | z");
    expect(t.align).toEqual(["left", "right", "center", null]);
    expect(t.header.leadingPipe).toBe(false);
    expect(t.header.trailingPipe).toBe(false);
    expect(rowWords("a | b | c | d\n:- | -: | :-: | -\nw | x | y | z", t)).toEqual([
      ["a", "b", "c", "d"],
      ["w", "x", "y", "z"],
    ]);
  });

  test("escapes: an odd run of backslashes keeps the pipe in the cell, an even run splits", () => {
    const text = "| A | B |\n| - | - |\n| a\\|b | c |\n| d\\\\|e |\n| f\\\\\\|g | h |";
    const t = table(text);
    expect(rowWords(text, t)).toEqual([
      ["A", "B"],
      ["a\\|b", "c"],
      ["d\\\\", "e"],
      ["f\\\\\\|g", "h"],
    ]);
    expect(splitsAt("a|", 1)).toBe(true);
    expect(splitsAt("a\\|", 2)).toBe(false);
    expect(splitsAt("a\\\\|", 3)).toBe(true);
  });

  test("pipes in code spans split cells unless escaped, as GFM reads them", () => {
    const text = "| A | B |\n| - | - |\n| `x\\|y` | z |\n| `p|q` |";
    const t = table(text);
    expect(rowWords(text, t)).toEqual([
      ["A", "B"],
      ["`x\\|y`", "z"],
      ["`p", "q`"],
    ]);
  });

  test("missing cells: a short row, and where its missing cell would be written", () => {
    const text = "| A | B | C |\n| - | - | - |\n| 1 |\n| 2 | 3 | 4 |";
    const t = table(text);
    expect(t.body[0]?.cells.length).toBe(1);
    const missing = cellOf(t, 1, 2);
    expect(missing?.missing).toBe(true);
    const row = t.body[0];
    if (!row) throw new Error("no row");
    const w = cellWrite(text.slice(row.from, row.to), row, 2, "x");
    const next = text.slice(0, w.at) + w.insert + text.slice(w.at);
    const again = table(next);
    expect(rowWords(next, again)[1]).toEqual(["1", "", "x"]);
    expect(next.slice(w.at + w.textAt, w.at + w.textAt + 1)).toBe("x");
    // Without outer pipes.
    const bare = "A | B | C\n-- | -- | --\n1";
    const tb = table(bare);
    const rb = tb.body[0];
    if (!rb) throw new Error("no row");
    const wb = cellWrite(bare.slice(rb.from, rb.to), rb, 1, "y");
    const nb = bare.slice(0, wb.at) + wb.insert + bare.slice(wb.at);
    expect(rowWords(nb, table(nb))[1]).toEqual(["1", "y"]);
  });

  test("overflow cells: past the header's count, marked, kept in the row", () => {
    const text = "| A | B |\n| - | - |\n| 1 | 2 | 3 | 4 |";
    const t = table(text);
    expect(t.body[0]?.cells.map((c) => c.overflow)).toEqual([false, false, true, true]);
    expect(words(text, t.body[0]?.cells ?? [])).toEqual(["1", "2", "3", "4"]);
  });

  test("empty cells are a point after one space, so typing gives `| x |`", () => {
    const text = "| A | B |\n| - | - |\n|  | x |\n|| y |";
    const t = table(text);
    const a = t.body[0]?.cells[0] as Cell;
    expect(a.textFrom).toBe(a.textTo);
    expect(a.textFrom).toBe(a.from + 1);
    const b = t.body[1]?.cells[0] as Cell;
    expect(b.textFrom).toBe(b.from);
    expect(b.from).toBe(b.to);
  });

  test("Chinese, emoji and mixed text: positions in UTF-16 units, as the editor counts them", () => {
    const text =
      "| 名称 | 说明 |\n| --- | --- |\n| 护照 | 续签 2026年4月18日 |\n| 🐹 Pompom | a\\|中 |";
    const t = table(text);
    expect(rowWords(text, t)).toEqual([
      ["名称", "说明"],
      ["护照", "续签 2026年4月18日"],
      ["🐹 Pompom", "a\\|中"],
    ]);
  });

  test("the table ends at a blank line, a heading, a list, a fence, a quote or a block id", () => {
    for (const after of [
      "",
      "# Heading",
      "- item",
      "1. item",
      "```",
      "> quote",
      "^block-1",
      "---",
    ]) {
      const text = `| A |\n| - |\n| 1 |\n${after}\n| 2 |`;
      const t = table(text);
      expect(t.lastLine, JSON.stringify(after)).toBe(3);
    }
    // A line without pipes straight after a table is another row (GFM).
    const t = table("| A |\n| - |\n| 1 |\nplain words");
    expect(t.lastLine).toBe(4);
  });

  test("prefixes: a table in a quote keeps its depth, and a line of another depth ends it", () => {
    const text = "> | A | B |\n> | - | - |\n> | 1 | 2 |\n| 3 | 4 |";
    const t = table(text);
    expect(t.depth).toBe(1);
    expect(t.lastLine).toBe(3);
    expect(rowWords(text, t)).toEqual([
      ["A", "B"],
      ["1", "2"],
    ]);
    expect(t.header.contentFrom).toBe(2);
  });

  test("rowAt and columnAt find the cell holding a position; the alignment row is none", () => {
    const text = "| A | B |\n| - | - |\n| 1 | 2 |";
    const t = table(text);
    const pos = text.indexOf("2");
    expect(rowAt(t, pos)).toBe(1);
    expect(columnAt(t.body[0] as never, pos)).toBe(1);
    expect(rowAt(t, text.indexOf("-"))).toBe(-1);
  });

  test("readRow on a lone pipe or an empty line has no cells", () => {
    expect(readRow("|", 0).cells).toEqual([]);
    expect(readRow("   ", 0).cells).toEqual([]);
    expect(readRow("||", 0).cells.length).toBe(1);
  });

  test("escapePipes adds one backslash before each pipe that would split", () => {
    expect(escapePipes("a|b")).toBe("a\\|b");
    expect(escapePipes("a\\|b")).toBe("a\\|b");
    expect(escapePipes("a\\\\|b")).toBe("a\\\\\\|b");
  });

  test("a 1,000-row table is read in a few milliseconds", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => `| r-${i} | ${i} |`);
    const text = `| Name | N |\n| --- | --: |\n${rows.join("\n")}\n`;
    const t0 = performance.now();
    const t = table(text);
    const ms = performance.now() - t0;
    expect(t.body.length).toBe(1000);
    expect(ms).toBeLessThan(50);
  });
});

describe("keepCells: an emptied edge cell in a row without outer pipes", () => {
  const words = (t: string) => readRow(t, 0).cells.map((c) => t.slice(c.textFrom, c.textTo));
  const run = (t: string, edits: { from: number; to: number; insert: string }[]) => {
    const k = keepCells(t, 0, edits);
    if (!k) return null;
    let out = t;
    for (const e of [...k.edits].sort((a, b) => b.from - a.from))
      out = out.slice(0, e.from) + e.insert + out.slice(e.to);
    return { out, shift: k.shift };
  };
  test("the row gets its outer pipes, its cells kept (fails without: ' | bar' is one cell)", () => {
    expect(run("foo | bar", [{ from: 0, to: 3, insert: "" }])).toEqual({
      out: "|  | bar |",
      shift: 2,
    });
    expect(words("|  | bar |")).toEqual(["", "bar"]);
    expect(run("foo | bar", [{ from: 6, to: 9, insert: "" }])?.out).toBe("| foo |  |");
    expect(run("> foo | bar|", [{ from: 2, to: 5, insert: "" }])?.out).toBe("> |  | bar|");
  });
  test("an edit that keeps the cells is left as it is; one that cannot be kept is refused", () => {
    expect(run("foo | bar", [{ from: 0, to: 3, insert: "x" }])).toEqual({
      out: "x | bar",
      shift: 0,
    });
    expect(run("| a | b |", [{ from: 2, to: 3, insert: "" }])).toEqual({
      out: "|  | b |",
      shift: 0,
    });
    expect(keepCells("a | b", 0, [{ from: 1, to: 1, insert: " | c" }])).toBeNull();
  });
});
