import { describe, expect, test } from "vitest";
import { wordsOnce } from "./peekWords.ts";

describe("a citation's words found again in the peek (docs/ask-signature-plan.md, part B)", () => {
  test("width, case, spaces and punctuation do not decide, as in core", () => {
    const text = "Ｓhipping  slips, to April!";
    const at = wordsOnce(text, "shipping slips to april");
    expect(at && text.slice(...at)).toBe("Ｓhipping  slips, to April");
  });

  test("the words as rendered, found once, in the text's own characters", () => {
    const text = "Supplier call\nShipping slips to April, they said.";
    const at = wordsOnce(text, "shipping slips to april");
    expect(at && text.slice(...at)).toBe("Shipping slips to April");
    // Across a block's edge, where the rendered text has no space.
    const joined = "The plan changed.Shipping slips";
    expect(wordsOnce(joined, "changed. Shipping")).not.toBeNull();
    const zh = "会议记录：发货推迟到四月。";
    const z = wordsOnce(zh, "发货推迟到四月");
    expect(z && zh.slice(...z)).toBe("发货推迟到四月");
  });

  test("nothing lit when the words are not there, are there twice, or are too short", () => {
    expect(wordsOnce("Tea at four.", "coffee at four")).toBeNull();
    expect(wordsOnce("Tea at four. Tea at four.", "tea at four")).toBeNull();
    expect(wordsOnce("Tea.", "t")).toBeNull();
  });

  test("a character outside the basic plane is taken whole", () => {
    const text = "Note 𠀀𠀁 here";
    const at = wordsOnce(text, "𠀀𠀁");
    expect(at && text.slice(...at)).toBe("𠀀𠀁");
  });
});
