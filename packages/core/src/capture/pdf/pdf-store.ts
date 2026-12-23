// The PDF text store (docs/capture-step4-1b-plan.md, section 2): every page a PDF's reader read,
// kept in the cache by the PDF's content hash and the reader's version, never with a path or a
// privacy, since one PDF's bytes can sit in two places with two privacies. Its own file,
// pdf-text.db, beside the index rather than in it, so an index rebuild never reads every PDF again;
// deleting the cache deletes it, and it fills again from the PDFs in the vault (rule 1).
//
// Only this module opens the file. A PDF's rows are written in one transaction and become visible
// only with its `docs` row. The file carries an epoch made when it is created, so whoever copied
// from it (the index, the quotation check) can tell a store deleted and made again; and a revision
// raised by every write, so a corpus built from it can tell it is behind. Two processes (the
// server's job and a CLI run) never read one PDF at once: a claim per hash, with a generation, the
// process id and a lease, as the capture queue's claims are; a write under a lost claim writes
// nothing.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { privateDatabase } from "../../platform/private.ts";
import { alive, damaged } from "../queue.ts";
import { READER_NAME, type ReaderName } from "../read/picture-capture.ts";
import type { NotRead } from "./pdf-capture.ts";

/** The store's file in the vault's cache folder. */
export const PDF_STORE_FILE = "pdf-text.db";
/** How long a claim lasts without being renewed (renewed after each page). */
export const PDF_CLAIM_MS = 3 * 60_000;
/** A hash no PDF has held this long is forgotten (section 2, Forgetting). */
export const FORGET_MS = 30 * 24 * 3600_000;

const SCHEMA = "1";

/** Why a PDF was not read, beyond merge 1a's reasons: too large to read at all. */
export type StoredNotRead = NotRead | { why: "too-large" };

/** What the store holds of one PDF, read at one reader version. */
export interface StoredPdf {
  hash: string;
  reader: number;
  /** The page count the PDF gives. */
  pages: number;
  notRead: StoredNotRead[];
  /** When it was read, ms since the epoch. */
  readAt: number;
  /** The last time a PDF in the vault, its history or the trash was seen holding it. */
  seenAt: number;
  /** Pompom Read's version that read its scanned pages; 0 when none was read from a picture. */
  readVersion: number;
  /** Some of its pages were read from a picture of them: its words are screenshot text. */
  fromPicture: boolean;
  /** No page waits for Pompom Read: none is scanned and unread (read where there was no reader). */
  complete: boolean;
}

/** What a reading gives the store. */
export interface PdfText {
  pages: number;
  /**
   * Each page's text as the note has it, running heads left out: what search reads. `picture`
   * when the page was read from a picture of it (a scanned page, by Pompom Read).
   */
  text: { n: number; text: string; picture?: boolean }[];
  /** Everything else the reader found, for the quotation check only, never searched. */
  check: string;
  notRead: StoredNotRead[];
  /** Pompom Read's version, when any page was read from a picture. */
  readVersion?: number;
}

/**
 * A picture's words as Pompom Read read them (docs/capture-step5-plan.md, part B item 1), by the
 * hash of its bytes and the reader's version, never with a path or a privacy, as a PDF's are. Its
 * size in bytes is kept so the quotation check hashes only the pictures that could be one of these.
 */
export interface StoredPicture {
  hash: string;
  reader: number;
  bytes: number;
  text: string;
  /** Every word the reader found is here (not an animated picture's later frames, not past 1 MB). */
  complete: boolean;
  readAt: number;
  /**
   * Why it is not read in full, or not read at all ("" when read): `partly`, `failed`, `time` and
   * `too-large` hold cloud questions for a private picture (D21); `icon` and `not-a-picture` are
   * kinds Pompom does not read, which hold nothing (docs/capture-step5-plan.md, part B item 2).
   */
  why: PictureWhy;
  /** Its lines as recognised, for the quotation check alone; "" when no line differed. */
  check: string;
}

/** Why a stored picture was not read in full: see StoredPicture.why. */
export type PictureWhy =
  | ""
  | "partly"
  | "frames" // read whole, but for an animated picture's later frames
  | "failed"
  | "time"
  | "too-large"
  | "icon"
  | "not-a-picture";

/** A line of a picture's words and where it sits, as fractions of the picture: x, y, w, h. */
export type PictureLine = [text: string, x: number, y: number, w: number, h: number];

