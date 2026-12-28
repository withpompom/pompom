import { describe, expect, it } from "vitest";
import { repeatStory } from "./repeatStory.ts";

const LINE = "- [ ] 09:00 Weekly review [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02";
const say = (lines: string[], line = 1, o: Partial<Parameters<typeof repeatStory>[0]> = {}) =>
  repeatStory({ lines, line, on: true, withReminder: false, offered: false, ...o });

describe("the story card's words about a repeat (plan section 7)", () => {
  it("an open one, with a reminder and without", () => {
    expect(say([LINE], 1, { withReminder: true })).toBe(
      "Every Monday · next Mon 2 Nov 2026. Ticking it writes the one after.",
    );
    expect(
      say(["- [ ] Bin [[Daily/2026-11-05]] 🔁 every 2 weeks on Thursday · m3ab9z · 2026-11-05"]),
    ).toBe("Every 2 weeks on Thursday · next Thu 5 Nov 2026. Ticking it writes the one after.");
    expect(
      say(["- [ ] 交房租 🔁 每月1日 · p8w4tc · 2026-11-01"], 1, { noteDay: "2026-10-30" }),
    ).toBe("Due Fri 30 Oct. 每月1日 · next Sun 1 Nov 2026. Ticking it writes the one after.");
  });

  it("a done one names the next, the line below", () => {
    const next = LINE.replace(/2026-11-02/g, "2026-11-09");
    expect(say([LINE.replace("[ ]", "[x]"), next])).toBe(
      "Done for Mon 2 Nov. The next one is on Mon 9 Nov, the line below.",
    );
    expect(say([LINE.replace("[ ]", "[x]")])).toBe("Done for Mon 2 Nov. Repeats every Monday.");
  });

  it("words that ask to repeat: offered, or not readable; a notice bracket repeats", () => {
    const words = "- [ ] 09:00 review every Monday [[Daily/2026-11-02]]";
    expect(say([words], 1, { withReminder: true, offered: true })).toBe(
      "Its words ask to repeat. The blue chip makes it repeat.",
    );
    expect(say(["- [ ] 09:00 交房租 每月1号"], 1, { withReminder: true })).toMatch(
      /^Its words ask to repeat\. When Pompom can read them, a blue chip offers it/,
    );
    // A bracket is this occurrence's notice: the repeat goes on (A4).
    expect(say([`${LINE} (@2026-11-01 19:00)`], 1, { withReminder: true })).toBe(
      "Every Monday · next Mon 2 Nov 2026. Ticking it writes the one after.",
    );
    expect(say([LINE.replace("every Monday ·", "every Monday, 2 days before ·")])).toBe(
      "Every Monday · next Mon 2 Nov 2026 · notice 2 days before. Ticking it writes the one after.",
    );
    expect(say(["- [ ] milk"], 1, { withReminder: true })).toBeNull();
  });

  it("a link, an address or code asks for no repeat (15 December 2026)", () => {
    for (const line of [
      "- [ ] Next renewal [[Daily/2026-12-27|Sun 27 Dec]] (@2026-12-25 09:00)",
      "- [ ] 09:00 read [the list](https://example.com/weekly) and `every`",
      "- [ ] 09:00 see https://example.com/daily",
      "- [ ] 09:00 see https://example.com/daily，好",
      "- [ ] 09:00 看 <https://example.com/a，每天>",
      "- [ ] 09:00 read ``daily`` and email daily@example.com",
      `- [ ] 09:00 ${"[".repeat(8000)} daily@example.com`,
    ]) {
      expect(say([line], 1, { withReminder: true }), line).toBeNull();
      expect(say([line], 1, { withReminder: true, on: false }), line).toBeNull();
    }
    expect(say(["- [ ] 09:00 看 https://example.com/a，每天"], 1, { withReminder: true })).toMatch(
      /^Its words ask to repeat/,
    );
    expect(say(["- [ ] 09:00 daily walk [[Daily/2026-12-27]]"], 1, { withReminder: true })).toMatch(
      /^Its words ask to repeat/,
    );
  });

  it("names the rule, the next date and the notice (Part C), and a refusal's own reason", () => {
    expect(
      say([
        "- [ ] Renew insurance [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 20 days before · abc123 · 2026-12-13",
      ]),
    ).toBe(
      "Every year on 13 Dec · next Sun 13 Dec 2026 · notice 20 days before. Ticking it writes the one after.",
    );
    expect(say(["- [ ] 续保 🔁 每年12月13日，提前20天 · abc123 · 2026-12-13"])).toBe(
      "每年12月13日 · next Sun 13 Dec 2026 · 提前20天. Ticking it writes the one after.",
    );
    expect(
      say(["- [ ] 09:00 water plants every hour"], 1, {
        withReminder: true,
        refused: "Hourly repeats are not supported yet.",
      }),
    ).toBe("Its words ask to repeat, but it does not: hourly repeats are not supported yet.");
  });

  it("with the piece off, today's line stays", () => {
    expect(say([LINE], 1, { on: false, withReminder: true })).toBe(
      "It does not repeat: repeating tasks are switched off.",
    );
    expect(say([LINE], 1, { on: false })).toBeNull();
  });
});
