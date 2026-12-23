// Hunt W, lost words (docs/hunts-plan.md), for Any Markdown file: a file outside the vault is
// shared with the app it belongs to, so two saves at once, a conflict copy beside it and another
// app's version landing between Pompom's saves are its everyday. Its recovery is Earlier saves
// alone (no git history), so each attack asks: can every version Pompom wrote, or wrote over, be
// had back from there or from the file?
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EarlierSaves } from "./earlier.ts";
import { OpenedConflict, readOpened, saveOpened } from "./writer.ts";

let dir: string;
let file: string;
let earlier: EarlierSaves;
const START = "# Readme\n\nStart.\n";
const MINE = "# Readme\n\nStart. Words of mine, saved by Pompom.\n";
const THEIRS = "# Readme\n\nThe other app's version.\n";
const NEXT = "# Readme\n\nThe other app's version. And more of mine.\n";

/** Another app's save, as an editor or a sync makes it: a whole new file renamed over the old one. */
function anotherApp(text: string, at = file) {
  const tmp = join(dir, "from-another-app.md");
  writeFileSync(tmp, text);
  renameSync(tmp, at);
}
/** Save as the editor does: over the version it read, by its hash. */
const save = (text: string, read: string, o: Partial<Parameters<typeof saveOpened>[3]> = {}) =>
  saveOpened(file, Buffer.from(text), readOpenedHash(read), { earlier, ...o });
