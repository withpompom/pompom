import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  FIND_CAP,
  FIND_SHOWN,
  FoundIds,
  folderOfRow,
  leftOut,
  PageLimits,
  parseFound,
  QUERY_MAX,
  ROW_ID_MS,
  ROW_IDS_MAX,
  rowsOf,
  type Spawn,
  SpotlightFinder,
  shortFolder,
  spotlightQuery,
} from "./find.ts";
import type { OwnPlaces } from "./places.ts";

const home = "/Users/person";
const drive = `${home}/Library/Mobile Documents/com~apple~CloudDocs`;
const own: OwnPlaces = {
  home,
  vault: "/Users/person/Pompom",
  cache: "/Users/person/Library/Application Support/Pompom/vaults/abc",
  machine: "/Users/person/Library/Application Support/Pompom",
  backups: "/Users/person/Pompom Backups",
  drop: `${drive}/Pompom Inbox`,
};

/** One of Spotlight's records, as `mdfind -0 -attr … -attr …` prints it. */
const record = (path: string, used = "(null)", changed = "(null)", type = "(null)") =>
  `${path}   kMDItemLastUsedDate = ${used}   kMDItemContentModificationDate = ${changed}   kMDItemContentType = ${type}\0`;

/** The value Spotlight is asked to match, out of the whole query. */
const matchedValue = (q: string | undefined) =>
  /^\(kMDItemFSName == "\*(.*)\*"cd\)/.exec(q ?? "")?.[1];

describe("On this Mac: Spotlight's query (markdown-reader-plan, Finding and choosing files, 1)", () => {
  it("takes the user's words as plain text, escaping what Spotlight reads specially", () => {
    expect(matchedValue(spotlightQuery('say "hi"'))).toBe('say \\"hi\\"');
    expect(matchedValue(spotlightQuery("a\\b"))).toBe("a\\\\b");
    expect(matchedValue(spotlightQuery("*star?"))).toBe("\\*star\\?");
    expect(matchedValue(spotlightQuery("$time.today"))).toBe("\\$time.today");
    // A quote cannot end the value early and add a clause of its own.
    const q = spotlightQuery('x") || (kMDItemFSName == "*') as string;
    expect(matchedValue(q)).toBe('x\\") || (kMDItemFSName == \\"\\*');
  });

  it("keeps Chinese, mixed words and spaces, and drops line breaks and other controls", () => {
    expect(matchedValue(spotlightQuery("笔记 plan"))).toBe("笔记 plan");
    expect(matchedValue(spotlightQuery("a\nb\tc\u0000d"))).toBe("a b c d");
  });

  it("asks nothing for empty words or words over the limit", () => {
    expect(spotlightQuery("")).toBeUndefined();
    expect(spotlightQuery("  \n ")).toBeUndefined();
    expect(spotlightQuery("a".repeat(QUERY_MAX))).toBeDefined();
    expect(spotlightQuery("a".repeat(QUERY_MAX + 1))).toBeUndefined();
  });

  it("asks for Markdown files and folders, never packages", () => {
    const q = spotlightQuery("plan") as string;
    for (const e of ["md", "markdown", "mdown", "mkd"]) expect(q).toContain(`"*.${e}"c`);
    expect(q).toContain('kMDItemContentType == "public.folder"');
    expect(q).toContain('kMDItemContentTypeTree != "com.apple.package"');
  });
});

describe("On this Mac: reading Spotlight's answer", () => {
  it("reads each record from the right, so odd names stay whole", () => {
    const out = [
      record("/Users/person/a.md", "2026-11-01 10:00:00 +0000", "2026-11-02 09:30:00 +0100"),
      record("/Users/person/tab\there.md"),
      record("/Users/person/new\nline.md"),
      record("/Users/person/three   spaces   kMDItemLastUsedDate = x.md"),
    ].join("");
    expect(parseFound(out)).toEqual([
      {
        path: "/Users/person/a.md",
        used: Date.parse("2026-11-01T10:00:00Z"),
        changed: Date.parse("2026-11-02T08:30:00Z"),
      },
      { path: "/Users/person/tab\there.md" },
      { path: "/Users/person/new\nline.md" },
      { path: "/Users/person/three   spaces   kMDItemLastUsedDate = x.md" },
    ]);
  });

  it("drops a record not in Spotlight's shape, and a half record at the end", () => {
    const out = `not a record\0${record("/Users/person/ok.md")}/Users/person/cut.md   kMDItem`;
    expect(parseFound(out)).toEqual([{ path: "/Users/person/ok.md" }]);
    expect(
      parseFound(
        "relative.md   kMDItemLastUsedDate = (null)   kMDItemContentModificationDate = (null)   kMDItemContentType = (null)\0",
      ),
    ).toEqual([]);
  });
});

