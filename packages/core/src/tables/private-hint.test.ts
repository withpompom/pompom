import { expect, test } from "vitest";
import { columnKinds, type TableCells } from "./kinds.ts";
import { holdsDocumentNumbers } from "./private-hint.ts";

const renewal = (word: string, header = "Name"): TableCells => ({
  header: [header, "Nr."],
  body: [
    [word, "EX1234"],
    ["Insurance", "AB2345"],
    ["Tax", "CD3456"],
  ],
});
const hint = (table: TableCells) => holdsDocumentNumbers(table, columnKinds(table));

test.each([
  "Passport",
  "Passports",
  "passport's",
  "PASSPORTS’",
  "licences",
  "licenses",
  "ID cards",
  "IRP",
  "visas",
  "我的护照",
  "驾照",
  "身份证",
  "[Passport](https://example.org)",
  "[[Papers\\|Passport]]",
  "**Passport**",
  "IRPs",
  "ID-card",
])("names a document in its own cells: %s", (word) => {
  expect(hint(renewal(word))).toBe(true);
});
test.each([
  "Insurance",
  "passporting",
  "supervisa",
  "Visage",
  "licensed",
  "🛂",
  "`Passport`",
  "``passport ` number``",
  "[Papers](https://example.org/passport)",
  "[[Passport\\|Papers]]",
  "![passport](picture.png)",
  "<https://example.org/passport>",
  "https://example.org/passport",
  "www.example.org/passport",
  "passport@example.org",
])("does not mistake hidden words for a document: %s", (word) => {
  expect(hint(renewal(word))).toBe(false);
});
test("requires an identifier kind and allows a header-only document name", () => {
  expect(
    hint({
      header: ["Name", "Cost"],
      body: [
        ["Passport", "10"],
        ["Visa", "20"],
        ["Licence", "30"],
      ],
    }),
  ).toBe(false);
  expect(hint(renewal("Paper", "Passports"))).toBe(true);
  expect(hint({ ...renewal("Paper"), definitions: "[passport]: https://example.org" })).toBe(false);
});
