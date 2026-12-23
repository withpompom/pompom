// Every phrase in the fixture files must be read exactly as recorded. A miss names the phrase.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readWhen, readWhenPlaced } from "./dates.ts";

type Entry = {
  phrase: string;
  now: string;
  timeZone: string;
  expected: unknown;
  note?: string;
};

const load = (name: string): Entry[] =>
  JSON.parse(readFileSync(new URL(`../../../../fixtures/${name}`, import.meta.url), "utf8"));

for (const [label, file] of [
  ["English", "dates.en.json"],
  ["Chinese and mixed", "dates.zh.json"],
] as const) {
  const entries = load(file);
  describe(label, () => {
    test("has at least 100 phrases, with ambiguous, clock change and empty cases", () => {
      expect(entries.length).toBeGreaterThanOrEqual(100);
      const json = JSON.stringify(entries.map((e) => e.expected));
      expect(json).toContain('"ambiguous":true');
      expect(json).toContain("null");
    });

    test.each(entries.map((e) => [`${e.phrase} (now ${e.now})`, e] as const))("%s", (_name, e) => {
      const got = readWhen(e.phrase, { now: new Date(e.now), timeZone: e.timeZone });
      expect(got, `phrase: ${JSON.stringify(e.phrase)}`).toEqual(e.expected);
    });

    test("matched is a part of the text, so the caller can remove it", () => {
      for (const e of entries) {
        const r = e.expected as {
          matched?: string;
          choices?: Array<{ matched: string }>;
        } | null;
        for (const matched of r?.choices ? r.choices.map((c) => c.matched) : r ? [r.matched] : []) {
          expect(e.phrase, `phrase: ${JSON.stringify(e.phrase)}`).toContain(matched ?? "");
        }
        const only = r as { matchedTime?: string } | null;
        if (only?.matchedTime) expect(e.phrase).toContain(only.matchedTime);
      }
    });
  });
}

test("the clocks changing in London are flagged, not moved", () => {
  const en = load("dates.en.json").map((e) => JSON.stringify(e.expected));
  expect(en.some((j) => j.includes('"clockChange":"skipped"'))).toBe(true);
  expect(en.some((j) => j.includes('"clockChange":"repeated"'))).toBe(true);
});

test("the same moment is a different day in a different time zone", () => {
  const now = new Date("2026-10-06T22:00:00-04:00"); // 02:00 UTC on the 7th
  const ny = readWhen("today", { now, timeZone: "America/New_York" });
  const utc = readWhen("today", { now, timeZone: "UTC" });
  expect(ny).toMatchObject({ date: "2026-10-06" });
  expect(utc).toMatchObject({ date: "2026-10-07" });
});

// Regression cases from a review. Every answer here was worked out by hand from the calendar and
// the clock rules, not copied from the code. The comment on each says how.
type Case = [phrase: string, now: string, timeZone: string, expected: unknown, how: string];
const L = "Europe/London";
const N = "2026-10-06T08:00:00+01:00";
const S = "Asia/Shanghai";
const w = (date: string, time: string | undefined, matched: string, more = {}) => ({
  date,
  ...(time ? { time } : {}),
  matched,
  ...more,
});
const amb = (...choices: unknown[]) => ({ ambiguous: true, choices });

