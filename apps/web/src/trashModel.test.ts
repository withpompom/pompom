// The Trash sheet's words and choices, apart from the screen (docs/trash-plan.md, step 4).
import { describe, expect, test } from "vitest";
import {
  choose,
  DAY,
  type Deletion,
  dayHeading,
  deletionRow,
  entriesLine,
  entryRow,
  type Hit,
  hitRow,
  isDailyNote,
  leftWords,
  marksOf,
  matchWords,
  namesWords,
  onlyPrivate,
  pieces,
  removedWords,
  restoreInputs,
  searchTerms,
  sections,
  shellQuote,
  visibleOrder,
  whenWords,
} from "./trashModel.ts";

// Friday 4 December 2026, 15:00 on this computer's clock.
const NOW = new Date(2026, 11, 4, 15, 0).getTime();
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();

const note = (o: Partial<Deletion> = {}): Deletion => ({
  id: "a1",
  path: "Projects/Robots/Gripper plan.md",
  deletedAt: at(4, 10, 42),
  private: false,
  folder: false,
  picked: false,
  files: 1,
  notes: 1,
  leaves: at(4, 10, 42) + 30 * DAY,
  kept: 0,
  missing: 0,
  future: false,
  ...o,
});

describe("days and times", () => {
  test("headings: Today, Yesterday, This week, Earlier, by the calendar", () => {
    expect(dayHeading(at(4, 0, 1), NOW)).toBe("Today");
    expect(dayHeading(at(3, 23, 59), NOW)).toBe("Yesterday");
    expect(dayHeading(at(1, 9), NOW)).toBe("This week");
    expect(dayHeading(at(-3, 9), NOW)).toBe("Earlier"); // 27 November, seven days before
    expect(dayHeading(new Date(2026, 10, 2).getTime(), NOW)).toBe("Earlier");
  });

  test("a row under a heading gives the time; a search result names the day", () => {
    expect(whenWords(at(4, 10, 42), NOW, true)).toBe("10:42");
    expect(whenWords(at(4, 10, 42), NOW, false)).toBe("today 10:42");
    expect(whenWords(at(3, 18, 20), NOW, false)).toBe("yesterday 18:20");
    expect(whenWords(at(1, 9, 5), NOW, true)).toBe("Tue 09:05");
    expect(whenWords(new Date(2026, 10, 2, 9).getTime(), NOW, true)).toBe("2 Nov");
    expect(whenWords(new Date(2025, 10, 2, 9).getTime(), NOW, true)).toBe("2 Nov 2025");
  });

  test("the preview says when and where it went from", () => {
    expect(removedWords(at(4, 1), NOW)).toBe("removed today");
    expect(removedWords(at(3, 1), NOW)).toBe("removed yesterday");
    expect(removedWords(new Date(2026, 10, 18).getTime(), NOW)).toBe("removed on 18 Nov");
  });

  test("time left: days, then goes tomorrow and today; kept and due said plainly", () => {
    expect(leftWords(note(), NOW)).toBe("29 days left");
    expect(leftWords(note({ leaves: at(5, 9) }), NOW)).toBe("goes tomorrow");
    expect(leftWords(note({ leaves: at(4, 22) }), NOW)).toBe("goes today");
    expect(leftWords(note({ leaves: at(4, 9) }), NOW)).toBe("due to leave");
    expect(leftWords(note({ leaves: at(4, 9), kept: 1 }), NOW)).toBe("kept: not in history");
    expect(leftWords(note({ future: true }), NOW)).toBe("dated in the future");
    // Two days on the calendar never reads as one.
    expect(leftWords(note({ leaves: at(6, 1) }), new Date(2026, 11, 4, 23).getTime())).toBe(
      "2 days left",
    );
  });
});