describe("On this Mac: folders by Spotlight's own type", () => {
  it("takes a folder named like a Markdown file as a folder, and a file as a file", () => {
    const found = parseFound(
      record("/Users/person/notes.md", "(null)", "(null)", "public.folder") +
        record("/Users/person/plan.md", "(null)", "(null)", "net.daringfireball.markdown"),
    );
    expect(found).toEqual([
      { path: "/Users/person/notes.md", folder: true },
      { path: "/Users/person/plan.md", folder: false },
    ]);
    expect(rowsOf(found, own).map((r) => [r.name, r.folder])).toEqual([
      ["notes.md", true],
      ["plan.md", false],
    ]);
  });
});

describe("On this Mac: the places left out of the rows", () => {
  it("leaves out the vault, Pompom's own places and what holds them", () => {
    expect(leftOut("/Users/person/Pompom/Plan.md", own, false)).toBe(true);
    expect(leftOut("/Users/person/Pompom", own, true)).toBe(true);
    expect(leftOut("/Users/person/Pompom Backups/x.md", own, false)).toBe(true);
    expect(leftOut(`${drive}/Pompom Inbox/n.md`, own, false)).toBe(true);
  });

  it("leaves out hidden folders, node_modules, packages and other files", () => {
    expect(leftOut("/Users/person/.config/notes.md", own, false)).toBe(true);
    expect(leftOut("/Users/person/.Trash", own, true)).toBe(true);
    expect(leftOut("/Users/person/code/node_modules/x/README.md", own, false)).toBe(true);
    expect(leftOut("/Applications/Notes.app", own, true)).toBe(true);
    expect(leftOut("/Users/person/Tools/Thing.app/Contents/README.md", own, false)).toBe(true);
    expect(leftOut("/Users/person/Docs/Report.pages", own, true)).toBe(true);
    expect(leftOut("/Users/person/notes.txt", own, false)).toBe(true);
  });

  it("leaves out everything outside the home folder, and ~/Library apart from iCloud Drive below its top", () => {
    expect(leftOut("/Volumes/Disk/a.md", own, false)).toBe(true);
    expect(leftOut("/Users/other/a.md", own, false)).toBe(true);
    expect(leftOut("/Users/person/Library/Containers/x/a.md", own, false)).toBe(true);
    expect(leftOut("/Users/person/Library/CloudStorage/Dropbox/a.md", own, false)).toBe(true);
    expect(leftOut(drive, own, true)).toBe(true);
    expect(leftOut(`${drive}/Writing/a.md`, own, false)).toBe(false);
    expect(leftOut(`${drive}/Writing`, own, true)).toBe(false);
  });

  it("keeps ordinary Markdown files and folders in the home folder, Chinese names included", () => {
    expect(leftOut("/Users/person/project/docs/README.md", own, false)).toBe(false);
    expect(leftOut("/Users/person/Documents/笔记/计划.markdown", own, false)).toBe(false);
    expect(leftOut("/Users/person/project", own, true)).toBe(false);
  });
});

describe("On this Mac: the rows", () => {
  it("shortens folders to the home folder or iCloud Drive", () => {
    expect(shortFolder("/Users/person/project/docs", home)).toBe("~/project/docs");
    expect(shortFolder(home, home)).toBe("~");
    expect(shortFolder(drive, home)).toBe("iCloud Drive");
    expect(shortFolder(`${drive}/Writing`, home)).toBe("iCloud Drive/Writing");
  });

  it("drops left-out places, sorts by the later of used and changed, and keeps eight", () => {
    const found = [
      { path: "/Users/person/old.md", changed: 1 },
      { path: "/Users/person/Pompom/note.md", changed: 99 },
      { path: "/Users/person/used.md", used: 50, changed: 2 },
      { path: "/Users/person/project", changed: 40 },
      ...Array.from({ length: 10 }, (_, i) => ({ path: `/Users/person/n${i}.md` })),
    ];
    const rows = rowsOf(found, own);
    expect(rows).toHaveLength(FIND_SHOWN);
    expect(rows.slice(0, 3)).toEqual([
      { path: "/Users/person/used.md", name: "used.md", folder: false, when: 50 },
      { path: "/Users/person/project", name: "project", folder: true, when: 40 },
      { path: "/Users/person/old.md", name: "old.md", folder: false, when: 1 },
    ]);
    expect(rows.some((r) => r.path.startsWith("/Users/person/Pompom/"))).toBe(false);
  });

  it("works out the folder a row opens: a folder's own, a file's folder", () => {
    expect(folderOfRow({ path: "/Users/person/project", folder: true })).toBe(
      "/Users/person/project",
    );
    expect(folderOfRow({ path: "/Users/person/project/a.md", folder: false })).toBe(
      "/Users/person/project",
    );
  });
});

