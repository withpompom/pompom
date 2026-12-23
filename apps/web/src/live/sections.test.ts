import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { ChangeSet, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { moveSectionTo } from "./blocks.ts";
import {
  addSectionAfter,
  type Heading,
  levelOff,
  mapHeadings,
  outlineChange,
  ownSizes,
  sectionEnd,
  sectionNext,
  shiftLevel,
} from "./sections.ts";

const head = (line: number, from: number, level: number, text = `H${line}`): Heading => ({
  line,
  from,
  text,
  label: text,
  level,
  foldable: true,
  folded: false,
});

describe("sections", () => {
  const heads = [head(1, 0, 1), head(3, 10, 2), head(5, 20, 3), head(7, 30, 2), head(9, 40, 1)];

  test("a section runs to the next heading of its level or higher", () => {
    expect(sectionEnd(heads, 0, 50)).toBe(40);
    expect(sectionEnd(heads, 1, 50)).toBe(30);
    expect(sectionEnd(heads, 4, 50)).toBe(50);
    expect(sectionNext(heads, 0)).toBe(4);
    expect(sectionNext(heads, 2)).toBe(3);
  });

  test("own sizes run to the next heading of any level", () => {
    expect(ownSizes(heads, 50)).toEqual([10, 10, 10, 10, 10]);
  });

  test("a level cannot go above 1 or below 6, and says why", () => {
    expect(levelOff(heads, 0, -1)).toBe("Already the top level");
    expect(levelOff(heads, 1, -1)).toBeUndefined();
    expect(levelOff(heads, 0, 1)).toBeUndefined();
    const deep = [head(1, 0, 5), head(2, 5, 6)];
    expect(levelOff(deep, 0, 1)).toBe("Already as deep as it goes");
    expect(levelOff(deep, 1, 1)).toBe("Already as deep as it goes");
  });

  test("positions map through a change", () => {
    const state = EditorState.create({ doc: "a\n# One\n\nb\n# Two\n" });
    const changes = ChangeSet.of({ from: 0, insert: "xx\nyy\n" }, state.doc.length);
    const next = state.update({ changes }).state;
    const out = mapHeadings([head(2, 2, 1, "One"), head(5, 11, 1, "Two")], changes, next);
    expect(out.map((h) => [h.from, h.line])).toEqual([
      [8, 4],
      [17, 7],
    ]);
  });

  test("the heading before a change is asked again whether it has anything to fold", () => {
    const doc = "# One\n\n# Two\n\nb\n";
    const state = EditorState.create({ doc });
    const empty = { ...head(1, 0, 1, "One"), foldable: false };
    const two = head(3, 7, 1, "Two");
    // Words typed under an empty heading: it can fold now.
    const typed = ChangeSet.of({ from: 6, insert: "a" }, doc.length);
    const after = mapHeadings([empty, two], typed, state.update({ changes: typed }).state);
    expect(after.map((h) => h.foldable)).toEqual([true, true]);
    // All of Two's words taken away: nothing left to fold.
    const gone = ChangeSet.of({ from: 14, to: 15 }, doc.length);
    const out = mapHeadings([empty, two], gone, state.update({ changes: gone }).state);
    expect(out.map((h) => h.foldable)).toEqual([false, false]);
  });
});

/** An editor's state and dispatch, without a page: what the functions under test use. */
function view(doc: string) {
  const v = {
    state: EditorState.create({ doc, extensions: [markdown()] }),
    dispatch(spec: TransactionSpec) {
      v.state = v.state.update(spec).state;
    },
  };
  return v;
}

describe("what an edit does to the headings", () => {
  const change = (doc: string, spec: { from: number; to?: number; insert?: string }) => {
    const startState = EditorState.create({ doc, extensions: [markdown()] });
    const tr = startState.update({ changes: spec });
    return outlineChange({ changes: tr.changes, startState, state: tr.state });
  };
  const DOC = "# One\n\nSome words here.\n\n## Two\n\nMore words.\n\n```\ncode\n```\n";

  test("a letter in an ordinary line only moves headings", () => {
    expect(change(DOC, { from: 12, insert: "x" })).toBe("moved");
    expect(change(DOC, { from: 12, to: 13 })).toBe("moved");
  });

  test("a new line of ordinary words only moves them", () => {
    expect(change(DOC, { from: 23, insert: "\nAnother line" })).toBe("moved");
  });

  test("anything at a heading, a fence or an underline reads the note again", () => {
    expect(change(DOC, { from: 3, insert: "x" })).toBe("again");
    expect(change(DOC, { from: 7, insert: "# " })).toBe("again");
    expect(change(DOC, { from: 46, insert: "`" })).toBe("again");
    // Text above a line of dashes becomes its heading.
    expect(change("Words\n---\n", { from: 5, insert: "s" })).toBe("again");
    // A heading's text over two lines: its first line is two lines above the underline.
    expect(change("First\nsecond\n===\n\nmore\n", { from: 5, insert: "s" })).toBe("again");
    // A change over many lines is read again whole.
    expect(change(DOC, { from: 0, to: DOC.length, insert: "x\n".repeat(30) })).toBe("again");
  });
});

describe("changing a level", () => {
  const run = (doc: string, i: number, by: -1 | 1) => {
    const v = view(doc);
    const heads: Heading[] = [];
    let pos = 0;
    doc.split("\n").forEach((l, n) => {
      const m = /^[>\s]*(#+) (.*)$/.exec(l);
      if (m) heads.push(head(n + 1, pos, (m[1] as string).length, m[2] as string));
      pos += l.length + 1;
    });
    const ok = shiftLevel(v, heads, i, by);
    return { ok, text: v.state.doc.toString() };
  };

  test("a heading takes its subheadings with it", () => {
    const doc = "# A\n\n## B\n\n### C\n\n## D\n";
    expect(run(doc, 1, 1)).toEqual({ ok: true, text: "# A\n\n### B\n\n#### C\n\n## D\n" });
    expect(run(doc, 1, -1)).toEqual({ ok: true, text: "# A\n\n# B\n\n## C\n\n## D\n" });
  });

  test("refuses when any heading would leave the range", () => {
    expect(run("# A\n\n## B\n", 0, -1).ok).toBe(false);
    expect(run("###### A\n", 0, 1).ok).toBe(false);
  });

  test("a heading in a list or quote keeps its marks", () => {
    expect(run("> ## B\n", 0, 1).text).toBe("> ### B\n");
  });
});

describe("a change to the sections is its own Cmd-Z", () => {
  /** An editor with an undo history, typing as the keyboard and an input method do. */
  const editor = (doc: string) => {
    const v = {
      state: EditorState.create({ doc, extensions: [markdown(), history()] }),
      dispatch(spec: TransactionSpec) {
        v.state = v.state.update(spec).state;
      },
      focus() {},
      dom: { isConnected: false },
    };
    const type = (text: string, compose = false, from?: number) => {
      let next = from;
      let first = true;
      for (const ch of text) {
        const at = next ?? v.state.selection.main.head;
        next = at + 1;
        const start = first;
        first = false;
        v.dispatch({
          changes: { from: at, insert: ch },
          selection: { anchor: at + 1 },
          // As the editor marks an input method's text: the first change of a composition starts it.
          userEvent: !compose
            ? "input.type"
            : start
              ? "input.type.compose.start"
              : "input.type.compose",
        });
      }
    };
    const undoOnce = () => {
      undo(v as unknown as EditorView);
      return v.state.doc.toString();
    };
    return { v, type, undoOnce };
  };
  const DOC = "# A\n\n## B\n\nText b.\n";
  const heads = [head(1, 0, 1, "A"), head(3, 5, 2, "B")];

  for (const compose of [false, true]) {
    const how = compose ? "an input method's text" : "typing";
    test(`a level change, then ${how} beside its marks`, () => {
      const { v, type, undoOnce } = editor(DOC);
      expect(shiftLevel(v, heads, 1, 1)).toBe(true);
      // Straight after, beside the marks, with no move of the cursor between.
      type(compose ? "新" : "x", compose, 8);
      expect(undoOnce()).toBe("# A\n\n### B\n\nText b.\n");
      expect(undoOnce()).toBe(DOC);
    });

    test(`a new section, then ${how} in its heading`, () => {
      const { v, type, undoOnce } = editor(DOC);
      expect(addSectionAfter(v, heads, 1)).toBe(true);
      type(compose ? "新的" : "New", compose);
      expect(v.state.doc.toString()).toContain(compose ? "## 新的" : "## New");
      expect(undoOnce()).toBe(`${DOC}\n## `);
      expect(undoOnce()).toBe(DOC);
    });
  }

  test("a section moved, then typing where it landed", () => {
    const doc = "# A\n\nText a.\n\n# B\n\nText b.\n";
    const { v, type, undoOnce } = editor(doc);
    expect(moveSectionTo(v as unknown as EditorView, 5, 0)).toBe(true);
    const moved = v.state.doc.toString();
    expect(moved.startsWith("# B")).toBe(true);
    // Where the moved text begins to differ: the edge of the move's own change.
    type("x", false, 2);
    expect(undoOnce()).toBe(moved);
    expect(undoOnce()).toBe(doc);
  });
});
