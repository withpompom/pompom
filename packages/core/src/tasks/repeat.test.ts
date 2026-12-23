import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { dueAt, wall } from "./clock.ts";
import {
  describeLong,
  describeRepeat,
  dueOf,
  nextScheduled,
  noticeMoment,
  noticeRefusal,
  previewDates,
  type Rule,
  readRepeat,
  removeRepeat,
  skippedBetween,
  stripRepeat,
  writeRepeat,
} from "./repeat.ts";

const id = "k7q2xd";
const scheduled = "2026-11-05";
const suffix = (words: string, day = scheduled) => `🔁 ${words} · ${id} · ${day}`;
const days: Rule = { kind: "days", every: 1 };
const fortnight: Rule = { kind: "weeks", every: 2, weekday: 4 };
const last: Rule = { kind: "month-last" };
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const zhWeekdays = ["日", "一", "二", "三", "四", "五", "六"];
// Independent fixtures include the irregular teen ordinals.
const ordinals = [
  "1st",
  "2nd",
  "3rd",
  "4th",
  "5th",
  "6th",
  "7th",
  "8th",
  "9th",
  "10th",
  "11th",
  "12th",
  "13th",
  "14th",
  "15th",
  "16th",
  "17th",
  "18th",
  "19th",
  "20th",
  "21st",
  "22nd",
  "23rd",
  "24th",
  "25th",
  "26th",
  "27th",
  "28th",
  "29th",
  "30th",
  "31st",
];
const forms: [string, Rule][] = [
  ["every year on 13 Dec", { kind: "year-day", month: 12, day: 13 }],
  ["每年12月13日", { kind: "year-day", month: 12, day: 13 }],
  ["every year on 29 Feb", { kind: "year-day", month: 2, day: 29 }],
  ["每年2月29日", { kind: "year-day", month: 2, day: 29 }],
  ["every day", days],
  ["every 1 day", days],
  ["every 1 days", days],
  ["every 2 days", { kind: "days", every: 2 }],
  ["every 999 days", { kind: "days", every: 999 }],
  ["每天", days],
  ["每1天", days],
  ["每2天", { kind: "days", every: 2 }],
  ["每999天", { kind: "days", every: 999 }],
  ["every week", { kind: "weeks", every: 1, weekday: 4 }],
  ["every month on the last day", last],
  ["每月最后一天", last],
];
for (let weekday = 0; weekday < 7; weekday++) {
  const weekly: Rule = { kind: "weeks", every: 1, weekday: weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6 };
  forms.push(
    [`every ${weekdays[weekday]}`, weekly],
    [`every week on ${weekdays[weekday]}`, weekly],
    [`every 1 week on ${weekdays[weekday]}`, weekly],
    [`every 1 weeks on ${weekdays[weekday]}`, weekly],
    [`每周${zhWeekdays[weekday]}`, weekly],
    [`每1周周${zhWeekdays[weekday]}`, weekly],
    [`每两周周${zhWeekdays[weekday]}`, { ...weekly, every: 2 }],
    [`每2周周${zhWeekdays[weekday]}`, { ...weekly, every: 2 }],
    [`every 2 weeks on ${weekdays[weekday]}`, { ...weekly, every: 2 }],
    [`every 999 weeks on ${weekdays[weekday]}`, { ...weekly, every: 999 }],
    [`每999周周${zhWeekdays[weekday]}`, { ...weekly, every: 999 }],
  );
}
forms.push(
  ["每周天", { kind: "weeks", every: 1, weekday: 0 }],
  ["每两周周天", { kind: "weeks", every: 2, weekday: 0 }],
);
for (const [i, ordinal] of ordinals.entries()) {
  const monthly: Rule = {
    kind: "month-day",
    day: (i + 1) as Extract<Rule, { kind: "month-day" }>["day"],
  };
  forms.push([`every month on the ${ordinal}`, monthly], [`每月${i + 1}日`, monthly]);
}

