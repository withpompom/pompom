import { expect, test } from "vitest";
import { columnKinds, type TableCells } from "./kinds.ts";
import { placeFor, rowsInOrder, sortedRows, tableOrder } from "./order.ts";

const table = (values: string[]): TableCells => ({
  header: ["Value"],
  body: values.map((v) => [v]),
});
test.each([
  [["1", "2", "3", ""], "asc"],
  [["3", "2", "1", ""], "desc"],
  [["1", "1", "1"], "asc"],
  [["阿", "北京", "张"], "asc"],
] as const)("reads order %j", (values, direction) => {
  const t = table([...values]);
  expect(tableOrder(t, columnKinds(t))).toEqual({ column: 0, direction });
});
test("no order for two rows or empties before values", () => {
  for (const values of [
    ["1", "2"],
    ["1", "", "2"],
    ["3", "1", "2"],
  ]) {
    const t = table(values);
    expect(tableOrder(t, columnKinds(t))).toBeNull();
  }
});
test("dates from the left, then numbers, then first column", () => {
  const t = {
    header: ["Name", "N", "Date", "Date 2"],
    body: [
      ["A", "1", "2026-01-01", "2026-02-01"],
      ["B", "2", "2026-01-02", "2026-02-02"],
      ["C", "3", "2026-01-03", "2026-02-03"],
    ],
  };
  expect(tableOrder(t, columnKinds(t))?.column).toBe(2);
  present(t.body[1])[2] = "2026-01-04";
  expect(tableOrder(t, columnKinds(t))?.column).toBe(3);
  present(t.body[1])[3] = "2026-02-04";
  expect(tableOrder(t, columnKinds(t))?.column).toBe(1);
});
test("place new values after ties, odd values after typed values, empties at the bottom", () => {
  const t = table(["1", "2", "2", "4", "odd", ""]);
  const kinds = columnKinds(t);
  expect(tableOrder(t, kinds)).toEqual({ column: 0, direction: "asc" });
  expect(placeFor(t, kinds, ["2"])).toBe(3);
  expect(placeFor(t, kinds, ["another odd"])).toBe(5);
  expect(placeFor(t, kinds, [""])).toBe(6);
  expect(sortedRows(t, kinds, 0, "desc")).toEqual([3, 1, 2, 0, 4, 5]);
  const falling = table(["4", "2", "1"]);
  expect(placeFor(falling, columnKinds(falling), ["3"])).toBe(1);
  const unsorted = table(["3", "1", "2"]);
  expect(placeFor(unsorted, columnKinds(unsorted), ["0"])).toBe(3);
});

test("several odd cells keep file order in both directions", () => {
  const t = table(["1", "2", "3", "4", "5", "6", "7", "8", "z odd", "a odd", ""]);
  const kinds = columnKinds(t);
  expect(kinds[0]?.kind).toBe("number");
  expect(sortedRows(t, kinds, 0, "desc")).toEqual([7, 6, 5, 4, 3, 2, 1, 0, 8, 9, 10]);
  expect(placeFor(t, kinds, ["b odd"])).toBe(10);
  const interrupted = table(["1", "2", "odd", "3", "4"]);
  expect(tableOrder(interrupted, columnKinds(interrupted))).toBeNull();
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}

test("an empty first column orders nothing, and a money column can be the order (Claude review)", () => {
  const empty: TableCells = {
    header: ["Name", "Note"],
    body: [
      ["", "x"],
      ["", "y"],
      ["", "z"],
    ],
  };
  expect(tableOrder(empty, columnKinds(empty))).toBeNull();
  const priced: TableCells = {
    header: ["Name", "Price"],
    body: [
      ["b", "€1.00"],
      ["a", "€2.50"],
      ["c", "€10.00"],
    ],
  };
  expect(tableOrder(priced, columnKinds(priced))).toEqual({ column: 1, direction: "asc" });
});

test("Codex review: under three filled cells, sorting, the order and a new row's place agree", () => {
  const t = table(["1.25", "1.5", ""]);
  const kinds = columnKinds(t);
  expect(sortedRows(t, kinds, 0, "asc")).toEqual([0, 1, 2]);
  expect(tableOrder(t, kinds)).toEqual({ column: 0, direction: "asc" });
  expect(placeFor(t, kinds, ["1.3"])).toBe(1);
});

test("rows drawn in a view's order: in order by the same keys as sorting, ties either way, odd and empty cells last", () => {
  const t = table(["10", "9", "", "x", "9"]);
  const kinds = columnKinds(t);
  const sorted = sortedRows(t, kinds, 0, "asc");
  expect(rowsInOrder(t, kinds, sorted, 0, "asc")).toBe(true);
  expect(rowsInOrder(t, kinds, sortedRows(t, kinds, 0, "desc"), 0, "desc")).toBe(true);
  // Equal values either way round.
  expect(rowsInOrder(t, kinds, [4, 1, 0, 3, 2], 0, "asc")).toBe(true);
  // 10 before 9 rising: out of order (as numbers, not as words).
  expect(rowsInOrder(t, kinds, [0, 1, 4, 3, 2], 0, "asc")).toBe(false);
  // An empty cell before a typed one.
  expect(rowsInOrder(t, kinds, [2, 1, 4, 0, 3], 0, "asc")).toBe(false);
});
