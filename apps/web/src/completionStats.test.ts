import { describe, expect, it } from "vitest";
import { helpedOf } from "./completionStats.ts";

const zero = { shown: 0, taken: 0, declined: 0, letters: 0 };

describe("how completion helped, on the settings page (completion plan, section 6)", () => {
  it("says nothing until something was shown", () => {
    expect(
      helpedOf({ days: 30, word: zero, name: zero, sequence: zero, phrase: zero, date: zero }),
    ).toBeUndefined();
  });
  it("adds the kinds together, in plain words, turn-downs only when there are some", () => {
    expect(
      helpedOf({
        days: 30,
        word: { shown: 1200, taken: 400, declined: 0, letters: 1830 },
        name: { shown: 3, taken: 2, declined: 0, letters: 12 },
        sequence: { shown: 2, taken: 1, declined: 0, letters: 7 },
        phrase: { shown: 10, taken: 4, declined: 0, letters: 40 },
        date: zero,
      })?.line,
    ).toBe("Last 30 days: 1,215 shown, 407 taken, 1,889 letters saved.");
    expect(
      helpedOf({
        days: 30,
        word: { shown: 2, taken: 0, declined: 1, letters: 0 },
        name: zero,
        sequence: zero,
        phrase: zero,
        date: zero,
      })?.line,
    ).toBe("Last 30 days: 2 shown, 0 taken, 1 turned down, 0 letters saved.");
  });
});
