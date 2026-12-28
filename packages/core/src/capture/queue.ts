// The capture queue (docs/capture-plan.md section 4; docs/capture-step2-plan.md part A): one
// queue for every capture, outside the vault and the cache, at <machine folder>/captures/<vault id>/.
// queue.db is the authority on each capture's state; files never decide it. Each capture has a
// folder of its own, published whole by one rename after its row is made, so a stop at any point
// leaves either nothing or a whole capture. Work on a capture first takes its claim, and anything
// shared is changed only in a transaction that checks the claim's generation, the revision and the
// queue's epoch, so the server and headless CLI processes are safe together. A queue.db that is
// lost or damaged is rebuilt from the folders, each settled by the journal before it comes back,
// and a rebuild can only make a capture more private, never less.

import { createHash, randomInt } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { CommandError } from "../commands/registry.ts";
import {
  closeOwnFile,
  makePrivateDir,
  privateDatabase,
  writePrivateFile,
} from "../platform/private.ts";
import { randomId } from "../vault/settings.ts";
import { allowed, unread } from "./allowed.ts";
import { flushDir, folderBytes, manifestHolds, writeWithManifest } from "./files.ts";
import type { PdfFacts } from "./pdf/pdf-capture.ts";
import type { ScannedPage } from "./pdf/pdf-scanned.ts";
import { SAID_ROUTES, type Said, saidOf } from "./said.ts";
import { type JournalView, judgeRow } from "./settle.ts";

export { manifestHolds, writeWithManifest };

/** A capture's content as received (capture plan section 18). */
export const CONTENT_LIMIT = 25 * 1024 * 1024;
/** A capture with everything made from it. */
export const CAPTURE_LIMIT = 60 * 1024 * 1024;
/** The whole queue. */
export const QUEUE_LIMIT = 2 * 1024 * 1024 * 1024;
/** A claim lasts this long unless its holder renews it. */
export const CLAIM_MS = 60_000;
/** A capture's id: 16 of the vault id's characters. */
export const ID = /^[0-9a-z]{16}$/;
const SCHEMA = 8;
/** Durable bounds for one capture revision, including waits between attempts. */
export const MOST_ATTEMPTS = 3;
export const MOST_CHECKING_MS = 10 * 60_000;
/**
 * Attempts at one revision that ended with an error, and attempts cut short (a restart, a lost
 * claim) that ended neither starved nor with an error: past either the capture is published not
 * read, so private (fail-closed), never checked in a loop (review round 2).
 */
export const MOST_ERRORS = 3;
export const MOST_CUT_SHORT = 5;

export type State =
  | "staged"
  | "checking"
  | "ready"
  | "keeping"
  | "kept"
  | "unkeeping"
  | "let-go"
  | "purging"
  | "partly-kept";
export type Privacy = "checking" | "clear" | "private" | "unread";

export interface Row {
  id: string;
  kind: string;
  route: string;
  source_name: string | null;
  received: number;
  first_seen: number | null;
  decided: number | null;
  state: State;
  privacy: Privacy;
  reasons: string;
  revision: number;
  public_rev: number | null;
  pending_answer: string | null;
  pending_rev: number | null;
  pending_at: number | null;
  /** The check ended at this time; pending_at remains the user's original save time. */
  pending_checked_at: number | null;
  /** A recorded answer returned to the tray without saving. */
  back: "failed" | "changed" | "expired" | null;
  title: string;
  bytes: number;
  result_dir: string | null;
  attempt: number;
  change_id: number | null;
  note_path: string | null;
  records_id: string | null;
  journal_high: number | null;
  claim_pid: number | null;
  claim_until: number | null;
  claim_gen: number;
  submitter: string | null;
  submit_id: string | null;
  submit_hash: string | null;
  series: string | null;
  /**
   * Which chatbot a pasted answer came from (Keep as an answer, `said.ts`): set by the owner only,
   * never by a program; null for every other capture and for rows made before schema 3.
   */
  said: string | null;
  /** What the check learnt for the card and the tray (`Facts`, as JSON); null until checked. */
  facts: string | null;
  /**
   * "terminal" for a clip the terminal made (schema 4); null for every other capture, for a clip
   * made in Pompom's own page, and for one made before schema 4 or rebuilt from its folder.
   */
  clipped_by: string | null;
  /**
   * The check's attempts at one revision (schema 5, docs/capture-fixes-plan.md, D): which revision
   * they count, how many have started, and when the first started. Kept in the row, so a restart
   * or housekeeping never resets them; a queue rebuilt from its folders starts them again.
   */
  check_rev: number | null;
  check_attempts: number;
  check_since: number | null;
  /** Earliest next attempt at check_rev (schema 6). */
  check_next: number | null;
  /**
   * Of check_attempts, how many ended starved and how many with an error (schema 8); the rest
   * were cut short. Each kind has its own bound (MOST_ATTEMPTS, MOST_ERRORS, MOST_CUT_SHORT).
   */
  check_starved: number;
  check_errors: number;
}

/**
 * What a check learnt that the tray and the card need without reading the capture's files
 * (docs/capture-step3-plan.md, part A): the first picture's size, so its box is drawn before its
 * bytes come, and whether it has words to copy.
 */
export interface Facts {
  picture: { width: number; height: number } | null;
  words: boolean;
  /** A PDF's page count and what of it was not read (capture step 4, part A item 8). */
  pdf?: PdfFacts;
  /**
   * While a PDF is still being checked: the page being read and of how many, published early for
   * the card ("Reading page 12 of 240…"); gone when the check's result lands.
   */
  reading?: { page: number; of: number };
}

/** What is fixed about a capture when it is published, kept beside it for a rebuild. */
export interface CaptureFacts {
  id: string;
  kind: string;
  route: string;
  submitter: string | null;
  received: number;
  vaultId: string;
  vaultPath: string;
  /** A program's own id for it and the hash of what it sent, so a rebuild keeps its receipt. */
  submitId?: string | null;
  submitHash?: string | null;
  /** Which chatbot a pasted answer came from, so a rebuild keeps it (`said.ts`). */
  said?: string | null;
}

/**
 * In a capture's folder from before its rename into the queue's place, written under the guard
 * that checked a program's right: a rebuild brings back a program's capture only with it.
 */
const PUBLISHED = "published";

/** How long a kept capture stays, for Undo. */
export const KEPT_MS = 24 * 60 * 60_000;

export interface QueueOptions {
  /** `<machine folder>/captures/<vault id>`. */
  root: string;
  vaultId: string;
  /** The vault's real path now. */
  vaultPath: string;
  /** The id of the vault at a path, if one is there (to tell a moved vault from a copy). */
  vaultIdAt: (path: string) => string | undefined;
  /** Run `pragma quick_check` when opening (server start). */
  check?: boolean;
  /**
   * The journal, for settling a Keep or an Undo a stop cut short and a capture whose row was lost
   * (`journalOf(writer)`, which finishes the writer's leftovers first); "later" when it cannot be
   * asked now. Without one, nothing is settled: such rows and folders wait untouched.
   */
  journal?: () => JournalView | "later";
  now?: () => number;
  /** The queue's limit in bytes (tests). */
  queueLimit?: number;
}

/** The capture is refused because the queue is full. */
export class QueueFull extends CommandError {
  constructor() {
    super(
      "refused",
      "Captures are full (2 GB). New ones cannot be taken until some are saved, or Recently discarded is emptied.",
    );
  }
}

/** The queue was rebuilt by another process: this handle must be opened again. */
export class QueueMoved extends Error {}

/** A capture to publish: its fixed facts, its title, and its files by name. */
export interface Staging {
  kind: string;
  route: string;
  sourceName?: string;
  title?: string;
  files: Map<string, Uint8Array>;
  submitter?: string;
  submitId?: string;
  submitHash?: string;
  /** Which chatbot a pasted answer came from: the owner's only, never with a submitter. */
  said?: Said;
  /** A clip the terminal made, so the terminal without the Private grant may act on it. */
  clippedBy?: "terminal";
  received?: number;
  /** The content's own size, when the files hold small records beside it (its parts). */
  contentBytes?: number;
  /**
   * Run inside the transaction that makes the row, before it: a program's receipt and its hourly
   * limit are judged here, so two submissions can never both pass a check made apart from it.
   */
  admit?: () => void;
}

