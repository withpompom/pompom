import { describe, expect, it } from "vitest";
import { dayWords, leftWords, passageParts } from "./filingWords.ts";

describe("a paragraph's words on the filing card", () => {
  it("reads links and embeds as names, an alias as written", () => {
    expect(passageParts("Tried [[Projects/Gripper.md]] and ![[Wiring#Pins|the pins]].")).toEqual([
      { text: "Tried ", link: false },
      { text: "Gripper", link: true },
      { text: " and ", link: false },
      { text: "the pins", link: true },
      { text: ".", link: false },
    ]);
  });
  it("reads a link to a heading of the same note as the heading (Sonnet review)", () => {
    expect(passageParts("See [[#Next steps]]")).toEqual([
      { text: "See ", link: false },
      { text: "Next steps", link: true },
    ]);
  });
  it("leaves a link to a block of the same note as written, never a bare id", () => {
    expect(passageParts("[[#^abc123]]")).toEqual([{ text: "[[#^abc123]]", link: true }]);
  });
  it("reads a link to a daily note as its day, written or as reader text gives it (review, 21 November 2026)", () => {
    const now = new Date(2026, 10, 21, 12);
    expect(passageParts("Home Insurance renewal. Daily/2026-12-01", now)).toEqual([
      { text: "Home Insurance renewal. ", link: false },
      { text: "Tue 1 Dec", link: true },
    ]);
    expect(passageParts("Due [[Daily/2026-11-20]].", now)).toEqual([
      { text: "Due ", link: false },
      { text: "Yesterday", link: true },
      { text: ".", link: false },
    ]);
    // A path that only looks like one, inside another, is left as written.
    expect(passageParts("See Notes/Daily/2026-12-01 later", now)).toEqual([
      { text: "See Notes/Daily/2026-12-01 later", link: false },
    ]);
  });
});

describe("a day as the card names it", () => {
  it("Today, Yesterday, then the short day; another year says its year", () => {
    const now = new Date(2026, 10, 21, 9);
    expect(dayWords("2026-11-21", now)).toBe("Today");
    expect(dayWords("2026-11-20", now)).toBe("Yesterday");
    expect(dayWords("2026-11-17", now)).toBe("Tue 17 Nov");
    expect(dayWords("2025-11-17", now)).toBe("Mon 17 Nov 2025");
  });
});

describe("what Undo left", () => {
  it('says "you wrote around it" only where that is why (12 December 2026)', () => {
    expect(leftWords([{ note: "Work/Gripper.md" }, { note: "Arm.md" }, { note: "Arm.md" }])).toBe(
      "Left in Gripper and Arm: you wrote around it.",
    );
    expect(leftWords([{ note: "Gripper.md", why: "copies" }])).toBe(
      "Left in Gripper: a copy of that note echoes it too.",
    );
    expect(leftWords([{ note: "Gripper.md", why: "unsure" }])).toBe(
      "Left in Gripper: it may not be the note this was echoed into.",
    );
    expect(leftWords([{ note: "Arm.md" }, { note: "Gripper.md", why: "gone" }])).toBe(
      "Left in Arm: you wrote around it. Not in Gripper any more, so nothing was taken out there.",
    );
  });
  it("names the note it took an echo out of when a copy of it keeps its own (12 December 2026)", () => {
    const out = { note: "Work/Gripper.md", copies: true as const };
    const words = "Taken out of Work/Gripper; a copy of that note still echoes it.";
    expect(leftWords([], [out, out])).toBe(words);
    expect(leftWords([{ note: "Arm.md" }], [out])).toBe(
      `${words} Left in Arm: you wrote around it.`,
    );
    expect(leftWords([], [{ note: "Work/Gripper.md" }])).toBe("");
  });
  it("never says nothing was taken out of a note Undo took another echo from (12 December 2026)", () => {
    const gone = { note: "Work/Gripper.md", why: "gone" as const };
    expect(leftWords([gone], [{ note: "Work/Gripper.md" }])).toBe(
      "One echo was already gone from Gripper.",
    );
    expect(
      leftWords([gone, gone, { note: "Arm.md", why: "gone" }], [{ note: "Work/Gripper.md" }]),
    ).toBe(
      "Not in Arm any more, so nothing was taken out there. 2 echoes were already gone from Gripper.",
    );
  });
});
