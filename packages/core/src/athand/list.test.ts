// At hand's list on a fixed clock (docs/at-hand-plan.md, section 2): the order of kinds and their
// caps, frecency, the reasons, Often next's follows.
import { describe, expect, it } from "vitest";
import {
  ago,
  compose,
  dayBefore,
  type Inputs,
  oftenNext,
  type Row,
  reasonWords,
  type Thing,
} from "./list.ts";
import type { OpenRow } from "./record.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-05T12:00:00Z");
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const note = (path: string): Thing => ({
  what: "note",
  target: path,
  title: path.replace(/\.md$/, ""),
});

let seq = 0;
const open = (
  path: string,
  at: number,
  o: { tab?: string; prev?: number | null } = {},
): OpenRow => ({
  seq: ++seq,
  kind: "note",
  path,
  noteId: null,
  at,
  tab: o.tab ?? "tab-a",
  prev: o.prev ?? null,
});
const base = (o: Partial<Inputs> = {}): Inputs => ({
  now: NOW,
  dayOf,
  startOf: (day) => Date.parse(`${day}T00:00:00Z`),
  leaveOut: new Set(),
  limit: 8,
  carryOn: null,
  waiting: [],
  opens: [],
  resolve: (r) => note(r.path),
  edits: [],
  conversations: [],
  ...o,
});
const waitingRow = (title: string): Row => ({
  kind: "waiting",
  what: "captures",
  title,
  target: "",
  reason: { kind: "waiting", words: "Waiting to be saved or discarded" },
});
const titles = (rows: Row[]) => rows.map((r) => r.title);

describe("the At hand list", () => {
  it("Carry on first, at most two Waiting rows, then Recent, never more than the limit", () => {
    const opens = Array.from({ length: 10 }, (_, i) => open(`N${i}.md`, NOW - i * 60_000));
    const rows = compose(
      base({
        carryOn: { ...note("Robot hands.md"), at: NOW - 12 * 60_000 },
        waiting: [waitingRow("3 captures"), waitingRow("Filing"), waitingRow("Third")],
        opens,
      }),
    );
    expect(rows.map((r) => r.kind)).toEqual([
      "carry-on",
      "waiting",
      "waiting",
      "recent",
      "recent",
      "recent",
      "recent",
      "recent",
    ]);
    expect(rows[0]?.reason).toEqual({ kind: "writing", at: NOW - 12 * 60_000 });
    expect(titles(rows).slice(1, 3)).toEqual(["3 captures", "Filing"]);
    // The Carry on note is never listed again under Recent.
    expect(titles(rows).filter((t) => t === "Robot hands")).toHaveLength(1);
    expect(compose(base({ opens, limit: 6 }))).toHaveLength(6);
  });

  it("leaves out the open note and today's daily note before ranking and caps", () => {
    const opens = [
      open("A.md", NOW - 1000),
      open("Daily/2026-11-05.md", NOW - 500),
      open("B.md", NOW - 2000),
    ];
    const rows = compose(
      base({ opens, leaveOut: new Set(["A.md", "Daily/2026-11-05.md"]), limit: 1 }),
    );
    expect(titles(rows)).toEqual(["B"]);
  });

  it("frecency: twice today outranks five times last week; a tie goes to the more recent", () => {
    const opens = [
      open("Today.md", NOW - 60_000),
      open("Today.md", NOW - 3_600_000),
      ...Array.from({ length: 5 }, (_, i) => open("Last week.md", NOW - 7 * DAY - i * 60_000)),
      open("Old.md", NOW - 2 * DAY),
      open("Older.md", NOW - 2 * DAY - 60_000),
    ];
    expect(titles(compose(base({ opens })))).toEqual(["Today", "Last week", "Old", "Older"]);
  });

  it("an open older than 30 days counts for nothing", () => {
    expect(compose(base({ opens: [open("Gone.md", NOW - 31 * DAY)] }))).toEqual([]);
  });

  it("a note only read is listed; an edit counts as an open unless an agent made it", () => {
    const rows = compose(
      base({
        opens: [open("Read only.md", NOW - 3 * DAY)],
        edits: [
          { ...note("Mine.md"), at: NOW - DAY, counts: true },
          { ...note("Agent's.md"), at: NOW - 60_000, counts: false },
        ],
      }),
    );
    expect(titles(rows)).toEqual(["Mine", "Read only"]);
    expect(rows[0]?.reason).toEqual({ kind: "edited", at: NOW - DAY });
    expect(rows[1]?.reason).toEqual({ kind: "opened", at: NOW - 3 * DAY });
  });

  it("with no opens, notes are listed by edit time", () => {
    const edits = ["A", "B", "C"].map((n, i) => ({
      ...note(`${n}.md`),
      at: NOW - i * DAY,
      counts: true,
    }));
    expect(titles(compose(base({ edits })))).toEqual(["A", "B", "C"]);
  });

  it("each thing once, whether opened, edited and asked", () => {
    const rows = compose(
      base({
        opens: [open("A.md", NOW - 1000), open("A.md", NOW - 2000)],
        edits: [{ ...note("A.md"), at: NOW - 3000, counts: true }],
      }),
    );
    expect(titles(rows)).toEqual(["A"]);
  });

  it("reasons: opened today, most days this week, asked, then the latest event", () => {
    const most = [1, 2, 3, 5].map((d) => open("Most.md", NOW - d * DAY));
    const rows = compose(
      base({
        opens: [open("Twice.md", NOW - 60_000), open("Twice.md", NOW - 120_000), ...most],
        conversations: [
          { what: "conversation", target: "c1", title: "What did I decide?", at: NOW - DAY },
        ],
      }),
    );
    const by = new Map(rows.map((r) => [r.title, r.reason]));
    expect(by.get("Twice")).toEqual({ kind: "opened-today", count: 2 });
    expect(by.get("Most")).toEqual({ kind: "most-days" });
    expect(by.get("What did I decide?")).toEqual({ kind: "asked", at: NOW - DAY });
    // Each recent row carries its latest event, for the At hand tab's time, even when its
    // reason has none.
    const last = new Map(rows.map((r) => [r.title, r.last]));
    expect(last.get("Twice")).toBe(NOW - 60_000);
    expect(last.get("Most")).toBe(NOW - DAY);
  });

  it("an open that is gone or may not be shown is not counted", () => {
    const rows = compose(
      base({
        opens: [open("Here.md", NOW - 1000), open("Gone.md", NOW - 500)],
        resolve: (r) => (r.path === "Gone.md" ? null : note(r.path)),
      }),
    );
    expect(titles(rows)).toEqual(["Here"]);
  });

  it("words the reasons with any time last", () => {
    const words = (r: Row["reason"]) => reasonWords(r, NOW, dayOf);
    expect(words({ kind: "writing", at: NOW - 12 * 60_000 })).toBe("Writing here 12 minutes ago");
    expect(words({ kind: "opened", at: NOW - 2 * 3_600_000 })).toBe("Opened 2 hours ago");
    expect(words({ kind: "edited", at: NOW - DAY })).toBe("Edited yesterday");
    expect(words({ kind: "asked", at: NOW - 3 * DAY })).toBe("Asked 3 days ago");
    expect(words({ kind: "opened-today", count: 3 })).toBe("Opened 3 times today");
    expect(words({ kind: "missed", time: "15:00" })).toBe("Missed at 15:00");
    expect(ago(NOW - 1000, NOW, dayOf)).toBe("just now");
  });
});

