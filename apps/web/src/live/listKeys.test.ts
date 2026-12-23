import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { codeFolding, ensureSyntaxTree, foldEffect, foldedRanges } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  backspaceLayer,
  backspaceRule,
  deleteJoin,
  enterEmpty,
  enterFolded,
  enterRule,
  plainLine,
} from "./listKeys.ts";
import { listMarks } from "./listMarks.ts";

/** Apply a key's change to a text with the caret at `|`; the result with its caret at `|`. */
function press(make: (s: EditorState) => TransactionSpec | null, marked: string): string | null {
  const at = marked.indexOf("|");
  const doc = marked.replace("|", "");
  const state = EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [markdown({ base: markdownLanguage }), listMarks(true)],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const spec = make(state);
  if (!spec) return null;
  const next = state.update(spec).state;
  const head = next.selection.main.head;
  const text = next.doc.toString();
  return `${text.slice(0, head)}|${text.slice(head)}`;
}

describe("Backspace on an empty item first under the properties (19 November 2026)", () => {
  it("takes only the marker, never the properties' closing ---", () => {
    const fm = "---\ntags: [x]\n---\n";
    expect(press(backspaceLayer, `${fm}- |`)).toBe(`${fm}|`);
    expect(press(backspaceLayer, `${fm}-|`)).toBe(`${fm}|`);
    expect(press(backspaceLayer, `${fm}\n- |`)).toBe(`${fm}|`);
  });
});

describe("Enter on an empty item (section 3.3)", () => {
  const enter = (s: string) => press(enterEmpty, s);
  it("goes out one level, at the list above's marker; a bullet under numbers becomes the next number, and the numbers after count on", () => {
    expect(enter("- a\n\t- |")).toBe("- a\n- |");
    expect(enter("* a\n\t- |")).toBe("* a\n* |");
    expect(enter("1. a\n\t- |\n2. b")).toBe("1. a\n2. |\n3. b");
    expect(enter("- a\n\t- b\n\t\t- |")).toBe("- a\n\t- b\n\t- |");
    // A nested task stays a task.
    expect(enter("- a\n\t- [ ] |")).toBe("- a\n- [ ] |");
    // In a quote.
    expect(enter("> - a\n> \t- |")).toBe("> - a\n> - |");
  });
  it("at the top level leaves the list, with the blank line Markdown needs, and one before words below", () => {
    expect(enter("- a\n- |")).toBe("- a\n\n|");
    expect(enter("- a\n- |\ntext")).toBe("- a\n\n|\n\ntext");
    expect(enter("- [ ] a\n- [ ] |")).toBe("- [ ] a\n\n|");
  });
  it("splits a list between two items; a numbered one with a blank below too, counting on from where the first part stopped", () => {
    expect(enter("- a\n- |\n- c")).toBe("- a\n\n|\n- c");
    expect(enter("1. a\n2. |\n3. c")).toBe("1. a\n\n|\n\n2. c");
  });
  it("in a quote keeps the line in the quote, with a quoted blank line above", () => {
    expect(enter("> - a\n> - |")).toBe("> - a\n>\n> |");
  });
  it("does nothing on an item with words, or anywhere else", () => {
    expect(enter("- a|")).toBeNull();
    expect(enter("text|")).toBeNull();
  });
});

describe("Backspace at an item's words start (section 3.4, decision L1)", () => {
  const back = (s: string) => press(backspaceLayer, s);
  it("makes the words a plain line of the item above, at the top level without moving them", () => {
    expect(back("- a\n- |b")).toBe("- a\n  |b");
    expect(back("- a\n\t- |b")).toBe("- a\n  |b");
    expect(back("- p\n\t- |a")).toBe("- p\n  |a");
  });
  it("under an item with items under it, joins the last of them", () => {
    expect(back("- a\n\t- x\n- |b")).toBe("- a\n\t- x\n\t  |b");
  });
  it("brings the items under it up one level, under the item that holds the line", () => {
    expect(back("- a\n\t- |b\n\t\t- c")).toBe("- a\n  |b\n\t- c");
  });
  it("puts numbers right after it", () => {
    expect(back("1. a\n2. |b\n3. c")).toBe("1. a\n   |b\n2. c");
  });
  it("at a top-level list's first item makes a paragraph, apart from what is above, the rest still a list", () => {
    expect(back("- |a\n- b")).toBe("|a\n- b");
    expect(back("* x\n\n- |a")).toBe("* x\n\n|a");
    expect(back("text\n- |a")).toBe("text\n\n|a");
    expect(back("1. |a\n2. b")).toBe("|a\n1. b");
    expect(back("3. |a\n4. b")).toBe("|a\n\n3. b");
  });
  it("on an empty item takes the line, the caret to the end of the line above", () => {
    expect(back("- a\n- |\n- c")).toBe("- a|\n- c");
    expect(back("1. a\n2. |\n3. c")).toBe("1. a|\n2. c");
  });
  it("leaves a task's box to the box's own rule, and anywhere but the words start alone", () => {
    expect(back("- [ ] |a")).toBeNull();
    expect(back("- a|b")).toBeNull();
    expect(back("text\n|x")).toBeNull();
  });
});