/** A claim on one hash: the generation proves it is still this process's. */
export interface PdfClaim {
  hash: string;
  gen: number;
}

/** Every table of schema 1, made in one go. */
const STORE_TABLES = `
  create table if not exists meta(key text primary key, value text not null);
  create table if not exists docs(hash text primary key, reader integer not null,
    pages integer not null, not_read text not null, read_at integer not null,
    seen_at integer not null);
  create table if not exists pages(hash text not null, n integer not null, text text not null,
    primary key (hash, n));
  create table if not exists check_text(hash text primary key, text text not null);
  create table if not exists claims(hash text primary key, gen integer not null,
    pid integer, until integer);
  create table if not exists left_out(hash text primary key, path text not null,
    at integer not null);
  create table if not exists pictures(hash text primary key, reader integer not null,
    bytes integer not null, text text not null, complete integer not null,
    read_at integer not null, seen_at integer not null);
  create index if not exists pictures_bytes on pictures(bytes);
`;

/**
 * Columns added within schema 1 after its release, each with what a reading before them means: no
 * page read from a picture (capture step 5, merge 1b). Added in place, so no PDF is read again.
 */
const ADDED_COLUMNS: [table: string, column: string, type: string][] = [
  ["docs", "read_version", "integer not null default 0"],
  ["pages", "picture", "integer not null default 0"],
  // Capture step 5, merge 2: why a picture was not read, and where each line sits (the outline).
  ["pictures", "why", "text not null default ''"],
  ["pictures", "lines", "text not null default '[]'"],
  // Linux and Windows: its lines as recognised, for the quotation check alone (reader step 5).
  ["pictures", "check_words", "text not null default ''"],
];