describe("rows", () => {
  test("a note: its title, where it was, when, time left, its first words", () => {
    const r = deletionRow(
      note({ title: "Gripper plan", first: "The force sensor reads 2 N" }),
      NOW,
      0,
    );
    expect(r).toMatchObject({
      key: "d:a1",
      kind: "note",
      title: "Gripper plan",
      meta: "Projects/Robots · 10:42 · 29 days left",
      excerpt: { text: "The force sensor reads 2 N", cjk: false },
      opens: false,
      index: 0,
    });
  });

  test("a note the index has not read yet is named by its file; the top of the vault is said", () => {
    const r = deletionRow(note({ path: "周五 会议记录.md" }), NOW);
    expect(r.title).toBe("周五 会议记录");
    expect(r.meta.startsWith("Top of the vault · ")).toBe(true);
    expect(r.excerpt).toBeUndefined();
  });

  test("Chinese first words are marked to be set as Chinese", () => {
    const r = deletionRow(note({ first: "和设计组对了一下新版首页的配色" }), NOW);
    expect(r.excerpt?.cjk).toBe(true);
  });

  test("a picture keeps its whole name and says what it is", () => {
    const r = deletionRow(note({ path: "Attachments/Garden/site-sketch.png" }), NOW);
    expect(r).toMatchObject({ kind: "picture", title: "site-sketch.png", sign: "picture" });
  });

  test("a folder: its name, its sign with the count marked, where it was", () => {
    const r = deletionRow(
      note({ path: "Projects/Old ideas", folder: true, files: 36, notes: 34 }),
      NOW,
    );
    expect(r).toMatchObject({
      kind: "folder",
      title: "Old ideas",
      sign: "folder, 34 notes",
      opens: true,
    });
    expect(r.meta.startsWith("Projects · ")).toBe(true);
    const c = r.signCount as { at: number; length: number };
    expect(r.sign?.slice(c.at, c.at + c.length)).toBe("34");
  });

  test("notes removed together: one row, its count marked; files when not all are notes", () => {
    const r = deletionRow(note({ path: "Reading", picked: true, files: 3, notes: 3 }), NOW);
    expect(r).toMatchObject({ kind: "picked", title: "3 notes, removed together", opens: true });
    expect(r.count).toEqual({ at: 0, length: 1, id: "trashed-group" });
    expect(r.meta.startsWith("Reading · ")).toBe(true);
    expect(deletionRow(note({ picked: true, files: 12, notes: 10 }), NOW).title).toBe(
      "12 files, removed together",
    );
    expect(deletionRow(note({ picked: true, files: 1, notes: 1 }), NOW).title).toBe(
      "1 note, removed together",
    );
  });

  test("a file inside a group: its own key and path, under its deletion", () => {
    const d = note({ path: "Reading", picked: true });
    const r = entryRow(d, { path: "Reading/一九八四.md", private: true });
    expect(r).toMatchObject({
      key: "e:a1:Reading/一九八四.md",
      path: "Reading/一九八四.md",
      title: "一九八四",
      parent: "d:a1",
      private: true,
    });
    expect(
      entriesLine([
        { path: "Reading/Thinking in Systems.md", private: false },
        { path: "Reading/一九八四.md", private: false },
      ]),
    ).toBe("Thinking in Systems, 一九八四");
  });
});

describe("search", () => {
  const hit = (o: Partial<Hit> = {}): Hit => ({
    id: "a1",
    path: "Projects/Robots/Gripper plan.md",
    kind: "note",
    title: "Gripper plan",
    folder: "Projects/Robots",
    private: false,
    deletedAt: at(4, 10, 42),
    passage: { text: "…reads 2 N too high when the gripper closes", highlights: [[29, 36]] },
    ...o,
  });

  test("the words typed are marked in the title and the passage, case aside", () => {
    const r = hitRow(hit(), NOW, "gripper");
    expect(r.titleMarks).toEqual([[0, 7]]);
    expect(r.excerpt?.marks).toEqual([[29, 36]]);
    expect(r.meta).toBe("Projects/Robots · today 10:42 · 29 days left");
  });

  test("a note inside a folder deletion says so, and is put back alone", () => {
    const r = hitRow(
      hit({
        path: "Old ideas/Gripper drawings.md",
        title: "Gripper drawings",
        group: { path: "Projects/Old ideas", picked: false, files: 36 },
      }),
      NOW,
      "gripper",
    );
    expect(r.meta).toBe("in Old ideas, removed with the folder · today 10:42");
    expect(r.key).toBe("e:a1:Old ideas/Gripper drawings.md");
    expect(r.path).toBe("Old ideas/Gripper drawings.md");
  });

  test("Chinese is marked as typed", () => {
    expect(marksOf("和设计组对了一下", searchTerms("设计"))).toEqual([[1, 3]]);
  });

  test("path:, #tag and empty words mark nothing of their own syntax", () => {
    expect(searchTerms("path:Projects #robots  gripper")).toEqual(["robots", "gripper"]);
  });

  test("marks join where they touch, and pieces cover the text exactly", () => {
    const p = pieces("Gripper gripper plan", [
      [0, 7],
      [8, 15],
      [5, 9],
    ]);
    expect(p).toEqual([
      { text: "Gripper gripper", mark: true },
      { text: " plan", mark: false },
    ]);
    expect(p.map((x) => x.text).join("")).toBe("Gripper gripper plan");
  });

  test("the foot counts the results", () => {
    expect(matchWords(1)).toBe("1 in the trash matches");
    expect(matchWords(3)).toBe("3 in the trash match");
  });
});

