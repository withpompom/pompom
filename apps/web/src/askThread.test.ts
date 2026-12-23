import { describe, expect, test } from "vitest";
import { citesNothing, paragraphsOf, shownNumbers } from "./askThread.ts";

describe("an answer's paragraphs", () => {
  test("split at blank lines, a citation kept with the words before it", () => {
    const p = paragraphsOf([
      { text: "A world model is a learned simulator " },
      { cite: 1 },
      { text: ".\n\nIt is also used in games, as far as I know." },
    ]);
    expect(p).toEqual([
      [{ text: "A world model is a learned simulator " }, { cite: 1 }, { text: "." }],
      [{ text: "It is also used in games, as far as I know." }],
    ]);
    expect(p.map(citesNothing)).toEqual([false, true]);
  });

  test("a citation after a blank line goes back with the full stop after it: no line of a lone '.'", () => {
    // As in an answer seen on 7 December 2026: the model ended "... in June [4]" with the
    // citation on a line of its own and the full stop after it.
    const p = paragraphsOf([
      { text: "Ada's mother is Grace " },
      { cite: 4 },
      { text: ". It rests on a list from June\n\n" },
      { cite: 4 },
      { text: "." },
    ]);
    expect(p).toEqual([
      [
        { text: "Ada's mother is Grace " },
        { cite: 4 },
        { text: ". It rests on a list from June" },
        { cite: 4 },
        { text: "." },
      ],
    ]);
  });

  test("a decimal point after such a citation stays with its figure; a spaced full stop goes back (Codex, 7 December 2026)", () => {
    expect(
      paragraphsOf([
        { text: "Dose was tested.\n\n" },
        { cite: 4 },
        { text: ".5 percent was enough." },
      ]),
    ).toEqual([[{ text: "Dose was tested." }, { cite: 4 }], [{ text: ".5 percent was enough." }]]);
    expect(
      paragraphsOf([{ text: "Run it.\n\n" }, { cite: 4 }, { text: " ./configure first." }]),
    ).toEqual([[{ text: "Run it." }, { cite: 4 }], [{ text: "./configure first." }]]);
    expect(paragraphsOf([{ text: "One.\n\n" }, { cite: 4 }, { text: " ." }])).toEqual([
      [{ text: "One." }, { cite: 4 }, { text: "." }],
    ]);
    expect(paragraphsOf([{ text: "六月的名单\n\n" }, { cite: 2 }, { text: "。下一句。" }])).toEqual(
      [[{ text: "六月的名单" }, { cite: 2 }, { text: "。" }], [{ text: "下一句。" }]],
    );
    expect(paragraphsOf([{ text: "说明\n\n" }, { cite: 4 }, { text: "。./configure" }])).toEqual([
      [{ text: "说明" }, { cite: 4 }, { text: "。" }],
      [{ text: "./configure" }],
    ]);
  });

  test("words after such a citation still start a paragraph of their own", () => {
    expect(paragraphsOf([{ text: "One.\n\n" }, { cite: 1 }, { text: "; Two." }])).toEqual([
      [{ text: "One." }, { cite: 1 }, { text: ";" }],
      [{ text: "Two." }],
    ]);
  });

  test("blank lines with spaces, and more than two, make one break; no empty paragraphs", () => {
    expect(paragraphsOf([{ text: "\n\nOne.\n  \n\n\nTwo.\n\n" }])).toEqual([
      [{ text: "One." }],
      [{ text: "Two." }],
    ]);
  });

  test("a single line break stays inside the paragraph; Chinese splits the same way", () => {
    expect(paragraphsOf([{ text: "第一行\n第二行\n\n另一段" }, { cite: 2 }])).toEqual([
      [{ text: "第一行\n第二行" }],
      [{ text: "另一段" }, { cite: 2 }],
    ]);
  });

  test("a citation after the break belongs to the paragraph before it", () => {
    const p = paragraphsOf([{ text: "Learned simulators.\n\n" }, { cite: 1 }, { text: " More." }]);
    expect(p).toEqual([[{ text: "Learned simulators." }, { cite: 1 }], [{ text: "More." }]]);
    expect(p.map(citesNothing)).toEqual([false, true]);
  });

  test("an answer of only a citation is one paragraph that cites", () => {
    const p = paragraphsOf([{ cite: 3 }]);
    expect(p).toEqual([[{ cite: 3 }]]);
    expect(citesNothing(p[0] ?? [])).toBe(false);
  });
});

describe("sentences with no source cited (docs/ask-signature-plan.md, part B)", () => {
  test("paragraphs keep each part's no-source mark and a citation's words", () => {
    expect(
      paragraphsOf([
        { text: "Cited " },
        { cite: 1, words: "about 180 ppm" },
        { text: ".\n\n" },
        { text: "Not cited.  ", noSource: true },
      ]),
    ).toEqual([
      [{ text: "Cited " }, { cite: 1, words: "about 180 ppm" }, { text: "." }],
      [{ text: "Not cited.", noSource: true }],
    ]);
  });

  test("a line saying what your notes do not hold keeps its mark across a paragraph break", () => {
    expect(
      paragraphsOf([{ text: "Yes.\n\nYour notes don't say when. ", noSource: true, gap: true }]),
    ).toEqual([
      [{ text: "Yes.", noSource: true, gap: true }],
      [{ text: "Your notes don't say when.", noSource: true, gap: true }],
    ]);
  });
});

describe("the numbers sources are shown by (Ask finding (c), 7 December 2026)", () => {
  test("the cited sources are shown 1, 2 in the order sent; a cite with no source keeps its own", () => {
    const shown = shownNumbers([{ n: 7 }, { n: 4 }]);
    expect([shown(4), shown(7), shown(9)]).toEqual([1, 2, 9]);
  });
});
