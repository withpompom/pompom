import { history, isolateHistory, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { codeFolding, ensureSyntaxTree, foldEffect, foldedRanges } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { blockIdGuard } from "./blockIds.ts";
import {
  backspaceLayer,
  backspaceRule,
  deleteJoin,
  enterEmpty,
  enterFolded,
  enterRule,
  itemAbove,
  listKeys,
  plainLine,
} from "./listKeys.ts";
import { listMarks } from "./listMarks.ts";
import { listNumbers } from "./listNumbers.ts";
import { showSource } from "./listSource.ts";
import { parsed } from "./parsedForTests.ts";

/** Apply a key's change to a text with the caret at `|`; the result with its caret at `|`. */
function press(make: (s: EditorState) => TransactionSpec | null, marked: string): string | null {
  const at = marked.indexOf("|");
  const doc = marked.replace("|", "");
  let state = EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [markdown({ base: markdownLanguage }), listMarks(true)],
  });
  state = parsed(state);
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

describe("Backspace never puts an item's words into an empty item above (28 November 2026)", () => {
  const back = (x: string) => press(backspaceLayer, x);
  it("at the top level, below empty items: the words leave the list as a paragraph", () => {
    expect(back("- [ ] a\n- [ ] \n- [ ] \n- |words\n  more")).toBe(
      "- [ ] a\n- [ ] \n- [ ] \n\n|words\nmore",
    );
    expect(back("- a\n- \n- |words")).toBe("- a\n- \n\n|words");
    // The numbers after still count from where they started, kept apart from the words.
    expect(back("1. a\n2. \n3. |words\n4. b")).toBe("1. a\n2. \n\n|words\n\n3. b");
  });
  it("nested: the nearest item above with words holds them, apart by a blank line", () => {
    expect(back("- a\n  - \n  - |words")).toBe("- a\n  - \n\n  |words");
    expect(back("- a\n  - b\n    - \n  - |words")).toBe("- a\n  - b\n    - \n\n    |words");
  });
  it("first under an empty item: never that item's words either (Claude's review)", () => {
    expect(back("- [ ] \n  - |words")).toBe("- [ ] \n\n|words");
    expect(back("- a\n  - \n    - |words")).toBe("- a\n  - \n\n  |words");
  });
  it("a loose list gets no second blank line; an item with words on a later line holds them (Claude's review)", () => {
    expect(back("- a\n  - \n\n  - |words")).toBe("- a\n  - \n\n  |words");
    expect(back("- \n  para\n- |words")).toBe("- \n  para\n  |words");
  });
  it("in a quote, the blank line is quoted", () => {
    expect(back("> - a\n>   - \n>   - |words")).toBe("> - a\n>   - \n>\n>   |words");
  });
  it("an item above with words holds them as before", () => {
    expect(back("- a\n- |words")).toBe("- a\n  |words");
  });
  it("in a quote, first under an empty item: the next line's quote mark is not words of its own (E's review)", () => {
    expect(back("> - \n>   - |words")).toBe("> - \n>\n> |words");
    expect(back("> - \n>   - \n>   - |words")).toBe("> - \n>   - \n>\n> |words");
    expect(back("> - a\n>   - \n>     - |words")).toBe("> - a\n>   - \n>\n>   |words");
  });
  it("nested under empty items only, with items after: the empty item goes, so no other moves a level and the key is never dead (Desk, 14 December 2026)", () => {
    expect(back("- \n  - |words\n  - b")).toBe("- |words\n  - b");
    expect(back("1. \n   1. |words\n   2. b")).toBe("1. |words\n   1. b");
    expect(back("- \n  - \n    - |words\n  - b")).toBe("- \n  - |words\n  - b");
    expect(back("> - \n>   - |words\n>   - b")).toBe("> - |words\n>   - b");
    // Never the empty one's box: the words were no task.
    expect(back("- [ ] \n  - |words\n  - b")).toBe("- |words\n  - b");
    // The items under the words come along.
    expect(back("- a\n- \n  - |words\n    - child\n  - b")).toBe("- a\n- |words\n  - child\n  - b");
    // With nothing after it in a nested list, the words still leave the list, and a later
    // top-level item stays at the top level.
    expect(back("- \n  - |words\n- b")).toBe("- \n\n|words\n- b");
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
  let state = EditorState.create({
    doc: parts.join(""),
    selection: EditorSelection.create(heads.map((h) => EditorSelection.cursor(h))),
    extensions: [
      markdown({ base: markdownLanguage }),
      listMarks(true),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  state = parsed(state);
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
  it("Backspace on an emptied first nested item with items under it takes the line, no blank line left (3 December 2026)", () => {
    // Left as an empty plain line of the parent, the line was a blank line in the list: Markdown
    // read the list as loose, drawn with a tall gap above the items and another below them.
    expect(press(backspaceLayer, "- [ ] Task\n  - |\n    - one\n    - two\n- Still")).toBe(
      "- [ ] Task|\n  - one\n  - two\n- Still",
    );
    expect(press(backspaceLayer, "- [ ] Task\n  -|\n    - one\n  - Still")).toBe(
      "- [ ] Task|\n  - one\n  - Still",
    );
    expect(press(backspaceLayer, "- p\n\t- |\n\t\t- x\n\t- y")).toBe("- p|\n\t- x\n\t- y");
    expect(press(backspaceLayer, "1. Task\n   1. |\n      - one\n   2. Still")).toBe(
      "1. Task|\n   - one\n   1. Still",
    );
    expect(press(backspaceLayer, "> - a\n>   - |\n>     - x")).toBe("> - a|\n>   - x");
    // Spaces after an empty marker do not move its items further (review).
    expect(press(backspaceLayer, "- a\n  -  |\n    - x")).toBe("- a|\n  - x");
  });
  it("one Cmd-Z puts back the emptied item's line and its items' indent (review)", () => {
    const marked = "- [ ] Task\n  - |\n    - one\n    - two\n- Still";
    const doc = marked.replace("|", "");
    const state = EditorState.create({
      doc,
      selection: { anchor: marked.indexOf("|") },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), history()],
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const spec = backspaceLayer(state);
    expect(spec).not.toBeNull();
    let now = state.update(spec as TransactionSpec).state;
    // The whole line goes and the items move up one level (fails without the fix: an empty
    // plain line of the parent stays) ...
    expect(now.doc.toString()).toBe("- [ ] Task\n  - one\n  - two\n- Still");
    // ... and one Cmd-Z, through the editor's own history, puts back the very same text.
    undo({
      state: now,
      dispatch: (tr) => {
        now = tr.state;
      },
    });
    expect(now.doc.toString()).toBe(doc);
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

describe("Backspace past empty items and paragraphs (Gemini's review, 14 December 2026)", () => {
  const back = (x: string) => press(backspaceLayer, x);
  it("takes the empty item above when an item after it, deep under empty ones, would change level", () => {
    expect(back("- a\n  - \n    - |words\n    - b")).toBe("- a\n  - |words\n    - b");
    expect(back("- a\n  - \n    - \n      - |words\n      - b")).toBe(
      "- a\n  - \n    - |words\n      - b",
    );
    // One beside it at the level of the words' own item stays where it is.
    expect(back("- a\n  - \n  - |words\n  - b")).toBe("- a\n  - \n\n  |words\n  - b");
  });
  it("brings the item's own items along to the level of its words", () => {
    expect(back("- a\n\t- \n\t- |words\n\t\t- child")).toBe("- a\n\t- \n\n  |words\n\t- child");
    expect(back("- a\n  - \n    - \n    - |words\n      - child")).toBe(
      "- a\n  - \n    - \n\n  |words\n  - child",
    );
  });
  it("keeps a numbered list after the words apart from them", () => {
    expect(back("- a\n\n  1. \n  2. |words\n  3. b\n  4. c")).toBe(
      "- a\n\n  1. \n\n  |words\n\n  2. b\n  3. c",
    );
  });
  it("keeps the numbered item after the one it sits in a list item", () => {
    expect(back("1. \n   1. |words\n2. b")).toBe("1. \n\n|words\n\n2. b");
  });
  it("never joins the paragraph under an item without words to the words above", () => {
    expect(back("- a\n  - |\n    para")).toBe("- a\n  |\n  para");
    expect(back("- a\n- |\n  para\n- c")).toBe("- a\n  |\n  para\n- c");
    expect(back("- [ ] \n- |\n  para")).toBe("- [ ] \n\n|\npara");
  });
  it("counts an item as empty with any white space after its box, and not with words on its next line", () => {
    expect(back("- [ ]  \n- |words")).toBe("- [ ]  \n\n|words");
    expect(back("- [ ] \n  para\n- |words")).toBe("- [ ] \n  para\n  |words");
    expect(back("- [ ] \n  para\n  - |words\n  - b")).toBe("- [ ] \n  para\n  |words\n  - b");
  });
  it("lifts items to where a marker alone holds them, whatever spaces follow it", () => {
    expect(back("-\n  - |\n    - x")).toBe("-|\n  - x");
    expect(back("-     \n- |\n  - x")).toBe("-     |\n  - x");
    expect(back("-\n  para\n- |words\n  - child")).toBe("-\n  para\n  |words\n  - child");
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
    let start = EditorState.create({
      doc,
      selection: { anchor: at },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), codeFolding()],
    });
    start = parsed(start);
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
    let start = EditorState.create({
      doc,
      selection: { anchor: "- a\n\t- b\n\t\t- c".length },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), codeFolding()],
    });
    start = parsed(start);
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
    let start = EditorState.create({
      doc,
      selection: { anchor: "- [ ] plan".length },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), codeFolding()],
    });
    start = parsed(start);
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

describe("Backspace in lists of every shape keeps every other item an item", () => {
  it("is not stopped by where the parser begins an item under a wider indent", () => {
    expect(press(backspaceLayer, "* Wed\n+ |Fri\n    * after")).toBe("* Wed\n\n|Fri\n  * after");
    expect(press(backspaceLayer, "-\tone\n- |\n\t-\ttwo")).toBe("-\tone|\n\t  -\ttwo");
  });

  it("in an empty item below words: no heading, no item swallowed", () => {
    expect(press(backspaceLayer, "- |w0\n  - \n    - w2")).toBe("|w0\n\n- \n  - w2");
    expect(press(backspaceLayer, "1. |w0\n2. \n3. w2")).toBe("|w0\n\n1. \n2. w2");
  });

  it("in 3,000 made-up lists of every kind: no word, level, rule or paragraph of another item changes", () => {
    let seed = 2026;
    const r = (k: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 16) % k;
    };
    const words = (text: string) => text.match(/[a-z]\d+/g) ?? [];
    /** Each word's block: how deep in lists it is, and the words it shares it with. */
    const read = (doc: string) => {
      const at = new Map<string, { depth: number; beside: string[] }>();
      let code = 0;
      /** The words an item holds, by where its line starts. */
      const holds = new Map<number, string[]>();
      let rules = 0;
      let underlined = false;
      let depth = 0;
      markdownLanguage.parser.parse(doc).iterate({
        enter: (n) => {
          if (n.name === "ListItem") {
            depth++;
            const start = doc.lastIndexOf("\n", n.from - 1) + 1;
            if (!holds.has(start)) holds.set(start, words(doc.slice(n.from, n.to)));
          }
          if (n.name === "HorizontalRule") rules++;
          if (n.name === "CodeBlock") code++;
          if (n.name.startsWith("Setext")) underlined = true;
          if (!/^(Paragraph|Task|CodeBlock|FencedCode|(ATX|Setext)Heading\d)$/.test(n.name)) return;
          const beside = words(doc.slice(n.from, n.to));
          for (const w of beside) if (!at.has(w)) at.set(w, { depth, beside });
        },
        leave: (n) => {
          if (n.name === "ListItem") depth--;
        },
      });
      return { at, code, holds, rules, underlined };
    };
    const wrong: string[] = [];
    let pressed = 0;
    let still = 0;
    for (let i = 0; i < 3000; i++) {
      // Bullets, numbers, or both together; some numbered from 3.
      const kind = r(3);
      const quote = r(6) === 0 ? "> " : "";
      const step = !quote && r(6) === 0 ? "\t" : kind ? "   " : "  ";
      const start = r(4) === 0 ? 3 : 1;
      const count: number[] = [];
      const lines: string[] = [];
      if (r(5) === 0) lines.push(`${quote}t0`);
      for (let k = 0, depth = 0; k < 2 + r(6); k++) {
        depth = k === 0 ? 0 : Math.min(depth + 1, r(4));
        count.length = depth + 1;
        count[depth] = (count[depth] ?? start - 1) + 1;
        const mark = kind === 1 || (kind === 2 && r(2)) ? `${count[depth]}. ` : "- ";
        // An item opened on the same line; a box; nothing after it, or only white space.
        const opened = step !== "\t" && r(10) === 0 ? (r(2) ? "- " : "1. ") : "";
        const box = r(4) === 0 ? "[ ] " : "";
        const own = r(3) === 0 ? (r(4) === 0 ? "  " : "") : `w${k}`;
        lines.push(`${quote}${step.repeat(depth)}${mark}${opened}${box}${own}`);
        // A paragraph, code, a heading, a quote, a list in a quote or a rule under the item.
        const under = `${quote}${step.repeat(depth + 1)}`;
        if (r(5) === 0) {
          if (r(2)) lines.push(quote.trimEnd());
          const blocks = [
            [`p${k}`],
            ["```", `c${k}`, "```"],
            [`# h${k}`],
            [`> q${k}`],
            [`> 3. q${k}`, `> 4. ${r(2) ? `u${k}` : ""}`],
            ["***"],
          ];
          lines.push(...(blocks[r(blocks.length)] ?? []).map((b) => `${under}${b}`));
        }
        if (r(9) === 0) lines.push(quote.trimEnd());
      }
      const doc = lines.join("\n");
      const before = read(doc);
      // A dash alone under words underlines them in Markdown, though it reads as an empty item.
      if (before.underlined) continue;
      let at = 0;
      for (const line of lines) {
        const mark = /^(?:> )?\s*(?:> )?(?:-|\d+\.) (?!\[)/.exec(line);
        const caret = at + (mark?.[0].length ?? 0);
        const inside = before.holds.get(at) ?? [];
        at += line.length + 1;
        const marked = `${doc.slice(0, caret)}|${doc.slice(caret)}`;
        const got = mark && press(backspaceLayer, marked);
        if (!got) continue;
        pressed++;
        if (got === marked) still++;
        const text = got.replace("|", "");
        const after = read(text);
        const own = words(line);
        // What shared a block with the words goes where they go.
        const theirs = before.at.get(own[0] ?? "")?.beside ?? own;
        const moved = [...before.at].some(([w, was]) => {
          const now = after.at.get(w);
          if (theirs.includes(w)) return false;
          // An item's own items and paragraphs may come out with it, never deeper.
          return (
            !now ||
            (inside.includes(w) ? now.depth > was.depth : now.depth !== was.depth) ||
            now.beside.filter((x) => !theirs.includes(x)).length > was.beside.length
          );
        });
        if (
          moved ||
          after.underlined ||
          after.rules !== before.rules ||
          after.code > before.code ||
          `${words(text)}` !== `${words(doc)}`
        )
          wrong.push(`${JSON.stringify(marked)} -> ${JSON.stringify(got)}`);
      }
    }
    expect(wrong.sort((a, b) => a.length - b.length).slice(0, 5)).toEqual([]);
    expect(pressed).toBeGreaterThan(5000);
    // A key that does nothing is a fault of its own: only a few very odd lists may have one.
    expect(still / pressed).toBeLessThan(0.005);
  });
});

describe("Backspace where lists of two kinds, words or quotes are nested (Gemini's second review, 14 December 2026)", () => {
  const back = (x: string) => press(backspaceLayer, x);
  it("never deletes words written under an empty item", () => {
    expect(back("- a\n  - b\n    - \n\n    keep me\n  - |words\n  - c")).toBe(
      "- a\n  - b\n    - \n\n    keep me\n\n    |words\n  - c",
    );
    expect(back("- a\n  - b\n    - \n  - |words\n  - c")).toBe(
      "- a\n  - b\n    - \n\n    |words\n  - c",
    );
  });
  it("is not dead under an empty task with more white space after its box", () => {
    expect(back("- [ ]  \n  - |words\n  - b")).toBe("- |words\n  - b");
    expect(back("- a\n  - b\n    - [ ]  \n  - |words\n  - c")).toBe(
      "- a\n  - b\n    - [ ]  \n\n    |words\n  - c",
    );
  });
  it("under an item opened on another's line, and beside one", () => {
    expect(back("1. - a\n2. |words\n3. b")).toBe("1. - a\n     |words\n2. b");
    expect(back("- - a\n    1. |words\n    2. b")).toBe("- - a\n    |words\n    1. b");
    expect(back("- - \n    - |words\n    - b")).toBe("- - |words\n    - b");
    expect(back("- - a\n- |- b")).toBe("- - a\n  |- b");
  });
  it("a list of the other kind keeps its level, and holds the words after it", () => {
    expect(back("- \n  1. |words\n  - x")).toBe("- |words\n  - x");
    expect(back("- \n  1. x\n  - |words\n  - b")).toBe("- \n  1. x\n     |words\n  - b");
  });
  it("in a quote inside an item, and before a long list", () => {
    expect(back("- a\n  - b\n    > 3. |words\n    > 4. c")).toBe(
      "- a\n  - b\n    > |words\n    >\n    > 3. c",
    );
    const long = "   - some words of an item in a long list\n".repeat(150);
    expect(back(`1. \n   1. |words\n${long}2. b`)).toBe(`1. |words\n${long}2. b`);
  });
  it("words under a quote inside the item above stay out of the quote", () => {
    expect(back("- a\n  > quoted\n- |words")).toBe("- a\n  > quoted\n\n  |words");
  });
  it("keeps a rule after the item a rule", () => {
    expect(back("- |words\n---")).toBe("|words\n\n---");
  });
});

describe("Backspace and what its words would join (Gemini's third review, 14 December 2026)", () => {
  const back = (x: string) => press(backspaceLayer, x);
  const cases: [string, [string, string][]][] = [
    [
      "words of dashes or equals signs make no rule and no heading",
      [
        ["- \n  - \n    * |--\n  - b", "- \n  - \n    * |--\n  - b"],
        ["1. a\n2. |--", "1. a\n\n   |--"],
        ["- a\n- |===", "- a\n\n  |==="],
        ["1. |w\n- ", "|w\n\n- "],
      ],
    ],
    [
      "never deeper than they were, when the empty item above was opened on another's line",
      [["- \n  - - \n  - |words\n  - b", "- \n  - \n  - |words\n  - b"]],
    ],
    [
      "a list in a quote opened on an item's line",
      [
        ["- > - a\n  > - |words", "- > - a\n  >   |words"],
        ["- a\n- |> - b", "- a\n  |> - b"],
        ["- > - a\n  >\n  > - |words", "- > - a\n  >\n  >   |words"],
        ["- > - a\n  > - |words\n  >   - child", "- > - a\n  >   |words\n  >   - child"],
        ["- > - \n  >   - |\n  >     - x", "- > - |\n  >   - x"],
      ],
    ],
    [
      "items keep their places under each other, whatever the marker's tab",
      [["-\t|  a\n  - c\n    - d", "|  a\n- c\n  - d"]],
    ],
    [
      "a list after the words that Reading would take for words is kept apart",
      [
        [
          "1. a\n\n   1. \n   2. |words\n   3. b\n   4. c",
          "1. a\n\n   1. \n\n   |words\n\n   2. b\n   3. c",
        ],
        ["1. \n   2. |words\n   3. b", "1. |words\n\n   2. b"],
        ["- a\n  - |words\n  - \n  - b", "- a\n  |words\n\n  - \n  - b"],
        ["- a\n- |words\n- \n- b", "- a\n  |words\n- \n- b"],
      ],
    ],
    [
      "never into a quote above, its last line marked or not",
      [["- a\n  > quoted\n  lazy\n- |words", "- a\n  > quoted\n  lazy\n\n  |words"]],
    ],
    [
      "quote marks with no space after them",
      [
        [">1. a\n>\n>2. |b\n>3. c", ">1. a\n>\n>    |b\n>2. c"],
        [">- a\n>- |b\n>   - c", ">- a\n>   |b\n>   - c"],
      ],
    ],
    [
      "the blank line before a line outside the quote is outside it too",
      [["> 1. |words\n2. c", "> |words\n\n2. c"]],
    ],
    [
      "items indented with a tab stay beside the item above's own",
      [["- a\n  - b\n- |words\n\t- child", "- a\n  - b\n    |words\n  - child"]],
    ],
  ];
  it.each(cases)("%s", (_name, presses) => {
    for (const [from, to] of presses) expect(back(from), from).toBe(to);
  });
  it("reads a long list to its end before it changes it", () => {
    const paragraph = `      ${"a".repeat(60)}\n\n`;
    const doc = `1. \n   1. words\n${paragraph.repeat(80)}   2. b`;
    // Read only so far as a note just opened is.
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.indexOf("words") },
      extensions: [markdown({ base: markdownLanguage }), listMarks(true)],
    });
    const spec = backspaceLayer(state);
    expect(spec && state.update(spec).state.doc.toString()).toBe(
      `1. words\n${paragraph.slice(3).repeat(80)}\n   1. b`.replace("\n\n\n", "\n\n"),
    );
  });
});

describe("Enter on an empty item with a quote under it (Gemini's third review, 14 December 2026)", () => {
  it("keeps its items under each other", () => {
    expect(press(enterEmpty, "- a\n- |\n   > q\n  - x\n    - y")).toBe(
      "- a\n\n|\n\n> q\n- x\n  - y",
    );
  });
});

describe("What an item holds stays together when its marker goes (an outside review, 18 December 2026)", () => {
  it("Backspace: its paragraph goes with its words, its items to their level", () => {
    expect(press(backspaceLayer, "- A\n  - B\n- |C\n\n    more\n  - D")).toBe(
      "- A\n  - B\n    |C\n\n    more\n  - D",
    );
  });
  it("Enter on an empty item: its items all come out to the top level", () => {
    expect(
      press(enterEmpty, "* previous\n* |\n    * first\n      * under\n  * second\n* following"),
    ).toBe("* previous\n\n|\n* first\n  * under\n* second\n* following");
  });
  it("Backspace after an item that ends in a paragraph: its words join that item, not one inside it", () => {
    expect(press(backspaceLayer, "- Parent\n  1. A\n\n     10. child\n\n     tail\n\n  - |B")).toBe(
      "- Parent\n  1. A\n\n     10. child\n\n     tail\n\n     |B",
    );
  });
});

describe("a parent item's marker taken away: the items under it stay items (19 December 2026)", () => {
  /** A deletion between two places, as any key, cut or menu makes it; the caret is left out. */
  const take = (doc: string, from: number, to: number, userEvent = "delete.selection") => {
    const state = EditorState.create({
      doc,
      selection: { anchor: from, head: to },
      extensions: [
        markdown({ base: markdownLanguage }),
        listMarks(true),
        listKeys(true),
        listNumbers(true),
        blockIdGuard,
        history(),
      ],
    });
    ensureSyntaxTree(state, doc.length, 5000);
    const now = state.update({ changes: { from, to }, userEvent }).state;
    let back = now;
    undo({ state: now, dispatch: (tr) => (back = tr.state) });
    expect(back.doc.toString()).toBe(doc);
    return now.doc.toString();
  };
  it("Backspace again on the words, now a paragraph of the item above: out with its list", () => {
    const once = press(backspaceLayer, "- prev\n\n- |How about:\n\n    - one\n\n    - two");
    expect(once).toBe("- prev\n\n  |How about:\n\n    - one\n\n    - two");
    expect(press(backspaceLayer, once as string)).toBe(
      "- prev\n\n|How about:\n\n  - one\n\n  - two",
    );
    // Tabs, and an item inside another: out one level, never two.
    expect(press(backspaceLayer, "- prev\n\n  |How about:\n\n\t- one\n\n\t- two")).toBe(
      "- prev\n\n|How about:\n\n  - one\n\n  - two",
    );
    expect(press(backspaceLayer, "- a\n  - b\n\n    |How about:\n\n      - one")).toBe(
      "- a\n  - b\n\n  |How about:\n\n    - one",
    );
    // In a quote, and not for code in an item.
    expect(press(backspaceLayer, "> - prev\n>\n>   |How\n>\n>     - one")).toBe(
      "> - prev\n>\n> |How\n>\n>   - one",
    );
    expect(press(backspaceLayer, "- prev\n\n      |code")).toBe(null);
  });
  it("out one level when the paragraph stood deeper than its item's words", () => {
    expect(press(backspaceLayer, "- a\n  - b\n\n      |How\n\n    - one\n- z")).toBe(
      "- a\n  - b\n\n  |How\n\n  - one\n- z",
    );
  });
  it("in a quote indented with tabs, every item keeps its level", () => {
    expect(press(backspaceLayer, "> - a\n>\n>   |How\n>\n> \t- one\n> \t  - two")).toBe(
      "> - a\n>\n> |How\n>\n> - one\n>   - two",
    );
  });
  it("the numbers after the item it leaves stay items: a blank line above them", () => {
    expect(press(backspaceLayer, "1. p\n\n   |How\n\n   tail\n2. c\n3. d")).toBe(
      "1. p\n\n|How\n\ntail\n\n2. c\n3. d",
    );
    expect(press(backspaceLayer, "1. prev\n\n   |How\n   - one\n2. next")).toBe(
      "1. prev\n\n|How\n- one\n\n2. next",
    );
    expect(press(backspaceLayer, "1. p\n\n   |How\n2. c\n3. d")).toBe("1. p\n\n|How\n\n2. c\n3. d");
  });
  it("the marker selected and deleted or cut, or taken by Cmd- or Alt-Backspace", () => {
    const doc = "- How about:\n\n    - one\n\n    - two";
    const kept = "How about:\n\n  - one\n\n  - two";
    for (const e of ["delete.selection", "delete.cut", "delete.backward", "delete.line"])
      expect(take(doc, 0, 2, e)).toBe(kept);
    expect(take("Words\n\n- How\n\n\t- one", 7, 9)).toBe("Words\n\nHow\n\n  - one");
    // A task's box goes with its marker.
    expect(take("- [ ] How\n\n    - one", 0, 6)).toBe("How\n\n  - one");
    // After another item they are held by it already: only what was asked for goes.
    expect(take("- prev\n- How\n    - one", 7, 9)).toBe("- prev\nHow\n    - one");
  });
  it("the words taken with the marker: the list under them stays a list", () => {
    expect(take("- How about:\n    - one\n    - two", 0, 12, "delete.backward")).toBe(
      "\n- one\n- two",
    );
  });
  it("the whole line taken, its line break too: the list under it takes its place", () => {
    const doc = "- How about:\n\n    - one\n\n    - two";
    expect(take(doc, 0, 13, "delete.cut")).toBe("\n- one\n\n- two");
    // Below another item they sit in that one, at the level they had.
    expect(take("1. a\n2. b\n   - x\n3. c", 5, 10, "delete.line")).toBe("1. a\n   - x\n2. c");
    expect(take("1. a\n2. b\n   1. x\n   2. y\n3. c", 5, 10, "delete.line")).toBe(
      "1. a\n   1. x\n   2. y\n2. c",
    );
  });
  it("a numbered parent's marker selected and deleted: the numbers after it count on", () => {
    expect(take("1. How\n\n    - one\n\n2. next", 0, 3)).toBe("How\n\n - one\n\n1. next");
  });
  it("a first number taken: the items after it stay items", () => {
    expect(take("1. x\n2. y", 0, 3)).toBe("x\n1. y");
  });
  it("the item's own block id goes with its words, and stays with them", () => {
    expect(take("- How ^f-abcd\n\n    - one", 0, 5)).toBe("\n\n- one");
    expect(take("- How ^f-abcd\n\n    - one", 0, 2)).toBe("How ^f-abcd\n\n  - one");
    // With nothing under it, the deletion is as asked (blockIds.ts looks after the id).
    expect(take("- a\n- How ^f-abcd\n- c", 4, 9)).toBe("- a\n\n- c");
  });
  it("left as asked: an item with only code under it, and a list whose source shows", () => {
    expect(take("- How\n\n      code\n\nz", 0, 6)).toBe("\n      code\n\nz");
    const doc = "- How\n\n    - one";
    let s = EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), listMarks(true), listKeys(true)],
    });
    s = s.update({ effects: showSource.of({ from: 0, to: doc.length }) }).state;
    s = s.update({ changes: { from: 0, to: 1 }, userEvent: "delete.backward" }).state;
    expect(s.doc.toString()).toBe(" How\n\n    - one");
  });
  it("Backspace on a marker is still an undo step of its own", () => {
    let s = EditorState.create({
      doc: "- abHow\n\nx",
      selection: { anchor: 4 },
      extensions: [
        markdown({ base: markdownLanguage }),
        listMarks(true),
        listKeys(true),
        history(),
      ],
    });
    for (const at of [3, 2])
      s = s.update({
        changes: { from: at, to: at + 1 },
        selection: { anchor: at },
        userEvent: "delete.backward",
      }).state;
    s = s.update({
      ...(backspaceLayer(s) as TransactionSpec),
      annotations: isolateHistory.of("full"),
    }).state;
    expect(s.doc.toString()).toBe("How\n\nx");
    undo({ state: s, dispatch: (tr) => (s = tr.state) });
    expect(s.doc.toString()).toBe("- How\n\nx");
  });
  it("Backspace in code or HTML inside an item never takes the line out of it", () => {
    // In code: its own indent goes, no further than its fence, then the blank line (codeBack).
    expect(
      press(backspaceLayer, "- prev\n\n  ```py\n  def f():\n\n    |return 1\n  ```\n\nAfter words"),
    ).toBe("- prev\n\n  ```py\n  def f():\n\n  |return 1\n  ```\n\nAfter words");
    expect(
      press(backspaceLayer, "- prev\n\n  ```py\n  a = 1\n\n  |b = 2\n  ```\n\nAfter words"),
    ).toBe("- prev\n\n  ```py\n  a = 1\n  |b = 2\n  ```\n\nAfter words");
    expect(press(backspaceLayer, "- prev\n\n  <div>\n  x\n\n  |</div>\n  y")).toBe(null);
  });
  it("a change taken in from the file, and a deletion elsewhere, are left as they are", () => {
    const doc = "- How\n\n    - one";
    expect(take(doc, 2, 5)).toBe("- \n\n    - one");
    expect(take(doc, 0, 2, "sync")).toBe("How\n\n    - one");
  });
});

