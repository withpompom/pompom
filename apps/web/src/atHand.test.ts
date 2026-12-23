// The At hand tab's "yesterday", worded in the browser as the terminal words it (core's
// athand/list.ts): by the calendar, never 24 hours back, since a day with a clock change is 23 or
// 25 hours long (found by running the tests on another day, d-test-dates, 1 December 2026).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ago } from "./atHand.ts";

describe("At hand's yesterday around a clock change (London)", () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Europe/London";
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("20:00 on 28 March 2027 is yesterday at 00:30 on 29 March, after the short day", () => {
    expect(ago(Date.parse("2027-03-28T19:00:00Z"), Date.parse("2027-03-28T23:30:00Z"))).toBe(
      "yesterday",
    );
  });

  it("22:00 on 30 October 2027 is yesterday at 23:30 on 31 October, the long day", () => {
    expect(ago(Date.parse("2027-10-30T21:00:00Z"), Date.parse("2027-10-31T23:30:00Z"))).toBe(
      "yesterday",
    );
  });
});
