// The private mark's words (docs/answer-privacy-plan.md, section 7).
import { describe, expect, it } from "vitest";
import { lockWords } from "./privateMark.tsx";

describe("the private mark", () => {
  it("says why for a saved answer private through what it was made from, and only for it", () => {
    expect(lockWords(true)).toBe(
      "Private: made from a note that is private or cannot be checked now.",
    );
    expect(lockWords(false)).toBe("Private");
    expect(lockWords(undefined)).toBe("Private");
  });
});
