// The series id and date hidden while writing a repeating task (docs/reminders-review-plan.md,
// Part C): keys and typing stay on the shown side of them, and the file keeps them.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { focusIn, writing } from "./focus.ts";
import { repeatingOn } from "./repeatTick.ts";
import { hiddenIdentityAt, seriesIdHidden } from "./seriesId.ts";

const LINE = "- [ ] Bins out [[Daily/2026-11-09]] 🔁 every Monday · k3f9q2 · 2026-11-09";
const ID = " · k3f9q2 · 2026-11-09";
const SHOWN_END = LINE.length - ID.length;

function editor(doc: string, cursor: number, o: { on?: boolean; writing?: boolean } = {}) {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(0),
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ base: markdownLanguage }),
      repeatingOn.of(o.on ?? true),
      writing,
      seriesIdHidden,
    ],
  });
  // Focused and touched: writing.
  const effects = o.writing === false ? [] : [focusIn.of(true)];
  return state.update({ effects, selection: EditorSelection.cursor(cursor), userEvent: "select" })
    .state;
}
const after = (s: EditorState, spec: TransactionSpec) => s.update(spec).state;
const typed = (s: EditorState, text: string) => {
  const at = s.selection.main.head;
  return after(s, {
    changes: { from: at, insert: text },
    selection: EditorSelection.cursor(at + text.length),
    userEvent: "input.type",
  });
};

