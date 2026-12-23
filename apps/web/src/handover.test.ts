// Copy for another AI's sheet, the parts that need no page: the sizes it steps through, the input
// it asks core with, the file name Download gives and what it says was left out.
import { describe, expect, test } from "vitest";
import { leftOutLines } from "./HandoverSheet.tsx";
import { CHATBOTS, fileNameOf, inputOf, noteOf, stepSize } from "./handover.ts";

describe("Copy for another AI, the sheet's parts", () => {
  test("Shorter and Longer step through 4,000, 12,000 and 40,000, stopping at either end", () => {
    expect(stepSize(12_000, -1)).toBe(4_000);
    expect(stepSize(12_000, 1)).toBe(40_000);
    expect(stepSize(4_000, -1)).toBeUndefined();
    expect(stepSize(40_000, 1)).toBeUndefined();
  });

  test("each start asks core as `handover` takes it", () => {
    expect(inputOf({ note: "World models.md" })).toEqual({ note: "World models.md" });
    expect(inputOf({ topic: "world models" })).toEqual({ topic: "world models" });
    expect(inputOf({ ask: "t1" })).toEqual({ ask: "t1" });
    expect(inputOf({ selection: { path: "A/B.md", from: 3, to: 9, selected: "passag" } })).toEqual({
      selection: "A/B.md#3-9",
      selected: "passag",
    });
    // The note whose typing is saved first: a note or a selection's, never a topic's or a thread's.
    expect(noteOf({ selection: { path: "A/B.md", from: 0, to: 1, selected: "x" } })).toBe("A/B.md");
    expect(noteOf({ topic: "x" })).toBeUndefined();
  });

  test("Download names the file after the note or topic, safe on every system", () => {
    expect(fileNameOf("World models")).toBe("World models.md");
    expect(fileNameOf('a/b\\c:d*e?f"g<h>i|j')).toBe("a b c d e f g h i j.md");
    expect(fileNameOf("...hidden")).toBe("hidden.md");
    expect(fileNameOf(" \u0000 ")).toBe("Pompom.md");
    expect(fileNameOf("混合 中英 notes")).toBe("混合 中英 notes.md");
    // Kept short, never cut inside a character.
    const long = fileNameOf("世".repeat(300));
    expect(long).toBe(`${"世".repeat(100)}.md`);
  });

  test("what was left out is said in plain words, never the passages", () => {
    expect(leftOutLines({ leftOut: { cut: 0 } })).toEqual([]);
    expect(leftOutLines({ leftOut: { private: 2, cut: 6 } })).toEqual([
      "Left out: 2 private passages.",
      "Cut to fit: 6 passages.",
    ]);
    expect(leftOutLines({ leftOut: { private: 1, cut: 1 } })).toEqual([
      "Left out: 1 private passage.",
      "Cut to fit: 1 passage.",
    ]);
    expect(leftOutLines({ leftOut: { alone: 52_000, cut: 0 } })).toEqual([
      "What you chose alone is 52,000 characters, so nothing else was added.",
    ]);
    expect(leftOutLines({ leftOut: { turns: [2, 3], cut: 0 } })).toEqual([
      "Left out: answers 2, 3, since they used private notes.",
    ]);
  });

  test("the four chatbots open their new chat, with nothing of the text in the address", () => {
    expect(CHATBOTS.map((c) => c.href)).toEqual([
      "https://chatgpt.com/",
      "https://claude.ai/new",
      "https://gemini.google.com/app",
      "https://copilot.microsoft.com/",
    ]);
    for (const c of CHATBOTS) expect(new URL(c.href).search).toBe("");
  });
});
