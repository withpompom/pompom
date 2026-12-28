// The editor's time reader (apps/web/src/live/taskTime.ts), which draws a task's reminder mark and
// bell chip, against core's (`timeInWords`), which reminds (docs/task-reminder-offer-plan.md, C4):
// whenever the editor reads a time, core reads the same one; the common ones both read.
import { describe, expect, test } from "vitest";
import { mayHoldDate } from "../apps/web/src/live/offer.ts";
import { timeSpanInLine } from "../apps/web/src/live/taskTime.ts";
import { offerFor } from "../packages/core/src/tasks/offer.ts";
import { readTasks, timeInWords } from "../packages/core/src/tasks/tasks.ts";

const DAY = "2026-10-19";
const ZONE = "Europe/London";
const BOTH = [
  "call the vet at 3pm",
  "call the vet at 3:30 p.m.",
  "call the vet 8:00",
  "call the vet at 18:00",
  "call the vet today at 3pm",
  "call the vet tonight 8pm",
  "call the vet tonight 8:00",
  "call the vet 8:00 in the evening",
  "下午三点给兽医打电话",
  "晚上八点半吃饭",
  "今晚八点吃饭",
  "今天下午3:30开会",
  "晚上8:00吃饭",
  "vet at 3pm (@2026-10-18 09:00)",
  "see [[Project plan]] at 3pm",
  // A repeat suffix is not read: no day from its rule, no date from its scheduled day (section 4).
  "weekly review at 7pm 🔁 every Monday · k7q2xd · 2026-11-02",
  "交房租 晚上八点 🔁 每月1日 · p8w4tc · 2026-11-01",
  "bin at 7pm 🔁 every 2 weeks on Thursday · m3ab9z · 2026-11-05 ^bin",
  // A reminder asked for as a length names no time of the event (part D; 3 November 2026: the
  // bell was drawn on the first line while core read no time, so nothing reminded).
  "Video Meeting with Dr xxx at 3:00pm remind me one day before",
  "dentist at 3pm, remind me 2 hours before",
  "dentist at 15:00 remind me half an hour earlier",
  "call the vet at 3pm remind me the day before",
  "下午三点开会，提前一天提醒我",
  "下午三点开会 提前两个小时提醒",
  "下午三点开会，前一天提醒我",
  // The notice's own time goes with it, whether or not words follow (review).
  "meeting at 3pm remind me the day before at 6pm",
  "meeting at 3pm remind me the day before at 6pm to pack",
  // A length before words that are no clock time leaves the clock time alone.
  "leave an hour before the talk at 3pm",
];
const EDITOR_NONE = [
  "call the vet at 8",
  "八点给兽医打电话",
  "call the vet tomorrow at 3pm",
  "call the vet Friday 3pm",
  "call at 9am or 10am",
  "明天下午三点",
  "no time here",
  "call the vet at 12am",
  // Found by random testing (test/offer.random.test.ts): core reads a link's label, and reads
  // nothing from two times beside a day link, or from 三点 with a digit or 一刻 after it.
  "ask [[Bob|tomorrow]] at 3pm",
  "3pm 3pm [[Daily/2026-10-24]] call",
  "at 8 3pm [[Daily/2026-10-24]]",
  "下午三点3个人开会",
  "下午三点一刻开会",
  // A length beside no reminder phrase may move the day: core reads no time, so none is drawn.
  "call the vet in 2 days at 3pm",
  "meeting at 3pm one day before the trip",
  "两天后下午三点开会",
  // A reminder phrase's length is never the task's time (00:00 bug, 3 December 2026): core
  // reads 15:00 here, where it read 02:00 before; the editor still draws none, as "in 2 hours"
  // leaves unclear whether it counts from now or from the meeting.
  "meeting at 3pm remind me in 2 hours",
  // A phrase blanked before a time does not make it lead (Codex).
  "提前一天提醒我 00:00 维护",
  // A length tied to a clock time: core reads 14:30 and 10:00, the editor drew 15:00 and 09:00
  // (Stream E's review, 4 December 2026). The editor leaves these to core.
  "leave 30 minutes before 3pm",
  "call an hour after 9am",
  "leave half an hour before 15:00",
  "call 2 hours after 8:30 pm",
  "leave a couple of hours before 3pm",
  "leave 2hrs before 3pm",
];

