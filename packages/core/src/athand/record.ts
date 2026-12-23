// At hand's record of what you open (docs/at-hand-plan.md, section 3): one row per open, kept 30
// days and at most 20,000 rows, in its own cache file. Not in records.db, which is copied sealed
// into Pompom Backups beside the vault: this record never leaves this Mac's cache. Deleting the
// cache loses it, and costs the list only its memory of what you opened (rule 1).
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import Database from "better-sqlite3";
import { privateDatabase } from "../platform/private.ts";

export const AT_HAND_FILE = "at-hand.sqlite";
export const KEEP_DAYS = 30;
export const MAX_ROWS = 20_000;
const DAY = 86_400_000;
const MINUTE = 60_000;
const SCHEMA_VERSION = 2;

/**
 * What was opened: a note, a folder's overview, a picture or PDF opened large (`file`), a file
 * outside the vault (`outside`, an absolute path), or an Ask conversation (its id).
 */
export const OPEN_KINDS = ["note", "folder", "file", "outside", "conversation"] as const;
export type OpenKind = (typeof OPEN_KINDS)[number];

export interface Open {
  kind: OpenKind;
  /** Vault-relative for note, folder and file; absolute for outside; the id for a conversation. */
  path: string;
  /** The note's `id:` property when it has one, to find it again after a rename outside Pompom. */
  noteId?: string | null;
  /** When, to the minute. */
  at: number;
  /** The tab it was in: a random id the tab keeps while it is open, for follows. */
  tab: string;
  /**
   * Private, or not known to be public, when it was opened. Such an open never counts towards
   * anything in the terminal without Private access, whatever now stands at its path or holds its
   * `id:` (a public note made where a private one was, or a public copy of one).
   */
  private?: boolean;
}

export interface OpenRow extends Open {
  seq: number;
  noteId: string | null;
  private: boolean;
  /** The previous open in the same tab, when there was one. */
  prev: number | null;
}

const SCHEMA = `
create table opens (
  seq integer primary key autoincrement,
  kind text not null,
  path text not null,
  note_id text,
  private integer not null default 0,
  at integer not null,
  tab text not null,
  prev integer
);
create index opens_at on opens(at);
create index opens_path on opens(path);
create index opens_tab on opens(tab, seq);
create table followed (change integer not null, dir text not null, primary key (change, dir));
`;

