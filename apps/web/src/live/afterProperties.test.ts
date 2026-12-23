import { history, isolateHistory, undo } from "@codemirror/commands";
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { afterProperties, closingLine } from "./afterProperties.ts";
import { control } from "./focus.ts";
import { cycleTask, obsidianKeys, wordsStart } from "./keys.ts";
import { foldProperties } from "./livePreview.ts";
import { openProperties, propertiesOpen, READING, rhythm } from "./rhythm.ts";

/** An editor with no page: its state, and what a command needs of a view. */
function open(doc: string, sep = "\n") {
  const view = {
    state: EditorState.create({
      doc,
      extensions: [
        EditorState.lineSeparator.of(sep),
        markdown({ base: markdownLanguage }),
        history(),
        propertiesOpen,
        rhythm(READING),
        afterProperties,
        obsidianKeys,
      ],
    }),
    dispatch(...specs: (TransactionSpec | Transaction)[]) {
      const one = specs[0] as Transaction;
      view.state = (one.state ? one : view.state.update(...(specs as TransactionSpec[]))).state;
    },
  };
  // Where a note's cursor is put as it opens.
  view.dispatch({ selection: { anchor: wordsStart(view.state) } });
  return view;
}
type View = ReturnType<typeof open>;
const run = (v: View, command: (view: EditorView) => boolean) =>
  command(v as unknown as EditorView);
/** Typed at the cursor, as the editor types it. */
const type = (v: View, text: string, userEvent = "input.type") =>
  v.dispatch({ ...v.state.replaceSelection(v.state.toText(text)), userEvent });
const text = (v: View) => v.state.sliceDoc();
const head = (v: View) => v.state.selection.main.head;

const NOTES: [string, string, string][] = [
  ["a note", "---\nid: a1b2\n---", "\n"],
  ["Windows line ends", "---\r\nid: a1b2\r\ntags: [x]\r\n---", "\r\n"],
  ["a byte order mark", "\uFEFF---\nid: a1b2\n---", "\n"],
  ["a byte order mark and Windows line ends", "\uFEFF---\r\nid: a1b2\r\n---", "\r\n"],
  ["a list last, and spaces after the dashes", "---\ntags:\n  - a\n---  ", "\n"],
];

describe.each(NOTES)("a note that ends at its properties: %s", (_name, doc, sep) => {
  test("its closing line is there to write on, the cursor in it, and opening it changes nothing", () => {
    const v = open(doc, sep);
    const last = v.state.doc.line(v.state.doc.lines);
    expect(closingLine(v.state)).toEqual({ from: last.from, to: last.to });
    expect(head(v)).toBe(v.state.doc.length);
    expect(text(v)).toBe(doc);
    // The lines above folded whole; the closing line's dashes alone hidden, in their line.
    const drawn: [number, number, boolean][] = [];
    foldProperties(v.state).between(0, last.to, (from, to, d) => {
      drawn.push([from, to, d.spec.block === true]);
    });
    expect(drawn).toEqual([
      [0, last.from - 1, true],
      [last.from, last.to, false],
    ]);
  });

  test.each([
    ["a letter", "a", "input.type"],
    ["a dash", "-", "input.type"],
    ["Chinese", "你好", "input.type.compose.start"],
    ["a paste of two lines", `One.${sep}Two.`, "input.paste"],
    ["a drop", "dropped", "input.drop"],
    ["text dragged", "dragged", "move.drop"],
    ["the / menu", "/", "input.type"],
    ["the @ menu", "@", "input.type"],
    ["a link's brackets", "[[", "input.type"],
  ])(
    "%s goes on a new line, the cursor after it, and one undo takes it back",
    (_what, put, event) => {
      const v = open(doc, sep);
      type(v, put, event);
      expect(text(v)).toBe(`${doc}${sep}${put}`);
      expect(head(v)).toBe(v.state.doc.length);
      type(v, "b");
      expect(text(v)).toBe(`${doc}${sep}${put}b`);
      while (undo(v as never));
      expect(text(v)).toBe(doc);
      expect(head(v)).toBe(v.state.doc.length);
    },
  );

  test("one undo is enough", () => {
    const v = open(doc, sep);
    type(v, "a");
    undo(v as never);
    expect(text(v)).toBe(doc);
  });

  test("Enter, and Cmd-Enter's task, as in a note whose properties end with a break", () => {
    for (const [command, put] of [
      [insertNewlineContinueMarkup, sep],
      [cycleTask, "- [ ] "],
    ] as const) {
      const v = open(doc, sep);
      const broken = open(`${doc}${sep}`, sep);
      for (const x of [v, broken])
        if (!run(x, command as (view: EditorView) => boolean)) type(x, sep, "input");
      expect(text(v)).toBe(`${doc}${sep}${put}`);
      expect(text(v)).toBe(text(broken));
      expect(head(v)).toBe(head(broken));
      undo(v as never);
      expect(text(v)).toBe(doc);
    }
  });

  test("words put in without a key, as a pasted file's are, go there too", () => {
    const v = open(doc, sep);
    v.dispatch({
      changes: { from: v.state.doc.length, insert: "![[a.png]]" },
      annotations: [control.of(true), isolateHistory.of("full")],
    });
    expect(text(v)).toBe(`${doc}${sep}![[a.png]]`);
    expect(v.state.doc.lineAt(head(v)).number).toBe(v.state.doc.lines);
  });

  test("a deletion never reaches the properties, nor does a click or Up", () => {
    const v = open(doc, sep);
    const end = v.state.doc.length;
    v.dispatch({ changes: { from: end - 1, to: end }, userEvent: "delete.backward" });
    v.dispatch({ changes: { from: 0, to: end }, userEvent: "delete.selection" });
    expect(text(v)).toBe(doc);
    v.dispatch({ selection: { anchor: 2 }, userEvent: "select.pointer" });
    expect(head(v)).toBe(end);
    // Written, and all of it deleted: Backspace stops at the line it is on.
    type(v, "a");
    v.dispatch({ changes: { from: end + 1, to: end + 2 }, userEvent: "delete.backward" });
    v.dispatch({ changes: { from: end, to: end + 1 }, userEvent: "delete.backward" });
    expect(text(v)).toBe(`${doc}${sep}`);
  });

  test("a change taken in from the file is exact", () => {
    const v = open(doc, sep);
    v.dispatch({ changes: { from: v.state.doc.length, insert: `${sep}${sep}Words.` } });
    expect(text(v)).toBe(`${doc}${sep}${sep}Words.`);
  });
});

describe("other notes are as they were", () => {
  test.each([
    ["a break after the properties", "---\nid: a1b2\n---\n"],
    ["words after them", "---\nid: a1b2\n---\nWords."],
    ["no properties", "Words.\n\n---"],
    ["properties nothing closes", "---\nid: a1b2\n"],
    ["nothing", ""],
  ])("%s", (_name, doc) => {
    const v = open(doc);
    expect(closingLine(v.state)).toBe(null);
    v.dispatch({ selection: { anchor: v.state.doc.length } });
    type(v, "a");
    expect(text(v)).toBe(`${doc}a`);
  });

  test("the properties open for editing are written in as they stand", () => {
    const v = open("---\nid: a1b2\n---");
    v.dispatch({ effects: openProperties.of(true) });
    expect(closingLine(v.state)).toBe(null);
    v.dispatch({ changes: { from: 12, insert: "c" }, userEvent: "input.type" });
    expect(text(v)).toBe("---\nid: a1b2c\n---");
  });
});