const FOLDERS = new Set(["tmp", "kept", "unclaimed"]);
/** The states a stop can leave unsettled, asked of the journal by the capture's exact key. */
const UNSETTLED: readonly State[] = ["keeping", "unkeeping", "partly-kept"];
/** The states whose folders a sweep looks in. */
const SWEPT: readonly State[] = [
  "checking",
  "ready",
  "keeping",
  "kept",
  "unkeeping",
  "let-go",
  "partly-kept",
];
/** Reasons a check never clears: the user's choice, how it was sent, and a rebuild's words. */
const STICKY = new Set(["chosen", "marked", "found-again", "found-again-unsure"]);
/** Reasons that make a capture private whatever its check found. */
const HELD_PRIVATE = ["chosen", "marked"];

/**
 * A recorded answer that asks (a turned-private question, keep.ts) without its question: the
 * answer as the user first gave it. Null when it does not ask, or is not an answer at all.
 */
function withoutAsking(answer: string | null): string | null {
  if (answer === null) return null;
  try {
    const parsed = JSON.parse(answer) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const { asking, ...given } = parsed as Record<string, unknown>;
    return asking === true ? JSON.stringify(given) : null;
  } catch {
    return null;
  }
}
/** Beside a capture the user kept privately (keep.ts writes it): it stays private, rebuilt or not. */
export const CHOSEN_FILE = "chosen";
/**
 * Beside a capture sent as private (`private: true`, as a file from a private place in the vault
 * is; source.ts), written with its files: it stays private, checked again or rebuilt.
 */
export const MARKED_FILE = "marked";

/** How long a program's published receipt answers a repeat. */
export const RECEIPT_MS = 30 * 24 * 60 * 60_000;

/** A part's name as a short key for its scanned pages' files (any name, never a path). */
const pageKey = (part: string): string =>
  createHash("sha256").update(part).digest("hex").slice(0, 16);

/** A scanned page as kept, checked: anything else is undefined, and the page read again. */
function scannedPageOf(v: unknown): ScannedPage | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (!Number.isSafeInteger(o.n) || (o.n as number) < 1) return undefined;
  const n = o.n as number;
  if (o.ok === false)
    return o.why === "failed" || o.why === "time" ? { n, ok: false, why: o.why } : undefined;
  if (o.ok !== true || typeof o.complete !== "boolean") return undefined;
  if (!Array.isArray(o.codes) || !o.codes.every((c) => typeof c === "string")) return undefined;
  if (
    !Array.isArray(o.lines) ||
    !o.lines.every(
      (l) =>
        l &&
        typeof l === "object" &&
        typeof (l as { text?: unknown }).text === "string" &&
        Number.isFinite((l as { y?: unknown }).y) &&
        Number.isFinite((l as { size?: unknown }).size),
    )
  )
    return undefined;
  const lines = (o.lines as { text: string; y: number; size: number }[]).map((l) => ({
    text: l.text,
    y: l.y,
    size: l.size,
  }));
  return { n, ok: true, lines, codes: o.codes as string[], complete: o.complete };
}

/** What a capture's folder holds but its results and scanned pages read: its own files. */
function ownBytes(dir: string): number {
  let n = 0;
  try {
    for (const name of readdirSync(dir)) {
      // A result is counted on its own; scanned pages read so far are a check's, gone at its result.
      if (name.startsWith("result-") || name.startsWith("pages-")) continue;
      const p = join(dir, name);
      const st = lstatSync(p);
      n += st.isDirectory() ? folderBytes(p) : st.size;
    }
  } catch {
    // Gone.
  }
  return n;
}

/** A file SQLite says is damaged or no database, not merely busy. */
export function damaged(e: unknown): boolean {
  const code = (e as { code?: unknown }).code;
  return (
    code === "SQLITE_CORRUPT" ||
    code === "SQLITE_NOTADB" ||
    (typeof code === "string" && code.startsWith("SQLITE_CORRUPT"))
  );
}

/** A column or table the queue needs is gone: not a migration racing another process's. */
function wrongShape(e: unknown): boolean {
  const { code, message } = e as { code?: unknown; message?: unknown };
  return code === "SQLITE_ERROR" && /^no such (column|table)\b/.test(String(message));
}

/** A database that opened but fails the queue's own check, and may be moved aside. */
class Unsound extends Error {}

