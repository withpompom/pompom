import { markdownLanguage } from "@codemirror/lang-markdown";
import { describe, expect, test } from "vitest";
import { readBlocks } from "../blocks.ts";
import { blockSteps, growFrom, type Known, proseAt, sentenceAt, wordAt } from "./grow.ts";

const none: Known = () => false;
const text = (line: string, r: readonly [number, number] | null) =>
  r ? line.slice(r[0], r[1]) : null;
const word = (line: string, at: number, known: Known = none) =>
  text(line, wordAt(line, at, at, known));
const sentence = (line: string, at: number) => text(line, sentenceAt(line, at, at));

describe("words", () => {
  test("Latin words as the browser gives them", () => {
    const line = "the world model uses Intl.Segmenter v2.3 well";
    expect(word(line, 6)).toBe("world");
    expect(word(line, 12)).toBe("model");
    expect(word(line, 25)).toBe("Intl.Segmenter");
    expect(word(line, 37)).toBe("v2.3");
  });
  test("a caret at the end of a word is in that word; between spaces, in none", () => {
    expect(word("hello world", 5)).toBe("hello");
    expect(word("hello  world", 6)).toBeNull();
    expect(word("", 0)).toBeNull();
  });
  test("Chinese words are the browser's own, a single character stays one step", () => {
    const line = "这是第二段，中文的段落";
    expect(word(line, 1)?.length).toBeGreaterThanOrEqual(1);
    expect(word("叶文洁说", 1, none)).not.toBeNull();
  });
  test("叶文洁 is one word when the vault knows it, three steps when it does not", () => {
    const line = "后来叶文洁走了";
    const known: Known = (n) => n === "叶文洁";
    expect(word(line, 3, known)).toBe("叶文洁");
    expect(word(line, 2, known)).toBe("叶文洁");
    expect(word(line, 4, known)).toBe("叶文洁");
    // Not known: whatever the browser gives, never the whole name.
    expect(word(line, 3, none)).not.toBe("叶文洁");
  });
  test("a known name never cuts a longer word of the browser's", () => {
    const line = "世界模型很好";
    const piece = word(line, 0, none);
    expect(piece).not.toBeNull();
    expect(word(line, 0, (n) => n === "世")).toBe(piece);
  });
});

describe("sentences", () => {
  test("end at . ? ! 。 ？ ！ and ；, closing quotes and brackets kept inside", () => {
    expect(sentence("One. Two! Three?", 7)).toBe("Two!");
    expect(sentence("你好。我好！他呢？", 4)).toBe("我好！");
    expect(sentence("第一点；第二点；第三点。", 5)).toBe("第二点；");
    expect(sentence("他说：“走吧。”然后走了。", 5)).toBe("他说：“走吧。”");
    expect(sentence("（括号里的话。）接着写。", 3)).toBe("（括号里的话。）");
  });
  test("； ends a sentence even inside a long run", () => {
    expect(sentence("甲；乙；丙", 0)).toBe("甲；");
    expect(sentence("甲；乙；丙", 5)).toBe("丙");
  });
  test("a sentence goes on after an abbreviation and before a lower-case letter or a digit", () => {
    const l = "Dr. Chen agreed. See Fig. 2. It works, e.g. here. Then etc. and more.";
    expect(sentence(l, 2)).toBe("Dr. Chen agreed.");
    expect(sentence(l, 22)).toBe("See Fig. 2.");
    expect(sentence(l, 33)).toBe("It works, e.g. here.");
    expect(sentence(l, 55)).toBe("Then etc. and more.");
  });
  test("the line's own marker is not part of the sentence", () => {
    expect(sentence("- [ ] A task. Another.", 7)).toBe("A task.");
    expect(sentence("## Heading words", 4)).toBe("Heading words");
    expect(sentence("> Quoted. More.", 3)).toBe("Quoted.");
  });
  test("a caret just after the full stop is in that sentence", () => {
    expect(sentence("One. Two.", 4)).toBe("One.");
    expect(sentence("你好。我好。", 3)).toBe("你好。");
  });
});

const NOTE = [
  "# Title",
  "",
  "## Plans",
  "",
  "First one. Second one.",
  "",
  "- Parent one",
  "  - Child a",
  "",
  "### Deep",
  "",
  "Deep words.",
  "",
  "## Other",
  "",
  "Other words.",
].join("\n");

