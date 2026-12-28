// A task's day, offered from its words (docs/task-reminder-offer-plan.md, part A).
import { describe, expect, it } from "vitest";
import { offerFor } from "./offer.ts";

const zone = "Europe/London";
// Monday 19 October 2026, 10:00 in London.
const NOW = Date.UTC(2026, 9, 19, 9, 0);
const offer = (line: string, o: Partial<Parameters<typeof offerFor>[0]> = {}) =>
  offerFor({ line, typedAt: NOW, now: NOW, zone, ...o });

describe("a task line offered its day", () => {
  it("turns the words into a leading time and a day link, keeping every other word", () => {
    expect(offer("- [ ] call the vet tomorrow 3pm")).toEqual({
      day: "2026-10-20",
      time: "15:00",
      line: "- [ ] 15:00 call the vet [[Daily/2026-10-20]]",
      says: "Remind Tue 20 Oct, 15:00",
    });
    expect(offer("- [ ] call the vet tomorrow at 3pm about the cat")?.line).toBe(
      "- [ ] 15:00 call the vet about the cat [[Daily/2026-10-20]]",
    );
    expect(offer("- [ ] send the draft on Friday")).toMatchObject({
      line: "- [ ] send the draft [[Daily/2026-10-23]]",
      says: "Due Fri 23 Oct",
    });
    expect(offer("- [ ] remind me Thursday at 9am to call the supplier")?.line).toBe(
      "- [ ] 09:00 remind me to call the supplier [[Daily/2026-10-22]]",
    );
  });

  it("keeps a time at the start with a space after its colon, as written (19 December 2026)", () => {
    expect(offer("- [ ] 15: 25 call Anna tomorrow")).toMatchObject({
      day: "2026-10-20",
      time: "15:25",
      line: "- [ ] 15: 25 call Anna [[Daily/2026-10-20]]",
    });
    expect(offer("- [ ] 15: 25 tomorrow")).toBeNull();
  });

  it("reads a holiday's name as no day of its own (19 November 2026: no chip came)", () => {
    expect(offer("- [ ] order the new laptop on 27 Nov. - Black Friday voucher")).toMatchObject({
      day: "2026-11-27",
      line: "- [ ] order the new laptop. - Black Friday voucher [[Daily/2026-11-27]]",
    });
    expect(offer("- [ ] list the Black Friday deals")).toBeNull();
    expect(offer("- [ ] book the trip for Easter Monday")).toBeNull();
    // A plain Friday is still read.
    expect(offer("- [ ] send the draft on Friday")?.day).toBe("2026-10-23");
  });

  it("reads the words after an address that Chinese punctuation ends", () => {
    expect(offer("- [ ] 看 https://example.com/a，明天下午三点给兽医打电话")?.time).toBe("15:00");
    // What is in the address is still its own.
    expect(offer("- [ ] see https://example.com/tomorrow，好")).toBeNull();
    expect(offer("- [ ] see <https://example.com/a，明天>")).toBeNull();
  });

  it("reads Chinese, and adds no spaces where none were", () => {
    expect(offer("- [ ] 明天下午三点给兽医打电话")).toMatchObject({
      line: "- [ ] 15:00 给兽医打电话 [[Daily/2026-10-20]]",
      says: "Remind Tue 20 Oct, 15:00",
    });
    expect(offer("- [ ] 给兽医打电话，下周五上午十点")?.line).toBe(
      "- [ ] 10:00 给兽医打电话 [[Daily/2026-10-30]]",
    );
  });

  it("keeps a ! and a block anchor, and a bracket, in their places", () => {
    expect(offer("- [ ] !call the bank tomorrow 2pm ^bank")?.line).toBe(
      "- [ ] !14:00 call the bank [[Daily/2026-10-20]] ^bank",
    );
    expect(offer("- [ ] call mum tomorrow 6pm (@2026-10-20 09:00)")?.line).toBe(
      "- [ ] 18:00 call mum [[Daily/2026-10-20]] (@2026-10-20 09:00)",
    );
  });

  it("with a time already at the start: the same one needs only the day, another is not guessed", () => {
    expect(offer("- [ ] 15:00 vet tomorrow at 3pm")?.line).toBe(
      "- [ ] 15:00 vet [[Daily/2026-10-20]]",
    );
    expect(offer("- [ ] 09:00 vet tomorrow at 3pm")).toBeNull();
    expect(offer("- [ ] 09:00 vet tomorrow")?.line).toBe("- [ ] 09:00 vet [[Daily/2026-10-20]]");
  });

  it("reads 'tomorrow' against when the line was typed, not now", () => {
    const typed = NOW - 24 * 3600_000; // typed on Sunday
    expect(offer("- [ ] call the vet tomorrow 3pm", { typedAt: typed })?.day).toBe("2026-10-19");
  });

  it("reads a colon time on the 24-hour clock: tomorrow 8:00 is 08:00 (21 October 2026)", () => {
    expect(offer("- [ ] call the vet tomorrow 8:00")).toMatchObject({
      time: "08:00",
      line: "- [ ] 08:00 call the vet [[Daily/2026-10-20]]",
      says: "Remind Tue 20 Oct, 08:00",
    });
    expect(offer("- [ ] call the vet tomorrow 8:30")?.time).toBe("08:30");
    expect(offer("- [ ] call the vet Friday 9:05")?.time).toBe("09:05");
    expect(offer("- [ ] 明天8:00给兽医打电话")?.line).toBe(
      "- [ ] 08:00 给兽医打电话 [[Daily/2026-10-20]]",
    );
    expect(offer("- [ ] call the vet tomorrow 8:00pm")?.time).toBe("20:00");
    expect(offer("- [ ] 明天晚上8:00给兽医打电话")?.time).toBe("20:00");
    expect(offer("- [ ] call the vet tomorrow at 8")).toBeNull();
  });

  it("offers nothing that is not one clear day to come", () => {
    for (const line of [
      "- [x] call the vet tomorrow 3pm", // ticked
      "- call the vet tomorrow 3pm", // not a task
      "- [ ] call the vet at 8am", // a bare time already passed today (part C5)
      "- [ ] call the vet Friday or Saturday", // a choice
      "- [ ] 三点或四点给兽医打电话",
      "- [ ] move Friday's call to Saturday", // two days
      "- [ ] call the vet yesterday", // passed
      "- [ ] call the vet today at 8am", // passed
      "- [ ] ask [[Bob|tomorrow]] about it", // inside a link
      "- [ ] see [next week](https://example.com) notes",
      "- [ ] run `tomorrow` in the shell",
      "- [ ] nothing to see here",
    ])
      expect(offer(line), line).toBeNull();
    expect(offer("- [ ] vet tomorrow", { hasDayLink: true })).toBeNull();
  });

  it("in a daily note, only a later day", () => {
    expect(offer("- [ ] vet tomorrow 3pm", { noteDay: "2026-10-19" })?.day).toBe("2026-10-20");
    expect(offer("- [ ] vet today 3pm", { noteDay: "2026-10-19" })).toBeNull();
    expect(offer("- [ ] vet tomorrow", { noteDay: "2026-10-21" })).toBeNull();
  });

  it("takes out exactly the words read, with two 3pms in a line", () => {
    expect(offer("- [ ] book 3pm slot tomorrow at 3pm")?.line).toBe(
      "- [ ] 15:00 book 3pm slot [[Daily/2026-10-20]]",
    );
  });

  it("reads a reminder before the event: the moment beside 'remind me' or 提醒我 (part B)", () => {
    expect(offer("- [ ] vet Wed 3pm, remind me Tue 9am")).toMatchObject({
      day: "2026-10-21",
      time: "15:00",
      line: "- [ ] 15:00 vet [[Daily/2026-10-21]] (@2026-10-20 09:00)",
      says: "Reminder Tue 20 Oct, 09:00 · due Wed 21 Oct, 15:00",
    });
    expect(offer("- [ ] 周三下午三点看兽医，周二早上九点提醒我")?.line).toBe(
      "- [ ] 15:00 看兽医 [[Daily/2026-10-21]] (@2026-10-20 09:00)",
    );
    // The notice after the event: nothing.
    expect(offer("- [ ] vet Tue 3pm, remind me Wed 9am")).toBeNull();
    // One date after "remind": an ordinary offer, every word kept.
    expect(offer("- [ ] remind Sam about Friday's party")?.line).toBe(
      "- [ ] remind Sam about party [[Daily/2026-10-23]]",
    );
  });

  it("refuses when a bracket the line has would end at or after the new time", () => {
    expect(offer("- [ ] call vet tomorrow 3pm (@2026-10-20 18:00)")).toBeNull();
  });

  it("links a day inside brackets that say more where it stands, tearing nothing out (23 December 2026)", () => {
    const day = "[[Daily/2026-10-24]]";
    for (const [words, want] of [
      ["dentist (check on Oct 24)", `dentist (check on ${day})`],
      ["dentist (after 3pm on Oct 24)", `dentist (after 3pm on ${day})`],
      ["dentist (Sat 24 Oct at 14:30, bring card)", `dentist (${day} at 14:30, bring card)`],
      ["report (due Saturday)", `report (due ${day})`],
      ["15:00 vet (check Oct 24) ^ab12", `15:00 vet (check ${day}) ^ab12`],
      ["看牙医（10月24日看看）", `看牙医（${day}看看）`],
      ["看牙医(10月24日下午三点看看)", `看牙医(${day}下午三点看看)`],
      ["改【10月24日前看看】", `改【${day}前看看】`],
      // The time alone in the brackets stays there too.
      ["vet Oct 24 (after 3pm)", `vet (after 3pm) ${day}`],
      // A reminder's words still go, and the brackets close up.
      [
        "vet (check on Oct 24, remind me one day before)",
        `vet (check on ${day}) (@2026-10-23 09:00)`,
      ],
      ["vet (remind me one day before, check Oct 24)", `vet (check ${day}) (@2026-10-23 09:00)`],
      // Only those brackets close up: code, a face and a link's label keep their spaces.
      [
        "run `f( x )` :( , vet (check Oct 24, remind me one day before)",
        `run \`f( x )\` :( , vet (check ${day}) (@2026-10-23 09:00)`,
      ],
      // Marks between the time and the day stay between them (review, 23 December 2026).
      ["dentist (bring card, 3pm, Oct 24)", `dentist (bring card, 3pm, ${day})`],
      ["dentist (check 3pm, on Oct 24)", `dentist (check 3pm, on ${day})`],
      ["dentist (Oct 24, 3pm, bring card)", `dentist (${day}, 3pm, bring card)`],
      // A time at the start: the one in the brackets stays too.
      ["15:00 dentist (after 3pm on Oct 24)", `15:00 dentist (after 3pm on ${day})`],
      // What the brackets also say may be a link, code, an emoji or an address.
      ["dentist ([[Ann]] Oct 24)", `dentist ([[Ann]] ${day})`],
      ["dentist (`x` Oct 24)", `dentist (\`x\` ${day})`],
      ["dentist (🎂 Oct 24)", `dentist (🎂 ${day})`],
      ["dentist (check Oct 24 https://a.com)", `dentist (check ${day} https://a.com)`],
      ["dentist (check Oct 24 https://a.com), go", `dentist (check ${day} https://a.com), go`],
      ["看牙医（10月24日 https://a.com）好", `看牙医（${day} https://a.com）好`],
      // A reminder's words beside the date are cut once, never what follows them.
      ["dentist Oct 24提前一天提醒我 🎂 🎂", `dentist 🎂 🎂 ${day} (@2026-10-23 09:00)`],
      [
        "dentist Oct 24   remind me 1 day before, pay Bob",
        `dentist, pay Bob ${day} (@2026-10-23 09:00)`,
      ],
      ["dentist Oct 24  提前一天提醒我 🎂 abc", `dentist 🎂 abc ${day} (@2026-10-23 09:00)`],
      // A time after them goes to the line's start, and is not left where it was too.
      ["vet Oct 24 remind me one day before 3pm", `15:00 vet ${day} (@2026-10-23 15:00)`],
      ["看兽医10月24日提前一天提醒我下午三点", `15:00 看兽医 ${day} (@2026-10-23 15:00)`],
      [
        "vet (check Oct 24 remind me one day before 3pm)",
        `15:00 vet (check ${day}) (@2026-10-23 15:00)`,
      ],
      [
        "dentist (check Oct 24, remind me one day before, bring card)",
        `dentist (check ${day}, bring card) (@2026-10-23 09:00)`,
      ],
      ["dentist (Oct 24 https://a.com/x_(y))", `dentist (${day} https://a.com/x_(y))`],
      // The ask goes from outside the brackets, and stays before a link inside them.
      ["dentist (check Oct 24) 3pm remind me", `15:00 dentist (check ${day})`],
      ["vet (remind me Oct 24 3pm)", `vet (remind me ${day} 3pm)`],
    ] as const)
      expect(offer(`- [ ] ${words}`)?.line, words).toBe(`- [ ] ${want}`);
    expect(offer("- [ ] dentist (bring card, 3pm, Oct 24)")?.time).toBe("15:00");
    expect(offer("- [ ] dentist (after 3pm on Oct 24)")?.time).toBe("15:00");
    // Nothing but the day: as before. Read across a bracket: nothing.
    expect(offer("- [ ] call (by Friday)")).toBeNull();
    expect(offer("- [ ] ring Bob (due Friday) tomorrow")).toBeNull();
    expect(offer("- [ ] tidy (ask Ann) Oct 24")?.line).toBe(`- [ ] tidy (ask Ann) ${day}`);
    expect(offer("- [ ] dentist (Oct 24 remind me 1 day before) pay")).toBeNull();
  });

  it("keeps every word round a reminder's words, whatever stands between (23 December 2026)", () => {
    const kept: string[] = [];
    for (const date of ["Oct 24", "on Oct 24", "10月24日"])
      for (const sep of ["", " ", "   ", ", ", " ， ", "; "])
        for (const ask of ["remind me 1 day before", "提前一天提醒我"])
          for (const tail of ["", " 3pm", "   3pm", "下午三点"])
            for (const end of ["", " 🎂 abc", ", pay Bob", "，付钱", "  🎂 🎂", " ^ab-c1"])
              for (const [open, shut] of [
                ["", ""],
                ["(ask Ann ", ")"],
                ["（问安 ", "）"],
              ] as const) {
                const line = `- [ ] vet ${open}${date}${sep}${ask}${tail}${shut}${end}`;
                const offered = offer(line);
                const got = offered?.line;
                if (got === undefined) continue;
                kept.push(line);
                const rest = got
                  .replace(/ ?\(@[^)]*\)/, "")
                  .replace(/(?:\bon )?\[\[Daily\/[^\]]*\]\]/, "")
                  .replace("- [ ] 15:00 ", "- [ ] ");
                const bare = (t: string) => t.replace(/[\s,，;；]/g, "");
                // The date may keep its "on" where it is linked in its place.
                expect(bare(rest), line).toBe(
                  // A time beside the date in brackets stays there, read as the task's.
                  bare(`- [ ] vet ${open}${got.includes("] 15:00 ") ? "" : tail}${shut}${end}`),
                );
                if (tail) expect(offered?.time, line).toBe("15:00");
              }
    expect(kept.length).toBeGreaterThan(300);
  });

  it("from review: tags, markup left open, no words left, a leading time passed, two brackets", () => {
    expect(offer("- [ ] plan #tomorrow call")).toBeNull();
    expect(offer("- [ ] call **tomorrow 3pm**")).toBeNull();
    expect(offer("- [ ] call (tomorrow 3pm)")).toBeNull();
    expect(offer("- [ ] tomorrow")).toBeNull();
    expect(offer("- [ ] tomorrow: call vet")?.line).toBe("- [ ] call vet [[Daily/2026-10-20]]");
    // 09:00 at the start, the words saying today, at 10:00: passed.
    expect(offer("- [ ] 09:00 vet today")).toBeNull();
    expect(offer("- [ ] vet Wed 3pm, remind me Tue 9am (@2026-10-20 08:00)")).toBeNull();
    expect(offer("- [ ] remind me Tue 9am about vet Wed 3pm")?.line).toBe(
      "- [ ] 15:00 vet [[Daily/2026-10-21]] (@2026-10-20 09:00)",
    );
  });

  // Part C (21 October 2026). Monday 19 October 2026, 10:00 in London.
  it("offers a time with no day today, in an ordinary note, while still to come (C5)", () => {
    expect(offer("- [ ] call the vet at 3pm")).toEqual({
      day: "2026-10-19",
      time: "15:00",
      line: "- [ ] 15:00 call the vet [[Daily/2026-10-19]]",
      says: "Remind today, 15:00",
    });
    expect(offer("- [ ] 下午三点给兽医打电话")?.says).toBe("Remind today, 15:00");
    expect(offer("- [ ] call the vet 18:00")?.says).toBe("Remind today, 18:00");
    // Passed, a bare hour, in a daily note, typed another day, not typed: nothing.
    expect(offer("- [ ] call the vet at 9:30")).toBeNull();
    expect(offer("- [ ] call the vet at 8")).toBeNull();
    expect(offer("- [ ] call the vet at 3pm", { noteDay: "2026-10-19" })).toBeNull();
    expect(offer("- [ ] call the vet at 3pm", { typedAt: NOW - 86_400_000 })).toBeNull();
    expect(offer("- [ ] call the vet at 3pm", { typed: false })).toBeNull();
    expect(offer("- [ ] call the vet at 3pm", { hasDayLink: true })).toBeNull();
    // Just before midnight, a time after it is tomorrow: not offered as today.
    const late = Date.UTC(2026, 9, 19, 22, 58); // 23:58 in London
    expect(offer("- [ ] call the vet at 0:30", { typedAt: late, now: late })).toBeNull();
    expect(offer("- [ ] call the vet at 23:59", { typedAt: late, now: late })?.says).toBe(
      "Remind today, 23:59",
    );
  });

  it("offers a fixed date on a line not typed, read from when it was written (C2)", () => {
    const old = { typed: false, typedAt: 0, writtenAt: NOW };
    expect(offer("- [ ] pay the rent 24 Oct 8:00", old)).toMatchObject({
      day: "2026-10-24",
      time: "08:00",
      line: "- [ ] 08:00 pay the rent [[Daily/2026-10-24]]",
    });
    expect(offer("- [ ] 10月24日交房租", old)?.day).toBe("2026-10-24");
    expect(offer("- [ ] pay the rent 2026-10-24", old)?.day).toBe("2026-10-24");
    expect(offer("- [ ] pay the rent Sat 24 Oct", old)?.day).toBe("2026-10-24");
    // With its year, a line of unknown age is offered; without one, it is not.
    expect(offer("- [ ] pay the rent 24 Oct 2026", { typed: false })?.day).toBe("2026-10-24");
    expect(offer("- [ ] pay the rent 24 Oct", { typed: false })).toBeNull();
    // Relative words, all-number dates, 24号 and a weekday that disagrees: never on such a line.
    for (const line of [
      "- [ ] call the vet tomorrow 3pm",
      "- [ ] send it Friday",
      "- [ ] 明天下午三点给兽医打电话",
      "- [ ] pay the rent 24/10",
      "- [ ] 24号交房租",
      "- [ ] pay the rent Fri 24 Oct", // the 24th is a Saturday
    ])
      expect(offer(line, old), line).toBeNull();
    // Words moving the date by years, and a yearless notice of unknown age (Codex).
    expect(offer("- [ ] call vet 24 Oct 2 years ago", old)).toBeNull();
    expect(offer("- [ ] call vet 24 Oct next year", old)).toBeNull();
    expect(
      offer("- [ ] vet 24 Oct 2027 3pm, remind me 23 Oct 9am", { typed: false, typedAt: 0 }),
    ).toBeNull();
    // Written a year ago, "24 Oct" meant 24 October 2025: passed.
    const lastYear = Date.UTC(2025, 9, 1, 9, 0);
    expect(offer("- [ ] pay the rent 24 Oct", { ...old, writtenAt: lastYear })).toBeNull();
    // Written on 20 December, "5 Jan" meant the January after.
    const december = Date.UTC(2026, 11, 20, 9, 0);
    const jan = offerFor({
      line: "- [ ] renew it 5 Jan",
      typed: false,
      typedAt: 0,
      writtenAt: december,
      now: Date.UTC(2026, 11, 28, 9, 0),
      zone,
    });
    expect(jan?.day).toBe("2027-01-05");
    // In an old daily note, read from its day: on or before it, a reference; after it, offered.
    expect(offer("- [ ] pay the rent 24 Oct", { typed: false, noteDay: "2025-10-20" })).toBeNull();
    expect(offer("- [ ] pay the rent 24 Oct", { typed: false, noteDay: "2026-10-19" })?.day).toBe(
      "2026-10-24",
    );
  });

  // Found by random testing (test/offer.random.test.ts), 22 October 2026.
  it("found by random testing: no word lost, doubled or moved, and no wrong day", () => {
    // The start trimmed between two cuts moved the second: "t call Sam".
    expect(offer("- [ ] 15:00 tomorrow call Sam at 3pm")?.line).toBe(
      "- [ ] 15:00 call Sam [[Daily/2026-10-20]]",
    );
    // A time at the start stays as written, not made 09:00.
    expect(offer("- [ ] 9:00 vet 24 Oct")?.line).toBe("- [ ] 9:00 vet [[Daily/2026-10-24]]");
    // An anchor alone is no words: it was put before the day link.
    expect(offer("- [ ] tomorrow ^task1")).toBeNull();
    // A link between a date and a time: read as 3pm today, with "Jan" taken out.
    expect(offer("- [ ] 1 Jan [[Project plan]] 3pm call")?.line).toBe(
      "- [ ] 15:00 [[Project plan]] call [[Daily/2027-01-01]]",
    );
    // A comma inside a date ended the words before 提醒我: "2024 Tue 3pm" was the notice.
    expect(offer("- [ ] January 1st, 2024 Tue 3pm提醒我call")).toBeNull();
    // "vet" was taken as a time zone.
    expect(offer("- [ ] call at 3pm vet")?.line).toBe("- [ ] 15:00 call vet [[Daily/2026-10-19]]");
    // "the 1st" was read as 1 November.
    expect(offer("- [ ] pay rent the 1st January")?.day).toBe("2027-01-01");
    // 08:00, with "in the evening" left in the line.
    expect(offer("- [ ] call 8:00 in the evening 下周五")?.time).toBe("20:00");
    // 晚上8:00 read as 08:00, with 晚上 left in the line.
    expect(offer("- [ ] call 8:00 晚上8:00 tomorrow")?.line).toBe(
      "- [ ] 20:00 call 8:00 [[Daily/2026-10-20]]",
    );
    // Two Chinese dates: the first was offered.
    expect(offer("- [ ] 10月24日交报告，10月25日开会")).toBeNull();
    // On a line not typed, a weekday after a Chinese comma that disagrees (the 24th is a Saturday).
    expect(
      offer("- [ ] call 10月24日，周五", { typed: false, typedAt: 0, writtenAt: NOW }),
    ).toBeNull();
  });

  it("reads any line as of now when asked by hand (C3)", () => {
    const asked = { typed: false, typedAt: 0, asked: true };
    expect(offer("- [ ] call the vet tomorrow 8:00", asked)?.says).toBe("Remind Tue 20 Oct, 08:00");
    expect(offer("- [ ] call the vet at 3pm", asked)?.says).toBe("Remind today, 15:00");
    expect(offer("- [ ] call the vet at 3pm", { ...asked, noteDay: "2026-10-19" })).toBeNull();
    expect(offer("- [ ] nothing to see here", asked)).toBeNull();
  });
});