/** A database another process holds for the moment: not damaged, so never rebuilt or moved aside. */
function busy(e: unknown): boolean {
  const code = (e as { code?: unknown }).code;
  return (
    typeof code === "string" && (code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED"))
  );
}

/** Whether a process is alive; a pid that is not a positive integer is none (md-step3-p2's lesson). */
export function alive(pid: number | null): boolean {
  if (pid === null || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sizeOf(files: Map<string, Uint8Array>): number {
  let n = 0;
  for (const b of files.values()) n += b.length;
  return n;
}

export class CaptureQueue {
  readonly root: string;
  readonly db: Database.Database;
  readonly epoch: string;
  readonly #o: QueueOptions;
  readonly #now: () => number;

  private constructor(o: QueueOptions, db: Database.Database, epoch: string) {
    this.#o = o;
    this.root = o.root;
    this.db = db;
    this.epoch = epoch;
    this.#now = o.now ?? Date.now;
  }

  /**
   * Open the queue for a vault, rebuilding it first when queue.db is missing, will not open, or
   * fails its check, and finishing a rebuild a stop cut short. Refused when the queue belongs to
   * another copy of this vault.
   */
  static open(o: QueueOptions): CaptureQueue {
    makePrivateDir(o.root);
    for (const f of FOLDERS) makePrivateDir(join(o.root, f));
    const file = join(o.root, "queue.db");
    let db: Database.Database | undefined;
    let seen: string | undefined;
    if (existsSync(file)) {
      try {
        db = CaptureQueue.#connect(file);
        seen = metaOf(db, "epoch");
        if (!sound(db, o.check === true) || !finished(db, o.root)) throw new Error("not sound");
      } catch {
        db?.close();
        db = undefined;
      }
    }
    if (!db) return CaptureQueue.#rebuild(o, seen);
    try {
      const q = new CaptureQueue(o, db, String(metaOf(db, "epoch")));
      // The lock only when there is something to settle, so an ordinary open waits for nobody.
      if (!q.#bound()) q.fenced(() => q.#bind());
      return q;
    } catch (e) {
      // Refused, or a binding that could not be written: nothing else will ever close this one.
      db.close();
      throw e;
    }
  }

  static #connect(file: string): Database.Database {
    const db = new Database(privateDatabase(file));
    try {
      return CaptureQueue.#setUp(db);
    } catch (e) {
      // A damaged file throws here: closed first, so the rebuild can move it aside (Windows will
      // not rename a file that is still open). Closing removes its log, so a copy of a damaged
      // file's log is kept beside it first, if it can be; the connection is closed either way.
      try {
        const log = `${file}-wal`;
        if (damaged(e) && existsSync(log) && statSync(log).size > 0) {
          const copy = `${file}.damaged-${Date.now()}-wal`;
          copyFileSync(log, copy);
          // A copy takes its source's mode: closed to others at once (security review, area 5).
          closeOwnFile(copy);
        }
      } catch {
        // Only a copy for looking at later.
      } finally {
        db.close();
      }
      throw e;
    }
  }

  static #setUp(db: Database.Database): Database.Database {
    db.pragma("journal_mode = WAL");
    db.pragma("busy_timeout = 5000");
    db.exec(`create table if not exists meta (key text primary key, value text not null);
      create table if not exists captures (
        id text primary key,
        kind text not null,
        route text not null,
        source_name text,
        received integer not null,
        first_seen integer,
        decided integer,
        state text not null,
        privacy text not null default 'checking',
        reasons text not null default '[]',
        revision integer not null default 1,
        public_rev integer,
        pending_answer text,
        pending_rev integer,
        pending_at integer,
        pending_checked_at integer,
        back text,
        title text not null default '',
        bytes integer not null default 0,
        result_dir text,
        attempt integer not null default 0,
        change_id integer,
        note_path text,
        records_id text,
        journal_high integer,
        claim_pid integer,
        claim_until integer,
        claim_gen integer not null default 0,
        submitter text,
        submit_id text,
        submit_hash text,
        series text,
        facts text,
        said text,
        clipped_by text,
        check_rev integer,
        check_attempts integer not null default 0,
        check_since integer,
        check_next integer,
        check_starved integer not null default 0,
        check_errors integer not null default 0
      );
      create index if not exists captures_state on captures (state, claim_until);
      create table if not exists receipts (
        submitter text not null,
        submit_id text not null,
        hash text not null,
        capture text not null,
        state text not null,
        at integer not null,
        primary key (submitter, submit_id)
      );`);
    // Schema 2 (step 3): what the check learnt for the card. A queue made before it gains the
    // column; its captures checked before then show no picture box until checked again.
    const columns = (db.prepare("pragma table_info(captures)").all() as { name: string }[]).map(
      (c) => c.name,
    );
    if (!columns.includes("facts")) db.exec("alter table captures add column facts text");
    // Schema 3 (Keep as an answer): which chatbot a pasted answer came from. Older rows have none.
    if (!columns.includes("said")) db.exec("alter table captures add column said text");
    // Schema 4: a clip the terminal made. Older clips have none, so are not the terminal's.
    if (!columns.includes("clipped_by")) db.exec("alter table captures add column clipped_by text");
    // Schema 5: the check's attempts at a revision, so a starved check is tried again, bounded.
    if (!columns.includes("check_rev"))
      db.exec("alter table captures add column check_rev integer");
    if (!columns.includes("check_attempts"))
      db.exec("alter table captures add column check_attempts integer not null default 0");
    if (!columns.includes("check_since"))
      db.exec("alter table captures add column check_since integer");
    if (!columns.includes("check_next"))
      db.exec("alter table captures add column check_next integer");
    // Schema 7: returned answers and the hour starting at publication, without changing the
    // original save time. Already checked older answers retain their original expiry time.
    if (!columns.includes("pending_checked_at"))
      db.exec("alter table captures add column pending_checked_at integer");
    if (!columns.includes("back")) db.exec("alter table captures add column back text");
    // Schema 8: how a revision's attempts ended, starved or with an error (the rest were cut
    // short), each kind bounded on its own. Older rows count none of either.
    if (!columns.includes("check_starved"))
      db.exec("alter table captures add column check_starved integer not null default 0");
    if (!columns.includes("check_errors"))
      db.exec("alter table captures add column check_errors integer not null default 0");
    db.pragma(`user_version = ${SCHEMA}`);
    return db;
  }

  /**
   * Rebuild queue.db from the folders, one process at a time (capture plan section 4). `seen` is
   * the epoch this process found unsound before taking the lock: a database with another epoch
   * now was rebuilt by another process meanwhile, and is used as it is.
   */
  static #rebuild(o: QueueOptions, seen: string | undefined): CaptureQueue {
    return withQueueLock(o.root, () => {
      const file = join(o.root, "queue.db");
      const now = (o.now ?? Date.now)();
      let db: Database.Database | undefined;
      if (existsSync(file)) {
        try {
          db = CaptureQueue.#connect(file);
          const epoch = metaOf(db, "epoch");
          if (epoch !== undefined && epoch !== seen && sound(db, o.check === true)) {
            // Rebuilt by another process; finished below if it stopped part way.
          } else if (epoch !== undefined && epoch === seen && sound(db, o.check === true)) {
            // Sound, but a rebuild was cut short (no epoch file, or not marked finished).
          } else throw new Unsound();
        } catch (e) {
          db?.close();
          db = undefined;
          // Held by another process, a full disk, no file handles: a healthy file is never moved
          // aside for those, nor for two processes racing the same migration. Only what SQLite
          // calls damaged, a table not the queue's shape, or a database that fails its check.
          if (busy(e)) throw new CommandError("conflict", "The capture queue is busy; try again.");
          if (!damaged(e) && !(e instanceof Unsound) && !wrongShape(e)) throw e;
          for (const ext of ["", "-wal", "-shm"])
            if (existsSync(`${file}${ext}`))
              renameSync(`${file}${ext}`, join(o.root, `queue.db.damaged-${now}${ext}`));
        }
      }
      try {
        if (!db) {
          db = CaptureQueue.#connect(file);
          db.prepare("insert or replace into meta (key, value) values ('epoch', ?)").run(
            randomId(16),
          );
          db.prepare("insert or replace into meta (key, value) values ('made', ?)").run(
            String(now),
          );
          db.prepare("insert or replace into meta (key, value) values ('finished', '0')").run();
        }
        // Bound to the vault the newest capture was taken for, so a copy opening first after a
        // loss cannot take the captures from the vault they belong to (#bind judges it). Also when
        // a rebuild stopped before it had bound the queue.
        if (metaOf(db, "vault_path") === undefined) {
          const bound = readBinding(o.root) ?? newestBinding(o.root, o.vaultId);
          if (bound)
            db.prepare("insert or replace into meta (key, value) values ('vault_path', ?)").run(
              bound,
            );
        }
        const epoch = String(metaOf(db, "epoch"));
        // The epoch file before any restore: a handle on the old database fails its next
        // transaction from here, and the restores' own transactions check it.
        writePrivateFile(join(o.root, "epoch"), epoch);
        const q = new CaptureQueue(o, db, epoch);
        q.#bind();
        // Marked finished only when every folder was settled: one left because the journal could
        // not be asked (none given, as for a command that only reads, or "later") keeps the rebuild
        // open, and the next open with a journal finishes it.
        if (metaOf(db, "finished") !== "1" && q.#restoreAll())
          db.prepare("insert or replace into meta (key, value) values ('finished', '1')").run();
        return q;
      } catch (e) {
        // Only a returned queue owns the connection: nothing else will ever close this one.
        db?.close();
        throw e;
      }
    });
  }

  /**
   * Bind the queue to this vault, follow a moved one, refuse a copy. Read, judged and written under
   * the queue's lock (a rebuild holds it already), so of two opens after a move, the vault's and a
   * copy's, the second finds what the first one wrote.
   */
  #bind() {
    const ours = this.#o.vaultPath;
    const row = metaOf(this.db, "vault_path");
    const file = readBinding(this.root);
    // The row first: while a vault with this id is at the place it names, the captures are that one's,
    // whatever the file says (an old one, put back from a backup, may name a copy). With none there,
    // the file: it was once written before the row, so a stop between the two then left it alone
    // naming the new place. A queue made before there was a file has the row alone.
    if (row !== ours)
      for (const was of [row, file])
        if (was !== undefined && was !== ours && this.#o.vaultIdAt(was) === this.#o.vaultId)
          throw new CommandError(
            "refused",
            `These captures belong to the vault at ${was}, which has the same id as this one. A copied vault cannot take captures yet.`,
          );
    this.#setBinding(ours);
  }

  /** Bound to this vault already, in both places: nothing to judge or write. */
  #bound(): boolean {
    const ours = this.#o.vaultPath;
    return metaOf(this.db, "vault_path") === ours && readBinding(this.root) === ours;
  }

  /**
   * Bind to a vault path: in queue.db, and in a file beside it, so a rebuild binds to the vault
   * the queue was last bound to (a moved one's new place), never to a path the captures' own
   * facts name from before a move. The row first, which is the one judged first: after a stop
   * between the two, a copy at the old place is refused still, and the next open writes the file.
   */
  #setBinding(path: string) {
    this.#setMeta("vault_path", path);
    writePrivateFile(join(this.root, BINDING), path);
  }

  #setMeta(key: string, value: string) {
    this.db.prepare("insert or replace into meta (key, value) values (?, ?)").run(key, value);
  }

  close() {
    this.db.close();
  }

  get(id: string): Row | undefined {
    return this.db.prepare("select * from captures where id = ?").get(id) as Row | undefined;
  }

  /** The queue's limit in bytes. */
  get limit(): number {
    return this.#o.queueLimit ?? QUEUE_LIMIT;
  }

  /** The bytes the queue holds, reserved ones included. */
  used(): number {
    return (
      this.db.prepare("select coalesce(sum(bytes), 0) as n from captures").get() as {
        n: number;
      }
    ).n;
  }

  /** Throws QueueMoved when the queue was rebuilt under this handle. */
  #epochHolds() {
    let now: string;
    try {
      now = readFileSync(join(this.root, "epoch"), "utf8");
    } catch {
      throw new QueueMoved("The capture queue has no epoch");
    }
    if (now !== this.epoch) throw new QueueMoved("The capture queue was rebuilt");
  }

  /**
   * Move or remove a capture's folders only while the queue on disk is the one this handle
   * opened, under the queue's lock: a rebuild holds the lock, so it can never overtake a handle
   * between its check and the move (QueueMoved once it has).
   */
  fenced<T>(fn: () => T): T {
    return withQueueLock(this.root, () => {
      this.#epochHolds();
      return fn();
    });
  }

  /**
   * Move a capture's folder only while this claim still holds its row: false, and nothing moved,
   * when it lapsed and another process took the capture since. Asked under the queue's lock, which
   * every move takes, so no other move comes between the question and this one, and in one
   * transaction with it, so no claim does either.
   */
  moving(row: Pick<Row, "id" | "claim_gen" | "revision">, move: () => void): boolean {
    return this.fenced(() =>
      this.tx(() => {
        const now = this.get(row.id);
        if (!now || now.claim_gen !== row.claim_gen || now.revision !== row.revision) return false;
        move();
        return true;
      }),
    );
  }

  /** Run `fn` in a transaction, only while the queue is the one this handle opened. */
  tx<T>(fn: () => T): T {
    // Immediate, so a read followed by a write never fails on another process's commit between.
    return this.db
      .transaction(() => {
        this.#epochHolds();
        return fn();
      })
      .immediate();
  }

  /**
   * Take a capture's claim while it is in one of these states and no live holder has it; the row
   * as claimed, with its new generation, or null.
   */
  claim(id: string, states: readonly State[], now = this.#now()): Row | null {
    return this.tx(() => {
      const row = this.get(id);
      if (!row || !states.includes(row.state)) return null;
      if (row.claim_until !== null && row.claim_until >= now && alive(row.claim_pid)) return null;
      const r = this.db
        .prepare(
          "update captures set claim_pid = ?, claim_until = ?, claim_gen = claim_gen + 1 where id = ? and claim_gen = ?",
        )
        .run(process.pid, now + CLAIM_MS, id, row.claim_gen);
      return r.changes === 1 ? (this.get(id) as Row) : null;
    });
  }

  /** Renew a claim still held; false when it was lost. */
  renew(id: string, gen: number, now = this.#now()): boolean {
    return this.tx(
      () =>
        this.db
          .prepare("update captures set claim_until = ? where id = ? and claim_gen = ?")
          .run(now + CLAIM_MS, id, gen).changes === 1,
    );
  }

  /** Give a claim back, if it is still the one taken. */
  release(id: string, gen: number) {
    try {
      this.tx(() =>
        this.db
          .prepare(
            "update captures set claim_pid = null, claim_until = null where id = ? and claim_gen = ?",
          )
          .run(id, gen),
      );
    } catch (e) {
      if (!(e instanceof QueueMoved)) throw e;
    }
  }

  /**
   * Run `fn` in a transaction only while this claim and revision still hold; false when they do
   * not, and nothing is changed.
   */
  holding<T>(id: string, gen: number, revision: number, fn: (row: Row) => T): T | false {
    return this.tx(() => {
      const row = this.get(id);
      if (!row || row.claim_gen !== gen || row.revision !== revision) return false;
      return fn(row);
    });
  }

  /**
   * Publish a capture whole: its row made first as staged, with its claim, its bytes reserved and
   * a program's receipt pending; its files written into `<id>.partial/` with capture.json and the
   * manifest last; the folder renamed; then the row moved to checking and the receipt published.
   * `guarded` wraps the rename and the commit (a program's capture runs them under the grant lock,
   * after checking its right again, and returns false when it was revoked). Any failure purges.
   */
  stage(s: Staging, guarded?: (publish: () => void) => boolean): string {
    const size = sizeOf(s.files);
    // The content's own limit, not counting the small records a capture keeps beside it.
    if ((s.contentBytes ?? size) > CONTENT_LIMIT)
      throw new CommandError("refused", "That is too large to capture: the limit is 25 MB.");
    const id = randomId(16);
    const received = s.received ?? this.#now();
    const now = this.#now();
    const facts: CaptureFacts = {
      id,
      kind: s.kind,
      route: s.route,
      submitter: s.submitter ?? null,
      received,
      vaultId: this.#o.vaultId,
      vaultPath: this.#o.vaultPath,
      submitId: s.submitId ?? null,
      submitHash: s.submitHash ?? null,
      ...(s.said ? { said: s.said } : {}),
    };
    if (s.said && (s.submitter || !SAID_ROUTES.has(s.route) || s.kind !== "text"))
      throw new Error("Only the person's own pasted text is said to be an answer");
    const factsFile = Buffer.from(`${JSON.stringify(facts)}\n`);
    // capture.json, and the manifest's line for each file (its name, a hash and a size).
    let room = factsFile.length + 2;
    for (const name of [...s.files.keys(), "capture.json"]) room += name.length + 110;
    this.tx(() => {
      s.admit?.();
      // With room for the records written beside the content (capture.json, the manifest).
      if (this.used() + size + room > this.limit) throw new QueueFull();
      this.db
        .prepare(
          `insert into captures (id, kind, route, source_name, received, state, title, bytes,
            submitter, submit_id, submit_hash, claim_pid, claim_until, claim_gen, said, clipped_by,
            reasons)
           values (?, ?, ?, ?, ?, 'staged', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          id,
          s.kind,
          s.route,
          s.sourceName ?? null,
          received,
          s.title ?? "",
          // The records' room reserved with the content, so two at once cannot both take the last.
          size + room,
          s.submitter ?? null,
          s.submitId ?? null,
          s.submitHash ?? null,
          process.pid,
          now + CLAIM_MS,
          s.said ?? null,
          s.kind === "clip" && s.clippedBy === "terminal" ? "terminal" : null,
          // Sent as private: said from the start, so the tray's row says Private/Inbox while the
          // check still runs behind (capture fixes part C). The check keeps it (STICKY).
          JSON.stringify(s.files.has(MARKED_FILE) ? ["marked"] : []),
        );
      if (s.submitter && s.submitId)
        this.db
          .prepare(
            "insert into receipts (submitter, submit_id, hash, capture, state, at) values (?, ?, ?, ?, 'pending', ?)",
          )
          .run(s.submitter, s.submitId, s.submitHash ?? "", id, received);
    });
    try {
      const files = new Map(s.files);
      files.set("capture.json", factsFile);
      const partial = join(this.root, `${id}.partial`);
      writeWithManifest(partial, files);
      const publish = () => {
        // Marked before the rename, under the guard that checked a program's right: a folder in
        // the queue's place is always one its program could send, so a rebuild brings it back.
        writePrivateFile(join(partial, PUBLISHED), "");
        flushDir(partial);
        renameSync(partial, join(this.root, id));
        flushDir(this.root);
        const ok = this.holding(id, 1, 1, () => {
          this.db
            .prepare(
              "update captures set state = 'checking', bytes = ?, claim_pid = null, claim_until = null where id = ?",
            )
            .run(folderBytes(join(this.root, id)), id);
          this.db.prepare("update receipts set state = 'published' where capture = ?").run(id);
        });
        if (ok === false) throw new Error("The capture's claim was lost while publishing");
      };
      if (guarded) {
        if (!guarded(publish)) {
          this.purge(id, { state: "staged", gen: 1 });
          throw new CommandError("refused", "That program may no longer send captures.");
        }
      } else publish();
      return id;
    } catch (e) {
      // Not published: removed, unless another process recovered and published it meanwhile.
      if (!(e instanceof QueueMoved)) this.purge(id, { state: "staged", gen: 1 });
      throw e;
    }
  }

  /**
   * Remove a capture and everything made from it: the row marked purging and a marker written
   * into its folders first, then the folders, then the row and any pending receipt. The only way
   * anything leaves the queue, so a stop part way never leaves a folder that could come back.
   * `expect` names the state and claim generation the caller saw: the purge goes ahead only if
   * the row is still so, so a capture another process has just published is never removed. A
   * handle on a queue rebuilt meanwhile stops before removing anything (QueueMoved).
   */
  purge(
    id: string,
    expect?: { state: State; gen: number; still?: (row: Row) => boolean },
  ): boolean {
    if (!ID.test(id)) return false;
    const marked = this.tx(() => {
      const row = this.get(id);
      if (!row) return true;
      if (expect && (row.state !== expect.state || row.claim_gen !== expect.gen)) return false;
      if (expect?.still && !expect.still(row)) return false;
      this.db.prepare("update captures set state = 'purging' where id = ?").run(id);
      return true;
    });
    if (!marked) return false;
    // The folders go under the queue's lock, the epoch checked inside it: a rebuild (which holds
    // the lock) can never bring the capture back between this handle's check and its removal.
    withQueueLock(this.root, () => {
      this.#epochHolds();
      const row = this.get(id);
      if (row && row.state !== "purging") return;
      const dirs = [
        join(this.root, id),
        join(this.root, `${id}.partial`),
        join(this.root, "kept", id),
      ];
      for (const d of dirs)
        if (existsSync(d)) {
          try {
            writePrivateFile(join(d, "purging"), "");
          } catch {
            // A folder that will not take the marker is removed all the same.
          }
        }
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
      this.tx(() => {
        this.db.prepare("delete from captures where id = ?").run(id);
        this.db.prepare("delete from receipts where capture = ? and state = 'pending'").run(id);
      });
    });
    return true;
  }

  /** Whether anything is left for recovery, by one indexed query. */
  needsRecovery(now = this.#now()): boolean {
    return (
      this.db
        .prepare(
          `select 1 from captures where state in ('staged', 'purging', 'keeping', 'unkeeping', 'partly-kept')
             or (state = 'checking' and (claim_until is null or claim_until < ?)
             and (check_rev is not revision or check_next is null or check_next <= ?)) limit 1`,
        )
        .get(now, now) !== undefined
    );
  }

  /**
   * Finish what a stop left (part A's table): purges cut short, lapsed staged rows (published
   * when their folder is whole, else purged), unclaimed `.partial` folders, and, with `scan`,
   * folders without a row, brought back as a rebuild brings them. A program's capture is published only through
   * `guarded`, which checks its right under the grant lock, as `stage` does. Returns the captures
   * to check again.
   */
  recover(
    o: { scan?: boolean; guarded?: (submitter: string, publish: () => void) => boolean } = {},
  ): string[] {
    const now = this.#now();
    const journal = this.#lazyJournal();
    const rows = (state: State) =>
      this.tx(() => this.db.prepare("select * from captures where state = ?").all(state) as Row[]);
    for (const r of rows("purging")) this.purge(r.id, { state: "purging", gen: r.claim_gen });
    for (const r of rows("staged")) {
      const claimed = this.claim(r.id, ["staged"], now);
      if (!claimed) continue;
      const gen = claimed.claim_gen;
      const dir = join(this.root, r.id);
      const publish = () => {
        const ok = this.holding(r.id, gen, claimed.revision, () => {
          this.db
            .prepare(
              "update captures set state = 'checking', bytes = ?, claim_pid = null, claim_until = null where id = ?",
            )
            .run(folderBytes(dir), r.id);
          this.db.prepare("update receipts set state = 'published' where capture = ?").run(r.id);
        });
        if (ok === false) throw new Error("The capture's claim was lost while publishing");
        writePrivateFile(join(dir, PUBLISHED), "");
      };
      let published = false;
      if (existsSync(dir) && manifestHolds(dir)) {
        if (!r.submitter) {
          publish();
          published = true;
        } else if (o.guarded) published = o.guarded(r.submitter, publish);
      }
      if (!published) this.purge(r.id, { state: "staged", gen });
    }
    for (const name of readdirSync(this.root)) {
      if (!name.endsWith(".partial")) continue;
      const id = name.slice(0, -".partial".length);
      if (!ID.test(id)) continue;
      const row = this.tx(() => this.get(id));
      if (!row) rmSync(join(this.root, name), { recursive: true, force: true });
      else if (row.state !== "staged")
        // A stray folder beside a capture published since: only the stray goes.
        rmSync(join(this.root, name), { recursive: true, force: true });
      // A staged row's `.partial` is the staged loop's: purged there once its claim lapsed.
    }
    // First of anything that asks the journal, so the writer's leftovers are finished only after
    // these claims are taken.
    this.#settleRows(now, journal);
    if (o.scan) {
      this.#sweepAll(now);
      for (const name of readdirSync(this.root))
        if (ID.test(name) && !this.tx(() => this.get(name))) this.#foundAgain(name, false);
      for (const name of readdirSync(join(this.root, "kept")))
        if (ID.test(name) && !this.tx(() => this.get(name))) this.#foundAgain(name, true);
    }
    return this.tx(
      () =>
        this.db
          .prepare(
            "select id from captures where state = 'checking' and (claim_until is null or claim_until < ?) and (check_rev is not revision or check_next is null or check_next <= ?)",
          )
          .all(now, now) as { id: string }[],
    ).map((r) => r.id);
  }

  /**
   * "It is public" for one revision (part C): accepted only for a waiting capture whose check of
   * that revision has finished, while it is the current one, and with nothing left unread (Not
   * fully read becomes Clear only by being read again). A new revision clears it, since the gate
   * compares it with the current revision.
   */
  makePublic(id: string, revision: number): void {
    this.tx(() => {
      const row = this.get(id);
      if (!row || row.state === "purging" || row.state === "staged")
        throw new CommandError("not_found", "No such capture.");
      if (row.revision !== revision)
        throw new CommandError("conflict", "This capture has changed since. Look at it again.");
      if (row.privacy === "checking" || row.state === "checking")
        throw new CommandError("refused", "This capture is still being checked.");
      if (row.state !== "ready")
        throw new CommandError(
          "refused",
          "Only a capture waiting for an answer can be marked not private.",
        );
      if (unread(row))
        throw new CommandError(
          "refused",
          "Some of it could not be read, so it stays private until it is read again.",
        );
      this.db.prepare("update captures set public_rev = ? where id = ?").run(revision, id);
    });
  }

  /** A program's receipt for one of its ids, if one was made. */
  receipt(
    submitter: string,
    submitId: string,
  ): { hash: string; capture: string; state: "pending" | "published"; at: number } | undefined {
    return this.db
      .prepare(
        "select hash, capture, state, at from receipts where submitter = ? and submit_id = ?",
      )
      .get(submitter, submitId) as
      | { hash: string; capture: string; state: "pending" | "published"; at: number }
      | undefined;
  }

  /** How many captures a program sent since a time, by its receipts. */
  sentSince(submitter: string, since: number): number {
    return (
      this.db
        .prepare("select count(*) as n from receipts where submitter = ? and at > ?")
        .get(submitter, since) as { n: number }
    ).n;
  }

  /** Where a claim holder makes its own results before publishing them (tmp/, its own name). */
  scratch(id: string, revision: number, gen: number): string {
    return join(this.root, "tmp", `${id}-${revision}-${gen}-${process.pid}`);
  }

  /**
   * Publish the checker's results for one revision (part B): the folder made in `scratch` renamed
   * whole into the capture's folder as `result-<revision>-<generation>-<random>` (never a name an
   * old handle, whose generations a rebuild began again, could also make), then, in one transaction
   * that checks the claim and the revision, the row pointed at it, its privacy and reasons set,
   * its bytes set to the real total, and a checking capture made ready. Results that would take
   * the capture past 60 MB, or the queue past its limit, are refused: the capture is then not
   * fully read, and so private, and the folder is thrown away. Returns false when the claim or the
   * revision no longer holds (the results are thrown away), else whether a Keep waits for it.
   */
  publishResult(
    id: string,
    gen: number,
    revision: number,
    made: string,
    outcome: { privacy: Privacy; reasons: string[]; title?: string; facts?: Facts },
  ): false | { kept: boolean; pending: boolean } {
    const name = `result-${revision}-${gen}-${randomId(8)}`;
    const home = join(this.root, id);
    const target = join(home, name);
    if (!existsSync(home)) {
      rmSync(made, { recursive: true, force: true });
      return false;
    }
    renameSync(made, target);
    flushDir(home);
    const done = this.holding(id, gen, revision, (row) => {
      // Start the answer's hour only when this revision's check publishes, including an unread
      // result that cannot fit. A stale publisher never reaches this transaction.
      if (this.#waits(row) && (row.state === "checking" || row.privacy === "checking"))
        this.db
          .prepare("update captures set pending_checked_at = ? where id = ?")
          .run(this.#now(), id);
      // What the check cannot know is kept: the user's choice to keep it private, and that it was
      // found again after a rebuild. A choice makes it private whatever the check found.
      const sticky = (JSON.parse(row.reasons) as string[]).filter((r) => STICKY.has(r));
      if (existsSync(join(home, CHOSEN_FILE)) && !sticky.includes("chosen")) sticky.push("chosen");
      if (existsSync(join(home, MARKED_FILE)) && !sticky.includes("marked")) sticky.push("marked");
      outcome = {
        ...outcome,
        reasons: [...new Set([...outcome.reasons, ...sticky])],
        privacy:
          outcome.privacy === "clear" && HELD_PRIVATE.some((r) => sticky.includes(r))
            ? "private"
            : outcome.privacy,
      };
      // The capture's own files and this result: never an older result or a stray one.
      const bytes = ownBytes(home) + folderBytes(target);
      const fits = bytes <= CAPTURE_LIMIT && this.used() - row.bytes + bytes <= this.limit;
      const ready = row.state === "checking" ? "ready" : row.state;
      // A check again (Try again) that finds a turned-private capture clear withdraws its question:
      // the answer the user first gave stands, as given, and is carried out like any answer waiting for
      // its check, by the checker or by recovery (decision 36, 4 December 2026). In this
      // transaction, so no restart can lose it. One that comes back private still asks.
      if (
        fits &&
        this.#waits(row) &&
        allowed(
          { ...row, privacy: outcome.privacy, reasons: JSON.stringify(outcome.reasons) },
          "keep-public",
        )
      ) {
        const given = withoutAsking(row.pending_answer);
        if (given !== null)
          this.db.prepare("update captures set pending_answer = ? where id = ?").run(given, id);
      }
      if (!fits) {
        const reasons = [...new Set([...outcome.reasons, "unread:too-large"])];
        this.db
          .prepare(
            "update captures set privacy = 'unread', reasons = ?, state = ?, result_dir = null, bytes = ? where id = ?",
          )
          .run(JSON.stringify(reasons), ready, ownBytes(home), id);
        return { kept: false, pending: this.#waits(row) };
      }
      this.db
        .prepare(
          `update captures set privacy = ?, reasons = ?, state = ?, result_dir = ?, bytes = ?,
             title = coalesce(?, title), facts = ? where id = ?`,
        )
        .run(
          outcome.privacy,
          JSON.stringify(outcome.reasons),
          ready,
          name,
          bytes,
          outcome.title ?? null,
          outcome.facts ? JSON.stringify(outcome.facts) : null,
          id,
        );
      return { kept: true, pending: this.#waits(row) };
    });
    if (done === false) {
      rmSync(target, { recursive: true, force: true });
      return false;
    }
    // Only the folder the row points at stays.
    this.#sweepResults(id, gen, revision, done.kept ? name : null);
    return done;
  }

  /**
   * While a capture is still checking, what its PDF reader has reached, for the card only (capture
   * step 4, part A item 5): bound to the claim and the revision, and only while checking, so its
   * state, privacy and any pending Keep are never touched; the check's result replaces it. False
   * when the claim, the revision or the checking state no longer hold.
   */
  reading(id: string, gen: number, revision: number, at: { page: number; of: number }): boolean {
    const page = Math.max(0, Math.floor(at.page));
    const of = Math.max(page, Math.floor(at.of));
    const done = this.holding(id, gen, revision, (row) => {
      if (row.state !== "checking") return false;
      const facts: Facts = { picture: null, words: false, reading: { page, of } };
      this.db.prepare("update captures set facts = ? where id = ?").run(JSON.stringify(facts), id);
      return true;
    });
    return done === true;
  }

  /**
   * One more attempt at checking this revision, counted while the claim holds: the attempts so far
   * (this one included), how many of those before it ended starved, and how much of its ten
   * minutes is already used (`since`, as the wall time they would have begun); false when the
   * claim or revision was lost. A new revision starts every count again
   * (docs/capture-fixes-plan.md, D).
   *
   * Each way an attempt ends has its own bound (review rounds 1 and 2). Starved: MOST_ATTEMPTS,
   * the last of them reading what it can, and ten minutes of working on it, counting the planned
   * waits between (the checker times its own share, check.ts). The ten minutes go on from the last
   * attempt only when it ended starved (`check_next` kept), and then without any time past its
   * planned wait: a Mac asleep, a server stopped or a busy queue costs none of them. Errors:
   * MOST_ERRORS. Cut short (a restart, a lost claim, so neither): MOST_CUT_SHORT, and the next
   * starts ten minutes of its own. Past a bound it is `exhausted`, and `why` says which: "time"
   * for a starved one, "failed" for errors or interruptions; the checker publishes it not read.
   */
  checkAttempt(
    id: string,
    gen: number,
    revision: number,
    now = this.#now(),
    /** A server checker keeps the back-off; the terminal (no server, never defers) reads at once. */
    o: { wait?: boolean } = {},
  ):
    | {
        attempts: number;
        starved: number;
        since: number;
        exhausted: boolean;
        why?: "time" | "failed";
        waiting?: true;
      }
    | false {
    return this.holding(id, gen, revision, (row) => {
      if (row.state !== "checking") return false;
      const same = row.check_rev === revision && row.check_since !== null;
      const previous = same ? row.check_attempts : 0;
      const starved = same ? row.check_starved : 0;
      const errors = same ? row.check_errors : 0;
      const cutShort = Math.max(0, previous - starved - errors);
      const goesOn = same && row.check_next !== null;
      const since = goesOn
        ? (row.check_since as number) + Math.max(0, now - (row.check_next as number))
        : now;
      // The counters and admission share the claim transaction: another holder cannot spend attempt four.
      if (starved >= MOST_ATTEMPTS || now - since >= MOST_CHECKING_MS)
        return { attempts: previous, starved, since, exhausted: true, why: "time" as const };
      if (errors >= MOST_ERRORS || cutShort >= MOST_CUT_SHORT)
        return { attempts: previous, starved, since, exhausted: true, why: "failed" as const };
      if (o.wait && same && row.check_next !== null && now < row.check_next)
        return { attempts: previous, starved, since, exhausted: false, waiting: true as const };
      const attempts = previous + 1;
      this.db
        .prepare(
          `update captures set check_rev = ?, check_attempts = ?, check_since = ?, check_next = null,
             check_starved = ?, check_errors = ? where id = ?`,
        )
        .run(revision, attempts, since, starved, errors, id);
      return { attempts, starved, since, exhausted: false };
    });
  }

  /**
   * The attempt in hand ended starved: counted as such, with the next attempt's time and when its
   * ten minutes began (moved on by any progress it made, such as scanned pages kept), while this
   * revision's claim still holds.
   */
  checkLater(id: string, gen: number, revision: number, next: number, since: number): boolean {
    return (
      this.holding(id, gen, revision, (row) => {
        if (row.state !== "checking" || row.check_rev !== revision) return false;
        this.db
          .prepare(
            "update captures set check_next = ?, check_since = ?, check_starved = check_starved + 1 where id = ?",
          )
          .run(next, since, id);
        return true;
      }) === true
    );
  }

  /**
   * The attempt in hand ended with an error: counted as such, never as a starved one, so a few busy
   * moments do not use up a starved check's attempts, while errors every time still end, not read
   * (MOST_ERRORS; review rounds 1 and 2).
   */
  checkFailed(id: string, gen: number, revision: number): boolean {
    return (
      this.holding(id, gen, revision, (row) => {
        if (row.state !== "checking" || row.check_rev !== revision) return false;
        this.db.prepare("update captures set check_errors = check_errors + 1 where id = ?").run(id);
        return true;
      }) === true
    );
  }

  /**
   * The scanned pages of one PDF part already read for this revision (docs/capture-step5-plan.md,
   * part A item 4), so a check stopped by a crash or a restart goes on from the first page not
   * here. Kept in the capture's own folder, so a let go purges them with it; anything malformed
   * is read again rather than trusted.
   */
  scannedPages(id: string, revision: number, part: string): Map<number, ScannedPage> {
    const out = new Map<number, ScannedPage>();
    const dir = join(this.root, id, `pages-${revision}`);
    const key = pageKey(part);
    let names: string[];
    try {
      if (!lstatSync(dir).isDirectory()) return out;
      names = readdirSync(dir);
    } catch {
      return out;
    }
    for (const name of names) {
      const m = /^([0-9a-f]{16})-(\d+)\.json$/.exec(name);
      if (!m || m[1] !== key) continue;
      try {
        const p = scannedPageOf(JSON.parse(readFileSync(join(dir, name), "utf8")));
        if (p && p.n === Number(m[2])) out.set(p.n, p);
      } catch {
        // Read again.
      }
    }
    return out;
  }

  /**
   * Keep one scanned page as read, bound to the claim and the revision and only while checking:
   * false, and nothing written, when they no longer hold (a let go, a new revision, a lost claim).
   */
  keepScanned(id: string, gen: number, revision: number, part: string, page: ScannedPage): boolean {
    const done = this.holding(id, gen, revision, (row) => {
      if (row.state !== "checking") return false;
      const dir = join(this.root, id, `pages-${revision}`);
      makePrivateDir(dir);
      writePrivateFile(join(dir, `${pageKey(part)}-${page.n}.json`), `${JSON.stringify(page)}\n`);
      return true;
    });
    return done === true;
  }

  /** Whether a Keep given while checking waits for this revision's results. */
  #waits(row: Row): boolean {
    return row.pending_answer !== null && row.pending_rev === row.revision;
  }

  /**
   * Remove every result folder in a capture's folder but the one named, fenced: a checker whose
   * queue, claim or revision changed since its commit removes nothing. The checks and deletion
   * share the lock and transaction, so a recheck cannot publish between them.
   */
  #sweepResults(
    id: string,
    gen: number,
    revision: number,
    keep: string | null,
    pagesKept: number | null = null,
  ) {
    try {
      this.fenced(() =>
        this.holding(id, gen, revision, () => {
          let names: string[] = [];
          try {
            names = readdirSync(join(this.root, id));
          } catch {
            return;
          }
          for (const n of names)
            if (
              (n.startsWith("result-") && n !== keep) ||
              (n.startsWith("pages-") && n !== (pagesKept === null ? null : `pages-${pagesKept}`))
            )
              rmSync(join(this.root, id, n), { recursive: true, force: true });
        }),
      );
    } catch (e) {
      if (!(e instanceof QueueMoved)) throw e;
    }
  }

  /**
   * Results no row points at, and scratch folders whose holder is gone, removed (part B): a stop
   * between a result's rename and its commit leaves only such a folder, never a half-made capture.
   * Only for captures no live holder has claimed, whose checker could be about to commit.
   */
  #sweepAll(now: number) {
    for (const name of readdirSync(join(this.root, "tmp"))) {
      const pid = Number(name.split("-").at(-1));
      if (!alive(pid)) rmSync(join(this.root, "tmp", name), { recursive: true, force: true });
    }
    const ids = this.tx(
      () =>
        this.db
          .prepare("select id from captures where state not in ('staged', 'purging')")
          .all() as { id: string }[],
    );
    for (const { id } of ids) {
      // Under a claim of its own, so a holder still at work (or one whose claim lapsed while it
      // slept) is either left alone or fenced off: its commit fails on the new generation. The row
      // is read again inside the claim, so a result committed meanwhile is the one kept.
      const held = this.claim(id, SWEPT, now);
      if (!held) continue;
      try {
        // A check stopped while reading scanned pages goes on from them: this revision's stay.
        this.#sweepResults(id, held.claim_gen, held.revision, held.result_dir, held.revision);
      } finally {
        this.release(id, held.claim_gen);
      }
    }
    // Published receipts answer a repeat for 30 days (plan section 3), then go.
    this.tx(() =>
      this.db
        .prepare("delete from receipts where state = 'published' and at < ?")
        .run(now - RECEIPT_MS),
    );
  }

  /** The journal, asked for once and only when first needed. */
  #lazyJournal(): () => JournalView | "later" | undefined {
    let view: JournalView | "later" | undefined;
    let asked = false;
    return () => {
      if (!asked) {
        asked = true;
        view = this.#o.journal?.();
      }
      return view;
    };
  }

  /**
   * Settle the `keeping`, `unkeeping` and `partly-kept` rows no live holder has (part D), each by
   * the change under its exact current key (`judgeRow`). Their claims are taken first, so a keeper
   * that lost its claim fails its precondition from then on; only then is the journal asked, its
   * leftovers finished under the writer's lock (the lock order: never a queue transaction held
   * while the writer's lock is taken). Nothing is settled when the journal cannot be asked now.
   */
  #settleRows(now: number, journal: () => JournalView | "later" | undefined) {
    if (!this.#o.journal) return;
    const waiting = this.tx(
      () =>
        this.db
          .prepare("select id from captures where state in ('keeping', 'unkeeping', 'partly-kept')")
          .all() as { id: string }[],
    );
    const held: Row[] = [];
    for (const { id } of waiting) {
      const r = this.claim(id, UNSETTLED, now);
      if (r) held.push(r);
    }
    if (held.length === 0) return;
    try {
      const j = journal();
      if (!j || j === "later") return;
      for (const row of held) this.#settleRow(row, j);
    } finally {
      for (const r of held) this.release(r.id, r.claim_gen);
    }
  }

  /**
   * One claimed row settled: its folder moved first to where the new state needs it (`kept/` for
   * kept, `<id>/` otherwise), found in either place, then the row, under the claim. A Keep that is
   * over, either way, leaves no intent behind.
   */
  #settleRow(row: Row, j: JournalView) {
    const out = judgeRow(row, j);
    if (out === "stay") return;
    if (out.state === row.state && out.changeId === (row.change_id ?? undefined)) return;
    const kept = out.state === "kept";
    const home = kept ? join(this.root, "kept", row.id) : join(this.root, row.id);
    const away = kept ? join(this.root, row.id) : join(this.root, "kept", row.id);
    // Not once the claim is lost: what was judged is old, and the folder is where the capture is now.
    const ours = this.moving(row, () => {
      if (!existsSync(home) && existsSync(away)) {
        renameSync(away, home);
        flushDir(join(home, ".."));
      }
    });
    if (!ours) return;
    const reasons = JSON.parse(row.reasons) as string[];
    if (out.unsure && !reasons.includes("found-again-unsure")) reasons.push("found-again-unsure");
    const notePath = kept && out.changeId !== undefined ? j.notePath(out.changeId) : undefined;
    this.holding(row.id, row.claim_gen, row.revision, () => {
      if (out.state === "ready")
        // Waiting again: its seven days start when it is seen again, and a capture whose check
        // never finished (one rebuilt) is checked again.
        this.db
          .prepare(
            `update captures set state = case when privacy = 'checking' then 'checking' else 'ready' end,
               reasons = ?, change_id = null, note_path = null, records_id = null,
               back = case when pending_checked_at is not null then 'failed' else back end,
               pending_answer = null, pending_rev = null, pending_at = null, pending_checked_at = null,
               journal_high = null, first_seen = null, bytes = ? where id = ?`,
          )
          .run(JSON.stringify(reasons), folderBytes(home), row.id);
      else
        this.db
          .prepare(
            `update captures set state = ?, reasons = ?, change_id = ?, note_path = coalesce(?, note_path),
               pending_checked_at = case when ? then null else pending_checked_at end,
               decided = case when ? then ? else decided end, bytes = ? where id = ?`,
          )
          .run(
            out.state,
            JSON.stringify(reasons),
            out.changeId ?? null,
            notePath ?? null,
            kept ? 1 : 0,
            kept ? 1 : 0,
            this.#now(),
            folderBytes(home),
            row.id,
          );
    });
  }

  /**
   * After a rebuild: every capture folder without a row brought back, and half-written
   * `.partial` folders removed. Always finishes: a rebuild asks nothing of the journal.
   */
  #restoreAll(): boolean {
    for (const name of readdirSync(this.root))
      if (ID.test(name) && !this.get(name)) this.#restore(name, false);
    for (const name of readdirSync(join(this.root, "kept")))
      if (ID.test(name) && !this.get(name)) this.#restore(name, true);
    for (const name of readdirSync(this.root))
      if (name.endsWith(".partial") && !this.get(name.slice(0, -".partial".length)))
        rmSync(join(this.root, name), { recursive: true, force: true });
    return true;
  }

  /** A folder a scan found with no row, asked again under the lock: another scan may have had it. */
  #foundAgain(id: string, inKept: boolean): void {
    this.fenced(() => {
      const dir = inKept ? join(this.root, "kept", id) : join(this.root, id);
      if (!this.get(id) && existsSync(dir)) this.#restore(id, inKept);
    });
  }

  /**
   * One folder whose row is gone (2 November 2026: a rebuilt queue only brings captures
   * back, never takes any away). It comes back waiting to be checked again, in the queue's own
   * place, whatever it was: kept or not, its row's decisions are gone, and the journal is not
   * asked, so nothing is trusted from it. The user sees it again and lets it go if it was kept. It is
   * private until checked, and stays private when the user had chosen so (`chosen` beside it). Only a
   * purge already decided (its marker) is finished; a folder without its facts, bound to another
   * vault or from a program's submission that never reached its publishing is set aside in
   * `unclaimed/`, never deleted. A program's receipt is not made again: a repeat after a rebuild
   * may make a second capture, which the user sees.
   */
  #restore(id: string, inKept: boolean): void {
    const dir = inKept ? join(this.root, "kept", id) : join(this.root, id);
    if (existsSync(join(dir, "purging"))) {
      rmSync(dir, { recursive: true, force: true });
      return;
    }
    let facts: CaptureFacts | undefined;
    try {
      facts = JSON.parse(readFileSync(join(dir, "capture.json"), "utf8")) as CaptureFacts;
    } catch {
      facts = undefined;
    }
    if (
      !facts ||
      facts.id !== id ||
      facts.vaultId !== this.#o.vaultId ||
      !manifestHolds(dir) ||
      (facts.submitter && !existsSync(join(dir, PUBLISHED)))
    ) {
      renameSync(dir, join(this.root, "unclaimed", `${id}-${this.#now()}`));
      return;
    }
    const home = join(this.root, id);
    if (dir !== home) {
      renameSync(dir, home);
      flushDir(this.root);
    }
    // A new revision: the previews of the one before go (capture-step3 plan, part A item 3).
    rmSync(join(home, "previews"), { recursive: true, force: true });
    const reasons = ["found-again"];
    if (existsSync(join(home, CHOSEN_FILE))) reasons.push("chosen");
    if (existsSync(join(home, MARKED_FILE))) reasons.push("marked");
    const f = facts;
    // A random revision, far above the small ones Keeps counted from and never the same twice in
    // practice (one in 2^48), clock or not: a new Keep's key is never one the journal already
    // holds, however many rebuilds there were (Codex, round 4).
    const revision = randomInt(2 ** 40, 2 ** 48);
    this.tx(() =>
      this.db
        .prepare(
          `insert into captures (id, kind, route, received, state, privacy, reasons, bytes,
            submitter, revision, attempt, submit_id, submit_hash, said)
           values (?, ?, ?, ?, 'checking', 'checking', ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          id,
          f.kind,
          f.route,
          f.received,
          JSON.stringify(reasons),
          folderBytes(home),
          f.submitter,
          revision,
          f.submitId ?? null,
          f.submitHash ?? null,
          // From the list only, and never beside a program's id: the folder is not trusted more
          // than the row it stands in for.
          !f.submitter && SAID_ROUTES.has(f.route) && f.kind === "text" ? saidOf(f.said) : null,
        ),
    );
  }
}

function metaOf(db: Database.Database, key: string): string | undefined {
  return (
    db.prepare("select value from meta where key = ?").get(key) as { value: string } | undefined
  )?.value;
}

/** Whether a database has its epoch and, when asked, passes SQLite's quick check. */
function sound(db: Database.Database, check: boolean): boolean {
  if (metaOf(db, "epoch") === undefined) return false;
  return !check || db.pragma("quick_check", { simple: true }) === "ok";
}

/** Whether a database's rebuild finished: marked so, and the epoch file names it. */
function finished(db: Database.Database, root: string): boolean {
  if (metaOf(db, "finished") === "0") return false;
  try {
    return readFileSync(join(root, "epoch"), "utf8") === metaOf(db, "epoch");
  } catch {
    return false;
  }
}

/** The file beside queue.db naming the vault path the queue is bound to. */
const BINDING = "vault-path";

function readBinding(root: string): string | undefined {
  try {
    const p = readFileSync(join(root, BINDING), "utf8");
    return p.length > 0 ? p : undefined;
  } catch {
    return undefined;
  }
}

/** The vault path the newest capture in the folders was taken for, for a rebuild's binding. */
function newestBinding(root: string, vaultId: string): string | undefined {
  let best: CaptureFacts | undefined;
  for (const dir of [root, join(root, "kept")]) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!ID.test(name)) continue;
      try {
        const f = JSON.parse(readFileSync(join(dir, name, "capture.json"), "utf8")) as CaptureFacts;
        if (
          f.vaultId === vaultId &&
          typeof f.vaultPath === "string" &&
          (!best || f.received > best.received)
        )
          best = f;
      } catch {
        // No facts: not counted.
      }
    }
  }
  return best?.vaultPath;
}

/**
 * Hold the queue's lock while `fn` runs: an exclusive SQLite transaction on `queue.lock`, which
 * the system releases if the process dies, so a lock is never left behind and two processes can
 * never both hold it.
 */
export function withQueueLock<T>(root: string, fn: () => T, waitMs = 30_000): T {
  const lock = new Database(privateDatabase(join(root, "queue.lock")));
  try {
    lock.pragma(`busy_timeout = ${waitMs}`);
    try {
      lock.exec("begin exclusive");
    } catch {
      throw new CommandError("conflict", "The capture queue is being repaired; try again.");
    }
    try {
      return fn();
    } finally {
      lock.exec("rollback");
    }
  } finally {
    lock.close();
  }
}
