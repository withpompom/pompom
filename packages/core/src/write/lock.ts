import { createHash } from "node:crypto";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { machineDir } from "../commands/config.ts";
import { DamagedDatabase, isDamage } from "../platform/damaged-database.ts";
import { privateDatabase, writePrivateFile } from "../platform/private.ts";

/** Who holds a vault's lock, for messages. Written beside the lock; only a hint. */
export interface LockHolder {
  pid: number;
  purpose: string;
  since: string;
  /** Set while the holder waits for something before it can start: what, as a fixed kind. */
  waiting?: LockWaiting;
}

/**
 * What a holder can wait for before it starts. Kinds, never words: the message is made from fixed
 * words in core, so the hint file beside the lock cannot put text of its own in front of anyone.
 */
export const LOCK_WAITING = [
  "secrets-store",
  "secrets-locked",
  "https-traces",
  "https-key",
  "https-move",
] as const;
export type LockWaiting = (typeof LOCK_WAITING)[number];

/**
 * The lock file for a vault on this Mac, whatever cache it uses. It is named from the vault
 * folder's identity on disk, not its spelling, so `~/Notes` and `~/notes` on a case-insensitive
 * disk share one lock.
 */
export function lockPathFor(vaultRealPath: string, kind = ""): string {
  const st = statSync(vaultRealPath);
  const key = createHash("sha256").update(`${st.dev}:${st.ino}`).digest("hex").slice(0, 16);
  return join(machineDir(), "locks", `${key}${kind ? `-${kind}` : ""}.db`);
}

/**
 * One writer per vault on this Mac. The lock is an exclusive SQLite lock on a small file in
 * Application Support, so the operating system releases it the moment the holding process ends,
 * however it ends: a crashed writer never leaves a stale lock to be guessed about.
 */
export class VaultLock {
  readonly file: string;
  #db: Database.Database | undefined;
  readonly #holder: LockHolder;

  private constructor(file: string, db: Database.Database, holder: LockHolder) {
    this.file = file;
    this.#db = db;
    this.#holder = holder;
  }

  /** Take the lock, or return who holds it. Never waits. */
  static tryAcquire(
    vaultRealPath: string,
    purpose: string,
    /** Another lock for the same vault, held beside the writer's (`migrate`). */
    kind = "",
  ): VaultLock | { heldBy?: LockHolder } {
    const file = lockPathFor(vaultRealPath, kind);
    const db = new Database(privateDatabase(file), { timeout: 0 });
    try {
      db.pragma("locking_mode = EXCLUSIVE");
      db.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      db.close();
      if ((error as { code?: string }).code === "SQLITE_BUSY") {
        const heldBy = readHolder(file);
        return heldBy ? { heldBy } : {};
      }
      // A lock is an empty file; one SQLite says is damaged is named, in plain words (v0.1.0 said
      // "Something went wrong").
      if (isDamage(error)) throw new DamagedDatabase(file, "lock", { cause: error });
      throw error;
    }
    const holder: LockHolder = { pid: process.pid, purpose, since: new Date().toISOString() };
    writeHolder(file, holder);
    return new VaultLock(file, db, holder);
  }

  /**
   * Say, beside the lock, that its holder waits for something before it can start (or, with no
   * reason, that it no longer waits), so whoever is refused is told why the vault stays held.
   */
  note(waiting?: LockWaiting): void {
    if (!this.#db) return;
    if (waiting) this.#holder.waiting = waiting;
    else delete this.#holder.waiting;
    writeHolder(this.file, this.#holder);
  }

  get held(): boolean {
    return this.#db !== undefined;
  }

  release(): void {
    const db = this.#db;
    if (!db) return;
    this.#db = undefined;
    try {
      rmSync(`${this.file}.json`, { force: true });
    } catch {
      // Only a hint.
    }
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  }
}

/**
 * Who holds this vault's lock, from the hint beside it, while that process lives; only a hint, for
 * messages (pompom doctor), and never taken, so a server starting meanwhile is not refused.
 */
export function lockHolder(vaultRealPath: string): LockHolder | undefined {
  let h: LockHolder | undefined;
  try {
    h = readHolder(lockPathFor(vaultRealPath));
  } catch {
    return undefined;
  }
  if (!h) return undefined;
  try {
    process.kill(h.pid, 0);
  } catch (error) {
    // Gone: a hint left by a process that ended. Another user's process (EPERM) is still there.
    if ((error as { code?: string }).code !== "EPERM") return undefined;
  }
  return h;
}

function writeHolder(file: string, holder: LockHolder): void {
  try {
    writePrivateFile(`${file}.json`, `${JSON.stringify(holder)}\n`);
  } catch {
    // Only a hint for messages; the lock itself is held.
  }
}

function readHolder(file: string): LockHolder | undefined {
  try {
    const h = JSON.parse(readFileSync(`${file}.json`, "utf8")) as Partial<LockHolder>;
    if (typeof h.pid !== "number" || typeof h.purpose !== "string" || typeof h.since !== "string")
      return undefined;
    const holder: LockHolder = { pid: h.pid, purpose: h.purpose, since: h.since };
    if ((LOCK_WAITING as readonly unknown[]).includes(h.waiting))
      holder.waiting = h.waiting as LockWaiting;
    return holder;
  } catch {
    return undefined;
  }
}
