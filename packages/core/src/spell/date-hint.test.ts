// Dates become links to the day's note (docs/completion-plan.md, 15.1).
import { describe, expect, it } from "vitest";
import { dateHint, readWhole } from "./date-hint.ts";

// Wednesday 4 November 2026.
const today = "2026-11-04";
const hint = (text: string, noteDay?: string) =>
  dateHint(text, { today, ...(noteDay ? { noteDay } : {}) });
const day = (text: string, noteDay?: string) => hint(text, noteDay)?.date ?? null;

describe("readWhole", () => {
  it("reads the longest ending read in full, relative to the base day", () => {
    expect(readWhole("call Mei tomorrow", today)).toMatchObject({
      date: "2026-11-05",
      words: "tomorrow",
      from: 9,
    });
    expect(readWhole("call Mei tomorrow", "2026-11-01")?.date).toBe("2026-11-02");
    expect(readWhole("back on 3 Nov 2026", today)).toMatchObject({
      date: "2026-11-03",
      words: "3 Nov 2026",
      fixed: "year",
    });
    expect(readWhole("我们明天", today)).toMatchObject({ date: "2026-11-05", words: "明天" });
    expect(readWhole("见面下周五", today)?.words).toBe("下周五");
  });

  it("reads nothing that is not a day read in full", () => {
    expect(readWhole("call Mei", today)).toBeNull();
    expect(readWhole("tomorrow at 3pm", today)).toBeNull();
    expect(readWhole("every Monday", today)).toBeNull();
    expect(readWhole("room 2026", today)).toBeNull();
    // Not a day inside a repeat or a span (Codex review).
    expect(readWhole("on every Monday", today)).toBeNull();
    expect(readWhole("3–4 Nov 2026", today)).toBeNull();
  });
});

describe("dateHint", () => {
  it("offers days that are certain: tomorrow, yesterday, next Friday, a full date, 明天, 下周五", () => {
    expect(hint("call Mei tomorrow")).toEqual({ date: "2026-11-05", words: "tomorrow", from: 9 });
    expect(day("saw her yesterday")).toBe("2026-11-03");
    // "next" is next week's, as the task reader reads it and as 下周五 is.
    expect(day("see you next Fri")).toBe("2026-11-13");
    expect(day("back on 3 Nov 2026")).toBe("2026-11-03");
    expect(day("我们明天")).toBe("2026-11-05");
    expect(day("下周五")).toBe("2026-11-13");
  });

  it("after one space or one mark, not two", () => {
    expect(day("call Mei tomorrow ")).toBe("2026-11-05");
    expect(day("call Mei tomorrow.")).toBe("2026-11-05");
    expect(day("明天。")).toBe("2026-11-05");
    expect(day("call Mei tomorrow. ")).toBeNull();
    expect(day("call Mei tomorrow  ")).toBeNull();
  });

  it("is relative to a daily note's own day, and never that day", () => {
    expect(day("call Mei tomorrow", "2026-11-01")).toBe("2026-11-02");
    expect(day("as planned yesterday", "2026-11-06")).toBe("2026-11-05");
    expect(day("back on 5 Nov 2026", "2026-11-05")).toBeNull();
  });

  it("never today, now or tonight", () => {
    expect(hint("do it today")).toBeNull();
    expect(hint("do it tonight")).toBeNull();
    expect(hint("今天")).toBeNull();
  });

  it("never a day that may be past: a bare weekday, last or this, a day and month alone", () => {
    expect(hint("see you Monday")).toBeNull();
    expect(hint("met last Friday")).toBeNull();
    expect(hint("this Friday")).toBeNull();
    expect(hint("上周五")).toBeNull();
    expect(hint("back on 3 Nov")).toBeNull();
  });

  it("a day and month alone only in a daily note, within a month after its day", () => {
    expect(day("back on 3 Nov", "2026-11-01")).toBe("2026-11-03");
    expect(day("met on 30 Oct", "2026-11-01")).toBeNull();
    // Never the end of a longer date whose year would be lost (Codex review).
    expect(day("约2027年11月3日", "2026-11-01")).toBe("2027-11-03");
    expect(hint("约12027年11月3日", "2026-11-01")).toBeNull();
  });

  it("never part of a span or a repeat, in English or Chinese", () => {
    expect(hint("from 3 Nov 2026 to 4 Nov 2026")).toBeNull();
    expect(hint("away until tomorrow")).toBeNull();
    expect(hint("from now till tomorrow")).toBeNull();
    expect(hint("between Monday and next Fri")).toBeNull();
    expect(hint("每周五")).toBeNull();
    expect(hint("从明天到下周五")).toBeNull();
    // A dash makes a span; a list item's own dash does not (Codex review).
    expect(hint("away 3–4 Nov 2026")).toBeNull();
    expect(hint("away 3 Nov - 5 Nov 2026")).toBeNull();
    expect(day("- tomorrow")).toBe("2026-11-05");
    // Not a dash in ordinary words, nor those of a date written 2026-11-05 (Codex recheck).
    expect(day("Call Mei — tomorrow")).toBe("2026-11-05");
    expect(day("back on 2026-11-05")).toBe("2026-11-05");
    expect(day("Every Monday. Meet tomorrow")).toBe("2026-11-05");
  });

  it("nothing after another day in the sentence, and nothing for a sentence too long to look at", () => {
    expect(hint("on 2 Nov 2026 we said tomorrow")).toBeNull();
    expect(day("It was 2 Nov 2026. Call Mei tomorrow")).toBe("2026-11-05");
    // A word the reader alone takes for a weekday is not another day (Claude review).
    expect(day("I sat with Mei tomorrow")).toBe("2026-11-05");
    expect(hint(`${"word ".repeat(20)}call Mei tomorrow`)).toBeNull();
  });

  it("not in a task line or a heading", () => {
    expect(hint("- [ ] call Mei tomorrow")).toBeNull();
    expect(hint("## Plans for tomorrow")).toBeNull();
    expect(day("- call Mei tomorrow")).toBe("2026-11-05");
  });
});
