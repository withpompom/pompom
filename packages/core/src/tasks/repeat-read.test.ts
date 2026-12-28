import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Context } from "../commands/context.ts";
import { whenRead } from "../commands/when-command.ts";
import { readWhen, readWhenPlaced } from "./dates.ts";
import { offerFor, repeatRefusal } from "./offer.ts";
import { type Rule, readRepeat, withoutRepeat } from "./repeat.ts";
import { readRepeatWords } from "./repeat-read.ts";
import { bracketOf, readTasks, timeInWords } from "./tasks.ts";

const o = { now: new Date("2026-10-31T12:00:00Z"), timeZone: "Europe/Dublin" };
const offer = (line: string) =>
  offerFor({ line, now: +o.now, typedAt: +o.now, zone: o.timeZone, newId: "k7q2xd" });
const monday: Rule = { kind: "weeks", every: 1, weekday: 1 };
const fortnight: Rule = { kind: "weeks", every: 2, weekday: 4 };

describe("repeat words", () => {
  it("are read after an address that Chinese punctuation ends, never in one", () => {
    expect(readRepeatWords("看 https://example.com/a，每天跑步", o)).toMatchObject({
      rule: { kind: "days", every: 1 },
    });
    for (const line of ["看 <https://example.com/a，每天>", "看 <https://example.com/a，每小时>"])
      expect(readRepeatWords(line, o), line).toBeNull();
  });
  it.each([
    ["09:00 weekly review every Monday", monday, "2026-11-02", "09:00"],
    ["每周一上午九点 周回顾", monday, "2026-11-02", "09:00"],
    ["green bin every other Thursday from 5 Nov, 19:00", fortnight, "2026-11-05", "19:00"],
    ["pay rent every month on the 1st", { kind: "month-day", day: 1 }, "2026-11-01", undefined],
    ["每月1号交房租", { kind: "month-day", day: 1 }, "2026-11-01", undefined],
    [
      "send the invoice on the last day of every month",
      { kind: "month-last" },
      "2026-10-31",
      undefined,
    ],
    ["review every day at 9am", { kind: "days", every: 1 }, "2026-11-01", "09:00"],
    ["review every 3 days", { kind: "days", every: 3 }, "2026-10-31", undefined],
    ["review every 2 weeks on Thursday starting 5 Nov", fortnight, "2026-11-05", undefined],
    ["review weekly on Mondays", monday, "2026-11-02", undefined],
    ["pay monthly on the 15th", { kind: "month-day", day: 15 }, "2026-11-15", undefined],
    ["每天跑步", { kind: "days", every: 1 }, "2026-10-31", undefined],
    ["每星期一回顾", monday, "2026-11-02", undefined],
    ["每礼拜一回顾", monday, "2026-11-02", undefined],
    ["每两周周四倒垃圾 从11月5日起", fortnight, "2026-11-05", undefined],
    ["隔周四倒垃圾", fortnight, "2026-11-05", undefined],
    ["每月一日交房租", { kind: "month-day", day: 1 }, "2026-11-01", undefined],
    ["每月最后一天交报告", { kind: "month-last" }, "2026-10-31", undefined],
    ["每月底交报告", { kind: "month-last" }, "2026-10-31", undefined],
    ["每周一 review at 9am", monday, "2026-11-02", "09:00"],
    ["回顾 every Monday 上午九点", monday, "2026-11-02", "09:00"],
    ["🔁 every week review 📅 2026-11-02", monday, "2026-11-02", undefined],
    ["09:00 every Monday from 2 Nov review", monday, "2026-11-02", "09:00"],
    ["每周一从11月2日起上午九点周回顾", monday, "2026-11-02", "09:00"],
    // Grown from the phrasing list (7 November 2026).
    ["water the plants every other day", { kind: "days", every: 2 }, "2026-10-31", undefined],
    ["water the plants every three days", { kind: "days", every: 3 }, "2026-10-31", undefined],
    ["water the plants daily", { kind: "days", every: 1 }, "2026-10-31", undefined],
    ["water the plants daily at 6pm", { kind: "days", every: 1 }, "2026-10-31", "18:00"],
    ["bins every two weeks on Thursday", fortnight, "2026-11-05", undefined],
    ["bins fortnightly on Thursday", fortnight, "2026-11-05", undefined],
    ["每隔一天浇花", { kind: "days", every: 2 }, "2026-10-31", undefined],
    ["每个月15号交房租", { kind: "month-day", day: 15 }, "2026-11-15", undefined],
    ["每个星期一回顾", monday, "2026-11-02", undefined],
    ["每两周的周四倒垃圾", fortnight, "2026-11-05", undefined],
    ["隔周周四倒垃圾", fortnight, "2026-11-05", undefined],
    ["每月月底交报告", { kind: "month-last" }, "2026-10-31", undefined],
    [
      "review every two weeks 📅 2026-11-02",
      { kind: "weeks", every: 2, weekday: 1 },
      "2026-11-02",
      undefined,
    ],
    [
      "pay rent every three months on the 1st",
      { kind: "month-day", day: 1, every: 3 },
      "2026-11-01",
      undefined,
    ],
    // Grown again from the phrasing list (7 November 2026, evening).
    ["water the plants every morning at 8", { kind: "days", every: 1 }, "2026-11-01", "08:00"],
    ["water the plants every evening at 7", { kind: "days", every: 1 }, "2026-10-31", "19:00"],
    ["take vitamins every morning", { kind: "days", every: 1 }, "2026-10-31", undefined],
    [
      "water the plants every Mon and Thu",
      { kind: "weekdays", weekdays: [1, 4] },
      "2026-11-02",
      undefined,
    ],
    [
      "pay the rent on the 1st of every month",
      { kind: "month-day", day: 1 },
      "2026-11-01",
      undefined,
    ],
    // The day first, as people write it (own line, 8 November 2026).
    ["pay rent 8th every month", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent on the 8th each month", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent every month 8th", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    [
      "pay rent on the first of every month",
      { kind: "month-day", day: 1 },
      "2026-11-01",
      undefined,
    ],
    ["pay rent first of every month", { kind: "month-day", day: 1 }, "2026-11-01", undefined],
    [
      "pay rent every month on the fifteenth",
      { kind: "month-day", day: 15 },
      "2026-11-15",
      undefined,
    ],
    [
      "pay rent on the twenty-first of each month",
      { kind: "month-day", day: 21 },
      "2026-11-21",
      undefined,
    ],
    ["pay rent every month on 8", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent every month on the 8", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent on 8 every month", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent day 8 of every month", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent on day 8 every month", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent every month, 8th", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent 8th monthly", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent monthly 8th", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent every 8th of the month", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["pay rent the last day of every month", { kind: "month-last" }, "2026-10-31", undefined],
    ["pay rent last day of every month", { kind: "month-last" }, "2026-10-31", undefined],
    [
      "pay rent every month on the first at 9am",
      { kind: "month-day", day: 1 },
      "2026-11-01",
      "09:00",
    ],
    [
      "pay rent every other month on the 2nd",
      { kind: "month-day", day: 2, every: 2 },
      "2026-11-02",
      undefined,
    ],
    [
      "pay rent 2nd every other month",
      { kind: "month-day", day: 2, every: 2 },
      "2026-11-02",
      undefined,
    ],
    [
      "pay rent every quarter on the first",
      { kind: "month-day", day: 1, every: 3 },
      "2026-11-01",
      undefined,
    ],
    ["pay rent end of every month", { kind: "month-last" }, "2026-10-31", undefined],
    ["pay rent every month end", { kind: "month-last" }, "2026-10-31", undefined],
    ["pay rent every last day of the month", { kind: "month-last" }, "2026-10-31", undefined],
    [
      "team lunch first Monday every month",
      { kind: "month-weekday", nth: 1, weekday: 1 },
      "2026-11-02",
      undefined,
    ],
    [
      "team lunch last Friday every month",
      { kind: "month-weekday", nth: "last", weekday: 5 },
      "2026-11-27",
      undefined,
    ],
    [
      "team lunch 2nd Tuesday every month",
      { kind: "month-weekday", nth: 2, weekday: 2 },
      "2026-11-10",
      undefined,
    ],
    [
      "team lunch monthly on the first Monday",
      { kind: "month-weekday", nth: 1, weekday: 1 },
      "2026-11-02",
      undefined,
    ],
    [
      "call mum Monday and Friday every week",
      { kind: "weekdays", weekdays: [1, 5] },
      "2026-11-02",
      undefined,
    ],
    ["交房租 每月的8号", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["交房租 每个月的8日", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["交房租 8号每月", { kind: "month-day", day: 8 }, "2026-11-08", undefined],
    ["交房租 每季度1号", { kind: "month-day", day: 1, every: 3 }, "2026-11-01", undefined],
    ["喝水 每日", { kind: "days", every: 1 }, "2026-10-31", undefined],
    ["开会 每周一周五", { kind: "weekdays", weekdays: [1, 5] }, "2026-11-02", undefined],
    [
      "开会 每个月第一个周一",
      { kind: "month-weekday", nth: 1, weekday: 1 },
      "2026-11-02",
      undefined,
    ],
    ["开会 每月第一周周一", { kind: "month-weekday", nth: 1, weekday: 1 }, "2026-11-02", undefined],
    [
      "开会 每月最后一周周五",
      { kind: "month-weekday", nth: "last", weekday: 5 },
      "2026-11-27",
      undefined,
    ],
    [
      "pay the rent quarterly on the 1st",
      { kind: "month-day", day: 1, every: 3 },
      "2026-11-01",
      undefined,
    ],
    [
      "water the plants on weekdays at 5pm",
      { kind: "weekdays", weekdays: [1, 2, 3, 4, 5] },
      "2026-11-02",
      "17:00",
    ],
  ] as const)("reads and round-trips %s", (words, rule, firstDate, time) => {
    const r = readRepeatWords(words, o);
    expect(r).toMatchObject({ rule, firstDate, explicitFirst: /from|starting|从|📅/.test(words) });
    if (!r || "refused" in r) throw new Error("Expected repeat words");
    expect(r.time).toBe(time);
    for (const span of r.spans) expect(words.slice(span.start, span.end)).toBe(span.text);
    const accepted = offer(`- [ ] ${words}`);
    expect(accepted).not.toBeNull();
    expect(readRepeat(accepted?.line ?? "")).toMatchObject({
      rule,
      scheduled: firstDate,
      id: "k7q2xd",
    });
    expect(accepted?.time).toBe(time);
  });

  it.each([
    "15: 25 gym every Monday",
    "09: 25 gym every day",
    "!09: 25 gym every day from 5 Nov",
    "15: 25 gym every Monday remind me an hour before",
    "15: 25 gym at 18:00 every Monday",
    "每周一 gym",
  ])("a time at the start with a space after its colon is read as without it: %s", (words) => {
    const closed = words.replace(": ", ":");
    const { spans: _s, ...want } = { spans: [], ...readRepeatWords(closed, o) };
    const got = { spans: [], ...readRepeatWords(words, o) } as {
      spans: { start: number; end: number; text: string }[];
    };
    const { spans, ...rest } = got;
    expect(rest).toEqual(want);
    for (const s of spans) expect(words.slice(s.start, s.end)).toBe(s.text);
    const plain = (line: string) => ({ ...offer(`- [ ] ${line}`), own: undefined });
    expect(plain(words)).toEqual(plain(closed));
  });

  it.each([
    ["review biweekly tomorrow", "This repeat could mean two different schedules."],
    ["review every 2nd Monday", "This repeat could mean two different schedules."],
    ["双周回顾 明天", "This repeat could mean two different schedules."],
    ["review every Monday from 5 Nov", "The first date does not fit the repeat."],
    ["review every Monday from 5 Nov 2026", "The first date does not fit the repeat."],
    ["每周一从11月5日起回顾", "The first date does not fit the repeat."],
    ["review every Monday (@2026-11-01 09:00)", "A task with an earlier notice cannot repeat yet."],
    ["每周一回顾 (@2026-11-01 09:00)", "A task with an earlier notice cannot repeat yet."],
    ["review every day when done", "Repeats from completion are not supported yet."],
    ["review yearly tomorrow", "Say which day: every year on 13 December"],
  ])("refuses %s, a date beside it offered only once, with the reason (A5)", (words, refused) => {
    expect(readRepeatWords(words, o)).toEqual({ refused });
    expect(repeatRefusal(`- [ ] ${words}`, o)).toBe(refused);
    const one = offer(`- [ ] ${words}`);
    if (one) {
      expect(one.once).toBe(refused);
      expect(one.repeat).toBeUndefined();
    }
  });

  it.each([
    ["pay rent every month", "Say which day: every month on the 15th"],
    ["pay rent each month", "Say which day: every month on the 15th"],
    ["交房租 每月", "Say which day: every month on the 15th"],
    ["交房租 每个月", "Say which day: every month on the 15th"],
    ["pay rent quarterly", "Say which day: every 3 months on the 15th"],
    ["pay rent every quarter", "Say which day: every 3 months on the 15th"],
    ["交房租 每季度", "Say which day: every 3 months on the 15th"],
    ["pay rent every other month", "Say which day: every 2 months on the 15th"],
    ["pay rent on the 1st and 15th of every month", "Use one repeat rule per task."],
    ["the first and the fifteenth of every month", "Use one repeat rule per task."],
    ["the first and 15th of every month", "Use one repeat rule per task."],
    ["1st and fifteenth of every month", "Use one repeat rule per task."],
    ["pay 1st or 15th of every month", "Use one repeat rule per task."],
    ["1st and 15th monthly", "Use one repeat rule per task."],
    ["1st and 15th every other month", "Use one repeat rule per task."],
    ["pay on the first/fifteenth of every month", "Use one repeat rule per task."],
    ["every month on the 5th, 20th", "Use one repeat rule per task."],
    ["every month first Monday", "Say which day: every month on the 15th"],
    ["the first Monday in December every month", "Say which day: every month on the 15th"],
    ["every month on the first for 2 days", "Say which day: every month on the 15th"],
  ])("%j says what to write", (words, refused) => {
    expect(readRepeatWords(words, o)).toEqual({ refused });
  });

  it.each([
    "take 2 every month",
    "every month on the first floor",
    "put family first every month",
    "finish first each month",
    "wait a second every month",
    "came third each month",
    "every other month on the first Monday",
    "every 2 months on the first Monday",
    "quarterly review meeting on 12 Dec",
    "Send the quarterly report on 5 Dec",
    "每月报告 11月30日交",
  ])("%j is not read as a day of the month", (words) => {
    const r = readRepeatWords(words, o);
    expect(r && "rule" in r ? r.rule : null).toBeNull();
  });

  it.each([
    ["pay rent every month on the first until 5 Dec", 1],
    ["pay rent every month on 8 until 5 Dec", 8],
    ["pay rent 8th monthly until 5 Dec", 8],
  ])("%j reads its day beside until", (words, day) => {
    expect(readRepeatWords(words, o)).toMatchObject({
      rule: { kind: "month-day", day, until: "2026-12-05" },
    });
  });

  it("every month on the first remind me 2 days before: the notice goes with the rule", () => {
    expect(readRepeatWords("every month on the first remind me 2 days before", o)).toMatchObject({
      rule: { kind: "month-day", day: 1 },
      notice: { days: 2 },
    });
  });

  it.each([
    "每周两次健身",
    "每周2次健身",
    "每周十次",
    "每周总结",
    "写每周报告",
    "每日3次服药",
    "每日早报",
  ])("%j is no schedule", (words) => {
    const r = readRepeatWords(words, o);
    expect(r && "rule" in r ? r.rule : null).toBeNull();
  });

  it("每周 alone, and 每日 before a part of the day, are schedules", () => {
    expect(readRepeatWords("开会 每周", o)).toMatchObject({ rule: { kind: "weeks", every: 1 } });
    expect(readRepeatWords("喝水 每日早上", o)).toMatchObject({ rule: { kind: "days", every: 1 } });
  });

  it.each(["8th monthly report", "每日新闻摘要", "the first Monday in December"])(
    "%j stays ordinary words",
    (words) => {
      expect(readRepeatWords(words, o)).toBeNull();
    },
  );

  it("The user's line: the day before every month is offered as the repeat", () => {
    expect(offer("- [ ] Claude API credit  remind 8th every month")).toMatchObject({
      day: "2026-11-08",
      repeat: { rule: { kind: "month-day", day: 8 } },
      says: "Repeat every month on the 8th · from Sun 8 Nov",
    });
  });

  it("keeps a readable date when the repeat is refused, the repeat words kept in the line (A5)", () => {
    const one = offer("- [ ] Home insurance Dec 13 every 2 years when done");
    expect(one).toMatchObject({
      day: "2026-12-13",
      says: "Due Sun 13 Dec",
      once: "Repeats from completion are not supported yet.",
      line: "- [ ] Home insurance every 2 years when done [[Daily/2026-12-13]]",
    });
    expect(offer("- [ ] review biweekly tomorrow")).toMatchObject({
      day: "2026-11-01",
      once: "This repeat could mean two different schedules.",
    });
    // Nothing readable beside it, or a date only inside the repeat words: no offer, only the
    // reason, so the words are never broken ("every [[Daily/…]] when done").
    expect(offer("- [ ] review every Monday when done")).toBeNull();
    expect(offer("- [ ] 每周一完成后回顾")).toBeNull();
  });

  it("leaves ordinary words and one-off dates alone", () => {
    for (const words of [
      "pay rent on the 1st",
      "call every one of them tomorrow",
      "weekly review notes",
      "daily standup notes",
      "read the daily paper",
      "send the daily by 5pm",
    ])
      expect(readRepeatWords(words, o)).toBeNull();
    expect(offer("- [ ] pay rent on the 1st")).toMatchObject({ day: "2026-11-01" });
    expect(offer("- [ ] call every one of them tomorrow")).toMatchObject({ day: "2026-11-01" });
  });

  it("uses today only while its time is still ahead, in the given zone", () => {
    const now = new Date("2026-11-02T08:00:00Z");
    expect(readRepeatWords("每周一回顾 at 9am", { ...o, now })).toMatchObject({
      firstDate: "2026-11-02",
    });
    // With no time, today counts (A2): a repeat written on its own day starts that day.
    expect(readRepeatWords("每周一回顾", { ...o, now })).toMatchObject({ firstDate: "2026-11-02" });
    expect(
      readRepeatWords("every Monday at 9am", { ...o, now: new Date("2026-11-02T09:00:00Z") }),
    ).toMatchObject({ firstDate: "2026-11-09" });
    expect(readRepeatWords("every day at 9am", { now, timeZone: "Asia/Shanghai" })).toMatchObject({
      firstDate: "2026-11-03",
    });
    expect(readRepeatWords("every other Thursday from 5 Nov", o)).toMatchObject({
      firstDate: "2026-11-05",
      explicitFirst: true,
    });
  });

  it("starts on the next matching day by itself, today included, a day named without from as the first (A2)", () => {
    // Thursday 5 November 2026, 12:00 in London.
    const thu = { now: new Date("2026-11-05T12:00:00Z"), timeZone: "Europe/London" };
    const first = (words: string) => {
      const r = readRepeatWords(words, thu);
      return r && "firstDate" in r ? r.firstDate : r;
    };
    expect(first("pay rent every month on the 1st")).toBe("2026-12-01");
    expect(first("every month on the 5th")).toBe("2026-11-05");
    expect(first("every month on the 5th at 6pm")).toBe("2026-11-05");
    expect(first("every month on the 5th at 9am")).toBe("2026-12-05");
    expect(first("every Thursday")).toBe("2026-11-05");
    expect(first("每周四回顾")).toBe("2026-11-05");
    expect(first("every Thursday at 9am")).toBe("2026-11-12");
    expect(first("every day")).toBe("2026-11-05");
    expect(first("every year on 5 Nov")).toBe("2026-11-05");
    expect(readRepeatWords("every Monday, review on 9 Nov", thu)).toMatchObject({
      firstDate: "2026-11-09",
      explicitFirst: true,
    });
    expect(readRepeatWords("every Monday review tomorrow", thu)).toEqual({
      refused: "The first date does not fit the repeat.",
    });
  });

  it("a repeat read as typed and offered a day later starts on its next matching day from then (A2)", () => {
    // Typed on Thursday 5 November at 23:59 in London, offered on Friday.
    const typedAt = Date.parse("2026-11-05T23:59:00Z");
    const at = (line: string, now: number) =>
      offerFor({ line, now, typedAt, zone: "Europe/London", newId: "k7q2xd" });
    const friday = Date.parse("2026-11-06T08:00:00Z");
    expect(at("- [ ] stretch every day", friday)).toMatchObject({ day: "2026-11-06" });
    expect(at("- [ ] review every Thursday", friday)).toMatchObject({ day: "2026-11-12" });
    // A named first date is kept as named, and not offered once past.
    expect(at("- [ ] review every Thursday from 5 Nov", friday)).toBeNull();
  });

  it("uses the first wall-clock occurrence across a clock change", () => {
    expect(
      readRepeatWords("every Sunday at 1:30am", { ...o, now: new Date("2027-10-31T00:45:00Z") }),
    ).toMatchObject({ firstDate: "2027-11-07" });
    expect(
      readRepeatWords("every Sunday at 1:30am", { ...o, now: new Date("2027-03-28T00:45:00Z") }),
    ).toMatchObject({ firstDate: "2027-03-28" });
    expect(
      readRepeatWords("every month on the 31st", { ...o, now: new Date("2026-11-01T12:00:00Z") }),
    ).toMatchObject({ firstDate: "2026-11-30" });
  });

  it("refuses unclear times, extra days and unread rules without falling back", () => {
    for (const words of [
      "review every day at 9am or 10am",
      "每隔三天浇花",
      "每周一八点回顾",
      "every Monday review tomorrow",
      "review every 0 days tomorrow",
      "review every 1000 days tomorrow",
      "review every month on the 32nd tomorrow",
      "review every Monday from 30 Feb",
      "review every Monday from 2 Nov and 9 Nov",
      "每周一完成后回顾",
    ]) {
      expect(readRepeatWords(words, o), words).toHaveProperty("refused");
      // A5: a readable date beside refused repeat words is offered only once, never as a repeat.
      const one = offer(`- [ ] ${words}`);
      if (one) expect(one, words).toMatchObject({ once: expect.any(String) });
      expect(one?.repeat, words).toBeUndefined();
    }
  });

  it("keeps code, links, tags, emoji and unrelated words intact", () => {
    expect(readRepeatWords("read `every Monday` [[每周一]] #everyMonday", o)).toBeNull();
    expect(offer("- [ ] 🐹 每周一 review at 9am [[Project]] #work")?.line).toBe(
      "- [ ] 09:00 🐹 review [[Project]] #work [[Daily/2026-11-02]] 🔁 每周一 · k7q2xd · 2026-11-02",
    );
    expect(offer("- [ ] every Monday")).toBeNull();
  });

  it("takes out only the spans, keeps an anchor last, and keeps the rule's language", () => {
    expect(offer("- [ ] every Monday review at 9am")).toMatchObject({
      line: "- [ ] 09:00 review [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02",
      says: "Repeat every Monday, 09:00 · from Mon 2 Nov",
    });
    expect(offer("- [ ] 每周一上午九点周回顾 ^review")?.line).toBe(
      "- [ ] 09:00 周回顾 [[Daily/2026-11-02]] 🔁 每周一 · k7q2xd · 2026-11-02 ^review",
    );
    expect(
      offerFor({ line: "- [ ] review every Monday", now: +o.now, typedAt: +o.now }),
    ).toBeNull();
  });

  it.each(["every Sunday", "every 2 weeks on Thursday", "每周一"])(
    "hides the whole live suffix %s from the other readers",
    (rule) => {
      const line = `review at 7pm 🔁 ${rule} · k7q2xd · 2026-11-05`;
      expect(withoutRepeat(line)).not.toContain("🔁");
      expect(readRepeatWords(line, o)).toBeNull();
      expect(timeInWords(line, "2026-10-31", o.timeZone)).toBe("19:00");
      expect(readWhen(line, o)).toMatchObject({ date: "2026-10-31", time: "19:00" });
      expect(readWhenPlaced(line, o)).toMatchObject({ named: false, days: 0 });
      expect(readWhen(line.replace(" at 7pm", ""), o)).toBeNull();
      expect(offer(`- [ ] ${line}`)).toBeNull();
      expect(timeInWords(`${line} ^review`, "2026-10-31", o.timeZone)).toBe("19:00");
    },
  );

  it("returns repeat data through when read's JSON output schema, retaining old fields", async () => {
    for (const text of [
      "review every Monday at 9am",
      "每周一上午九点周回顾",
      "review 每周一 at 9am",
    ]) {
      const result = whenRead.output.parse(
        await whenRead.run({ now: +o.now } as Context, { text }),
      );
      expect(JSON.parse(JSON.stringify(result))).toMatchObject({
        found: true,
        choices: [{ date: "2026-11-02", time: "09:00", matched: expect.any(String) }],
        repeat: { rule: monday, firstDate: "2026-11-02" },
      });
    }
    expect(
      await whenRead.run({ now: +o.now } as Context, { text: "biweekly tomorrow" }),
    ).toMatchObject({ found: false, choices: [], refused: expect.any(String) });
  });

  it("when read --json returns a rule headlessly against the sample vault", () => {
    const cli = fileURLToPath(new URL("../../../../apps/cli/src/main.ts", import.meta.url));
    for (const text of [
      "review every Monday from 2 Nov 2026 at 9am",
      "每周一从2026年11月2日起上午九点回顾",
      "review 每周一 from 2 Nov 2026 at 9am",
    ]) {
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--conditions=source",
          cli,
          "when",
          "read",
          text,
          "--json",
          "--vault",
          fileURLToPath(new URL("../../../../fixtures/sample-vault", import.meta.url)),
        ],
        { encoding: "utf8", env: { ...process.env, TZ: "Europe/Dublin" } },
      );
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        found: true,
        choices: [{ date: "2026-11-02", time: "09:00", matched: expect.any(String) }],
        repeat: { rule: monday, firstDate: "2026-11-02", explicitFirst: true },
      });
    }
  });

  it("keeps a live suffix when reading a notice added after it", () => {
    const task = "review 🔁 every Monday · k7q2xd · 2026-11-02";
    const line = `${task} (@2026-11-01 09:00) ^review`;
    expect(withoutRepeat(line)).toHaveLength(line.length);
    expect(bracketOf(line)).toEqual({
      remind: { day: "2026-11-01", time: "09:00" },
      words: `${task} ^review`,
    });
  });
});

