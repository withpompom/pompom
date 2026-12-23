import { describe, expect, it } from "vitest";
import { type DayQuery, dayQuery } from "./day-query.ts";

const NOW = new Date("2026-10-28T12:00:00Z");
const ZONE = "Europe/Dublin";
const read = (text: string, now = NOW, zone = ZONE) => dayQuery(text, now, zone);

describe("whole day queries", () => {
  const cases: [string, DayQuery][] = [
    ...["Sat 24 Oct", "Saturday 24 October", "周六10月24日", "星期六 10月24号"].map(
      (text): [string, DayQuery] => [
        text,
        { month: 10, day: 24, weekday: 6, label: "Saturday 24 October" },
      ],
    ),
    ...["24 Oct", "Oct 24", "10月24日", "10月24号", "24/10", "10/24", "十月二十四日"].map(
      (text): [string, DayQuery] => [text, { month: 10, day: 24, label: "24 October" }],
    ),
    ...["Oct", "October", "10月", "十月"].map((text): [string, DayQuery] => [
      text,
      { month: 10, label: "October" },
    ]),
    ...["Oct 2026", "2026年10月"].map((text): [string, DayQuery] => [
      text,
      { year: 2026, month: 10, label: "October 2026" },
    ]),
    ...["Friday", "Fri", "周五", "星期五", "礼拜五"].map((text): [string, DayQuery] => [
      text,
      { weekday: 5, label: "Friday" },
    ]),
    ...["24 Oct 2026", "Oct 24 2026", "2026年10月24日", "2026-10-24"].map(
      (text): [string, DayQuery] => [
        text,
        { year: 2026, month: 10, day: 24, single: "2026-10-24", label: "24 October 2026" },
      ],
    ),
    ["May 2026", { year: 2026, month: 5, label: "May 2026" }],
    ["24 May", { month: 5, day: 24, label: "24 May" }],
    ["Saturday", { weekday: 6, label: "Saturday" }],
    ["March", { month: 3, label: "March" }],
    ["Sept", { month: 9, label: "September" }],
  ];
  it.each(cases)("reads %s as date parts, without choosing a year", (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it.each([
    ["  SAT   ２４   Oct. ！！ ", "Sat 24 Oct"],
    [" ２０２６ 年 １０ 月 ２４ 日 。 ", "2026年10月24日"],
    ["１０ 月 ２４ 号", "10月24号"],
    ["２４ / １０", "24/10"],
    ["２０２６-１０-２４", "2026-10-24"],
    ["24 Sept.", "24 September"],
    ["October 24, 2026", "24 Oct 2026"],
    [" TODAY... ", "today"],
  ])("normalises %s", (text, equivalent) => {
    expect(read(text)).toEqual(read(equivalent));
    expect(read(text)).not.toBeNull();
  });

  it.each([
    "",
    " ",
    "...",
    "may",
    "May!",
    "sat",
    "SAT.",
    "meeting notes",
    "friday budget",
    "today meeting",
    "notes yesterday",
    "meeting 24 Oct",
    "24 Oct notes",
    "2026-10-24 notes",
    "3/4",
    "12/12",
    "13/13",
    "24",
    "2026",
    "m",
    "s",
    "mo",
    "tu",
    "fr",
    "sa",
    "ma",
    "oc",
    "今天 meeting",
    "Friday预算",
    "周五budget",
    "会议10月24日",
    "Oct月",
    "24十月",
    "上周五会议",
    "Marching",
    "Octopus",
    "mayday",
    "Fri day",
    "Sat urday",
    "Oct/",
    "Oct 24/",
    "Oct 24 -",
    "0月",
    "13月",
    "31 Apr",
    "30 Feb",
    "0 Oct",
    "32 Oct",
    "2026-02-29",
    "2026-13-24",
    "2026-10-00",
    "0000-10-24",
    "2026年2月29日",
    "last week notes",
    "last Friday预算",
    "tomorrow",
    "next week",
    "since March",
    "this week",
  ])("leaves %s to text search", (text) => {
    expect(read(text)).toBeNull();
  });

  it("keeps leap day yearless and checks an explicit year", () => {
    expect(read("29 Feb")).toEqual({ month: 2, day: 29, label: "29 February" });
    expect(read("2月29日")).toEqual(read("29 Feb"));
    expect(read("29 Feb 2028")).toEqual({
      year: 2028,
      month: 2,
      day: 29,
      single: "2028-02-29",
      label: "29 February 2028",
    });
    expect(read("29 Feb 2027")).toBeNull();
    expect(read("29 Feb 1900")).toBeNull();
    expect(read("29 Feb 2000")?.single).toBe("2000-02-29");
    expect(read("29 Feb 2100")).toBeNull();
    expect(read("29 Feb 2400")?.single).toBe("2400-02-29");
  });

  it("preserves weekday disagreement with this year for the caller to filter", () => {
    expect(read("Fri 24 Oct")).toEqual({
      month: 10,
      day: 24,
      weekday: 5,
      label: "Friday 24 October",
    });
    expect(read("Fri 24 Oct 2026")).toBeNull();
    expect(read("Sat 24 Oct 2026")).toEqual({
      year: 2026,
      month: 10,
      day: 24,
      weekday: 6,
      single: "2026-10-24",
      label: "Saturday 24 October 2026",
    });
    expect(read("星期五2026年10月24日")).toBeNull();
    expect(read("Fri 24 Oct 2025")?.single).toBe("2025-10-24");
    expect(read("Monday 29 Feb")).toMatchObject({ month: 2, day: 29, weekday: 1 });
    expect(read("Monday 29 Feb 2028")).toBeNull();
    expect(read("Tuesday 29 Feb 2028")?.single).toBe("2028-02-29");
    expect(read("Sat 31 Apr")).toBeNull();
    expect(read("Fri Oct")).toBeNull();
  });

  it.each([
    ["Monday", "Mon", "周一", 1],
    ["Tuesday", "Tue", "星期二", 2],
    ["Wednesday", "Wed", "礼拜三", 3],
    ["Thursday", "Thu", "周四", 4],
    ["Friday", "Fri", "周五", 5],
    ["Saturday", "Saturday", "周六", 6],
    ["Sunday", "Sun", "周日", 0],
    ["Sunday", "Sun", "星期天", 0],
  ] as const)("uses Sunday-zero numbering for %s", (full, short, chinese, weekday) => {
    for (const text of [full, chinese]) expect(read(text)).toEqual({ weekday, label: full });
    // "Sun", "Wed" and "Sat" alone are English words: ordinary searches.
    if (["Sun", "Wed", "Sat"].includes(short)) expect(read(short)).toBeNull();
    else expect(read(short)).toEqual({ weekday, label: full });
  });
});

describe("relative days on the zone's wall clock", () => {
  it.each([
    ["today", "2026-10-28", "today"],
    ["今天", "2026-10-28", "today"],
    ["yesterday", "2026-10-27", "yesterday"],
    ["昨天", "2026-10-27", "yesterday"],
    ["last Friday", "2026-10-23", "last Friday"],
    ["上周五", "2026-10-23", "last Friday"],
  ])("reads %s as one named day", (text, single, label) => {
    expect(read(text)).toEqual({
      year: 2026,
      month: 10,
      day: Number(single.slice(-2)),
      single,
      label,
    });
  });

  it.each(["last week", "上周"])("reads %s as an inclusive Monday to Sunday range", (text) => {
    expect(read(text)).toEqual({
      range: { from: "2026-10-19", to: "2026-10-25" },
      label: "last week",
    });
  });

  it.each([
    ["2026-10-01", "2026-09-21", "2026-09-27", "2026-09-25"],
    ["2026-11-04", "2026-10-26", "2026-11-01", "2026-10-30"],
    ["2027-01-01", "2026-12-21", "2026-12-27", "2026-12-25"],
    ["2027-01-04", "2026-12-28", "2027-01-03", "2027-01-01"],
    ["2027-03-28", "2027-03-15", "2027-03-21", "2027-03-19"],
    ["2027-03-29", "2027-03-22", "2027-03-28", "2027-03-26"],
    ["2027-10-31", "2027-10-18", "2027-10-24", "2027-10-22"],
    ["2027-11-01", "2027-10-25", "2027-10-31", "2027-10-29"],
  ])("keeps calendar weeks across boundaries at %s", (date, from, to, friday) => {
    const now = new Date(`${date}T12:00:00Z`);
    for (const text of ["last week", "上周"]) {
      expect(read(text, now)).toEqual({ range: { from, to }, label: "last week" });
    }
    for (const text of ["last Friday", "上周五"]) expect(read(text, now)?.single).toBe(friday);
  });

  it.each(["2026-10-26", "2026-10-28", "2026-10-30", "2026-10-31", "2026-11-01"])(
    "last Friday belongs to the previous week, including on %s",
    (date) => {
      for (const text of ["last Friday", "上周五"]) {
        expect(read(text, new Date(`${date}T12:00:00Z`))?.single).toBe("2026-10-23");
      }
    },
  );

  it("uses the zone's day and week rather than the UTC day and week", () => {
    const late = new Date("2026-10-28T23:30:00Z");
    for (const text of ["today", "今天"]) {
      expect(read(text, late, "Asia/Tokyo")?.single).toBe("2026-10-29");
      expect(read(text, late, "UTC")?.single).toBe("2026-10-28");
    }
    for (const text of ["yesterday", "昨天"])
      expect(read(text, late, "Asia/Tokyo")?.single).toBe("2026-10-28");
    const early = new Date("2026-10-28T00:30:00Z");
    expect(read("today", early, "America/Los_Angeles")?.single).toBe("2026-10-27");
    const sunday = new Date("2026-11-01T23:30:00Z");
    expect(read("last week", sunday, "Asia/Tokyo")?.range).toEqual({
      from: "2026-10-26",
      to: "2026-11-01",
    });
    expect(read("last week", sunday, "UTC")?.range).toEqual({
      from: "2026-10-19",
      to: "2026-10-25",
    });
    expect(late.toISOString()).toBe("2026-10-28T23:30:00.000Z");
  });

  it.each([
    "2027-03-28T00:30:00Z",
    "2027-03-28T01:30:00Z",
    "2027-10-31T00:30:00Z",
    "2027-10-31T01:30:00Z",
  ])("keeps the local date on both sides of the clock change at %s", (instant) => {
    const now = new Date(instant);
    expect(read("today", now)?.single).toBe(instant.slice(0, 10));
    expect(read("yesterday", now)?.single).toBe(
      instant.startsWith("2027-03") ? "2027-03-27" : "2027-10-30",
    );
  });
});

describe("short words and commas (Claude review)", () => {
  const now = new Date("2026-10-28T12:00:00Z");
  it("keeps short forms that are English words as ordinary searches", () => {
    for (const w of ["may", "sat", "sun", "wed", "mar", "Sun", "WED"])
      expect(dayQuery(w, now, "Europe/Dublin")).toBeNull();
  });
  it("reads other short forms alone, and short forms with a number", () => {
    expect(dayQuery("Oct", now, "Europe/Dublin")).toMatchObject({ month: 10 });
    expect(dayQuery("Fri", now, "Europe/Dublin")).toMatchObject({ weekday: 5 });
    expect(dayQuery("mar 5", now, "Europe/Dublin")).toMatchObject({ month: 3, day: 5 });
    expect(dayQuery("Sun 25 Oct", now, "Europe/Dublin")).toMatchObject({ weekday: 0, day: 25 });
  });
  it("reads a comma before the year in either order", () => {
    expect(dayQuery("24 Oct, 2026", now, "Europe/Dublin")).toMatchObject({
      year: 2026,
      month: 10,
      day: 24,
    });
    expect(dayQuery("Oct 24, 2026", now, "Europe/Dublin")).toMatchObject({
      year: 2026,
      month: 10,
      day: 24,
    });
  });
  it("reads a slash date month first when the second part is over 12 (12/25)", () => {
    expect(dayQuery("12/25", now, "Europe/Dublin")).toMatchObject({ month: 12, day: 25 });
  });
});
