import { insertNewlineAndIndent } from "@codemirror/commands";
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  EditorSelection,
  EditorState,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { blockIdGuard, withoutBlockIds } from "./blockIds.ts";

/** A note with the caret at `|`, the guard on. */
function note(text: string): EditorState {
  const caret = text.indexOf("|");
  return EditorState.create({
    doc: text.replace("|", ""),
    selection: EditorSelection.cursor(caret),
    extensions: [markdown({ base: markdownLanguage }), blockIdGuard],
  });
}

/** The note after one change, as the editor would make it, with the caret shown as `|`. */
function after(state: EditorState, spec: TransactionSpec): string {
  const next = state.update(spec).state;
  const at = next.selection.main.head;
  return `${next.doc.sliceString(0, at)}|${next.doc.sliceString(at)}`;
}

const typed = (state: EditorState, text: string, at = state.selection.main.head) =>
  after(state, {
    changes: { from: at, insert: text },
    selection: EditorSelection.cursor(at + text.length),
    userEvent: "input.type",
  });

describe("block ids kept whole on the line being written (4 November 2026)", () => {
  it("keeps the caret before an id when it is put at the line's end", () => {
    const s = note("|Words ^f-abcd\nNext");
    expect(after(s, { selection: EditorSelection.cursor(13) })).toBe("Words| ^f-abcd\nNext");
  });

  it("types before the id, as typed before it", () => {
    expect(typed(note("Words| ^f-abcd\nNext"), " more")).toBe("Words more| ^f-abcd\nNext");
  });

  it("types before the id when the browser puts the typing after it", () => {
    expect(typed(note("Words| ^f-abcd\nNext"), "!", 13)).toBe("Words!| ^f-abcd\nNext");
  });

  it("joins the next line's words before the id with Delete, the caret where they meet", () => {
    // Delete steps over the hidden id: the editor asks to take the id and the line break.
    const s = note("Words| ^f-abcd\nNext ^f-wxyz\n");
    expect(after(s, { changes: { from: 5, to: 14 }, userEvent: "delete.forward" })).toBe(
      "Words|Next ^f-abcd\n",
    );
    // Or only the line break, from the line's very end.
    expect(after(s, { changes: { from: 13, to: 14 }, userEvent: "delete.forward" })).toBe(
      "Words|Next ^f-abcd\n",
    );
  });

  it("joins with Backspace at the next line's start", () => {
    const s = note("Words ^f-abcd\n|Next\n");
    expect(after(s, { changes: { from: 13, to: 14 }, userEvent: "delete.backward" })).toBe(
      "Words|Next ^f-abcd\n",
    );
  });

  it("takes the id with every word of the line", () => {
    const s = note("Words ^f-abcd|\nNext");
    expect(after(s, { changes: { from: 0, to: 5 }, userEvent: "delete.backward" })).toBe("|\nNext");
  });

  it("leaves an input method's composing where the browser puts it", () => {
    const s = note("Words| ^f-abcd\nNext");
    const next = s.update({ changes: { from: 13, insert: "中" }, userEvent: "input.type.compose" });
    expect(next.state.doc.toString()).toBe("Words ^f-abcd中\nNext");
  });

  it("leaves words that only look like an id, and ids in code, as typed", () => {
    expect(typed(note("E = mc ^2|"), "x")).toBe("E = mc ^2x|");
    expect(typed(note("```\ncode ^f-abcd|\n```"), "!")).toBe("```\ncode ^f-abcd!|\n```");
  });
});

/** The note after a key's command, as the editor runs it, with the caret shown as `|`. */
function pressed(
  state: EditorState,
  command: typeof insertNewlineContinueMarkup | typeof insertNewlineAndIndent,
): string {
  let next = state;
  command({ state, dispatch: (tr: Transaction) => (next = tr.state) });
  const at = next.selection.main.head;
  return `${next.doc.sliceString(0, at)}|${next.doc.sliceString(at)}`;
}

