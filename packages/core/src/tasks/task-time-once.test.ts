import { expect, test } from "vitest";
import { withoutTaskTime } from "./tasks.ts";

const day = "2026-12-14";
const lines: [string, string, string?][] = [
  ["Re-entry visa appointments at 14:00", "14:00", "Re-entry visa appointments"],
  ["Call at 2pm", "14:00", "Call"],
  ["Call AT 2:30 pm.", "14:30", "Call."],
  ["Meet at noon!", "12:00", "Meet!"],
  ["Lunch, 12:30, with friends", "12:30", "Lunch, with friends"],
  ["Lunch, at 12:30", "12:30", "Lunch"],
  ["Call @14:00", "14:00", "Call"],
  ["Call @ 2pm", "14:00", "Call"],
  ["Call   at 14:00   from home", "14:00", "Call from home"],
  ["Call at 14:00  with  slides", "14:00", "Call with  slides"],
  ["14:00 Stand up", "14:00", "Stand up"],
  ["14:00 Read tomorrow", "14:00", "Read tomorrow"],
  ["Call (office at 14:00)", "14:00", "Call (office)"],
  ["Call (at 14:00)", "14:00"],
  ["Call at 14:00, finish at four", "14:00"],
  ["Call at 14:00 and at 9 sharp", "14:00"],
  ["Call 2pm, 15：00 会议", "14:00"],
  ["14:00 Call at noon", "14:00", "Call at noon"],
  ["14:00 to 16:00 shift", "14:00"],
  ["14:00 today start", "14:00", "today start"],
  ["14:00之前开会", "14:00"],
  ["Call at 14:00 UTC", "14:00"],
  ["Open at 14:00 until 4", "14:00"],
  ["Call 2pm / 4", "14:00"],
  ["Call: 14:00", "14:00"],
  ["Meet 2:30 p.m. at reception", "14:30"],
  ["Meet at 14:00 (GMT)", "14:00"],
  ["约下午两点出发", "14:00"],
  ["开会下午两点左右", "14:00"],
  ["Call at 14:00 or 2pm", "14:00"],
  ["!14:00 Call", "14:00", "!Call"],
  ["2:30 pm, meet outside", "14:30", "meet outside"],
  ["!Call at 2pm", "14:00", "!Call"],
  ["下午两点开会", "14:00", "开会"],
  ["开会在下午两点。", "14:00", "开会。"],
  ["晚上8:00，出发", "20:00", "出发"],
  ["开会 14点30分", "14:30", "开会"],
  ["开会，14:00，带电脑", "14:00", "开会，带电脑"],
  ["Review 在下午两点", "14:00", "Review"],
  ["Review 在下午两点开会", "14:00", "Review 开会"],
  ["现在下午两点开会", "14:00"],
  ["Call at 14:00, return before 5", "14:00"],
  ["14:00 December 14 conference", "14:00", "December 14 conference"],
  ["开会 at 14:00 in room 3", "14:00", "开会 in room 3"],
  ["Call at 14:00 Daily/2026-12-14", "14:00", "Call Daily/2026-12-14"],
  ["Today, call at 2pm", "14:00", "Today, call"],
  ["Call at 14:00", "15:00"],
  ["Call tomorrow at 14:00", "14:00"],
  ["Call today at 14:00", "14:00"],
  ["Call 2026-12-14 14:00", "14:00"],
  ["leave 30 minutes before 3pm", "14:30"],
  ["an hour after noon", "13:00"],
  ["call in 30 minutes", "00:30"],
  ["Call at 14:00, repeat at 14:00", "14:00"],
  ["Call at 14:00 and 3pm", "14:00"],
  ["Call at half past 3pm", "15:30"],
  ["pay at 3pm for order 0930", "15:00", "pay for order 0930"],
  ["Call at 14:00 or 15", "14:00"],
  ["Call at 14:00 or in an hour", "14:00"],
  ["Call at 2pm, return at noon", "14:00"],
  ["Call at 2pm, return at 9", "14:00"],
  ["下午两点开会，晚上8:00回家", "14:00"],
  ["下午两点或三点开会", "14:00"],
  ["Leave by 14:00", "14:00"],
  ["Leave before 14:00", "14:00"],
  ["Leave after 14:00", "14:00"],
  ["Open from 14:00", "14:00"],
  ["Open until 14:00", "14:00"],
  ["Open till 14:00", "14:00"],
  ["Open to 14:00", "14:00"],
  ["Open since 14:00", "14:00"],
  ["Meet around 14:00", "14:00"],
  ["Meet about 14:00", "14:00"],
  ["Meet between 14:00 and 4", "14:00"],
  ["14:00-16:00 shift", "14:00"],
  ["Open 2 to 4pm", "16:00"],
  ["Open 2pm to 4", "14:00"],
  ["Open 2-4pm", "16:00"],
  ["两点到四点开会", "14:00"],
  ["下午两点前出发", "14:00"],
  ["下午两点后出发", "14:00"],
  ["下午两点以前出发", "14:00"],
  ["下午两点之前出发", "14:00"],
  ["下午两点以后出发", "14:00"],
  ["下午两点之后出发", "14:00"],
  ["下午两点起开会", "14:00"],
  ["等到下午两点", "14:00"],
  ["等至下午两点", "14:00"],
  ["Check [[the 14:00 service]]", "14:00"],
  ["Check [14:00](schedule)", "14:00"],
  ["Check `start at 14:00`", "14:00"],
  ['Read "meet at 14:00"', "14:00"],
  ["Read 'meet at 14:00'", "14:00"],
  ["朗读“下午两点开会”", "14:00"],
  ["Take the 9:30 train", "09:30"],
  ["Join the 2pm meeting", "14:00"],
  ["Book a 2pm meeting", "14:00"],
  ["Move my 2pm meeting", "14:00"],
  ["Move our 2pm meeting", "14:00"],
  ["14:00", "14:00"],
  ["! at 14:00!", "14:00"],
  ["⏰ 14:00", "14:00"],
  // Words that lean on the time, before it or after it.
  ["Dentist booked for 14:00", "14:00"],
  ["Call at 14:00 sharp", "14:00"],
  ["Call at 14:00 at the latest", "14:00"],
  ["Arrive no later than 14:00", "14:00"],
  ["Kick-off is 14:00", "14:00"],
  ["会议定在下午两点", "14:00"],
  ["准备下午两点的会议", "14:00"],
  ["下午两点整开会", "14:00"],
  // The same words at two times.
  ["Take the tablets at 08:00", "08:00", "Take the tablets"],
  ["Take the tablets at 20:00", "20:00", "Take the tablets"],
  // A time the words start with goes whatever follows, as before this change.
  ['9:00 Read "Plans" or rest', "09:00", 'Read "Plans" or rest'],
  ["9:00 Leave by 10:00", "09:00", "Leave by 10:00"],
];

test.each(lines)("show %s beside %s", (text, time, expected) => {
  expect(withoutTaskTime(text, day, time)).toBe(expected ?? text);
});

test("only one stretch goes, with the space at the join", () => {
  let changed = 0;
  for (const [text, time] of lines) {
    const shown = withoutTaskTime(text, day, time);
    if (text === shown) continue;
    changed++;
    const before = text.replace(/\s/g, "");
    const after = shown.replace(/\s/g, "");
    const removed = before.length - after.length;
    expect(removed).toBeGreaterThan(0);
    expect(
      Array.from(
        { length: after.length + 1 },
        (_, i) => before.slice(0, i) + before.slice(i + removed),
      ),
    ).toContain(after);
  }
  expect(changed).toBeGreaterThan(0);
});
