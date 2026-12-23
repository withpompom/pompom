// A lock for one writer: of a cache's vectors, or of the models folder. It is the operating
// system's own file lock, taken through SQLite on a small file of its own: held while the holder
// lives, let go by the system when it ends however it ends (a crash, a worker terminated), and
// refused to anyone else meanwhile, another connection in this same process included. No process
// ids, no takeovers, nothing to judge stale (Codex: every takeover by hand could let two in). The
// file stays in place between holders: removing it under someone would split the lock in two.
import { lstatSync } from "node:fs";
import Database from "better-sqlite3";
import { closeOwnPath } from "../platform/private.ts";

export class LockHeld extends Error {}

const busy = "Pompom is already reading your notes.";

/** Take the lock, or throw `LockHeld` if anyone holds it. Returns how to let it go. */
export function takeLock(file: string): () => void {
  // SQLite follows a link: a lock is never taken on whatever another file leads to (Codex).
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${file} is a link to somewhere else, so no lock is taken through it.`);
  const db = new Database(file);
  // SQLite makes it with the umask's mode: closed by its name, never opened here, since closing any
  // descriptor of it would let go every lock this process holds on it (security review, area 5;
  // Codex).
  closeOwnPath(file);
  try {
    db.pragma("busy_timeout = 0");
    db.pragma("locking_mode = EXCLUSIVE");
    db.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    db.close();
    if ((e as { code?: string }).code?.startsWith("SQLITE_BUSY")) throw new LockHeld(busy);
    throw e;
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    try {
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  };
}
