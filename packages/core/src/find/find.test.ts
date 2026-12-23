// Finding in a note's shown words (docs/find-replace-plan.md, step 1): the pieces that cannot be cut,
// folding with a map, segments, Whole words. Each test fails without its part.

import { describe, expect, test } from "vitest";
import { editorText } from "../render/positions.ts";
import { type RenderBlock, type RenderEnvironment, renderNote } from "../render/render.ts";
import { findInSegments, matchText, segmentsOf } from "./match.ts";
import type { ShownRun } from "./spans.ts";

const env = {
  resolve: () => null,
  read: () => undefined,
  noteHref: (p: string) => `/note/${encodeURIComponent(p)}`,
  fileHref: (p: string) => `/file/${encodeURIComponent(p)}`,
  tagHref: (t: string) => `/tag/${encodeURIComponent(t)}`,
  mermaid: "browser",
  editable: true,
} as unknown as RenderEnvironment;

/** The note's matches, as the editor holds its text: each match's source. */
function find(src: string, query: string, options = {}): string[] {
  const { blocks } = renderNote("x.md", src, env) as unknown as { blocks: RenderBlock[] };
  const runs: ShownRun[] = [];
  for (const b of blocks)
    if (b.runs && ["paragraph", "heading", "table"].includes(b.kind))
      b.runs.forEach((r, i) => {
        runs.push(i === 0 ? { ...r, seg: true } : r);
      });
  const doc = editorText(src);
  return findInSegments(segmentsOf(runs), query, options).map((m) => doc.slice(m.from, m.to));
}

describe("pieces that cannot be cut", () => {
  test("an escape and an entity are found whole, and words after them land where they are", () => {
    expect(find("Fish \\* chips &amp; peas\n", "* chips & peas")).toEqual(["\\* chips &amp; peas"]);
    expect(find("Fish \\* chips &amp; peas\n", "peas")).toEqual(["peas"]);
    expect(find("a &copy; b and &#x1F600; c\n", "c")).toEqual(["c"]);
  });

  test("an entity followed by what is not shown, or by an escape: the words after it where they are (Claude review)", () => {
    expect(find("Tom &amp; \nJerry\n", "Jerry")).toEqual(["Jerry"]);
    expect(find("&amp;\\*x\n", "x")).toEqual(["x"]);
    expect(find("&amp;\\*x\n", "&*x")).toEqual(["&amp;\\*x"]);
  });

  test("a name that is no entity is its own words", () => {
    expect(find("a &foo; b\n", "&foo;")).toEqual(["&foo;"]);
    expect(find("a &foo; b\n", "b")).toEqual(["b"]);
  });

  test("code in a line opened with two ticks: its words, never its ticks (Claude review)", () => {
    expect(find("Use `` `foo` `` here\n", "`foo`")).toEqual(["`foo`"]);
    expect(find("Use `` `foo` `` here\n", "here")).toEqual(["here"]);
  });

  test("a note with both line ends: each line its own segment", () => {
    const src = "one\r\ntwo\nthree\n";
    expect(find(src, "two")).toEqual(["two"]);
    expect(find(src, "onetwo")).toEqual([]);
    expect(find(src, "twothree")).toEqual([]);
  });

  test("a long note is searched in proportion to its length", () => {
    const words = Array.from({ length: 4000 }, (_, i) => `Word ${i} 世界 café`).join(" ");
    const { segmentsOf: seg, findInSegments: inSeg } = { segmentsOf, findInSegments };
    const segments = seg([{ at: 0, text: words }]);
    const t = performance.now();
    for (let i = 0; i < 5; i++) inSeg(segments, "café");
    expect(performance.now() - t).toBeLessThan(250);
  });

  test("never half of an escape or an entity", () => {
    expect(find("a &amp;b\n", "amp")).toEqual([]);
    expect(find("x \\*\\* y\n", "*")).toEqual(["\\*", "\\*"]);
  });

  test("code in a line: its words after the tick, its folded line end never cut", () => {
    expect(find("Run `npm test` now\n", "npm test")).toEqual(["npm test"]);
    expect(find("Run `npm\ntest` now\n", "npm test")).toEqual(["npm\ntest"]);
  });

  test("a note with Windows line ends: the second line's words where they are", () => {
    expect(find("First line\r\nsecond words\r\n", "second")).toEqual(["second"]);
    expect(find("One\r\n\r\nTwo words here\r\n", "words")).toEqual(["words"]);
  });

  test("a continuation line's indent and a quote's marks are not shown, nor found", () => {
    expect(find("> one\n> two three\n", "two")).toEqual(["two"]);
    expect(find("- item words\n  more words\n", "more")).toEqual(["more"]);
  });
});

