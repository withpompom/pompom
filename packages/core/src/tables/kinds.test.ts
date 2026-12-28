import { describe, expect, test } from "vitest";
import { choiceTones, columnKinds, type TableCells, tableCells } from "./kinds.ts";
import { tableAt } from "./transform.ts";

export const renewal: TableCells = {
  header: ["Name", "Renewal date", "Type", "Nr."],
  body: [
    ["📱 Mobile", "2025.07.18", "Other", ""],
    ["🇨🇳 Alex - Passport", "2026.04.18", "ID", "DEMO12345"],
    ["🐾 Pet insurance", "2026.09.14", "Insurance", "900100001"],
    ["🏠 Property tax", "2026.11.05", "Tax", ""],
    ["🇮🇪 Sam - Driving licence", "2027.04.28", "ID", "900100002"],
  ],
};
export const column = (values: string[], header = "Value", first = false) =>
  present(
    columnKinds({
      header: first ? [header] : ["Name", header],
      body: values.map((v, i) => (first ? [v] : [`Row ${i}`, v])),
    })[first ? 0 : 1],
  );

test("the invented renewal table", () => {
  expect(columnKinds(renewal).map((c) => c.kind)).toEqual(["text", "date", "choice", "identifier"]);
  expect(columnKinds(renewal)[1]?.why).toBe("5 of 5 cells are dates");
});
test.each([
  [["100000", "110000", "120000"], "number"],
  [["70000", "80000", "70000"], "number"],
  [["012345", "023456", "123456"], "identifier"],
  [["+353123456", "+353234567", "+353345678"], "text"],
  [["12%", "150%", "12.5 %"], "percent"],
  [["€12.50", "12.50 EUR", "¥300"], "money"],
  [["[x]", "[ ]", "[x]"], "tick"],
  [["✓", "✗", "✓"], "tick"],
  [["完成", "待办", "完成"], "choice"],
  [["Smith, John", "Smith, John", "Jones, Sam"], "choice"],
  [["#one #two", "#two", "#one"], "tags"],
  [["#ff0000", "#00ff00", "#fff"], "text"], // colours, not tags (tag-word.ts)
  [["[[A]]", "[[B]]", "[[C\\|See]]"], "note"],
  [["https://a.test", "[B](https://b.test)", "www.c.test"], "web"],
  [["https://a.test，见", "https://b.test，见", "www.c.test，见"], "text"],
  [["EX123", "222D456", "AB789"], "identifier"],
  [["April 18, 2026 3:00 PM", "2026-04-19T15:00:00Z", "April 20, 2026 → April 22, 2026"], "date"],
] as const)("reads %j as %s", (values, kind) => expect(column([...values]).kind).toBe(kind));
test("body only, three filled cells and 80 percent, empty cells never fit", () => {
  expect(column(["1", "2", ""]).kind).toBe("text");
  expect(column(["1", "2", "3"], "not a number").kind).toBe("number");
  const c = column(["2026-01-01", "2026-01-02", "2026-01-03", "bad", "2026-01-05", ""]);
  expect(c.kind).toBe("date");
  expect(c.cells.map((v) => v.fits)).toEqual([true, true, true, false, true, false]);
  expect(c.why).toBe("4 of 5 cells are dates");
  expect(column(["2026-01-01", "2026-01-02", "bad"]).kind).toBe("text");
});
test("one number style, exact groups, zeroes and signs", () => {
  for (const values of [
    ["1,234.5", "2,345.6", "0.25"],
    ["1 234,5", "2 345,6", "0,25"],
    ["1.234,5", "2.345,6", "0,25"],
  ])
    expect(column(values).kind).toBe("number");
  expect(column(["1,234.5", "2.345,6", "3 456,7"]).kind).toBe("text");
  expect(column(["1,23,456", "2,34,567", "3,45,678"]).kind).toBe("text");
  expect(column(["0", "0.5", "-3"]).kind).toBe("number");
  expect(column(["+1", "+2", "+3"]).kind).toBe("text");
});
test.each(["Nr.", "No.", "#", "ID", "Number", "编号", "号码", "证号"])(
  "identifier header %s",
  (header) => {
    expect(column(["123", "234", "345"], header).kind).toBe("identifier");
    expect(column(["1.25", "2.25", "3.25"], header).kind).toBe("number");
  },
);
test("choices exclude first columns, figures and dates, and enforce length and variety", () => {
  expect(column(["Red", "Red", "Blue"], "Name", true).kind).toBe("text");
  expect(column(["0.2", "0.2", "bad"]).kind).toBe("text");
  expect(column(["2026-01-01", "2026-01-01", "bad"]).kind).toBe("text");
  expect(column(["one two three four", "one two three four", "x"]).kind).toBe("text");
  expect(column(["一二三四五六七八九", "一二三四五六七八九", "x"]).kind).toBe("text");
  expect(column(["a".repeat(25), "a".repeat(25), "x"]).kind).toBe("text");
  expect(column(["a".repeat(24), "a".repeat(24), "x"]).kind).toBe("choice");
  const values = Array.from({ length: 13 }, (_, i) => String.fromCharCode(65 + i));
  expect(column([...values, "A"]).kind).toBe("text");
});
test("multi-select requires every part in two different cells", () => {
  expect(column(["Red, Blue", "Blue, Green", "Green, Red"]).multiSelect).toBe(true);
  expect(column(["Red, Red", "Blue", "Blue"]).multiSelect).toBe(false);
  expect(column(["Smith, John", "Smith, John", "Jones, Sam"]).multiSelect).toBe(false);
});
test("money flags currencies; tick style and writer alignment survive", () => {
  expect(column(["€1", "EUR 2", "€3"]).mixedCurrencies).toBe(false);
  expect(column(["€1", "$2", "£3"]).mixedCurrencies).toBe(true);
  expect(column(["✓", "✗", "✓"]).tickStyle).toBe("symbols");
  expect(column(["[x]", "[ ]", "[x]"]).tickStyle).toBe("brackets");
  const text =
    "| A | B | C | D |\n| :- | -: | :-: | - |\n| 1 | 1 | 1 | 1 |\n| 2 | 2 | 2 | 2 |\n| 3 | 3 | 3 | 3 |";
  expect(columnKinds(tableCells(text, present(tableAt(text, 0)))).map((c) => c.align)).toEqual([
    "left",
    "right",
    "center",
    null,
  ]);
});
test("choice tones are distinct, stable, case independent and independent of row order", () => {
  const values = Array.from({ length: 12 }, (_, i) => String.fromCharCode(65 + i));
  const a = choiceTones(column([...values, "A"]));
  expect(new Set(a.map((v) => v.tone)).size).toBe(12);
  expect(a.every((v) => v.tone >= 0 && v.tone < 12)).toBe(true);
  expect(choiceTones(column([...values.reverse(), "a"]))).toEqual(a);
});