describe("Enter at a line's end leaves its id where it is (28 November 2026)", () => {
  // An echoed bullet, Enter, and the next bullet written: the id went down with the new line, and
  // the note the bullet was echoed into showed the new bullet instead.
  it("a list item: the new item starts after the id", () => {
    expect(pressed(note("- Echoed words| ^f-abcd\n"), insertNewlineContinueMarkup)).toBe(
      "- Echoed words ^f-abcd\n- |\n",
    );
  });

  it("a numbered item with items after it: the new item after the id, the rest renumbered (Codex review)", () => {
    expect(
      pressed(note("1. First thought| ^f-abcd\n2. Next thought\n"), insertNewlineContinueMarkup),
    ).toBe("1. First thought ^f-abcd\n2. |\n3. Next thought\n");
  });

  it("a paragraph: the new line starts after the id", () => {
    const s = note("Echoed words| ^f-abcd\nNext");
    expect(
      after(s, {
        changes: { from: 12, insert: "\n" },
        selection: EditorSelection.cursor(13),
        userEvent: "input",
      }),
    ).toBe("Echoed words ^f-abcd\n|\nNext");
  });

  // Select the line's last word and press Enter: the word goes and the id stays on its line (D's
  // review, 29 November 2026: the id went down onto the new line).
  // With a selection the list's own Enter steps aside and the editor's plain Enter runs.
  it("a list item's last word selected: the new line starts after the id", () => {
    const s = note("- Echoed words ^f-abcd\n- Next\n");
    const sel = s.update({ selection: EditorSelection.range(9, 14) }).state;
    expect(insertNewlineContinueMarkup({ state: sel, dispatch: () => {} })).toBe(false);
    const out = pressed(sel, insertNewlineAndIndent);
    expect(out.split("\n")[0]).toBe("- Echoed  ^f-abcd");
    expect(out.indexOf("|")).toBeGreaterThan(out.indexOf("^f-abcd"));
    expect(out.match(/\^f-abcd/g)?.length).toBe(1);
  });

  it("a paragraph with the editor's plain Enter, which takes the space after the caret", () => {
    const s = note("Echoed words| ^f-abcd\nNext");
    expect(insertNewlineContinueMarkup({ state: s, dispatch: () => {} })).toBe(false);
    expect(pressed(s, insertNewlineAndIndent)).toBe("Echoed words ^f-abcd\n|\nNext");
  });

  it("a paragraph's last word selected: the new line starts after the id", () => {
    const s = note("Echoed words ^f-abcd\nNext");
    expect(
      after(s, {
        changes: { from: 7, to: 12, insert: "\n" },
        selection: EditorSelection.cursor(8),
        userEvent: "input",
      }),
    ).toBe("Echoed  ^f-abcd\n|\nNext");
  });

  it("Enter mid-line splits the words as before, the id with the line's end", () => {
    const s = note("Echoed| words ^f-abcd\nNext");
    expect(
      after(s, {
        changes: { from: 6, insert: "\n" },
        selection: EditorSelection.cursor(7),
        userEvent: "input",
      }),
    ).toBe("Echoed\n| words ^f-abcd\nNext");
  });
});

// Duplicate in the block menu writes a block again (blocks.ts, duplicateAt). Found by an outside read
// of the code (OpenAI, 19 December 2026).
describe("a block written a second time", () => {
  const again = (text: string, lineBreak = "\n") => {
    const state = EditorState.create({
      doc: text.replaceAll("\n", lineBreak),
      extensions: [markdown({ base: markdownLanguage }), EditorState.lineSeparator.of(lineBreak)],
    });
    return withoutBlockIds(state, 0, state.doc.length);
  };

  it.each([
    ["a line's id", "Words ^f-abcd", "Words"],
    ["each item's id", "- one ^a1\n- two ^b-2\n  - three ^c3", "- one\n- two\n  - three"],
    ["words after a ^", "Words ^f-abcd more", "Words ^f-abcd more"],
    // "$$" as a price is no maths (Claude's review, 20 December 2026).
    [
      "an id beside a price",
      "- Dishoom: $$ ^a1\n  - book ahead ^b2",
      "- Dishoom: $$\n  - book ahead",
    ],
    [
      "each id in a list of prices",
      "- Dishoom $$ ^a1\n- Hoppers $$ ^b2\n- Gymkhana $$$ ^c3",
      "- Dishoom $$\n- Hoppers $$\n- Gymkhana $$$",
    ],
    [
      "each id where the price comes first",
      "- $$ Dishoom ^a1\n- $$ Hoppers ^b2",
      "- $$ Dishoom\n- $$ Hoppers",
    ],
    ["an id under a $$ never closed", "$$ each ^a1\n\nWords $$ ^b2", "$$ each\n\nWords $$"],
    ["a table's id, on its own line", "| a |\n| - |\n| b |\n^t1", "| a |\n| - |\n| b |"],
    ["a quote's id, on its own line", "> one\n> ^q1", "> one"],
    ["an id under a blank line", "- a\n\n^l1\n\nNext", "- a\n\nNext"],
    ["an id before a list, a heading", "Words ^a1\n- one ^b2\n# Head ^c3", "Words\n- one\n# Head"],
    ["an id with a space after it", "Words ^a1 ", "Words"],
  ])("loses %s", (_, text, copy) => {
    expect(again(text)).toBe(copy);
  });

  it.each([
    ["a code block", "```sh\ngrep ^ERROR\nx ^T\n```"],
    ["a code block in an item", "- item\n  ```sh\n  grep ^ERROR\n  ```"],
    ["a code block in a quote", "> ```sh\n> grep ^ERROR\n> ```"],
    ["indented code", "    grep ^ERROR\n    x ^T"],
    ["maths", "$$\na ^T\nb ^2\n$$"],
    ["maths with an exponent alone on a line", "$$\na\n^T\n- b ^2\n$$"],
    ["maths in an item", "- item\n  $$\n  a ^T\n  $$"],
    ["maths in a quote", "> $$\n> a ^T\n> $$"],
    ["a ^word on a line of its own in a paragraph", "Keys:\n^C\nstops it"],
    ["a ^word at a line's end in a paragraph that goes on", "Press ^C\nto stop it"],
    ["maths begun in a line", "Words $$a ^T\nb$$ more"],
    ["a code line of only a ^word", "```\nx\n^ERROR\n```"],
  ])("keeps %s whole", (_, text) => {
    expect(again(text)).toBe(text);
  });

  it("loses the ids beside code, and keeps the code's own", () => {
    expect(again("- run ^a1\n  ```\n  grep ^ERROR\n  ```\n- next ^b2")).toBe(
      "- run\n  ```\n  grep ^ERROR\n  ```\n- next",
    );
  });

  it("parts its lines by one line feed in a note with Windows line ends", () => {
    expect(again("> one\n> two ^q1", "\r\n")).toBe("> one\n> two");
  });
});
