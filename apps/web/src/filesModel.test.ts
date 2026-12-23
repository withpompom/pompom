import { describe, expect, test } from "vitest";
import {
  ancestors,
  dayOfPath,
  type FlattenInput,
  type FolderT,
  filterRows,
  flatten,
  focusable,
  hasInside,
  jump,
  type ListingT,
  labelOf,
  type NoteT,
  openPanelLabel,
  parentOf,
  type RowT,
  stableMerge,
  step,
  todayKey,
  topFilesText,
  type Vis,
} from "./filesModel.ts";
import { tabForKey } from "./leftColumn.ts";

const note = (path: string, extra: Partial<NoteT> = {}): NoteT => ({
  kind: "note",
  path,
  title: path.replace(/^.*\//, "").replace(/\.md$/, ""),
  fileName: path.replace(/^.*\//, ""),
  aliases: [],
  modified: 0,
  openTasks: 0,
  changedToday: false,
  agentMade: false,
  pinned: false,
  embeds: [],
  ...extra,
});
const folder = (path: string): RowT => ({
  kind: "folder",
  path,
  name: path.replace(/^.*\//, ""),
  notes: 1,
  openTasks: 0,
  lastChange: null,
  changedToday: false,
  madeByPompom: false,
  locked: false,
  folded: false,
  pinned: false,
});
const listing = (rows: RowT[], extra: Partial<ListingT> = {}): ListingT => ({
  rows,
  noteCount: rows.length,
  otherFiles: { count: 0, groups: [], summary: "" },
  own: [],
  loading: false,
  ...extra,
});
const input = (
  listings: Record<string, ListingT>,
  extra: Partial<FlattenInput> = {},
): FlattenInput => ({
  listings: new Map(Object.entries(listings)),
  open: new Set(),
  toggled: new Set(),
  pins: [],
  today: "2026-10-14",
  ...extra,
});
const ids = (rows: Vis[]) => rows.map((r) => r.id);

describe("paths", () => {
  test("ancestors run from the top down; a day note is found by its path", () => {
    expect(ancestors("a/b/c.md")).toEqual(["a", "a/b"]);
    expect(ancestors("c.md")).toEqual([]);
    expect(dayOfPath("Daily/2026-10-14.md")).toEqual(["2026", "10", "14"]);
    expect(dayOfPath("Daily/Notes.md")).toBeUndefined();
    expect(dayOfPath("Other/2026-10-14.md")).toBeUndefined();
  });

  test("today is this Mac's own day, written as the daily notes are", () => {
    expect(todayKey(new Date(2026, 9, 4, 23, 59))).toBe("2026-10-04");
  });
});

describe("the tree's rows", () => {
  test("the top shows Pinned first, then the vault, the AGENTS note's own row, and Trash last; Pompom's own pompom.yaml has no row (29 November 2026: Settings opens it)", () => {
    const rows = flatten(
      input(
        {
          "": listing([folder("Robotics"), note("Alpha.md")], {
            own: ["AGENTS.md", "pompom.yaml", "Private/pins.yaml"],
            trash: { count: 2, newest: 1 },
          }),
        },
        { pins: [{ path: "Alpha.md", kind: "note", title: "Alpha", gone: false }] },
      ),
    );
    expect(ids(rows)).toEqual([
      "g:pinned",
      "p:Alpha.md",
      "g:vault",
      "f:Robotics",
      "n:Alpha.md",
      "own:AGENTS.md",
      "trash",
    ]);
    // Named as the note is, never by its file name (docs/agent-guidelines-plan.md, section 3).
    const own = rows.find((r) => r.id === "own:AGENTS.md");
    expect(own).toMatchObject({ name: "AGENTS", guidelines: true });
  });

  test("files at the top have one quiet row above Trash that opens the top's page; none without them (29 November 2026: a drop at the top seemed lost)", () => {
    const files = {
      count: 2,
      groups: [
        { type: "image", count: 1 },
        { type: "html", count: 1 },
      ],
      summary: "",
    };
    const rows = flatten(
      input({
        "": listing([note("Alpha.md")], { otherFiles: files, trash: { count: 1, newest: 1 } }),
      }),
    );
    expect(ids(rows)).toEqual(["g:vault", "n:Alpha.md", "top-files", "trash"]);
    expect(rows.find((r) => r.id === "top-files")).toMatchObject({ kind: "top-files", count: 2 });
    expect(topFilesText(2)).toBe("2 files at the top");
    // Typing to jump finds it by its words, not its count.
    expect(labelOf(rows.find((r) => r.id === "top-files") as Vis)).toBe("Files at the top");
    const one = flatten(input({ "": listing([], { otherFiles: { ...files, count: 1 } }) }));
    expect(ids(one)).toContain("top-files");
    expect(topFilesText(1)).toBe("1 file at the top");
    const none = flatten(input({ "": listing([note("Alpha.md")]) }));
    expect(ids(none)).not.toContain("top-files");
  });

  test("an open folder shows its rows, a closed one does not, and one not read yet says it is opening", () => {
    const top = listing([folder("Robotics")]);
    const closed = flatten(input({ "": top }));
    expect(ids(closed)).not.toContain("n:Robotics/World models.md");
    const reading = flatten(input({ "": top }, { open: new Set(["Robotics"]) }));
    expect(reading.find((r) => r.id === "h:Robotics")).toMatchObject({
      kind: "hint",
      text: "Opening…",
    });
    const open = flatten(
      input(
        { "": top, Robotics: listing([note("Robotics/World models.md")]) },
        { open: new Set(["Robotics"]) },
      ),
    );
    const at = open.findIndex((r) => r.id === "n:Robotics/World models.md");
    expect(open[at]).toMatchObject({ depth: 1 });
  });

  test("an open folder with nothing in it says so; one gone from the disk has no row, even if this tab emptied it (29 November 2026: Files always matches the disk)", () => {
    const rows = flatten(
      input({ "": listing([folder("Empty")]), Empty: listing([]) }, { open: new Set(["Empty"]) }),
    );
    expect(ids(rows)).toContain("f:Empty");
    expect(rows.find((r) => r.id === "h:Empty")).toMatchObject({ text: "Nothing here yet" });
    const gone = flatten(
      input({ "": listing([]), Empty: listing([]) }, { open: new Set(["Empty"]) }),
    );
    expect(ids(gone)).not.toContain("f:Empty");
    expect(ids(gone)).not.toContain("h:Empty");
  });

  test("files a note embeds are not listed under it (15 November 2026: still distracting)", () => {
    const e = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        path: `Attachments/p${i}.png`,
        name: `p${i}.png`,
        type: "picture",
        shared: i === 0,
      }));
    const two = [note("Few.md", { embeds: e(2) }), note("Many.md", { embeds: e(5) })];
    const rows = flatten(input({ "": listing(two) }));
    const notesAndFiles = (r: Vis[]) => ids(r).filter((i) => /^[ne]:/.test(i));
    expect(notesAndFiles(rows)).toEqual(["n:Few.md", "n:Many.md"]);
    expect(rows.find((r) => r.id === "n:Many.md")).toMatchObject({ hasEmbeds: false, open: false });
    // Not even when an old toggle asks for them.
    const asked = flatten(input({ "": listing(two) }, { toggled: new Set(["e:Many.md"]) }));
    expect(notesAndFiles(asked)).toEqual(["n:Few.md", "n:Many.md"]);
  });

  test("lists no files: no quiet row of a folder's other files, and none opened by an old toggle; they are on the folder's page (note-files plan, 13.1)", () => {
    const l = listing([note("A.md")], {
      otherFiles: { count: 5, groups: [], summary: "4 pictures, 1 PDF" },
    });
    const rows = flatten(input({ "": l }, { toggled: new Set(["x:"]) }));
    expect(ids(rows).filter((id) => id.startsWith("x:") || id.startsWith("i:"))).toEqual([]);
    expect(rows.map(labelOf)).not.toContain("4 pictures, 1 PDF");
  });

  test("a folder of files only has nothing to open under it; one with notes somewhere inside has", () => {
    const files = { ...folder("Attachments"), notes: 0 } as FolderT;
    const notes = folder("Research") as FolderT;
    expect(hasInside({ row: files })).toBe(false);
    expect(hasInside({ row: notes })).toBe(true);
    // Opened (its page shown), it still lists nothing under it.
    const rows = flatten(
      input(
        { "": listing([files, notes]), Attachments: listing([]) },
        { open: new Set(["Attachments"]) },
      ),
    );
    expect(rows.find((r) => r.id === "f:Attachments")).toMatchObject({ open: false });
    expect(ids(rows)).not.toContain("h:Attachments");
  });

  test("a page that is not the last ends in a More row that stands for the next page", () => {
    const rows = flatten(input({ "": listing([note("A.md")], { next: "k" }) }));
    expect(rows.find((r) => r.kind === "more")).toMatchObject({ folder: "" });
  });
});