describe("the editor's time reader agrees with core's", () => {
  test.each(BOTH)("%s", (words) => {
    const editor = timeSpanInLine(words)?.time;
    expect(editor, words).toBeDefined();
    // Core's task reader gives it the words without their reminder bracket (part B).
    expect(editor).toBe(timeInWords(words.replace(/\s*\(@[^)]*\)\s*$/, ""), DAY, ZONE));
  });
  test.each(EDITOR_NONE)("no time drawn: %s", (words) => {
    expect(timeSpanInLine(words)).toBeUndefined();
  });
  test("whatever the editor draws, core reminds at the same time (part D)", () => {
    for (const words of [...BOTH, ...EDITOR_NONE]) {
      const editor = timeSpanInLine(words)?.time;
      if (editor)
        expect(timeInWords(words.replace(/\s*\(@[^)]*\)\s*$/, ""), DAY, ZONE), words).toBe(editor);
    }
  });
  test("a time after a day link is not the line's leading time (random testing)", () => {
    // The link blanked out made 8:00 look first: drawn as 08:00, while core reminds at 20:00.
    const line = "- [ ] [[Daily/2026-10-24]] 8:00 in the evening call";
    const [task] = readTasks(`Daily/${DAY}.md`, `${line}\n`, (l) => `${l.target}.md`);
    expect(task?.time).toBe("20:00");
    expect(timeSpanInLine(line.slice(5))).toMatchObject({ time: "20:00", lead: false });
  });
  test("a leading time with a space after its colon, or words that only look like one", () => {
    for (const [words, time] of [
      ["15: 25 test the bell", "15:25"],
      ["! 15: 25 test", "15:25"],
      ["15: 25 finish report for Monday", "15:25"],
      ["1: 10 press-ups", undefined],
      ["15: 25-30 people", undefined],
      ["15: 25% done", undefined],
    ] as const) {
      const [task] = readTasks(`Daily/${DAY}.md`, `- [ ] ${words}\n`, () => undefined);
      expect([words, task?.time]).toEqual([words, time]);
      expect([words, timeSpanInLine(` ${words}`)?.time]).toEqual([words, time]);
    }
  });
  test("beside a link to the line's day, by its path or the bare date (19 December 2026)", () => {
    for (const link of [`[[Daily/${DAY}]]`, `[[${DAY}]]`]) {
      const line = `Renew at 9am ${link}`;
      const [task] = readTasks("Renew.md", `- [ ] ${line}\n`, () => undefined);
      expect([line, task?.day, task?.time]).toEqual([line, DAY, "09:00"]);
      expect([line, timeSpanInLine(line, DAY)?.time]).toEqual([line, "09:00"]);
    }
  });
  test("its place in the words is the time read", () => {
    const w = "call the vet at 3pm about the cat";
    const s = timeSpanInLine(w);
    expect(s && w.slice(s.from, s.to)).toBe("3pm");
    const z = "今天下午3:30开会";
    const t = timeSpanInLine(z);
    expect(t && z.slice(t.from, t.to)).toBe("下午3:30");
  });
});

describe("the editor's cheap date check lets through every line core offers (part C2)", () => {
  const months = [
    "Jan",
    "February",
    "Mar.",
    "april",
    "MAY",
    "June",
    "Jul",
    "Aug",
    "Sept",
    "October",
    "Nov",
    "Dec",
  ];
  const lines: string[] = [];
  for (const [i, m] of months.entries()) {
    const n = i + 1;
    lines.push(`- [ ] pay 24 ${m}`, `- [ ] pay ${m} 3rd 9am`, `- [ ] pay ${m} 24, 2027`);
    lines.push(`- [ ] pay 2027-${String(n).padStart(2, "0")}-05`, `- [ ] pay 2027/${n}/5`);
    lines.push(`- [ ] pay 5/${n}/2027`, `- [ ] ${n}月5日交房租`, `- [ ] ${n}月5号 8:00`);
  }
  lines.push("- [ ] 十月二十四日交房租", "- [ ] 2027年10月24日");
  test("every generated line core offers is sent", () => {
    const now = Date.UTC(2026, 9, 19, 9, 0);
    let offered = 0;
    for (const line of lines) {
      const o = offerFor({ line, typed: false, typedAt: 0, writtenAt: now, now, zone: ZONE });
      if (!o) continue;
      offered++;
      expect(mayHoldDate(line), line).toBe(true);
    }
    expect(offered).toBeGreaterThan(60);
  });
  test("ordinary lines are not sent", () => {
    for (const line of [
      "- [ ] call the vet tomorrow 3pm",
      "- [ ] buy milk",
      "- [ ] 给兽医打电话",
      "- [ ] read pages 5 to 10",
    ])
      expect(mayHoldDate(line), line).toBe(false);
  });
});

describe("found by the cloud's random testing, left for the Mac (22 October 2026)", () => {
  test("a day link to an earlier day is no mark in another day's note", () => {
    const words = "follow up [[Daily/2026-10-01]] at 3pm";
    expect(timeInWords(words, DAY, ZONE)).toBeUndefined();
    expect(timeSpanInLine(words, DAY)).toBeUndefined();
    // Its own day's link still is.
    expect(timeSpanInLine(`call at 3pm [[Daily/${DAY}]]`, DAY)?.time).toBe("15:00");
  });
});
