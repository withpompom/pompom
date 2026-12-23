import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { LockHeld, takeLock } from "./lock.ts";
import { markFetchAsked } from "./model.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const mode = (p: string) => statSync(p).mode & 0o777;

// Made by SQLite and Node with the umask's mode before: closed at once now (security review, area 5).
it.skipIf(process.platform === "win32")(
  "makes the lock file and the models folder's own small files owner-only, whatever the umask",
  () => {
    const old = process.umask(0o022);
    try {
      const file = join(dir, "vectors-lock.db");
      const release = takeLock(file);
      expect(mode(file)).toBe(0o600);
      release();
      markFetchAsked(dir);
      expect(mode(join(dir, "models", "related-asked"))).toBe(0o600);
    } finally {
      process.umask(old);
    }
  },
);

// Closing any descriptor of a file lets go every lock this process holds on it (POSIX): a second
// try here must leave the first holder's lock in place for every other process (Codex).
it("a refused second try in the same process keeps the lock from other processes", () => {
  const file = join(dir, "vectors-lock.db");
  const release = takeLock(file);
  try {
    expect(() => takeLock(file)).toThrow(LockHeld);
    const other = spawnSync(
      process.execPath,
      [
        "-e",
        `const D = require("better-sqlite3"); const db = new D(process.argv[1]);
         db.pragma("busy_timeout = 0"); db.pragma("locking_mode = EXCLUSIVE");
         try { db.exec("BEGIN EXCLUSIVE"); console.log("got"); } catch { console.log("busy"); }`,
        file,
      ],
      { cwd: import.meta.dirname, encoding: "utf8" },
    );
    expect(other.stdout.trim(), other.stderr).toBe("busy");
  } finally {
    release();
  }
});

it.skipIf(process.platform === "win32")("takes no lock through a link (Codex)", () => {
  const elsewhere = join(dir, "someone else's.db");
  writeFileSync(elsewhere, "");
  const file = join(dir, "folder-lock.db");
  symlinkSync(elsewhere, file);
  expect(() => takeLock(file)).toThrow(/is a link to somewhere else/);
});