describe("live repeat suffixes", () => {
  test.each(forms)("reads %s and round-trips in both languages", (words, rule) => {
    const prefix = "- [ ] 09:00 周回顾 [[Daily/2026-11-05]] ";
    const line = prefix + suffix(words);
    const repeat = readRepeat(line);
    expect(repeat).toEqual({ rule, id, scheduled, at: { start: prefix.length, end: line.length } });
    expect(line.slice(repeat?.at.start, repeat?.at.end)).toBe(suffix(words));
    expect(removeRepeat(line)).toBe(prefix.slice(0, -1));
    for (const lang of ["en", "zh"] as const) {
      const written = writeRepeat(rule, id, scheduled, lang);
      expect(readRepeat(written)).toEqual({
        rule,
        id,
        scheduled,
        at: { start: 0, end: written.length },
      });
      expect(writeRepeat(readRepeat(written)?.rule as Rule, id, scheduled, lang)).toBe(written);
    }
  });

  test("writes canonical, grammatical suffixes", () => {
    expect(writeRepeat(days, id, scheduled, "en")).toBe(suffix("every day"));
    expect(writeRepeat({ kind: "days", every: 2 }, id, scheduled, "en")).toBe(
      suffix("every 2 days"),
    );
    expect(writeRepeat({ kind: "weeks", every: 1, weekday: 1 }, id, scheduled, "en")).toBe(
      suffix("every Monday"),
    );
    expect(writeRepeat(fortnight, id, scheduled, "en")).toBe(suffix("every 2 weeks on Thursday"));
    expect(writeRepeat(fortnight, id, scheduled, "zh")).toBe(suffix("每两周周四"));
    expect(writeRepeat({ kind: "month-day", day: 21 }, id, scheduled, "en")).toBe(
      suffix("every month on the 21st"),
    );
  });

  test.each([
    "🔁 every Monday",
    "🔁 every Monday · abcde · 2026-11-02",
    "🔁 every Monday · ABC123 · 2026-11-02",
    "🔁 every Monday · abc_def · 2026-11-02",
    "🔁 every Monday · abc1234 · 2026-11-02",
    suffix("every day", "2026-02-30"),
    suffix("every day", "2027-02-29"),
    suffix("every day", "1900-02-29"),
    suffix("every day", "2026-13-01"),
    suffix("every day", "2026-00-01"),
    suffix("every day", "2026-01-00"),
    suffix("every day", "2026-1-01"),
    suffix("every 0 days"),
    suffix("every -1 days"),
    suffix("every 1.5 days"),
    suffix("every 1000 days"),
    suffix("every 01 days"),
    suffix("every 2 day"),
    suffix("biweekly"),
    suffix("every monday"),
    suffix("every 0 weeks on Thursday"),
    suffix("every 1000 weeks on Thursday"),
    suffix("every 2 week on Thursday"),
    suffix("every 2 weeks"),
    suffix("every month on the 11st"),
    suffix("every month on the 21th"),
    suffix("every month on the 0th"),
    suffix("every month on the 32nd"),
    suffix("每0天"),
    suffix("每1000天"),
    suffix("每0周周一"),
    suffix("每1000周周一"),
    suffix("每周七"),
    suffix("每月0日"),
    suffix("每月32日"),
    suffix("每月01日"),
    suffix("每月1号"),
    suffix("每星期一"),
    suffix("每月底"),
    "🔁  every day · k7q2xd · 2026-11-05",
    "🔁 every day·k7q2xd·2026-11-05",
    `${suffix("every day")} `,
    `${suffix("every day")}\n`,
    `${suffix("every day")}\u2028`,
    `${suffix("every day")}\u2029`,
    `${suffix("every day")} extra`,
    `words${suffix("every day")}`,
    `words\n${suffix("every day")}`,
    // Removing brackets and anchors belongs to the caller in a later step.
    `${suffix("every day")} ^review`,
    `${suffix("every day")} (@2026-11-04 09:00)`,
  ])("leaves a non-live suffix alone: %s", (line) => {
    expect(readRepeat(line)).toBeNull();
    expect(removeRepeat(line)).toBe(line);
  });

  test("valid leap days, year boundaries and a bare weekly rule", () => {
    for (const date of ["0001-01-01", "0099-12-31", "2000-02-29", "2028-02-29", "9999-12-31"]) {
      expect(readRepeat(suffix("every day", date))?.scheduled).toBe(date);
    }
    expect(readRepeat(suffix("every week", "2026-11-01"))?.rule).toEqual({
      kind: "weeks",
      every: 1,
      weekday: 0,
    });
  });

  test("removes only the suffix and one preceding space", () => {
    expect(removeRepeat(suffix("每天"))).toBe("");
    expect(removeRepeat(`  - [ ] words  ${suffix("每天")}`)).toBe("  - [ ] words ");
  });
});

