import { describe, expect, it } from "vitest";
import { bracketMoment, timeInLine, timeSpanInLine } from "./taskTime.ts";

describe("a task line's time, as the editor reads it", () => {
  it("at the start, or in the words, English and Chinese; a bracket is not one", () => {
    expect(timeInLine("15:00 vet")).toBe("15:00");
    expect(timeInLine("!9:05 bank")).toBe("09:05");
    expect(timeInLine("vet at 3pm")).toBe("15:00");
    expect(timeInLine("vet at 3:30 p.m.")).toBe("15:30");
    // Midnight in the words is the day after, as core reads it (part C4).
    expect(timeInLine("call at 12am")).toBeUndefined();
    expect(timeInLine("下午三点给兽医打电话")).toBe("15:00");
    expect(timeInLine("晚上八点半吃饭")).toBe("20:30");
    expect(timeInLine("vet (@2026-10-20 09:00)")).toBeUndefined();
    expect(timeInLine("no time here")).toBeUndefined();
    // As core: words naming another day, or a choice, give no time.
    expect(timeInLine("vet tomorrow 3pm")).toBeUndefined();
    expect(timeInLine("vet 9am or 10am")).toBeUndefined();
    expect(timeInLine("明天下午三点")).toBeUndefined();
  });
  it("a colon time with no am or pm is the 24-hour clock, unless a day part says otherwise (21 October 2026)", () => {
    expect(timeInLine("call the vet 8:00")).toBe("08:00");
    expect(timeInLine("vet at 8:30")).toBe("08:30");
    expect(timeInLine("给兽医打电话 9:05")).toBe("09:05");
    expect(timeInLine("vet 18:00")).toBe("18:00");
    expect(timeInLine("vet 8:00pm")).toBe("20:00");
    expect(timeInLine("晚上8:00吃饭")).toBe("20:00");
    expect(timeInLine("下午3:30开会")).toBe("15:30");
    expect(timeInLine("vet 8:00 in the evening")).toBe("20:00");
    expect(timeInLine("vet at 8")).toBeUndefined();
  });
  it("a time at the start with a space after its colon, as core reads it (18 December 2026)", () => {
    expect(timeSpanInLine(" 15: 25 test the bell for Monday")).toEqual({
      time: "15:25",
      from: 1,
      to: 7,
      lead: true,
    });
    expect(timeInLine(" 1: 10 press-ups")).toBeUndefined();
    expect(timeInLine(" read Chapter 15: 25 pages")).toBeUndefined();
  });
  it("a bracket's moment only when it is a real day and time", () => {
    expect(bracketMoment("2026-10-20")).toEqual({ day: "2026-10-20", time: "09:00" });
    expect(bracketMoment("2026-10-20", "9", "05")).toEqual({ day: "2026-10-20", time: "09:05" });
    expect(bracketMoment("2026-02-30")).toBeUndefined();
    expect(bracketMoment("2026-10-20", "25", "00")).toBeUndefined();
  });
});
