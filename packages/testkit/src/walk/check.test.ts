import fc from "fast-check";
import { expect, test } from "vitest";
import { cellText, checkSaved, checkUndo, sameEdit } from "./check.ts";
import type { Step } from "./steps.ts";

const at = (ch: number, line = 1) => ({ line, ch });
const type = (text: string, ch = 0, line = 1): Step => ({
  kind: "type",
  text,
  at: at(ch, line),
  line,
});
const honest: [string, Step[], string][] = [
  ["", [type("hello")], "hello"],
  ["a cat", [type("sleepy ", 2)], "a sleepy cat"],
  ["world", [{ kind: "paste", at: at(0), line: 1, text: "hello\n" }], "hello\nworld"],
  [
    "",
    [{ kind: "ime", at: at(0), line: 1, composing: ["n", "ni", "nihao"], commit: "你好" }],
    "你好",
  ],
  [
    "",
    [
      type("hello"),
      { kind: "select", line: 1, anchor: at(0), head: at(5) },
      { kind: "key", line: 1, key: "Backspace" },
    ],
    "",
  ],
  [
    "old words",
    [{ kind: "select", line: 1, anchor: at(0), head: at(3) }, type("new")],
    "new words",
  ],
  ["", [type("hello"), { kind: "key", line: 1, key: "Backspace", at: at(5) }], "hell"],
  ["", [type("hello"), { kind: "undo", line: 1 }, { kind: "redo", line: 1 }], "hello"],
  ["before\nkeep", [type("new\n")], "new\nbefore\nkeep"],
  ["words", [{ kind: "lineStart", line: 1, mark: "# ", op: "type" }], "# words"],
  ["# words", [{ kind: "lineStart", line: 1, mark: "# ", op: "delete" }], "words"],
  [
    "- first",
    [{ kind: "key", at: at(7), line: 1, key: "Enter" }, type("next", 2, 2)],
    "- first\n- next",
  ],
];
test.each(honest)("honest saved text %#", (before, steps, after) => {
  expect(checkSaved(before, steps, after)).toEqual([]);
});

test("reports a lost word, doubled word, unasked mark and untouched-line change", () => {
  const before = "start\nkeep exactly\nend";
  const steps = [type("hello ")];
  for (const after of [
    "start\nkeep exactly\nend",
    "hello hello start\nkeep exactly\nend",
    "# hello start\nkeep exactly\nend",
    "hello start\nkeep wrongly\nend",
  ]) {
    expect(checkSaved(before, steps, after).length).toBeGreaterThan(0);
  }
  expect(checkSaved("", [type("hello hello")], "hello").some((p) => p.rule === "words")).toBe(true);
  expect(checkSaved("hello", [type("hello ")], "hello").some((p) => p.rule === "words")).toBe(true);
  expect(
    checkSaved("", [{ kind: "ime", line: 1, at: at(0), composing: ["ni"], commit: "你好" }], "你")
      .length,
  ).toBeGreaterThan(0);
});

test("invariants allow changed spacing rather than demanding exact replay", () => {
  expect(checkSaved("", [type("hello world")], "hello  world")).toEqual([]);
  expect(checkSaved("left\nright", [type("x ")], "x left\nwrong").length).toBeGreaterThan(0);
});

test("undo compares exact bytes, including BOM and every line ending", () => {
  fc.assert(
    fc.property(fc.string(), (s) => {
      const before = `\uFEFF${s}\r\nlast\n`;
      expect(checkUndo(before, before)).toEqual([]);
      expect(checkUndo(before, before.slice(1)).length).toBeGreaterThan(0);
      expect(checkUndo(before, before.replaceAll("\r\n", "\n")).length).toBeGreaterThan(0);
    }),
    { seed: 18, numRuns: 40 },
  );
});

