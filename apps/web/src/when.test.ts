import { describe, expect, it } from "vitest";
import { formatDay, formatWhen } from "./when.ts";

describe("one way to write a day and a time", () => {
  const now = new Date(2026, 10, 22, 9, 30);

  it("says Today and Yesterday, else the short day, with the year only when not this year", () => {
    expect(formatDay(new Date(2026, 10, 22, 0, 1), now)).toBe("Today");
    expect(formatDay(new Date(2026, 10, 21, 23, 59), now)).toBe("Yesterday");
    expect(formatDay(new Date(2026, 10, 17, 10, 57), now)).toBe("Tue 17 Nov");
    expect(formatDay(new Date(2025, 11, 31, 12), now)).toBe("Wed 31 Dec 2025");
  });

  it("puts the time after the day, 24-hour", () => {
    expect(formatWhen(new Date(2026, 10, 22, 23, 14), now)).toBe("Today 23:14");
    expect(formatWhen(new Date(2026, 10, 21, 22, 50), now)).toBe("Yesterday 22:50");
    expect(formatWhen(new Date(2026, 10, 17, 10, 57).getTime(), now)).toBe("Tue 17 Nov 10:57");
  });

  it("counts days by the calendar across a change of the clocks", () => {
    // 25 October 2026 is 25 hours long in London.
    const after = new Date(2026, 9, 26, 0, 30);
    expect(formatDay(new Date(2026, 9, 25, 0, 30), after)).toBe("Yesterday");
  });
});
