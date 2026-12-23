import { describe, expect, test } from "vitest";
import type { Context } from "../commands/context.ts";
import { taskOffer } from "../commands/task-commands.ts";
import { whenRead } from "../commands/when-command.ts";
import { offerFor, repeatRefusal } from "./offer.ts";
import {
  describeRepeat,
  nextScheduled,
  noticeRefusal,
  previewDates,
  type Rule,
  readRepeat,
  writeRepeat,
} from "./repeat.ts";
import { readRepeatWords } from "./repeat-read.ts";

const options = { now: new Date("2026-11-05T12:00:00Z"), timeZone: "UTC" };
const id = "k7q2xd";
const forms: [string, string, Rule, string, string[]][] = [
  [
    "every weekday",
    "每个工作日",
    { kind: "weekdays", weekdays: [1, 2, 3, 4, 5] },
    "2026-11-05",
    ["2026-11-06", "2026-11-09", "2026-11-10"],
  ],
  [
    "every weekend",
    "每周末",
    { kind: "weekdays", weekdays: [0, 6] },
    "2026-11-07",
    ["2026-11-08", "2026-11-14", "2026-11-15"],
  ],
  [
    "every Monday and Thursday",
    "每周一和周四",
    { kind: "weekdays", weekdays: [1, 4] },
    "2026-11-05",
    ["2026-11-09", "2026-11-12", "2026-11-16"],
  ],
  [
    "every 3 months on the 15th",
    "每3个月15日",
    { kind: "month-day", every: 3, day: 15 },
    "2026-11-15",
    ["2027-02-15", "2027-05-15", "2027-08-15"],
  ],
  [
    "every 2 years on 13 Dec",
    "每2年12月13日",
    { kind: "year-day", every: 2, month: 12, day: 13 },
    "2026-12-13",
    ["2028-12-13", "2030-12-13", "2032-12-13"],
  ],
  [
    "the first Monday of every month",
    "每月第一个周一",
    { kind: "month-weekday", nth: 1, weekday: 1 },
    "2026-12-07",
    ["2027-01-04", "2027-02-01", "2027-03-01"],
  ],
  [
    "the last Friday of every month",
    "每月最后一个周五",
    { kind: "month-weekday", nth: "last", weekday: 5 },
    "2026-11-27",
    ["2026-12-25", "2027-01-29", "2027-02-26"],
  ],
  [
    "the fifth Monday of every month",
    "每月第五个周一",
    { kind: "month-weekday", nth: 5, weekday: 1 },
    "2026-11-30",
    ["2027-03-29", "2027-05-31", "2027-08-30"],
  ],
];

