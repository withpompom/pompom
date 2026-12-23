// The bar's "The day before" and "The day after" (7 December 2026): the address of the day
// next to the one shown, from Today or a day's page, and none from any other screen.
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayStepHref } from "./route.ts";

describe("dayStepHref", () => {
  afterEach(() => vi.useRealTimers());
  it("steps from Today and from a day's page, across a month and a year, back to Today", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 7, 10, 0) });
    expect(dayStepHref("#/", -1)).toBe("#/day/2026-12-06");
    expect(dayStepHref("", 1)).toBe("#/day/2026-12-08");
    expect(dayStepHref("#/day/2026-12-01", -1)).toBe("#/day/2026-11-30");
    expect(dayStepHref("#/day/2026-12-31", 1)).toBe("#/day/2027-01-01");
    expect(dayStepHref("#/day/2026-12-06", 1)).toBe("#/");
  });
  it("offers nothing on a note, the Graph or Settings", () => {
    for (const hash of ["#/note/Ideas.md", "#/graph", "#/settings"])
      expect(dayStepHref(hash, 1)).toBeUndefined();
  });
});
