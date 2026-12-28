import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { listWriting } from "./listMarks.ts";
import { listPasted } from "./listPaste.ts";

function stateAt(marked: string, on = true) {
  const at = marked.indexOf("|");
  const doc = marked.replace("|", "");
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(at),
    extensions: [markdown({ base: markdownLanguage }), listWriting.of(on)],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}
/** The note after `text` is pasted at `|`. */
function paste(marked: string, text: string, on = true): string {
  const state = stateAt(marked, on);
  const to = state.selection.main.head;
  const p = listPasted(state, text) ?? { from: to, insert: text };
  return state.update({ changes: { from: p.from, to, insert: p.insert } }).state.doc.toString();
}
/** Whether the paste is left as copied. */
const asCopied = (marked: string, text: string) => listPasted(stateAt(marked), text) === null;

describe("pasting copied list lines (Desk's review of lists, 19 December 2026, A3)", () => {
  it("on an empty line they take that line's level, never code", () => {
    expect(paste("- top\n\nPara words\n\n|", "    - low\n      - lowest")).toBe(
      "- top\n\nPara words\n\n- low\n  - lowest",
    );
    expect(paste("Words\n\n|", "    - one line")).toBe("Words\n\n- one line");
    expect(paste("- a\n  |", "    - low\n      - lowest")).toBe("- a\n  - low\n    - lowest");
  });
  it("on an empty item its marker stands for the first one, and the rest are beside it", () => {
    expect(paste("- a\n- |", "  - first one\n  - second one")).toBe(
      "- a\n- first one\n- second one",
    );
    expect(paste("- a\n  - |", "- x\n  - y\n- z")).toBe("- a\n  - x\n    - y\n  - z");
    expect(paste("- |", "- one")).toBe("- one");
  });
  it("a task keeps its box and its tick, and there is never a second box", () => {
    expect(paste("- |", "  - [x] done\n  - [ ] open")).toBe("- [x] done\n- [ ] open");
    expect(paste("- [ ] |", "  - [x] done\n  - [ ] open")).toBe("- [x] done\n- [ ] open");
    expect(paste("- [ ] |", "- plain\n- next")).toBe("- [ ] plain\n- next");
    expect(paste("- [ ]|", "- plain")).toBe("- [ ] plain");
  });
  it("what is in the first item stays in it under a wider marker", () => {
    expect(paste("10. |", "- a\n  - in a\n    - under")).toBe("10. a\n    - in a\n      - under");
    // A tab after an indent that ends between tab stops would count for less.
    expect(paste("- a\n  1. |", "- x\n\t- y")).toBe("- a\n  1. x\n       - y");
    expect(paste("1. a\n   - |", "- p\n\t- q")).toBe("1. a\n   - p\n       - q");
  });
  it("another kind of list brings its own marker, so no item is lost into a paragraph", () => {
    expect(paste("- |", "1. a\n2. b\n3. c")).toBe("1. a\n2. b\n3. c");
    expect(paste("- a\n  - |", "1. x\n   - in x\n2. y")).toBe("- a\n  1. x\n     - in x\n  2. y");
    expect(paste("1. |", "- a\n- b")).toBe("- a\n- b");
    expect(paste("- [ ] |", "1. a\n2. b")).toBe("1. [ ] a\n2. b");
    expect(paste("3. |", "1. a\n2. b")).toBe("3. a\n2. b");
    expect(paste("- |", "2. a\n3. b")).toBe("2. a\n3. b");
    // A list that starts past 1 straight under words would be read as more of them.
    expect(asCopied("- a\n  - |", "2. x\n3. y")).toBe(true);
    expect(asCopied("- p\n- |", "2. a\n3. b")).toBe(true);
  });
  it("one numbered line alone, and a divider, keep every character", () => {
    for (const at of ["- |", "1. |"])
      for (const t of ["2019. What a year", "* * *", "- - -"]) expect(asCopied(at, t)).toBe(true);
  });
  it("straight under an item, lines that are items there keep their level; too deep ones do not", () => {
    expect(asCopied("- a\n  - b\n|", "  - c")).toBe(true);
    expect(asCopied("- a\n\t- b\n|", "\t- c\n\t- d")).toBe(true);
    expect(paste("- a\n|", "            - deep")).toBe("- a\n- deep");
  });
  it("lines that are no items do not change the others' level, and blank lines keep their spaces", () => {
    expect(paste("|", "    - low\nlazy\n    - low2")).toBe("- low\nlazy\n- low2");
    expect(paste("|", "  - a\n    ```\n      \n    ```")).toBe("- a\n  ```\n    \n  ```");
  });
  it("lines shallower than the first one lead to no code either", () => {
    expect(paste("|", "    - low\n- top\n  - mid")).toBe("- low\n- top\n  - mid");
    expect(paste("|", "    - low\n      - lowest\n  - mid\n    - under")).toBe(
      "- low\n  - lowest\n- mid\n  - under",
    );
  });
  it("tabs stay tabs; a tab cut in part becomes spaces; blank lines and code keep their shape", () => {
    expect(paste("|", "\t- a\n\t\t- b")).toBe("- a\n\t- b");
    expect(paste("|", "  - a\n\t- b")).toBe("- a\n  - b");
    expect(paste("|", "  - a\n\n    ```\n      x\n    ```\n  - b")).toBe(
      "- a\n\n  ```\n    x\n  ```\n- b",
    );
  });
  it("a paste that needs nothing, or is no list, or lands anywhere else, stays as copied", () => {
    expect(asCopied("|", "- a\n  - b")).toBe(true);
    expect(asCopied("|", "words\n  - b")).toBe(true);
    expect(asCopied("|", "    code")).toBe(true);
    expect(asCopied("|", "---\n- b")).toBe(true);
    expect(asCopied("Words |", "  - b")).toBe(true);
    expect(asCopied("|words", "  - b")).toBe(true);
    expect(asCopied("- |words", "  - b")).toBe(true);
    expect(asCopied("> |", "  - b")).toBe(true);
    expect(asCopied("```\n|\n```", "  - b")).toBe(true);
    expect(asCopied("---\ntags:\n|\n---\n", "  - b")).toBe(true);
    expect(paste("|", "  - b", false)).toBe("  - b");
  });
});