describe("the series id hidden while writing", () => {
  it("finds the id and date after the rule, only while writing and with repeating tasks on", () => {
    const s = editor(LINE, 0);
    const id = hiddenIdentityAt(s, 0);
    expect(id && LINE.slice(id.from, id.to)).toBe(ID);
    expect(hiddenIdentityAt(editor(LINE, 0, { writing: false }), 0)).toBeNull();
    expect(hiddenIdentityAt(editor(LINE, 0, { on: false }), 0)).toBeNull();
    expect(hiddenIdentityAt(editor("- [ ] Call the bank", 0), 0)).toBeNull();
  });

  it("rests the cursor before it: a click or End at the line's end lands where the line visibly ends", () => {
    const s = editor(LINE, LINE.length);
    expect(s.selection.main.head).toBe(SHOWN_END);
    const mid = editor(LINE, SHOWN_END + 5);
    expect(mid.selection.main.head).toBe(SHOWN_END);
  });

  it("types at the line's end before it, so the words join the rule and the file keeps the id", () => {
    const s = typed(editor(LINE, LINE.length), ", at 7pm");
    expect(s.doc.toString()).toBe(`${LINE.slice(0, SHOWN_END)}, at 7pm${ID}`);
    expect(s.selection.main.head).toBe(SHOWN_END + ", at 7pm".length);
  });

  it("moves typing that reaches it from a cursor placed after it", () => {
    // Even with the cursor put past the id by a program, a key lands before it.
    const s = editor(LINE, 0);
    const out = after(s, {
      changes: { from: LINE.length, insert: "x" },
      selection: EditorSelection.cursor(LINE.length + 1),
      userEvent: "input.type",
    });
    expect(out.doc.toString()).toBe(`${LINE.slice(0, SHOWN_END)}x${ID}`);
  });

  it("Backspace from where the line visibly ends takes the rule's last letter, never the id", () => {
    const s = editor(LINE, LINE.length);
    // The id is one atom: Backspace from after it would take it all.
    const out = after(s, {
      changes: { from: SHOWN_END, to: LINE.length },
      userEvent: "delete.backward",
    });
    expect(out.doc.toString()).toBe(LINE.slice(0, SHOWN_END - 1) + ID);
    expect(out.selection.main.head).toBe(SHOWN_END - 1);
  });

  it("an ordinary Backspace before it is left alone", () => {
    const s = editor(LINE, SHOWN_END);
    const out = after(s, {
      changes: { from: SHOWN_END - 1, to: SHOWN_END },
      userEvent: "delete.backward",
    });
    expect(out.doc.toString()).toBe(LINE.slice(0, SHOWN_END - 1) + ID);
  });

  it("Delete at the line's visible end joins the next line before the id", () => {
    const doc = `${LINE}\nmore words`;
    const s = editor(doc, SHOWN_END);
    const out = after(s, {
      changes: { from: SHOWN_END, to: LINE.length },
      userEvent: "delete.forward",
    });
    expect(out.doc.toString()).toBe(`${LINE.slice(0, SHOWN_END)}more words${ID}`);
  });

  it("deleting to the line's start takes the id with the rule, so none is left showing", () => {
    const s = editor(LINE, SHOWN_END);
    const out = after(s, { changes: { from: 0, to: SHOWN_END }, userEvent: "delete.backward" });
    expect(out.doc.toString()).toBe("");
  });

  it("deleting a word from a cursor after it takes only the word", () => {
    const s = editor(LINE, 0);
    const start = LINE.lastIndexOf(" Monday");
    const out = after(s, {
      changes: { from: start, to: LINE.length },
      userEvent: "delete.backward",
    });
    expect(out.doc.toString()).toBe(LINE.slice(0, start) + ID);
  });

  it("a selection across it, or the whole line, takes it", () => {
    const s = editor(`${LINE}\nnext`, 0);
    const sel = after(s, { selection: EditorSelection.range(10, LINE.length + 1) });
    const out = after(sel, {
      changes: { from: 10, to: LINE.length + 1 },
      userEvent: "delete.selection",
    });
    expect(out.doc.toString()).toBe(`${LINE.slice(0, 10)}next`);
  });

  it("Enter where the line visibly ends leaves the id on its line and starts the next after it", () => {
    const s = editor(LINE, LINE.length);
    const out = after(s, {
      changes: { from: SHOWN_END, insert: "\n- [ ] " },
      selection: EditorSelection.cursor(SHOWN_END + 7),
      userEvent: "input",
    });
    expect(out.doc.toString()).toBe(`${LINE}\n- [ ] `);
    expect(out.selection.main.head).toBe(LINE.length + 7);
  });

  it("Enter that also counts the numbers under it on: the cursor is in the new item", () => {
    const doc = `${LINE}\n\n  1. one\n  2. two`;
    const one = doc.indexOf("1. one");
    const insert = "\n\n  1. ";
    const out = after(editor(doc, SHOWN_END), {
      changes: [
        { from: SHOWN_END, to: SHOWN_END + 1, insert },
        { from: one, to: one + 1, insert: "2" },
        { from: one + 9, to: one + 10, insert: "3" },
      ],
      selection: EditorSelection.cursor(SHOWN_END + insert.length),
      userEvent: "input",
    });
    expect(out.doc.toString()).toBe(`${LINE}${insert}\n\n  2. one\n  3. two`);
    expect(out.selection.main.head).toBe(LINE.length + insert.length);
  });

  it("text typed over a selection that ends at it replaces the words only", () => {
    const s = editor(LINE, 0);
    const from = LINE.indexOf("Monday");
    const out = after(s, {
      changes: { from, to: LINE.length, insert: "Tuesday" },
      selection: EditorSelection.cursor(from + 7),
      userEvent: "input.type",
    });
    expect(out.doc.toString()).toBe(LINE.replace("Monday", "Tuesday"));
    const del = after(s, { changes: { from, to: LINE.length }, userEvent: "delete.selection" });
    expect(del.doc.toString()).toBe(LINE.replace("Monday", ""));
  });

  it("Backspace on the 🔁 alone takes the id with it, so none is left showing", () => {
    const s = editor(LINE, 0);
    const at = LINE.indexOf("🔁");
    const out = after(s, { changes: { from: at, to: at + 2 }, userEvent: "delete.backward" });
    expect(out.doc.toString()).toBe(LINE.slice(0, at));
  });

  it("every cursor is kept on the shown side, typing at several line ends at once", () => {
    const other = "- [ ] Bins in [[Daily/2026-11-10]] 🔁 every Tuesday · p2m8x4 · 2026-11-10";
    const doc = `${LINE}\n${other}`;
    const s = editor(doc, 0);
    const two = after(s, {
      selection: EditorSelection.create([
        EditorSelection.cursor(LINE.length),
        EditorSelection.cursor(doc.length),
      ]),
    });
    expect(two.selection.ranges.map((r) => r.head)).toEqual([
      SHOWN_END,
      LINE.length + 1 + other.length - ID.length,
    ]);
    const out = after(s, {
      changes: [
        { from: LINE.length, insert: "!" },
        { from: doc.length, insert: "!" },
      ],
      userEvent: "input.type",
    });
    expect(out.doc.toString()).toBe(
      `${LINE.replace(" · k3f9q2", "! · k3f9q2")}\n${other.replace(" · p2m8x4", "! · p2m8x4")}`,
    );
  });

  it("a block anchor after it: typing and Delete keep it, and the cursor keeps its column", () => {
    const line = `${LINE} ^bins`;
    const s = editor(`${line}\nnext line`, LINE.length);
    expect(s.selection.main.head).toBe(SHOWN_END);
    const del = after(s, {
      changes: { from: SHOWN_END, to: LINE.length },
      userEvent: "delete.forward",
    });
    expect(del.doc.toString()).toBe(`${LINE}^bins\nnext line`);
    const col = after(s, {
      selection: EditorSelection.create([EditorSelection.cursor(LINE.length, 0, undefined, 40)]),
      userEvent: "select",
    });
    expect(col.selection.main.head).toBe(SHOWN_END);
    expect(col.selection.main.goalColumn).toBe(40);
  });

  it("Delete never joins a repeating line below into this one", () => {
    const other = "- [ ] Bins in [[Daily/2026-11-10]] 🔁 every Tuesday · p2m8x4 · 2026-11-10";
    const doc = `${LINE}\n${other}`;
    const s = editor(doc, SHOWN_END);
    const out = after(s, {
      changes: { from: SHOWN_END, to: LINE.length },
      userEvent: "delete.forward",
    });
    expect(out.doc.toString()).toBe(doc);
  });

  it("Backspace takes a whole emoji at the rule's end, and a rule with a middle dot still hides", () => {
    const line = "- [ ] Bins [[Daily/2026-11-09]] 🔁 every Monday 🗑️ · k3f9q2 · 2026-11-09";
    const end = line.length - ID.length;
    const s = editor(line, line.length);
    const out = after(s, { changes: { from: end, to: line.length }, userEvent: "delete.backward" });
    expect(out.doc.toString()).toBe(line.replace("🗑️", ""));
    const dotted = "- [ ] 跑步 [[Daily/2026-11-09]] 🔁 每周一·晚上 · k3f9q2 · 2026-11-09";
    const id = hiddenIdentityAt(editor(dotted, 0), 0);
    expect(id && dotted.slice(id.from, id.to)).toBe(ID);
  });

  it("at rest nothing is moved: the whole suffix is the chip", () => {
    const s = editor(LINE, LINE.length, { writing: false });
    expect(s.selection.main.head).toBe(LINE.length);
  });

  it("an input method's composing is never moved", () => {
    const s = editor(LINE, 0);
    const out = after(s, {
      changes: { from: LINE.length, insert: "年" },
      selection: EditorSelection.cursor(LINE.length + 1),
      userEvent: "input.type.compose",
    });
    expect(out.doc.toString()).toBe(`${LINE}年`);
  });
});
