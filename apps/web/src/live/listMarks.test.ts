import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  listMarks,
  listPrefix,
  listWordsStart,
  markerLabel,
  wordsAfterMarker,
} from "./listMarks.ts";

const stateOf = (doc: string, on = true) => {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), listMarks(on)],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
};

describe("where an item's words start (Markdown's reading of the marker's white space)", () => {
  it("takes one to four columns after the marker, one when there are five or more, all of it on an empty item", () => {
    expect(wordsAfterMarker("- a", 1)).toBe(2);
    expect(wordsAfterMarker("-    a", 1)).toBe(5);
    expect(wordsAfterMarker("-     code", 1)).toBe(2);
    expect(wordsAfterMarker("-\ta", 1)).toBe(2);
    expect(wordsAfterMarker("1.  a", 2)).toBe(4);
    expect(wordsAfterMarker("- ", 1)).toBe(2);
    expect(wordsAfterMarker("-   ", 1)).toBe(4);
    // A dash alone: nothing after it, drawn as typed.
    expect(wordsAfterMarker("-", 1)).toBe(1);
  });
});

describe("a line's list prefix, as the editor's parser reads it", () => {
  const prefix = (doc: string, n: number) => {
    const state = stateOf(doc);
    const p = listPrefix(state, state.doc.line(n));
    return p && { from: p.from, mark: [p.markFrom, p.markTo], words: p.words, task: p.task };
  };
  it("finds bullets, numbers, nested and quoted items and tasks, with their words start", () => {
    expect(prefix("- a", 1)).toEqual({ from: 0, mark: [0, 1], words: 2, task: false });
    expect(prefix("x\n\n10. ten", 3)).toEqual({ from: 3, mark: [3, 6], words: 7, task: false });
    expect(prefix("- a\n\t- b", 2)).toEqual({ from: 4, mark: [5, 6], words: 7, task: false });
    expect(prefix("> - a", 1)).toEqual({ from: 2, mark: [2, 3], words: 4, task: false });
    expect(prefix("- [ ] t", 1)).toEqual({ from: 0, mark: [0, 1], words: 6, task: true });
    expect(prefix("- a\n- ", 2)).toEqual({ from: 4, mark: [4, 5], words: 6, task: false });
  });
  it("finds none where Markdown reads no item: a paragraph's words, code, an underline, a number other than 1 under a paragraph", () => {
    expect(prefix("text", 1)).toBeNull();
    expect(prefix("```\n- a\n```", 2)).toBeNull();
    expect(prefix("text\n-", 2)).toBeNull();
    expect(prefix("text\n3. x", 2)).toBeNull();
    expect(prefix("-5 degrees", 1)).toBeNull();
  });
});

describe("the drawn label", () => {
  const label = (doc: string, n: number) => {
    const state = stateOf(doc);
    const p = listPrefix(state, state.doc.line(n));
    return p ? markerLabel(state, p.node) : null;
  };
  it("is a disc, circle or square by depth for -, * and +, the counted number otherwise, 2.1. nested in numbers, 1) as written", () => {
    expect(label("* a", 1)).toBe("•");
    expect(label("- a\n\t+ b", 2)).toBe("◦");
    expect(label("- a\n\t- b\n\t\t- c", 3)).toBe("▪");
    expect(label("3. a\n4. b", 2)).toBe("4.");
    expect(label("1. a\n2. b\n\t1. c", 3)).toBe("2.1.");
    expect(label("- a\n\t1. b", 2)).toBe("1.");
    expect(label("1) a", 1)).toBe("1)");
  });
});

describe("the caret kept out of a list prefix", () => {
  const select = (doc: string, from: number, to: number, event = "select") => {
    const userEvent = event || undefined;
    const state = stateOf(doc).update({ selection: { anchor: from } }).state;
    return state.update({ selection: EditorSelection.cursor(to), userEvent }).state.selection.main
      .head;
  };
  it("puts a caret that lands in a prefix at the words start", () => {
    // Into "\t- b" (from 4 to 7) from line 1.
    expect(select("- a\n\t- b", 1, 5)).toBe(7);
    expect(select("- a\n\t- b", 1, 4)).toBe(7);
    expect(select("> - a", 5, 1, "select.pointer")).toBe(4);
  });
  it("moves on to the line above's end when moving left from the words start", () => {
    expect(select("- a\n- b", 6, 4)).toBe(3);
    // A place the app sets, or a click, at a line's start: the words start, not the line above.
    expect(select("- a\n- b", 6, 4, "")).toBe(6);
    expect(select("- a\n- b", 6, 4, "select.pointer")).toBe(6);
    // The note's first line: stays at the words start.
    expect(select("- a", 2, 0)).toBe(2);
  });
  it("leaves undo, redo, a dash alone, and the piece off alone", () => {
    expect(select("- a\n- b", 1, 4, "undo")).toBe(4);
    expect(select("- a\n-", 1, 4)).toBe(4);
    const off = stateOf("- a\n- b", false).update({ selection: { anchor: 1 } }).state;
    expect(
      off.update({ selection: { anchor: 4 }, userEvent: "select" }).state.selection.main.head,
    ).toBe(4);
  });
  it("keeps a drag that runs to a line's start (whole items); Shift-Left goes on to the line above", () => {
    const state = stateOf("- a\n- b").update({ selection: { anchor: 7 } }).state;
    const r = state.update({ selection: EditorSelection.range(7, 4), userEvent: "select.pointer" })
      .state.selection.main;
    expect([r.anchor, r.head]).toEqual([7, 4]);
    const shift = state.update({ selection: EditorSelection.range(7, 4), userEvent: "select" })
      .state.selection.main;
    expect([shift.anchor, shift.head]).toEqual([7, 3]);
  });
  it("gives Home the words start on a list line, nothing on other lines", () => {
    const state = stateOf("- a\ntext\n");
    expect(listWordsStart(state, state.doc.line(1))).toBe(2);
    expect(listWordsStart(state, state.doc.line(2))).toBeNull();
  });
});