const regressions: Case[] = [
  // 1. Durations are added to the real instant.
  [
    "in 2 hours",
    "2026-03-29T00:30:00Z",
    L,
    w("2026-03-29", "03:30", "in 2 hours"),
    "00:30Z + 2h = 02:30Z; the clocks went forward at 01:00Z, so 03:30 BST",
  ],
  [
    "in 30 minutes",
    "2026-03-29T00:30:00Z",
    L,
    w("2026-03-29", "02:00", "in 30 minutes"),
    "01:00Z is the moment of the change, which is 02:00 BST",
  ],
  [
    "两个小时后",
    "2026-03-29T00:30:00Z",
    L,
    w("2026-03-29", "03:30", "两个小时后"),
    "same as in 2 hours",
  ],
  [
    "30分钟后",
    "2026-03-29T00:30:00Z",
    L,
    w("2026-03-29", "02:00", "30分钟后"),
    "same as in 30 minutes",
  ],
  [
    "in 2 hours",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-06", "12:00", "in 2 hours"),
    "no clock change in Shanghai: 10:00 + 2h",
  ],
  // 2. The second 01:30 of the day the clocks go back.
  [
    "1:30am",
    "2026-10-25T00:45:00Z",
    L,
    w("2026-10-25", "01:30", "1:30am", { clockChange: "repeated" }),
    "00:45Z is 01:45 BST; 01:30 GMT is 01:30Z, 45 minutes later, still today",
  ],
  [
    "1:30am",
    "2026-10-25T01:45:00Z",
    L,
    w("2026-10-26", "01:30", "1:30am"),
    "01:45Z is 01:45 GMT: both 01:30s are over, so tomorrow, where it happens once",
  ],
  // 3. Whole minutes in Chinese.
  [
    "下午两点四十五分",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-06", "14:45", "下午两点四十五分"),
    "下午 two o'clock is 14:00, plus 45; 14:45 is after 10:00",
  ],
  [
    "九点五十九分",
    "2026-10-06T06:00:00+08:00",
    S,
    amb(w("2026-10-06", "09:59", "九点五十九分"), w("2026-10-06", "21:59", "九点五十九分")),
    "bare 9 is 09:59 or 21:59, both after 06:00",
  ],
  ["九点七十分", "2026-10-06T06:00:00+08:00", S, null, "70 minutes is not a time"],
  // 4. English am and pm inside mixed text.
  [
    "明天 01:30pm",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-07", "13:30", "明天 01:30pm"),
    "1:30pm is 13:30, on the day after the 6th",
  ],
  [
    "明天 9:30am",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-07", "09:30", "明天 9:30am"),
    "am makes it definite",
  ],
  [
    "明天 12:15am",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-07", "00:15", "明天 12:15am"),
    "12am is just after midnight",
  ],
  // 5. A bare twelve is midnight or noon.
  [
    "tomorrow at 12",
    "2026-10-06T10:00:00+01:00",
    L,
    amb(w("2026-10-07", "00:00", "tomorrow at 12"), w("2026-10-07", "12:00", "tomorrow at 12")),
    "tomorrow, so both 00:00 and 12:00 are ahead",
  ],
  [
    "明天十二点",
    "2026-10-06T10:00:00+08:00",
    S,
    amb(w("2026-10-07", "00:00", "明天十二点"), w("2026-10-07", "12:00", "明天十二点")),
    "same",
  ],
  [
    "at 12",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2026-10-06", "12:00", "at 12"),
    "today 00:00 has gone by, 12:00 is ahead: the usual future rule leaves one",
  ],
  [
    "中午十二点",
    "2026-10-06T06:00:00+08:00",
    S,
    w("2026-10-06", "12:00", "中午十二点"),
    "中午 is noon",
  ],
  [
    "tomorrow noon",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2026-10-07", "12:00", "tomorrow noon"),
    "noon is definite",
  ],
  [
    "tomorrow at 12pm",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2026-10-07", "12:00", "tomorrow at 12pm"),
    "12pm is noon",
  ],
  [
    "tomorrow midnight",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2026-10-07", "00:00", "tomorrow midnight"),
    "midnight is 00:00",
  ],
  // 6. Day zero and day 32.
  ["the 0th", "2026-10-06T10:00:00+01:00", L, null, "there is no day 0"],
  ["0号", "2026-10-06T10:00:00+08:00", S, null, "there is no day 0"],
  ["the 32nd", "2026-10-06T10:00:00+01:00", L, null, "no month has 32 days"],
  // 7. A number is read whole.
  [
    "100天后",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2027-01-14", undefined, "100天后"),
    "6 Oct + 25 = 31 Oct, +30 = 30 Nov (55), +31 = 31 Dec (86), +14 = 14 Jan 2027 (100)",
  ],
  [
    "199天后",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2027-04-23", undefined, "199天后"),
    "14 Jan is day 100; Jan has 17 more (117), Feb 28 (145), Mar 31 (176), 23 Apr (199)",
  ],
  ["第十二点", "2026-10-06T10:00:00+08:00", S, null, "第十二 is an ordinal, not a time"],
  [
    "100小时后",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-10", "14:00", "100小时后"),
    "100h is 4 days 4 hours: 10:00 on the 6th is 14:00 on the 10th",
  ],
  // 8. Leap days with no year.
  [
    "Feb 29",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2028-02-29", undefined, "Feb 29"),
    "2027 has no 29 February; 2028 is a leap year",
  ],
  [
    "February 29",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2028-02-29", undefined, "February 29"),
    "same",
  ],
  [
    "29 February",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2028-02-29", undefined, "29 February"),
    "same",
  ],
  [
    "Feb 29",
    "2027-10-06T10:00:00+01:00",
    L,
    w("2028-02-29", undefined, "Feb 29"),
    "from 2027 the next is still 2028",
  ],
  // 9. 下周 with no day stays a choice, also on a Monday.
  [
    "下周",
    "2026-10-12T10:00:00+08:00",
    S,
    amb(w("2026-10-19", undefined, "下周"), w("2026-10-23", undefined, "下周")),
    "12 Oct 2026 is a Monday; next week's Monday is the 19th, its Friday the 23rd",
  ],
  [
    "下周",
    "2026-10-06T10:00:00+08:00",
    S,
    amb(w("2026-10-12", undefined, "下周"), w("2026-10-13", undefined, "下周")),
    "6 Oct is a Tuesday: next Monday the 12th, or the same day, the 13th",
  ],
  [
    "next week",
    "2026-10-12T10:00:00+01:00",
    L,
    amb(w("2026-10-19", undefined, "next week"), w("2026-10-23", undefined, "next week")),
    "same as 下周 on a Monday",
  ],
  // 10. Invalid numeric dates are not reinterpreted.
  ["2026-13-08", "2026-10-06T10:00:00+01:00", L, null, "there is no month 13"],
  ["2026-02-30", "2026-10-06T10:00:00+01:00", L, null, "February 2026 has 28 days"],
  // Extra: a date and a time apart in one sentence.
  [
    "Friday, call Bob at 9am",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2026-10-09", "09:00", "Friday", { matchedTime: "at 9am" }),
    "6 Oct 2026 is a Tuesday, so Friday is the 9th",
  ],
  [
    "call Bob at 9am on Friday",
    "2026-10-06T10:00:00+01:00",
    L,
    w("2026-10-09", "09:00", "at 9am on Friday"),
    "next to each other: one match",
  ],
  // ---- second review ----
  // Now is 2026-10-06 08:00 in London (07:00Z), a Tuesday, unless said otherwise.
  // 1. Every invalid numeric date is masked, not only the first.
  ...(
    [
      ["2026-13-08 and 2027-13-08", null, "there is no month 13, in either year"],
      ["2027-13-08 and 2026-13-08", null, "same, either order"],
      ["2026-02-30 and 2026-02-31 and 2026-04-31", null, "28 days in Feb 2026, 30 in April"],
      [
        "2026-13-08 and 2027-10-08",
        w("2027-10-08", undefined, "2027-10-08"),
        "the first does not exist; the second is 8 Oct 2027",
      ],
    ] as Array<[string, unknown, string]>
  ).map(([phrase, expected, how]): Case => [phrase, N, L, expected, how]),
  // 2. An explicit year is kept with 29 February.
  ...(
    [
      [
        "29 Feb. 2024",
        w("2024-02-29", undefined, "29 Feb. 2024"),
        "2024 is a leap year; whole date",
      ],
      ["2024 February 29", w("2024-02-29", undefined, "2024 February 29"), "year first, 2024 leap"],
      ["Feb 29, 2028", w("2028-02-29", undefined, "Feb 29, 2028"), "2028 is a leap year"],
      [
        "29th of February 2032",
        w("2032-02-29", undefined, "29th of February 2032"),
        "2032 is a leap year",
      ],
      ["29 Feb. 2027", null, "2027 is not divisible by 4: no 29 February"],
      ["February 29 2100", null, "2100 is divisible by 100 but not 400: not a leap year"],
      [
        "29 Feb.",
        w("2028-02-29", undefined, "29 Feb"),
        "no year: the next is 2028, the full stop is left out",
      ],
      [
        "Feb 29 at 9am",
        w("2028-02-29", "09:00", "Feb 29 at 9am"),
        "no year: 2028; 9am is the only 9 on the clock",
      ],
    ] as Array<[string, unknown, string]>
  ).map(([phrase, expected, how]): Case => [phrase, N, L, expected, how]),
  // 3. A spoken 12 with noon, midday or midnight.
  ...(
    [
      [
        "tomorrow at 12 noon",
        w("2026-10-07", "12:00", "tomorrow at 12 noon"),
        "tomorrow is the 7th; noon is 12:00",
      ],
      [
        "tomorrow at 12 midday",
        w("2026-10-07", "12:00", "tomorrow at 12 midday"),
        "midday is noon",
      ],
      [
        "tomorrow at 12 midnight",
        w("2026-10-07", "00:00", "tomorrow at 12 midnight"),
        "midnight is 00:00",
      ],
      ["at 12 noon", w("2026-10-06", "12:00", "at 12 noon"), "12:00 is still ahead of 08:00 today"],
    ] as Array<[string, unknown, string]>
  ).map(([phrase, expected, how]): Case => [phrase, N, L, expected, how]),
  // 4. A sentence end keeps a date and a time apart.
  ...(
    [
      [
        "Tomorrow, call Bob. At 9am call Alice.",
        w("2026-10-07", undefined, "Tomorrow"),
        "a full stop between: the first piece, tomorrow, alone",
      ],
      [
        "Tomorrow, call Bob!\nAt 9am call Alice",
        w("2026-10-07", undefined, "Tomorrow"),
        "a ! and a line break between",
      ],
      [
        "At 9am call Alice? Tomorrow",
        w("2026-10-07", undefined, "Tomorrow"),
        "a ? between: not joined; as before the join, a date is preferred to a time, so tomorrow",
      ],
      [
        "Tomorrow, call Bob at 9am",
        w("2026-10-07", "09:00", "Tomorrow", { matchedTime: "at 9am" }),
        "no sentence end: still joined",
      ],
    ] as Array<[string, unknown, string]>
  ).map(([phrase, expected, how]): Case => [phrase, N, L, expected, how]),
  [
    "明天打电话。下午三点开会。",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-07", undefined, "明天"),
    "。 between: tomorrow alone, the 7th",
  ],
  [
    "明天打电话，下午三点开会",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-07", "15:00", "明天", { matchedTime: "下午三点" }),
    "only a comma between: joined, 下午三点 is 15:00",
  ],
  // 5. A time beside a date that does not exist is not read on its own.
  ...(
    [
      ["2026-13-08 at 9am", null, "no month 13, so no day to put 9am on"],
      ["9am on 2026-02-30", null, "28 days in Feb 2026; time before the date"],
      ["2026-13-08, call Bob at 9am", null, "apart, no sentence end: still attached"],
      ["29 Feb. 2027 at 9am", null, "2027 is not a leap year"],
      [
        "2026-13-08. Call at 9am",
        w("2026-10-06", "09:00", "at 9am"),
        "a full stop: not attached; 9am is ahead of 08:00",
      ],
    ] as Array<[string, unknown, string]>
  ).map(([phrase, expected, how]): Case => [phrase, N, L, expected, how]),
  ["2月30日 9点", "2026-10-06T10:00:00+08:00", S, null, "February has no 30th in any year"],
  // 6. Huge durations are null, never an error.
  ...(
    [
      ["100000000000小时后", "far more than 100 years"],
      ["100000000000天后", "same, in days"],
      ["100000000000周后", "same, in weeks"],
      ["1000000小时后", "1,000,000 h is 41,666 days, about 114 years"],
      [`1${"0".repeat(400)}分钟后`, "a number too big to be finite"],
    ] as Array<[string, string]>
  ).map(([phrase, how]): Case => [phrase, "2026-10-06T10:00:00+08:00", S, null, how]),
  [
    "三小时后",
    "2026-10-06T10:00:00+08:00",
    S,
    w("2026-10-06", "13:00", "三小时后"),
    "10:00 and three hours",
  ],
  ...(
    [
      ["in 900000 hours", "900,000 h is 37,500 days, about 102.7 years"],
      ["in 99999999999 days", "far more than 100 years"],
      ["in 5000 years", "5000 years"],
    ] as Array<[string, string]>
  ).map(([phrase, how]): Case => [phrase, N, L, null, how]),
  ["in 3 hours", N, L, w("2026-10-06", "11:00", "in 3 hours"), "08:00 and three hours"],
];

