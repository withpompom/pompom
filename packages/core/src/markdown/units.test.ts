import { describe, expect, it } from "vitest";
import { allUnits, blocksOf, unitAt } from "./units.ts";

describe("pictures on lines of their own (1 November 2026)", () => {
  it("are a block each when no blank line is between them, as the editor's margin shows them", () => {
    const text = "Words.\n\n![[A.png]]\n![b](B.png)\n\nLast.\n";
    expect(blocksOf(text).map((b) => [b.first, b.last])).toEqual([
      [1, 1],
      [3, 3],
      [4, 4],
      [6, 6],
    ]);
    expect(unitAt(text, 4)).toMatchObject({ first: 4, last: 4, label: "Picture" });
    expect(allUnits(text).length).toBe(4);
  });
  it("keep a block id after them with the last, as the editor does", () => {
    expect(blocksOf("![[A.png]]\n![[B.png]]\n\n^abc\n").map((b) => [b.first, b.last])).toEqual([
      [1, 1],
      [2, 4],
    ]);
  });
  it("leave a paragraph with words in it, and pictures in one row, as one block", () => {
    expect(blocksOf("![[A.png]]\nwords after\n").length).toBe(1);
    expect(blocksOf("![[A.png]] ![[B.png]]\n").length).toBe(1);
  });
});
