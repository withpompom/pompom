// A length of time in a task's words is never its time of day (3 December 2026): a plain task
// in today's note showed under To do > Schedule as 00:00, because "a second test machine" was read
// as "a second" from the start of the day. Only a clock time (7pm, 19:00) or its words (noon,
// 下午三点) give a task its time. Pure functions only: no files, no settings.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readWhen } from "./dates.ts";
import { offerFor } from "./offer.ts";
import { readRepeatWords } from "./repeat-read.ts";
import { timeInWords } from "./tasks.ts";

const ZONE = "Europe/London";
const DAY = "2026-12-03";
const at = (words: string) => timeInWords(words, DAY, ZONE);

const FOUND =
  "Still worth doing when convenient: a new shelf by the window and a brighter lamp. The old one has flickered before and gone out. Both matter more if the spare desk becomes a second reading corner.";

describe("a length of time is not a task's time", () => {
  it("The user's sentence has no time", () => {
    expect(at(FOUND)).toBeUndefined();
  });

  it.each([
    "a second",
    "in a second",
    "a minute to read",
    "half an hour talk",
    "in 5 minutes",
    "an hour or two",
    "in an hour",
    "in half an hour",
    "a few minutes of stretching",
    "5 minutes from now",
    "call now",
    "三小时后开会",
    "半小时后出发",
  ])("%j has no time", (words) => {
    expect(at(words)).toBeUndefined();
  });

  it.each([
    ["call at 7pm", "19:00"],
    ["19:00 standup", "19:00"],
    ["noon walk", "12:00"],
    ["下午三点开会", "15:00"],
    // A clock time keeps its time beside a length.
    ["call at 7pm, takes half an hour", "19:00"],
    ["at 7:30 read for a minute", "07:30"],
    // A length tied to a clock time is read from it (review round 1, 4 December 2026).
    ["leave 30 minutes before 3pm", "14:30"],
    // Merged with a-task-now's words counted from now (8 December 2026, Opus review): "midday" is a clock.
    ["lunch an hour after midday", "13:00"],
    ["leave 30 minutes before midday", "11:30"],
    ["call an hour after 9am", "10:00"],
    // A length before "or" says how long, not a second time.
    ["dentist at 3pm, takes an hour or so", "15:00"],
    ["an hour or two of reading at 7pm", "19:00"],
    // A length read from a clock time keeps the clock word (review round 2).
    ["an hour after noon", "13:00"],
    ["an hour after 9 pm", "22:00"],
    // An "or" that does not join the length to the clock time offers no choice of time (Claude's
    // bug hunt, 4 December 2026: these lost their time and left Schedule).
    ["Call Ann or Tom at 3pm about a second test machine", "15:00"],
    ["Pick up Ann or Tom at 3pm, back in an hour", "15:00"],
    ["和小王或小李下午三点开会，半小时后结束", "15:00"],
  ])("%j keeps its time", (words, time) => {
    expect(at(words)).toBe(time);
  });

  it("a choice between a clock time and a length is still not guessed", () => {
    expect(at("9am or in an hour")).toBeUndefined();
    expect(at("meet at 9am or 10am")).toBeUndefined();
    // Words between the "or" and the length, 或者, or a comma: still a choice (review round 2).
    expect(at("下午三点或者半小时后")).toBeUndefined();
    expect(at("9am or maybe in an hour")).toBeUndefined();
    expect(at("9am or, in an hour")).toBeUndefined();
    expect(at("either 9am or after an hour")).toBeUndefined();
  });

  it("9 o'clock could be morning or evening, beside a length too", () => {
    expect(at("call at 9 o'clock")).toBeUndefined();
    expect(at("leave an hour before 9 o'clock")).toBeUndefined();
  });

  it("a repeat's words: a length is no time of the repeat, and does not stop it being read", () => {
    const o = { now: new Date("2026-10-31T12:00:00Z"), timeZone: "Europe/Dublin" };
    const water = readRepeatWords("water plants every day for a minute", o);
    expect(water && "rule" in water ? water.time : "refused").toBeUndefined();
    const machine = readRepeatWords("set up a second test machine every Monday", o);
    expect(machine && "rule" in machine ? machine.firstDate : machine).toBe("2026-11-02");
    // A length tied to a clock time is the repeat's time, on its own days (review round 1).
    expect(readRepeatWords("every Monday 15 minutes before 9am", o)).toMatchObject({
      rule: { kind: "weeks", every: 1, weekday: 1 },
      firstDate: "2026-11-02",
      time: "08:45",
    });
  });

  it("a reminder offer counts back from a clock time only, never from a length", () => {
    const now = +new Date("2026-10-31T12:00:00Z");
    const offer = (line: string) =>
      offerFor({
        line,
        now,
        typedAt: now,
        zone: "Europe/Dublin",
        newId: "k7q2xd",
        noteDay: "2026-11-02",
        // Given, so the Mac's own settings are never read.
        repeating: false,
      });
    expect(offer("- [ ] set up a second test machine, remind me one hour before")).toBeNull();
    expect(offer("- [ ] dentist at 3pm remind me half an hour earlier")?.line).toBe(
      "- [ ] dentist at 3pm (@2026-11-02 14:30)",
    );
    // A length beside the clock time is not a second time (review round 1).
    expect(offer("- [ ] dentist at 3pm for an hour, remind me half an hour earlier")?.line).toBe(
      "- [ ] dentist at 3pm for an hour (@2026-11-02 14:30)",
    );
    expect(offer("- [ ] lunch an hour after noon, remind me 10 minutes before")?.line).toBe(
      "- [ ] lunch an hour after noon (@2026-11-02 12:50)",
    );
    expect(offer("- [ ] dentist 30 minutes before 3pm, remind me one hour before")?.line).toBe(
      "- [ ] dentist 30 minutes before 3pm (@2026-11-02 13:30)",
    );
  });
});