/** A stand-in for mdfind: its stdout is written by the test, and what it was asked is kept. */
function standIn() {
  const runs: { program: string; args: string[]; child: FakeChild }[] = [];
  const spawn: Spawn = (program, args) => {
    const child = new FakeChild();
    runs.push({ program, args, child });
    return child as unknown as ChildProcess;
  };
  return { runs, spawn };
}

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  killed = false;
  signals: (string | undefined)[] = [];
  kill(signal?: string) {
    this.killed = true;
    this.signals.push(signal);
    return true;
  }
  /** Spotlight prints `out` and ends with `code`. */
  answer(out: string, code = 0) {
    this.stdout.write(Buffer.from(out));
    setImmediate(() => {
      this.exitCode = code;
      this.emit("close", code);
    });
  }
}

const tick = () => new Promise((r) => setImmediate(r));

describe("On this Mac: asking Spotlight", () => {
  it("runs /usr/bin/mdfind with no shell, the query as one argument, only in the home folder", async () => {
    const { runs, spawn } = standIn();
    const finder = new SpotlightFinder({ spawn });
    const p = finder.find('a "b" c', home);
    const run = runs[0];
    expect(run?.program).toBe("/usr/bin/mdfind");
    expect(run?.args.slice(0, 3)).toEqual(["-0", "-onlyin", home]);
    expect(run?.args.at(-1)).toBe(spotlightQuery('a "b" c'));
    run?.child.answer(record("/Users/person/a b c.md"));
    expect(await p).toEqual({
      found: [{ path: "/Users/person/a b c.md" }],
      more: false,
      spotlight: "ok",
    });
  });

  it("asks nothing for empty words", async () => {
    const { runs, spawn } = standIn();
    expect(await new SpotlightFinder({ spawn }).find("  ", home)).toEqual({
      found: [],
      more: false,
      spotlight: "ok",
    });
    expect(runs).toHaveLength(0);
  });

  it("stops at 300 matches, says there are more, and ends Spotlight", async () => {
    const { runs, spawn } = standIn();
    const p = new SpotlightFinder({ spawn }).find("read", home);
    const out = Array.from({ length: FIND_CAP + 20 }, (_, i) =>
      record(`/Users/person/read${i}.md`),
    ).join("");
    runs[0]?.child.stdout.write(Buffer.from(out));
    const r = await p;
    if (r === "stale") throw new Error("stale");
    expect(r.found).toHaveLength(FIND_CAP);
    expect(r.more).toBe(true);
    expect(runs[0]?.child.killed).toBe(true);
  });

  it("says Spotlight did not answer when it cannot start, fails, or prints nothing and fails", async () => {
    const throwing: Spawn = () => {
      throw new Error("ENOENT");
    };
    expect(await new SpotlightFinder({ spawn: throwing }).find("x", home)).toMatchObject({
      spotlight: "off",
    });
    const a = standIn();
    const pa = new SpotlightFinder({ spawn: a.spawn }).find("x", home);
    a.runs[0]?.child.emit("error", new Error("spawn failed /Users/person/secret"));
    expect(await pa).toMatchObject({ found: [], spotlight: "off" });
    const b = standIn();
    const pb = new SpotlightFinder({ spawn: b.spawn }).find("x", home);
    b.runs[0]?.child.answer("", 1);
    expect(await pb).toMatchObject({ found: [], spotlight: "off" });
  });

  it("says no match when Spotlight answers with nothing", async () => {
    const { runs, spawn } = standIn();
    const p = new SpotlightFinder({ spawn }).find("nothing", home);
    runs[0]?.child.answer("", 0);
    expect(await p).toEqual({ found: [], more: false, spotlight: "ok" });
  });

  it("says Spotlight was too slow past its time, and ends it", async () => {
    const { runs, spawn } = standIn();
    const p = new SpotlightFinder({ spawn, timeout: 20 }).find("x", home);
    // What arrived before the time ran out is partial, so none of it is shown.
    runs[0]?.child.stdout.write(Buffer.from(record("/Users/person/early.md")));
    expect(await p).toEqual({ found: [], more: false, spotlight: "slow" });
    expect(runs[0]?.child.killed).toBe(true);
  });

  it("makes a process that does not stop when asked stop a second later, and leaves one that did", async () => {
    const { runs, spawn } = standIn();
    const finder = new SpotlightFinder({ spawn });
    const deaf = finder.find("pl", home);
    const heard = finder.find("pla", home);
    expect(await deaf).toBe("stale");
    finder.find("plan", home);
    // The second ended when asked.
    runs[1]?.child.answer("", 0);
    await new Promise((r) => setTimeout(r, 1100));
    expect(runs[0]?.child.signals).toEqual([undefined, "SIGKILL"]);
    expect(runs[1]?.child.signals[0]).toBeUndefined();
    expect(runs[1]?.child.signals).not.toContain("SIGKILL");
    finder.stop();
    expect(await heard).toBe("stale");
  });

  it("starts no new Spotlight while two are still stopping, says so, and ends them all as the server stops", async () => {
    const { runs, spawn } = standIn();
    const finder = new SpotlightFinder({ spawn });
    const a = finder.find("p", home);
    const b = finder.find("pl", home);
    // Neither has closed when the third is asked: it asks nothing and says Spotlight did not answer.
    expect(await finder.find("pla", home)).toEqual({ found: [], more: false, spotlight: "slow" });
    expect(await a).toBe("stale");
    expect(await b).toBe("stale");
    expect(runs).toHaveLength(2);
    finder.stop();
    expect(runs[0]?.child.signals).toContain("SIGKILL");
    expect(runs[1]?.child.signals).toContain("SIGKILL");
    // Once they close, finds start again.
    for (const r of runs) r.child.answer("", 0);
    await tick();
    await tick();
    const d = finder.find("plan", home);
    expect(runs).toHaveLength(3);
    runs[2]?.child.answer(record("/Users/person/plan.md"));
    expect(await d).toMatchObject({ found: [{ path: "/Users/person/plan.md" }] });
  });

  it("runs one query at a time: a new one stops the one before, whose answer is dropped", async () => {
    const { runs, spawn } = standIn();
    const finder = new SpotlightFinder({ spawn });
    const first = finder.find("pl", home);
    const second = finder.find("plan", home);
    expect(runs[0]?.child.killed).toBe(true);
    expect(await first).toBe("stale");
    runs[0]?.child.answer(record("/Users/person/pl.md"));
    runs[1]?.child.answer(record("/Users/person/plan.md"));
    expect(await second).toMatchObject({ found: [{ path: "/Users/person/plan.md" }] });
    // The server stopping ends a search still running.
    const third = finder.find("x", home);
    finder.stop();
    expect(runs[2]?.child.killed).toBe(true);
    expect(await third).toBe("stale");
    await tick();
  });
});

