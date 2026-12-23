// Settling a capture by the journal (docs/capture-step2-plan.md parts A and D): each row of the
// outcome tables, the exact key only, nothing settled while a change is not terminal, and trust
// judged by the records id and change ids.
import { describe, expect, test } from "vitest";
import type { Row } from "./queue.ts";
import { type JournalView, judgeRow, keyOf, trusted } from "./settle.ts";

const ID = "aaaaaaaaaaaaaaaa";

function journal(
  changes: { key: string; state: string; id: number; at?: number }[],
  over: Partial<JournalView> = {},
): JournalView {
  return {
    keyed: (key) => {
      const c = changes.filter((x) => x.key === key).at(-1);
      return c ? { id: c.id, state: c.state } : null;
    },
    notePath: () => "Inbox/Note.md",
    recordsId: "r1",
    high: 10,
    prunedThrough: 0,
    ...over,
  };
}

const row = (over: Partial<Row>): Row =>
  ({
    id: ID,
    state: "keeping",
    revision: 1,
    attempt: 2,
    records_id: "r1",
    journal_high: 5,
    ...over,
  }) as Row;

describe("a row by its exact key", () => {
  test("done, needs-you, reversed", () => {
    for (const [state, want] of [
      ["done", { state: "kept", changeId: 7 }],
      ["needs-you", { state: "partly-kept", changeId: 7 }],
      ["reversed", { state: "ready" }],
    ] as const)
      expect(judgeRow(row({}), journal([{ key: keyOf(ID, 1, 2), state, id: 7 }]))).toEqual(want);
  });

  test("a change not yet terminal settles nothing", () => {
    for (const state of ["open", "reversing"])
      expect(judgeRow(row({}), journal([{ key: keyOf(ID, 1, 2), state, id: 7 }]))).toBe("stay");
  });

  test("an older attempt's change is not this one's", () => {
    expect(judgeRow(row({}), journal([{ key: keyOf(ID, 1, 1), state: "done", id: 3 }]))).toEqual({
      state: "ready",
    });
  });

  test("no change: ready when trusted, unsure when not", () => {
    expect(judgeRow(row({}), journal([]))).toEqual({ state: "ready" });
    expect(judgeRow(row({}), journal([], { recordsId: "r2" }))).toEqual({
      state: "ready",
      unsure: true,
    });
    expect(judgeRow(row({}), journal([], { high: 4 }))).toEqual({ state: "ready", unsure: true });
    expect(judgeRow(row({}), journal([], { prunedThrough: 6 }))).toEqual({
      state: "ready",
      unsure: true,
    });
  });

  test("an Undo or a partly kept change that vanished is unsure", () => {
    expect(judgeRow(row({ state: "unkeeping" }), journal([]))).toEqual({
      state: "ready",
      unsure: true,
    });
    expect(judgeRow(row({ state: "partly-kept" }), journal([]))).toEqual({
      state: "ready",
      unsure: true,
    });
  });
});

describe("trusting the journal", () => {
  test("trust: same records, ids not gone back, nothing removed past the Keep", () => {
    const j = journal([]);
    expect(trusted(null, j)).toBe(true);
    expect(trusted({ records_id: "r1", journal_high: 5 }, j)).toBe(true);
    expect(trusted({ records_id: "r1", journal_high: 11 }, j)).toBe(false);
    expect(trusted({ records_id: "r1", journal_high: 5 }, { ...j, prunedThrough: 5 })).toBe(true);
    expect(trusted({ records_id: "r1", journal_high: 5 }, { ...j, prunedThrough: 6 })).toBe(false);
  });
});

describe("Codex's review of merge 1", () => {
  test("done in records restored since the Keep began is unsure, never kept", () => {
    const j = journal([{ key: keyOf(ID, 1, 2), state: "done", id: 7 }], { recordsId: "r2" });
    expect(judgeRow(row({ state: "unkeeping" }), j)).toEqual({ state: "ready", unsure: true });
  });
});