describe("regressions worked out by hand", () => {
  test.each(regressions.map((c) => [`${c[0]} (now ${c[1]}): ${c[4]}`, c] as const))(
    "%s",
    (_name, [phrase, now, timeZone, expected]) => {
      const got = readWhen(phrase, { now: new Date(now), timeZone });
      expect(got, `phrase: ${JSON.stringify(phrase)}`).toEqual(expected);
    },
  );
});

// Added for gate 1b check 4 (8 October 2026). N is Tuesday 6 October, 08:00 in London.
const gate: Case[] = [
  ["half past 4pm", N, L, w("2026-10-06", "16:30", "half past 4pm"), "minutes kept with pm"],
  [
    "quarter to one pm",
    N,
    L,
    w("2026-10-06", "12:45", "quarter to one pm"),
    "pm of the hour named",
  ],
  [
    "ten past 2 in the afternoon",
    N,
    L,
    w("2026-10-06", "14:10", "ten past 2 in the afternoon"),
    "part of the day after a spoken time",
  ],
  [
    "half past nine tomorrow morning",
    N,
    L,
    w("2026-10-07", "09:30", "half past nine tomorrow morning"),
    "the date word carries the morning",
  ],
  ["Thursday next week", N, L, w("2026-10-15", undefined, "Thursday next week"), "next week's"],
  [
    "Wednesday week at 6pm",
    N,
    L,
    amb(
      w("2026-10-14", "18:00", "Wednesday week at 6pm"),
      w("2026-10-21", "18:00", "Wednesday week at 6pm"),
    ),
    "the user: too easily misread, so it asks",
  ],
  ["0800 tomorrow", N, L, w("2026-10-07", "08:00", "0800 tomorrow"), "four figures before ten"],
  ["this evening", N, L, w("2026-10-06", undefined, "this evening"), "today, no time"],
  ["六点差一刻", N, L, w("2026-10-06", "17:45", "六点差一刻"), "a quarter before six"],
  ["下午差五分三点", N, L, w("2026-10-06", "14:55", "下午差五分三点"), "five minutes before three"],
  ["11月底", N, L, w("2026-11-30", undefined, "11月底"), "the end of November"],
  ["3月底", N, L, w("2027-03-31", undefined, "3月底"), "next year's March"],
  ["下周末", N, L, w("2026-10-17", undefined, "下周末"), "Saturday next week"],
  ["午夜", N, L, w("2026-10-07", "00:00", "午夜"), "the midnight ending today"],
  ["正午", N, L, w("2026-10-06", "12:00", "正午"), "noon"],
  // Not times: a range, a phone number, "half to".
  ["Call 0800 123 456", N, L, null, "a phone number"],
  ["half to four", N, L, null, "not English"],
  ["five to ten people", N, L, null, "a range"],
  ["a quarter to ten minutes", N, L, null, "followed by a unit"],
];

