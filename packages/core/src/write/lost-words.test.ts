// Hunt W, lost words (docs/hunts-plan.md), at the vault's writer: a sync replacing the note while
// Pompom saves it. The writer's own tests change the file in place just before the rename; here
// the other version arrives as a sync brings it, a whole new file renamed over the note, at each
// step of the write in turn, and the question each time is where both versions are afterwards.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "./records.ts";
import { VaultWriter, WriteConflict, type WriteStep } from "./writer.ts";

let dir: string;
let root: string;
let cache: string;
const hash = (s: string) => sha256(Buffer.from(s));
const START = "# Note\n\nStart.\n";
const MINE = "# Note\n\nStart. And words of mine.\n";
const THEIRS = "# Note\n\nThe other computer's version.\n";
const disk = () => readFileSync(join(root, "Note.md"), "utf8");

/** Another app's save, as a sync makes it: a whole new file renamed over the note. */
function sync(text: string) {
  const tmp = join(dir, "from-sync.md");
  writeFileSync(tmp, text);
  renameSync(tmp, join(root, "Note.md"));
}
const mine = (writer: VaultWriter, lastCheck?: () => void) =>
  writer.write({
    path: "Note.md",
    content: MINE,
    expected: hash(START),
    author: "you",
    reason: "Edited",
    ...(lastCheck ? { lastCheck } : {}),
  });
/** The versions the note's recent saves can give back, as text. */
const recent = (writer: VaultWriter) =>
  writer.records.versions("Note.md").map((v) => writer.records.content(v.id)?.toString() ?? null);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-write-lost-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(root);
  writeFileSync(join(root, "Note.md"), START);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a sync replacing the note during a save", () => {
  it.each(["checked", "version-saved", "temp-written", "before-rename"] as WriteStep[])(
    "at %s: the save is refused as a conflict, the sync's version stays, and a save over it keeps it",
    (step) => {
      let done = false;
      const writer = new VaultWriter(new Vault(root), cache, {
        at: (s) => {
          if (s !== step || done) return;
          done = true;
          sync(THEIRS);
        },
      });
      try {
        expect(() => mine(writer)).toThrow(WriteConflict);
        expect(disk()).toBe(THEIRS);
        // Nothing of the refused save is left beside the note.
        expect(readdirSync(root)).toEqual(["Note.md"]);
        // Keep my version, once the other has been read: saved over it, and it is kept.
        writer.write({
          path: "Note.md",
          content: MINE,
          expected: hash(THEIRS),
          author: "you",
          reason: "Edited",
        });
        expect(disk()).toBe(MINE);
        expect(recent(writer)).toContain(THEIRS);
        expect(recent(writer)).toContain(START);
      } finally {
        writer.close();
      }
    },
  );

  // On Windows the writer still holds the new file open at this moment (its handle closes after
  // the checks), so another program cannot replace it then: the case does not arise there.
  it.skipIf(process.platform === "win32")(
    "just after the save is in place: the save is said to be changed since, and waits whole for its checkpoint",
    () => {
      let done = false;
      const writer = new VaultWriter(new Vault(root), cache, {
        at: (s) => {
          if (s !== "renamed" || done) return;
          done = true;
          sync(THEIRS);
        },
      });
      try {
        const r = mine(writer);
        expect(r.changedAfter).toBe(true);
        expect(disk()).toBe(THEIRS);
        // The save Pompom made is the one waiting for a checkpoint, with its bytes kept.
        const due = writer.records.due().find((d) => d.path === "Note.md");
        expect(due?.hash).toBe(hash(MINE));
        expect(writer.records.blob(hash(MINE)).toString()).toBe(MINE);
        expect(recent(writer)).toContain(START);
      } finally {
        writer.close();
      }
    },
  );
});

// The one moment left, known and not closed by the hunt: between the writer's last look at the
// note and the rename that puts the new file in place, nothing can hold the note still (a rename
// replaces whatever is there). A version another app renames into place in that moment is written
// over, and Pompom never read it, so it is in no recent save. The moment is wider than the
// writer's own few millionths of a second: while the other app's rename is under way (0.4 to 0.7
// ms on the reference Mac) the writer's look still sees the old file, and its own rename then
// waits its turn and lands on the new one. Measured with a second process as the other app
// (`pnpm bench:save-races`, 14 November 2026): 3 of 772 of its versions that Pompom replaced, over
// three runs, with a save every 20 to 180 ms against Pompom saving without a pause. Closing it
// needs the system's own exchange of two names (renamex_np with RENAME_SWAP on a Mac, renameat2
// with RENAME_EXCHANGE on Linux, ReplaceFile with a backup name on Windows), which Node does not
// offer: the file taken out could then be read, and kept. Marked `fails`: it says what a fix
// would have to hold, and turns red when one does.
describe("a sync during the caller's own last check", () => {
  it("is seen: the save is refused and the sync's version stays (Codex, 17 November 2026)", () => {
    const writer = new VaultWriter(new Vault(root), cache);
    try {
      // Put and Keep read a thread's sources there, long enough for another app's save to land.
      expect(() => mine(writer, () => sync(THEIRS))).toThrow(WriteConflict);
      expect(disk()).toBe(THEIRS);
    } finally {
      writer.close();
    }
  });
});

// A known risk of 0.1, named in CHANGELOG.md (7 December 2026, through Desk): owner Stream C, a
// fix proposal in the week of 11 January 2027.
describe("the moment between the last check and the rename (known risk in 0.1; owner Stream C, fix proposal week of 11 January 2027)", () => {
  it.fails("a version a sync puts in place in that moment is kept, or the save refused", () => {
    // The rename itself is the one place a test can stand in that moment (the caller's last check
    // was, until it moved before the writer's own checks, 17 November 2026).
    const writer = new VaultWriter(new Vault(root), cache, {
      rename: (from, to) => {
        sync(THEIRS);
        renameSync(from, to);
      },
    });
    try {
      let refused = false;
      try {
        mine(writer);
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
        refused = true;
      }
      expect(refused || disk() === THEIRS || recent(writer).includes(THEIRS)).toBe(true);
    } finally {
      writer.close();
    }
  });
});
