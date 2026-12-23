// A reminder is never set by itself when that would drop a clock time from the words; its chip shows
// instead (12 December 2026, the narrower form). On main "dentist tomorrow 3pm remind me at
// 9am" was set by itself as "09:00 dentist", the 3pm gone.
import { describe, expect, it } from "vitest";
import { offerFor } from "./offer.ts";
import { clockTimes, dropsTime } from "./unsure.ts";

const NOW = Date.UTC(2026, 11, 1, 10, 0); // Tue 1 December 2026, 10:00 in London
const ask = (words: string, more: object = {}) => ({
  line: `- [ ] ${words}`,
  typedAt: NOW,
  now: NOW,
  noteDay: "2026-12-01",
  zone: "Europe/London",
  repeating: true,
  newId: "abc123",
  ...more,
});

describe("a reminder that would drop a time", () => {
  it.each([
    "dentist tomorrow 3pm remind me at 9am",
    "dentist tomorrow at 3pm, remind me at 9am",
    "dentist Friday 3pm remind me at 1pm",
    "call Ana tomorrow 3pm remind me at noon",
    "meeting tomorrow 2pm to 3pm remind me",
    "call tomorrow from 2pm to 3 with Sam remind me",
    "vet Friday 3pm, remind me Thursday 9am-11am",
    "开会 tomorrow at midday remind me at 9am",
    "Remind me about the meeting tomorrow morning from 9 to 11",
    "Meeting tomorrow from 2pm to 3. Remind me.",
    "Dentist tomorrow afternoon at 3 with Sam, remind me at 9am",
    "Night shift tomorrow from 7pm to 7 in the morning, remind me",
    "15:00 vet remind me [[10am train]] at 1pm",
    "remind me tomorrow at 9am about the 10am-11am meeting and 2pm-3pm tour",
    "明天下午3点看牙 上午9点提醒我",
    "明天15:00看牙，9:00提醒我",
    "周五看牙，周四上午九点到十一点提醒我",
    // Forms the date reader reads that this check did not (Codex, 15 December 2026): the 15:00 was
    // gone from the line, or the 9am asked for was passed over and it rang at the other time.
    "meeting tomorrow at 15：00 remind me at 9am",
    "明天15：00看牙，9：00提醒我",
    "dentist tomorrow at half past 3pm remind me at 9am",
    "dentist tomorrow at quarter past 3pm remind me at 9am",
    "dentist tomorrow at quarter to four pm remind me at 9am",
    "dentist tomorrow at 10 minutes past 3pm remind me at 9am",
    "dentist tomorrow at 15.30 remind me at 9am",
    "dentist tomorrow at 15:00:00 remind me at 9am",
    "dentist tomorrow at 3 thirty pm remind me at 9am",
    "dentist tomorrow at 0930 remind me at 8am",
    "明天正午看牙，上午9点提醒我",
    "明天午夜看牙，上午9点提醒我",
    "明天下午差一刻4点看牙，上午9点提醒我",
    "明天早8点看牙，晚8点提醒我",
    // The reminder's own time, in a form the reader does not read: never passed over.
    "dentist tomorrow 3pm remind me at nine",
    "dentist tomorrow 3pm remind me at 1330",
    "dentist tomorrow at 3pm remind me at 1330.",
    "dentist tomorrow at 3pm remind me at three thirty pm",
    "dentist tomorrow at 3 thirty pm remind me at 3pm",
    "dentist tomorrow at 9.30 in the evening remind me at 9:30am",
    "shift tomorrow from half past 3pm to 5 remind me",
    "dentist tomorrow 3pm, remind me an hour before，上午9点提醒我",
    "pay £9.00 for dentist tomorrow at 9am remind me at 3pm",
    "dentist tomorrow at 3:20pm remind me at three twenty-one pm",
    "dentist tomorrow at 3pm remind me in the morning at 3",
    "review tomorrow at 3pm ``a `x` b`` remind me at 9am about ``c`` before the 3pm release",
  ])("%s: the chip, never set by itself", (words) => {
    const offer = offerFor(ask(words));
    expect(offer).not.toBeNull();
    expect(offer?.own).toBeUndefined();
  });

  it.each([
    "dentist tomorrow 3pm remind me",
    "remind me tomorrow at 9am about the 3pm call",
    "remind me tomorrow at 3pm to book dinner for 7pm",
    "dentist tomorrow 3pm remind me 3 hours before",
    "vet Friday 3pm, remind me Thursday 9am",
    "dentist Friday 3pm remind me on Thursday at 6pm",
    "meet at 12 Baker Street tomorrow at 3pm remind me",
    "call Friday at quarter past 3pm remind me",
    "Remind me to take my medication every day at 9am until 18 December",
    "Remind me to take my medication every day at 9am until Dec 18",
    "明天上午9点提醒我确认下午2点到3点和4点的预约",
    "call tomorrow 9am UTC+00:00 remind me",
    "review every Monday 9am remind me the day before at 6pm",
    "明天下午3点看牙 提醒我",
    // One time in those forms, or two that are both kept.
    "meeting tomorrow at 15：00 remind me",
    "dentist tomorrow at half past 3pm remind me",
    "remind me tomorrow at quarter past 3pm to call Ana",
    "remind me tomorrow at 9am about the call at half past 3pm",
    "dentist tomorrow at three remind me at 9am",
    "明天下午差一刻4点提醒我看牙",
    "明天正午提醒我吃药",
    "remind me tomorrow at 11:30 in the evening to call Sam",
    "read [[remind me at 1330]] tomorrow at 9am remind me",
    "read [remind me at 1330](manual.md) tomorrow at 9am remind me",
    "remind me tomorrow at noon to read ``remind me at 1330``",
    "remind me tomorrow at 9am about the 3pm shift (don't remind me at 3pm)",
    "remind me tomorrow at 9am to buy at one shop, at two stalls, at three kiosks and at four cafés",
    "remind me tomorrow evening at 8 to call Sam",
    "remind me tomorrow at 9am to check the 3pm alarm (it should remind at 3pm)",
    "remind me tomorrow at noon to compare £1.25, £2.50, £3.10 and £4.15",
    "pay £3.30 for parking tomorrow at 1pm remind me",
  ])("%s: set by itself, as before", (words) => {
    expect(offerFor(ask(words))?.own).toBeDefined();
  });

  it("takes a chosen offer as before: only what happens by itself changed", () => {
    // As main offered it: 09:00, "remind me" gone from the words.
    expect(offerFor(ask("dentist tomorrow 3pm remind me at 9am"))?.line).toBe(
      "- [ ] 09:00 dentist [[Daily/2026-12-02]]",
    );
  });

  it("takes 早一点 and 晚一点 as a little earlier or later, never as one o'clock", () => {
    for (const words of ["早一点提醒我", "晚一点提醒我"]) expect(clockTimes(words)).toEqual([]);
  });

  // Two readers of the same words had drifted apart: whatever time the date reader takes from a line,
  // this check sees too, or it cannot say that one is lost.
  it.each([
    ...["3pm", "3 p.m.", "15:00", "15：00", "3：30pm", "3.30pm", "15.30", "0930", "0930 hrs"],
    ...["3 in the afternoon", "10 at night", "half past 3pm", "half past three pm"],
    ...["quarter to 4pm", "a quarter past 3pm", "quarter past 3 in the afternoon", "ten past 2pm"],
    ...["twenty-five to four pm", "10 minutes past 3pm", "5 mins to 3pm", "noon", "midday"],
    ...["midnight", "12 noon", "8:00 in the evening", "15:00:00", "3:30:15 pm"],
    ...["下午3点", "下午三点", "15点", "下午3時", "下午3：30", "下午3点半", "下午3点一刻", "正午"],
    ...["下午差一刻4点", "下午四点差五分", "午夜", "清晨6点", "午后3点", "夜里11点", "夜里2点"],
    ...["晚8点", "早8点", "晚上八点", "下午三点四十五", "凌晨1点", "傍晚6点", "晚上12点", "十五点"],
  ])("%s: seen here as the time the date reader takes", (form) => {
    const zh = /[\u4e00-\u9fff]/.test(form) && !/^\d+：/.test(form);
    const offer = offerFor(
      ask(zh ? `明天${form}看牙 提醒我` : `dentist tomorrow at ${form} remind me`),
    );
    expect(offer?.time).toBeDefined();
    expect(clockTimes(zh ? form : `at ${form}`).some((t) => t.has(offer?.time ?? ""))).toBe(true);
  });

  it("a very long line is never set by itself, and is compared in little time", () => {
    const tails = [
      "上午9点",
      "in the morning ",
      "3pm to ",
      "9-",
      "at 3 ",
      "PST ",
      "12:30-2:30 ",
      "half past 3 ",
      "差一刻",
      "at three ",
    ];
    for (const t of tails) {
      const long = `- [ ] dentist tomorrow 3pm remind me ${t.repeat(Math.ceil(2000 / t.length))}`;
      expect(dropsTime(long, long), t).toBe(true);
      const start = performance.now();
      clockTimes(long);
      expect(performance.now() - start, t).toBeLessThan(60);
    }
  });
});
