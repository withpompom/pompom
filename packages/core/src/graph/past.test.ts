// The vault as it was, read from history for the time slider: links resolved as written against the
// notes of the day (a link written before its note existed, an alias, a rename, two notes swapping
// names, a deletion), history rewritten underneath, reading in slices, and what an outside route may
// see: only versions public when saved, of notes shown now, followed only where that can be shown.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { Vault } from "../vault/vault.ts";
import { HIDE_LINES, type PastDay, PastGraph, scopedDay } from "./past.ts";

let dir: string;
let vault: string;
let ctx: Context;
let past: PastGraph;
const T0 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const at = (day: number) => T0 + day * DAY;
const NOW = at(400);

const git = (args: string[], author = "you", when = T0) => {
  const date = `@${Math.floor(when / 1000)} +0000`;
  const r = spawnSync("git", args, {
    cwd: vault,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: "a@pompom.invalid",
      GIT_COMMITTER_NAME: "Pompom",
      GIT_COMMITTER_EMAIL: "c@pompom.invalid",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const move = (from: string, to: string) => {
  mkdirSync(dirname(join(vault, to)), { recursive: true });
  git(["mv", from, to]);
};
/** Commit everything as it is; with `record`, give it a privacy record as Pompom would. */
const commit = async (
  day: number,
  o: { record?: boolean; moves?: [string, string][]; author?: string } = {},
) => {
  git(["add", "-A"], o.author ?? "you", at(day));
  git(["commit", "-q", "--allow-empty", "-m", `day ${day}`], o.author ?? "you", at(day));
  const id = git(["rev-parse", "HEAD"]);
  if (o.record !== false) await ctx.history().privacy.recordNow(id, o.moves);
  return id;
};

/** Shown now to an outside route: what is outside the Private folder and not tagged secret. */
let privateNow = new Set<string>();
const shown = (p: string) => !p.startsWith("Private/") && !privateNow.has(p);
const hidden = () =>
  new Set(
    new Vault(vault)
      .notes()
      .map((f) => f.path)
      .filter((p) => !shown(p)),
  );
const sync = (o: { budgetMs?: number; now?: number } = {}) =>
  past.sync(ctx.history(), { hidden, now: NOW, ...o });

const names = (d: PastDay) => d.notes.map((n) => n.path);
const links = (d: PastDay) => {
  const path = new Map(d.notes.map((n) => [n.nid, n.path]));
  return d.links.map(([a, b]) => `${path.get(a)} → ${path.get(b)}`).sort();
};
const owner = (day: number) => past.day(past.seqAt(at(day) + DAY), (p) => !shown(p));
const outside = (day: number) => scopedDay(past.candidates(), at(day) + DAY, shown);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-past-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  git(["init", "-q", "-b", "main"]);
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  past = new PastGraph(join(dir, "cache"));
  privateNow = new Set();
});
afterEach(() => {
  past.close();
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the vault as it was", () => {
  it("resolves each link against the notes of the day, so a link written early begins when its note does", async () => {
    put("A.md", "# A\n\nSee [[B]] and [[Bee]].\n");
    await commit(0);
    put("B.md", "# B\n");
    await commit(3);
    put("C.md", "---\naliases: [Bee]\n---\n# C\n");
    await commit(5);
    expect((await sync()).done).toBe(true);
    expect(links(owner(1))).toEqual([]);
    expect(links(owner(3))).toEqual(["A.md → B.md"]);
    expect(links(owner(6))).toEqual(["A.md → B.md", "A.md → C.md"]);
    expect(names(owner(1))).toEqual(["A.md"]);
    expect(past.progress()).toMatchObject({ done: true, began: at(0), through: at(5) });
    // Before the first commit: nothing yet.
    expect(past.seqAt(at(-1))).toBe(0);
  });

  it("follows renames, two notes swapping names included, and keeps deleted notes on their days", async () => {
    put("A.md", "# A\n\nSee [[B]].\n");
    put("B.md", "# B\n\nThe second note, with enough words for git to follow it.\n");
    put("C.md", "# C\n\nThe third note, quite different in what it says.\n");
    put("D.md", "# D\n\nGone soon.\n");
    await commit(0);
    git(["mv", "B.md", "tmp.md"]);
    git(["mv", "C.md", "B.md"]);
    git(["mv", "tmp.md", "C.md"]);
    git(["rm", "-q", "D.md"]);
    // Git sees two notes edited; Pompom's record says they swapped names.
    await commit(4, {
      moves: [
        ["B.md", "C.md"],
        ["C.md", "B.md"],
      ],
    });
    await sync();
    const before = owner(1);
    const after = owner(5);
    const nid = (d: PastDay, p: string) => d.notes.find((n) => n.path === p)?.nid;
    // The note that was B is now at C: the same note.
    expect(nid(after, "C.md")).toBe(nid(before, "B.md"));
    expect(nid(after, "B.md")).toBe(nid(before, "C.md"));
    expect(before.notes.find((n) => n.path === "B.md")?.now).toBe("C.md");
    // A's [[B]] now reaches the note that was C, which took the name.
    expect(links(after)).toEqual(["A.md → B.md"]);
    expect(after.links[0]?.[1]).toBe(nid(before, "C.md"));
    // D was there on day 1, and is gone now.
    expect(before.notes.find((n) => n.path === "D.md")?.now).toBeNull();
    expect(names(after)).not.toContain("D.md");
    // An outside route follows them too: the moves were recorded.
    expect(outside(1).notes.map((n) => [n.path, n.now])).toEqual([
      ["A.md", "A.md"],
      ["B.md", "C.md"],
      ["C.md", "B.md"],
    ]);
  });

  it("keeps a link through a rename when the links were kept in step", async () => {
    put("A.md", "# A\n\nSee [[B]].\n");
    put("B.md", "# B\n\nEnough words for git to follow this note when it moves.\n");
    await commit(0);
    move("B.md", "Folder/Bee.md");
    put("A.md", "# A\n\nSee [[Bee]].\n");
    await commit(2, { moves: [["B.md", "Folder/Bee.md"]] });
    await sync();
    expect(links(owner(1))).toEqual(["A.md → B.md"]);
    expect(links(owner(3))).toEqual(["A.md → Folder/Bee.md"]);
    // One link all along, not one ended and another begun.
    const edges = past.db.prepare("select from_seq, to_seq from edges").all();
    expect(edges).toEqual([{ from_seq: 1, to_seq: null }]);
  });

  it("starts again from the first commit when history was rewritten", async () => {
    put("A.md", "# A\n");
    await commit(0);
    put("B.md", "# B\n\n[[A]]\n");
    await commit(4);
    await sync();
    expect(links(owner(5))).toEqual(["B.md → A.md"]);
    git(["reset", "-q", "--hard", "HEAD~1"]);
    put("C.md", "# C\n");
    await commit(6);
    const r = await sync();
    expect(r.restarted).toBe(true);
    expect(names(owner(7))).toEqual(["A.md", "C.md"]);
    expect(links(owner(7))).toEqual([]);
  });

  it("reads on from where the last read stopped", async () => {
    for (let i = 0; i < 5; i++) {
      put(`N${i}.md`, `# N${i}\n\n[[N${i - 1}]]\n`);
      await commit(i);
    }
    expect((await sync()).read).toBe(5);
    expect(links(owner(10))).toHaveLength(4);
    put("N5.md", "# N5\n\n[[N4]]\n");
    await commit(6);
    expect((await sync()).read).toBe(1);
    expect(links(owner(10))).toHaveLength(5);
  });

  it("ends the note at a path another note is moved onto", async () => {
    put("A.md", "# A\n\nThe one that moves.\n");
    put("B.md", "# B\n\nThe one that goes.\n");
    put("C.md", "# C\n\n[[B]]\n");
    await commit(0);
    git(["rm", "-q", "B.md"]);
    git(["mv", "A.md", "B.md"]);
    await commit(3, { moves: [["A.md", "B.md"]] });
    await sync();
    expect(names(owner(5))).toEqual(["B.md", "C.md"]);
    expect(names(outside(5))).toEqual(["B.md", "C.md"]);
    const old = owner(1).notes.find((n) => n.path === "B.md");
    expect(old?.now).toBeNull();
  });

  it("finds a markdown link by its decoded name, Chinese and spaces included", async () => {
    put("A.md", "# A\n\n[x](My%20Note.md) [y](%E4%B8%AD%E6%96%87.md)\n");
    await commit(0);
    put("My Note.md", "# My Note\n");
    put("中文.md", "# 中文\n");
    await commit(2);
    await sync();
    expect(links(owner(3))).toEqual(["A.md → My Note.md", "A.md → 中文.md"]);
    expect(links(outside(3))).toEqual(links(owner(3)));
  });

  it("does not wait for a commit dated ahead of the clock", async () => {
    put("A.md", "# A\n");
    await commit(0);
    put("B.md", "# B\n");
    await commit(500, { record: false });
    expect(await sync()).toMatchObject({ read: 2, done: true });
  });

  it("waits for the privacy record of a commit just made", async () => {
    put("A.md", "# A\n");
    await commit(0);
    put("B.md", "# B\n");
    await commit(1, { record: false });
    // Made a moment ago with no record yet: left for the next read.
    expect(await past.sync(ctx.history(), { hidden, now: at(1) + 1000 })).toMatchObject({
      read: 1,
      done: false,
    });
    // Long after, it is read as it is: not known to be public.
    expect((await sync()).done).toBe(true);
    expect(owner(2).notes.find((n) => n.path === "B.md")?.private).toBe(true);
  });
});

describe("a vault saved every few seconds", () => {
  it("reads to its tip when a commit's record was written between the listing and the walk", async () => {
    put("A.md", "# A\n");
    await commit(0);
    put("B.md", "# B\n");
    const late = await commit(1, { record: false });
    const history = ctx.history();
    const privacy = history.privacy as { listing: () => Promise<Map<string, string[]>> };
    const listing = privacy.listing.bind(privacy);
    let calls = 0;
    // Its record lands just after the records are listed, as a save's does.
    privacy.listing = async () => {
      const m = await listing();
      if (++calls === 1) await history.privacy.recordNow(late);
      return m;
    };
    expect(await past.sync(history, { hidden, now: at(1) + 1000 })).toMatchObject({
      read: 2,
      done: true,
    });
    expect(owner(2).notes.find((n) => n.path === "B.md")?.private).toBe(false);
  });
});

describe("what an outside route may see of the past", () => {
  it("shows only versions public when saved, of notes shown now", async () => {
    put("A.md", "# A\n\n[[B]] [[S]]\n");
    put("B.md", "# B\n");
    put("S.md", "---\ntags: [secret]\n---\n# S\n");
    put("Private/P.md", "# P\n\n[[A]]\n");
    put("U.md", "# U\n");
    await commit(0);
    put("U.md", "# U\n\nChanged in a commit with no record.\n");
    await commit(3, { record: false });
    put("S.md", "# S\n\nNo longer secret.\n");
    await commit(4);
    await sync();
    // Pompom's own screens: everything, private ones marked.
    const mine = owner(1);
    expect(names(mine)).toEqual(["A.md", "B.md", "Private/P.md", "S.md", "U.md"]);
    expect(mine.notes.filter((n) => n.private).map((n) => n.path)).toEqual([
      "Private/P.md",
      "S.md",
    ]);
    // An outside route: S was secret then, P is private.
    expect(names(outside(1))).toEqual(["A.md", "B.md", "U.md"]);
    expect(links(outside(1))).toEqual(["A.md → B.md"]);
    // U's version of day 3 has no record: not known to be public.
    expect(names(outside(3))).toEqual(["A.md", "B.md"]);
    // S is public from day 4, and A's link to it shows.
    expect(names(outside(5))).toEqual(["A.md", "B.md", "S.md"]);
    expect(links(outside(5))).toEqual(["A.md → B.md", "A.md → S.md"]);
  });

  it("withholds a note that is private now, and one whose descent cannot be shown", async () => {
    put("A.md", "# A\n\nA note with words enough for git to follow it anywhere.\n");
    put("B.md", "# B\n\nAnother note, with words enough for git to follow it too.\n");
    put("C.md", "# C\n");
    await commit(0);
    // Moved outside Pompom, with no record of the move: git's guess is not enough.
    move("A.md", "Elsewhere/A.md");
    await commit(2);
    // Moved by Pompom, recorded: followed.
    move("B.md", "Kept/B.md");
    await commit(3, { moves: [["B.md", "Kept/B.md"]] });
    privateNow = new Set(["C.md"]);
    await sync();
    expect(names(owner(1))).toEqual(["A.md", "B.md", "C.md"]);
    expect(names(outside(1))).toEqual(["B.md"]);
    expect(outside(1).notes[0]?.now).toBe("Kept/B.md");
    expect(names(outside(4))).toEqual(["Elsewhere/A.md", "Kept/B.md"]);
  });

  it("does not show an older note under a new one that took its path", async () => {
    put("A.md", "# A\n\nThe first A, which is moved away.\n");
    put("Other.md", "# Other\n");
    await commit(0);
    // Another app: A moved into the Private folder, and a new A made in its place.
    move("A.md", "Private/A.md");
    put("A.md", "# A\n\nA new note.\n");
    await commit(2, { author: "Another app" });
    await sync();
    expect(names(outside(1))).toEqual(["Other.md"]);
    expect(names(outside(3))).toEqual(["A.md", "Other.md"]);
    // Pompom's own screens keep the path's line.
    expect(names(owner(1))).toEqual(["A.md", "Other.md"]);
  });

  it("follows a note by its id across a move git cannot see", async () => {
    put("A.md", "---\nid: n-1\n---\n# A\n\nShort.\n");
    put("B.md", "# B\n");
    await commit(0);
    move("A.md", "Moved/A2.md");
    put("Moved/A2.md", "---\nid: n-1\n---\n# A2\n\nShort.\n");
    put("B.md", "# B\n\nAlso changed.\n");
    await commit(2, { author: "Another app" });
    await sync();
    expect(outside(1).notes.find((n) => n.path === "A.md")?.now).toBe("Moved/A2.md");
  });

  it("does not follow a note id that another note carries too", async () => {
    put("A.md", "---\nid: n-1\n---\n# A\n\nThe original.\n");
    put("Other.md", "# Other\n");
    await commit(0);
    // Another app: A moved into the Private folder, a changed copy with the same id left at A.
    move("A.md", "Private/A.md");
    put("A.md", "---\nid: n-1\n---\n# A\n\nA copy, changed.\n");
    await commit(2, { author: "Another app" });
    await sync();
    expect(names(outside(1))).toEqual(["Other.md"]);
    expect(names(outside(3))).toEqual(["A.md", "Other.md"]);
  });

  it("follows a note id across a deletion and an addition git does not pair", async () => {
    put("A.md", "---\nid: n-7\n---\n# A\n\nShort.\n");
    await commit(0);
    git(["rm", "-q", "A.md"]);
    put(
      "Far/Elsewhere.md",
      "---\nid: n-7\n---\n# Elsewhere\n\nAll of it written again, nothing like before at all.\n",
    );
    await commit(2, { author: "Another app" });
    await sync();
    expect(owner(1).notes[0]?.now).toBe("Far/Elsewhere.md");
    expect(outside(1).notes.map((n) => n.now)).toEqual(["Far/Elsewhere.md"]);
  });

  it("follows no recorded move whose source has two destinations", async () => {
    put("Old.md", "# Old\n\nWords enough for git to follow this note when it moves.\n");
    await commit(0);
    move("Old.md", "B.md");
    await commit(2, {
      moves: [
        ["Old.md", "Private/A.md"],
        ["Old.md", "B.md"],
      ],
    });
    await sync();
    expect(names(outside(1))).toEqual([]);
    expect(names(outside(3))).toEqual(["B.md"]);
  });

  it("shows only the links written in the version shown, whatever the commits' dates", async () => {
    put("A.md", "# A\n");
    put("B.md", "# B\n");
    await commit(1);
    put("A.md", "---\ntags: [secret]\n---\n# A\n\n[[B]]\n");
    await commit(5);
    put("A.md", "---\ntags: [secret]\n---\n# A\n");
    await commit(10);
    // Public again, in a commit dated before the others (a clock put right).
    put("A.md", "# A\n\nPublic again.\n");
    await commit(2);
    await sync();
    expect(links(outside(6))).toEqual([]);
  });

  it("resolves links among what it may see, so a hidden note never takes a link", async () => {
    put("A.md", "# A\n\n[[X]]\n");
    put("X.md", "---\ntags: [secret]\n---\n# X\n");
    put("Notes/X.md", "# X\n");
    await commit(0);
    await sync();
    expect(links(owner(1))).toEqual(["A.md → X.md"]);
    expect(links(outside(1))).toEqual(["A.md → Notes/X.md"]);
  });

  it("changes what it answers from only when what it may see changes", async () => {
    put("A.md", "# A\n");
    put("Private/P.md", "# P\n");
    await commit(0);
    await sync();
    const gen = past.publicGen;
    put("Private/P.md", "# P\n\nEdited.\n");
    await commit(1);
    await sync();
    expect(past.publicGen).toBe(gen);
    put("A.md", "# A\n\nEdited.\n");
    await commit(2);
    await sync();
    expect(past.publicGen).not.toBe(gen);
  });
});

describe("hiding a note's lines", () => {
  it("goes through lines_tip, one note at a time, never every line that may be seen", () => {
    const plan = (
      past.db.prepare(`explain query plan ${HIDE_LINES}`).all("a.md") as { detail: string }[]
    ).map((r) => r.detail);
    expect(plan.join(" | ")).toMatch(/USING INDEX lines_tip \(tip=\?\)/);
    // Quick at scale: 2,000 hidden notes among 100,000 lines.
    const add = past.db.prepare("insert into lines(sid, tip, hash, ok) values (?, ?, 'h', ?)");
    past.db.transaction(() => {
      for (let i = 0; i < 100_000; i++) add.run(1_000_000 + i, `bulk/${i}.md`, i % 10 ? 1 : 0);
    })();
    const hide = past.db.prepare(HIDE_LINES);
    const t = performance.now();
    past.db.transaction(() => {
      for (let i = 0; i < 2000; i++) hide.run(`bulk/${i * 7}.md`);
    })();
    expect(performance.now() - t).toBeLessThan(500);
    expect(
      (past.db.prepare("select ok from lines where tip = 'bulk/7.md'").get() as { ok: number }).ok,
    ).toBe(0);
  });
});

it("a past read by an older reader of notes is as if never read, for a route that only reads", () => {
  const cache = join(dir, "older");
  mkdirSync(cache);
  const old = new PastGraph(cache);
  const now = PastGraph.peek(cache);
  expect(now).not.toBeNull();
  now?.close();
  old.db.pragma("user_version = 2");
  old.close();
  expect(PastGraph.peek(cache)).toBeNull();
});