describe("Daily", () => {
  const days = [
    "Daily/2025-12-31.md",
    "Daily/2026-09-30.md",
    "Daily/2026-10-01.md",
    "Daily/2026-10-14.md",
    "Daily/2026-10-13.md",
  ].map((p, i) => note(p, { openTasks: i }));
  const rows = flatten(
    input({ "": listing([folder("Daily")]), Daily: listing(days) }, { open: new Set(["Daily"]) }),
  );

  test("today comes first, then years, then months, newest first; this year and month are open, the rest closed", () => {
    const under = ids(rows).slice(ids(rows).indexOf("f:Daily") + 1);
    expect(under).toEqual([
      "n:Daily/2026-10-14.md",
      "v:Daily/2026",
      "v:Daily/2026-10",
      "n:Daily/2026-10-13.md",
      "n:Daily/2026-10-01.md",
      "v:Daily/2026-09",
      "v:Daily/2025",
    ]);
    expect(rows.find((r) => r.id === "n:Daily/2026-10-14.md")).toMatchObject({ today: true });
    expect(rows.find((r) => r.id === "v:Daily/2026-10")).toMatchObject({
      name: "October 2026",
      openTasks: 2 + 4,
      open: true,
    });
  });

  test("years and months count open tasks, as a folder does, not notes; today's are on its own row only (22 October 2026)", () => {
    const tasks = (id: string) =>
      (rows.find((r) => r.id === id) as { openTasks?: number } | undefined)?.openTasks;
    // 2026-09-30 has 1, 2026-10-01 has 2, today (2026-10-14) has 3, 2026-10-13 has 4.
    expect(tasks("v:Daily/2026")).toBe(1 + 2 + 4);
    expect(tasks("v:Daily/2026-10")).toBe(2 + 4);
    expect(tasks("v:Daily/2026-09")).toBe(1);
    expect(tasks("v:Daily/2025")).toBe(0);
  });

  test("a year or month opened or closed against its default comes back as the user left it", () => {
    const left = flatten(
      input(
        { "": listing([folder("Daily")]), Daily: listing(days) },
        { open: new Set(["Daily"]), toggled: new Set(["v:Daily/2026-09", "v:Daily/2026-10"]) },
      ),
    );
    expect(ids(left)).toContain("n:Daily/2026-09-30.md");
    expect(ids(left)).not.toContain("n:Daily/2026-10-13.md");
  });
});

