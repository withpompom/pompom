import { describe, expect, test } from "vitest";
import { looksLikeTable, tableLineWords } from "./row-words.ts";

const TABLE = "Who | When | Where\nElena | Tuesday | Old Town\nSam | Friday | Elsewhere";

describe("a table's paragraph quoted as words (K6)", () => {
  test("the row holding the match reads as its pairs, highlight moved onto its value", () => {
    const at = TABLE.indexOf("Old Town");
    const out = tableLineWords(TABLE, at, [[at, at + 8]]);
    expect(out.text).toBe("Who Elena · When Tuesday · Where Old Town");
    const [s, e] = out.highlights[0] as [number, number];
    expect(out.text.slice(s, e)).toBe("Old Town");
  });

  test("Chinese and mixed columns keep their labels", () => {
    const t = "姓名 | 时间\nElena | 星期二";
    const at = t.indexOf("星期二");
    const out = tableLineWords(t, at, [[at, at + 3]]);
    expect(out.text).toBe("姓名 Elena · 时间 星期二");
    const [s, e] = out.highlights[0] as [number, number];
    expect(out.text.slice(s, e)).toBe("星期二");
  });

  test("a match in the header shows the column names; nothing matched shows the first row", () => {
    expect(tableLineWords(TABLE, 4, [[4, 8]]).text).toBe("Who · When · Where");
    expect(tableLineWords(TABLE, 0, []).text).toBe("Who Elena · When Tuesday · Where Old Town");
  });

  test("a match in the header and in a row shows the row (K5's check: the header alone says nothing)", () => {
    const t = "Service | Renewal\nBroadband | 3 March 2027";
    const h = t.indexOf("Renewal");
    const b = t.indexOf("Broadband");
    const out = tableLineWords(t, h, [
      [h, h + 7],
      [b, b + 9],
    ]);
    expect(out.text).toBe("Service Broadband · Renewal 3 March 2027");
    expect(out.highlights.map(([s, e]) => out.text.slice(s, e))).toEqual(["Broadband"]);
  });

  test("a row not lining up with its header, and empty cells, never show pipes", () => {
    expect(tableLineWords("A | B\nx | y | z\n1 | 2", 6, [[6, 7]]).text).toBe("x · y · z");
    expect(tableLineWords("A | B | C\nx |  | z", 10, [[10, 11]]).text).toBe("A x · C z");
  });

  test("only text shaped as a table is taken for one", () => {
    expect(looksLikeTable(TABLE)).toBe(true);
    expect(looksLikeTable("Who | When")).toBe(false);
    expect(looksLikeTable("a | b\nplain words")).toBe(false);
    expect(looksLikeTable("Plain words.\nMore words.")).toBe(false);
  });
});

test("a stored preview cut short with an ellipsis is still taken for a table", () => {
  expect(looksLikeTable("Who | When | Where\nElena | Tues…")).toBe(true);
  // Its cells no longer line up with the header: read as words, without labels.
  expect(tableLineWords("Who | When | Where\nElena | Tues…", 0, []).text).toBe("Elena · Tues…");
  expect(looksLikeTable("Who | When | Where\nElena | Tues")).toBe(false);
  // Prose cut short keeps its words: one cell on the cut line is not a row.
  expect(looksLikeTable("a | b\nzzz…")).toBe(false);
});
