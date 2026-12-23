import { describe, expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { alignColumn, deleteColumn, insertColumn, moveColumn } from "./columns.ts";
import { makeTable } from "./make.ts";
import { deleteRow, duplicateRow, insertRow, moveRow } from "./rows.ts";
import { sortTable } from "./sort.ts";
import { tidyTable } from "./tidy.ts";
import {
  outsideChanged,
  replaceTable,
  type TableResult,
  tableAt,
  useBlockParser,
  words,
} from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);
export function success(original: string, result: TableResult): string {
  if ("refused" in result) throw new Error(result.refused);
  let applied = original;
  for (const c of [...result.changes].reverse())
    applied = applied.slice(0, c.from) + c.insert + applied.slice(c.to);
  expect(applied).toBe(result.text);
  return result.text;
}
const base =
  "| 名称 | Number |\n| :- | -: |\n| `a\\|b` | 2 | extra  |尾|\n| e\u0301🐹 | 1 |\n| 短 |";
const corpus = [
  ["plain", base, 0],
  ["aligned", "|L|C|R|N|\n|:-|:-:|-:|-|\n|中|🐹|e\u0301|x|\n|a|b|c|d|", 0],
  ["header only", "| A | B |\n| - | - |", 0],
  ["no outer pipes", "A | B\n-- | --\na | b\nonly words", 0],
  [
    "backslash runs",
    String.raw`| A | B |
| - | - |
| a\|b | c |
| d\\|e |
| f\\\|g | h |`,
    0,
  ],
  ["tabs", base.replace("2", "a\tb"), 0],
  [
    "quote",
    base
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n"),
    0,
  ],
  [
    "callout",
    "> [!note]\n" +
      base
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n"),
    10,
  ],
  [
    "list",
    "- item\n" +
      base
        .split("\n")
        .map((l) => `  ${l}`)
        .join("\n"),
    7,
  ],
  ["CRLF", `${base.replaceAll("\n", "\r\n")}\r\n\r\nAfter\r\n`, 0],
  ["properties", `---\ntitle: Table\n---\n\n${base}\n\nAfter`, 22],
  ["interrupting paragraph", `Before\n${base}\n# After`, 7],
  ["pipe-free line", `${base}\nplain words`, 0],
  ["block id", `${base}\n^table-id\n\nAfter`, 0],
  ["next table", `${base}\n\n| Other |\n| - |\n| stay |`, 0],
  [
    "large",
    [
      `|${Array.from({ length: 12 }, (_, i) => ` H${i} |`).join("")}`,
      `|${" --- |".repeat(12)}`,
      ...Array.from(
        { length: 400 },
        (_, r) => `|${Array.from({ length: 12 }, (_, c) => ` ${400 - r}-${c} |`).join("")}`,
      ),
    ].join("\n"),
    0,
  ],
] as const;
const operations = {
  tidy: (s: string, f: number) => tidyTable(s, f),
  insertAbove: (s: string, f: number) => insertRow(s, f, 1, "above"),
  insertBelow: (s: string, f: number) => insertRow(s, f, 0, "below"),
  moveUp: (s: string, f: number) => moveRow(s, f, 2, "up"),
  moveDown: (s: string, f: number) => moveRow(s, f, 1, "down"),
  moveTop: (s: string, f: number) => moveRow(s, f, 2, "top"),
  moveBottom: (s: string, f: number) => moveRow(s, f, 1, "bottom"),
  duplicate: (s: string, f: number) => duplicateRow(s, f, 1),
  deleteRow: (s: string, f: number) => deleteRow(s, f, 1),
  insertLeft: (s: string, f: number) => insertColumn(s, f, 0, "left"),
  insertRight: (s: string, f: number) => insertColumn(s, f, 0, "right"),
  moveLeft: (s: string, f: number) => moveColumn(s, f, 1, "left"),
  moveRight: (s: string, f: number) => moveColumn(s, f, 0, "right"),
  deleteColumn: (s: string, f: number) => deleteColumn(s, f, 0),
  align: (s: string, f: number) => alignColumn(s, f, 0, "centre"),
  asc: (s: string, f: number) => sortTable(s, f, 0, "asc"),
  desc: (s: string, f: number) => sortTable(s, f, 0, "desc"),
};
describe.each(corpus)("invariants: %s", (_name, original, first) => {
  test.each(Object.entries(operations))(
    "%s preserves outside bytes, cells and change ranges",
    (name, op) => {
      const before = tableAt(original, first);
      expect(before).not.toBeNull();
      if (!before) return;
      const r = op(original, first);
      if (
        before.body.length === 0 &&
        [
          "insertAbove",
          "moveUp",
          "moveDown",
          "moveTop",
          "moveBottom",
          "duplicate",
          "deleteRow",
        ].includes(name)
      ) {
        expect(r).toHaveProperty("refused");
        return;
      }
      const afterText = success(original, r);
      const after = present(tableAt(afterText, first));
      expect(after).not.toBeNull();
      expect(afterText.slice(0, first)).toBe(original.slice(0, first));
      const tail = original.slice(before.to);
      expect(afterText.endsWith(tail)).toBe(true);
      const beforeRows = [before.header, ...before.body].map((row) => words(original, row));
      const real = beforeRows.map((row) =>
        Array.from({ length: before.columns }, (_, c) => row[c] ?? ""),
      );
      const extras = beforeRows.map((row) => row.slice(before.columns));
      const want = real.map((row) => [...row]);
      const expectedExtras = extras.map((row) => [...row]);
      if (name === "insertAbove" || name === "insertBelow") {
        want.splice(1, 0, Array(before.columns).fill(""));
        expectedExtras.splice(1, 0, []);
      }
      if (["moveUp", "moveDown", "moveTop", "moveBottom"].includes(name)) {
        const from = name === "moveUp" || name === "moveTop" ? 2 : 1;
        const to = name === "moveBottom" ? want.length - 1 : name === "moveDown" ? 2 : 1;
        want.splice(to, 0, present(want.splice(from, 1)[0]));
        expectedExtras.splice(to, 0, present(expectedExtras.splice(from, 1)[0]));
      }
      if (name === "duplicate") {
        want.splice(2, 0, [...present(want[1])]);
        expectedExtras.splice(2, 0, [...present(expectedExtras[1])]);
      }
      if (name === "deleteRow") {
        want.splice(1, 1);
        expectedExtras.splice(1, 1);
      }
      if (name === "insertLeft" || name === "insertRight")
        want.forEach((row) => {
          row.splice(name === "insertLeft" ? 0 : 1, 0, "");
        });
      if (name === "moveLeft" || name === "moveRight")
        want.forEach((row) => {
          [row[0], row[1]] = [present(row[1]), present(row[0])];
        });
      if (name === "deleteColumn")
        want.forEach((row) => {
          row.splice(0, 1);
        });
      const actualRows = [after.header, ...after.body].map((row) => words(afterText, row));
      const actualReal = actualRows.map((row) =>
        Array.from({ length: after.columns }, (_, c) => row[c] ?? ""),
      );
      if (name === "asc" || name === "desc") {
        expect(actualRows[0]).toEqual(beforeRows[0]);
        expect(actualRows.slice(1).map(JSON.stringify).sort()).toEqual(
          beforeRows.slice(1).map(JSON.stringify).sort(),
        );
      } else {
        expect(actualReal).toEqual(want);
        expect(actualRows.map((row) => row.slice(after.columns))).toEqual(expectedExtras);
      }
      if (original.includes("\r\n")) expect(afterText.replaceAll("\r\n", "")).not.toContain("\n");
      const tidied = tidyTable(afterText, first);
      expect(success(afterText, tidied)).toBe(afterText);
    },
  );
});
test("invalid offsets and absent tables refuse without throwing", () => {
  for (const op of Object.values(operations))
    for (const first of [-1, 1, 999, NaN, Infinity, 0.5])
      expect(op(base, first)).toHaveProperty("refused");
  for (const op of Object.values(operations))
    expect(op("not a table", 0)).toHaveProperty("refused");
});
test("re-reading refuses a replacement which swallows or loses a neighbour", () => {
  const source = "| A |\n| - |\n| x |\n\nAfter";
  const t = present(tableAt(source, 0));
  expect(replaceTable(source, t, "| A |\n| - |\n\n| lost |", true)).toEqual(outsideChanged);
  const quote = "> | A |\n> | - |\n> | x |\nplain words";
  expect(replaceTable(quote, present(tableAt(quote, 0)), "| A |\n| - |\n| x |")).toEqual(
    outsideChanged,
  );
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}

// Codex review, 13 November 2026: core's parse says where a table ends.
describe("a table ends where core's parse ends it", () => {
  const changedText = (r: ReturnType<typeof deleteColumn>) => {
    if ("refused" in r) throw new Error(r.refused);
    return r.text;
  };
  test("HTML just below is not a row: deleting a column keeps it", () => {
    const text = "| A | B |\n| - | - |\n| x | y |\n<div>Keep me</div>\n";
    expect(tableAt(text, 0)?.body).toHaveLength(1);
    expect(changedText(deleteColumn(text, 0, 1))).toContain("<div>Keep me</div>");
  });
  test("lazy words after a table in a list item are not a row", () => {
    const text = "- item\n\n  | A | B |\n  | - | - |\n  | x | y |\nOutside words\n";
    const first = text.indexOf("  |");
    expect(changedText(deleteColumn(text, first, 1))).toContain("Outside words");
  });
  test("table-shaped lines in a fence are not a table", () => {
    const text = "```\n| A | B |\n| - | - |\n| x | y |\n```\n";
    expect(tableAt(text, 4)).toBeNull();
    expect(deleteColumn(text, 4, 1)).toHaveProperty("refused");
  });
  test("a one-column table without a pipe on its header line is one", () => {
    const text = "A\n--- |\nx\n";
    expect(tableAt(text, 0)?.columns).toBe(1);
    expect(tidyTable(text, 0)).not.toHaveProperty("refused");
  });
});

test("making a table under a list item keeps it out of the item (Codex, 13 November 2026)", () => {
  const r = makeTable("- item\n\nAfter", 7);
  if ("refused" in r) throw new Error(r.refused);
  expect(r.text.startsWith("- item\n\n|")).toBe(true);
  expect(r.text.endsWith("|\n\nAfter")).toBe(true);
  const at = r.text.indexOf("|");
  expect(tableAt(r.text, at)?.columns).toBe(3);
});

test("making a table refuses when the words outside would read differently", () => {
  // The blank line ends the item; the indented words after it are the item's own paragraph.
  // A table at the margin there would end the list, and those words would leave the item.
  expect(makeTable("- item\n\n  more", 7)).toHaveProperty("refused");
});

test("sorting reads reference links, images and footnotes as the note does (Codex, 13 November 2026)", () => {
  const text =
    "| Name |\n| --- |\n| [Zulu][z] |\n| Alpha |\n| ![pic][p]Mike |\n| Bravo[^1] |\n\n[z]: https://example.com\n[p]: a.png\n[^1]: A note.\n";
  const r = sortTable(text, 0, 0, "asc");
  if ("refused" in r) throw new Error(r.refused);
  const names = r.text
    .split("\n")
    .slice(2, 6)
    .map((l) => l.replace(/[| ]/g, ""));
  expect(names).toEqual(["Alpha", "Bravo[^1]", "![pic][p]Mike", "[Zulu][z]"]);
});

test("a table in a list item indented four spaces is tidied and changed in place (Codex recheck, 13 November 2026)", () => {
  const text = "10. item\n\n    |A|\n    |-|\n    |x|\n";
  const first = text.indexOf("    |A|");
  const tidied = tidyTable(text, first);
  if ("refused" in tidied) throw new Error(tidied.refused);
  expect(tidied.text).toBe("10. item\n\n    | A   |\n    | --- |\n    | x   |\n");
  const added = insertRow(text, first, 1, "below");
  if ("refused" in added) throw new Error(added.refused);
  expect(tableAt(added.text, first)?.body).toHaveLength(2);
});

test("sorting reads a reference whose label has an escaped bracket (Codex recheck, 13 November 2026)", () => {
  const text = "| Name |\n| --- |\n| [Zulu][z\\]] |\n| Alpha |\n\n[z\\]]: https://example.com\n";
  const r = sortTable(text, 0, 0, "asc");
  if ("refused" in r) throw new Error(r.refused);
  expect(r.text.indexOf("Alpha")).toBeLessThan(r.text.indexOf("Zulu"));
});
