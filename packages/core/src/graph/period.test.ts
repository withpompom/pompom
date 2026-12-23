// Periods in the Graph's filter box: English and Chinese, past only, on the wall clock of a zone.
import { describe, expect, it } from "vitest";
import { findPeriods, zonedTime } from "./period.ts";

// Saturday 17 October 2026, 10:00 in London (BST, UTC+1).
const NOW = Date.UTC(2026, 9, 17, 9, 0);
const ZONE = "Europe/London";
const day = (y: number, m: number, d: number) =>
  Date.UTC(y, m - 1, d) - (m > 3 && m < 11 ? 3600_000 : 0);

const read = (text: string) => findPeriods(text, { now: NOW, timeZone: ZONE });
const one = (text: string) => {
  const p = read(text);
  expect(p).toHaveLength(1);
  return p[0] as NonNullable<(typeof p)[0]>;
};

describe("periods in English", () => {
  it("reads a month since, with no year as the last one begun", () => {
    const p = one("since March");
    expect(p.from).toBe(day(2026, 3, 1));
    expect(p.to).toBeNull();
    expect(p.label).toBe("since 1 March 2026");
    // November has not begun this year: it is last year's.
    expect(one("since November").from).toBe(day(2025, 11, 1));
  });

  it("reads this week from Monday, and today", () => {
    const p = one("this week");
    expect(p.from).toBe(day(2026, 10, 12));
    expect(p.to).toBe(day(2026, 10, 18));
    expect(p.label).toBe("this week");
    expect(one("today").from).toBe(day(2026, 10, 17));
    expect(one("yesterday").to).toBe(day(2026, 10, 17));
  });

  it("reads a year, a month with a year, a day and the last few days", () => {
    expect(one("2025")).toMatchObject({
      from: day(2025, 1, 1),
      to: day(2026, 1, 1),
      label: "2025",
    });
    expect(one("March 2025").label).toBe("March 2025");
    expect(one("1 September").from).toBe(day(2026, 9, 1));
    expect(one("since 1 September").label).toBe("since 1 September 2026");
    expect(one("before 2025")).toMatchObject({ from: null, to: day(2025, 1, 1) });
    const last = one("last 30 days");
    expect(last.from).toBe(day(2026, 9, 18));
    expect(last.label).toBe("the last 30 days");
    expect(one("2026-03-04").label).toBe("4 March 2026");
    expect(one("since monday").from).toBe(day(2026, 10, 12));
  });

  it("finds the period among other words and leaves the rest", () => {
    const p = read("robots since March #film");
    expect(p).toHaveLength(1);
    expect(p[0]?.start).toBe(7);
    expect(p[0]?.end).toBe(18);
  });

  it("leaves words that only look like dates", () => {
    expect(read("may")).toHaveLength(0);
    expect(read("marching orders")).toHaveLength(0);
    expect(read("2030")).toHaveLength(0);
    expect(read("12 notes")).toHaveLength(0);
    expect(read("mayday")).toHaveLength(0);
  });
});

describe("periods that read wrongly at first (review 1)", () => {
  it("reads from one period to another as both", () => {
    const p = one("from March to May");
    expect(p).toMatchObject({ from: day(2026, 3, 1), to: day(2026, 6, 1) });
    expect(p.label).toBe("1 March 2026 to 31 May 2026");
  });

  it("reads a year in Chinese numerals, and leaves a month's short name alone", () => {
    expect(one("二〇二五年")).toMatchObject({ from: day(2025, 1, 1), to: day(2026, 1, 1) });
    expect(read("dec")).toHaveLength(0);
    expect(one("since dec").from).toBe(day(2025, 12, 1));
  });

  it("finds no period in the middle of a Chinese word", () => {
    expect(read("如今天气很好")).toHaveLength(0);
    expect(one("本周机器人").end).toBe(2);
  });
});

describe("periods in Chinese", () => {
  it("reads 三月以来, 今年, 本周 and 上个月", () => {
    expect(one("三月以来")).toMatchObject({ from: day(2026, 3, 1), to: null });
    expect(one("今年")).toMatchObject({ from: day(2026, 1, 1), label: "this year" });
    expect(one("本周").from).toBe(day(2026, 10, 12));
    expect(one("上个月")).toMatchObject({ from: day(2026, 9, 1), to: day(2026, 10, 1) });
  });

  it("reads a year and month, a day, the last few days and before", () => {
    expect(one("2025年3月").label).toBe("March 2025");
    expect(one("2025年")).toMatchObject({ from: day(2025, 1, 1) });
    expect(one("十月八号").from).toBe(day(2026, 10, 8));
    expect(one("最近7天").from).toBe(day(2026, 10, 11));
    expect(one("2025年之前")).toMatchObject({ from: null, to: day(2025, 1, 1) });
    expect(one("自2025年3月")).toMatchObject({ from: day(2025, 3, 1), to: null });
  });

  it("finds a period inside Chinese words with no spaces", () => {
    const p = read("机器人三月以来的笔记");
    expect(p).toHaveLength(1);
    expect(p[0]?.start).toBe(3);
    expect(p[0]?.end).toBe(7);
  });
});

describe("wall-clock times", () => {
  it("use the offset at that time, on a day the clocks change", () => {
    // Dublin moves to summer time at 01:00 UTC on 29 March 2026.
    expect(zonedTime(2026, 3, 29, 23, 30, "Europe/Dublin")).toBe(Date.UTC(2026, 2, 29, 22, 30));
    expect(zonedTime(2026, 3, 29, 0, 30, "Europe/Dublin")).toBe(Date.UTC(2026, 2, 29, 0, 30));
  });
});