describe("calendar stepping", () => {
  test("days cross months, leap days and years", () => {
    expect(nextScheduled(days, "2026-12-31")).toBe("2027-01-01");
    expect(nextScheduled(days, "2028-02-28")).toBe("2028-02-29");
    expect(nextScheduled({ kind: "days", every: 3 }, "2027-02-27")).toBe("2027-03-02");
    expect(nextScheduled(days, "0099-12-31")).toBe("0100-01-01");
  });

  test("the 31st uses each month's last day and then returns to the 31st", () => {
    expect(previewDates({ kind: "month-day", day: 31 }, "2027-01-31", 7)).toEqual([
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
      "2027-05-31",
      "2027-06-30",
      "2027-07-31",
      "2027-08-31",
    ]);
  });

  test("the 30th uses February's last day, including in a leap year", () => {
    const rule: Rule = { kind: "month-day", day: 30 };
    expect(previewDates(rule, "2027-01-30", 3)).toEqual(["2027-02-28", "2027-03-30", "2027-04-30"]);
    expect(nextScheduled(rule, "2028-01-30")).toBe("2028-02-29");
  });

  test("month end respects leap years and a monthly date always starts next month", () => {
    expect(nextScheduled(last, "2027-01-31")).toBe("2027-02-28");
    expect(nextScheduled(last, "2028-01-31")).toBe("2028-02-29");
    expect(nextScheduled(last, "2027-12-31")).toBe("2028-01-31");
    expect(nextScheduled({ kind: "month-day", day: 29 }, "2028-01-29")).toBe("2028-02-29");
    expect(nextScheduled({ kind: "month-day", day: 29 }, "2027-01-29")).toBe("2027-02-28");
    expect(nextScheduled({ kind: "month-day", day: 15 }, "2027-01-01")).toBe("2027-02-15");
    expect(nextScheduled(last, "2027-01-01")).toBe("2027-02-28");
  });

  test("a postponed fortnight keeps its scheduled Thursday", () => {
    expect(nextScheduled(fortnight, "2026-11-05", { after: "2026-11-09" })).toBe("2026-11-19");
    expect(nextScheduled(fortnight, "2026-11-05", { after: "2026-11-05" })).toBe("2026-11-19");
    expect(nextScheduled(fortnight, "2026-11-05", { after: "2026-11-01" })).toBe("2026-11-19");
  });

  test("a mismatching weekday first aligns, then counts whole intervals", () => {
    expect(previewDates(fortnight, "2026-11-09", 3)).toEqual([
      "2026-11-12",
      "2026-11-26",
      "2026-12-10",
    ]);
    expect(nextScheduled(fortnight, "2026-11-09", { after: "2026-11-12" })).toBe("2026-11-26");
    expect(nextScheduled({ kind: "weeks", every: 1, weekday: 0 }, "2026-11-05")).toBe("2026-11-08");
  });

  test("a late tick skips and names passed dates, including today", () => {
    const next = nextScheduled(fortnight, scheduled, { after: "2026-11-20" });
    expect(next).toBe("2026-12-03");
    expect(skippedBetween(fortnight, scheduled, next as string)).toEqual(["2026-11-19"]);
    expect(nextScheduled(fortnight, scheduled, { after: "2026-12-03" })).toBe("2026-12-17");
    expect(skippedBetween(fortnight, scheduled, "2026-12-17")).toEqual([
      "2026-11-19",
      "2026-12-03",
    ]);
    expect(skippedBetween(fortnight, scheduled, "2026-11-19")).toEqual([]);
    expect(nextScheduled({ kind: "days", every: 3 }, scheduled, { after: "2026-11-12" })).toBe(
      "2026-11-14",
    );
    expect(skippedBetween({ kind: "days", every: 3 }, scheduled, "2026-11-14")).toEqual([
      "2026-11-08",
      "2026-11-11",
    ]);
    expect(
      nextScheduled({ kind: "month-day", day: 31 }, "2027-01-31", { after: "2027-04-30" }),
    ).toBe("2027-05-31");
    expect(skippedBetween({ kind: "month-day", day: 31 }, "2027-01-31", "2027-05-31")).toEqual([
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
    ]);
    expect(nextScheduled(last, "2027-01-31", { after: "2027-02-28" })).toBe("2027-03-31");
  });

  test("previews exclude the starting date and stop at the four-digit year limit", () => {
    expect(previewDates(days, scheduled, 3)).toEqual(["2026-11-06", "2026-11-07", "2026-11-08"]);
    expect(previewDates(days, scheduled, 0)).toEqual([]);
    expect(previewDates(days, "9999-12-30", 3)).toEqual(["9999-12-31"]);
    for (const rule of [days, fortnight, last, { kind: "month-day", day: 31 } as Rule]) {
      expect(nextScheduled(rule, "9999-12-31")).toBeNull();
      expect(nextScheduled(rule, scheduled, { after: "9999-12-31" })).toBeNull();
    }
  });

  test("bad dates and invalid runtime rules cannot loop or write a live suffix", () => {
    for (const date of ["garbage", "2026-02-30", "0000-01-01"]) {
      expect(nextScheduled(days, date)).toBeNull();
      expect(nextScheduled(days, scheduled, { after: date })).toBeNull();
      expect(skippedBetween(days, date, scheduled)).toEqual([]);
      expect(skippedBetween(days, scheduled, date)).toEqual([]);
      expect(() => writeRepeat(days, id, date, "en")).toThrow(RangeError);
    }
    const invalid = [
      { kind: "days", every: 0 },
      { kind: "days", every: 1000 },
      { kind: "days", every: NaN },
      { kind: "days", every: 1.5 },
      { kind: "weeks", every: 2, weekday: 7 },
      { kind: "month-day", day: 32 },
      { kind: "month-day", day: 0 },
    ] as Rule[];
    for (const rule of invalid) {
      expect(nextScheduled(rule, scheduled)).toBeNull();
      expect(() => writeRepeat(rule, id, scheduled, "en")).toThrow(RangeError);
    }
    expect(() => writeRepeat(days, "abcde", scheduled, "en")).toThrow(RangeError);
    expect(() => writeRepeat(days, "abc123\n", scheduled, "en")).toThrow(RangeError);
    expect(previewDates(days, scheduled, -1)).toEqual([]);
    expect(previewDates(days, scheduled, 1.5)).toEqual([]);
    expect(previewDates(days, scheduled, Infinity)).toEqual([]);
    expect(skippedBetween(days, scheduled, scheduled)).toEqual([]);
  });

  test("10,000 calendar steps stay below 200 ms", () => {
    let date: string | null = "2026-11-05";
    const start = performance.now();
    for (let i = 0; i < 10_000; i++) date = nextScheduled(fortnight, date as string);
    const elapsed = performance.now() - start;
    expect(date).toBe("2410-02-25");
    expect(elapsed).toBeLessThan(200);
  });
});