it("'yearly' as a noun's word keeps the line's one-off date offer; repeat words off with the piece", () => {
  expect(offer("- [ ] Submit yearly report tomorrow")).toMatchObject({
    line: expect.stringContaining("[[Daily/2026-11-01]]"),
  });
  expect(readRepeatWords("pay the yearly fee every year", o)).toMatchObject({
    refused: expect.any(String),
  });
  expect(readRepeatWords("review yearly from Monday", o)).toMatchObject({
    refused: expect.any(String),
  });
  // With repeating tasks off, "every Sunday" is not a repeat: nothing is offered as one.
  const off = offerFor({
    line: "- [ ] call mum every Sunday",
    now: +o.now,
    typedAt: +o.now,
    zone: o.timeZone,
    newId: "k7q2xd",
    repeating: false,
  });
  expect(off === null || !("repeat" in off) || off.repeat === undefined).toBe(true);
  expect(
    offerFor({
      line: "- [ ] call mum every Sunday",
      now: +o.now,
      typedAt: +o.now,
      zone: o.timeZone,
      newId: "k7q2xd",
      repeating: true,
    }),
  ).toMatchObject({ repeat: expect.anything() });
});

it("'yearly' before a word that only starts like a date word keeps the date offer", () => {
  expect(offer("- [ ] send the yearly inventory tomorrow")).toMatchObject({
    line: expect.stringContaining("[[Daily/2026-11-01]]"),
  });
  expect(readRepeatWords("review yearly in March", o)).toMatchObject({
    refused: expect.any(String),
  });
});

