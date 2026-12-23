// Another time in the bell (docs/reminders-review-plan.md, B2): a time typed as you would say it,
// read by the same reader as a task's words, a day alone at 9:00, refused when unread or past.
import { describe, expect, test } from "vitest";
import { dueAt } from "../tasks/reminders.ts";
import { snoozeUntil } from "./reminder-commands.ts";

const zone = "Europe/Dublin";
// Thursday 8 October 2026, 10:00 in Dublin.
const now = dueAt("2026-10-08", "10:00", zone);

describe("a typed time for a reminder to come back (B2)", () => {
  test("a day and a time, a day alone at 9:00, a time alone today", () => {
    expect(snoozeUntil("Fri 9am", now, zone)).toBe(dueAt("2026-10-09", "09:00", zone));
    expect(snoozeUntil("tomorrow 3pm", now, zone)).toBe(dueAt("2026-10-09", "15:00", zone));
    expect(snoozeUntil("Monday", now, zone)).toBe(dueAt("2026-10-12", "09:00", zone));
    expect(snoozeUntil("18:30", now, zone)).toBe(dueAt("2026-10-08", "18:30", zone));
    expect(snoozeUntil("明天下午3点", now, zone)).toBe(dueAt("2026-10-09", "15:00", zone));
  });
  test("words it cannot read, and a time gone by, are refused in plain words", () => {
    expect(() => snoozeUntil("whenever", now, zone)).toThrow(/could not read "whenever"/);
    expect(() => snoozeUntil("yesterday", now, zone)).toThrow(/has passed/);
  });
});