describe("Often next", () => {
  it("lists a note from two follows in one tab within 10 minutes, none across tabs or later", () => {
    seq = 0;
    const opens: OpenRow[] = [];
    const follow = (to: string, at: number, gap = 60_000, tab = "tab-a") => {
      const from = open("Hands.md", at, { tab });
      opens.push(from);
      opens.push(open(to, at + gap, { tab, prev: from.seq }));
    };
    follow("Grippers.md", NOW - 3 * DAY);
    follow("Grippers.md", NOW - DAY);
    follow("Once.md", NOW - 2 * DAY);
    follow("Late.md", NOW - 5 * DAY, 11 * 60_000);
    follow("Late.md", NOW - 4 * DAY, 11 * 60_000);
    // Opened after Hands.md in another tab: no previous open of its own tab, so no follow.
    opens.push(open("Elsewhere.md", NOW - 3000, { tab: "tab-b" }));
    opens.push(open("Elsewhere.md", NOW - 2000, { tab: "tab-b" }));
    const next = oftenNext(opens, "Hands.md", (r) => note(r.path), NOW);
    expect(next.map((n) => [n.thing.target, n.count])).toEqual([["Grippers.md", 2]]);
  });
});

// A day with a clock change is 23 or 25 hours long, so "yesterday" and the week's days are found by
// the calendar, never by taking 24 hours off (found by running the tests on another day, d-test-dates,
// 1 December 2026). London: the clocks go forward on 28 March 2027 and back on 31 October 2027.
describe("days around a clock change", () => {
  const london = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });
  const dayIn = (t: number) => london.format(t);
  const startIn = (day: string) => {
    const utc = Date.parse(`${day}T00:00:00Z`);
    return dayIn(utc - 3_600_000) === day ? utc - 3_600_000 : utc;
  };
  // 00:30 on 29 March 2027 in London: 28 March was 23 hours long.
  const afterShort = Date.parse("2027-03-28T23:30:00Z");
  // 23:30 on 31 October 2027 in London: that day was 25 hours long.
  const endOfLong = Date.parse("2027-10-31T23:30:00Z");

  it("the day before is yesterday by the calendar, after a short day and at the end of a long one", () => {
    expect(dayBefore(afterShort, dayIn)).toBe("2027-03-28");
    expect(dayBefore(endOfLong, dayIn)).toBe("2027-10-30");
    expect(dayBefore(Date.parse("2027-01-01T00:00:00Z"), dayIn)).toBe("2026-12-31");
    // 20:00 on 28 March is yesterday at 00:30 on 29 March, not "2 days ago".
    expect(ago(Date.parse("2027-03-28T19:00:00Z"), afterShort, dayIn)).toBe("yesterday");
    expect(ago(Date.parse("2027-10-30T21:00:00Z"), endOfLong, dayIn)).toBe("yesterday");
  });

  it("opens on four days in a row are four days, the short day among them", () => {
    // 20:00 London on 26, 27 and 28 March, and 00:10 on 29 March.
    const at = [
      "2027-03-26T20:00:00Z",
      "2027-03-27T20:00:00Z",
      "2027-03-28T19:00:00Z",
      "2027-03-28T23:10:00Z",
    ];
    const rows = compose(
      base({
        now: afterShort,
        dayOf: dayIn,
        startOf: startIn,
        opens: at.map((t) => open("Days.md", Date.parse(t))),
      }),
    );
    expect(rows.find((r) => r.title === "Days")?.reason).toEqual({ kind: "most-days" });
  });
});
