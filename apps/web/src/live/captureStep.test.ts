import { history, historyField, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import {
  additionSteps,
  additions,
  additionUndoneBy,
  redoIsAddition,
  undoIsAddition,
  withAddition,
} from "./captureStep.ts";
import { noteCaptureAdd, takeCaptureAdd, tookVersion, versionTaken } from "./putInto.ts";

/** An editor's state with its history, and every transaction it went through. */
function editor(doc: string, from?: EditorState) {
  let state = from ?? EditorState.create({ doc, extensions: [history(), additionSteps] });
  const seen: Transaction[] = [];
  const target = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      seen.push(tr);
      state = tr.state;
    },
  };
  return { target, seen, doc: () => state.doc.toString(), last: () => seen.at(-1) as Transaction };
}
type Ed = ReturnType<typeof editor>;

/** The editor takes a capture's addition in as its own step, as LiveEditor's put does. */
function add(e: Ed, id: string, words: string) {
  const end = e.doc().length;
  e.target.dispatch(
    e.target.state.update({
      ...withAddition(
        e.target.state,
        { from: end, to: end, insert: words },
        { id, hash: `h-${id}` },
      ),
      annotations: [isolateHistory.of("full")],
    }),
  );
}
const type = (e: Ed, at: number, text: string) =>
  e.target.dispatch(
    e.target.state.update({ changes: { from: at, insert: text }, userEvent: "input.type" }),
  );
/** A change from elsewhere (another app, a reload of the note), kept out of the history. */
const fromElsewhere = (e: Ed, changes: { from: number; to?: number; insert?: string }) =>
  e.target.dispatch(
    e.target.state.update({ changes, annotations: Transaction.addToHistory.of(false) }),
  );