// A length tied to a clock time is counted on the task's own clock, wherever the Mac is (Stream E's
// review, 4 December 2026: chrono-node summed it in the Mac's zone, so "30 minutes before 3pm" was
// 15:30 on a Mac in British Summer Time and 22:30 in Shanghai). Setting TZ while running works as
// in local-days.test.ts; each case checks the Mac's zone really moved first.
describe("a length tied to a clock time is read on the task's clock, in any Mac zone", () => {
  const onMac = (zone: string, check: () => void) => {
    const was = process.env.TZ;
    try {
      process.env.TZ = zone;
      expect(new Date(Date.UTC(2026, 5, 15, 12)).getHours()).not.toBe(12);
      check();
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  };

  it.each([
    ["Europe/London", "2026-06-15"],
    ["Asia/Shanghai", "2026-06-15"],
    ["Asia/Shanghai", "2026-12-03"],
  ])("a Mac and a task in %s on %s", (zone, day) => {
    onMac(zone, () => {
      expect(timeInWords("leave 30 minutes before 3pm", day, zone)).toBe("14:30");
      expect(timeInWords("call an hour after 9am", day, zone)).toBe("10:00");
      expect(timeInWords("an hour after 9 pm", day, zone)).toBe("22:00");
      expect(timeInWords("an hour after noon", day, zone)).toBe("13:00");
    });
  });

  it.each(["Asia/Shanghai", "America/Los_Angeles"])(
    "a length of days tied to a clock time names its day on a Mac in %s",
    (mac) => {
      onMac(mac, () => {
        const o = { now: new Date("2026-06-15T09:00:00Z"), timeZone: ZONE };
        const day = (words: string) => {
          const r = readWhen(words, o);
          return r && "date" in r ? r.date : r;
        };
        expect(day("2 days before 11pm")).toBe("2026-06-13");
        expect(day("2 days after 1am")).toBe("2026-06-17");
      });
    },
  );

  it("a Mac in Shanghai, a task in London's summer", () => {
    onMac("Asia/Shanghai", () => {
      expect(timeInWords("leave 30 minutes before 3pm", "2026-06-15", ZONE)).toBe("14:30");
    });
  });

  it("a repeat and a reminder offer count the same way", () => {
    onMac("Europe/London", () => {
      const o = { now: new Date("2026-06-13T12:00:00Z"), timeZone: "Europe/London" };
      expect(readRepeatWords("every Monday 15 minutes before 9am", o)).toMatchObject({
        firstDate: "2026-06-15",
        time: "08:45",
      });
      const now = +new Date("2026-06-13T12:00:00Z");
      const offer = offerFor({
        line: "- [ ] lunch an hour after noon, remind me 10 minutes before",
        now,
        typedAt: now,
        zone: "Europe/London",
        newId: "k7q2xd",
        noteDay: "2026-06-15",
        repeating: false,
      });
      expect(offer?.line).toBe("- [ ] lunch an hour after noon (@2026-06-15 12:50)");
    });
  });
});

// Words with no clock time and no time-of-day word, lengths of time among them.
const WORDS = [
  "still",
  "worth",
  "doing",
  "convenient",
  "fixed",
  "address",
  "router",
  "and",
  "an",
  "a",
  "ethernet",
  "cable",
  "its",
  "wifi",
  "dropped",
  "moved",
  "both",
  "matter",
  "more",
  "if",
  "mac",
  "mini",
  "joins",
  "as",
  "second",
  "test",
  "machine",
  "read",
  "talk",
  "plan",
  "the",
  "with",
  "review",
  "notes",
  "for",
];
const LENGTHS = [
  "a second",
  "in a second",
  "a minute",
  "in a minute",
  "half an hour",
  "in half an hour",
  "an hour",
  "in an hour",
  "in 5 minutes",
  "in 10 mins",
  "5 minutes from now",
  "a few minutes",
  "for a minute",
  "in 3 hours",
  "2 hours",
  "now",
  "三小时后",
  "半小时后",
  "十分钟后",
];

describe("property: words with no clock time never give a task a time", () => {
  it("any sentence of plain words and lengths of time is untimed", () => {
    const token = fc.oneof(fc.constantFrom(...WORDS), fc.constantFrom(...LENGTHS));
    fc.assert(
      fc.property(
        fc.array(token, { minLength: 1, maxLength: 10 }),
        fc.constantFrom(" ", ", ", ". "),
        (tokens, joiner) => {
          expect(at(tokens.join(joiner))).toBeUndefined();
        },
      ),
      { numRuns: 400 },
    );
  });
});