describe("a reminder before, in words, on a task already dated or as a length (part D)", () => {
  it("reads 'remind me' with a moment on a task in a daily note on its own day (3 November 2026)", () => {
    expect(
      offer("- [ ] Video meeting at 3:00pm remind me at 2:00pm", { noteDay: "2026-10-19" }),
    ).toEqual({
      day: "2026-10-19",
      time: "15:00",
      line: "- [ ] Video meeting at 3:00pm (@2026-10-19 14:00)",
      says: "Reminder Mon 19 Oct, 14:00 · due Mon 19 Oct, 15:00",
      // Typed, and certain: set by itself, from the ask's place (A3).
      own: { start: 30, end: 39 },
    });
    expect(
      offer("- [ ] 15:00 Video meeting, remind me Tue 9am", { noteDay: "2026-10-21" })?.line,
    ).toBe("- [ ] 15:00 Video meeting (@2026-10-20 09:00)");
    expect(offer("- [ ] 下午三点开会，上午十点提醒我", { noteDay: "2026-10-21" })?.line).toBe(
      "- [ ] 下午三点开会 (@2026-10-21 10:00)",
    );
  });

  it("reads a length before the event: days at its time of day, hours on the clock", () => {
    expect(
      offer("- [ ] Video Meeting with Dr xxx at 3:00pm remind me one day before", {
        noteDay: "2026-10-21",
      }),
    ).toMatchObject({
      line: "- [ ] Video Meeting with Dr xxx at 3:00pm (@2026-10-20 15:00)",
      says: "Reminder Tue 20 Oct, 15:00 · due Wed 21 Oct, 15:00",
    });
    expect(
      offer("- [ ] 15:00 Video meeting remind me 2 hours before", { noteDay: "2026-10-21" })?.line,
    ).toBe("- [ ] 15:00 Video meeting (@2026-10-21 13:00)");
    expect(
      offer("- [ ] dentist at 3pm remind me half an hour earlier", { noteDay: "2026-10-21" })?.line,
    ).toBe("- [ ] dentist at 3pm (@2026-10-21 14:30)");
    expect(
      offer("- [ ] dentist at 3pm remind me the day before at 6pm", { noteDay: "2026-10-21" })
        ?.line,
    ).toBe("- [ ] dentist at 3pm (@2026-10-20 18:00)");
    // "Early" as "earlier": never read as a day of its own (the phrasing list, 7 November 2026).
    expect(
      offer("- [ ] dentist at 3pm remind me a day early", { noteDay: "2026-10-21" })?.line,
    ).toBe("- [ ] dentist at 3pm (@2026-10-20 15:00)");
    expect(
      offer("- [ ] dentist at 3pm remind me the night before", { noteDay: "2026-10-21" })?.line,
    ).toBe("- [ ] dentist at 3pm (@2026-10-20 20:00)");
    expect(offer("- [ ] dentist remind me a week before", { noteDay: "2026-10-28" })?.line).toBe(
      "- [ ] dentist (@2026-10-21 09:00)",
    );
    expect(offer("- [ ] 下午三点开会，提前一天提醒我", { noteDay: "2026-10-21" })?.line).toBe(
      "- [ ] 下午三点开会 (@2026-10-20 15:00)",
    );
    expect(offer("- [ ] 下午三点开会，前一天提醒我", { noteDay: "2026-10-21" })?.line).toBe(
      "- [ ] 下午三点开会 (@2026-10-20 15:00)",
    );
  });

  it("with a day still to write, part A writes the day and the length's bracket together", () => {
    expect(offer("- [ ] Video meeting Fri 3:00pm remind me one day before")).toMatchObject({
      line: "- [ ] 15:00 Video meeting [[Daily/2026-10-23]] (@2026-10-22 15:00)",
      says: "Reminder Thu 22 Oct, 15:00 · due Fri 23 Oct, 15:00",
    });
    expect(offer("- [ ] 周五下午三点开会 提前两个小时提醒")?.line).toBe(
      "- [ ] 15:00 开会 [[Daily/2026-10-23]] (@2026-10-23 13:00)",
    );
  });

  it("on a line with a day link, the day the editor resolved", () => {
    expect(
      offer("- [ ] dentist at 3pm [[Dentist day]] remind me the day before", {
        hasDayLink: true,
        linkedDay: "2026-10-22",
      })?.line,
    ).toBe("- [ ] dentist at 3pm [[Dentist day]] (@2026-10-21 15:00)");
    expect(
      offer("- [ ] dentist at 3pm [[Dentist day]] remind me the day before", { hasDayLink: true }),
    ).toBeNull();
  });

  it("offers nothing past, unclear or already set", () => {
    const day = { noteDay: "2026-10-21" };
    // In today's note, one day before is already past.
    expect(
      offer("- [ ] meeting at 3pm remind me one day before", { noteDay: "2026-10-19" }),
    ).toBeNull();
    expect(offer("- [ ] meeting at 3pm remind me at 4pm", day)).toBeNull();
    expect(offer("- [ ] meeting at 3pm remind me 2 days before the deadline", day)).toBeNull();
    expect(offer("- [ ] finish the essay remind me before 3pm", day)).toBeNull();
    expect(offer("- [ ] dentist remind me 2 hours before", day)).toBeNull();
    expect(
      offer("- [ ] meeting at 3pm remind me one day before (@2026-10-20 09:00)", day),
    ).toBeNull();
    expect(offer("- [ ] meeting at 3pm or 4pm remind me one day before", day)).toBeNull();
    expect(offer("- [x] meeting at 3pm remind me one day before", day)).toBeNull();
    // A line not typed is asked about only by hand.
    expect(
      offer("- [ ] meeting at 3pm remind me one day before", { ...day, typed: false }),
    ).toBeNull();
    expect(
      offer("- [ ] meeting at 3pm remind me one day before", { ...day, typed: false, asked: true })
        ?.line,
    ).toBe("- [ ] meeting at 3pm (@2026-10-20 15:00)");
  });

  it("leaves alone a reminder for someone else, words after it, two of them and open marks (review)", () => {
    const day = { noteDay: "2026-10-21" };
    expect(offer("- [ ] 15:00 meeting, remind Sam at 2pm to bring slides", day)).toBeNull();
    expect(offer("- [ ] 下午三点开会 提前三天提醒小王交报告", day)).toBeNull();
    expect(offer("- [ ] meeting at 3pm, remind me at 1pm about it", day)).toBeNull();
    expect(offer("- [ ] meeting at 3pm (remind me 1 hour before)", day)).toBeNull();
    expect(offer("- [ ] **meeting at 3pm remind me 1 hour before**", day)).toBeNull();
    expect(offer("- [ ] meeting at 3pm remind me at 1pm remind me at 2pm", day)).toBeNull();
    expect(offer("- [ ] meeting at 3pm remind me 1 hour before, remind me at 2pm", day)).toBeNull();
    expect(offer("- [ ] meeting at 3pm and 5pm remind me 1 hour before", day)).toBeNull();
    // "remind" with its moment straight after it is the writer's own.
    expect(offer("- [ ] meeting at 3pm, remind at 2pm", day)?.line).toBe(
      "- [ ] meeting at 3pm (@2026-10-21 14:00)",
    );
    expect(offer("- [ ] meeting at 3pm remind me 1 hour before ^m1", day)?.line).toBe(
      "- [ ] meeting at 3pm (@2026-10-21 14:00) ^m1",
    );
  });

  it("keeps the task's words, code, embeds and brackets, and checks the notice's own clock (Codex)", () => {
    expect(
      offer("- [ ] 15:00 开会 周四上午十点提醒我", { hasDayLink: true, linkedDay: "2026-10-23" })
        ?.line,
    ).toBe("- [ ] 15:00 开会 (@2026-10-22 10:00)");
    expect(offer("- [ ] Review Friday 3pm `remind me one day before`")?.line).toBe(
      "- [ ] 15:00 Review `remind me one day before` [[Daily/2026-10-23]]",
    );
    expect(
      offer("- [ ] 15:00 meeting (@2026-10-20 14:00) remind me one day before", {
        noteDay: "2026-10-21",
      }),
    ).toBeNull();
    expect(
      offer("- [ ] 03:00 maintenance remind me at 1:30am", { noteDay: "2027-03-28" }),
    ).toBeNull();
    expect(
      offer("- [ ] 01:45 shift remind me one day before", {
        noteDay: "2027-04-05",
        zone: "Australia/Lord_Howe",
      }),
    ).toBeNull();
    // Codex's recheck: a task word between the day and the time stays, so nothing is offered; an
    // unfinished bracket in code is no bracket.
    expect(
      offer("- [ ] 15:00 周四开会上午十点提醒我", { hasDayLink: true, linkedDay: "2026-10-23" }),
    ).toBeNull();
    expect(
      offer("- [ ] 15:00 Review `(@2026-10-01` remind me one day before", { noteDay: "2026-10-23" })
        ?.line,
    ).toBe("- [ ] 15:00 Review `(@2026-10-01` (@2026-10-22 15:00)");
  });

  it("refuses a notice in the hour the clocks repeat (London, 25 October 2026)", () => {
    expect(
      offer("- [ ] 02:30 night shift remind me 1 hour before", { noteDay: "2026-10-25" }),
    ).toBeNull();
    expect(
      offer("- [ ] 01:30 night shift remind me one day before", { noteDay: "2026-10-26" }),
    ).toBeNull();
    expect(offer("- [ ] 15:00 tea remind me one day before", { noteDay: "2026-10-26" })?.line).toBe(
      "- [ ] 15:00 tea (@2026-10-25 15:00)",
    );
  });
});

