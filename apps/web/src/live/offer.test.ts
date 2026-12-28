import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
import type { RenderLink } from "../api.ts";
import { linkedDay } from "./lineDay.ts";
import { renderLinks } from "./linkMap.ts";
import { setReading } from "./offer.ts";

/** A one-line note, with the links core resolved in it, if any. */
const at = (text: string, links: RenderLink[] = []) =>
  EditorState.create({
    doc: text,
    extensions: [renderLinks.init(() => links.map((l) => ({ ...l, fresh: true })))],
  });
const day = (text: string, own?: string, links: RenderLink[] = []) =>
  linkedDay(at(text, links), 0, text, own);

describe("the day a line's link gives it (part D)", () => {
  it("takes a plain day link, with or without its folder and an alias", () => {
    expect(day("- [ ] call the vet [[2026-10-21]]")).toBe("2026-10-21");
    expect(day("- [ ] call the vet [[Daily/2026-10-21|Wed]]")).toBe("2026-10-21");
  });

  it("leaves out an embed and a link back to where the task came from", () => {
    expect(day("- [ ] call the vet ![[2026-10-21]]")).toBeUndefined();
    expect(day("- [ ] call the vet ([[2026-10-21]])")).toBeUndefined();
    expect(day("- [ ] call the vet ![[2026-10-20]] [[2026-10-21]]")).toBe("2026-10-21");
  });

  it("in a daily note, counts only a later day", () => {
    expect(day("- [ ] call the vet [[2026-10-19]]", "2026-10-19")).toBeUndefined();
    expect(day("- [ ] call the vet [[2026-10-18]]", "2026-10-19")).toBeUndefined();
    expect(day("- [ ] call the vet [[2026-10-20]]", "2026-10-19")).toBe("2026-10-20");
  });

  it("takes core's word for a link it has read: another note's name is no day", () => {
    const text = "- [ ] call the vet at 9am [[2026-10-21]] [[Renewal]]";
    const bare = { from: text.indexOf("[[2026"), to: text.indexOf("[[2026") + 14 };
    const alias = { from: text.indexOf("[[Ren"), to: text.length };
    const stray: RenderLink = { ...bare, kind: "note", path: "Work/2026-10-21.md", day: null };
    const hidden: RenderLink = { ...alias, kind: "note", path: "Daily/2026-10-22.md", day: null };
    expect(day(text, undefined, [stray, hidden])).toBeUndefined();
    // A private note of that name counts as none, so the date is the day.
    expect(day(text, undefined, [{ ...stray, day: "2026-10-21" }, hidden])).toBe("2026-10-21");
    // Core counts a Markdown link in brackets, and its word is taken.
    const md = "- [ ] call the vet ([the day](Daily/2026-10-21.md))";
    const said: RenderLink = {
      from: md.indexOf("[the"),
      to: md.length - 1,
      kind: "note",
      path: "Daily/2026-10-21.md",
      day: "2026-10-21",
    };
    expect(day(md, undefined, [said])).toBe("2026-10-21");
    // Typed over since: read as written until core has read it again.
    const state = at(text, [stray]);
    const typed = state.update({
      changes: { from: bare.from + 10, to: bare.from + 11, insert: "3" },
    });
    const now = typed.state.doc.toString();
    expect(linkedDay(typed.state, 0, now, undefined)).toBe("2026-10-31");
    // So is a day typed over in a link that reached a daily note.
    const daily = "- [ ] call the vet [[Daily/2026-10-21]]";
    const at0 = daily.indexOf("[[");
    const was: RenderLink = {
      from: at0,
      to: daily.length,
      kind: "note",
      path: "Daily/2026-10-21.md",
      day: "2026-10-21",
    };
    const over = at(daily, [was]).update({
      changes: { from: daily.length - 4, to: daily.length - 3, insert: "3" },
    }).state;
    expect(linkedDay(over, 0, over.doc.toString(), undefined)).toBe("2026-10-31");
  });

  it("takes a link core resolved to a daily note, embeds left out, first in the line's order", () => {
    const text = "- [ ] call the vet ![[Wed]] [[Thu]] [[2026-10-23]]";
    const links: RenderLink[] = [
      {
        from: text.indexOf("[[Wed"),
        to: text.indexOf("]]") + 2,
        kind: "note",
        path: "Daily/2026-10-21.md",
      },
      {
        from: text.indexOf("[[Thu"),
        to: text.indexOf("[[Thu") + 7,
        kind: "note",
        path: "Daily/2026-10-22.md",
      },
    ];
    expect(day(text, undefined, links)).toBe("2026-10-22");
  });
});