describe("yearly repeat words", () => {
  const yearlyOptions = { now: new Date("2026-11-05T12:00:00Z"), timeZone: "Europe/London" };
  it.each([
    "renew Dec 13 every year",
    "renew Dec 13 each year",
    "renew every year on 13 December",
    "renew every year on Dec 13",
    "renew annually on 13 Dec",
    "renew every single year on 13 Dec",
    "renew passport yearly from 13 Dec 2026",
    "renew every Dec 13",
    "renew every 13 December",
    "renew each December 13th",
    "每年十二月十三日续保",
    "每年12月13日续保",
    "每年的12月13号续保",
  ])("reads the date and exact spans in %s", (words) => {
    const r = readRepeatWords(words, yearlyOptions);
    expect(r).toMatchObject({
      rule: { kind: "year-day", month: 12, day: 13 },
      firstDate: "2026-12-13",
    });
    if (!r || "refused" in r) throw new Error("Expected yearly repeat words");
    for (const span of r.spans) expect(words.slice(span.start, span.end)).toBe(span.text);
    const accepted = offerFor({
      line: `- [ ] ${words}`,
      now: +yearlyOptions.now,
      typedAt: +yearlyOptions.now,
      zone: yearlyOptions.timeZone,
      newId: "k7q2xd",
      repeating: true,
    });
    expect(readRepeat(accepted?.line ?? "")?.rule).toEqual(r.rule);
  });

  it.each([
    "review yearly",
    "every year",
    "renew annually",
    "review yearly tomorrow",
    "review yearly from Monday",
  ])("asks for a month and day in %s", (words) => {
    expect(readRepeatWords(words, yearlyOptions)).toEqual({
      refused: "Say which day: every year on 13 December",
    });
  });

  it.each(["every 2 years on 13 Dec", "every other year on 13 Dec", "每两年12月13日"])(
    "reads a two-year interval in %s",
    (words) => {
      expect(readRepeatWords(words, yearlyOptions)).toMatchObject({
        rule: { kind: "year-day", every: 2, month: 12, day: 13 },
        firstDate: "2026-12-13",
      });
    },
  );

  it.each(["every year on 31 April", "every 30 February", "每年4月31日", "每年2月30日"])(
    "refuses the impossible yearly date in %s",
    (words) => {
      expect(readRepeatWords(words, yearlyOptions)).toEqual({
        refused: "That month does not have that day.",
      });
    },
  );

  it("uses the next yearly date, including a clamped first leap day, and preserves an explicit year", () => {
    expect(readRepeatWords("renew every Mar 1", yearlyOptions)).toMatchObject({
      firstDate: "2027-03-01",
    });
    for (const words of ["renew every Feb 29", "每年2月29日续保"])
      expect(readRepeatWords(words, yearlyOptions)).toMatchObject({
        rule: { kind: "year-day", month: 2, day: 29 },
        firstDate: "2027-02-28",
      });
    expect(readRepeatWords("renew yearly from 13 Dec 2030", yearlyOptions)).toMatchObject({
      firstDate: "2030-12-13",
      explicitFirst: true,
    });
    expect(readRepeatWords("renew yearly from 5 Nov", yearlyOptions)).toMatchObject({
      rule: { kind: "year-day", month: 11, day: 5 },
      firstDate: "2026-11-05",
    });
    expect(readRepeatWords("renew yearly from 29 Feb", yearlyOptions)).toMatchObject({
      firstDate: "2027-02-28",
    });
    expect(readRepeatWords("renew every year on Dec 13 at 9am", yearlyOptions)).toMatchObject({
      time: "09:00",
    });
    expect(readRepeatWords("the yearly report tomorrow", yearlyOptions)).toBeNull();
    expect(
      readRepeatWords("renew every year on Dec 13 and every Monday", yearlyOptions),
    ).toHaveProperty("refused");
    expect(readRepeatWords("renew every year on Dec 13 and Dec 14", yearlyOptions)).toHaveProperty(
      "refused",
    );
  });

  it("returns the yearly rule through the command's output schema", async () => {
    const result = whenRead.output.parse(
      await whenRead.run({ now: +yearlyOptions.now } as Context, {
        text: "renew every Dec 13",
        base: "2026-11-05",
      }),
    );
    expect(result).toMatchObject({
      found: true,
      repeat: { rule: { kind: "year-day", month: 12, day: 13 }, firstDate: "2026-12-13" },
    });
  });
});

