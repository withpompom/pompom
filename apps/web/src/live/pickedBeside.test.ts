// A picture selected by a click, a drawn block next to it (found in review, 17 December 2026): Delete
// is the picture's. It selected the table under the picture instead, and a second Delete took the table.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { drawn, setMap, wholeRanges } from "./drawn.ts";
import { focusIn, writing } from "./focus.ts";
import { chosen, pick, picked } from "./stay.ts";
import { stayDrawn } from "./stayKeys.ts";

const TABLE = "| A | B |\n| --- | --- |\n| 1 | 2 |";

/** A note being written, its table drawn, the cursor at the end of `picture`. */
function note(doc: string, picture: string, clicked: boolean) {
  let now = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), writing, stayDrawn(true), drawn(), picked],
  });
  const step = (spec: TransactionSpec) => {
    now = now.update(spec).state;
  };
  step({ effects: focusIn.of(true) });
  const at = doc.indexOf(TABLE);
  step({
    effects: setMap.of({
      doc: now.doc,
      blocks: [{ kind: "table", from: at, to: at + TABLE.length, html: "<table></table>" }],
    }),
  });
  expect(wholeRanges(now)).toEqual([{ from: at, to: at + TABLE.length }]);
  const from = doc.indexOf(picture);
  const span = { from, to: from + picture.length };
  step({ selection: { anchor: span.to }, effects: clicked ? pick.of(span) : [] });
  /** Whether the drawn blocks' own keys take it. */
  const press = (key: string) =>
    now
      .facet(keymap)
      .flat()
      .filter((b) => b.key === key)
      .some((b) =>
        b.run?.({
          get state() {
            return now;
          },
          dispatch: step,
        } as never),
      );
  return { press, span, step, state: () => now };
}

describe("a picture selected by a click, a table under it", () => {
  const cases: Array<[string, string, string]> = [
    ["the last of a row", "![[a.png]] ![[b.png]]", "![[b.png]]"],
    ["a picture alone", "![[a.png]]", "![[a.png]]"],
    ["in Markdown's own form", "![[a.png]] ![B](b.png)", "![B](b.png)"],
  ];
  for (const [name, row, picture] of cases) {
    test(`${name}: Delete is left to the picture`, () => {
      const n = note(`Words\n\n${row}\n\n${TABLE}\n\nEnd`, picture, true);
      expect(n.press("Delete")).toBe(false);
      expect(n.state().field(picked)).toEqual(n.span);
      expect(n.state().field(chosen)).toBe(null);
    });
    test(`${name}: with only the cursor there, Delete still selects the table first`, () => {
      const doc = `Words\n\n${row}\n\n${TABLE}\n\nEnd`;
      const n = note(doc, picture, false);
      expect(n.press("Delete")).toBe(true);
      expect(n.state().doc.toString()).toBe(doc);
      expect(n.state().field(chosen)?.from).toBe(doc.indexOf(TABLE));
    });
    // Option-Delete and Cmd-Delete, as the editor's own keys ask for them.
    for (const [keys, reach] of [
      ["a word taken forward", 1],
      ["the rest of the line and the blank one", 2],
      ["words as far as into the table", 6],
    ] as const)
      test(`${name}: ${keys} takes the picture, nothing after it`, () => {
        const doc = `Words\n\n${row}\n\n${TABLE}\n\nEnd`;
        const n = note(doc, picture, true);
        n.step({
          changes: { from: n.span.to, to: n.span.to + reach },
          userEvent: "delete.forward",
        });
        expect(n.state().doc.toString()).toBe(doc.replace(picture, ""));
        expect(n.state().selection.main.head).toBe(n.span.from);
      });
    test(`${name}: its whole line taken, the picture selected goes first`, () => {
      const doc = `Words\n\n${row}\n\n${TABLE}\n\nEnd`;
      const n = note(doc, picture, true);
      const at = doc.indexOf(row);
      n.step({ changes: { from: at, to: at + row.length + 1 }, userEvent: "delete.line" });
      expect(n.state().doc.toString()).toBe(doc.replace(picture, ""));
    });
    test(`${name}: a mark taken from the line's start leaves the picture`, () => {
      const doc = `Words\n\n  ${row}\n\n${TABLE}\n\nEnd`;
      const n = note(doc, picture, true);
      const at = doc.indexOf(row) - 2;
      n.step({ changes: { from: at, to: at + 2 }, userEvent: "delete.dedent" });
      expect(n.state().doc.toString()).toBe(doc.replace(`  ${row}`, row));
    });
  }
});