test.each<[Rule, string, string, string, string]>([
  [days, "Every day", "每天", "every day", "每天"],
  [{ kind: "days", every: 3 }, "Every 3 days", "每3天", "every 3 days", "每3天"],
  [{ kind: "weeks", every: 1, weekday: 1 }, "Every Monday", "每周一", "every Monday", "每周一"],
  [fortnight, "Every 2 weeks · Thu", "每两周周四", "every 2 weeks on Thursday", "每两周周四"],
  [
    { kind: "month-day", day: 1 },
    "Every month · 1st",
    "每月1日",
    "every month on the 1st",
    "每月1日",
  ],
  [last, "Every month · last day", "每月最后一天", "every month on the last day", "每月最后一天"],
  [
    { kind: "year-day", month: 12, day: 13 },
    "Every year · 13 Dec",
    "每年12月13日",
    "every year on 13 Dec",
    "每年12月13日",
  ],
])("describes %j for a chip and in full", (rule, chipEn, chipZh, longEn, longZh) => {
  expect(describeRepeat(rule, "en")).toBe(chipEn);
  expect(describeRepeat(rule, "zh")).toBe(chipZh);
  expect(describeLong(rule, "en")).toBe(longEn);
  expect(describeLong(rule, "zh")).toBe(longZh);
});