describe("a notice typed with a repeat (docs/reminders-review-plan.md, A4)", () => {
  it.each([
    ["Home insurance Dec 13 every year remind me 20 days before", { days: 20 }],
    ["review every Monday at 9am, remind me 2 hours before", { hours: 2 }],
    ["review every Monday remind me the day before at 6pm", { dayBefore: "18:00" }],
    ["bins every Thursday remind me the night before", { dayBefore: "20:00" }],
    ["每周一回顾 提前一天提醒我", { days: 1 }],
    ["每年12月13日续保 提前二十天提醒我", { days: 20 }],
  ] as const)("%s", (words, notice) => {
    const r = readRepeatWords(words, o);
    expect(r).toMatchObject({ notice });
    if (!r || "refused" in r) throw new Error("Expected repeat words");
    // The notice's words go with the rule: none of them is left in the task's words.
    expect(r.spans.map((s) => s.text).join(" ")).toMatch(/remind|提醒/);
  });

  it.each([
    ["review every Monday remind me 30 minutes before", /minutes cannot repeat/],
    ["review every Monday remind me 2 hours before", /time for a notice in hours/],
    ["review every Monday remind me 10 days before", /shorter than the time between/],
    ["stretch every day remind me the day before", /shorter/],
    // Longer than the suffix's three digits could write back (Codex's review).
    ["review every 200 weeks on Monday remind me 150 weeks before", /shorter/],
  ])("%s is refused with its reason", (words, why) => {
    expect(readRepeatWords(words, o)).toMatchObject({ refused: expect.stringMatching(why) });
  });

  it("offers the user's line with the notice in the suffix, and its tasks read the notice", () => {
    const now = Date.parse("2026-11-05T12:00:00Z");
    const one = offerFor({
      line: "- [ ] Home Insurance Renewal Dec 13 every year remind me 20 days before",
      now,
      typedAt: now,
      zone: "Europe/London",
      newId: "k3f9q2",
      repeating: true,
    });
    expect(one).toMatchObject({
      day: "2026-12-13",
      line: "- [ ] Home Insurance Renewal [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 20 days before · k3f9q2 · 2026-12-13",
      says: "Repeat every year on 13 Dec, 20 days before · from Sun 13 Dec",
    });
    expect(one?.once).toBeUndefined();
    const [task] = readTasks("Admin.md", `${one?.line}\n`, (l) => `${l.target}.md`);
    expect(task).toMatchObject({
      day: "2026-12-13",
      remind: { day: "2026-11-23", time: "09:00" },
      remindFromRepeat: true,
    });
  });

  it("an undated repeating line has no notice worked out: it has no day to be before", () => {
    const [task] = readTasks(
      "Notes/x.md",
      "- [ ] call 🔁 every Monday, 2 days before · abc124 · 2026-11-09\n",
      () => undefined,
    );
    expect(task?.day).toBeUndefined();
    expect(task?.remind).toBeUndefined();
  });

  it("a bracket on the line takes the place of the suffix's notice for that occurrence", () => {
    const line =
      "- [ ] Renewal [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 20 days before · k3f9q2 · 2026-12-13 (@2026-12-01 10:00)";
    const [task] = readTasks("Admin.md", `${line}\n`, (l) => `${l.target}.md`);
    expect(task?.remind).toEqual({ day: "2026-12-01", time: "10:00" });
    expect(task?.remindFromRepeat).toBeUndefined();
  });
});