describe("B1 repeats in both languages", () => {
  test.each(forms)("reads, writes and steps %s", (en, zh, rule, firstDate, next) => {
    for (const [words, lang] of [
      [en, "en"],
      [zh, "zh"],
    ] as const) {
      const read = readRepeatWords(words, options);
      expect(read).toMatchObject({ rule, firstDate });
      const suffix = `🔁 ${words} · ${id} · ${firstDate}`;
      expect(writeRepeat(rule, id, firstDate, lang)).toBe(suffix);
      expect(readRepeat(suffix)).toMatchObject({ rule, scheduled: firstDate });
      expect(previewDates(rule, firstDate, 3)).toEqual(next);
    }
  });

  test.each([
    ["工作日回顾", { kind: "weekdays", weekdays: [1, 2, 3, 4, 5] }],
    ["每三个月十五日检查", { kind: "month-day", every: 3, day: 15 }],
    ["每三个月从11月15日起检查", { kind: "month-day", every: 3, day: 15 }],
    ["every last Friday", { kind: "month-weekday", nth: "last", weekday: 5 }],
    ["pay rent the first Monday of the month", { kind: "month-weekday", nth: 1, weekday: 1 }],
    ["every Monday, Wednesday and Friday", { kind: "weekdays", weekdays: [1, 3, 5] }],
    ["每周一、周三和周五", { kind: "weekdays", weekdays: [1, 3, 5] }],
  ])("reads the natural words %s", (words, rule) => {
    expect(readRepeatWords(words as string, options)).toMatchObject({ rule });
  });

  test.each([
    "call mum last Friday",
    "book the first Monday in December",
    "下个工作日交报告",
    "三个工作日内回复",
    "compare [[2026-11-01]] with [[2026-11-08]]",
    "fix [[2026-13-45]]",
  ])("one day, not a repeat: %s", (words) => {
    expect(readRepeatWords(words, options)).toBeNull();
  });

  test.each([
    [{ kind: "weekdays", weekdays: [1, 2, 3, 4, 5] }, "Every weekday", "每个工作日"],
    [{ kind: "weekdays", weekdays: [1, 4] }, "Every Monday and Thursday", "每周一和周四"],
    [{ kind: "month-day", every: 3, day: 15 }, "Every 3 months · 15th", "每3个月15日"],
    [{ kind: "year-day", every: 2, month: 12, day: 13 }, "Every 2 years · 13 Dec", "每2年12月13日"],
    [{ kind: "month-weekday", nth: 1, weekday: 1 }, "Every month · first Mon", "每月第一个周一"],
    [
      { kind: "month-weekday", nth: "last", weekday: 5 },
      "Every month · last Fri",
      "每月最后一个周五",
    ],
    [
      { kind: "weekdays", weekdays: [1, 2, 3, 4, 5], until: "2027-03-31" },
      "Every weekday · until 31 Mar 2027",
      "每个工作日，直到2027年3月31日",
    ],
  ] as [Rule, string, string][])("the chip for %o", (rule, en, zh) => {
    expect(describeRepeat(rule, "en")).toBe(en);
    expect(describeRepeat(rule, "zh")).toBe(zh);
  });

  test("intervals keep their origin when late and across clamped dates", () => {
    const monthly: Rule = { kind: "month-day", every: 3, day: 31 };
    expect(previewDates(monthly, "2026-11-30", 4)).toEqual([
      "2027-02-28",
      "2027-05-31",
      "2027-08-31",
      "2027-11-30",
    ]);
    expect(nextScheduled(monthly, "2026-11-30", { after: "2027-03-01" })).toBe("2027-05-31");
    const leap: Rule = { kind: "year-day", every: 2, month: 2, day: 29 };
    expect(previewDates(leap, "2026-02-28", 3)).toEqual(["2028-02-29", "2030-02-28", "2032-02-29"]);
    expect(nextScheduled(leap, "2026-02-28", { after: "2029-01-01" })).toBe("2030-02-28");
    expect(nextScheduled({ kind: "month-day", every: 3, day: 30 }, "2027-11-30")).toBe(
      "2028-02-29",
    );
  });

  test.each(["every day until 31 March", "每天直到3月31日"])("an inclusive end in %s", (words) => {
    const read = readRepeatWords(words, options);
    expect(read).toMatchObject({
      rule: { kind: "days", every: 1, until: "2027-03-31" },
      firstDate: "2026-11-05",
    });
    if (!read || "refused" in read) throw new Error("Expected a bounded repeat");
    expect(previewDates(read.rule, "2027-03-29", 4)).toEqual(["2027-03-30", "2027-03-31"]);
    expect(nextScheduled(read.rule, "2027-03-01", { after: "2027-04-01" })).toBeNull();
    for (const lang of ["en", "zh"] as const) {
      const suffix = writeRepeat(read.rule, id, read.firstDate, lang, { hours: 2 });
      expect(readRepeat(suffix)).toMatchObject({ rule: read.rule, notice: { hours: 2 } });
    }
    expect(describeRepeat(read.rule, "en")).toBe("Every day · until 31 Mar 2027");
    expect(describeRepeat(read.rule, "zh")).toBe("每天，直到2027年3月31日");
  });

  test("the final matching day can be before the end, and a passed end cannot offer a new start", () => {
    const rule: Rule = { kind: "weeks", every: 1, weekday: 1, until: "2026-11-05" };
    expect(nextScheduled(rule, "2026-11-02")).toBeNull();
    expect(readRepeatWords("every Monday from 9 Nov until 5 Nov 2026", options)).toHaveProperty(
      "refused",
    );
    expect(
      offerFor({
        line: "- [ ] walk every day until 6 Nov 2026",
        typedAt: +options.now,
        now: Date.parse("2026-11-07T12:00:00Z"),
        zone: "UTC",
        repeating: true,
        newId: id,
      }),
    ).toBeNull();
  });

  test("clear B1 words are accepted while uncertain and incomplete repeats still give a reason", () => {
    expect(readRepeatWords("every weekday until 31 March", options)).toMatchObject({
      rule: { kind: "weekdays", weekdays: [1, 2, 3, 4, 5], until: "2027-03-31" },
    });
    for (const words of [
      "every day when done",
      "每天完成后",
      "hourly",
      "every 2 hours",
      "每两小时",
      "biweekly",
      "双周",
      "every Monday until soon",
      "每周一直到3月32日",
      "every day until 31 March or 1 April",
      "every day until",
      "every 0 months on the 15th",
      "every 1000 years on 13 Dec",
    ])
      expect(readRepeatWords(words, options), words).toHaveProperty("refused");
  });

  test("notices respect the shortest gap between selected weekdays", () => {
    expect(noticeRefusal({ kind: "weekdays", weekdays: [1, 4] }, { days: 3 })).toMatch(/shorter/);
    expect(noticeRefusal({ kind: "weekdays", weekdays: [0, 6] }, { days: 1 })).toMatch(/shorter/);
    expect(noticeRefusal({ kind: "month-day", every: 3, day: 15 }, { days: 30 })).toBeNull();
    expect(noticeRefusal({ kind: "month-weekday", nth: "last", weekday: 5 }, { days: 28 })).toMatch(
      /shorter/,
    );
  });

  test.each(forms)("the when command preserves %s and its end date", async (en, _zh, rule) => {
    const out = await whenRead.run(
      { now: +options.now } as Context,
      whenRead.input.parse({ text: `${en} until 31 March 2030`, base: "2026-11-05" }),
    );
    expect(whenRead.output.parse(out)).toMatchObject({
      found: true,
      repeat: { rule: { ...rule, until: "2030-03-31" } },
    });
  });
});