describe("the existing wall clock", () => {
  test.each([
    ["2027-03-27", ["2027-03-28T08:00:00.000Z", "2027-03-29T08:00:00.000Z"]],
    ["2027-10-30", ["2027-10-31T09:00:00.000Z", "2027-11-01T09:00:00.000Z"]],
  ])("09:00 Dublin stays 09:00 across %s", (from, instants) => {
    const dates = [from, ...previewDates(days, from, 2)];
    const actual = dates.map((date) => {
      const repeat = readRepeat(suffix("every day", date));
      expect(repeat).not.toBeNull();
      const instant = dueOf(repeat as NonNullable<typeof repeat>, "09:00", "Europe/Dublin");
      expect(wall(instant, "Europe/Dublin")).toBe(`${date}T09:00`);
      return new Date(instant).toISOString();
    });
    expect(actual.slice(1)).toEqual(instants);
  });

  test.each([
    ["2027-03-28", "2027-03-28T01:00:00.000Z", "2027-03-28T02:00"],
    ["2027-10-31", "2027-10-31T00:30:00.000Z", "2027-10-31T01:30"],
  ])("a missing or repeated 01:30 on %s follows clock.ts", (date, expected, local) => {
    const repeat = readRepeat(suffix("every day", date));
    const instant = dueOf(repeat as NonNullable<typeof repeat>, "01:30", "Europe/Dublin");
    expect(instant).toBe(dueAt(date, "01:30", "Europe/Dublin"));
    expect(new Date(instant).toISOString()).toBe(expected);
    expect(wall(instant, "Europe/Dublin")).toBe(local);
  });
});