/** Paths kept in the vault's own form use "/" whatever the system: a folder's notes start with it. */
const under = (folder: string) => `${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;

/** A path as the disk names it, through its nearest existing folder (the cache may not exist yet). */
function real(path: string): string {
  let p = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(p), ...rest);
    } catch {
      const up = dirname(p);
      if (up === p) return path;
      rest.unshift(p.slice(up.length).replace(/^[\\/]+/, ""));
      p = up;
    }
  }
}

/**
 * Where the record is kept for this vault, or null when the cache is inside the vault (a
 * `--cache-dir` pointing there): the record is never kept in the vault, which is synced and
 * copied, so then nothing is recorded (docs/at-hand-plan.md, section 3, "Where").
 */
export function recordFile(cacheDir: string, vaultRoot: string): string | null {
  const rel = relative(real(vaultRoot), real(cacheDir));
  // A folder named "..cache" in the vault is inside it: only ".." itself, or followed by a
  // separator, climbs out (Codex's recheck, 6 November 2026).
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../");
  const inside = !outside && !isAbsolute(rel);
  return inside ? null : join(cacheDir, AT_HAND_FILE);
}

export class OpenRecord {
  readonly db: Database.Database;

  /** The record for this vault, made when missing; null when the cache is inside the vault. */
  static open(cacheDir: string, vaultRoot: string): OpenRecord | null {
    const file = recordFile(cacheDir, vaultRoot);
    return file ? new OpenRecord(file) : null;
  }

  /** Opened only where it already exists: a writer that never saw an open makes no file. */
  static ifExists(cacheDir: string, vaultRoot: string): OpenRecord | null {
    const file = recordFile(cacheDir, vaultRoot);
    return file && existsSync(file) ? new OpenRecord(file) : null;
  }

  private constructor(file: string) {
    this.db = new Database(privateDatabase(file));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    if (this.db.pragma("user_version", { simple: true }) !== SCHEMA_VERSION)
      this.db.transaction(() => {
        this.db.exec("drop table if exists opens");
        this.db.exec(SCHEMA);
        this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
      })();
    // When the record began (made, or forgotten): only changes after it can name its rows. Kept
    // apart from the schema's version, so adding it loses no opens.
    this.db.exec("create table if not exists meta (key text primary key, value integer not null)");
    this.db
      .prepare("insert or ignore into meta (key, value) values ('started', ?)")
      .run(this.#firstOpen() ?? Date.now());
  }

  /** A record from before `started` was kept: a minute after its first open, the safe side. */
  #firstOpen(): number | null {
    const { at } = this.db.prepare("select min(at) as at from opens").get() as {
      at: number | null;
    };
    return at === null ? null : at + MINUTE;
  }

  /** When the record began, or was last forgotten: changes before it are never followed again. */
  started(): number {
    return (
      this.db.prepare("select value from meta where key = 'started'").get() as { value: number }
    ).value;
  }

  record(open: Open): OpenRow {
    const at = Math.floor(open.at / MINUTE) * MINUTE;
    return this.db.transaction(() => {
      const last = this.db
        .prepare("select seq from opens where tab = ? order by seq desc limit 1")
        .get(open.tab) as { seq: number } | undefined;
      const prev = last?.seq ?? null;
      const noteId = open.noteId ?? null;
      const priv = open.private === true;
      const { lastInsertRowid } = this.db
        .prepare(
          "insert into opens (kind, path, note_id, private, at, tab, prev) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(open.kind, open.path, noteId, priv ? 1 : 0, at, open.tab, prev);
      this.prune(open.at);
      return { ...open, at, noteId, private: priv, prev, seq: Number(lastInsertRowid) };
    })();
  }

  /**
   * Every open still kept, oldest first. Given the time, what is past 30 days is let go first, so
   * the record keeps its 30 days whether or not anything is opened again.
   */
  all(now?: number): OpenRow[] {
    if (now !== undefined) this.prune(now);
    return (
      this.db
        .prepare(
          "select seq, kind, path, note_id as noteId, private, at, tab, prev from opens order by seq",
        )
        .all() as (Omit<OpenRow, "private"> & { private: number })[]
    ).map((r) => ({ ...r, kind: r.kind as OpenKind, private: r.private !== 0 }));
  }

  #kept: { version: string; rows: readonly OpenRow[] } | null = null;

  /**
   * `all(now)` for a record held open between asks (the writer's): the rows are read again only
   * when the record changed since the last read, by this connection or another, so asking again
   * costs the prune's check and not 20,000 rows (docs/at-hand-plan.md, section 6).
   */
  kept(now: number): readonly OpenRow[] {
    this.prune(now);
    const version = `${this.db.pragma("data_version", { simple: true })}:${
      (this.db.prepare("select total_changes() as n").get() as { n: number }).n
    }`;
    if (this.#kept?.version !== version) this.#kept = { version, rows: this.all() };
    return this.#kept.rows;
  }

  /** Whether the record already followed this change (`do`) or its undo (`undo`). */
  followed(change: number, dir: "do" | "undo"): boolean {
    return !!this.db
      .prepare("select 1 from followed where change = ? and dir = ?")
      .get(change, dir);
  }

  /** The change, or its undo, has been followed; kept no longer than the opens it could touch. */
  markFollowed(change: number, dir: "do" | "undo"): void {
    this.db.prepare("insert or ignore into followed (change, dir) values (?, ?)").run(change, dir);
  }

  /** A note, picture or folder moved or renamed in the vault: its opens go with it. */
  moved(from: string, to: string): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          "update opens set path = ? where path = ? and kind not in ('outside', 'conversation')",
        )
        .run(to, from);
      // A folder's notes go with the folder.
      this.db
        .prepare(
          `update opens set path = ? || substr(path, length(?) + 1) where path like ? escape '\\' and kind not in ('outside', 'conversation')`,
        )
        .run(to, from, under(from));
    })();
  }

  /** A folder renamed or moved as a whole: its own opens (its overview) go with it. */
  movedFolder(from: string, to: string): void {
    this.db
      .prepare(
        `update opens set path = ? || substr(path, length(?) + 1) where kind = 'folder' and (path = ? or path like ? escape '\\')`,
      )
      .run(to, from, from, under(from));
  }

  /** Removed for good (from the Trash, or by `pompom forget`): no open of it is kept. */
  removed(paths: string[]): number {
    let n = 0;
    this.db.transaction(() => {
      for (const p of paths) {
        n += this.db
          .prepare("delete from opens where path = ? and kind not in ('outside', 'conversation')")
          .run(p).changes;
        n += this.db
          .prepare(
            `delete from opens where path like ? escape '\\' and kind not in ('outside', 'conversation')`,
          )
          .run(under(p)).changes;
      }
    })();
    return n;
  }

  /** A folder's own opens (its overview) only: a trashed folder removed for good. */
  removedFolders(paths: string[]): void {
    const del = this.db.prepare("delete from opens where kind = 'folder' and path = ?");
    this.db.transaction(() => {
      for (const p of paths) del.run(p);
    })();
  }

  /** Forget everything kept. */
  forget(): void {
    this.db.transaction(() => {
      this.db.prepare("delete from opens").run();
      this.db.prepare("delete from followed").run();
      this.db.prepare("update meta set value = ? where key = 'started'").run(Date.now());
    })();
  }

  /** Older than 30 days, then the oldest past 20,000 rows. */
  prune(now: number): void {
    this.db.prepare("delete from opens where at < ?").run(now - KEEP_DAYS * DAY);
    const { n } = this.db.prepare("select count(*) as n from opens").get() as { n: number };
    if (n > MAX_ROWS)
      this.db
        .prepare("delete from opens where seq in (select seq from opens order by seq limit ?)")
        .run(n - MAX_ROWS);
    // Only changes since the last crash can need following again: the last thousand are plenty.
    this.db
      .prepare("delete from followed where change < (select max(change) from followed) - 1000")
      .run();
  }

  close(): void {
    this.db.close();
  }
}