describe("grown from the phrasing list (7 November 2026, evening)", () => {
  it("takes the part of the day with the rule unless a time follows it, and leaves the task's words", () => {
    expect(offer("- [ ] take vitamins every morning")?.line).toMatch(/^- \[ \] take vitamins \[\[/);
    expect(offer("- [ ] water the plants every evening at 7")?.line).toMatch(
      /^- \[ \] 19:00 water the plants \[\[/,
    );
    // Twice a day is not one rule.
    expect(readRepeatWords("check the oven every morning and evening", o)).toEqual({
      refused: "This repeat is not supported yet.",
    });
  });

  it("reads the notice as Pompom writes it, after a comma at the end, in English and Chinese", () => {
    for (const [words, notice] of [
      ["renew the insurance every year on 13 Dec, 20 days before", { days: 20 }],
      ["team call every Wednesday at 10:00, 1 hour before", { hours: 1 }],
      ["council tax every month on the 1st, two days before", { days: 2 }],
      ["每年12月13日续保，提前20天", { days: 20 }],
      ["每周三上午十点开会，提前一小时", { hours: 1 }],
    ] as const) {
      const r = readRepeatWords(words, o);
      expect([words, r && "notice" in r ? r.notice : r]).toEqual([words, notice]);
    }
    // Not at the end, or with no comma: words about something else, not a notice.
    for (const words of [
      "every Monday prepare 2 days before the meeting",
      "every Monday 2 days before",
    ]) {
      const r = readRepeatWords(words, o);
      expect([words, r && "notice" in r ? r.notice : undefined]).toEqual([words, undefined]);
    }
    // 提前 with no comma before it is getting up or arriving earlier, not a notice (Claude review).
    for (const words of ["每天早上提前1小时", "每周五提前2小时"]) {
      const r = readRepeatWords(words, o);
      expect([words, r && "notice" in r ? r.notice : undefined]).toEqual([words, undefined]);
      expect(r).toHaveProperty("rule");
    }
  });

  it("reads short day names with a capital only, and a part of the day only before a clock time (Claude review)", () => {
    expect(readRepeatWords("water every Tues and Fri", o)).toMatchObject({
      rule: { kind: "weekdays", weekdays: [2, 5] },
    });
    expect(readRepeatWords("each Thurs", o)).toMatchObject({ rule: { weekday: 4 } });
    // Lower-case short names are ordinary words.
    for (const words of ["check the sun position every sun", "each wed", "every sat"])
      expect([words, readRepeatWords(words, o)]).toEqual([words, null]);
    // A number after the part of the day that is not a time stays with the task.
    expect(readRepeatWords("every morning 2 pills", o)).toMatchObject({
      rule: { kind: "days", every: 1 },
      spans: [{ text: "every morning" }],
    });
    expect(readRepeatWords("every morning 2 pills", o)).not.toHaveProperty("time");
    expect(readRepeatWords("every night 8pm", o)).toMatchObject({ time: "20:00" });
    expect(readRepeatWords("every morning and every evening at 7", o)).toEqual({
      refused: "Use one repeat rule per task.",
    });
  });
});