describe("yearly task offers", () => {
  const now = Date.parse("2026-11-05T12:00:00Z");
  const yearly = (words: string) =>
    offer(`- [ ] ${words}`, { now, typedAt: now, newId: "k7q2xd", repeating: true });

  it("offers the user's insurance renewal on Sunday 13 December, keeping only the task's words", () => {
    expect(yearly("Home Insurance Renewal Dec 13 every year")).toMatchObject({
      day: "2026-12-13",
      line: "- [ ] Home Insurance Renewal [[Daily/2026-12-13]] 🔁 every year on 13 Dec · k7q2xd · 2026-12-13",
      says: "Repeat every year on 13 Dec · from Sun 13 Dec",
      repeat: { rule: { kind: "year-day", month: 12, day: 13 } },
    });
    // A reminder asked for before it is the notice before each occurrence, in the suffix (A4).
    expect(
      yearly("Home Insurance Renewal Dec 13 every year remind me 20 days before"),
    ).toMatchObject({
      day: "2026-12-13",
      line: "- [ ] Home Insurance Renewal [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 20 days before · k7q2xd · 2026-12-13",
      says: "Repeat every year on 13 Dec, 20 days before · from Sun 13 Dec",
    });
    expect(yearly("Home Insurance Renewal Dec 13 every year (@2026-11-23 09:00)")).toMatchObject({
      day: "2026-12-13",
      line: "- [ ] Home Insurance Renewal every year [[Daily/2026-12-13]] (@2026-11-23 09:00)",
      says: "Due Sun 13 Dec",
      once: "A task with an earlier notice cannot repeat yet.",
    });
  });

  it("starts a passed month and day next year and keeps Chinese suffix words", () => {
    expect(yearly("renew every Mar 1")).toMatchObject({
      day: "2027-03-01",
      repeat: { rule: { kind: "year-day", month: 3, day: 1 } },
    });
    expect(yearly("每年的12月13号续保")?.line).toBe(
      "- [ ] 续保 [[Daily/2026-12-13]] 🔁 每年12月13日 · k7q2xd · 2026-12-13",
    );
    expect(yearly("renew every year on Dec 13 at 9am")?.line).toBe(
      "- [ ] 09:00 renew [[Daily/2026-12-13]] 🔁 every year on 13 Dec · k7q2xd · 2026-12-13",
    );
  });
});