describe("the filter", () => {
  test("matches stay inside the folders that hold them, each folder once", () => {
    const rows = filterRows(
      [note("A/B/one.md"), note("A/B/two.md"), note("A/three.md"), note("top.md")],
      {
        loading: false,
        has: true,
      },
    );
    expect(ids(rows)).toEqual([
      "mf:A",
      "mf:A/B",
      "n:A/B/one.md",
      "n:A/B/two.md",
      "n:A/three.md",
      "n:top.md",
      "m:filter",
    ]);
    expect(rows.find((r) => r.id === "n:A/B/one.md")).toMatchObject({ depth: 2 });
  });
});

describe("the keys", () => {
  const rows = flatten(
    input(
      {
        "": listing([
          folder("Robotics"),
          folder("Research"),
          note("Reading list.md"),
          note("Zeta.md"),
        ]),
        Robotics: listing([note("Robotics/Arm.md")]),
      },
      { open: new Set(["Robotics"]) },
    ),
  );
  const at = (id: string) => rows.findIndex((r) => r.id === id);

  test("arrows step over group labels and hints, and stay put at the ends", () => {
    expect(rows[step(rows, -1, 1)]?.id).toBe("f:Robotics");
    expect(step(rows, 0, -1)).toBe(0);
    const last = rows.length - 1;
    expect(step(rows, last, 1)).toBe(last);
    expect(focusable(rows[0] as Vis)).toBe(false);
  });

  test("Left goes to the parent row", () => {
    expect(rows[parentOf(rows, at("n:Robotics/Arm.md"))]?.id).toBe("f:Robotics");
    expect(parentOf(rows, at("f:Robotics"))).toBe(-1);
  });

  test("typing jumps to the next row that starts with it, round the end; a repeated letter steps among them", () => {
    expect(rows[jump(rows, "re", 0)]?.id).toBe("f:Research");
    expect(rows[jump(rows, "rea", at("f:Research"))]?.id).toBe("n:Reading list.md");
    // From the last row, it wraps to the first match.
    expect(rows[jump(rows, "z", at("n:Zeta.md"))]?.id).toBe("n:Zeta.md");
    expect(rows[jump(rows, "r", at("f:Robotics"))]?.id).toBe("f:Research");
    expect(rows[jump(rows, "rr", at("f:Robotics"))]?.id).toBe("f:Research");
    expect(jump(rows, "nothing", 0)).toBe(-1);
    // Chinese names jump too.
    const zh = flatten(input({ "": listing([note("世界模型.md"), note("机器人.md")]) }));
    expect(zh[jump(zh, "机", 0)]?.id).toBe("n:机器人.md");
  });
});