describe("gate 1b, check 4 fixes", () => {
  test.each(gate.map((c) => [`${c[0]} (now ${c[1]}): ${c[4]}`, c] as const))(
    "%s",
    (_name, [phrase, now, timeZone, expected]) => {
      const got = readWhen(phrase, { now: new Date(now), timeZone });
      expect(got, `phrase: ${JSON.stringify(phrase)}`).toEqual(expected);
    },
  );
});

describe("spoken times leave ranges and vague words alone", () => {
  const o = { now: new Date("2026-10-08T09:00:00+01:00"), timeZone: "Europe/London" };
  test("reads digits as minutes only with the word", () => {
    expect(readWhen("read pages 5 to 10", o)).toBeNull();
    expect(readWhen("chapters 3 past 7", o)).toBeNull();
    expect(readWhen("takes 2 to 3 hours", o)).toBeNull();
    expect(readWhen("five to ten minutes", o)).toBeNull();
    expect(readWhen("5 to 10 people", o)).toBeNull();
    // A range with a day or am/pm is still read.
    expect(readWhen("tomorrow 5 to 10pm", o)).not.toBeNull();
    expect(readWhen("10 minutes past 3pm", o)).toEqual(
      expect.objectContaining({ date: "2026-10-08", time: "15:10" }),
    );
  });
  test("does not read 半夜 as a clock time", () => {
    expect(readWhen("半夜醒了", o)).toBeNull();
  });
});

