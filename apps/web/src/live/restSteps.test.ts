// Undo at rest (docs/keyboard-plan.md, section 9, decision 2): the count of steps made at rest.
import { history, historyField, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { control, restExt, resting, restingState, restSteps } from "./resting.ts";

/** A note's state, at rest or being written, with the history and the count. */
function note(doc: string, atRest = true) {
  let state = EditorState.create({
    doc,
    extensions: [history(), restingState(atRest, () => false)],
  });
  const dispatch = (tr: Transaction) => {
    state = tr.state;
  };
  return {
    get state() {
      return state;
    },
    /** A change made at rest by a control, its own step. */
    step(insert: string, at = 0, extra: Partial<TransactionSpec> = {}) {
      state = state.update({
        changes: { from: at, insert },
        annotations: [control.of(true), isolateHistory.of("full")],
        ...extra,
      }).state;
    },
    /** A change at rest with no isolation and no user event, as an unmarked caller might make. */
    plain(insert: string) {
      state = state.update({ changes: { from: 0, insert }, annotations: control.of(true) }).state;
    },
    write(insert: string) {
      state = state.update({
        changes: { from: 0, insert },
        annotations: isolateHistory.of("full"),
        userEvent: "input.type",
      }).state;
    },
    /** A change from another app: kept out of the history. */
    foreign(change: { from: number; to?: number; insert?: string }) {
      state = state.update({
        changes: change,
        annotations: [control.of(true), Transaction.addToHistory.of(false)],
      }).state;
    },
    undo: () => undo({ state, dispatch }),
    redo: () => redo({ state, dispatch }),
    counts: () => ({ ...state.field(restSteps) }),
    rest(on: boolean) {
      state = state.update({ effects: resting.reconfigure(restExt(on)) }).state;
    },
  };
}

describe("steps made at rest", () => {
  it("counts each isolated change made at rest, one step each, and undo and redo move one across", () => {
    const n = note("a\n");
    n.step("x");
    n.step("y");
    expect(n.counts()).toEqual({ undo: 2, redo: 0 });
    n.undo();
    expect(n.counts()).toEqual({ undo: 1, redo: 1 });
    expect(n.state.doc.toString()).toBe("xa\n");
    n.redo();
    expect(n.counts()).toEqual({ undo: 2, redo: 0 });
    // A new step empties redo, as the history does.
    n.undo();
    n.step("z");
    expect(n.counts()).toEqual({ undo: 2, redo: 0 });
  });

  it("starts again at zero when the note goes to be written in or comes to rest, so redo never reaches a step undone while writing", () => {
    const n = note("a\n");
    n.step("x");
    n.rest(false);
    expect(n.counts()).toEqual({ undo: 0, redo: 0 });
    n.write("w");
    n.undo();
    n.rest(true);
    expect(n.counts()).toEqual({ undo: 0, redo: 0 });
    // The writing undone is in the history's redo, not in the count.
    expect(n.state.field(restSteps).redo).toBe(0);
    n.step("q");
    expect(n.counts()).toEqual({ undo: 1, redo: 0 });
  });

  it("never exceeds what the history keeps, after more than 100 steps", () => {
    const n = note("");
    for (let i = 0; i < 150; i++) n.step("s");
    const { undo: counted } = n.counts();
    expect(counted).toBeGreaterThan(0);
    expect(counted).toBeLessThanOrEqual(150);
    // Undoing as far as the count goes leaves the history with nothing the count could reach.
    let done = 0;
    while (n.counts().undo > 0) {
      expect(n.undo()).toBe(true);
      done++;
    }
    expect(done).toBe(counted);
    // The history's own limit: the oldest steps were dropped, so the count stayed under 150.
    expect(done).toBeLessThan(150);
  });

  it("falls with the history when a change kept out of it overwrote a step", () => {
    const n = note("body\n");
    n.step("added ");
    n.step("more ");
    expect(n.counts().undo).toBe(2);
    // Another app's change takes out exactly what the newest step added: the step has nothing left.
    n.foreign({ from: 0, to: "more ".length });
    expect(n.counts()).toEqual({ undo: 1, redo: 0 });
    // And the rest of the count is still true: one undo, then nothing more to reach.
    expect(n.undo()).toBe(true);
    expect(n.state.doc.toString()).toBe("body\n");
    expect(n.counts()).toEqual({ undo: 0, redo: 1 });
  });

  it("does not count a change kept out of the history, such as a copied link's id", () => {
    const n = note("body\n");
    n.step("added ");
    n.foreign({ from: 0, insert: "^id " });
    expect(n.counts()).toEqual({ undo: 1, redo: 0 });
    expect(n.undo()).toBe(true);
    // The id stays: undo took out the step and nothing else.
    expect(n.state.doc.toString()).toBe("^id body\n");
  });

  it("is saved and restored with the history, as Back keeps it", () => {
    const n = note("a\n");
    n.step("x");
    n.step("y");
    n.undo();
    const json = n.state.toJSON({ history: historyField, restSteps });
    const back = EditorState.fromJSON(
      json,
      { extensions: [history(), restingState(true, () => false)] },
      { history: historyField, restSteps },
    );
    expect(back.field(restSteps)).toEqual({ undo: 1, redo: 1 });
    // A state with no counts saved starts at zero.
    const bare = EditorState.fromJSON(
      n.state.toJSON({ history: historyField }),
      { extensions: [history(), restingState(true, () => false)] },
      { history: historyField },
    );
    expect(bare.field(restSteps)).toEqual({ undo: 0, redo: 0 });
  });

  it("never reaches the writing: changes at rest that were not isolated, and coming to rest, never join a step of the writing", () => {
    const n = note("a\n", false);
    n.write("w1 ");
    n.write("w2 ");
    // Coming to rest with no selection change, then two changes with no isolation and no user event.
    n.rest(true);
    n.plain("p");
    n.plain("q");
    // Joined to each other, never to the writing: one step at rest.
    expect(n.counts().undo).toBe(1);
    expect(n.undo()).toBe(true);
    expect(n.state.doc.toString().startsWith("w2 w1 ")).toBe(true);
    expect(n.state.doc.toString()).not.toContain("p");
    expect(n.counts().undo).toBe(0);
    // Refused from here: the writing is still in the history, and the count does not reach it.
  });

  it("goes back through 110 steps at rest and no further, the writing beneath it intact", () => {
    const n = note("body\n", false);
    n.write("one ");
    n.write("two ");
    n.rest(true);
    for (let i = 0; i < 110; i++) n.step("s");
    let undone = 0;
    while (n.counts().undo > 0) {
      expect(n.undo()).toBe(true);
      undone++;
    }
    expect(undone).toBeGreaterThan(90);
    expect(undone).toBeLessThanOrEqual(110);
    // The writing is intact: the text under the steps at rest is exactly what was written.
    expect(n.state.doc.toString()).toBe("two one body\n");
  });
});
