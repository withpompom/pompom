// Reading the vault's history for the Graph's times: a commit at a time, oldest first, with adds,
// edits, Pompom's own upkeep, deletions, renames (two notes swapping names too), merges against
// their first parent, and history rewritten underneath.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { parseWalk } from "../history/history.ts";
import { Timeline } from "./timeline.ts";

let dir: string;
let vault: string;
let ctx: Context;
let tl: Timeline;
const T0 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;

const git = (args: string[], author = "you", at = T0) => {
  const date = `@${Math.floor(at / 1000)} +0000`;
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
const commit = (day: number, author = "you") => {
  git(["add", "-A"], author, T0 + day * DAY);
  git(["commit", "-q", "--allow-empty", "-m", `day ${day}`], author, T0 + day * DAY);
};
const at = (day: number) => T0 + day * DAY;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-timeline-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  git(["init", "-q", "-b", "main"]);
  ctx = new Context({ vault, cacheDir: join(dir, "cache") });
  tl = new Timeline(join(dir, "cache"));
});
afterEach(() => {
  tl.close();
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the Graph's reading of history", () => {
  it("dates each note by the commit that made it and the last that edited it", async () => {
    put("A.md", "# A\n\nOne.\n");
    put("B.md", "# B\n\nTwo.\n");
    commit(0);
    put("A.md", "# A\n\nOne, changed.\n");
    commit(5);
    put("B.md", "# B\n\nTwo, kept in step.\n");
    commit(9, "pompom");
    const r = await tl.sync(ctx.history());
    expect(r).toEqual({ read: 3, restarted: false });
    expect(tl.began).toBe(at(0));
    const t = tl.times();
    expect(t.get("A.md")).toEqual({ made: at(0), arrived: at(0), edited: at(5) });
    // Pompom's own upkeep is not an edit.
    expect(t.get("B.md")).toEqual({ made: at(0), arrived: at(0), edited: at(0) });
    // Nothing new: nothing read.
    expect(await tl.sync(ctx.history())).toEqual({ read: 0, restarted: false });
  });

  it("follows renames, two notes swapping names included, and forgets deleted notes", async () => {
    put("A.md", "# A\n\nThe first note, with enough words to be followed.\n");
    put("B.md", "# B\n\nThe second note, quite different in its words.\n");
    put("C.md", "# C\n\nGone soon.\n");
    commit(0);
    put("D.md", "# D\n\nMade later.\n");
    commit(3);
    git(["mv", "A.md", "tmp.md"]);
    git(["mv", "B.md", "A.md"]);
    git(["mv", "tmp.md", "B.md"]);
    git(["rm", "-q", "C.md"]);
    mkdirSync(join(vault, "Folder"));
    git(["mv", "D.md", "Folder/D.md"]);
    commit(7);
    await tl.sync(ctx.history());
    const t = tl.times();
    expect(t.has("C.md")).toBe(false);
    expect(t.has("D.md")).toBe(false);
    expect(t.get("Folder/D.md")).toEqual({ made: at(3), arrived: at(7), edited: at(3) });
    expect(t.get("A.md")?.made).toBe(at(0));
    expect(t.get("B.md")?.made).toBe(at(0));
  });

  it("tells links kept in step by a rename from a real edit in the same commit", async () => {
    put("A.md", "# A\n");
    put("Cat.md", "# Cat\n");
    put("B.md", "# B\n\nSee [[A]] and [x](Cat.md).\n");
    put("C.md", "# C\n\nThe Cat sleeps.\n");
    commit(0);
    git(["mv", "A.md", "AA.md"]);
    git(["mv", "Cat.md", "Dog.md"]);
    put("B.md", "# B\n\nSee [[AA]] and [x](Dog.md).\n");
    put("C.md", "# C\n\nThe Dog sleeps.\n");
    commit(3);
    await tl.sync(ctx.history());
    const t = tl.times();
    // B's links were only pointed at the new names: upkeep.
    expect(t.get("B.md")?.edited).toBe(at(0));
    // C's words changed: an edit, though they name the note.
    expect(t.get("C.md")?.edited).toBe(at(3));
  });

  it("starts again from the first commit when history was rewritten", async () => {
    put("A.md", "# A\n");
    commit(0);
    put("A.md", "# A\n\nEdited.\n");
    commit(4);
    await tl.sync(ctx.history());
    expect(tl.times().get("A.md")?.edited).toBe(at(4));
    git(["commit", "-q", "--amend", "--reset-author", "-m", "rewritten"], "you", at(2));
    const r = await tl.sync(ctx.history());
    expect(r.restarted).toBe(true);
    expect(tl.times().get("A.md")?.edited).toBe(at(2));
  });

  it("reads a merge against its first parent", async () => {
    put("A.md", "# A\n");
    commit(0);
    git(["checkout", "-q", "-b", "side"]);
    put("Side.md", "# Side\n");
    commit(2);
    git(["checkout", "-q", "main"]);
    put("Main.md", "# Main\n");
    commit(3);
    git(["merge", "-q", "--no-ff", "-m", "merge", "side"], "you", at(5));
    await tl.sync(ctx.history());
    const t = tl.times();
    // The side branch's note arrives with the merge on the main line.
    expect(t.get("Side.md")?.made).toBe(at(5));
    expect(t.get("Main.md")?.made).toBe(at(3));
  });
});

describe("reading git's output", () => {
  it("reads names with spaces and tabs, and authors with spaces", () => {
    const h = "a".repeat(40);
    const out = Buffer.from(
      `\x01${h} 1700000000 another app\0\n:000000 100644 ${"0".repeat(40)} ${"1".repeat(40)} A\0a b\tc.md\0:100644 100644 ${"1".repeat(40)} ${"2".repeat(40)} R087\0old.md\0new name.md\0`,
    );
    expect(parseWalk(out)).toEqual([
      {
        commit: h,
        at: 1700000000000,
        author: "another app",
        changes: [
          { kind: "add", path: "a b\tc.md", now: "1".repeat(40) },
          {
            kind: "rename",
            path: "new name.md",
            from: "old.md",
            was: "1".repeat(40),
            now: "2".repeat(40),
          },
        ],
      },
    ]);
  });
});
