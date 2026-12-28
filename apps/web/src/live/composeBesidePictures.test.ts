// Chinese beside a picture (17 December 2026): with a picture selected the first letter stayed in
// the note, and in a row of pictures the whole word was lost. Before the input method's first key
// the word gets a line of its own, and a letter typed with no input method goes to the same place.
import { history, redo, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { focusIn, writing } from "./focus.ts";
import { pick, picked } from "./stay.ts";
import { redoneAfterRow, roomToCompose, stayDrawn } from "./stayKeys.ts";

const PIC = "![[a.png]]";

function writingIn(doc: string, spec: TransactionSpec): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), writing, picked, stayDrawn(true), history()],
  });
  return state.update({ effects: focusIn.of(true) }).state.update(spec).state;
}

/** The nth picture of the note selected, as a click does. */
function selected(doc: string, nth = 0): EditorState {
  let from = doc.indexOf(PIC);
  for (let i = 0; i < nth; i++) from = doc.indexOf(PIC, from + 1);
  const to = from + PIC.length;
  return writingIn(doc, { selection: { anchor: to }, effects: pick.of({ from, to }) });
}

const typed = (state: EditorState, text: string, userEvent = "input.type") => {
  const at = state.selection.main.head;
  return state
    .update({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      userEvent,
    })
    .state.doc.toString();
};

describe("an input method's word beside a picture", () => {
  test("a picture selected: after its line", () => {
    expect(roomToCompose(selected(`${PIC}\n\nWords.`))).toEqual({ at: 10, cursor: 12 });
  });
  test("a picture selected in a row: after the whole row, whichever it is", () => {
    for (const nth of [0, 1])
      expect(roomToCompose(selected(`${PIC} ${PIC}\n\nWords.`, nth))).toEqual({
        at: 21,
        cursor: 23,
      });
  });
  test("at a row's start without the cursor above it: before the row", () => {
    const doc = `\n${PIC} ${PIC}\n`;
    const at = writingIn(doc, { selection: { anchor: 1 }, userEvent: "select.pointer" });
    expect(roomToCompose(at)).toEqual({ at: 1, cursor: 1 });
  });
  test("a picture amid words, and a cursor among words, stay as they are", () => {
    expect(roomToCompose(selected(`Before ${PIC} after`))).toBeNull();
    expect(roomToCompose(writingIn("Words.", { selection: { anchor: 3 } }))).toBeNull();
  });
});

describe("a letter typed with a picture selected", () => {
  test("in a row: after the row, never amid it", () => {
    for (const nth of [0, 1])
      expect(typed(selected(`${PIC} ${PIC}\n\nWords.`, nth), "n")).toBe(
        `${PIC} ${PIC}\n\nn\n\nWords.`,
      );
  });
});

describe("words at a row's start without the cursor above it", () => {
  const doc = `\n${PIC} ${PIC}\n`;
  const there = () => writingIn(doc, { selection: { anchor: 1 }, userEvent: "select.pointer" });
  test("typed or pasted: above the row, never in its line", () => {
    for (const event of ["input.type", "input.paste"])
      expect(typed(there(), "Words", event)).toBe(`\nWords\n\n${PIC} ${PIC}\n`);
  });
  test("a command's change: where it was asked for", () => {
    expect(typed(there(), "- [ ] ", "input")).toBe(`\n- [ ] ${PIC} ${PIC}\n`);
  });
  test("a line break: the row moves down, nothing more", () => {
    expect(typed(there(), "\n")).toBe(`\n\n${PIC} ${PIC}\n`);
  });
});

describe("words typed after a row, undone and redone", () => {
  /** The redo of `text` typed at the cursor, as the history makes it. */
  const redoneOf = (state: EditorState, text: string): Transaction => {
    const at = state.selection.main.head;
    let now = state.update({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      userEvent: "input.type",
    }).state;
    let last: Transaction | undefined;
    const dispatch = (tr: Transaction) => {
      last = tr;
      now = tr.state;
    };
    undo({ state: now, dispatch });
    redo({ state: now, dispatch });
    return last as Transaction;
  };
  test("the cursor goes to the end of the words, whichever picture was selected", () => {
    const row = `${PIC} ${PIC} ${PIC}`;
    for (const nth of [0, 1, 2]) {
      const tr = redoneOf(selected(`${row}\n\nWords.`, nth), "x");
      expect(tr.state.doc.toString()).toBe(`${row}\n\nx\n\nWords.`);
      expect(redoneAfterRow(tr) ?? tr.state.selection.main.head).toBe(row.length + 3);
    }
  });
  test("any other redo keeps the cursor the history gives", () => {
    expect(redoneAfterRow(redoneOf(selected(`${PIC}\n\nWords.`), "x"))).toBeNull();
    expect(redoneAfterRow(redoneOf(selected(`- ${PIC} ${PIC}`), "x"))).toBeNull();
    const words = writingIn("Words.", { selection: { anchor: 3 } });
    expect(redoneAfterRow(redoneOf(words, "x"))).toBeNull();
  });
});