// The four known limits from step 18. Thursday 8 October 2026, 09:00 in Dublin.
describe("step 18: sentence ends, invalid dates and word edges", () => {
  const o = { now: new Date("2026-10-08T09:00:00+01:00"), timeZone: "Europe/Dublin" };

  test("an ellipsis ends a sentence, like a full stop", () => {
    expect(readWhen("Tomorrow, call Bob… At 9am call Alice", o)).toEqual(
      w("2026-10-09", undefined, "Tomorrow"),
    );
    expect(readWhen("Tomorrow, call Bob... At 9am call Alice", o)).toEqual(
      w("2026-10-09", undefined, "Tomorrow"),
    );
  });

  test("a date that does not exist never falls back to today", () => {
    expect(readWhen("Feb 30 at 9am or 10am", o)).toBeNull();
    expect(readWhen("Feb 31 at 9am or 10am", o)).toBeNull();
    expect(readWhen("30 February at 9am or 10am", o)).toBeNull();
    expect(readWhen("April 31st at 9am or 10am", o)).toBeNull();
    expect(readWhen("Feb 30 at 9am", o)).toBeNull();
    // Real days nearby are still read.
    expect(readWhen("Feb 28 at 9am", o)).toEqual(w("2027-02-28", "09:00", "Feb 28 at 9am"));
    expect(readWhen("April 30 at 10am", o)).toEqual(w("2027-04-30", "10:00", "April 30 at 10am"));
  });

  test("a full stop after a common abbreviation does not end a sentence", () => {
    expect(readWhen("Tomorrow, see Dr. Smith at 9am", o)).toEqual(
      w("2026-10-09", "09:00", "Tomorrow", { matchedTime: "at 9am" }),
    );
    expect(readWhen("Friday, ask Mrs. Jones at 3pm", o)).toEqual(
      w("2026-10-09", "15:00", "Friday", { matchedTime: "at 3pm" }),
    );
    expect(readWhen("Tomorrow, buy fruit, e.g. apples, at 5pm", o)).toEqual(
      w("2026-10-09", "17:00", "Tomorrow", { matchedTime: "at 5pm" }),
    );
    // A real full stop still parts them.
    expect(readWhen("Tomorrow, see Smith. At 9am call Alice", o)).toEqual(
      w("2026-10-09", undefined, "Tomorrow"),
    );
  });

  test("a month name is read only as a whole word", () => {
    expect(readWhen("parseFeb 29", o)).toBeNull();
    expect(readWhen("fix parseFeb 29 bug", o)).toBeNull();
    expect(readWhen("fix parseFeb 30 bug", o)).toBeNull();
    expect(readWhen("Feb 29", o)).toEqual(w("2028-02-29", undefined, "Feb 29"));
    expect(readWhen("fix bug by Feb 29", o)).toEqual(w("2028-02-29", undefined, "Feb 29"));
  });
});