describe("grouping and order", () => {
  test("rows under their headings, newest first, a heading once", () => {
    const rows = [
      note({ id: "1", deletedAt: at(4, 10) }),
      note({ id: "2", deletedAt: at(4, 9) }),
      note({ id: "3", deletedAt: at(3, 18) }),
      note({ id: "4", deletedAt: new Date(2026, 10, 2).getTime() }),
    ].map((d) => deletionRow(d, NOW));
    expect(sections(rows, NOW).map((s) => [s.heading, s.rows.map((r) => r.id)])).toEqual([
      ["Today", ["1", "2"]],
      ["Yesterday", ["3"]],
      ["Earlier", ["4"]],
    ]);
  });

  test("an opened row is followed by its files, in the keys' order", () => {
    const folder = deletionRow(note({ id: "f", path: "Old ideas", folder: true }), NOW);
    const single = deletionRow(note({ id: "s" }), NOW);
    const files = [entryRow(note({ id: "f" }), { path: "Old ideas/A.md", private: false })];
    const entries = new Map([[folder.key, files]]);
    expect(visibleOrder([folder, single], new Set(), entries).map((r) => r.key)).toEqual([
      "d:f",
      "d:s",
    ]);
    expect(visibleOrder([folder, single], new Set(["d:f"]), entries).map((r) => r.key)).toEqual([
      "d:f",
      "e:f:Old ideas/A.md",
      "d:s",
    ]);
  });

  test("the Private chip with nothing typed keeps only what was private", () => {
    const rows = [note({ id: "1", private: true }), note({ id: "2" })].map((d) =>
      deletionRow(d, NOW),
    );
    expect(onlyPrivate(rows).map((r) => r.id)).toEqual(["1"]);
  });
});

describe("choosing several", () => {
  const order = ["a", "b", "c", "d"];
  test("one, then Cmd adds and takes away, then Shift takes a run from the anchor", () => {
    let c = choose({ keys: [] }, "b", "one", order);
    expect(c).toEqual({ keys: ["b"], anchor: "b" });
    c = choose(c, "d", "toggle", order);
    expect(c.keys).toEqual(["b", "d"]);
    c = choose(c, "d", "toggle", order);
    expect(c.keys).toEqual(["b"]);
    c = choose({ keys: ["b"], anchor: "b" }, "d", "range", order);
    expect(c.keys).toEqual(["b", "c", "d"]);
    c = choose(c, "a", "range", order);
    expect(c).toEqual({ keys: ["a", "b"], anchor: "b" });
  });

  test("whole deletions go back in one put-back; files of one group in one more", () => {
    const d1 = deletionRow(note({ id: "1" }), NOW);
    const d2 = deletionRow(note({ id: "2" }), NOW);
    const g = note({ id: "g", picked: true });
    const e1 = entryRow(g, { path: "R/a.md", private: false });
    const e2 = entryRow(g, { path: "R/b.md", private: false });
    expect(restoreInputs([d1, d2])).toEqual([{ id: "1", also: ["2"] }]);
    expect(restoreInputs([e1])).toEqual([{ id: "g", path: "R/a.md" }]);
    expect(restoreInputs([d1, e1, e2])).toEqual([
      { id: "1" },
      { id: "g", paths: ["R/a.md", "R/b.md"] },
    ]);
    // A file whose whole deletion is chosen too goes back with it, once.
    const whole = deletionRow(g, NOW);
    expect(restoreInputs([whole, e1])).toEqual([{ id: "g" }]);
  });

  test("the line names one, or counts", () => {
    const d1 = deletionRow(note({ id: "1", title: "Weekly plan" }), NOW);
    const d2 = deletionRow(note({ id: "2" }), NOW);
    expect(namesWords([d1])).toBe("Weekly plan");
    expect(namesWords([d1, d2])).toBe("2 notes");
    expect(namesWords([d1, deletionRow(note({ id: "3", path: "a.png" }), NOW)])).toBe("2 items");
  });
});

test("a daily note is known by its path; the forget command's path is quoted for the shell", () => {
  expect(isDailyNote("Daily/2026-12-04.md")).toBe(true);
  expect(isDailyNote("Projects/2026-12-04.md")).toBe(false);
  expect(shellQuote("Projects/Ann's plan.md")).toBe(`'Projects/Ann'\\''s plan.md'`);
});
