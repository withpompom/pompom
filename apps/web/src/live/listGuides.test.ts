import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { wordEdit } from "./listGuides.ts";

/** Whether replacing [from, to) of `doc` with `insert` only edits words. */
function words(doc: string, from: number, to: number, insert: string): boolean {
  const before = EditorState.create({ doc });
  const tr = before.update({ changes: { from, to, insert } });
  return wordEdit(before, tr.changes, tr.state);
}

describe("guides mapped, not found again, while typing in words (plan, section 8)", () => {
  it("a letter typed or deleted inside an item's words is a word edit", () => {
    expect(words("- a\n\t- bc", 8, 8, "x")).toBe(true);
    expect(words("- a\n\t- bc", 8, 9, "")).toBe(true);
    expect(words("> - a\n>   - bc", 13, 13, "世界")).toBe(true);
    expect(words("- [ ] ab", 7, 7, "x")).toBe(true);
  });
  it("a change at a words start, in a prefix, across lines, or leaving a rule-like line is not", () => {
    // At the words start: `- - a` would be a nested list.
    expect(words("- a\n\t- bc", 7, 7, "- ")).toBe(false);
    expect(words("- a\n\t- bc", 4, 4, "\t")).toBe(false);
    expect(words("- a\n- b", 2, 2, "x\n")).toBe(false);
    expect(words("- a\n- b", 3, 4, "")).toBe(false);
    expect(words("- a\n  b-", 7, 8, "")).toBe(true);
    expect(words("- a\n  --", 7, 7, "-")).toBe(false);
    // Words that start like a marker or a fence (Codex recheck): `- -a`, a third `~`.
    expect(words("- - a\n    - b", 3, 4, "")).toBe(false);
    expect(words("- p\n  ~~\n  - child", 8, 8, "~")).toBe(false);
  });
});
