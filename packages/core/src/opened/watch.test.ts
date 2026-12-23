// The watcher of opened files (markdown-reader-plan, Grants and Editing): only grants in use, at
// most so many files in all, changes told by grant id once they settle, hidden files ignored.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { platform } from "../platform/platform.ts";
import { closeGrant, makeGrant } from "./grants.ts";
import type { OwnPlaces } from "./places.ts";
import { OpenedWatcher } from "./watch.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT = "0123456789abcdef";
let dir: string;
let own: OwnPlaces;
let watcher: OpenedWatcher | undefined;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-watch-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "project", "docs"), { recursive: true });
  mkdirSync(join(dir, "project", ".git"), { recursive: true });
  writeFileSync(join(dir, "project", "README.md"), "# Project\n");
  writeFileSync(join(dir, "project", "docs", "Guide.md"), "# Guide\n");
  mkdirSync(join(dir, "other"));
  writeFileSync(join(dir, "other", "Notes.md"), "# Notes\n");
  writeFileSync(join(dir, "other", "Todo.md"), "# Todo\n");
  own = {
    home: realpathSync.native(userInfo().homedir),
    vault: join(dir, "vault"),
    cache: join(dir, "cache"),
    machine: join(dir, "machine"),
    backups: join(dir, "Pompom Backups"),
    drop: join(dir, "drop"),
  };
});
afterEach(() => {
  watcher?.stop();
  watcher = undefined;
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

/** Long enough for a change that is told at all to be told and settled: for what must not be told. */
const settle = () => new Promise((r) => setTimeout(r, 600));
/**
 * Waited for, not timed: on a busy machine the system tells a change late (12 December 2026;
 * packages/server/src/watcher.test.ts). The 1 second budget is measured elsewhere, by the benches.
 */
const soon = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 25 });
/**
 * A watch that hears. On a Mac what changes in a new watch's first moments is thrown away, never told
 * late (docs/watcher-start-plan.md), so a change is made again until one is told; then, once quiet,
 * what that told is set aside. A change made once after this must be told.
 */
const hearing = async (change: () => void, ...seen: string[][]) => {
  if (platform().watchStartsDeaf) {
    let last = 0;
    await vi.waitFor(
      () => {
        if (seen[0]?.length) return;
        if (Date.now() - last >= 500) {
          last = Date.now();
          change();
        }
        throw new Error("the watch has told nothing yet");
      },
      { timeout: 10_000, interval: 25 },
    );
  }
  let before = -1;
  while (before !== (seen[0]?.length ?? 0)) {
    before = seen[0]?.length ?? 0;
    await settle();
  }
  for (const s of seen) s.length = 0;
};
/** A watch's own events, made by hand. */
const inner = (w: OpenedWatcher, grant: string) =>
  (
    w as unknown as {
      watched: Map<string, { watcher: { emit(e: string, ...x: unknown[]): void } }>;
    }
  ).watched.get(grant)?.watcher;

