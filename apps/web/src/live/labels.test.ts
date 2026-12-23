import { describe, expect, test } from "vitest";
import { firstWords } from "./announce.ts";
import { assign, HOME } from "./labels.ts";

describe("jump labels", () => {
  test("single letters from the home row while it is enough", () => {
    expect(assign(0)).toEqual([]);
    expect(assign(3)).toEqual(["A", "S", "D"]);
    expect(assign(7)).toEqual([...HOME]);
  });

  test("beyond the row, the last letters lead pairs and the first stay single; none is a prefix of another", () => {
    for (const n of [8, 12, 20, 30, 42, 49, 80]) {
      const labels = assign(n);
      expect(labels.length).toBe(Math.min(n, 49));
      expect(new Set(labels).size).toBe(labels.length);
      for (const a of labels)
        for (const b of labels) if (a !== b) expect(b.startsWith(a)).toBe(false);
    }
    expect(assign(8).slice(0, 6)).toEqual(["A", "S", "D", "F", "J", "K"]);
    expect(assign(8).slice(6)).toEqual(["LA", "LS"]);
  });
});

describe("what the cursor's block is called", () => {
  test("a block's first words: marks and markdown gone, eight words at most", () => {
    expect(firstWords("## **Plans** for [[World models|models]]")).toBe("Plans for models");
    expect(firstWords("- [ ] Buy tea")).toBe("Buy tea");
    expect(firstWords("> [!note] A callout")).toBe("A callout");
    // Chinese runs on with no spaces: about twenty characters, then a cut.
    expect(
      firstWords(
        "世界模型让机器人在学到的模拟器里规划所以长时间的误差会累积除非用看到的东西去修正它",
      ),
    ).toBe("世界模型让机器人在学到的模拟器里规划所以…");
    expect(firstWords("one two three four five six seven eight nine ten")).toBe(
      "one two three four five six seven eight…",
    );
  });
});
