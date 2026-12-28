// The cursor above a row of pictures (found in review, 17 December 2026): it stands there whichever
// way each picture is written, and not while one of the row's pictures shows its source, where what
// was typed at the source's start went above the row instead.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { focusIn, writing } from "./focus.ts";
import { gapTarget } from "./gapCursor.ts";
import { gapAt, openBlock, openedBlock, picked, picturesIn, setGap } from "./stay.ts";
import { stayDrawn } from "./stayKeys.ts";

function note(doc: string) {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      writing,
      stayDrawn(true),
      picked,
      openedBlock,
    ],
  }).update({ effects: focusIn.of(true) }).state;
}

const ROWS: Array<[string, string]> = [
  ["both in one way", "![[a.png]] ![[b.png]]"],
  ["both in Markdown's way", "![A](a.png) ![B](b.png)"],
  ["the two ways, Markdown's second", "![[a.png]] ![B](b.png)"],
  ["the two ways, Markdown's first", "![A](a.png) ![[b.png]]"],
  ["three, Markdown's in the middle", "![[a.png]] ![B](b.png) ![[c.png]]"],
  ["a title that looks like a picture", '![A](a.png "![[x.png]]") ![[b.png]]'],
];

describe("the cursor above a row of pictures", () => {
  for (const [name, row] of ROWS) {
    const doc = `Words\n\n${row}\n\nEnd`;
    const at = doc.indexOf(row);
    test(`${name}: the pictures are read in their order, each once`, () => {
      const pics = picturesIn(note(doc), at, at);
      const read = pics.map((p) => doc.slice(p.from, p.to));
      expect(read.join(" ")).toBe(row);
    });
    test(`${name}: a cursor come to its start stands above it`, () => {
      const state = note(doc).update({ selection: { anchor: at }, userEvent: "select" }).state;
      expect(gapTarget(state, at)?.row).toBe(true);
      expect(state.field(gapAt)).toBe(at);
    });
    test.each([
      ["ArrowRight", "selects its first picture"],
      ["ArrowDown", "goes on to the line after it"],
      ["Delete", "does nothing"],
    ])(`${name}: %s from the cursor above %s`, (key) => {
      let now = note(doc).update({ selection: { anchor: at }, userEvent: "select" }).state;
      const view = {
        get state() {
          return now;
        },
        dispatch(spec: TransactionSpec) {
          now = now.update(spec).state;
        },
      };
      const taken = now
        .facet(keymap)
        .flat()
        .filter((b) => b.key === key)
        .some((b) => b.run?.(view as never));
      expect(taken).toBe(true);
      expect(now.doc.toString()).toBe(doc);
      const first = picturesIn(now, at, at)[0] as { from: number; to: number };
      expect(now.field(picked)).toEqual(key === "ArrowRight" ? first : null);
      expect(now.selection.main.head).toBe(
        key === "ArrowRight" ? first.to : key === "ArrowDown" ? at + row.length + 1 : at,
      );
      expect(now.field(gapAt)).toBe(key === "Delete" ? at : null);
    });
    test.each([
      ["from the words", false],
      ["from the cursor above", true],
    ])(`${name}: the first picture's source shown %s, what is typed goes in there`, (_, above) => {
      let state = note(doc);
      if (above) state = state.update({ selection: { anchor: at }, effects: setGap.of(at) }).state;
      const first = picturesIn(state, at, at)[0] as { from: number; to: number };
      // As the picture's Show the source button does it (livePreview.ts).
      state = state.update({
        selection: { anchor: first.from },
        effects: openBlock.of(first),
        userEvent: "select",
      }).state;
      expect(state.field(gapAt)).toBe(null);
      state = state.update({
        changes: { from: at, insert: "x" },
        selection: { anchor: at + 1 },
        userEvent: "input.type",
      }).state;
      expect(state.doc.toString()).toBe(`Words\n\nx${row}\n\nEnd`);
    });
  }
});