test("the browser's rule module imports only clock.ts", () => {
  const source = readFileSync(new URL("./repeat.ts", import.meta.url), "utf8");
  const importLines = source.split("\n").filter((line) => /^\s*import\b/.test(line));
  expect(importLines).toEqual(['import { dueAt } from "./clock.ts";']);
  // Also reject indirect dependencies and Node globals, not only extra import lines.
  expect(source).not.toMatch(
    /\b(?:import\s*\(|require\s*\(|export\s+(?:type\s+)?(?:\*|\{)[^;]*\bfrom\s*["']|process\b|Buffer\b|Intl\b)/,
  );
});

test("the editor's line module imports only repeat.ts, and clock.ts imports nothing", () => {
  // Whole import statements, one line or wrapped over several.
  const imports = (file: string) =>
    [
      ...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(
        /^\s*import\b[^;]*?(?:from\s+"([^"]+)")?;/gm,
      ),
    ].map((m) => m[1] ?? m[0]);
  expect(imports("./repeat-line.ts")).toEqual(["./repeat.ts"]);
  expect(imports("./clock.ts")).toEqual([]);
  expect(readFileSync(new URL("./repeat-line.ts", import.meta.url), "utf8")).not.toMatch(
    /\b(?:import\s*\(|require\s*\(|process\.|Buffer\b)/,
  );
});

describe("yearly calendar rules", () => {
  test("keeps the month and day, skips missed years and stops at the calendar limit", () => {
    const rule: Rule = { kind: "year-day", month: 12, day: 13 };
    expect(nextScheduled(rule, "2026-12-13")).toBe("2027-12-13");
    expect(nextScheduled(rule, "2026-12-13", { after: "2029-12-12" })).toBe("2029-12-13");
    expect(nextScheduled(rule, "2026-12-13", { after: "2029-12-13" })).toBe("2030-12-13");
    expect(skippedBetween(rule, "2026-12-13", "2029-12-13")).toEqual(["2027-12-13", "2028-12-13"]);
    expect(nextScheduled(rule, "9999-12-13")).toBeNull();
    expect(writeRepeat(rule, id, "2026-12-13", "en")).toBe(
      suffix("every year on 13 Dec", "2026-12-13"),
    );
    expect(writeRepeat(rule, id, "2026-12-13", "zh")).toBe(suffix("每年12月13日", "2026-12-13"));
  });

  test("29 February clamps per year and returns to the leap day", () => {
    const rule: Rule = { kind: "year-day", month: 2, day: 29 };
    expect(previewDates(rule, "2024-02-29", 4)).toEqual([
      "2025-02-28",
      "2026-02-28",
      "2027-02-28",
      "2028-02-29",
    ]);
    expect(nextScheduled(rule, "2099-02-28")).toBe("2100-02-28");
    expect(nextScheduled(rule, "2399-02-28")).toBe("2400-02-29");
  });

  test("validates yearly dates before reading or writing a suffix", () => {
    expect(readRepeat(suffix("every year on 29 Feb"))?.rule).toEqual({
      kind: "year-day",
      month: 2,
      day: 29,
    });
    for (const [month, day] of [
      [4, 31],
      [2, 30],
      [0, 13],
      [13, 1],
      [12, 0],
      [12, 32],
      [1.5, 1],
    ]) {
      const rule = { kind: "year-day", month, day } as Rule;
      expect(nextScheduled(rule, scheduled)).toBeNull();
      expect(() => writeRepeat(rule, id, scheduled, "en")).toThrow(RangeError);
    }
    for (const words of [
      "every year on 31 Apr",
      "every year on 30 Feb",
      "每年4月31日",
      "每年13月1日",
    ])
      expect(readRepeat(suffix(words))).toBeNull();
  });
});

describe("a notice in the suffix (docs/reminders-review-plan.md, A4)", () => {
  const yearly: Rule = { kind: "year-day", month: 12, day: 13 };
  const weekly: Rule = { kind: "weeks", every: 1, weekday: 1 };
  test.each([
    ["every year on 13 Dec, 20 days before", yearly, { days: 20 }, "en"],
    ["every year on 13 Dec, 1 day before", yearly, { days: 1 }, "en"],
    ["every Monday, 2 hours before", weekly, { hours: 2 }, "en"],
    ["every Monday, 1 hour before", weekly, { hours: 1 }, "en"],
    ["every Monday, the day before at 18:00", weekly, { dayBefore: "18:00" }, "en"],
    ["每年12月13日，提前20天", yearly, { days: 20 }, "zh"],
    ["每周一，提前2小时", weekly, { hours: 2 }, "zh"],
    ["每周一，前一天18:00", weekly, { dayBefore: "18:00" }, "zh"],
  ] as const)("%s reads and writes back the same", (words, rule, notice, lang) => {
    const r = readRepeat(`- [ ] Renewal ${suffix(words)}`);
    expect(r).toMatchObject({ rule, notice, id, scheduled });
    expect(writeRepeat(rule, id, scheduled, lang, notice)).toBe(suffix(words));
  });

  test.each([
    "every Monday, 1 days before",
    "every Monday, 2 day before",
    "every Monday, 0 days before",
    "every Monday, the day before at 25:00",
    "every Monday, soon",
    "every Monday,20 days before",
    "每周一，提前二十天",
  ])("%s is not a live suffix", (words) => {
    expect(readRepeat(`- [ ] Review ${suffix(words)}`)).toBeNull();
  });

  test("a notice must be shorter than the time between repeats, and hours need a time", () => {
    expect(noticeRefusal(weekly, { days: 6 }, undefined)).toBeNull();
    expect(noticeRefusal(weekly, { days: 7 })).toMatch(/shorter than the time between/);
    expect(noticeRefusal(weekly, { days: 10 })).toMatch(/shorter/);
    expect(noticeRefusal(days, { dayBefore: "18:00" })).toMatch(/shorter/);
    expect(noticeRefusal(days, { hours: 23 }, "09:00")).toBeNull();
    expect(noticeRefusal(days, { hours: 24 }, "09:00")).toMatch(/shorter/);
    expect(noticeRefusal(last, { days: 27 })).toBeNull();
    expect(noticeRefusal(last, { days: 28 })).toMatch(/shorter/);
    expect(noticeRefusal(yearly, { days: 364 })).toBeNull();
    expect(noticeRefusal(weekly, { hours: 2 })).toMatch(/time/);
  });

  test("the moment it rings, on the wall clock", () => {
    expect(noticeMoment(yearly, { days: 20 }, "2026-12-13")).toEqual({
      day: "2026-11-23",
      time: "09:00",
    });
    expect(noticeMoment(yearly, { days: 20 }, "2026-12-13", "14:30")).toEqual({
      day: "2026-11-23",
      time: "14:30",
    });
    expect(noticeMoment(weekly, { hours: 2 }, "2026-11-02", "01:30")).toEqual({
      day: "2026-11-01",
      time: "23:30",
    });
    expect(noticeMoment(weekly, { hours: 2 }, "2026-11-02", "09:15")).toEqual({
      day: "2026-11-02",
      time: "07:15",
    });
    expect(noticeMoment(weekly, { dayBefore: "18:00" }, "2026-03-01")).toEqual({
      day: "2026-02-28",
      time: "18:00",
    });
    // Across the clock change (Dublin, 25 October 2026) it keeps its time of day.
    expect(noticeMoment(weekly, { days: 1 }, "2026-10-26")).toEqual({
      day: "2026-10-25",
      time: "09:00",
    });
    // Hours too are on the wall clock: three hours before 02:30 on the spring-forward day is
    // 23:30 the night before, two real hours (docs/decisions.md).
    expect(noticeMoment(weekly, { hours: 3 }, "2026-03-29", "02:30")).toEqual({
      day: "2026-03-28",
      time: "23:30",
    });
    expect(noticeMoment(weekly, { hours: 2 }, "2026-11-02")).toBeNull();
    expect(noticeMoment(weekly, { days: 7 }, "2026-11-02")).toBeNull();
  });

  test("words shown elsewhere drop the suffix, its notice included", () => {
    const line = `- [ ] Renewal [[Daily/2026-12-13]] ${suffix("every year on 13 Dec, 20 days before", "2026-12-13")}`;
    expect(stripRepeat(line)).toBe("- [ ] Renewal [[Daily/2026-12-13]]");
    expect(removeRepeat(line)).toBe("- [ ] Renewal [[Daily/2026-12-13]]");
  });
});