describe("Enter in an item with items under it: the rest becomes the first of them (19 December 2026)", () => {
  const enter = (x: string) => press((s) => enterRule(s), x);
  it("in the middle of the words, and at their end", () => {
    expect(enter("- How |about\n  - one\n  - two\n- next")).toBe(
      "- How\n  - |about\n  - one\n  - two\n- next",
    );
    expect(enter("- How| about\n\t- one")).toBe("- How\n\t- |about\n\t- one");
    expect(enter("- How|\n    * one")).toBe("- How\n    * |\n    * one");
  });
  it("takes the items' own marker: an open box for tasks, the first number with the rest counting on", () => {
    expect(enter("- [x] How |about\n  - [x] one")).toBe("- [x] How\n  - [ ] |about\n  - [x] one");
    expect(enter("- How |about\n  1. one\n  2. two")).toBe(
      "- How\n  1. |about\n  2. one\n  3. two",
    );
    expect(enter("- How |about\n\n  9. one\n     - deep")).toBe(
      "- How\n\n  9. |about\n\n  10. one\n      - deep",
    );
    // Numbers that did not run one by one are left as written.
    expect(enter("- How |about\n  1. one\n  1. two")).toBe(
      "- How\n  1. |about\n  1. one\n  1. two",
    );
  });
  it("loose lists stay loose, quotes quoted, later lines of words go with the words", () => {
    expect(enter("- How |about\n\n  - one\n\n  - two")).toBe(
      "- How\n\n  - |about\n\n  - one\n\n  - two",
    );
    expect(enter("> - How |about\n>   - one")).toBe("> - How\n>   - |about\n>   - one");
    expect(enter("- How |about\n  more\n  - one")).toBe("- How\n  - |about\n    more\n  - one");
    expect(enter("- How\n  more |words\n  - one")).toBe("- How\n  more\n  - |words\n  - one");
  });
  it("with no words after the caret, numbers under a bullet stay a list: a blank line above them", () => {
    // Straight under words, an empty "1." is text to Markdown, and the "2." after it too.
    expect(enter("- How|\n  1. one\n  2. two")).toBe("- How\n\n  1. |\n  2. one\n  3. two");
    expect(enter("1. How|\n   - one")).toBe("1. How\n\n   - |\n   - one");
    // The line's hidden id is no words: it stays on the line (blockIds.ts).
    expect(enter("- How| ^f-abcd\n  1. one")).toMatch(/\n\n {2}1\. /);
  });
  it("a quote or code between its words and the items: the new item still reads as one", () => {
    expect(enter("- How|\n  > q\n  1. one")).toBe("- How\n\n  1. |\n     > q\n  2. one");
    expect(enter("- How|\n  ```\n  x\n  ```\n  1. one")).toBe(
      "- How\n\n  1. |\n     ```\n     x\n     ```\n  2. one",
    );
    expect(enter("1. How|\n   ```\n   x\n   ```\n   - one")).toBe(
      "1. How\n\n   - |\n     ```\n     x\n     ```\n   - one",
    );
    // A number other than 1 straight under words is words too, the item empty or not.
    expect(enter("- How |about\n  ```\n  x\n  ```\n  3. one")).toBe(
      "- How\n\n  3. |about\n     ```\n     x\n     ```\n  4. one",
    );
  });
  it("code between the words and the items goes with the words, its own indents kept", () => {
    expect(enter("- How |about\n  ```py\n  def f():\n      return 1\n  ```\n  - one")).toBe(
      "- How\n  - |about\n    ```py\n    def f():\n        return 1\n    ```\n  - one",
    );
  });
  it("at the start of a later line of the words, the line goes down whole", () => {
    expect(enter("- How\n  |more\n  - one")).toBe("- How\n  - |more\n  - one");
    expect(enter("> - How\n>   |more\n>   - one")).toBe("> - How\n>   - |more\n>   - one");
  });
  it("leaves the key to the editor with no items under it, before the words, or in code", () => {
    expect(enter("- How |about\n- next")).toBe(null);
    expect(enter("- |How\n  - one")).toBe(null);
    expect(enter("- How\n\n  para |here\n\n  - one")).toBe(null);
    expect(enter("- How\n  ```\n  co|de\n  ```\n  - one")).toBe(null);
  });
});