// A time with a colon and no am or pm is the 24-hour clock (21 October 2026). Tuesday
// 6 October 2026, 08:00 in London, unless said otherwise.
describe("a colon time is the 24-hour clock", () => {
  const o = { now: new Date(N), timeZone: L };
  test("8:00, 8:30 and 9:05 in English and inside Chinese words", () => {
    expect(readWhen("call the vet tomorrow 8:00", o)).toEqual(
      w("2026-10-07", "08:00", "tomorrow 8:00"),
    );
    expect(readWhen("tomorrow 8:30", o)).toEqual(w("2026-10-07", "08:30", "tomorrow 8:30"));
    expect(readWhen("Friday 9:05", o)).toEqual(w("2026-10-09", "09:05", "Friday 9:05"));
    expect(readWhen("明天8:00给兽医打电话", o)).toEqual(w("2026-10-07", "08:00", "明天8:00"));
    expect(readWhen("明天8：30开会", o)).toEqual(w("2026-10-07", "08:30", "明天8：30"));
    expect(readWhen("tomorrow 12:00", o)).toEqual(w("2026-10-07", "12:00", "tomorrow 12:00"));
  });
  test("am or pm, or a day part, still decides", () => {
    expect(readWhen("tomorrow 8:00pm", o)).toEqual(w("2026-10-07", "20:00", "tomorrow 8:00pm"));
    expect(readWhen("tomorrow 8:00 pm", o)).toEqual(w("2026-10-07", "20:00", "tomorrow 8:00 pm"));
    expect(readWhen("明天晚上8:00", o)).toEqual(w("2026-10-07", "20:00", "明天晚上8:00"));
    expect(readWhen("明晚8:00", o)).toEqual(w("2026-10-07", "20:00", "明晚8:00"));
    expect(readWhen("明天下午3:30", o)).toEqual(w("2026-10-07", "15:30", "明天下午3:30"));
    expect(readWhen("tonight 8:00", o)).toEqual(w("2026-10-06", "20:00", "tonight 8:00"));
    expect(readWhen("tomorrow 8:00 in the evening", o)).toEqual(
      w("2026-10-07", "20:00", "tomorrow 8:00 in the evening"),
    );
  });
  test("a bare hour with no colon keeps its two readings", () => {
    expect(readWhen("tomorrow at 8", o)).toMatchObject({ ambiguous: true });
    expect(readWhen("明天八点", o)).toMatchObject({ ambiguous: true });
  });
});