describe("blocks and sections", () => {
  const blocks = readBlocks(NOTE);
  const at = (s: string) => NOTE.indexOf(s);
  const steps = (s: string, off = 0) =>
    blockSteps(blocks, at(s) + off).map(([f, t]) => NOTE.slice(f, t));

  test("a paragraph, then each heading that holds it, innermost first", () => {
    const got = steps("Deep words.");
    expect(got[0]).toBe("Deep words.");
    expect(got[1]?.startsWith("### Deep")).toBe(true);
    expect(got[2]?.startsWith("## Plans")).toBe(true);
    expect(got[2]?.endsWith("Deep words.")).toBe(true);
    expect(got[3]?.startsWith("# Title")).toBe(true);
    expect(got[3]?.endsWith("Other words.")).toBe(true);
  });
  test("a heading is its own block, then its section", () => {
    const got = steps("## Other");
    expect(got[0]).toBe("## Other");
    expect(got[1]).toBe("## Other\n\nOther words.");
  });
  test("a nested item, its parent, the list", () => {
    const got = steps("Child a");
    expect(got[0]).toBe("  - Child a");
    expect(got[1]).toBe("- Parent one\n  - Child a");
  });

  test("growing walks word, sentence, block, section, section, note", () => {
    const seen: string[] = [];
    let from = at("Second") + 2;
    let to = from;
    for (let i = 0; i < 8; i++) {
      const next = growFrom(NOTE, blocks, from, to, none);
      if (!next) break;
      [from, to] = next;
      seen.push(NOTE.slice(from, to));
    }
    expect(seen[0]).toBe("Second");
    expect(seen[1]).toBe("Second one.");
    expect(seen[2]).toBe("First one. Second one.");
    expect(seen[3]?.startsWith("## Plans")).toBe(true);
    expect(seen[4]?.startsWith("# Title")).toBe(true);
    expect(seen[5]).toBeUndefined();
    expect(seen[4]).toBe(NOTE);
    expect(seen).toHaveLength(5);
  });
  test("a step that would not grow is skipped: a one-word line goes straight on", () => {
    const next = growFrom("Hello\n\nMore text", readBlocks("Hello\n\nMore text"), 2, 2, none);
    expect(next).toEqual([0, 5]);
    expect(growFrom("Hello", readBlocks("Hello"), 0, 5, none)).toBeNull();
  });
  test("from a selection that is not a step, the smallest step that holds it", () => {
    const from = at("irst one. Sec");
    const next = growFrom(NOTE, blocks, from, from + 13, none);
    expect(next && NOTE.slice(next[0], next[1])).toBe("First one. Second one.");
  });

  test("code, a table and the properties have no word or sentence steps: the first step is the block", () => {
    const doc =
      "---\ntitle: Hello there\n---\n\nProse here.\n\n```js\nconst a = 1;\n```\n\n| a | b |\n| - | - |\n| one | two |\n";
    const blocks = readBlocks(doc);
    const first = (needle: string) => {
      const at = doc.indexOf(needle) + 1;
      const r = growFrom(doc, blocks, at, at, none);
      return r && doc.slice(r[0], r[1]);
    };
    expect(first("const")).toBe("```js\nconst a = 1;\n```");
    expect(first("one")).toBe("| a | b |\n| - | - |\n| one | two |");
    // Properties are no block: the first step is the whole note.
    expect(first("Hello")).toBe(doc);
    expect(first("Prose")).toBe("Prose");
  });
  test("No is no abbreviation unless a number follows", () => {
    expect(sentence("He said No. Then left.", 3)).toBe("He said No.");
    expect(sentence("It is Item No. 5 here. Next.", 3)).toBe("It is Item No. 5 here.");
  });

  test("whitespace after ； ends the sentence there", () => {
    expect(sentence("甲； 乙。", 0)).toBe("甲；");
    expect(sentence("甲； 乙。", 4)).toBe("乙。");
  });
  test("code nested in a list item or a quote has no word or sentence steps", () => {
    for (const doc of [
      "- item\n\n  ```\n  const alpha = 1;\n  ```\n",
      "> ```\n> const alpha = 1;\n> ```\n",
    ]) {
      const tree = markdownLanguage.parser.parse(doc);
      const at = doc.indexOf("alpha") + 2;
      const r = growFrom(doc, readBlocks(doc, tree), at, at, none, (p) => proseAt(tree, p));
      expect(r && doc.slice(r[0], r[1])).not.toBe("alpha");
      expect(r && doc.slice(r[0], r[1]).length).toBeGreaterThan("alpha".length);
    }
    const prose = "- item words\n";
    const t = markdownLanguage.parser.parse(prose);
    expect(proseAt(t, 3)).toBe(true);
  });
  test("a known mixed name joins from either of its characters", () => {
    const known: Known = (n) => n === "阿Q";
    expect(word("读阿Q的故事", 1, known)).toBe("阿Q");
    expect(word("读阿Q的故事", 2, known)).toBe("阿Q");
  });
});
