import { describe, expect, test } from "vitest";
import { cellDate, dateLike, untilDay } from "./dates.ts";

describe("a cell holding only a date (D4)", () => {
  test("ISO, dotted, written out and Chinese forms are read", () => {
    expect(cellDate("2026-04-18")).toBe("2026-04-18");
    expect(cellDate(" 2026-4-8 ")).toBe("2026-04-08");
    expect(cellDate("2026.04.18")).toBe("2026-04-18");
    expect(cellDate("18 April 2026")).toBe("2026-04-18");
    expect(cellDate("18th Apr 2026")).toBe("2026-04-18");
    expect(cellDate("April 18, 2026")).toBe("2026-04-18");
    expect(cellDate("Sept 3 2027")).toBe("2027-09-03");
    expect(cellDate("2026年4月18日")).toBe("2026-04-18");
    expect(cellDate("2026 年 4 月 18 号")).toBe("2026-04-18");
  });

  test("anything more than a date, or no real day, is not a date", () => {
    for (const t of [
      "",
      "renew",
      "2026",
      "2026-04",
      "2026-02-30",
      "2026-13-01",
      "31 June 2026",
      "18 Aprl 2026",
      "18 Ma 2026",
      "Due 2026-04-18",
      "2026-04-18 renew",
      "18/04/2026",
      "[[2026-04-18]]",
      "`2026-04-18`",
    ])
      expect(cellDate(t), t).toBeNull();
  });

  test("a leap day only in a leap year", () => {
    expect(cellDate("2028-02-29")).toBe("2028-02-29");
    expect(cellDate("2027-02-29")).toBeNull();
  });
});

describe("how far away (D1)", () => {
  const today = "2026-11-13";
  test("in words, near and far, ahead and past", () => {
    expect(untilDay("2026-11-13", today)).toEqual({ words: "today", state: "soon", days: 0 });
    expect(untilDay("2026-11-14", today)).toEqual({ words: "tomorrow", state: "soon", days: 1 });
    expect(untilDay("2026-11-12", today)).toEqual({ words: "yesterday", state: "past", days: -1 });
    expect(untilDay("2026-11-25", today).words).toBe("in 12 days");
    expect(untilDay("2026-12-11", today).words).toBe("in 4 weeks");
    expect(untilDay("2027-04-18", today).words).toBe("in 5 months");
    expect(untilDay("2029-01-01", today).words).toBe("in 2 years 1 month");
    expect(untilDay("2026-10-23", today).words).toBe("3 weeks ago");
    expect(untilDay("2026-09-01", today).words).toBe("2 months ago");
  });

  test("amber within 60 days, red once past", () => {
    expect(untilDay("2027-01-12", today).state).toBe("soon");
    expect(untilDay("2027-01-13", today).state).toBe("far");
    expect(untilDay("2025-11-13", today)).toEqual({
      words: "1 year ago",
      state: "past",
      days: -365,
    });
  });

  test("days counted across a change of clocks", () => {
    expect(untilDay("2027-03-29", "2027-03-27").words).toBe("in 2 days");
    expect(untilDay("2026-10-26", "2026-10-24").words).toBe("in 2 days");
  });
});

describe("dateLike", () => {
  test("writes a picked day in the form the column already uses", () => {
    expect(dateLike("2027-03-02")).toBe("2027-03-02");
    expect(dateLike("2027-03-02", "Car")).toBe("2027-03-02");
    expect(dateLike("2027-03-02", "2026-11-15")).toBe("2027-03-02");
    expect(dateLike("2027-03-02", "2026-1-5")).toBe("2027-3-2");
    expect(dateLike("2027-03-02", "2026.09.14")).toBe("2027.03.02");
    expect(dateLike("2027-03-02", "2026.9.14.")).toBe("2027.3.2.");
    expect(dateLike("2027-03-02", "2026年9月14日")).toBe("2027年3月2日");
    expect(dateLike("2027-03-02", "14 September 2026")).toBe("2 March 2027");
    expect(dateLike("2027-03-02", "14 Sep 2026")).toBe("2 Mar 2027");
    expect(dateLike("2027-03-02", "September 14, 2026")).toBe("March 2, 2027");
    expect(dateLike("2027-03-02", "Sept. 14, 2026")).toBe("Mar. 2, 2027");
    expect(dateLike("2027-05-02", "May 14 2026")).toBe("May 2 2027");
    for (const sample of ["2026.09.14", "14 Sep 2026", "September 14, 2026", "2026年9月14日"])
      expect(cellDate(dateLike("2027-12-31", sample))).toBe("2027-12-31");
  });
});

describe("never rounded up: years and months (1 December 2026)", () => {
  const today = "2026-12-01";
  // The user's renewals table: each read as on 1 December 2026; the old rounding said "in 4 years",
  // "in 5 months" and "in 1 year" for three of them.
  const table: [string, string, string][] = [
    ["2027-04-28", "in 4 months", "4个月后"],
    ["2027-09-30", "in 9 months", "9个月后"],
    ["2027-11-05", "in 11 months", "11个月后"],
    ["2027-12-13", "in 1 year", "1年后"],
    ["2028-09-17", "in 1 year 9 months", "1年9个月后"],
    ["2029-04-11", "in 2 years 4 months", "2年4个月后"],
    ["2030-07-01", "in 3 years 7 months", "3年7个月后"],
    ["2030-11-27", "in 3 years 11 months", "3年11个月后"],
    ["2034-10-07", "in 7 years 10 months", "7年10个月后"],
    ["2036-06-12", "in 9 years 6 months", "9年6个月后"],
  ];
  test.each(table)("%s reads %s (%s)", (day, en, zh) => {
    expect(untilDay(day, today).words).toBe(en);
    expect(untilDay(day, today, "zh").words).toBe(zh);
  });
  test("past dates the same way, and the exact count kept for the hover", () => {
    expect(untilDay("2026-08-15", today).words).toBe("3 months ago");
    expect(untilDay("2023-04-30", today).words).toBe("3 years 7 months ago");
    expect(untilDay("2023-04-30", today, "zh").words).toBe("3年7个月前");
    expect(untilDay("2030-07-01", today).days).toBe(1308);
    expect(untilDay("2026-12-20", today, "zh").words).toBe("2周后");
    expect(untilDay("2026-12-05", today, "zh").words).toBe("4天后");
  });
});
