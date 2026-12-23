// An echo's anchor, written into the day while it is being typed in, survives Cmd-Z of the typing
// around it (28 November 2026: the anchors of two echoes went from the day note while writing).
import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";

const run = (s: EditorState, cmd: typeof undo) => {
  let next = s;
  cmd({ state: s, dispatch: (tr: Transaction) => (next = tr.state) });
  return next;
};

describe("an outside anchor and Cmd-Z", () => {
  it("typing a new bullet after an item, the anchor arriving at the item's end, then Cmd-Z", () => {
    let s = EditorState.create({ doc: "- Echoed\n", extensions: [history()] });
    s = s.update({
      changes: { from: 8, insert: "\n- next words" },
      selection: EditorSelection.cursor(21),
      userEvent: "input.type",
    }).state;
    // Filing's anchor at the item's end, taken in as a change from elsewhere (LiveEditor replace).
    s = s.update({
      changes: { from: 8, insert: " ^f-abcd" },
      annotations: [Transaction.addToHistory.of(false)],
    }).state;
    expect(s.doc.toString()).toBe("- Echoed ^f-abcd\n- next words\n");
    s = run(s, undo);
    expect(s.doc.toString()).toBe("- Echoed ^f-abcd\n");
  });
});
