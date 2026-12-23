import { noteWords } from "@pompom/core/find/replace";
import { describe, expect, test } from "vitest";
import { planner } from "./findReplacePlan.ts";

const opts = { matchCase: false, wholeWords: false };

describe("the replace planner", () => {
  test("plans all, one by its place, and says when the one shown is not found again", () => {
    const plan = planner();
    // "Cats" in the heading is found too: Match case is off.
    const text = "# Cats\n\nA cat and a **cat**.\n";
    expect(
      plan({ kind: "plan", text, find: { words: "cat" }, with: "dog", options: opts }),
    ).toEqual({
      changes: [
        { from: 2, to: 5, insert: "dog" },
        { from: 10, to: 13, insert: "dog" },
        { from: 22, to: 25, insert: "dog" },
      ],
      replaced: 3,
      left: 0,
    });
    expect(
      plan({ kind: "plan", text, find: { words: "cat" }, with: "dog", options: opts, onlyAt: 10 }),
    ).toEqual({ changes: [{ from: 10, to: 13, insert: "dog" }], replaced: 1, left: 0 });
    expect(
      plan({ kind: "plan", text, find: { words: "cat" }, with: "dog", options: opts, onlyAt: 11 }),
    ).toEqual({ notFound: true });
  });

  test("a pattern's hits over the segments it gave, with their groups", () => {
    const plan = planner();
    const text = "Ada Lovelace wrote.\n";
    const seg = plan({ kind: "segments", text });
    expect(seg).toEqual({ segments: ["Ada Lovelace wrote."] });
    expect(
      plan({
        kind: "plan",
        text,
        find: { hits: [{ segment: 0, from: 0, to: 12, groups: ["Ada", "Lovelace"] }] },
        with: "$2, $1",
        options: { matchCase: true, wholeWords: false },
      }),
    ).toEqual({ changes: [{ from: 0, to: 12, insert: "Lovelace, Ada" }], replaced: 1, left: 0 });
  });

  test("keeps the last note read: a second plan of the same text does not read it again", () => {
    // Reads counted, not timed: a timing compared under a loaded machine failed on the cloud Mac
    // (18 November 2026, 103 ms warm against 57 ms cold).
    let reads = 0;
    const plan = planner((t) => {
      reads++;
      return noteWords(t);
    });
    const text = `${"A cat sat. ".repeat(2000)}\n`;
    plan({ kind: "segments", text });
    plan({ kind: "plan", text, find: { words: "cat" }, with: "dog", options: opts });
    expect(reads).toBe(1);
    // Other words are read again.
    plan({
      kind: "plan",
      text: `${text}More.\n`,
      find: { words: "cat" },
      with: "dog",
      options: opts,
    });
    expect(reads).toBe(2);
  });
});