describe("how a reminder set by itself is said (1 December 2026)", () => {
  it("a bracket before the line's time says the length before it", () => {
    expect(
      setReading({
        line: "- [ ] (@2026-12-01 20:56) 22:56 call Mum remind me 2 hours before",
        day: "2026-12-01",
        time: "22:56",
        says: "",
      }),
    ).toBe("Reminder 20:56, 2 hours before 22:56");
  });
  it("a set from the line's day link, with no bracket, says the day and time it was offered", () => {
    expect(
      setReading({
        line: "- [ ] 15:00 call the vet [[Daily/2026-12-03]]",
        day: "2026-12-03",
        time: "15:00",
        says: "Remind Thu 3 Dec, 15:00",
      }),
    ).toBe("Reminder Thu 3 Dec, 15:00");
    expect(
      setReading({
        line: "- [ ] x",
        day: "2026-12-03",
        time: "",
        says: "Reminder Thu 3 Dec, 09:00 · due Fri 4 Dec",
      }),
    ).toBe("Reminder Thu 3 Dec, 09:00");
  });

  it("a repeat set by itself is said as core said it, never as 'Reminder Repeat …' (E review I1)", () => {
    expect(
      setReading({
        line: "- [ ] Home Insurance Renewal [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 20 days before · k7q2xd · 2026-12-13",
        day: "2026-12-13",
        time: "",
        says: "Repeat every year on 13 Dec, 20 days before · from Sun 13 Dec",
      }),
    ).toBe("Repeat every year on 13 Dec, 20 days before · from Sun 13 Dec");
    expect(
      setReading({
        line: "- [ ] stand-up 🔁 every Monday, 09:00 · ab12cd · 2026-12-07",
        day: "2026-12-07",
        time: "09:00",
        says: "Repeat every Monday, 09:00 · from Mon 7 Dec",
      }),
    ).toBe("Repeat every Monday, 09:00 · from Mon 7 Dec");
  });

  it("days before are counted on the calendar across a clock change, never as 23 or 25 hours (UK and US)", () => {
    const tz = process.env.TZ;
    const days = (zone: string, due: string, at: string, n: number) => {
      process.env.TZ = zone;
      return setReading({
        line: `- [ ] (@${at} 15:00) 15:00 dentist [[Daily/${due}]] remind me ${n} days before`,
        day: due,
        time: "15:00",
        says: "",
      });
    };
    try {
      // London: clocks forward Sun 28 Mar 2027, back Sun 31 Oct 2027.
      expect(days("Europe/London", "2027-03-29", "2027-03-27", 2)).toBe(
        "Reminder Sat 27 Mar, 15:00, 2 days before",
      );
      expect(days("Europe/London", "2027-03-28", "2027-03-27", 1)).toBe(
        "Reminder Sat 27 Mar, 15:00, 1 day before",
      );
      expect(days("Europe/London", "2027-10-31", "2027-10-30", 1)).toBe(
        "Reminder Sat 30 Oct, 15:00, 1 day before",
      );
      // New York: clocks forward Sun 14 Mar 2027, back Sun 7 Nov 2027.
      expect(days("America/New_York", "2027-03-14", "2027-03-13", 1)).toBe(
        "Reminder Sat 13 Mar, 15:00, 1 day before",
      );
      expect(days("America/New_York", "2027-11-08", "2027-11-06", 2)).toBe(
        "Reminder Sat 6 Nov, 15:00, 2 days before",
      );
      // A length in hours stays the time that passes, as core counts it: 00:30 to 03:30 on the
      // night London's clocks go forward is 3 hours on the clock but 2 hours of waiting.
      process.env.TZ = "Europe/London";
      expect(
        setReading({
          line: "- [ ] (@2027-03-28 00:30) 03:30 flight remind me 2 hours before",
          day: "2027-03-28",
          time: "03:30",
          says: "",
        }),
      ).toBe("Reminder 00:30, 2 hours before 03:30");
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it("a reminder on another day is said as its due day is, whatever the browser's own date words (Safari's put a comma after the weekday)", () => {
    // WebKit's en-GB: "Sat, 5 Dec". The line said "Reminder Sat, 5 Dec, 15:00 ... due Sun 6 Dec".
    const spy = vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (
      this: Date,
    ) {
      const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
      return `${days[this.getDay()]}, ${this.getDate()} ${months[this.getMonth()]}`;
    });
    try {
      expect(
        setReading({
          line: "- [ ] (@2026-12-05 15:00) 15:00 call the vet remind me 1 day before",
          day: "2026-12-06",
          time: "15:00",
          says: "",
        }),
      ).toBe("Reminder Sat 5 Dec, 15:00, 1 day before");
    } finally {
      spy.mockRestore();
    }
  });
});