// Part C2 (21 October 2026): a fixed date means the same day whenever it is read. Wednesday
// 21 October 2026, 10:00 in London.
describe("a fixed date is marked", () => {
  const o = { now: new Date("2026-10-21T09:00:00Z"), timeZone: "Europe/London" };
  const fixedOf = (text: string) => {
    const r = readWhenPlaced(text, o);
    return r && !("ambiguous" in r) ? (r.fixed ?? "none") : null;
  };
  test("a day and a month, with or without a year, in English, Chinese and numbers", () => {
    for (const t of ["pay 24 Oct", "pay Oct 24", "pay 24th October", "Sat 24 Oct", "24 Oct 8:00"])
      expect(fixedOf(t), t).toBe("day");
    for (const t of ["10月24日交房租", "10月24号", "Feb 29"]) expect(fixedOf(t), t).toBe("day");
    for (const t of ["2026-10-24", "2026/10/24", "24/10/2026", "24 Oct 2026", "2026年10月24日"])
      expect(fixedOf(t), t).toBe("year");
  });
  test("relative words and all-number dates without a year are not", () => {
    // "next week" has two readings, so it reads as no one day at all.
    for (const t of ["tomorrow", "Friday", "the 24th", "end of month", "明天", "下周五"])
      expect(fixedOf(t), t).toBe("none");
    for (const t of ["24号", "明年10月24日", "24/10"]) expect(fixedOf(t), t).toBe("none");
  });
  test("a weekday that disagrees with its date reads as nothing", () => {
    expect(readWhenPlaced("Fri 24 Oct", o)).toBeNull();
    expect(readWhenPlaced("Sat 24 Oct", o)).toMatchObject({ date: "2026-10-24" });
    // In Chinese too, the weekday before or after the date (the review, 22 October 2026).
    expect(readWhenPlaced("交房租 10月24日（周五）", o)).toBeNull();
    expect(readWhenPlaced("周五 10月24日交房租", o)).toBeNull();
    expect(readWhenPlaced("10月24日（周六）交房租", o)).toMatchObject({
      date: "2026-10-24",
      fixed: "day",
    });
  });
  test("a weekday beside an ISO date or 29 February that disagrees reads as nothing (Codex)", () => {
    expect(readWhenPlaced("Fri 2026-10-24", o)).toBeNull();
    expect(readWhenPlaced("Sat 2026-10-24", o)).toMatchObject({ date: "2026-10-24" });
    expect(readWhenPlaced("call vet Fri 29 Feb", o)).toBeNull();
    expect(readWhenPlaced("call vet Tue 29 Feb", o)).toMatchObject({ date: "2028-02-29" });
  });
  test("a year said in words beside a day and a month reads as nothing (random testing)", () => {
    // It was read as this year's day: 24 October 2026 in October 2026, not 2027.
    expect(readWhenPlaced("pay 24 Oct next year", o)).toBeNull();
    // Its weekday went unchecked: 1 January 2027 is a Friday, not a Thursday.
    expect(readWhenPlaced("Thu 1 Jan next year call", o)).toBeNull();
  });
});

// Found by random testing (test/offer.random.test.ts), 22 October 2026. Wednesday 21 October 2026,
// 10:00 in London.
describe("found by random testing", () => {
  const o = { now: new Date("2026-10-21T09:00:00Z"), timeZone: "Europe/London" };
  test("a weekday after a date with a Chinese comma is checked too", () => {
    // 24 October 2026 is a Saturday: these were read as that day.
    expect(readWhenPlaced("call 10月24日，周五", o)).toBeNull();
    expect(readWhenPlaced("call 24 Oct，Fri", o)).toBeNull();
    expect(readWhenPlaced("call 10月24日，周六", o)).toMatchObject({ date: "2026-10-24" });
  });
  test("two Chinese dates are two days", () => {
    // Only the first was found, so the words seemed to name one day.
    expect(readWhenPlaced("10月24日交报告，10月25日开会", o)).toMatchObject({ days: 2 });
  });
  test("a time's place starts at its first letter, not the space before it", () => {
    // " 18:00" left the "at" before it in the line when the time was taken out.
    expect(readWhenPlaced("call 1月1日 Sam at 18:00", o)).toMatchObject({
      matchedTime: "18:00",
      timeAt: { start: 17, end: 22 },
    });
  });
  test("a date before Chinese words keeps its day", () => {
    // "1 Jan" followed by spaces where 星期四 was blanked was read as no day, and 星期四 alone was read
    // (1 January 2027 is a Friday).
    expect(readWhenPlaced("1 Jan星期四", o)).toBeNull();
  });
  test("a day part in English after a time, in mixed words", () => {
    // Read as 08:00: the Chinese reader took 8:00 without "in the evening".
    expect(readWhenPlaced("8:00 in the evening 下周五", o)).toMatchObject({ time: "20:00" });
  });
  test("every Chinese time is found, so 晚上8:00 keeps its 晚上", () => {
    // The second was left to chrono-node, which read 8:00 as 08:00 and left 晚上 in the line.
    expect(readWhenPlaced("call 8:00 晚上8:00 tomorrow", o)).toMatchObject({
      date: "2026-10-22",
      time: "20:00",
      matched: "晚上8:00 tomorrow",
    });
  });
  test("a word after a time is not its time zone", () => {
    // chrono-node took "vet" as Venezuela's time and "eat" as East Africa's: both left the line.
    expect(readWhenPlaced("call at 3pm vet", o)).toMatchObject({ matched: "at 3pm" });
    expect(readWhenPlaced("at 3pm eat lunch tomorrow", o)).toMatchObject({ matchedTime: "at 3pm" });
  });
  test("the 1st January is 1 January, not the 1st of next month", () => {
    expect(readWhenPlaced("pay rent the 1st January", o)).toMatchObject({ date: "2027-01-01" });
  });
});

