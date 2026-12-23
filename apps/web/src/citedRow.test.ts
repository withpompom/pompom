import { describe, expect, it } from "vitest";
import { sourceAt } from "./AskView.tsx";
import {
  cellToEdit,
  lineHash,
  parseRow,
  rowIndex,
  rowInText,
  rowLineNow,
  rowParam,
} from "./citedRow.ts";
import { dayHref, noteHref, parseRoute, peekHref } from "./route.ts";

describe("a cited table row in an address (docs/ask-tables-plan.md, step 3)", () => {
  it("goes there and back with its cells", () => {
    const row = {
      table: 12,
      line: 15,
      cells: [
        { column: 1, text: "Pet insurance" },
        { column: 3, text: "a; b: 50%" },
      ],
    };
    expect(rowParam(row)).toBe("12-15;1:Pet%20insurance;3:a%3B%20b%3A%2050%25");
    expect(parseRow(rowParam(row))).toEqual(row);
    expect(parseRow("12-15")).toEqual({ table: 12, line: 15, cells: [] });
    // The header is row 0, the delimiter line has none: the first body row is 1.
    expect(rowIndex({ table: 12, line: 14, cells: [] })).toBe(1);
    expect(rowIndex(row)).toBe(2);
  });

  it("carries the hash of the row's line, and lights it only where a line of the table is still it (Codex review)", () => {
    const car = "| Pet insurance | Insurance |";
    const home = "| Home insurance | Insurance |";
    const row = {
      table: 1,
      line: 3,
      cells: [{ column: 2, text: "Insurance" }],
      hash: lineHash(car),
    };
    expect(lineHash(car)).toMatch(/^[0-9a-f]{8}$/);
    expect(lineHash(`${car}\r`)).toBe(lineHash(car));
    expect(lineHash(home)).not.toBe(lineHash(car));
    expect(rowParam(row)).toBe(`1-3~${row.hash};2:Insurance`);
    expect(parseRow(rowParam(row))).toEqual(row);
    const lines =
      (...l: string[]) =>
      (n: number) =>
        l[n - 1];
    const head = ["| Name | Type |", "| --- | --- |"];
    // Still there; swapped with another row: found at its new line; gone: nothing.
    expect(rowLineNow(row, lines(...head, car, home), 3, 4)).toBe(3);
    expect(rowLineNow(row, lines(...head, home, car), 3, 4)).toBe(4);
    expect(rowLineNow(row, lines(...head, home, "| Pet insurance | Cover |"), 3, 4)).toBeNull();
    // Twice in the table, neither at its line: never a guess.
    expect(rowLineNow(row, lines(...head, home, car, car), 3, 5)).toBeNull();
    // An address with no hash, from an answer kept before: its line, as it was.
    expect(rowLineNow({ ...row, hash: undefined }, lines(...head, home, car), 3, 4)).toBe(3);
    for (const bad of ["1-3~", "1-3~xyz", "1-3~0123456789", "1-3~01234567~89abcdef"])
      expect(parseRow(bad), bad).toBeNull();
  });

  it("in the peek, the row and its table's header found where they are now (Codex recheck)", () => {
    const head = ["| Name | Type |", "| --- | --- |"];
    const bike = "| Bike | Cover |";
    const car = "| Pet insurance | Insurance |";
    const home = "| Home insurance | Insurance |";
    const dashes = "| - | - |";
    const row = {
      table: 1,
      line: 4,
      cells: [{ column: 2, text: "Insurance" }],
      hash: lineHash(car),
    };
    // As answered.
    expect(rowInText(row, [...head, bike, car, home])).toEqual(row);
    // A blank line above the table and Bike gone: Car still on line 4, now the first row.
    expect(rowInText(row, ["", ...head, car, home])).toEqual({ ...row, table: 2, line: 4 });
    // Swapped with Home: found on line 5; a row of dashes above it is not the delimiter.
    expect(rowInText(row, [...head, dashes, home, car])).toEqual({ ...row, table: 1, line: 5 });
    // Gone, or twice and neither at its own line: nothing.
    expect(rowInText(row, [...head, bike, home])).toBeNull();
    expect(rowInText(row, [...head, home, bike, car, "", ...head, car])).toBeNull();
    // No hash: as the address says.
    expect(rowInText({ ...row, hash: undefined }, [])).toEqual({ ...row, hash: undefined });
  });

  it("names no row when it could not be one", () => {
    for (const bad of [
      "",
      "12",
      "12-13",
      "12-12",
      "0-2",
      "a-15",
      "12-15;0:Car",
      "12-15;1:",
      "12-15;x:Car",
      "12-15;1:%E0%A4%A",
      "12-1e3",
      "12-15-16",
    ])
      expect(parseRow(bad), bad).toBeNull();
  });

  it("travels in a note's address, a day's, and a peek's, and a wrong one is dropped", () => {
    const row = "3-6;2:Bill";
    expect(parseRoute(noteHref("Bills.md", "L6", undefined, undefined, row))).toEqual({
      screen: "note",
      path: "Bills.md",
      at: "L6",
      row,
    });
    expect(parseRoute(dayHref("2026-01-02", "L6", undefined, undefined, row))).toEqual({
      screen: "day",
      date: "2026-01-02",
      at: "L6",
      row,
    });
    expect(parseRoute(peekHref("Today.md", "Bills.md", "Car", row))).toMatchObject({
      screen: "note",
      path: "Today.md",
      peek: "Bills.md",
      words: "Car",
      row,
    });
    expect(parseRoute("#/note/Bills.md?at=L6&row=6-3")).toEqual({
      screen: "note",
      path: "Bills.md",
      at: "L6",
    });
  });

  it("a row's source opens at the row, with the cells cited; any other at its paragraph", () => {
    const base = {
      n: 1,
      path: "Bills.md",
      title: "Bills",
      headingPath: ["Bills"],
      line: 3,
      status: "verified" as const,
      kind: "yours" as const,
    };
    expect(
      sourceAt({ ...base, row: { line: 6, tableLine: 3 } }, [{ column: 2, text: "Gas bill" }]),
    ).toEqual({ path: "Bills.md", at: "L6", row: "3-6;2:Gas%20bill" });
    expect(sourceAt({ ...base, row: { line: 6, tableLine: 3 } })).toEqual({
      path: "Bills.md",
      at: "L6",
      row: "3-6",
    });
    expect(sourceAt(base)).toEqual({ path: "Bills.md", at: "L3" });
  });
});

