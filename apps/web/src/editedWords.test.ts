import { describe, expect, test } from "vitest";
import { calendarDaysBetween, editedWords } from "./editedWords.ts";

const at = (y: number, m: number, d: number, h: number, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

describe("the note's Edited line counts calendar days", () => {
  test("written late on Saturday, read early on Sunday: yesterday, not today", () => {
    expect(editedWords(at(2026, 11, 28, 23, 0), at(2026, 11, 29, 9, 0))).toBe("Edited yesterday");
  });
  test("written just before midnight, read just after", () => {
    expect(editedWords(at(2026, 11, 28, 23, 59), at(2026, 11, 29, 0, 1))).toBe("Edited yesterday");
  });
  test("written early today, read late today", () => {
    expect(editedWords(at(2026, 11, 29, 0, 5), at(2026, 11, 29, 23, 55))).toBe("Edited today");
  });
  test("written on Friday evening, read on Sunday morning: 2 days ago", () => {
    expect(editedWords(at(2026, 11, 27, 20, 0), at(2026, 11, 29, 8, 0))).toBe("Edited 2 days ago");
  });
  test("across a change of clocks, in a zone that has them", () => {
    // Node reads TZ again when it changes, so this runs in London's time on any machine (a
    // runner set to UTC has no change of clocks to cross).
    const was = process.env.TZ;
    process.env.TZ = "Europe/London";
    try {
      // 29 March 2026 is 23 hours long there, 25 October 2026 is 25.
      expect(calendarDaysBetween(at(2026, 3, 28, 23, 30), at(2026, 3, 29, 23, 30))).toBe(1);
      expect(calendarDaysBetween(at(2026, 3, 29, 0, 30), at(2026, 3, 29, 23, 30))).toBe(0);
      expect(calendarDaysBetween(at(2026, 10, 25, 0, 10), at(2026, 10, 25, 23, 50))).toBe(0);
      expect(calendarDaysBetween(at(2026, 10, 24, 23), at(2026, 10, 26, 0, 30))).toBe(2);
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
  test("29 days reads as days, 30 names the date", () => {
    expect(editedWords(at(2026, 10, 31, 10), at(2026, 11, 29, 9))).toBe("Edited 29 days ago");
    expect(editedWords(at(2026, 10, 30, 22), at(2026, 11, 29, 8))).toBe("Edited 30 October 2026");
  });
  test("a month or more names the date", () => {
    expect(editedWords(at(2026, 10, 1, 10), at(2026, 11, 29, 10))).toBe("Edited 1 October 2026");
  });
  test("a time a little in the future (another computer's clock) reads today", () => {
    expect(editedWords(at(2026, 11, 29, 10, 5), at(2026, 11, 29, 10, 0))).toBe("Edited today");
  });
});