describe("a refresh", () => {
  const n = (p: string, t = p) => ({ path: p, t });

  test("keeps the rows where they were, with fresh data, puts new ones after their neighbour and drops the gone", () => {
    const old = [n("b", "old b"), n("a"), n("d")];
    const fresh = [n("a"), n("b", "new b"), n("c"), n("d"), n("e")];
    expect(stableMerge(old, fresh)).toEqual([n("b", "new b"), n("c"), n("a"), n("d"), n("e")]);
  });

  test("a row that sorts first is put first only when it is new", () => {
    expect(stableMerge([n("m"), n("z")], [n("a"), n("m"), n("z")]).map((r) => r.path)).toEqual([
      "a",
      "m",
      "z",
    ]);
  });

  test("a title edited while typing goes on does not re-sort the rows", () => {
    // "Zebra" was renamed "Aardvark" by an edit; its row stays where it was.
    const old = [n("Mango.md"), n("Zebra.md")];
    const fresh = [n("Aardvark.md"), n("Mango.md")];
    expect(stableMerge(old, fresh).map((r) => r.path)).toEqual(["Aardvark.md", "Mango.md"]);
    const same = [n("Mango.md", "m2"), n("Zebra.md", "z2")];
    expect(stableMerge(old, same).map((r) => r.path)).toEqual(["Mango.md", "Zebra.md"]);
  });
});

describe("the column's keys", () => {
  const press = (init: Partial<KeyboardEvent>) =>
    tabForKey({
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      ...init,
    } as KeyboardEvent);

  test("Cmd or Ctrl with the backslash shows Files, with the apostrophe Contents", () => {
    expect(press({ key: "\\", metaKey: true })).toBe("files");
    expect(press({ key: "\\", ctrlKey: true })).toBe("files");
    expect(press({ key: "'", metaKey: true })).toBe("contents");
  });

  test("never with Shift or Alt, never bare, never while an input method composes", () => {
    expect(press({ key: "\\" })).toBeUndefined();
    expect(press({ key: "\\", metaKey: true, shiftKey: true })).toBeUndefined();
    expect(press({ key: "\\", metaKey: true, altKey: true })).toBeUndefined();
    expect(press({ key: "'", metaKey: true, isComposing: true })).toBeUndefined();
    expect(press({ key: "e", metaKey: true })).toBeUndefined();
  });
});

test("a filter that names days keeps its daily notes first, newest first, then the rest by path", () => {
  const rows = filterRows(
    [
      note("Oct plans.md"),
      note("Daily/2026-10-24.md", { why: "day" }),
      note("Daily/2026-10-23.md", { why: "day" }),
      note("Archive/Oct.md"),
    ],
    { loading: false, has: false },
  );
  expect(
    rows.map((r) => (r.kind === "note" ? r.row.path : `${r.kind}:${"path" in r ? r.path : ""}`)),
  ).toEqual([
    "match-folder:Daily",
    "Daily/2026-10-24.md",
    "Daily/2026-10-23.md",
    "match-folder:Archive",
    "Archive/Oct.md",
    "Oct plans.md",
  ]);
});

test("a text match in Daily after the day section, past another folder, sits under a Daily heading of its own, with unique ids (Codex review of steps 3 and 4)", () => {
  const rows = filterRows(
    [
      note("Daily/2026-10-24.md", { why: "day" }),
      note("Archive/Oct.md"),
      note("Daily/Oct thoughts.md"),
    ],
    { loading: false, has: false },
  );
  expect(
    rows.map((r) => (r.kind === "note" ? r.row.path : `${r.kind}:${"path" in r ? r.path : ""}`)),
  ).toEqual([
    "match-folder:Daily",
    "Daily/2026-10-24.md",
    "match-folder:Archive",
    "Archive/Oct.md",
    "match-folder:Daily",
    "Daily/Oct thoughts.md",
  ]);
  const ids = rows.map((r) => r.id);
  expect(new Set(ids).size).toBe(ids.length);
});

describe("opening a file from outside the vault", () => {
  test("nothing of it is in the vault's tree: its list is on Desk (8 November 2026)", () => {
    const rows = flatten(input({ "": listing([]) }));
    expect(ids(rows)[0]).toBe("g:vault");
    expect(ids(rows)).not.toContain("g:opened");
  });
  test("the words say on this Mac only on a Mac", () => {
    expect(openPanelLabel("MacIntel")).toBe("Open a file or folder on this Mac…");
    expect(openPanelLabel("Win32")).toBe("Open a file or folder…");
    expect(openPanelLabel("Linux x86_64")).toBe("Open a file or folder…");
  });
});