function addColumns(db: Database.Database): void {
  for (const [table, column, type] of ADDED_COLUMNS) {
    const has = (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some(
      (c) => c.name === column,
    );
    if (!has) db.exec(`alter table ${table} add column ${column} ${type}`);
  }
}

/** How long a recovery lock is honoured before it is taken as left by a process that died. */
const RECOVERY_STALE_MS = 30_000;

/**
 * Run `fn` holding the store's recovery lock (a folder beside it, made atomically), waiting while
 * another opener holds it; one older than RECOVERY_STALE_MS is taken over.
 */
function withRecoveryLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.recovering`;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > RECOVERY_STALE_MS)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // Gone meanwhile: try again.
      }
      Atomics.wait(wait, 0, 0, 50);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

const HASH = /^[0-9a-f]{64}$/;

function checkHash(hash: string): void {
  if (!HASH.test(hash)) throw new Error("A PDF's hash is 64 hexadecimal letters.");
}

/** The reader of a store of schema 1 with its tables made; see PdfStore.open. */
function readerOf(db: Database.Database, here: ReaderName): string {
  const recorded = metaOf(db, "reader");
  if (recorded !== undefined) return recorded;
  const { read } = db
    .prepare(
      "select exists(select 1 from pictures) or exists(select 1 from pages where picture = 1) as read",
    )
    .get() as { read: number };
  return read ? "vision" : here;
}

export class PdfStore {
  readonly epoch: string;
  readonly file: string;
  #db: Database.Database;
  /** Whether merge 1b's columns are there: a store only searched may be from before them. */
  #pictures: boolean;

  private constructor(db: Database.Database, file: string, epoch: string) {
    this.#db = db;
    this.file = file;
    this.epoch = epoch;
    this.#pictures = false;
  }

  /**
   * Whether merge 1b's columns are there, looked at again until they are: another process may add
   * them after this handle was opened (search's handle, the job's opening the store).
   */
  #hasPictures(): boolean {
    if (!this.#pictures)
      this.#pictures = (
        this.#db.prepare("pragma table_info(pages)").all() as { name: string }[]
      ).some((c) => c.name === "picture");
    return this.#pictures;
  }

  /**
   * Open the store in a cache folder, making it if it is not there. Judged and made in one
   * IMMEDIATE transaction, so another process making it meanwhile is waited for (Codex review of
   * merge 1b, finding 6): an empty database is made; one of schema 1 with an epoch is used, any
   * table it lacks made; one of another schema, or with tables and no epoch, is emptied and made
   * again in that same transaction, with a new epoch, so two openers never remove each other's
   * store. Only a file SQLite itself calls damaged is removed, under a recovery lock that a second
   * opener waits on, and judged again first (Codex recheck, finding 6). Busy and other errors are
   * thrown, never a reason to remove it. It is cache: what it held is read again from the PDFs.
   *
   * A store holds one reader's readings, so a version is only ever compared with the same
   * reader's: one last opened under another reader (a cache brought from another system) is
   * emptied and made again like one of another schema, as a fresh cache is (8 November 2026,
   * docs/picture-reader-plan.md, item 5). A store from before readers were recorded is Vision's
   * if it holds anything read from a picture, and this machine's if not.
   */
  static open(cacheDir: string, o: { readerName?: ReaderName } = {}): PdfStore {
    const file = join(cacheDir, PDF_STORE_FILE);
    const readerName = o.readerName ?? READER_NAME;
    try {
      return PdfStore.#openOnce(file, readerName);
    } catch (e) {
      if (!damaged(e)) throw e;
    }
    return withRecoveryLock(file, () => {
      try {
        // Another opener may have made it again already.
        return PdfStore.#openOnce(file, readerName);
      } catch (e) {
        if (!damaged(e)) throw e;
      }
      for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
      return PdfStore.#openOnce(file, readerName);
    });
  }

  static #openOnce(file: string, readerName: ReaderName): PdfStore {
    const db = PdfStore.#connect(file);
    try {
      const epoch = db
        .transaction((): string => {
          const tables = (
            db.prepare("select name from sqlite_master where type = 'table'").all() as {
              name: string;
            }[]
          ).map((t) => t.name);
          const made = metaOf(db, "epoch");
          if (tables.length > 0 && metaOf(db, "schema") === SCHEMA && made !== undefined) {
            // Tables added within schema 1 before it was released, or lost: made, harmless if there.
            db.exec(STORE_TABLES);
            addColumns(db);
            db.prepare("select count(*) from docs").get();
            if (readerOf(db, readerName) === readerName) {
              db.prepare("insert or ignore into meta(key, value) values ('reader', ?)").run(
                readerName,
              );
              return made;
            }
          }
          // Empty, of another schema or reader, or with no epoch: everything goes and is made again.
          for (const t of tables)
            if (!t.startsWith("sqlite_"))
              db.exec(`drop table if exists "${t.replace(/"/g, '""')}"`);
          db.exec(STORE_TABLES);
          addColumns(db);
          const fresh = randomBytes(16).toString("hex");
          db.prepare(
            "insert into meta(key, value) values ('schema', ?), ('epoch', ?), ('reader', ?), ('revision', '0')",
          ).run(SCHEMA, fresh, readerName);
          return fresh;
        })
        .immediate();
      return new PdfStore(db, file, epoch);
    } catch (e) {
      db.close();
      throw e;
    }
  }

  /**
   * For search: the store as it is, or undefined when there is none or it is not of this schema.
   * Never made, changed or removed here; search only reads it (docs/capture-step4-1b-plan.md,
   * section 4: a hit's passage is the sentence around the match on its page).
   */
  static openExisting(cacheDir: string): PdfStore | undefined {
    const file = join(cacheDir, PDF_STORE_FILE);
    if (!existsSync(file)) return undefined;
    let db: Database.Database | undefined;
    try {
      db = new Database(privateDatabase(file), { fileMustExist: true, timeout: 5000 });
      const epoch = metaOf(db, "epoch");
      if (metaOf(db, "schema") !== SCHEMA || epoch === undefined) {
        db.close();
        return undefined;
      }
      return new PdfStore(db, file, epoch);
    } catch {
      db?.close();
      return undefined;
    }
  }

  static #connect(file: string): Database.Database {
    const db = new Database(privateDatabase(file), { timeout: 5000 });
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = NORMAL");
    } catch (e) {
      // A damaged file throws here: closed first, so it can be made again (Windows will not
      // remove a file that is still open).
      db.close();
      throw e;
    }
    return db;
  }

  /** Whether this handle's epoch is still the store's: another opener may have made it again. */
  epochHolds(): boolean {
    return metaOf(this.#db, "epoch") === this.epoch;
  }

  /** Raised by every write: a corpus or an index copy built at an older revision is behind. */
  revision(): number {
    return Number(metaOf(this.#db, "revision") ?? 0);
  }

  #bump(): void {
    this.#db
      .prepare("update meta set value = cast(value as integer) + 1 where key = 'revision'")
      .run();
  }

  /** The PDF read under this hash, at whatever reader version read it, if any. */
  get(hash: string): StoredPdf | undefined {
    checkHash(hash);
    const r = this.#db
      .prepare(
        this.#hasPictures()
          ? `select hash, reader, pages, not_read, read_at, seen_at, read_version,
               exists(select 1 from pages p where p.hash = docs.hash and p.picture = 1) as from_picture
             from docs where hash = ?`
          : "select hash, reader, pages, not_read, read_at, seen_at, 0 as read_version, 0 as from_picture from docs where hash = ?",
      )
      .get(hash) as
      | {
          hash: string;
          reader: number;
          pages: number;
          not_read: string;
          read_at: number;
          seen_at: number;
          read_version: number;
          from_picture: number;
        }
      | undefined;
    if (!r) return undefined;
    const notRead = JSON.parse(r.not_read) as StoredNotRead[];
    return {
      hash: r.hash,
      reader: r.reader,
      pages: r.pages,
      notRead,
      readAt: r.read_at,
      seenAt: r.seen_at,
      readVersion: r.read_version,
      fromPicture: r.from_picture === 1,
      complete: !notRead.some((x) => x.why === "scanned"),
    };
  }

  /** Its pages' text, in order, as search reads them; `picture` for a page read from a picture. */
  pages(hash: string): { n: number; text: string; picture?: true }[] {
    checkHash(hash);
    const rows = this.#db
      .prepare(
        this.#hasPictures()
          ? "select n, text, picture from pages where hash = ? order by n"
          : "select n, text, 0 as picture from pages where hash = ? order by n",
      )
      .all(hash) as { n: number; text: string; picture: number }[];
    return rows.map((r) => ({
      n: r.n,
      text: r.text,
      ...(r.picture ? { picture: true as const } : {}),
    }));
  }

  /** One page's text, as search reads it, or undefined. */
  page(hash: string, n: number): string | undefined {
    checkHash(hash);
    const r = this.#db.prepare("select text from pages where hash = ? and n = ?").get(hash, n) as
      | { text: string }
      | undefined;
    return r?.text;
  }

  /**
   * The text search reads for an attachment's page: a PDF's page, or a picture's words as its one
   * page (n = 1). Only search and its mending read through this: a picture's words are never a
   * PDF's page to anything that sends a page on (the boundary reads `page`).
   */
  searchText(hash: string, n: number): string | undefined {
    const page = this.page(hash, n);
    if (page !== undefined || n !== 1) return page;
    const r = this.#db.prepare("select text from pictures where hash = ?").get(hash) as
      | { text: string }
      | undefined;
    return r?.text;
  }

  /**
   * Whether a page was read from a picture of it (screenshot text, closed to a cloud model); true
   * when it cannot be told (failing closed), undefined when the page is not here.
   */
  pictureAt(hash: string, n: number): boolean | undefined {
    checkHash(hash);
    if (!this.#hasPictures()) return false;
    try {
      const r = this.#db
        .prepare("select picture from pages where hash = ? and n = ?")
        .get(hash, n) as { picture: number } | undefined;
      return r === undefined ? undefined : r.picture !== 0;
    } catch {
      return true;
    }
  }

  /** Everything else its reader found, for the quotation check only. */
  checkText(hash: string): string {
    checkHash(hash);
    const r = this.#db.prepare("select text from check_text where hash = ?").get(hash) as
      | { text: string }
      | undefined;
    return r?.text ?? "";
  }

  /**
   * Take the claim on a hash for this process, unless a live process holds it. Undefined when
   * another holds it: that process is reading the PDF, so this one leaves it.
   */
  claim(hash: string, now = Date.now()): PdfClaim | undefined {
    checkHash(hash);
    return this.#db
      .transaction((): PdfClaim | undefined => {
        const r = this.#db.prepare("select gen, pid, until from claims where hash = ?").get(hash) as
          | { gen: number; pid: number | null; until: number | null }
          | undefined;
        if (r && r.until !== null && r.until >= now && alive(r.pid) && r.pid !== process.pid)
          return undefined;
        const gen = (r?.gen ?? 0) + 1;
        this.#db
          .prepare("insert or replace into claims(hash, gen, pid, until) values (?, ?, ?, ?)")
          .run(hash, gen, process.pid, now + PDF_CLAIM_MS);
        return { hash, gen };
      })
      .immediate();
  }

  /** Renew a claim's lease; false when it was lost (taken over), and the reading should stop. */
  renew(c: PdfClaim, now = Date.now()): boolean {
    const r = this.#db
      .prepare("update claims set until = ? where hash = ? and gen = ? and pid = ?")
      .run(now + PDF_CLAIM_MS, c.hash, c.gen, process.pid);
    return r.changes === 1;
  }

  /** Give a claim back. */
  release(c: PdfClaim): void {
    this.#db
      .prepare("update claims set pid = null, until = null where hash = ? and gen = ? and pid = ?")
      .run(c.hash, c.gen, process.pid);
  }

  /** The words of one PDF that count in the quotation check now: its check text and its pages. */
  #heldWords(hash: string): { check: string; pages: { n: number; text: string }[] } {
    const check = this.#db.prepare("select text from check_text where hash = ?").get(hash) as
      | { text: string }
      | undefined;
    const pages = this.#db
      .prepare("select n, text from pages where hash = ? and length(text) > 0")
      .all(hash) as { n: number; text: string }[];
    return { check: check?.text ?? "", pages };
  }

  #endLeavingOut(hash: string) {
    this.#db.prepare("delete from left_out where hash = ?").run(hash);
  }

  /**
   * Keep a reading of one PDF, whole, in one transaction, replacing any older one of that hash.
   * With a claim, only while the claim is still this process's: false, and nothing written, if it
   * was lost. Keep writes without one (a capture's PDF is read under the capture's own claim).
   */
  put(hash: string, reader: number, t: PdfText, claim?: PdfClaim, now = Date.now()): boolean {
    checkHash(hash);
    if (claim && claim.hash !== hash) throw new Error("The claim is for another PDF.");
    return this.#db
      .transaction((): boolean => {
        if (claim) {
          const held = this.#db
            .prepare("select 1 from claims where hash = ? and gen = ? and pid = ?")
            .get(hash, claim.gen, process.pid);
          if (!held) return false;
        }
        const old = this.#db
          .prepare("select reader, read_version, not_read from docs where hash = ?")
          .get(hash) as { reader: number; read_version: number; not_read: string } | undefined;
        // A newer reading is never replaced by an older reader's (two versions of Pompom at once),
        // nor one with its scanned pages read by one that left them unread (a capture checked
        // where Pompom Read was not built yet, kept after the job had read them).
        if (old && old.reader > reader) return true;
        const readVersion = t.readVersion ?? 0;
        if (old && old.reader === reader) {
          const unread = (n: StoredNotRead[]) => n.some((x) => x.why === "scanned");
          if (old.read_version > readVersion) return true;
          if (
            old.read_version > 0 &&
            !unread(JSON.parse(old.not_read) as StoredNotRead[]) &&
            unread(t.notRead)
          )
            return true;
          // Nor one missing a page read from a picture that the stored one has (two readings at
          // once, the later with a page that failed or ran out of time: Codex review of merge 1b).
          if (old.read_version > 0 && this.#hasPictures()) {
            const has = new Set(t.text.filter((p) => p.picture).map((p) => p.n));
            const had = this.#db
              .prepare("select n from pages where hash = ? and picture = 1")
              .all(hash) as { n: number }[];
            if (had.some((p) => !has.has(p.n))) return true;
          }
        }
        // Left out with words a new reading no longer holds (a newer reader's, or one that failed on
        // a page): the leaving out was for what was still counted, so it ends, as in `drop`. Any change
        // ends it, even one that only adds words: an extra hold, never a passage let through unchecked
        // (Codex, rounds 2 and 3: a reading that seems to keep the words can still change a word).
        const held = this.#heldWords(hash);
        const newText = new Map(t.text.map((p) => [p.n, p.text]));
        if (
          (held.check && held.check !== t.check) ||
          held.pages.some((p) => newText.get(p.n) !== p.text)
        )
          this.#endLeavingOut(hash);
        this.#db.prepare("delete from pages where hash = ?").run(hash);
        const page = this.#db.prepare(
          "insert into pages(hash, n, text, picture) values (?, ?, ?, ?)",
        );
        for (const p of t.text) page.run(hash, p.n, p.text, p.picture ? 1 : 0);
        this.#db
          .prepare("insert or replace into check_text(hash, text) values (?, ?)")
          .run(hash, t.check);
        this.#db
          .prepare(
            "insert or replace into docs(hash, reader, pages, not_read, read_at, seen_at, read_version) values (?, ?, ?, ?, ?, ?, ?)",
          )
          .run(hash, reader, t.pages, JSON.stringify(t.notRead), now, now, readVersion);
        this.#bump();
        return true;
      })
      .immediate();
  }

  /** Note that PDFs in the vault, its history or the trash still hold these hashes. */
  seen(hashes: Iterable<string>, now = Date.now()): void {
    const up = this.#db.prepare("update docs set seen_at = ? where hash = ?");
    const pic = this.#db.prepare("update pictures set seen_at = ? where hash = ?");
    this.#db.transaction(() => {
      for (const h of hashes) {
        up.run(now, h);
        pic.run(now, h);
      }
    })();
  }

  /**
   * A picture's words (Keep, and the background job). A newer reading is never replaced by an
   * older reader's, nor words by a reading, of any reader, that found none or read only in part (a
   * failure of the moment, or a newer Read that missed them, never takes words away). Raises the
   * revision, so the quotation check reads it in.
   */
  putPicture(
    hash: string,
    p: {
      reader: number;
      bytes: number;
      text: string;
      complete: boolean;
      why?: PictureWhy;
      lines?: PictureLine[];
      /** For the quotation check alone: its lines as recognised, never shown or searched. */
      check?: string;
    },
    now = Date.now(),
  ): void {
    checkHash(hash);
    this.#db
      .transaction(() => {
        const old = this.#db
          .prepare("select reader, complete, text, check_words from pictures where hash = ?")
          .get(hash) as
          | { reader: number; complete: number; text: string; check_words: string }
          | undefined;
        if (old && old.reader > p.reader) return;
        // A reading that found fewer words than the stored one (none, or only in part), whatever
        // its reader: the stored words are kept, so search and the quotation check never lose
        // them to a failure of the moment or a newer Read that missed them. A newer reader's is
        // noted as tried (its version on the row), so the check stops waiting for it and the job
        // does not take it again: as a newer Read's redo that fails keeps a PDF's older reading
        // (Codex review of merge 2a, finding 4).
        if (
          old &&
          ((old.text !== "" && (p.text === "" || !p.complete)) ||
            (old.complete === 1 && !p.complete))
        ) {
          // Its lines as recognised, whole, when the stored ones do not have them: for the check,
          // whatever the words shown are (Codex recheck of reader step 5). A new read_at, so the
          // check reads it in.
          if (p.check && !old.check_words.includes(p.check)) {
            this.#db
              .prepare(
                "update pictures set check_words = ?, read_at = ?, seen_at = ? where hash = ?",
              )
              .run(old.check_words ? `${old.check_words}\n${p.check}` : p.check, now, now, hash);
            this.#bump();
          }
          // Lines this reading found that the stored words lack: the stored reading missed them,
          // so they are added to it and the whole is marked as read only in part, holding cloud
          // questions until read in full or left out; never dropped, and never released as
          // complete by the newer reader's version (Codex recheck of merge 2a: a partial Read
          // again otherwise lost a private passage it had just found).
          // A line counts as new only when the stored words do not already hold it, whole or as
          // part of a longer line (a part reading often cuts a line short).
          const extra = p.text
            .split("\n")
            .filter((l) => l.trim() !== "" && !old.text.includes(l.trim()));
          if (extra.length > 0) {
            this.#db
              .prepare(
                "update pictures set reader = ?, text = ?, complete = 0, why = 'partly', read_at = ?, seen_at = ? where hash = ?",
              )
              .run(
                Math.max(old.reader, p.reader),
                old.text === "" ? extra.join("\n") : `${old.text}\n${extra.join("\n")}`,
                now,
                now,
                hash,
              );
            this.#bump();
          } else if (old.complete === 0 && !p.complete && p.text === old.text && p.why) {
            // The same words read in part again: the new reading's reason is the one that stands
            // ("frames" tells a later frame of an animated picture from a line that was cut).
            this.#db
              .prepare(
                "update pictures set reader = ?, why = ?, read_at = ?, seen_at = ? where hash = ?",
              )
              .run(Math.max(old.reader, p.reader), p.why, now, now, hash);
            this.#bump();
          } else if (old.reader < p.reader) {
            this.#db
              .prepare("update pictures set reader = ?, seen_at = ? where hash = ?")
              .run(p.reader, now, hash);
            this.#bump();
          }
          return;
        }
        // A part reading over a part reading: the words only the old one found stay, and the whole
        // says read in part, so it holds, whatever the new one said of itself (Codex).
        // Line by line, never as part of a longer line: "next week" is not in "next weekend".
        const newLines = new Set(p.text.split("\n").map((l) => l.trim()));
        const lost =
          old && old.complete === 0 && !p.complete
            ? old.text.split("\n").filter((l) => l.trim() !== "" && !newLines.has(l.trim()))
            : [];
        const text = lost.length > 0 ? [p.text, ...lost].filter(Boolean).join("\n") : p.text;
        const why = lost.length > 0 ? "partly" : (p.why ?? (p.complete ? "" : "partly"));
        this.#db
          .prepare(
            "insert or replace into pictures(hash, reader, bytes, text, complete, read_at, seen_at, why, lines, check_words) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            hash,
            p.reader,
            p.bytes,
            text,
            p.complete ? 1 : 0,
            now,
            now,
            why,
            JSON.stringify(p.lines ?? []),
            p.check ?? "",
          );
        this.#bump();
      })
      .immediate();
  }

  picture(hash: string): StoredPicture | undefined {
    const r = this.#db
      .prepare(
        "select hash, reader, bytes, text, complete, read_at, why, check_words from pictures where hash = ?",
      )
      .get(hash) as
      | {
          hash: string;
          reader: number;
          bytes: number;
          text: string;
          complete: number;
          read_at: number;
          why: string;
          check_words: string;
        }
      | undefined;
    if (!r) return undefined;
    return {
      hash: r.hash,
      reader: r.reader,
      bytes: r.bytes,
      text: r.text,
      complete: r.complete === 1,
      readAt: r.read_at,
      why: r.why as PictureWhy,
      check: r.check_words,
    };
  }

  /** Where each line of a picture's words sits, for the search outline; [] when none is known. */
  pictureLines(hash: string): PictureLine[] {
    const r = this.#db.prepare("select lines from pictures where hash = ?").get(hash) as
      | { lines: string }
      | undefined;
    try {
      const v = JSON.parse(r?.lines ?? "[]") as unknown;
      return Array.isArray(v) ? (v as PictureLine[]) : [];
    } catch {
      return [];
    }
  }

  /** The sizes in bytes of the pictures the store holds: a file of another size is none of them. */
  pictureSizes(): Set<number> {
    return new Set(
      (this.#db.prepare("select distinct bytes from pictures").all() as { bytes: number }[]).map(
        (r) => r.bytes,
      ),
    );
  }

  /**
   * Read again (1b plan, section 3): these hashes' text forgotten, so the job reads them once more.
   * With none named, every PDF whose reading failed or ran out of time, or that could not be
   * opened at all (a reader that crashed at once says so), and every such picture. Returns the
   * hashes that went.
   */
  drop(hashes?: Iterable<string>): string[] {
    return this.#db
      .transaction((): string[] => {
        let gone: string[];
        if (hashes) gone = [...hashes];
        else
          gone = (
            this.#db.prepare("select hash, not_read from docs").all() as {
              hash: string;
              not_read: string;
            }[]
          )
            .filter((r) => {
              try {
                const nr = JSON.parse(r.not_read) as { why?: unknown }[];
                return nr.some(
                  (x) => x.why === "failed" || x.why === "time" || x.why === "unreadable",
                );
              } catch {
                return true;
              }
            })
            .map((r) => r.hash);
        // Pictures too (capture step 5, merge 2): those named, or with none every one whose
        // reading failed, ran out of time or read only in part, since a part holds the check
        // (Codex review of merge 2b).
        if (!hashes)
          for (const r of this.#db
            .prepare(
              "select hash from pictures where why in ('failed', 'time', 'partly', 'frames')",
            )
            .all() as { hash: string }[])
            gone.push(r.hash);
        const went: string[] = [];
        for (const hash of gone) {
          const held = this.#heldWords(hash);
          this.#db.prepare("delete from pages where hash = ?").run(hash);
          this.#db.prepare("delete from check_text where hash = ?").run(hash);
          const doc = this.#db.prepare("delete from docs where hash = ?").run(hash).changes;
          // Left out, it was left out with these words still counting in the quotation check. They
          // have just gone, so leaving it out cannot stand: if the next reading fails, the check
          // would be ready without them. A PDF with no words read loses nothing and stays left out
          // (Codex review of d-ask-leave-out).
          if (held.check || held.pages.length > 0) this.#endLeavingOut(hash);
          // A picture is never deleted here, only marked as read by no Read (reader 0), so the job
          // reads it again while its words still count in the quotation check, which holds until
          // it is read: another copy of the same bytes, private under another name, keeps its
          // protection (Codex review of merge 2a, finding 2).
          const pic = this.#db
            .prepare("update pictures set reader = 0 where hash = ?")
            .run(hash).changes;
          if (doc + pic > 0) went.push(hash);
        }
        if (went.length > 0) this.#bump();
        return went;
      })
      .immediate();
  }

  /**
   * Ask without checking it (1b plan, section 5, Failed): a private PDF that could not be read is
   * left out of the quotation check, by its hash, so a change to its bytes holds the check again.
   * The path is kept only so Settings can say which PDF it was; the store's text stays by hash.
   * One of Pompom's own records, in the cache: deleting the cache brings the hold back.
   */
  leaveOut(hash: string, path: string, now = Date.now()): void {
    checkHash(hash);
    this.#db
      .transaction(() => {
        this.#db
          .prepare("insert or replace into left_out(hash, path, at) values (?, ?, ?)")
          .run(hash, path, now);
        this.#bump();
      })
      .immediate();
  }

  /** Put a PDF left out back into the check. True when it was left out. */
  putBack(hash: string): boolean {
    checkHash(hash);
    return this.#db
      .transaction((): boolean => {
        const gone = this.#db.prepare("delete from left_out where hash = ?").run(hash).changes > 0;
        if (gone) this.#bump();
        return gone;
      })
      .immediate();
  }

  /** Whether this hash is left out of the check. */
  isLeftOut(hash: string): boolean {
    if (!HASH.test(hash)) return false;
    try {
      return this.#db.prepare("select 1 from left_out where hash = ?").get(hash) !== undefined;
    } catch {
      // A store made before the table: nothing left out, so the check holds.
      return false;
    }
  }

  /** Every PDF left out, newest first, for Settings' Captures section. */
  leftOut(): { hash: string; path: string; at: number }[] {
    return this.#db.prepare("select hash, path, at from left_out order by at desc").all() as {
      hash: string;
      path: string;
      at: number;
    }[];
  }

  /** Forget every hash not seen for FORGET_MS. Returns how many were forgotten. */
  forget(now = Date.now(), olderThan = FORGET_MS): number {
    return this.#db
      .transaction((): number => {
        const gone = this.#db
          .prepare("select hash from docs where seen_at < ?")
          .all(now - olderThan) as { hash: string }[];
        for (const { hash } of gone) {
          this.#db.prepare("delete from pages where hash = ?").run(hash);
          this.#db.prepare("delete from check_text where hash = ?").run(hash);
          this.#db.prepare("delete from docs where hash = ?").run(hash);
          this.#db.prepare("delete from claims where hash = ?").run(hash);
          this.#db.prepare("delete from left_out where hash = ?").run(hash);
        }
        // Pictures' words are kept for now: a picture whose name does not say so (a public
        // `scan.bin`) is neither hashed by the job nor seen by the check, so forgetting by
        // seen_at could drop the words of a picture still in the vault, and leave it uncovered
        // once made private (Codex review of merge 2a, finding 2). Forgetting them waits for
        // merge 2b's record of every picture the vault, history, trash and undo hold.
        if (gone.length > 0) this.#bump();
        return gone.length;
      })
      .immediate();
  }

  /** The store's size on disk, for Settings. */
  bytes(): number {
    let n = 0;
    for (const f of [this.file, `${this.file}-wal`]) {
      try {
        n += statSync(f).size;
      } catch {
        // Not there.
      }
    }
    return n;
  }

  close(): void {
    this.#db.close();
  }
}

function metaOf(db: Database.Database, key: string): string | undefined {
  try {
    const r = db.prepare("select value from meta where key = ?").get(key) as
      | { value: string }
      | undefined;
    return r?.value;
  } catch {
    return undefined;
  }
}