// 22 October 2026, from the cloud's random testing: "sun" beside a time is Sunday, and a
// two-figure number after a month is its year.
describe("two readings decided", () => {
  const o = { now: new Date("2026-10-22T10:00:00Z"), timeZone: "Europe/London" };
  test("'sun 3pm' is Sunday at 15:00; 'sun' alone stays a word", () => {
    expect(readWhen("call mum sun 3pm", o)).toMatchObject({ date: "2026-10-25", time: "15:00" });
    expect(readWhen("sun", o)).toMatchObject({ date: "2026-10-25" });
    expect(readWhen("sit in the sun", o)).toBeNull();
  });
  test("'12 Jan 26' is 12 January 2026", () => {
    expect(readWhen("read page 12 Jan 26", o)).toMatchObject({ date: "2026-01-12" });
    expect(readWhen("pay 12 Jan 27", o)).toMatchObject({ date: "2027-01-12" });
  });
});

describe("a reminder's own time beats the clock time written beside a date", () => {
  const o = { now: new Date("2026-10-29T10:00:00Z"), timeZone: "Europe/Dublin" };

  test("'Expires Oct 29 7:26 PM GMT+0 remind me at 18:00' is Oct 29 at 18:00 (29 Oct 2026)", () => {
    for (const text of [
      "Codex Full reset Expires Oct 29 7:26 PM GMT+0  remind me at 18:00",
      "Expires Oct 29 7:26 PM, remind me at 18:00",
      "Expires Oct 29 7:26 PM remind me at 6pm",
    ])
      expect(readWhen(text, o), text).toMatchObject({ date: "2026-10-29", time: "18:00" });
  });

  test("without the cue the date's own time stays, and a date alone still takes the later time", () => {
    expect(readWhen("Expires Oct 29 7:26 PM GMT+0", o)).toMatchObject({ time: "19:26" });
    expect(readWhen("Oct 29 remind me at 18:00", o)).toMatchObject({ time: "18:00" });
  });
});

// Grown from the phrasing list (7 November 2026, evening). Saturday 31 October 2026 in Dublin.
describe("grown from the phrasing list", () => {
  const sat = { now: new Date("2026-10-31T12:00:00Z"), timeZone: "Europe/Dublin" };
  test("tomorrow as people text it, and a fortnight", () => {
    for (const t of ["call the vet 2moro at 3pm", "call the vet tmrw 3pm", "call tmr at 3pm"])
      expect([t, readWhen(t, sat)]).toMatchObject([t, { date: "2026-11-01", time: "15:00" }]);
    expect(readWhen("follow up in a fortnight", sat)).toMatchObject({ date: "2026-11-14" });
    expect(readWhen("tomorrow is another day", sat)).toMatchObject({ date: "2026-11-01" });
  });
  test("Weds, Tues and Thurs on their own, but a weekday beside a date is still checked", () => {
    expect(readWhen("send the draft Weds", sat)).toMatchObject({ date: "2026-11-04" });
    expect(readWhen("send the draft Thurs", sat)).toMatchObject({ date: "2026-11-05" });
    expect(readWhen("send the draft Tues", sat)).toMatchObject({ date: "2026-11-03" });
    expect(readWhenPlaced("call vet Tue 29 Feb", sat)).toMatchObject({ date: "2028-02-29" });
    expect(readWhenPlaced("call vet Thurs 29 Feb", sat)).toBeNull();
    // "Sat", "sun", "mon" and "wed" stay words beside others, as before.
    expect(readWhen("sit in the sun", sat)).toBeNull();
  });
  test("中午 with no hour is a part of the day, as decided at gate 1b (zh-011): the day alone", () => {
    expect(readWhen("明天中午给兽医打电话", sat)).toEqual({ date: "2026-11-01", matched: "明天" });
    for (const t of ["做中午饭", "中午前交报告", "中午的会议", "中午以后开会", "中午休息"])
      expect([t, readWhen(t, sat)]).toEqual([t, null]);
  });
  test("a short day name with a word that moves it is read whole, as before (Claude review)", () => {
    expect(readWhen("send the draft Tues next week", sat)).toMatchObject({
      date: "2026-11-03",
      matched: "Tues next week",
    });
    expect(readWhen("call Bob next Thurs", sat)).toMatchObject({ matched: "next Thurs" });
    expect(readWhen("call Bob this Tues", sat)).toBeNull();
    expect(readWhen("Thurs Oct 29", sat)).toBeNull();
    expect(readWhen("call tmw at 9am", sat)).toMatchObject({ date: "2026-11-01", time: "09:00" });
    expect(readWhen("call 2morrow", sat)).toMatchObject({ date: "2026-11-01" });
    expect(readWhen("send it Thur", sat)).toMatchObject({ date: "2026-11-05" });
  });
});
