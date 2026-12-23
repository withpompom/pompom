import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { moveItems, readBlocks } from "../blocks.ts";
import { listMarks } from "./listMarks.ts";
import { listNumbers, numbersPutRight } from "./listNumbers.ts";

const extensions = (on: boolean) => [
  markdown({ base: markdownLanguage }),
  listMarks(on),
  listNumbers(on),
];

/** Take away the text from `from` to `to` (inclusive of `to`), as a cut does; the text after. */
function take(text: string, from: string, to: string, on = true, userEvent = "delete.cut") {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a) + to.length;
  let state = EditorState.create({
    doc: text,
    selection: EditorSelection.range(a, b),
    extensions: extensions(on),
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  state = state.update({ changes: { from: a, to: b }, userEvent }).state;
  return state.doc.toString();
}

/** A text after a move of items, with the numbers put right as the block mover does. */
function moved(text: string, start: number, to: number) {
  const before = EditorState.create({ doc: text, extensions: extensions(true) });
  ensureSyntaxTree(before, text.length, 5000);
  const list = readBlocks(text)[0]?.list;
  if (!list) throw new Error("no list");
  const m = moveItems(text, list, start, start, to);
  if (!m) throw new Error("no move");
  let s = 0;
  while (text[s] === m.text[s]) s++;
  let e = 0;
  while (e < text.length - s && text[text.length - 1 - e] === m.text[m.text.length - 1 - e]) e++;
  const changes = before.changes({
    from: s,
    to: text.length - e,
    insert: m.text.slice(s, m.text.length - e),
  });
  const after = before.update({ changes }).state;
  return after.update({ changes: numbersPutRight(before, after, changes) }).state.doc.toString();
}

const ten = Array.from({ length: 10 }, (_, i) => `${i + 1}. w${i + 1}`).join("\n");

describe("numbers everywhere: a whole item taken away (plan 3.4 and 3.8, step 6)", () => {
  it("a tab that would no longer hold under a narrower number is written in spaces (Codex review)", () => {
    // `10.` becomes `9.`: the child three columns into the words stays three in (a space taken
    // after the tab), not four, which would read as code.
    expect(take("9. a\n10. b\n\t   - child\n", "9. a\n", "9. a\n")).toBe("9. b\n\t  - child\n");
  });
  it("under a child whose tab still holds, its own children stay with it (Codex recheck)", () => {
    expect(take("9. a\n10. parent\n\t- child\n      - grandchild\n", "9. a\n", "9. a\n")).toBe(
      "9. parent\n\t- child\n      - grandchild\n",
    );
  });
  it("takes its line too, and the numbers after it count on (fails without: an empty line, 3 left)", () => {
    expect(take("1. a\n2. b\n3. c", "2. b", "2. b")).toBe("1. a\n2. c");
    expect(take("1. a\n2. b\n3. c", "2. b", "2. b", true, "delete.backward")).toBe("1. a\n2. c");
    // The last item: the line break before it goes.
    expect(take("1. a\n2. b\n3. c", "3. c", "3. c")).toBe("1. a\n2. b");
  });
  it("keeps a custom start when the first item goes", () => {
    expect(take("5. a\n6. b\n7. c", "5. a", "5. a")).toBe("5. b\n6. c");
  });
  it("leaves a list written 1. 1. 1., or out of order, as written", () => {
    expect(take("1. a\n1. b\n1. c", "1. a", "1. a")).toBe("1. b\n1. c");
    expect(take("3. a\n1. b\n7. c", "3. a", "3. a")).toBe("1. b\n7. c");
  });
  it("a number that loses a digit takes its own lines and items with it", () => {
    const text = `${ten}\n    - child\n    more`;
    expect(take(text, "1. w1", "1. w1")).toBe(
      `${Array.from({ length: 9 }, (_, i) => `${i + 1}. w${i + 2}`).join("\n")}\n   - child\n   more`,
    );
  });
  it("takes an item with the items under it, numbers counting on in a nested list too", () => {
    expect(take("1. a\n   1. x\n   2. y\n   3. z\n2. b", "2. y", "2. y")).toBe(
      "1. a\n   1. x\n   2. z\n2. b",
    );
    expect(take("1. a\n   - x\n2. b\n3. c", "1. a", "- x")).toBe("1. b\n2. c");
  });
  it("in a quote", () => {
    expect(take("> 1. a\n> 2. b\n> 3. c", "1. a", "1. a")).toBe("> 1. b\n> 2. c");
  });
  it("a selection across items puts the numbers after it right", () => {
    expect(take("1. aa\n2. bb\n3. cc\n4. dd", "a\n2", "3. c")).toBe("1. ac\n2. dd");
  });
  it("takes a bullet's line too; leaves deletions inside words, and the piece off, as they were", () => {
    expect(take("- a\n- b\n- c", "- b", "- b")).toBe("- a\n- c");
    expect(take("1. ab\n2. cd", "b", "b")).toBe("1. a\n2. cd");
    expect(take("1. a\n2. b\n3. c", "2. b", "2. b", false)).toBe("1. a\n\n3. c");
  });
});

describe("numbers everywhere: review round 1 (step 6)", () => {
  it("takes the line only where the line after can close up: never words joining the item above", () => {
    expect(take("1. a\n2. b\n\npara one\npara two", "2. b", "para one")).toBe("1. a\n\npara two");
    expect(take("1. a\n2. b\nlazy\n3. c", "2. b", "2. b")).toBe("1. a\n\nlazy\n2. c");
    // An item's own children are not taken up into the list above; the numbers still count on.
    expect(take("1. a\n   - x\n2. b", "1. a", "1. a")).toBe("\n   - x\n1. b");
  });
  it("a list under a paragraph that loses its first item counts from 1 again, so it stays a list", () => {
    expect(take("para\n1. a\n2. b\n3. c", "1. a", "1. a")).toBe("para\n1. b\n2. c");
  });
  it("a cut with no selection, the caret's whole line, puts the numbers right", () => {
    const text = "1. a\n2. b\n3. c";
    let state = EditorState.create({
      doc: text,
      selection: { anchor: 7 },
      extensions: extensions(true),
    });
    ensureSyntaxTree(state, text.length, 5000);
    state = state.update({ changes: { from: 5, to: 10 }, userEvent: "delete.cut" }).state;
    expect(state.doc.toString()).toBe("1. a\n2. c");
  });
});

describe("numbers everywhere: moves of mixed widths (plan 3.8, step 6)", () => {
  it("each place keeps its number, and the widths that change move the item's lines (fails without: 10 moves with its item)", () => {
    const text = `${ten.replace("10. w10", "10. w10\n    - under ten")}`;
    // 10 to the top: it is 1 now, its child under its words; the rest count on.
    expect(moved(text, 9, 0)).toBe(
      `1. w10\n   - under ten\n${Array.from({ length: 9 }, (_, i) => `${i + 2}. w${i + 1}`).join("\n")}`,
    );
  });
  it("a list out of order keeps its numbers with its items", () => {
    expect(moved("3. a\n10. b\n1. c", 1, 0)).toBe("10. b\n3. a\n1. c");
  });
});
