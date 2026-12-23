// The links the parser reads in a note, hidden where they reach a private note (security card S2):
// every line and place after one stays where it was.
import { describe, expect, test } from "vitest";
import { redactRange, unnamedInPlace } from "../privacy/handover-links.ts";
import { parseNote, parseNoteKept } from "./parse.ts";
import { writtenLinks } from "./written-links.ts";

const hidden = (text: string) =>
  redactRange(
    text,
    0,
    text.length,
    writtenLinks(parseNote("N.md", text).tree),
    () => ({ path: "P.md", privacy: "private" }),
    unnamedInPlace,
  );

describe("a link hidden in its place", () => {
  test("keeps every line after it where it was", () => {
    expect(hidden("One [my\nHarbour\nberth](P.md) two\n\nthree\n")).toBe(
      "One (a note left out)![x\nx\nx](-) two\n\nthree\n",
    );
  });

  test("that shows no words (a picture that is a link) adds none, so a table keeps its rows", () => {
    const table = "| [![Map](a.png)](P.md) |\n| --- |\n| [![Map](a.png)](P.md) |\n";
    const out = hidden(table);
    expect(out).toBe("| ![](-) |\n| --- |\n| ![](-) |\n");
  });
});

test("a byte order mark leaves a table's rows and links where they were", () => {
  const table = "Name | Value\n--- | ---\nalpha | [](Notes/Guide.md)";
  const [plain, marked] = [table, `﻿${table}`].map((t) => parseNoteKept("N.md", t));
  expect(marked?.tables).toEqual(plain?.tables);
  // One with no words, whose address stands in the cell as it is sent.
  expect(marked?.written.map((l) => l.target)).toEqual(["Notes/Guide.md"]);
});

// Ask, a reminder and a handover read a note's links while Pompom waits.
test("thousands of links never hold Pompom up", () => {
  const text = `${"[a](b.md) ".repeat(10_000)}\n`;
  const { tree } = parseNote("N.md", text);
  const from = performance.now();
  writtenLinks(tree);
  expect(performance.now() - from).toBeLessThan(1000);
});