test("cellText reads escaped pipes, Chinese and ragged rows, skipping fences", () => {
  const doc =
    "```md\n| fake |\n| --- |\n```\n\n| 名字 | 值 |\n| --- | --- |\n| 茶\\|叶 | 一 | extra |\n| 空 |\n\nA | B\n--- | ---\nx | y";
  expect(cellText(doc, 0, 0, 0)).toBe("名字");
  expect(cellText(doc, 0, 1, 0)).toBe("茶|叶");
  expect(cellText(doc, 0, 1, 2)).toBe("extra");
  expect(cellText(doc, 0, 2, 1)).toBe("");
  expect(cellText(doc, 1, 1, 1)).toBe("y");
  expect(cellText(doc, 10, 0, 0)).toBe("");
});

test("sameEdit compares the edit, not surrounding text or table escaping", () => {
  expect(sameEdit("left tea right", "left 茶|叶 right", "tea", "茶\\|叶")).toEqual([]);
  expect(sameEdit("abc", "abXc", "abc", "abXc")).toEqual([]);
  expect(sameEdit("tea", "茶", "tea", "茶茶").length).toBeGreaterThan(0);
  expect(sameEdit("tea", "tea", "tea", "coffee").length).toBeGreaterThan(0);
});

test("word obligations survive repeated edits and catch a deleted word left behind", () => {
  const steps: Step[] = [
    type("hello"),
    { kind: "select", line: 1, anchor: at(0), head: at(5) },
    type("world"),
  ];
  expect(checkSaved("", steps, "world")).toEqual([]);
  expect(checkSaved("", steps, "hello world").some((p) => p.rule === "words")).toBe(true);
  expect(checkSaved("", [type("hello"), type(" world", 5)], "hello  world")).toEqual([]);
});

test("word obligations keep unchanged words on a touched line", () => {
  expect(checkSaved("keep this", [type("hello ")], "hello").some((p) => p.rule === "words")).toBe(
    true,
  );
});

test("table source handles even backslashes, unpiped ragged rows and properties", () => {
  const doc =
    "---\ntitle: a | b\n---\n\n| A | B |\n| --- | --- |\n| a\\\\| b |\nragged\n\n| C |\n| --- |\n| c |";
  expect(cellText(doc, 0, 0, 0)).toBe("A");
  expect(cellText(doc, 0, 1, 0)).toBe("a\\\\");
  expect(cellText(doc, 0, 2, 0)).toBe("ragged");
  expect(cellText(doc, 0, 2, 1)).toBe("");
  expect(cellText(doc, 1, 1, 0)).toBe("c");
});

test("sameEdit notices an insertion at a different place in identical starting text", () => {
  expect(sameEdit("abc", "Xabc", "abc", "abcX").length).toBeGreaterThan(0);
});

test("properties containing table-looking YAML are not tables", () => {
  expect(
    cellText("\uFEFF---\ntitle: |\n  ---\n  words\n---\n\n| A |\n| --- |\n| B |", 0, 0, 0),
  ).toBe("A");
});

test("navigation alone cannot author a trailing blank line", () => {
  expect(
    checkSaved("one\ntwo", [{ kind: "key", line: 2, key: "Meta+ArrowDown" }], "one\ntwo\n").length,
  ).toBeGreaterThan(0);
});

test("list Tab indents the line without splitting the word at the caret", () => {
  expect(
    checkSaved("- first", [{ kind: "key", line: 1, at: at(3), key: "Tab" }], "  - first"),
  ).toEqual([]);
});

test("Enter at a list's start moves the whole item before a later insertion", () => {
  expect(
    checkSaved(
      "- first",
      [{ kind: "key", line: 1, at: at(0), key: "Enter" }, type("X", 4, 2)],
      "\n- fiXrst",
    ),
  ).toEqual([]);
});

test("a note's line endings turned from CRLF to LF, or back, is a problem of its own (Claude review)", () => {
  const rule = (before: string, after: string) =>
    checkSaved(before, [type("x", 0, 2)], after).filter((p) => p.rule === "endings");
  expect(rule("a\r\nb\r\n", "a\r\nxb\r\n")).toEqual([]);
  expect(rule("a\r\nb\r\n", "a\nxb\n")).toHaveLength(1);
  expect(rule("a\r\nb\r\n", "a\r\nxb\n")).toHaveLength(1);
  expect(rule("a\nb\n", "a\r\nxb\r\n")).toHaveLength(1);
});