const readOpenedHash = (text: string) => {
  // The hash the page was given when it read this text (readOpened's own).
  const tmp = join(dir, "hash-of.md");
  writeFileSync(tmp, text);
  try {
    return readOpened(tmp).hash;
  } finally {
    rmSync(tmp);
  }
};
const disk = () => readFileSync(file, "utf8");
/** Every version Earlier saves can give back, as text. */
const kept = () => earlier.list(file).map((v) => earlier.bytes(file, v.id)?.toString() ?? "");

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-opened-lost-")));
  mkdirSync(join(dir, "files"));
  file = join(dir, "files", "Readme.md");
  writeFileSync(file, START);
  earlier = new EarlierSaves(join(dir, "cache"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("an opened file saved from two places at once", () => {
  it("two saves over one version: the first is made, the second refused whole, and the version replaced is kept", () => {
    save("# Readme\n\nStart. From tab A.\n", START);
    expect(() => save("# Readme\n\nStart. From tab B.\n", START)).toThrow(OpenedConflict);
    expect(disk()).toBe("# Readme\n\nStart. From tab A.\n");
    expect(kept()).toEqual([START]);
    // The second, once it has read the first: saved, and the first is kept.
    save("# Readme\n\nStart. From tab A. From tab B.\n", "# Readme\n\nStart. From tab A.\n");
    expect(kept().sort()).toEqual([START, "# Readme\n\nStart. From tab A.\n"].sort());
  });

  it("a conflict copy appearing beside the file changes nothing of the file or its save", () => {
    writeFileSync(join(dir, "files", "Readme 2.md"), THEIRS);
    writeFileSync(join(dir, "files", "Readme (conflicted copy).md"), THEIRS);
    save(MINE, START);
    expect(disk()).toBe(MINE);
    expect(readFileSync(join(dir, "files", "Readme 2.md"), "utf8")).toBe(THEIRS);
    expect(readFileSync(join(dir, "files", "Readme (conflicted copy).md"), "utf8")).toBe(THEIRS);
    expect(kept()).toEqual([START]);
  });

  it("a sync that moves the file aside and puts another version in its place: the save is refused, and both versions are there", () => {
    const copy = join(dir, "files", "Readme (conflicted copy).md");
    renameSync(file, copy);
    anotherApp(THEIRS);
    expect(() => save(MINE, START)).toThrow(OpenedConflict);
    expect(disk()).toBe(THEIRS);
    expect(readFileSync(copy, "utf8")).toBe(START);
  });
});

describe("another app replacing the file during a save", () => {
  it.each(["beforeCopy", "afterCopy", "beforeRename", "beforeTry"] as const)(
    "at %s: the save is refused whole, and the other app's version stays",
    (moment) => {
      let done = false;
      let refused: unknown;
      try {
        save(MINE, START, {
          [moment]: () => {
            if (done) return;
            done = true;
            anotherApp(THEIRS);
          },
        });
      } catch (error) {
        refused = error;
      }
      // Refused as changed, or as moved (the name now leads to another file): either way whole.
      expect((refused as Error | undefined)?.name).toMatch(/^(OpenedConflict|ReachMoved)$/);
      expect(disk()).toBe(THEIRS);
      // The version Pompom meant to replace was kept first, as for any save; the file was not.
      expect(kept()).toEqual([START]);
      // Beside the file: nothing, or Pompom's own temporary copy, which the next save in the
      // folder sweeps once it is a minute old. (Seen at beforeCopy: the copy then holds the other
      // app's text, so it is not known as Pompom's and is left for the sweep. A trace for a
      // while, never a lost word; said in the hunt's report.)
      for (const name of readdirSync(join(dir, "files")))
        expect(name).toMatch(/^(Readme\.md|\.Readme\.md\.pompom-[0-9a-f]{16}\.tmp)$/);
    },
  );
});

// FOUND, fixed (finding 8, decided 14 November 2026: each save is
// held aside, and joins Earlier saves only when the next save finds another app's version in its
// place). The plan says of an
// opened file that "every version the file had is recoverable" (docs/markdown-reader-plan.md,
// Undo and recovery). Earlier saves keeps only the text each save of Pompom's replaces. A save of
// Pompom's that another app then writes over was never replaced by Pompom, so it is kept nowhere:
// once Pompom saves again (having read the other app's version, as the editor does when nothing
// is unsaved), the words of the first save are in neither the file nor Earlier saves. The same
// shape as the vault's finding (history/lost-words.test.ts), without git behind it.
describe("a save another app wrote over, then saved over again by Pompom", () => {
  it("Pompom's own save can still be had back from Earlier saves", () => {
    save(MINE, START);
    anotherApp(THEIRS);
    save(NEXT, THEIRS);
    expect(disk()).toBe(NEXT);
    // What is kept today: the two versions Pompom's saves replaced.
    expect(kept()).toContain(START);
    expect(kept()).toContain(THEIRS);
    // What is not: the first save itself.
    expect(kept()).toContain(MINE);
  });

  it("two saves at once never take away each other's held copy (Codex)", () => {
    const X = START;
    const Y = "# Readme\n\nThe second process's save.\n";
    const W = "# Readme\n\nThe first process's save, late.\n";
    const Z = "# Readme\n\nAnother app's, over the second.\n";
    // Both processes read X and keep it; the second holds and writes Y; the first, late, holds W
    // and then finds the file changed.
    earlier.keep(file, Buffer.from(X));
    earlier.keep(file, Buffer.from(X));
    earlier.made(file, Buffer.from(Y));
    earlier.made(file, Buffer.from(W));
    // Another app writes over Y; Pompom's next save keeps what it replaces, and Y with it.
    earlier.keep(file, Buffer.from(Z));
    expect(kept()).toContain(Y);
  });

  it("a save whose own copy cannot be held is not made: the file is as it was (Codex)", () => {
    const made = earlier.made.bind(earlier);
    earlier.made = () => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    };
    try {
      expect(() => save(MINE, START)).toThrow("could not keep a copy of this save");
      expect(disk()).toBe(START);
    } finally {
      earlier.made = made;
    }
    save(MINE, START);
    expect(disk()).toBe(MINE);
  });

  it("a save nobody wrote over is not listed twice, and the one on disk is not listed at all", () => {
    save(MINE, START);
    expect(kept()).toEqual([START]);
    save(NEXT, MINE);
    expect(kept().sort()).toEqual([START, MINE].sort());
    expect(readdirSync(join(dir, "cache", "opened-saves")).length).toBeGreaterThan(0);
  });
});