describe("a row's cell to edit in an address (Overdue's table dates in To do, 23 November 2026)", () => {
  it("carries the column, its header and a press's mark after the place, and reads back", () => {
    const r = { table: 3, line: 6, cells: [], edit: { column: 1, header: "Renewal date" } };
    expect(rowParam(r)).toBe("3-6@1,Renewal%20date");
    expect(parseRow(rowParam(r))).toEqual(r);
    const hashed = {
      ...r,
      hash: "0a1b2c3d",
      edit: { column: 4, header: "到期 ~;@x,y", again: "k3x9" },
    };
    expect(parseRow(rowParam(hashed))).toEqual(hashed);
    const withCells = {
      table: 3,
      line: 6,
      cells: [{ column: 2, text: "Car" }],
      edit: { column: 0, header: "Due" },
    };
    expect(parseRow(rowParam(withCells))).toEqual(withCells);
  });

  it("keeps an empty header (a column with none), and two presses are two addresses", () => {
    const empty = { table: 3, line: 6, cells: [], edit: { column: 2, header: "" } };
    expect(parseRow(rowParam(empty))).toEqual(empty);
    const once = rowParam({ ...empty, edit: { column: 2, header: "Due", again: "a1" } });
    const twice = rowParam({ ...empty, edit: { column: 2, header: "Due", again: "a2" } });
    expect(once).not.toBe(twice);
  });

  it("refuses a missing or broken column, a broken header or mark, and two of them", () => {
    expect(parseRow("3-6@")).toBeNull();
    expect(parseRow("3-6@Due")).toBeNull();
    expect(parseRow("3-6@x,Due")).toBeNull();
    expect(parseRow("3-6@1,%E0%A4%A")).toBeNull();
    expect(parseRow("3-6@1,Due,NOT-A-MARK")).toBeNull();
    expect(parseRow("3-6@1,Due,a,b")).toBeNull();
    expect(parseRow("3-6@1,Due@2,Renewal")).toBeNull();
    expect(parseRow("3-6")).toEqual({ table: 3, line: 6, cells: [] });
  });

  it("rides in a note's address and comes back from the route", () => {
    const row = rowParam({
      table: 3,
      line: 6,
      cells: [],
      edit: { column: 1, header: "Renewal date" },
    });
    const route = parseRoute(noteHref("Renewals.md", "L6", undefined, undefined, row));
    expect(route).toMatchObject({ row });
    expect(parseRow((route as { row?: string }).row)?.edit).toEqual({
      column: 1,
      header: "Renewal date",
    });
  });

  it("finds the cell by its column while the header is still there, else by the one header that matches", () => {
    const edit = { column: 1, header: "Renewal  date" };
    expect(cellToEdit(["Name", " Renewal date "], edit)).toBe(1);
    // A column added before it since: found by its header.
    expect(cellToEdit(["Name", "Nr.", "Renewal date"], edit)).toBe(2);
    // Two of that header, the address's not one of them: nothing, never a guess.
    expect(cellToEdit(["Renewal date", "Nr.", "Renewal date"], edit)).toBeNull();
    // Two of it, the address's one of them: that one (a duplicate header).
    expect(cellToEdit(["Name", "Renewal date", "Renewal date"], edit)).toBe(1);
    expect(cellToEdit(["Name", "Due"], edit)).toBeNull();
    // An empty header: its own column only.
    expect(cellToEdit(["Name", "", ""], { column: 2, header: "" })).toBe(2);
    expect(cellToEdit(["Name", "Due", "x"], { column: 2, header: "" })).toBeNull();
  });
});
