// CTC decoding and reading order (docs/picture-reader-plan.md, section 3, step 1).
import { describe, expect, it } from "vitest";
import { decodeLine, dictionary, numberShapes } from "./decode.ts";
import { type ReadBox, readingOrder } from "./lines.ts";

/** A probability table where step t's likeliest class is picks[t] (0.9) and the rest share 0.1. */
function table(picks: number[], classes: number): Float32Array {
  const p = new Float32Array(picks.length * classes).fill(0.1 / (classes - 1));
  picks.forEach((c, t) => {
    p[t * classes + c] = 0.9;
  });
  return p;
}

describe("dictionary", () => {
  it("puts blank first and a space last", () => {
    expect(dictionary("a\nb\n中\n")).toEqual(["", "a", "b", "中", " "]);
    expect(dictionary("a\r\nb")).toEqual(["", "a", "b", " "]);
  });
});

describe("decodeLine", () => {
  const names = dictionary("h\ne\nl\no\n世\n界");
  const C = names.length;
  it("merges repeats, drops blanks, keeps a repeat split by a blank", () => {
    // h h e blank l l blank l o
    const d = decodeLine(table([1, 1, 2, 0, 3, 3, 0, 3, 4], C), 9, C, names);
    expect(d.text).toBe("hello");
    expect(d.confidence).toBeCloseTo(0.9);
  });
  it("reads Chinese and the space class", () => {
    expect(decodeLine(table([5, 0, 7, 6], C), 4, C, names).text).toBe("世 界");
  });
  it("gives nothing, confidence 0, for all blanks", () => {
    expect(decodeLine(table([0, 0, 0], C), 3, C, names)).toEqual({ text: "", confidence: 0 });
  });
});

const box = (text: string, left: number, top: number, right: number, bottom: number): ReadBox => ({
  text,
  confidence: 0.9,
  left,
  top,
  right,
  bottom,
});

describe("readingOrder", () => {
  it("joins a row split at a gap, with a space for words", () => {
    const lines = readingOrder([
      box("the quick brown", 10, 10, 200, 30),
      box("fox jumps over", 250, 12, 450, 31),
    ]);
    expect(lines.map((l) => l.text)).toEqual(["the quick brown fox jumps over"]);
    expect(lines[0]).toMatchObject({ left: 10, top: 10, right: 450, bottom: 31 });
  });
  it("keeps side-by-side columns apart (a gap over three line heights)", () => {
    const lines = readingOrder([
      box("left column", 10, 10, 200, 30),
      box("right column", 300, 10, 500, 30),
    ]);
    expect(lines.map((l) => l.text)).toEqual(["left column", "right column"]);
  });
  it("joins Chinese pieces with no space, mixed with a space", () => {
    expect(
      readingOrder([box("今天读了", 0, 0, 80, 20), box("论文", 100, 0, 140, 20)])[0]?.text,
    ).toBe("今天读了论文");
    expect(
      readingOrder([box("今天读了", 0, 0, 80, 20), box("World Models", 100, 0, 220, 20)])[0]?.text,
    ).toBe("今天读了 World Models");
  });
  it("orders rows top to bottom and pieces left to right, whatever order they came in", () => {
    const lines = readingOrder([
      box("second", 0, 50, 60, 70),
      box("b", 40, 0, 60, 20),
      box("a", 0, 2, 20, 22),
    ]);
    expect(lines.map((l) => l.text)).toEqual(["a b", "second"]);
  });
  it("keeps two close rows apart when they overlap by less than half", () => {
    const lines = readingOrder([box("upper", 0, 0, 50, 20), box("lower", 0, 15, 50, 35)]);
    expect(lines.map((l) => l.text)).toEqual(["upper", "lower"]);
  });
  it("drops empty pieces", () => {
    expect(readingOrder([box(" ", 0, 0, 5, 5)])).toEqual([]);
  });
});

describe("numberShapes", () => {
  it("reads a capital O beside a number as 0, and leaves words alone", () => {
    expect(numberShapes("讨论 O.1 preview")).toBe("讨论 0.1 preview");
    expect(numberShapes("room 1O, 3.O and 2,OOO")).toBe("room 10, 3.0 and 2,000");
    expect(numberShapes("O2 OK TO.1 Ohio O'Neill")).toBe("O2 OK TO.1 Ohio O'Neill");
    // read without the space after a stop, and a formula (Claude review)
    expect(numberShapes("H2O in 2023.Over the year, step 1:Open")).toBe(
      "H2O in 2023.Over the year, step 1:Open",
    );
    // an uppercase word after a number, and an O after a digit inside a word (Codex review)
    expect(numberShapes("set 1:OFF before C10O and 2O24, then O.5")).toBe(
      "set 1:OFF before C10O and 2024, then 0.5",
    );
  });
});

describe("readingOrder in blocks (Codex review)", () => {
  it("keeps a column's wrapped sentence whole past a label beside its first line", () => {
    const lines = readingOrder([
      box("the board will close", 10, 10, 200, 30),
      box("Saved", 600, 10, 660, 30),
      box("the Leeds plant tomorrow", 10, 38, 220, 58),
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      "the board will close",
      "the Leeds plant tomorrow",
      "Saved",
    ]);
  });
  it("reads a left column whole before a right one, a heading first", () => {
    const lines = readingOrder([
      box("Heading across", 10, 0, 700, 20),
      box("left one", 10, 40, 200, 60),
      box("right one", 400, 40, 600, 60),
      box("left two", 10, 68, 200, 88),
      box("right two", 400, 68, 600, 88),
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      "Heading across",
      "left one",
      "left two",
      "right one",
      "right two",
    ]);
  });
});

describe("readingOrder, a line across columns and the text as recognised (Codex recheck)", () => {
  it("reads a footer across two columns after both", () => {
    const lines = readingOrder([
      box("Left column", 10, 10, 200, 30),
      box("Right column", 400, 10, 600, 30),
      box("Full-width footer", 10, 38, 600, 58),
    ]);
    expect(lines.map((l) => l.text)).toEqual(["Left column", "Right column", "Full-width footer"]);
  });
  it("keeps the text as recognised beside a changed number, joined as the line is", () => {
    const lines = readingOrder([
      { ...box("use code 10", 10, 10, 200, 30), raw: "use code 1O" },
      box("for the private report", 220, 10, 400, 30),
    ]);
    expect(lines[0]).toMatchObject({
      text: "use code 10 for the private report",
      raw: "use code 1O for the private report",
    });
    expect(readingOrder([box("plain", 0, 0, 50, 20)])[0]).not.toHaveProperty("raw");
  });
});