test("literal source and reference values, short rows and overflow cells", () => {
  const text =
    "| Name | Value |\n| - | - |\n| A | **20** | extra |\n| B | [3][n] |\n| C | `10` |\n| D |\n\n[n]: https://example.test";
  const table = tableAt(text, 0);
  if (!table) throw new Error("Expected a table");
  const kinds = columnKinds(tableCells(text, table));
  expect(kinds).toHaveLength(2);
  expect(kinds[1]?.kind).toBe("number");
  expect(kinds[1]?.cells.map((c) => [c.value, c.fits])).toEqual([
    ["20", true],
    ["3", true],
    ["10", true],
    ["", false],
  ]);
});
test("choice words may include figures, without turning figures into choices", () => {
  expect(column(["Phase 1", "Phase 1", "Phase 2"]).kind).toBe("choice");
  expect(column(["一二三四五六七八", "一二三四五六七八", "其他"]).kind).toBe("choice");
  expect(
    column(["red", "red", "blue", "green", "a very long odd cell"]).cells.map((c) => c.fits),
  ).toEqual([true, true, true, true, false]);
});
test("a leading-zero identifier stays an identifier with an odd cell", () => {
  expect(
    column(["0123", "1234", "2345", "3456", "4567", "5678", "6789", "7890", "8901", "9012", "odd"])
      .kind,
  ).toBe("identifier");
});
test("mixed currencies remain flagged when their number styles differ", () => {
  expect(column(["€1.25", "€2.50", "€3.75", "€4.00", "$1.234,56"])).toMatchObject({
    kind: "money",
    mixedCurrencies: true,
  });
});
test.each([
  ["2026-01-01 25:00", "2026-01-02 10:60", "2026-01-03T12:00+99:99"],
  ["2026-01-01 → bad", "2026-01-02 →", "2026-01-03 → 2026-02-30"],
  ["€12 EUR", "$12$", "12 EUR GBP"],
])("invalid dates, times and double currencies stay text: %j", (...values) => {
  expect(column(values).kind).toBe("text");
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}

test("named identifiers include grouped integers, but not decimal commas", () => {
  expect(column(["1,234", "2,345", "3,456"], "Nr.").kind).toBe("identifier");
  expect(column(["1,25", "2,50", "3,75"], "Nr.").kind).toBe("number");
});
test("tone clashes take the next free slot in sorted word order", () => {
  // Punctuation does not enter the hash, so these three words share a starting slot.
  const tones = choiceTones(column(["A?", "A!", "A.", "A!"]));
  expect(tones.map((t) => t.key)).toEqual(["a!", "a.", "a?"]);
  const first = present(tones[0]).tone;
  expect(tones.map((t) => t.tone)).toEqual([first, (first + 1) % 12, (first + 2) % 12]);
});

test("a cell is several chips only when every part of that cell repeats (Claude review)", () => {
  const t: TableCells = {
    header: ["Name", "Colour"],
    body: [
      ["a", "Red, Blue"],
      ["b", "Blue"],
      ["c", "Red"],
      ["d", "Red, Blue"],
      ["e", "Purple, Red"],
    ],
  };
  const c = columnKinds(t)[1] as ReturnType<typeof columnKinds>[number];
  expect(c.kind).toBe("choice");
  expect(c.multiSelect).toBe(true);
  // "Purple" is used once: its cell stays one value; the others still split.
  expect(c.cells.map((x) => x.parts)).toEqual([
    ["Red", "Blue"],
    ["Blue"],
    ["Red"],
    ["Red", "Blue"],
    ["Purple, Red"],
  ]);
});

test("a cell's reference links are read with only the definitions it names (Claude review: speed)", () => {
  const rows = Array.from({ length: 400 }, (_, i) => `| [n${i}] | ${i} |`).join("\n");
  const defs = Array.from({ length: 400 }, (_, i) => `[n${i}]: https://example.com/${i}`).join(
    "\n",
  );
  const text = `| Name | N |\n| --- | --- |\n${rows}\n\n${defs}\n`;
  const t = tableCells(text, present(tableAt(text, 0)));
  const started = performance.now();
  const kinds = columnKinds(t);
  const took = performance.now() - started;
  expect(kinds[0]?.cells[7]?.value).toBe("n7");
  expect(kinds[1]?.kind).toBe("number");
  // Generous for a shared machine; the whole table's definitions on every cell took seconds.
  expect(took).toBeLessThan(1500);
});

test("Codex review: cells kept whole and split ones both fit a choice column", () => {
  const t: TableCells = {
    header: ["Name", "Colour"],
    body: [
      ["a", "Red, Blue"],
      ["b", "Red"],
      ["c", "Blue"],
      ["d", "Smith, John"],
      ["e", "Smith, John"],
    ],
  };
  const c = present(columnKinds(t)[1]);
  expect(c.kind).toBe("choice");
  expect(c.cells.map((x) => x.parts)).toEqual([
    ["Red", "Blue"],
    ["Red"],
    ["Blue"],
    ["Smith, John"],
    ["Smith, John"],
  ]);
});

test("Codex review: comments, highlights and notes in a cell are read as Markdown, not as words", async () => {
  const { cellValue } = await import("./cells.ts");
  const { shownValue } = await import("./kinds.ts");
  for (const v of ["%%hidden%%", "==42==", "a^[note]"])
    expect(shownValue(v)).toBe(cellValue(v).trim());
});

test("Codex review: a long cell of parts and a long run of zeroes stay quick", () => {
  const many = Array.from({ length: 10_000 }, () => "Red").join(", ");
  const zeros = `0.${"0".repeat(20_000)}1`;
  const t: TableCells = {
    header: ["Name", "Colour", "N"],
    body: [
      ["a", many, zeros],
      ["b", "Red", "1"],
      ["c", "Blue", "2"],
      ["d", "Blue", "3"],
    ],
  };
  const started = performance.now();
  columnKinds(t);
  expect(performance.now() - started).toBeLessThan(1500);
});

describe("plain cells, read with no parse (speed at 400 rows)", () => {
  test("a single percent, dollar or tilde sign, and a tick, are plain words", async () => {
    const { plainCell, shownValue } = await import("./kinds.ts");
    for (const v of ["45%", "12.5 %", "$12", "~3", "[x]", "[ ]", "[X]"]) {
      expect(plainCell(v)).toBe(true);
      expect(shownValue(v)).toBe(v);
    }
    // Two marks can mean something, and a tick the note defines as a reference is a link.
    expect(plainCell("%%hidden%%")).toBe(false);
    expect(plainCell("$x$")).toBe(false);
    expect(plainCell("~~gone~~")).toBe(false);
    expect(plainCell("[x]", "[x]: https://example.com")).toBe(false);
    expect(plainCell("**[x]**")).toBe(false);
  });
  test("a plain whole number reads alike in every style", async () => {
    const { readNumber } = await import("./kinds.ts");
    for (const style of [
      { decimal: ".", group: "," },
      { decimal: ",", group: "." },
    ] as const) {
      expect(readNumber("1234", style)).toBe("1234");
      expect(readNumber("-0", style)).toBe("0");
      expect(readNumber("-12", style)).toBe("-12");
      expect(readNumber("012", style)).toBeNull();
    }
  });
});

describe("reading stays quick on a long cell (Claude review, 14 November 2026)", () => {
  test("a cell of 10,000 figures and a letter is read in one pass", () => {
    const long = `${"1".repeat(10_000)}x`;
    const started = performance.now();
    // Four in five are figures, so the number styles are tried on every cell.
    expect(column(["1", "2", "3", "4", long]).kind).toBe("number");
    expect(performance.now() - started).toBeLessThan(100);
  });
});