describe("watching opened files", () => {
  it("tells a change under a folder in use by its grant, and not a hidden file's", async () => {
    const told: string[] = [];
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      (g) => told.push(g),
    );
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    // Not watched until it is used.
    writeFileSync(join(dir, "project", "docs", "Guide.md"), "# Before\n");
    await settle();
    expect(told).toEqual([]);
    expect(watcher.use(g.id)).toBe(true);
    expect(watcher.count()).toBe(2);
    await hearing(
      () => writeFileSync(join(dir, "project", "README.md"), "# Project, again\n"),
      told,
    );
    writeFileSync(join(dir, "project", ".git", "HEAD"), "ref\n");
    await settle();
    expect(told).toEqual([]);
    writeFileSync(join(dir, "project", "docs", "Guide.md"), "# Guide, edited elsewhere\n");
    await soon(() => expect(told).toContain(g.id));
    await settle();
    expect(new Set(told)).toEqual(new Set([g.id]));
    // Two changes close together are told once: by hand, since a busy system may tell them apart.
    told.length = 0;
    inner(watcher, g.id)?.emit("change", "change", join("docs", "Guide.md"));
    inner(watcher, g.id)?.emit("change", "change", "README.md");
    await soon(() => expect(told).toEqual([g.id]));
    await settle();
    expect(told).toEqual([g.id]);
  });

  it("watches one opened file, and stops when it is closed or idle", async () => {
    const told: string[] = [];
    let now = 1_000;
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      (g) => told.push(g),
      {
        idleMs: 100,
        now: () => now,
      },
    );
    const g = makeGrant(VAULT, {
      kind: "file",
      path: join(dir, "other", "Notes.md"),
      by: "cli",
    }).grant;
    expect(watcher.use(g.id)).toBe(true);
    await hearing(() => writeFileSync(join(dir, "other", "Notes.md"), "# Notes, again\n"), told);
    // Its neighbour is not what was opened.
    writeFileSync(join(dir, "other", "Todo.md"), "# Todo, edited\n");
    await settle();
    expect(told).toEqual([]);
    writeFileSync(join(dir, "other", "Notes.md"), "# Notes, edited\n");
    await soon(() => expect(told).toContain(g.id));
    now += 500;
    watcher.sweep();
    expect(watcher.watching(g.id)).toBe(false);
    expect(watcher.use(g.id)).toBe(true);
    watcher.close(g.id);
    expect(watcher.watching(g.id)).toBe(false);
    // A grant closed is never watched again.
    closeGrant(VAULT, g.id);
    expect(watcher.use(g.id)).toBe(false);
  });

  it("a watch that fails is let go and told as lost (the Dock menu judges again); stop tells nothing", () => {
    const lost: string[] = [];
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      () => {},
      { lost: (g) => lost.push(g) },
    );
    const g = makeGrant(VAULT, {
      kind: "file",
      path: join(dir, "other", "Notes.md"),
      by: "cli",
    }).grant;
    expect(watcher.use(g.id)).toBe(true);
    inner(watcher, g.id)?.emit("error", new Error("gone"));
    expect(watcher.watching(g.id)).toBe(false);
    expect(lost).toEqual([g.id]);
    expect(watcher.use(g.id)).toBe(true);
    watcher.stop();
    expect(lost).toEqual([g.id]);
  });

  it("keeps to the limit on files watched in all", () => {
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      () => {},
      { max: 2 },
    );
    const a = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    const b = makeGrant(VAULT, { kind: "folder", path: join(dir, "other"), by: "cli" }).grant;
    expect(watcher.use(a.id)).toBe(true);
    expect(watcher.use(b.id)).toBe(false);
    watcher.close(a.id);
    expect(watcher.use(b.id)).toBe(true);
  });

  it("holds at the first event, tells a folder moved in whatever its name, and not another kind of file (Codex review 3)", async () => {
    const told: string[] = [];
    const touched: string[] = [];
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      (g) => told.push(g),
      { touched: (g) => touched.push(g) },
    );
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    expect(watcher.use(g.id)).toBe(true);
    await hearing(
      () => writeFileSync(join(dir, "project", "README.md"), "# Project, again\n"),
      told,
      touched,
    );
    writeFileSync(join(dir, "project", "notes.txt"), "not shown\n");
    await settle();
    expect(touched).toEqual([]);
    expect(told).toEqual([]);
    // A folder with a dot in its name, moved in with Markdown inside.
    mkdirSync(join(dir, "staging"));
    writeFileSync(join(dir, "staging", "New.md"), "# New\n");
    renameSync(join(dir, "staging"), join(dir, "project", "docs.v2"));
    await soon(() => expect(told).toContain(g.id));
    expect(touched.length).toBeGreaterThan(0);
  });

  it("counts every Markdown file the watch covers, .gitignored too, and lets go of a folder grown past the room (Codex review 3)", async () => {
    writeFileSync(join(dir, "project", ".gitignore"), "drafts/\n");
    mkdirSync(join(dir, "project", "drafts"));
    writeFileSync(join(dir, "project", "drafts", "Draft.md"), "# Draft\n");
    const told: string[] = [];
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      (g) => told.push(g),
      { max: 4 },
    );
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    expect(watcher.use(g.id)).toBe(true);
    expect(watcher.count()).toBe(3);
    await hearing(
      () => writeFileSync(join(dir, "project", "README.md"), "# Project, again\n"),
      told,
    );
    watcher.sweep();
    expect(watcher.watching(g.id)).toBe(true);
    writeFileSync(join(dir, "project", "Four.md"), "# Four\n");
    writeFileSync(join(dir, "project", "Five.md"), "# Five\n");
    await soon(() => {
      watcher?.sweep();
      expect(watcher?.watching(g.id)).toBe(false);
    });
  });

  it("counts Markdown in hidden folders too, which the recursive watch covers (Codex review 4)", () => {
    mkdirSync(join(dir, "project", ".archive"));
    for (const n of ["a", "b", "c"])
      writeFileSync(join(dir, "project", ".archive", `${n}.md`), "x\n");
    watcher = new OpenedWatcher(
      VAULT,
      () => own,
      () => {},
      { max: 4 },
    );
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    // README, docs/Guide and three hidden: five, past the room of four.
    expect(watcher.use(g.id)).toBe(false);
  });
});