describe("Enter before the first item's words, its list straight under a paragraph (19 December 2026)", () => {
  /** The text after the key, and how many items the parser then reads. */
  const above = (marked: string) => {
    const at = marked.indexOf("|");
    const mk = (doc: string) => {
      const s = EditorState.create({
        doc,
        selection: { anchor: Math.max(0, at) },
        extensions: [markdown({ base: markdownLanguage }), listMarks(true), listKeys(true)],
      });
      ensureSyntaxTree(s, doc.length, 5000);
      return s;
    };
    const state = mk(marked.replace("|", ""));
    const spec = itemAbove(state);
    if (!spec) return null;
    const now = state.update(spec).state;
    const text = now.doc.toString();
    let items = 0;
    ensureSyntaxTree(mk(text), text.length, 5000)?.iterate({
      enter: (n) => void (n.name === "ListItem" && items++),
    });
    const head = now.selection.main.head;
    return [`${text.slice(0, head)}|${text.slice(head)}`, items];
  };
  it("the new empty item is an item, not a bare dash: a blank line goes above it", () => {
    expect(above("Words\n- |one\n- two")).toEqual(["Words\n\n- \n- |one\n- two", 3]);
    expect(above("Words\n* |one")).toEqual(["Words\n\n* \n* |one", 2]);
    expect(above("Words\n1. |one\n2. two")).toEqual(["Words\n\n1. \n2. |one\n3. two", 3]);
    expect(above("> Words\n> - |one")).toEqual(["> Words\n>\n> - \n> - |one", 2]);
    expect(above("- a\n  1. |one")).toEqual(["- a\n\n  1. \n  2. |one", 3]);
    // In a list of its own kind only the editor reads it as one, not Reading.
    expect(above("1. a\n   1. |one")).toEqual(["1. a\n\n   1. \n   2. |one", 3]);
    expect(above("> Words\n> 1. |one\n> 2. two")).toEqual([
      "> Words\n>\n> 1. \n> 2. |one\n> 3. two",
      3,
    ]);
  });
  it("no blank line where none is needed", () => {
    expect(above("Words\n\n- |one")).toEqual(["Words\n\n- \n- |one", 2]);
    expect(above("# Words\n- |one")).toEqual(["# Words\n- \n- |one", 2]);
    expect(above("Words\n- one\n- |two")).toEqual(["Words\n- one\n- \n- |two", 3]);
    expect(above("- a\n  - |one")).toEqual(["- a\n  - \n  - |one", 3]);
    expect(above("Words\n- [ ] |one")).toEqual(["Words\n- [ ] \n- [ ] |one", 2]);
  });
});