describe("On this Mac: the rows' ids", () => {
  it("names a row only for its own session, for 30 seconds", () => {
    let now = 1000;
    const ids = new FoundIds(() => now);
    const row = { path: "/Users/person/a.md", folder: false };
    const id = ids.add("s1", row);
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(ids.get("s1", id)).toEqual(row);
    expect(ids.get("s2", id)).toBeUndefined();
    expect(ids.get("s1", "/Users/person/a.md")).toBeUndefined();
    expect(ids.get("s1", "unknown")).toBeUndefined();
    now += ROW_ID_MS;
    expect(ids.get("s1", id)).toBeUndefined();
  });

  it("keeps at most 50, the oldest going first", () => {
    const ids = new FoundIds(() => 0);
    const first = ids.add("s", { path: "/Users/person/0.md", folder: false });
    let last = first;
    for (let i = 1; i <= ROW_IDS_MAX; i++)
      last = ids.add("s", { path: `/Users/person/${i}.md`, folder: false });
    expect(ids.get("s", first)).toBeUndefined();
    expect(ids.get("s", last)).toEqual({ path: `/Users/person/${ROW_IDS_MAX}.md`, folder: false });
  });
});

describe("On this Mac: limits on the page", () => {
  it("refuses a seventh panel in a minute, and any while one shows", () => {
    let now = 0;
    const limits = new PageLimits(() => now);
    expect(limits.takePanel()).toBe(true);
    expect(limits.takePanel()).toBe(false);
    limits.panelDone();
    for (let i = 0; i < 5; i++) {
      now += 1000;
      expect(limits.takePanel()).toBe(true);
      limits.panelDone();
    }
    now += 1000;
    expect(limits.takePanel()).toBe(false);
    now = 60_001;
    expect(limits.takePanel()).toBe(true);
  });

  it("refuses an eleventh find in a second", () => {
    let now = 0;
    const limits = new PageLimits(() => now);
    for (let i = 0; i < 10; i++) expect(limits.takeFind()).toBe(true);
    expect(limits.takeFind()).toBe(false);
    now = 1000;
    expect(limits.takeFind()).toBe(true);
  });
});