describe("folding with a map", () => {
  test('a letter that grows as it is folded ("İ") leaves the rest of the note findable', () => {
    expect(find("İstanbul and the word after\n", "after")).toEqual(["after"]);
    expect(find("Paragraph one İ.\n\nParagraph two target.\n", "target")).toEqual(["target"]);
  });

  test("a line or a cell that is only İstanbul is found (Claude review: the folded query is longer)", () => {
    expect(find("# İstanbul\n", "İstanbul")).toEqual(["İstanbul"]);
    expect(find("| A |\n| - |\n| İ |\n", "İ")).toEqual(["İ"]);
  });

  test("code in a table's cell with an escaped pipe is found as it shows", () => {
    expect(find("| A |\n| - |\n| `a\\|b` x |\n", "a|b")).toEqual(["a\\|b"]);
    expect(find("| A |\n| - |\n| `a\\|b` x |\n", "x")).toEqual(["x"]);
  });

  test("half of what İ folds into is never a match", () => {
    expect(matchText("İ", "i")).toEqual([]);
    expect(matchText("İ", "i̇")).toEqual([{ from: 0, to: 1 }]);
  });

  test("accents stored in two parts in the file are found, and found whole", () => {
    const src = "Café au lait\n";
    expect(find(src, "café")).toEqual(["Café"]);
    expect(find(src, "au")).toEqual(["au"]);
    // An e alone is not the é.
    expect(find(src, "cafe ")).toEqual([]);
  });

  test("Korean written in parts composes", () => {
    expect(matchText("한 글", "한")).toEqual([{ from: 0, to: 3 }]);
  });

  test("Greek's sigma: a final one and any other are one letter, written or typed either way", () => {
    const sigma = "\u03c3";
    const final = "\u03c2";
    expect(matchText("ΟΔΟΣ", `οδο${final}`)).toEqual([{ from: 0, to: 4 }]);
    expect(matchText("ΟΔΟΣ", `οδο${sigma}`)).toEqual([{ from: 0, to: 4 }]);
    expect(matchText(`οδο${final} και`, `οδο${sigma}`)).toEqual([{ from: 0, to: 4 }]);
    expect(matchText("ΣΟΦΙΑ", `${sigma}οφια`)).toEqual([{ from: 0, to: 5 }]);
  });

  test("Match case compares as written", () => {
    expect(matchText("Apple apple", "apple", { matchCase: true })).toEqual([{ from: 6, to: 11 }]);
    expect(matchText("Apple apple", "apple")).toHaveLength(2);
  });

  test("Chinese and mixed text", () => {
    expect(find("今天读了世界模型的论文。\n", "世界模型")).toEqual(["世界模型"]);
    expect(find("Read the 世界模型 paper\n", "模型 paper")).toEqual(["模型 paper"]);
  });
});

describe("segments", () => {
  test("never across a table's cells", () => {
    const src = "| A | B |\n| - | - |\n| foo | bar |\n";
    expect(find(src, "foobar")).toEqual([]);
    expect(find(src, "foo")).toEqual(["foo"]);
    expect(find(src, "bar")).toEqual(["bar"]);
  });

  test("never across a line end, nor a hard break", () => {
    expect(find("one\ntwo\n", "one two")).toEqual([]);
    expect(find("one\ntwo\n", "onetwo")).toEqual([]);
    expect(find("one\\\ntwo\n", "onetwo")).toEqual([]);
  });

  test("across formatting within a line", () => {
    expect(find("a **bold** word\n", "a bold word")).toEqual(["a **bold** word"]);
  });
});

describe("Whole words", () => {
  test("not inside a longer word", () => {
    expect(matchText("cat category cat.", "cat", { wholeWords: true })).toEqual([
      { from: 0, to: 3 },
      { from: 13, to: 16 },
    ]);
  });

  test("no effect beside Chinese", () => {
    expect(matchText("我的cat在这", "cat", { wholeWords: true })).toEqual([{ from: 2, to: 5 }]);
    expect(matchText("论文论文", "论文", { wholeWords: true })).toHaveLength(2);
  });
});
