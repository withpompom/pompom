// Enter in the middle of a list item, before a space: the new item and the space that goes are one
// change, so one Cmd-Z gives back the words, the space and the caret (18 December 2026: it left two
// words joined).
import { history, insertNewlineAndIndent, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { blockIdGuard } from "./blockIds.ts";
import { focusIn, openedLink, writing } from "./focus.ts";
import { obsidianKeys } from "./keys.ts";
import { linkFilter, linksDrawn } from "./linkEdges.ts";
import { listKeys } from "./listKeys.ts";
import { listMarks } from "./listMarks.ts";
import { listNumbers } from "./listNumbers.ts";
import { repeatingOn } from "./repeatTick.ts";
import { seriesIdHidden } from "./seriesId.ts";

/** An editor being written in, the caret at `¦`, with every filter a list's Enter passes. */
function editor(marked: string, crlf: boolean, lists: boolean) {
  const br = crlf ? "\r\n" : "\n";
  const at = marked.indexOf("¦");
  const parsed = (s: EditorState) => {
    ensureSyntaxTree(s, s.doc.length, 5000);
    return s;
  };
  const start = EditorState.create({
    doc: marked.replace("¦", "").replaceAll("\n", br),
    extensions: [
      EditorState.lineSeparator.of(br),
      history(),
      markdown({ base: markdownLanguage, addKeymap: false }),
      [writing, openedLink, repeatingOn.of(true), seriesIdHidden, blockIdGuard],
      [linksDrawn.of(true), linkFilter, listMarks(lists), listKeys(lists), listNumbers(lists)],
      obsidianKeys,
    ],
  });
  const ed = {
    state: parsed(start.update({ effects: focusIn.of(true), selection: { anchor: at } }).state),
    /** How many transactions changed the text. */
    changes: 0,
    composing: false,
    dispatch(spec: TransactionSpec | Transaction) {
      const tr = "startState" in spec ? (spec as Transaction) : ed.state.update(spec);
      if (tr.docChanged) ed.changes++;
      ed.state = parsed(tr.state);
    },
  };
  const view = ed as unknown as EditorView;
  return {
    ed,
    enter() {
      const keys = ed.state.facet(keymap).flat();
      if (!keys.some((k) => k.key === "Enter" && k.run?.(view))) insertNewlineAndIndent(view);
    },
    type(text: string) {
      const from = ed.state.selection.main.head;
      ed.dispatch({
        changes: { from, insert: text },
        selection: { anchor: from + text.length },
        userEvent: "input.type",
      });
    },
    undo: () => undo(view),
    /** The note's text with the caret, its line ends checked to be all the note's own. */
    shown() {
      const { doc, selection } = ed.state;
      expect(ed.state.sliceDoc()).toBe(doc.toString().replaceAll("\n", br));
      const text = doc.toString();
      return `${text.slice(0, selection.main.head)}¦${text.slice(selection.main.head)}`;
    },
  };
}

const CASES: [string, string][] = [
  ["- hello¦ world", "- hello\n- ¦world"],
  ["- [ ] buy milk¦ and eggs", "- [ ] buy milk\n- [ ] ¦and eggs"],
  ["- [x] done¦ \t this", "- [x] done\n- [ ] ¦this"],
  ["- 买牛奶¦ 和鸡蛋 today", "- 买牛奶\n- ¦和鸡蛋 today"],
  ["1. one¦ two\n2. b", "1. one\n2. ¦two\n3. b"],
  ["9. nine¦ 九\n10. ten", "9. nine\n10. ¦九\n11. ten"],
  ["- a\n  - b¦ c\n- d", "- a\n  - b\n  - ¦c\n- d"],
  // A hidden series id goes with the rule, whole; a block id, with the words at the line's end.
  [
    "- [ ] Bins¦ out 🔁 every Monday · k3f9q2 · 2026-11-09\nnext",
    "- [ ] Bins\n- [ ] ¦out 🔁 every Monday · k3f9q2 · 2026-11-09\nnext",
  ],
  ["- Words¦ here ^f-abcd\nnext", "- Words\n- ¦here ^f-abcd\nnext"],
  // Where Markdown reads no item (indented code), the editor's plain new line, as before.
  ["words\n\n    - code¦ a b", "words\n\n    - code\n    ¦a b"],
];

/** Where a filter moves the new item: past a hidden id, or past the link the caret is in. */
const MOVED: [string, string][] = [
  // Only spaces before the hidden id: the line's visible end, so the id stays on its line.
  ["- Words¦  ^f-abcd\nnext", "- Words ^f-abcd\n- ¦\nnext"],
  // In a link's words the new item goes after the link, its words as they were.
  ["- see [a¦ plan](https://x.org) now", "- see [a plan](https://x.org)\n- ¦ now"],
  ["- see [[Tea|my¦ tea]] now", "- see [[Tea|my tea]]\n- ¦ now"],
];

describe("Enter in a list item before a space", () => {
  describe.each([true, false])("list writing %s", (lists) => {
    it.each([...CASES, ...MOVED])("%j is one change, given back by one Cmd-Z", (was, then) => {
      const e = editor(was, false, lists);
      e.enter();
      expect(e.shown()).toBe(then);
      expect(e.ed.changes).toBe(1);
      e.undo();
      expect(e.shown()).toBe(was);
    });

    // 9. to 10.: what the item holds moves along with the wider number, in the same step.
    it.runIf(lists)("what a wider number holds stays the item's", () => {
      const was = "9. nine¦ 九\n\n   more\n\n       code";
      const e = editor(was, false, lists);
      e.enter();
      expect(e.shown()).toBe("9. nine\n10. ¦九\n\n    more\n\n        code");
      expect(e.ed.changes).toBe(1);
      e.undo();
      expect(e.shown()).toBe(was);
    });

    it("what was typed just before it is a step of its own", () => {
      const e = editor("- [ ] call¦ 银行 the bank", false, lists);
      e.type("ed");
      e.enter();
      expect(e.shown()).toBe("- [ ] called\n- [ ] ¦银行 the bank");
      e.undo();
      expect(e.shown()).toBe("- [ ] called¦ 银行 the bank");
      e.undo();
      expect(e.shown()).toBe("- [ ] call¦ 银行 the bank");
    });

    // Codex's review: as one change, the filter that keeps a hidden id on its line wrote "\n" there.
    it.each([...CASES, ["- Words¦  ^f-abcd\nnext", ""]])(
      "with Windows line ends, %j writes no bare line end",
      (was) => {
        const e = editor(was, true, lists);
        const lines = e.ed.state.doc.lines;
        e.enter();
        e.shown();
        expect(e.ed.state.sliceDoc()).not.toMatch(/(?<!\r)\n/);
        expect(e.ed.state.doc.lines).toBe(lines + 1);
      },
    );
  });
});
