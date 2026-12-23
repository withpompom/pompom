import { expect, test } from "vitest";
import { parseTree } from "../markdown/parse.ts";
import { literalCell } from "./cells.ts";
import { columnKinds, tableCells } from "./kinds.ts";
import { sortedRows, tableOrder } from "./order.ts";
import { sortTable } from "./sort.ts";
import { tableAt, useBlockParser, words } from "./transform.ts";

// Core's own parse judges where tables end, as it does for the commands.
useBlockParser(parseTree);

test("numbers sort by value with empty cells last", () => {
  const r = sortTable("|N|\n|-|\n|1,000|\n||\n|-3|\n|20|", 0, 0, "asc");
  expect(r).toHaveProperty("text");
  if ("text" in r) expect(r.text.indexOf("-3")).toBeLessThan(r.text.indexOf("20"));
});

function order(values: string[], direction: "asc" | "desc", markdown = false): number[] {
  const source = [
    "| Key | Row |",
    "| - | - |",
    ...values.map((v, i) => `| ${markdown ? v : literalCell(v)} | ${i} |`),
  ].join("\n");
  const r = sortTable(source, 0, 0, direction);
  if ("refused" in r) throw new Error(r.refused);
  return present(tableAt(r.text, 0)).body.map((row) => +present(words(r.text, row)[1]));
}
test.each([
  [
    ["2024-02-29", "2023-12-31", "2000-02-29", ""],
    [2, 1, 0, 3],
    [0, 1, 2, 3],
  ],
  [
    ["r-10", "R-9", "r-2", "r-09", ""],
    [2, 1, 3, 0, 4],
    [0, 1, 3, 2, 4],
  ],
  [
    ["Éclair", "eclair", "apple", "Banana"],
    [2, 3, 0, 1],
    [0, 1, 3, 2],
  ],
  [
    ["上海", "北京", "广州", "", "apple"],
    [1, 2, 0, 4, 3],
    [4, 0, 2, 1, 3],
  ],
  [
    ["20", "apple", "3"],
    [2, 0, 1],
    [1, 0, 2],
  ],
  [
    ["1,00", "20", "3"],
    [0, 2, 1],
    [1, 2, 0],
  ],
  [
    ["9007199254740993", "9007199254740992", "-9007199254740993", "-9007199254740992"],
    [2, 3, 1, 0],
    [0, 1, 3, 2],
  ],
] as const)("fixed asc/desc orders: %j", (values, asc, desc) => {
  expect(order([...values], "asc")).toEqual(asc);
  expect(order([...values], "desc")).toEqual(desc);
});
test("invalid dates make the whole column textual; valid days include century leap rules", () => {
  expect(order(["2023-02-29", "2023-2-2", "2023-02-28"], "asc")).toEqual([1, 2, 0]);
  expect(order(["1900-02-29", "1900-2-2", "1900-03-01"], "asc")).toEqual([1, 0, 2]);
  expect(order(["2000-02-29", "2000-02-28", "2000-03-01"], "asc")).toEqual([1, 0, 2]);
});
test("keys use cellValue, trim spaces and read line breaks as spaces", () => {
  expect(order(["**20**", "[3](url)", "`10`", "![[picture.png]]"], "asc", true)).toEqual([
    1, 2, 0, 3,
  ]);
  expect(order(["b<br>a", "b b", " a "], "asc", true)).toEqual([2, 0, 1]);
});
test("exactly half Chinese uses English; more than half uses pinyin for the whole column", () => {
  expect(order(["张", "阿", "a", "z"], "asc")).toEqual([2, 3, 0, 1]);
  expect(order(["张", "阿", "北", "z"], "asc")).toEqual([1, 2, 0, 3]);
});
test("empty and equal keys stay stable in either direction", () => {
  for (const direction of ["asc", "desc"] as const)
    expect(order(["", "a", "A", " ", "a"], direction)).toEqual([1, 2, 4, 0, 3]);
});
test("very long numbers, fractions and signed zero compare without rounding", () => {
  expect(
    order(["0.0000000000000000002", "0.0000000000000000001", "-0", "0.00", "0"], "asc"),
  ).toEqual([2, 3, 4, 1, 0]);
  expect(order(["9".repeat(400), `1${"0".repeat(400)}`, `-${"9".repeat(400)}`], "asc")).toEqual([
    2, 0, 1,
  ]);
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}

test.each([
  ["1,000", "-3%", "20", "+20.00%", "", "  ", "0"],
  ["0.0000000000000000002", "0.0000000000000000001", "-0", "+0.00", "0%"],
])("mixed numeric forms are text by kind: %j", (...values) => {
  const cells = { header: ["Value"], body: values.map((v) => [v]) };
  expect(columnKinds(cells)[0]?.kind).toBe("text");
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  for (const direction of ["asc", "desc"] as const) {
    const expected = values
      .map((value, i) => ({ value: value.trim(), i }))
      .sort((a, b) => {
        if (!a.value || !b.value) return a.value ? -1 : b.value ? 1 : a.i - b.i;
        return (direction === "asc" ? 1 : -1) * collator.compare(a.value, b.value) || a.i - b.i;
      })
      .map((v) => v.i);
    expect(order(values, direction)).toEqual(expected);
  }
});

test.each([
  [
    "date",
    ["April 20, 2026 3:00 PM", "2026.04.18", "2026年4月19日", "2026-04-21 → 2026-04-22", "odd", ""],
    [1, 2, 0, 3, 4, 5],
  ],
  ["number", ["10,5", "2,5", "-3", "0", "odd", ""], [2, 3, 1, 0, 4, 5]],
  ["percent", ["150%", "2%", "-3%", "0%", "odd", ""], [2, 3, 1, 0, 4, 5]],
  ["money", ["€20", "€3", "$4", "EUR 10", "odd", ""], [1, 2, 3, 0, 4, 5]],
  ["tick", ["✓", "✗", "✓", "✗", "odd", ""], [1, 3, 0, 2, 4, 5]],
  ["identifier", ["EX20", "EX3", "EX4", "EX10", "odd", ""], [1, 2, 3, 0, 4, 5]],
  ["note", ["[[Zebra]]", "[[Ant]]", "[[Cat]]", "[[Bear]]", "odd", ""], [1, 3, 2, 0, 4, 5]],
  [
    "web",
    ["[Z](https://a.test)", "[A](https://b.test)", "https://c.test", "www.d.test", "odd", ""],
    [1, 2, 3, 0, 4, 5],
  ],
  ["tags", ["#z", "#a", "#c", "#b", "odd", ""], [1, 3, 2, 0, 4, 5]],
  ["choice", ["Red", "Blue", "Blue", "Green", "words that do not fit", ""], [1, 2, 3, 0, 4, 5]],
  ["text", ["z", "a", "c", "b", "d", ""], [1, 3, 2, 4, 0, 5]],
] as const)("sort and order share %s keys, in either direction", (kind, values, asc) => {
  const source = ["| Row | Value |", "| - | - |", ...values.map((v, i) => `| ${i} | ${v} |`)].join(
    "\n",
  );
  const cells = tableCells(source, present(tableAt(source, 0)));
  const kinds = columnKinds(cells);
  expect(kinds[1]?.kind).toBe(kind);
  expect(sortedRows(cells, kinds, 1, "asc")).toEqual(asc);
  for (const direction of ["asc", "desc"] as const) {
    const indices = sortedRows(cells, kinds, 1, direction);
    const result = sortTable(source, 0, 1, direction);
    if ("refused" in result) throw new Error(result.refused);
    const sorted = tableCells(result.text, present(tableAt(result.text, 0)));
    expect(sorted.body.map((row) => Number(row[0]))).toEqual(indices);
    // Every kind can be the fallback first column without re-inferring it as a different kind.
    const only = { header: ["Value"], body: indices.map((i) => [present(values[i])]) };
    const column = {
      ...present(kinds[1]),
      column: 0,
      cells: indices.map((i) => present(present(kinds[1]).cells[i])),
    };
    expect(tableOrder(only, [column])).toEqual({ column: 0, direction });
  }
});

test("two numbers sort as numbers, though a column under three filled cells draws as text (Claude review)", () => {
  expect(order(["1.25", "1.5"], "asc")).toEqual([0, 1]);
  expect(order(["1.5", "1.25"], "asc")).toEqual([1, 0]);
  expect(order(["-3", "-10"], "asc")).toEqual([1, 0]);
  expect(order(["2026-03-01", "2025-12-31"], "asc")).toEqual([1, 0]);
});
