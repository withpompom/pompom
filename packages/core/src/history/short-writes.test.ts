// Hunt W, lost words (docs/hunts-plan.md): a disk that takes only part of what it is given in one
// call, as a nearly full disk or a network folder may. The vault's writer and the opened files'
// writer finish such a write (write/writer.ts; opened/short-writes.test.ts); here the same is
// asked of history, where a checkpoint cut short would be a version nobody can read back.
// writeSync here writes at most seven bytes a call.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const writeSync = (
    fd: number,
    buf: Buffer | string,
    off?: number,
    len?: number,
    pos?: number,
  ) => {
    // Text is turned to bytes first, so a short write of it is short in bytes too.
    const bytes = typeof buf === "string" ? Buffer.from(buf) : buf;
    const from = typeof off === "number" ? off : 0;
    const most = typeof len === "number" ? len : bytes.length - from;
    return fs.writeSync(fd, bytes, from, Math.min(7, most), pos);
  };
  return { ...fs, default: { ...fs, writeSync }, writeSync };
});

const { Vault } = await import("../vault/vault.ts");
const { sha256 } = await import("../write/records.ts");
const { VaultWriter } = await import("../write/writer.ts");
const { VaultHistory } = await import("./history.ts");
const { blobId, writeBlob, writeObject } = await import("./objects.ts");

let dir: string;
let root: string;
const hash = (s: string) => sha256(Buffer.from(s));
const git = (args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-history-short-"));
  root = join(dir, "vault");
  mkdirSync(root);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("short writes in history", () => {
  it("a version stored for a checkpoint is stored whole, and git reads it back", () => {
    expect(git(["init", "-q"]).status).toBe(0);
    const text = "A version of a note, long enough to need many calls to write.\n".repeat(40);
    const id = writeBlob(join(root, ".git"), Buffer.from(text));
    expect(id).toBe(blobId(Buffer.from(text)));
    const back = git(["cat-file", "blob", id]);
    expect({ status: back.status, whole: back.stdout === text }).toEqual({
      status: 0,
      whole: true,
    });
    // Any other kind of object too (a rewritten commit or tree, in forget).
    const other = writeObject(join(root, ".git"), "blob", Buffer.from(`${text}again\n`));
    expect(git(["cat-file", "blob", other]).stdout).toBe(`${text}again\n`);
    expect(git(["fsck", "--no-dangling"]).status).toBe(0);
  });

  it("a note's checkpoints can all be read back, and the user's own git still works", async () => {
    const cache = join(dir, "cache");
    writeFileSync(join(root, "pompom.yaml"), "pompom: 1\n");
    const first = "# Note\n\nThe first version, long enough to need many calls.\n";
    writeFileSync(join(root, "Note.md"), first);
    const writer = new VaultWriter(new Vault(root), cache);
    try {
      const history = new VaultHistory(root, cache, writer.records);
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      const second = "# Note\n\nThe second version, also longer than seven bytes.\n";
      writer.write({
        path: "Note.md",
        content: second,
        expected: hash(first),
        author: "you",
        reason: "Edited",
      });
      await history.flushDue();
      expect(readFileSync(join(root, "Note.md"), "utf8")).toBe(second);
      // Both checkpoints, read as a person's own git reads them.
      expect(git(["show", "main:Note.md"]).stdout).toBe(second);
      expect(git(["show", "main~1:Note.md"]).stdout).toBe(first);
      const fsck = git(["fsck", "--no-dangling"]);
      expect({ status: fsck.status, said: fsck.stderr }).toEqual({ status: 0, said: "" });
      // The user's index, which Pompom keeps in step after each checkpoint, is whole: their
      // `git status` runs and shows nothing to commit.
      const status = git(["status", "--porcelain"]);
      expect({ status: status.status, said: status.stderr, out: status.stdout }).toEqual({
        status: 0,
        said: "",
        out: "",
      });
    } finally {
      writer.close();
    }
  });
});