describe("B1's second offer keeps the accepted day", () => {
  test.each([
    "renew passport [[Daily/2026-12-13]] every 2 years",
    "护照续期 [[Daily/2026-12-13]] 每两年",
  ])("offers %s", (words) => {
    const line = `- [ ] ${words}`;
    const offer = offerFor({
      line,
      now: +options.now,
      typedAt: +options.now,
      zone: "UTC",
      newId: id,
      repeating: true,
      hasDayLink: true,
      linkedDay: "2026-12-13",
    });
    expect(offer).toMatchObject({
      day: "2026-12-13",
      says: "Repeat every 2 years from Sun 13 Dec",
      repeat: { rule: { kind: "year-day", every: 2, month: 12, day: 13 } },
    });
    expect(offer?.line.match(/\[\[Daily\/2026-12-13\]\]/g)).toHaveLength(1);
    expect(readRepeat(offer?.line ?? "")?.scheduled).toBe("2026-12-13");
    expect(
      offerFor({
        line: offer?.line ?? "",
        now: +options.now,
        typedAt: +options.now,
        zone: "UTC",
        repeating: true,
        newId: "abcdef",
      }),
    ).toBeNull();
  });

  test("a resolved day link is kept, an unresolved one is never replaced by a guessed day", () => {
    const input = {
      line: "- [ ] renew passport [[Passport day]] every 2 years",
      now: +options.now,
      typedAt: +options.now,
      zone: "UTC",
      repeating: true,
      newId: id,
      hasDayLink: true,
    };
    const offer = offerFor({ ...input, linkedDay: "2026-12-13" });
    expect(offer).toMatchObject({
      day: "2026-12-13",
      says: "Repeat every 2 years from Sun 13 Dec",
    });
    expect(offer?.line).toBe(
      "- [ ] renew passport [[Passport day]] 🔁 every 2 years on 13 Dec · k7q2xd · 2026-12-13",
    );
    expect(offerFor(input)).toBeNull();
  });

  test("the accepted month end fits without losing the requested day", () => {
    const r = readRepeatWords("renew [[Daily/2026-11-30]] every 3 months on the 31st", options);
    expect(r).toMatchObject({
      firstDate: "2026-11-30",
      rule: { kind: "month-day", every: 3, day: 31 },
    });
    expect(
      readRepeatWords("renew [[Daily/2026-11-29]] every 3 months on the 31st", options),
    ).toHaveProperty("refused");
  });

  test("the date and words stay put when a weekday does not fit", async () => {
    const line = "- [ ] review [[Daily/2026-12-13]] every Monday and Thursday";
    expect(repeatRefusal(line, options)).toBe("The first date does not fit the repeat.");
    const out = await taskOffer.run(
      { now: +options.now } as Context,
      taskOffer.input.parse({ line, hasDayLink: true, linkedDay: "2026-12-13" }),
    );
    expect(out).toMatchObject({ found: false, why: "The first date does not fit the repeat." });
  });
});