describe("a capture added to the open note", () => {
  test("its undo is known, after the typing that followed it is undone", () => {
    const e = editor("# Note\n");
    add(e, "c1", "\nKept words\n");
    type(e, 0, "Hi ");
    expect(undoIsAddition(e.target.state)).toBe(false);
    undo(e.target);
    expect(e.doc()).toBe("# Note\n\nKept words\n");
    expect(additionUndoneBy(e.last())).toBeUndefined();
    expect(undoIsAddition(e.target.state)).toBe(true);
    undo(e.target);
    expect(e.doc()).toBe("# Note\n");
    expect(additionUndoneBy(e.last())?.id).toBe("c1");
    // Another editor with the same words and the same history is not this one's.
    const other = editor("# Note\n");
    other.target.dispatch(
      other.target.state.update({
        changes: { from: 7, insert: "\nKept words\n" },
        annotations: [isolateHistory.of("full")],
      }),
    );
    expect(undoIsAddition(other.target.state)).toBe(false);
  });

  test("still known after the state is kept and brought back, as Back and an update reload do", () => {
    const e = editor("# Kept\n");
    add(e, "c2", "\nWords\n");
    const fields = { history: historyField, additions };
    const json = e.target.state.toJSON(fields);
    const back = editor(
      "",
      EditorState.fromJSON(json, { extensions: [history(), additionSteps] }, fields),
    );
    undo(back.target);
    expect(back.doc()).toBe("# Kept\n");
    expect(additionUndoneBy(back.last())?.id).toBe("c2");
  });

  test("still known when a change from elsewhere came in before and after it (Codex recheck)", () => {
    const e = editor("# Note\nend\n");
    add(e, "c4", "\nKept words\n");
    fromElsewhere(e, { from: 0, insert: "Another app's line\n" });
    fromElsewhere(e, { from: e.doc().length, insert: "And one more\n" });
    expect(undoIsAddition(e.target.state)).toBe(true);
    undo(e.target);
    expect(e.doc()).toBe("Another app's line\n# Note\nend\nAnd one more\n");
    expect(additionUndoneBy(e.last())?.id).toBe("c4");
  });

  test("its words moved by cut and paste: undoing the paste is not the capture's Undo", () => {
    const e = editor("# Note\n");
    add(e, "c5", "Kept words\n");
    const [from, to] = [7, 18];
    e.target.dispatch(e.target.state.update({ changes: { from, to }, userEvent: "delete.cut" }));
    e.target.dispatch(
      e.target.state.update({
        changes: { from: 0, insert: "Kept words\n" },
        userEvent: "input.paste",
        annotations: [isolateHistory.of("full")],
      }),
    );
    expect(undoIsAddition(e.target.state)).toBe(false);
    undo(e.target);
    expect(additionUndoneBy(e.last())).toBeUndefined();
    // The cut undone puts the words back where they were: the next Cmd-Z is the capture's Undo.
    undo(e.target);
    expect(additionUndoneBy(e.last())).toBeUndefined();
    expect(e.doc()).toBe("# Note\nKept words\n");
    undo(e.target);
    expect(additionUndoneBy(e.last())?.id).toBe("c5");
    expect(e.doc()).toBe("# Note\n");
  });

  test("an edit at either edge of its words, undone, leaves the next Cmd-Z the capture's Undo (Claude's review)", () => {
    for (const [from, to] of [
      [18, 19],
      [7, 8],
    ] as const) {
      const e = editor("# Note\n");
      add(e, `e${from}`, "\nKept words\n");
      e.target.dispatch(
        e.target.state.update({ changes: { from, to }, userEvent: "delete.backward" }),
      );
      undo(e.target);
      expect(e.doc()).toBe("# Note\n\nKept words\n");
      undo(e.target);
      expect(additionUndoneBy(e.last())?.id).toBe(`e${from}`);
    }
  });

  test("a change from elsewhere inside its words: the undo is still the capture's, to be refused on disk", () => {
    const e = editor("# Note\n");
    add(e, "c6", "\nKept words\n");
    fromElsewhere(e, { from: 8, insert: "X\n" });
    undo(e.target);
    expect(additionUndoneBy(e.last())?.id).toBe("c6");
  });

  test("brought back from a kept state, known by its words when a change from elsewhere touched it", () => {
    const e = editor("# Note\n");
    add(e, "c7", "\nKept words\n");
    const fields = { history: historyField, additions };
    const back = editor(
      "",
      EditorState.fromJSON(
        e.target.state.toJSON(fields),
        { extensions: [history(), additionSteps] },
        fields,
      ),
    );
    fromElsewhere(back, { from: 7, insert: "Before it\n" });
    undo(back.target);
    expect(back.doc()).toBe("# Note\nBefore it\n");
    expect(additionUndoneBy(back.last())?.id).toBe("c7");
    expect(redoIsAddition(back.target.state)).toBe(true);
  });

  test("once its words are out, redo passes over it at once, before its Undo has answered (Codex recheck)", () => {
    const e = editor("# Note\n");
    add(e, "c3", "\nKept words\n");
    expect(redoIsAddition(e.target.state)).toBe(false);
    undo(e.target);
    const seen = e.seen.length;
    expect(redoIsAddition(e.target.state)).toBe(true);
    // Looked at without dispatching anything.
    expect(e.seen.length).toBe(seen);
    // An ordinary redo is not, even of the same words in the same place.
    type(e, 0, "Hi ");
    undo(e.target);
    expect(redoIsAddition(e.target.state)).toBe(false);
    redo(e.target);
    expect(e.doc()).toBe("Hi # Note\n");
    const end = e.doc().length;
    type(e, end, "\nKept words\n");
    undo(e.target);
    expect(redoIsAddition(e.target.state)).toBe(false);
  });

  test("taken as the capture's step only for the version its Keep wrote, once, in time", () => {
    noteCaptureAdd("A.md", "c1", "h2", 1000);
    expect(takeCaptureAdd("B.md", "h2", 1001)).toBeUndefined();
    expect(takeCaptureAdd("A.md", "hX", 1001)).toBeUndefined();
    expect(takeCaptureAdd("A.md", "h2", 1002)).toBe("c1");
    expect(takeCaptureAdd("A.md", "h2", 1003)).toBeUndefined();
    noteCaptureAdd("A.md", "c2", "h3", 1000);
    expect(takeCaptureAdd("A.md", "h3", 1000 + 30_001)).toBeUndefined();
  });

  test("the card hears when an editor holds the version, and stops waiting after a while", async () => {
    const got = versionTaken("A.md", "h2", 1000);
    tookVersion("A.md", "h1");
    tookVersion("B.md", "h2");
    tookVersion("A.md", "h2");
    await expect(got).resolves.toBe(true);
    await expect(versionTaken("A.md", "h9", 10)).resolves.toBe(false);
  });
});
