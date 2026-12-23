import { expect, test } from "vitest";
import { tableRecords } from "./records.ts";

test("records keep blank and duplicate headers by place, and row words", () => {
  const text =
    "# Renewals\n\n| Name | Date | | Name |\n| - | - | - | - |\n| Pet insurance | 2026.09.14 | Insurance | Other |\n| **Mobile** | |";
  const [t] = tableRecords(text);
  expect(t).toMatchObject({ index: 0, firstLine: 3, heading: "Renewals" });
  expect(t?.rows[0]).toEqual({
    line: 5,
    cells: [
      { column: 1, header: "Name", value: "Pet insurance" },
      { column: 2, header: "Date", value: "2026.09.14" },
      { column: 3, header: "Column 3", value: "Insurance" },
      { column: 4, header: "Name", value: "Other" },
    ],
    words: "Name: Pet insurance; Date: 2026.09.14; Column 3: Insurance; Name: Other",
  });
  expect(t?.rows[1]?.cells.map((c) => c.value)).toEqual(["Mobile", "", "", ""]);
});
test.each(["\n", "\r\n"])("quotes and list items, headings and code exclusions with %j", (nl) => {
  const text = [
    "# Outer",
    "",
    "> ## **Quoted**",
    ">",
    "> | A |",
    "> | - |",
    "> | [[Note]] |",
    "",
    "List heading",
    "------------",
    "",
    "- | B |",
    "  | - |",
    "  | two |",
    "",
    "```",
    "# Fake",
    "| No |",
    "| - |",
    "| no |",
    "```",
  ].join(nl);
  const tables = tableRecords(text);
  expect(tables).toHaveLength(2);
  expect(
    tables.map((t) => [
      t.index,
      t.firstLine,
      t.heading,
      t.rows[0]?.line,
      t.rows[0]?.cells[0]?.value,
    ]),
  ).toEqual([
    [0, 5, "Quoted", 7, "Note"],
    [1, 12, "List heading", 14, "two"],
  ]);
});
test("no heading, no body, escaped pipes and reference labels", () => {
  expect(tableRecords("| A |\n| - |")[0]).toMatchObject({ heading: null, rows: [] });
  const t = tableRecords("| A |\n| - |\n| [Shown][ref] a\\|b |\n\n[ref]: https://example.test")[0];
  expect(t?.rows[0]?.cells[0]?.value).toBe("Shown a|b");
});

test("nested containers, overflow, properties and code leave line numbers intact", () => {
  const text = [
    "---",
    "title: A note",
    "---",
    "",
    "> - Item",
    ">",
    ">   | Name | Empty |",
    ">   | - | - |",
    ">   | A\\|B | | overflow |",
    "",
    "    | Not a table |",
    "    | - |",
    "    | code |",
  ].join("\n");
  const records = tableRecords(text);
  expect(records).toHaveLength(1);
  expect(records[0]?.rows[0]).toEqual({
    line: 9,
    cells: [
      { column: 1, header: "Name", value: "A|B" },
      { column: 2, header: "Empty", value: "" },
    ],
    words: "Name: A|B; Empty: ",
  });
});