describe("Delete at an item's end, and Shift-Enter", () => {
  it("Delete joins the next item's words, its marker going with the line break, numbers put right", () => {
    expect(press(deleteJoin, "- a|\n- b")).toBe("- a|b");
    expect(press(deleteJoin, "1. a|\n2. b\n3. c")).toBe("1. a|b\n2. c");
    expect(press(deleteJoin, "- a|\ntext")).toBeNull();
  });
  it("Shift-Enter writes a plain line of the item at its own indent", () => {
    expect(press(plainLine, "- a|")).toBe("- a\n  |");
    expect(press(plainLine, "- a\n\t- b|")).toBe("- a\n\t- b\n\t  |");
    expect(press(plainLine, "10. a|")).toBe("10. a\n    |");
    expect(press(plainLine, "> - a|")).toBe("> - a\n>   |");
    expect(press(plainLine, "text|")).toBeNull();
  });
});

/** The same with a caret at every `|`. */
function pressAll(make: (s: EditorState) => TransactionSpec | null, marked: string): string | null {
  const parts = marked.split("|");
  const heads: number[] = [];
  let at = 0;
  for (const p of parts.slice(0, -1)) {
    at += p.length;
    heads.push(at);
  }
  const state = EditorState.create({
    doc: parts.join(""),
    selection: EditorSelection.create(heads.map((h) => EditorSelection.cursor(h))),
    extensions: [
      markdown({ base: markdownLanguage }),
      listMarks(true),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const spec = make(state);
  if (!spec) return null;
  const next = state.update(spec).state;
  let text = next.doc.toString();
  for (const r of [...next.selection.ranges].reverse())
    text = `${text.slice(0, r.head)}|${text.slice(r.head)}`;
  return text;
}

describe("a plain line of an item joins the line above in one press (try, 11 November 2026)", () => {
  it("Backspace at its words start takes the line break and the whole indent", () => {
    const back = (x: string) => press(backspaceLayer, x);
    expect(back("1. one\n\t1. one\n\t   |two\n\t2. three")).toBe(
      "1. one\n\t1. one|two\n\t2. three",
    );
    expect(back("- a\n  |b")).toBe("- a|b");
    expect(back("- a\n\t- b\n\t\t- c\n\t\t  |d")).toBe("- a\n\t- b\n\t\t- c|d");
    expect(back("- [ ] a\n      |b")).toBe("- [ ] a|b");
    expect(back("- a\n  b\n  |c")).toBe("- a\n  b|c");
    expect(back("> - a\n>   |b")).toBe("> - a|b");
    // An empty plain line goes whole.
    expect(back("- a\n  |")).toBe("- a|");
  });
  it("leaves the key to the editor where an ordinary Backspace already does it, or outside a list", () => {
    const back = (x: string) => press(backspaceLayer, x);
    expect(back("- a\n|b")).toBeNull();
    expect(back("- a\n  b|c")).toBeNull();
    expect(back("text\n  |b")).toBeNull();
    expect(back("- a\n\n  |b")).toBeNull();
  });
  it("Delete at the end of the line above does the same", () => {
    const del = (x: string) => press(deleteJoin, x);
    expect(del("1. one\n\t1. one|\n\t   two\n\t2. three")).toBe("1. one\n\t1. one|two\n\t2. three");
    expect(del("- [ ] a|\n      b")).toBe("- [ ] a|b");
    expect(del("- a\n  b|\n  c")).toBe("- a\n  b|c");
    expect(del("- a|\ntext")).toBeNull();
    expect(del("- a|\n  ")).toBeNull();
  });
  it("with several cursors, each joins its own line, in one change", () => {
    expect(pressAll(backspaceRule, "- a\n  |b\n- c\n  |d")).toBe("- a|b\n- c|d");
  });
});

describe("in a quote, the quote marks between items", () => {
  it("Backspace finds the item above past the quote marks", () => {
    expect(press(backspaceLayer, "> - a\n> - |b")).toBe("> - a\n>   |b");
    expect(press(backspaceLayer, "> 1. a\n> 2. |b\n> 3. c")).toBe("> 1. a\n>    |b\n> 2. c");
  });
  it("Enter splits a quoted list between two items", () => {
    expect(press(enterEmpty, "> - a\n> - |\n> - c")).toBe("> - a\n>\n> |\n> - c");
  });
});

describe("several cursors (section 3.4): one change, each cursor its own rule", () => {
  it("each cursor at a words start takes its own layer", () => {
    expect(pressAll(backspaceRule, "- a\n- |b\n- |c")).toBe("- a\n  |b\n  |c");
  });
  it("a cursor anywhere else deletes a character", () => {
    expect(pressAll(backspaceRule, "- a|x\n- |b")).toBe("- |x\n  |b");
  });
  it("with no cursor at a words start, the key is left to the editor", () => {
    expect(pressAll(backspaceRule, "- ab|\n- cd|")).toBeNull();
  });
  it("Enter on several empty nested items takes each out a level", () => {
    expect(pressAll(enterRule, "- a\n\t- |\n- b\n\t- |")).toBe("- a\n- |\n- b\n- |");
  });
  it("two cursors in one numbered list each take their layer, the numbers put right once", () => {
    expect(pressAll(backspaceRule, "1. a\n2. |b\n3. |c\n4. d")).toBe("1. a\n   |b\n   |c\n2. d");
  });
});

describe("an item's own items keep their level (review findings)", () => {
  it("Delete joining an item brings its items under this one, at their level", () => {
    expect(press(deleteJoin, "- a|\n\t- b\n\t\t- c")).toBe("- a|b\n\t- c");
    expect(press(deleteJoin, "- a|\n  - b\n    - c")).toBe("- a|b\n  - c");
  });
  it("Enter on an empty item with items under it takes them out with it", () => {
    expect(press(enterEmpty, "- p\n\t- |\n\t\t- x")).toBe("- p\n- |\n\t- x");
    expect(press(enterEmpty, "- a\n- |\n\t- x")).toBe("- a\n\n|\n\n- x");
  });
  it("Backspace with a deeper item above keeps the item's items beside that one", () => {
    expect(press(backspaceLayer, "- a\n\t- x\n- |b\n\t- c")).toBe("- a\n\t- x\n\t  |b\n\t- c");
  });
  it("Backspace on an empty item with items under it takes the line, the items staying put", () => {
    expect(press(backspaceLayer, "- a\n- |\n\t- x")).toBe("- a|\n\t- x");
  });
  it("a number that grows a digit moves its items with its words", () => {
    expect(press(enterEmpty, "8. p\n   - |\n9. q\n   - child")).toBe(
      "8. p\n9. |\n10. q\n    - child",
    );
  });
  it("a line that is only a dash inside code in an item is never taken for an item", () => {
    expect(press(enterEmpty, "- a\n  ```yaml\n  steps:\n    -|\n  ```")).toBeNull();
  });
  it("the first item's words take no blank line under a heading", () => {
    expect(press(backspaceLayer, "# Title\n- |a\n- b")).toBe("# Title\n|a\n- b");
    expect(press(backspaceLayer, "Words\n- |a\n- b")).toBe("Words\n\n|a\n- b");
  });
});

describe("Codex review findings", () => {
  it("Backspace at a quoted first item under words writes one quoted blank line", () => {
    expect(press(backspaceLayer, "> text\n> - |a")).toBe("> text\n>\n> |a");
  });
  it("Enter with a cursor in plain words and one on an empty item does both", () => {
    expect(pressAll(enterRule, "text|\n\n- a\n- |")).toBe("text\n|\n\n- a\n\n|");
  });
});

describe("Enter on a folded item (8 December 2026: a blank row and an indented line with no box)", () => {
  /** The text with « and » round the folded part and `|` for the caret; Enter by the editor's rule. */
  function enter(marked: string): string | null {
    const bare = (t: string) => t.replace("«", "").replace("»", "");
    const from = marked.replace("|", "").indexOf("«");
    const to = marked.replace("|", "").indexOf("»") - 1;
    const at = bare(marked).indexOf("|");
    const doc = bare(marked).replace("|", "");
    const start = EditorState.create({
      doc,
      selection: { anchor: at },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), codeFolding()],
    });
    ensureSyntaxTree(start, start.doc.length, 5000);
    const state = start.update({ effects: foldEffect.of({ from, to }) }).state;
    const spec = enterRule(state);
    if (!spec) return null;
    const next = state.update(spec).state;
    const head = next.selection.main.head;
    const text = next.doc.toString();
    return `${text.slice(0, head)}|${text.slice(head)}`;
  }
  it("a task: a new task at its level after the folded block, before or after the …", () => {
    expect(enter("- [ ] plan|«\n\t- [ ] one\n\t- [ ] two»\n- [ ] next")).toBe(
      "- [ ] plan\n\t- [ ] one\n\t- [ ] two\n- [ ] |\n- [ ] next",
    );
    expect(enter("- [ ] plan«\n\t- [ ] one\n\t- [ ] two»|")).toBe(
      "- [ ] plan\n\t- [ ] one\n\t- [ ] two\n- [ ] |",
    );
  });
  it("a bullet, a nested item, a done task and a numbered item keep their kind and level", () => {
    expect(enter("- a|«\n  - b»")).toBe("- a\n  - b\n- |");
    expect(enter("- top\n\t- a|«\n\t\t- b»\n- end")).toBe("- top\n\t- a\n\t\t- b\n\t- |\n- end");
    expect(enter("- [x] done|«\n\t- [ ] b»")).toBe("- [x] done\n\t- [ ] b\n- [ ] |");
    expect(enter("1. a|«\n\t- b»\n2. c")).toBe("1. a\n\t- b\n2. |\n3. c");
    expect(enter("> - a|«\n> \t- b»")).toBe("> - a\n> \t- b\n> - |");
    // Numbers in a quote count on, and a number grown wider moves what is under it.
    expect(enter("> 1. a|«\n>    - b»\n> 2. c")).toBe("> 1. a\n>    - b\n> 2. |\n> 3. c");
    expect(enter("8. a|«\n   - x»\n9. c\n   - d")).toBe("8. a\n   - x\n9. |\n10. c\n    - d");
  });
  it("with folds inside folds, the outermost one at the caret decides", () => {
    const doc = "- a\n\t- b\n\t\t- c\n- d";
    const start = EditorState.create({
      doc,
      selection: { anchor: "- a\n\t- b\n\t\t- c".length },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), codeFolding()],
    });
    ensureSyntaxTree(start, start.doc.length, 5000);
    const inner = { from: "- a\n\t- b".length, to: "- a\n\t- b\n\t\t- c".length };
    const outer = { from: "- a".length, to: inner.to };
    // Folded as a person would: the inner item first, then the one around it.
    const one = start.update({ effects: foldEffect.of(inner) }).state;
    const state = one.update({ effects: foldEffect.of(outer) }).state;
    const next = state.update(enterRule(state) ?? {}).state;
    expect(next.doc.toString()).toBe("- a\n\t- b\n\t\t- c\n- \n- d");
  });
  it("the block stays folded", () => {
    const doc = "- [ ] plan\n\t- [ ] one\n- [ ] next";
    const start = EditorState.create({
      doc,
      selection: { anchor: "- [ ] plan".length },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), codeFolding()],
    });
    ensureSyntaxTree(start, start.doc.length, 5000);
    const fold = { from: "- [ ] plan".length, to: "- [ ] plan\n\t- [ ] one".length };
    const state = start.update({ effects: foldEffect.of(fold) }).state;
    const spec = enterRule(state);
    expect(spec).not.toBeNull();
    const next = state.update(spec ?? {}).state;
    const kept: { from: number; to: number }[] = [];
    foldedRanges(next).between(0, next.doc.length, (from, to) => {
      kept.push({ from, to });
    });
    expect(kept).toEqual([fold]);
  });
  it("leaves a line with no fold to the rules as they were", () => {
    expect(enterFolded(EditorState.create({ doc: "- a" }))).toBeNull();
  });
});
