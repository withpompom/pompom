import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import Database from "better-sqlite3";
import { turnsName, wholeWord, withoutWord } from "../history/forgotten.ts";
import { DamagedDatabase, isDamage } from "../platform/damaged-database.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, privateDatabase, writePrivateFile } from "../platform/private.ts";
import { type Privacy, stricter } from "../privacy/classify.ts";
import { AskThreads, THREAD_SCHEMA } from "./ask-threads.ts";
import { CompletionRecords } from "./completion-records.ts";

/** An editor's save of a file: which one it was, and the very file it left. */
export interface LastSave {
  /** The editor's name for it, the same for every try of it. */
  save: string;
  /** Which try, counted up by the editor: an earlier one, late, never goes over a later one. */
  attempt: number;
  /** The hash of the version it was made over. */
  over: string;
  /** The hash of what it wrote. */
  hash: string;
  /** The file it left (`madeOf`): another app's, even of the same bytes, is another file. */
  made: string;
}

/**
 * What a save tried again may be written over: the version its editor read, or what an earlier try
 * of the very same save left, if the file is still that one. Undefined: an earlier try, come late.
 */
export function expectedFor(
  last: LastSave | undefined,
  now: { hash: string | null; made: string | undefined },
  save: string,
  attempt: number,
  read: string,
): string | undefined {
  if (last?.save !== save || last.over !== read) return read;
  // Two tries under one number cannot be told apart, so the second is held to be the late one.
  if (attempt <= last.attempt) return undefined;
  return last.hash === now.hash && last.made === now.made ? last.hash : read;
}

/** Which file this is, as the disk numbers and dates it: undefined when it cannot be told. */
export function madeOf(file: string): string | undefined {
  try {
    const st = lstatSync(file, { bigint: true });
    return `${st.dev}:${st.ino}:${st.mtimeNs}:${st.size}`;
  } catch {
    return undefined;
  }
}

const SCHEMA_VERSION = "1";
/** How many later saves `openVersions` looks through to see whether someone else made them. */
const LATER = 200;

/** Free space in the records file worth the one rewrite (`compact`): this much, and half the file. */
const COMPACT_AT = 16 * 1024 * 1024;
/**
 * The most kept bytes the one rewrite copies, so its one pause stays under the 100 ms search budget:
 * measured on the development Mac (21 November 2026, WAL, full fsync) at 21 ms for 4 MB kept, 87 ms for 16 MB,
 * 153 ms for 32 MB and 306 ms for 64 MB (Codex review: 64 MB was more than any budget allows).
 */
const COMPACT_MOST_KEPT = 16 * 1024 * 1024;
/** Most pages one prune gives back, so an hourly tidy never stalls a save (16 MB at 4 KB pages). */
const GIVE_BACK_PAGES = 4096;
/** SQLite's auto_vacuum value for INCREMENTAL. */
const INCREMENTAL = 2;

/** How a model call ended (step 15). */
export type CallState =
  | "preparing"
  | "sent"
  | "answered"
  | "refused"
  | "failed"
  | "not sent"
  | "cost unknown";

/** What a call included: each numbered item and the notes it came from, by path and hash. */
export interface CallReceipt {
  items: { field: string; n: number; notes: { path: string; hash: string; id?: string }[] }[];
}

export interface CallRecord {
  id: number;
  at: number;
  purpose: string;
  model: string;
  state: CallState;
  tokensIn?: number;
  tokensOut?: number;
  costMicro?: number;
  receipt?: CallReceipt;
}

/**
 * A reminder's state: open until answered (sent, or shown in Pompom), missed while the Mac was
 * asleep or off, held during a Focus session, snoozed until a time, or answered.
 */
export type ReminderState = "open" | "missed" | "held" | "snoozed" | "answered" | "shown";

export interface ReminderRow {
  key: string;
  state: ReminderState;
  at: number;
  path: string;
  day: string;
  time: string;
  line?: number;
  important: boolean;
  actionId?: string;
  nudgeAfter?: number;
  nudged: boolean;
  snoozeUntil?: number;
  /** A notice the sender failed to send, tried again at the next check. */
  unsent?: "reminder" | "nudge" | "missed" | "held";
}

/** The notices a reminder can be waiting to send again. */
type Unsent = NonNullable<ReminderRow["unsent"]>;

export function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export type OfferLineState = "offered" | "left" | "answered";
/** A task line by its exact text (no line ending) and which copy of that text in the note it is. */
export interface OfferLineKey {
  line: string;
  copy: number;
}
export interface OfferLineRow {
  typedAt: number;
  state: OfferLineState;
  /** The day the offer named, YYYY-MM-DD. */
  day: string;
}
const OFFER_KEPT_MS = 3 * 24 * 60 * 60 * 1000;
const OFFER_LINES_MAX = 2000;
const offerHash = (text: string) => sha256(Buffer.from(text, "utf8"));
export const offerLineId = (l: OfferLineKey) => `${l.copy}\0${l.line}`;

export interface GitFile {
  path: string;
  /** The path compared the way the disk compares names: one per file. */
  key: string;
  blob: string;
  size: number;
  /** The inode's change time when read: moves with any change to content, mode or name. */
  ctime: number;
  ino: number;
}

/** A file changed since the last git checkpoint that holds it, and who changed it last. */
/** A file a change took away, and whose version it held then (trash plan 4.12). */
export interface Departure {
  path: string;
  author: string;
  reason: string;
  privacy: Privacy;
  /** A save of Pompom's another app overwrote before the file went: committed first, as its own. */
  over?: { hash: string; author: string; reason: string; privacy: Privacy };
  /** What history's branch held at the path when the file went: anything else there later was committed since. */
  gitBlob?: string | null;
  /**
   * What the branch held at the path, committed elsewhere since the file went, once history found
   * it ("" for no file): put back after this change's versions, and decided once, so a resume
   * after those versions went in still puts it back.
   */
  elsewhere?: string;
}

export interface DueCheckpoint {
  path: string;
  author: string;
  reason: string;
  first_at: number;
  last_at: number;
  seq: number;
  /**
   * What Pompom's last save that landed left in the file, by hash; "" when it removed it; null
   * when none of this session's saves has landed. Kept until history holds it: a later save that
   * fails never takes it away.
   */
  hash: string | null;
  /** What a write under way is putting in the file, kept before it replaces it; null otherwise. */
  pending: string | null;
  /** How private this session's saves were as they were made, the strictest of them. */
  privacy?: string | null;
  /** Who is making that write, and why: theirs if a crash leaves it and it landed. */
  pending_author?: string | null;
  pending_reason?: string | null;
}

/** The reason on a recent save that holds what Pompom had saved before another app changed it. */
export const OVERWRITTEN = "Changed by another app";

/** The start of the reason a version gets when a save could not write it (writer.ts). */
export const NOT_SAVED = "Not saved:";

/** A save's own reason, never one that reads as words a save could not write, or as the row kept for
 * another app's change (Codex's rechecks: either would hide a real save from history). */
function savedReason(reason: string): string {
  return reason.startsWith(NOT_SAVED) || reason === OVERWRITTEN ? `Saved: ${reason}` : reason;
}

export interface Version {
  id: number;
  path: string;
  /** Hash of the content saved, or null when the file did not exist yet. */
  hash: string | null;
  at: number;
  author: string;
  reason: string;
  /** Whether a git checkpoint holds this version, so recent undo may let it go. */
  checkpointed: boolean;
}

/**
 * Pompom's own records, which cannot be rebuilt from the vault: recent versions of every file it
 * writes, and later the journal, proposals, decisions and jobs. Kept apart from the index, which can
 * be rebuilt, so the two never share a fate. Every commit is flushed before it returns.
 */
export class Records {
  readonly db: Database.Database;
  /** Ask's threads: 7 days of follow-up questions, on this Mac. */
  readonly threads: AskThreads;
  /** What completion learned from you, and how often it helped: 30 days, on this Mac. */
  readonly completions: CompletionRecords;
  readonly #cacheDir: string;

  constructor(cacheDir: string) {
    // Past versions of every note live here, Private ones included: this user only, and refused
    // in a folder others can reach that cannot be made private.
    makePrivateDir(cacheDir);
    // A restore a crash interrupted is finished before the records are opened.
    finishRestore(cacheDir);
    this.#cacheDir = cacheDir;
    this.db = new Database(privateDatabase(join(cacheDir, "records.db")));
    // A damaged file (not a database, or cut short) is said in plain words naming it, and its
    // handle closed, rather than "Something went wrong" with the handle left open (v0.1.0).
    const file = join(cacheDir, "records.db");
    try {
      // A new file gives freed pages back as it goes (`prune`), so it never needs the one rewrite.
      if (Number(this.db.pragma("page_count", { simple: true })) === 0)
        this.db.pragma("auto_vacuum = INCREMENTAL");
      this.threads = new AskThreads(this.db);
      this.completions = new CompletionRecords(this.db);
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = FULL");
      // On macOS, ask the drive to flush its own cache too, so a saved version survives a power cut.
      this.db.pragma("fullfsync = ON");
      this.db.pragma("checkpoint_fullfsync = ON");
      this.db.exec(`
      create table if not exists meta (key text primary key, value text not null);
      create table if not exists blobs (hash text primary key, size integer not null, data blob not null);
      create table if not exists versions (
        id integer primary key autoincrement,
        path text not null,
        hash text,
        at integer not null,
        author text not null,
        reason text not null,
        checkpointed integer not null default 0
      );
      create index if not exists versions_by_path on versions(path, id);
      create index if not exists versions_open on versions(path, checkpointed, id);
      create table if not exists last_saves (
        path text primary key,
        save text not null,
        attempt integer not null,
        over text not null,
        hash text not null,
        made text not null,
        at integer not null
      );
      create table if not exists temps (path text primary key, dev integer, ino integer);
      create table if not exists changes (
        id integer primary key autoincrement,
        kind text not null,
        author text not null,
        reason text not null,
        state text not null,
        at integer not null,
        note text not null default '',
        checkpointed integer not null default 0
      );
      create table if not exists change_ops (
        change_id integer not null references changes(id),
        seq integer not null,
        op text not null,
        path text not null,
        to_path text,
        before_hash text,
        after_hash text,
        done integer not null default 0,
        primary key (change_id, seq)
      );
      create table if not exists due (
        path text primary key,
        author text not null,
        reason text not null,
        first_at integer not null,
        last_at integer not null,
        seq integer not null,
        hash text,
        pending text,
        pending_author text,
        pending_reason text
      );
      create table if not exists departures (
        change_id integer not null,
        path text not null,
        author text not null,
        reason text not null,
        privacy text not null,
        over_hash text,
        over_author text,
        over_reason text,
        over_privacy text,
        git_blob text,
        elsewhere text,
        primary key (change_id, path)
      );
      create table if not exists change_steps (
        change_id integer not null,
        step text not null,
        commit_id text not null,
        primary key (change_id, step)
      );
      create table if not exists privacy_pending (
        commit_id text not null,
        path text not null,
        privacy text not null,
        primary key (commit_id, path)
      );
      create table if not exists git_files (
        path text primary key,
        key text not null,
        blob text not null,
        size integer not null,
        ctime real not null,
        ino integer not null
      );
      create index if not exists git_files_by_key on git_files(key);
      create table if not exists model_calls (
        id integer primary key autoincrement,
        at integer not null,
        purpose text not null,
        model text not null,
        state text not null,
        tokens_in integer,
        tokens_out integer,
        cost_micro integer,
        receipt text
      );
      create table if not exists reminders (
        key text primary key,
        state text not null,
        at integer not null,
        path text not null,
        day text not null,
        time text not null
      ) without rowid;
      create table if not exists reminder_pending (
        path text primary key,
        since integer not null,
        zone text not null
      ) without rowid;
      create table if not exists guest_calls (
        id integer primary key autoincrement,
        at integer not null,
        client text,
        command text not null,
        outcome text not null
      );
      create index if not exists guest_calls_by_client on guest_calls(client, id);
      ${THREAD_SCHEMA}
    `);
      // A call left part way when Pompom stopped: one not yet sent was not sent; one sent may have
      // been charged, and how much is not known.
      this.db.exec(
        "update model_calls set state = 'not sent' where state = 'preparing'; update model_calls set state = 'cost unknown' where state = 'sent';",
      );
      // Reminders that stay open until answered (notifications plan): an opaque id for answering,
      // where the task was and the note's hash, whether it was marked to interrupt a Focus, when to
      // nudge, a snooze, and when it was answered. Reminders shown before this were answered by
      // then, so they never reopen.
      const reminderColumns = this.db.prepare("pragma table_info(reminders)").all() as Array<{
        name: string;
      }>;
      // Each missing column is added on its own, all in one transaction, so a stop part way leaves
      // either the old table or the whole new one. Reminders still open from before get an id.
      const have = new Set(reminderColumns.map((c) => c.name));
      this.db.transaction(() => {
        for (const [column, kind] of [
          ["action_id", "text"],
          ["line", "integer"],
          ["important", "integer not null default 0"],
          ["nudge_after", "integer"],
          ["nudged", "integer not null default 0"],
          ["snooze_until", "integer"],
          ["answered_at", "integer"],
          ["unsent", "text"],
          ["summary", "text"],
        ] as const)
          if (!have.has(column)) this.db.exec(`alter table reminders add column ${column} ${kind}`);
        this.db.exec(`
        update reminders set state = 'answered', answered_at = at where state = 'shown';
        update reminders set action_id = lower(hex(randomblob(12)))
          where action_id is null and state in ('open', 'missed', 'held', 'snoozed');
        create unique index if not exists reminders_action on reminders(action_id);
      `);
      })();
      // Offers shown on typed task lines (docs/task-reminder-offer-plan.md, part C1), so a chip not
      // answered comes back after a reload. Only hashes and times: no words of any note.
      this.db.exec(`
      create table if not exists offer_lines (
        note text not null,
        line text not null,
        copy integer not null,
        typed_at integer not null,
        state text not null,
        day text not null,
        kept_at integer not null,
        primary key (note, line, copy)
      ) without rowid;
    `);
      this.db.exec(`
      create table if not exists focus_sessions (
        id integer primary key autoincrement,
        started integer not null,
        ends integer not null,
        stopped integer
      );
    `);
      // Records made before saves were kept as pending get the column; nothing else changes.
      const dueColumns = this.db.prepare("pragma table_info(due)").all() as Array<{ name: string }>;
      for (const column of ["pending", "pending_author", "pending_reason", "privacy"])
        if (!dueColumns.some((c) => c.name === column))
          this.db.exec(`alter table due add column ${column} text`);
      // Each recent save carries how private it was when saved (step 13); older rows have none and
      // count as unknown.
      const versionColumns = this.db.prepare("pragma table_info(versions)").all() as Array<{
        name: string;
      }>;
      if (!versionColumns.some((c) => c.name === "privacy"))
        this.db.exec("alter table versions add column privacy text");
      // Each side of a recent change carries how private it was when the change was made, as a
      // saved version does; changes recorded before the columns existed count as unknown.
      const opColumns = this.db.prepare("pragma table_info(change_ops)").all() as Array<{
        name: string;
      }>;
      // A rebased undo (Day-first D): the version the file had when its undo began, the version the
      // undo leaves (the note now, less only what the change added), and how private that one is.
      for (const column of [
        "before_privacy",
        "after_privacy",
        "undo_from",
        "undo_to",
        "undo_privacy",
      ])
        if (!opColumns.some((c) => c.name === column))
          this.db.exec(`alter table change_ops add column ${column} text`);
      // A version saved only because the file moved or was renamed holds no edit of its words.
      // Versions saved before the column existed cannot be told apart from edits: the id the marking
      // began at is kept, so that what lies before it is known to be unmarked (see the index's
      // `#noteOrigin`, which does not count those as you writing).
      if (!versionColumns.some((c) => c.name === "moved")) {
        this.db.exec("alter table versions add column moved integer");
        this.db
          .prepare("insert or ignore into meta(key, value) values ('moved_from', ?)")
          .run(
            String(
              ((this.db.prepare("select max(id) as m from versions").get() as { m: number | null })
                .m ?? 0) + 1,
            ),
          );
      }
      // A change may carry a guard: what must still hold to finish it after a crash.
      const changeColumns = this.db.prepare("pragma table_info(changes)").all() as Array<{
        name: string;
      }>;
      if (!changeColumns.some((c) => c.name === "guard"))
        this.db.exec("alter table changes add column guard text");
      // What a second Mac committed at a departed path, decided once so a resume puts it back too.
      const departureColumns = this.db.prepare("pragma table_info(departures)").all() as Array<{
        name: string;
      }>;
      if (!departureColumns.some((c) => c.name === "elsewhere"))
        this.db.exec("alter table departures add column elsewhere text");
      // A caller may name its change by a key of its own, to find it again after a crash.
      if (!changeColumns.some((c) => c.name === "op_key"))
        this.db.exec("alter table changes add column op_key text");
      // A folder's own move, as asked, so its undo knows the folder (folder icons).
      if (!changeColumns.some((c) => c.name === "folder_move"))
        this.db.exec("alter table changes add column folder_move text");
      // Filing kept a Maybe's quoted line in words, the line's number in front, until 12 December
      // 2026: blanked here, where every command that opens the records passes, `forget` included
      // (its rewrite of the file then clears the freed bytes). What is kept now is a hash, with no
      // line break in it. An answer to a blanked showing lapses and comes back as new. Done once,
      // and marked with it: every later opening would otherwise look through every showing.
      if (this.meta("filing-evidence-cleared") === undefined)
        this.db.transaction(() => {
          this.#clearQuoted();
          this.setMeta("filing-evidence-cleared", "1");
        })();
      // Every change under one capture's keys, found by a range (Journal.keyedPrefix).
      this.db.exec("create index if not exists changes_by_key on changes(op_key)");
      // A file arriving at a path marks the sides kept there (Records.arrived): found by path.
      this.db.exec("create index if not exists change_ops_by_path on change_ops(path)");
      this.db.exec(
        "create index if not exists change_ops_by_to on change_ops(to_path) where to_path is not null",
      );
      // At hand reads what a crash interrupted on every list: these few rows, not the whole journal.
      this.db.exec(
        "create index if not exists changes_needs_you on changes(id) where state = 'needs-you'",
      );
      // This records file's own random id, given once when it is made: a deleted, restored or
      // copied-in file has another, so a capture that remembers the id can tell it is not the same
      // journal (docs/capture-step2-plan.md part A, trust).
      this.db
        .prepare("insert or ignore into meta(key, value) values ('records_id', ?)")
        .run(randomBytes(12).toString("hex"));
      const row = this.db.prepare("select value from meta where key = 'schema'").get() as
        | { value: string }
        | undefined;
      if (!row) this.db.prepare("insert into meta values ('schema', ?)").run(SCHEMA_VERSION);
      else if (row.value !== SCHEMA_VERSION)
        throw new Error(
          `Pompom's records use schema ${row.value}; this version reads ${SCHEMA_VERSION}.`,
        );
    } catch (error) {
      // Only a damaged file's handle is closed here: on any other error the handle stays as it
      // was before (a migration cut short is looked at through it).
      if (!isDamage(error)) throw error;
      try {
        this.db.close();
      } catch {
        // Closing a damaged handle can fail too; the damage is the one to say.
      }
      throw new DamagedDatabase(file, "cache", { cause: error });
    }
  }

  /**
   * How private a version is, worked out when it is saved, so a later change of settings cannot
   * reopen it. Set by the writer, which knows the vault; without it every version is unknown.
   */
  classify: ((path: string, content: Uint8Array | null) => Privacy) | undefined;
  /** The change whose parts are being made now (set by the journal), whose own sides stand. */
  applying: number | undefined;

  /** How private these bytes are at this path now, as a version saved now is judged. */
  classifyAt(path: string, content: Uint8Array | null): Privacy {
    return this.#classifyVersion(path, content);
  }

  #classifyVersion(path: string, content: Uint8Array | null): Privacy {
    try {
      return this.classify?.(path, content) ?? "unknown";
    } catch {
      return "unknown";
    }
  }

  /**
   * How private each file of a commit was when saved, kept before the branch moves to it and until
   * its privacy record is written, so a failure or a crash between cannot lose the mark.
   */
  setPrivacyPending(commit: string, marks: Map<string, Privacy>): void {
    const put = this.db.prepare("insert or replace into privacy_pending values (?, ?, ?)");
    this.db.transaction(() => {
      for (const [path, p] of marks) put.run(commit, path, p);
    })();
  }

  privacyPending(commit: string): Map<string, Privacy> | undefined {
    const rows = this.db
      .prepare("select path, privacy from privacy_pending where commit_id = ?")
      .all(commit) as { path: string; privacy: Privacy }[];
    return rows.length ? new Map(rows.map((r) => [r.path, r.privacy])) : undefined;
  }

  clearPrivacyPending(commits: string[]): void {
    const del = this.db.prepare("delete from privacy_pending where commit_id = ?");
    this.db.transaction(() => {
      for (const c of commits) del.run(c);
    })();
  }

  /**
   * Every stored version of a file that recent undo keeps: saved versions with the privacy they had
   * when saved, and the content before and after each change. For the quotation check (13C).
   */
  storedTexts(): {
    kind: "version" | "change";
    path: string;
    toPath?: string;
    hash: string;
    privacy?: Privacy;
  }[] {
    const out: {
      kind: "version" | "change";
      path: string;
      toPath?: string;
      hash: string;
      privacy?: Privacy;
    }[] = [];
    for (const v of this.db
      .prepare("select path, hash, privacy from versions where hash is not null")
      .all() as { path: string; hash: string; privacy: string | null }[])
      out.push({
        kind: "version",
        path: v.path,
        hash: v.hash,
        privacy: v.privacy === "public" || v.privacy === "private" ? v.privacy : "unknown",
      });
    const known = (p: string | null): Privacy =>
      p === "public" || p === "private" ? p : "unknown";
    for (const c of this.db
      .prepare(
        "select path, to_path, before_hash, after_hash, before_privacy, after_privacy, undo_to, undo_privacy from change_ops",
      )
      .all() as {
      path: string;
      to_path: string | null;
      before_hash: string | null;
      after_hash: string | null;
      before_privacy: string | null;
      after_privacy: string | null;
      undo_to: string | null;
      undo_privacy: string | null;
    }[])
      for (const [hash, privacy] of [
        [c.before_hash, c.before_privacy],
        [c.after_hash, c.after_privacy],
        [c.undo_to, c.undo_privacy],
      ] as const)
        if (hash)
          out.push({
            kind: "change",
            path: c.path,
            ...(c.to_path ? { toPath: c.to_path } : {}),
            hash,
            // How private that side was when the change was made: both sides of every change
            // were unknown before, so a public note Pompom rewrote (a rename's links) counted as
            // private text for seven days.
            privacy: known(privacy),
          });
    // The latest saves still waiting for their checkpoint (the bytes Pompom left in the file, and
    // one going in), with how private the session's saves were as made: a private save, its tag
    // since unmarked private, was in neither the versions nor history (Codex, 14 November 2026).
    for (const d of this.db.prepare("select path, hash, pending, privacy from due").all() as {
      path: string;
      hash: string | null;
      pending: string | null;
      privacy: string | null;
    }[])
      for (const hash of new Set([d.hash, d.pending]))
        if (hash && this.#hasBlob(hash))
          out.push({ kind: "version", path: d.path, hash, privacy: known(d.privacy) });
    // A save of Pompom's another app overwrote just before the file went to the trash, kept until
    // history holds it (trash plan 4.12), with how private it was when saved.
    for (const d of this.db
      .prepare("select path, over_hash, over_privacy from departures where over_hash is not null")
      .all() as { path: string; over_hash: string; over_privacy: string | null }[])
      out.push({
        kind: "version",
        path: d.path,
        hash: d.over_hash,
        privacy:
          d.over_privacy === "public" || d.over_privacy === "private" ? d.over_privacy : "unknown",
      });
    return out;
  }

  /** The call log (step 15): a call about to be made. Throws if it cannot be written. */
  callPreparing(o: { at: number; purpose: string; model: string }): number {
    return Number(
      this.db
        .prepare("insert into model_calls(at, purpose, model, state) values (?, ?, ?, 'preparing')")
        .run(o.at, o.purpose, o.model).lastInsertRowid,
    );
  }

  /** The call's request is going now, with what was in it: notes by path and hash, never text. */
  callSent(id: number, receipt: CallReceipt): void {
    this.db
      .prepare("update model_calls set state = 'sent', receipt = ? where id = ?")
      .run(JSON.stringify(receipt), id);
  }

  /** How a call ended, and what it cost when that is known. */
  callFinished(
    id: number,
    o: {
      state: CallState;
      tokensIn?: number;
      tokensOut?: number;
      costMicro?: number;
    },
  ): void {
    this.db
      .prepare(
        "update model_calls set state = ?, tokens_in = ?, tokens_out = ?, cost_micro = ? where id = ?",
      )
      .run(o.state, o.tokensIn ?? null, o.tokensOut ?? null, o.costMicro ?? null, id);
  }

  /** The newest calls first. */
  /**
   * An outside client's call (step 14): when, which client (or none), the command's registry name
   * or "unknown", and how it ended. Never a token, an input, a path or note text. Kept 30 days.
   */
  guestCall(at: number, client: string | null, command: string, outcome: string): void {
    this.db
      .prepare("insert into guest_calls(at, client, command, outcome) values (?, ?, ?, ?)")
      .run(at, client, command, outcome);
    this.db.prepare("delete from guest_calls where at < ?").run(at - 30 * 24 * 60 * 60 * 1000);
  }

  /**
   * Claim a reminder (step 19): true only for the call that recorded it, so it is shown or counted
   * missed once, whatever restarts or overlaps. Written before anything is sent.
   */
  claimReminder(r: {
    key: string;
    state: ReminderState;
    at: number;
    path: string;
    day: string;
    time: string;
    line?: number;
    important?: boolean;
    actionId?: string;
    nudgeAfter?: number;
    /** The notice to send, recorded with the claim and cleared once it is sent. */
    unsent?: Unsent;
  }): boolean {
    return (
      this.db
        .prepare(
          "insert or ignore into reminders(key, state, at, path, day, time, line, important, action_id, nudge_after, unsent) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          r.key,
          r.state,
          r.at,
          r.path,
          r.day,
          r.time,
          r.line ?? null,
          r.important ? 1 : 0,
          r.actionId ?? null,
          r.nudgeAfter ?? null,
          r.unsent ?? null,
        ).changes === 1
    );
  }

  /** Every reminder not yet answered, oldest first. */
  openReminders(): ReminderRow[] {
    return (
      this.db
        .prepare(
          "select key, state, at, path, day, time, line, important, action_id, nudge_after, nudged, snooze_until, unsent from reminders where state in ('open', 'missed', 'held', 'snoozed') order by day, time, at",
        )
        .all() as {
        key: string;
        state: ReminderState;
        at: number;
        path: string;
        day: string;
        time: string;
        line: number | null;
        important: number;
        action_id: string | null;
        nudge_after: number | null;
        nudged: number;
        snooze_until: number | null;
        unsent: Unsent | null;
      }[]
    ).map((r) => ({
      key: r.key,
      state: r.state,
      at: r.at,
      path: r.path,
      day: r.day,
      time: r.time,
      ...(r.line !== null ? { line: r.line } : {}),
      important: r.important === 1,
      ...(r.action_id ? { actionId: r.action_id } : {}),
      ...(r.nudge_after !== null ? { nudgeAfter: r.nudge_after } : {}),
      nudged: r.nudged === 1,
      ...(r.snooze_until !== null ? { snoozeUntil: r.snooze_until } : {}),
      ...(r.unsent !== null ? { unsent: r.unsent } : {}),
    }));
  }

  /**
   * Mark a notice as sent: only while the reminder is still the sending it was (the same id), so
   * a send finishing after an answer or a snooze changes nothing. `nudgeAfter`: a reminder's nudge
   * counts from when it was sent, not from when it was first tried.
   */
  markSent(
    key: string,
    actionId: string | undefined,
    summary?: "missed" | "held",
    nudgeAfter?: number,
  ): void {
    this.db
      .prepare(
        `update reminders set unsent = null, summary = coalesce(?, summary),
           nudge_after = coalesce(?, nudge_after) where key = ? and action_id is ?`,
      )
      .run(summary ?? null, nudgeAfter ?? null, key, actionId ?? null);
  }

  /** The summaries still speaking for a reminder that waits: they stay in Notification Centre. */
  liveSummaries(): ("missed" | "held")[] {
    return (
      this.db
        .prepare(
          "select distinct summary from reminders where summary is not null and state in ('open', 'missed', 'held', 'snoozed')",
        )
        .all() as { summary: "missed" | "held" }[]
    ).map((r) => r.summary);
  }

  /** Where a reminder's note is now, once it was renamed or moved. */
  placeReminder(key: string, path: string): void {
    this.db.prepare("update reminders set path = ? where key = ?").run(path, key);
  }

  /** One reminder as it is now, to look again just before sending. */
  reminderRow(key: string): ReminderRow | null {
    return this.openReminders().find((r) => r.key === key) ?? null;
  }

  /** One reminder by its opaque action id. */
  reminderByAction(actionId: string): (ReminderRow & { answeredAt?: number }) | null {
    const r = this.db
      .prepare(
        "select key, state, at, path, day, time, line, important, answered_at from reminders where action_id = ?",
      )
      .get(actionId) as
      | {
          key: string;
          state: ReminderState;
          at: number;
          path: string;
          day: string;
          time: string;
          line: number | null;
          important: number;
          answered_at: number | null;
        }
      | undefined;
    if (!r) return null;
    return {
      key: r.key,
      state: r.state,
      at: r.at,
      path: r.path,
      day: r.day,
      time: r.time,
      ...(r.line !== null ? { line: r.line } : {}),
      important: r.important === 1,
      actionId,
      nudged: false,
      ...(r.answered_at !== null ? { answeredAt: r.answered_at } : {}),
    };
  }

  /**
   * Move a reminder from one state to another, only if it is still in one of `from`: true for the
   * one call that did it, so a second click, a second tab or the helper never act twice.
   */
  moveReminder(
    key: string,
    from: ReminderState[],
    to: ReminderState,
    set: {
      at?: number;
      snoozeUntil?: number | null;
      nudgeAfter?: number | null;
      nudged?: boolean;
      /** A new opaque id: each time a reminder is sent again, older notifications' answers lapse. */
      actionId?: string;
      unsent?: Unsent | null;
    } = {},
    /** Only if its snooze still ends then: an answer since then wins over a check's older view. */
    ifSnoozeUntil?: number,
  ): boolean {
    const fields = ["state = ?"];
    const args: unknown[] = [to];
    if (set.actionId !== undefined) {
      fields.push("action_id = ?");
      args.push(set.actionId);
    }
    if (set.unsent !== undefined) {
      fields.push("unsent = ?");
      args.push(set.unsent);
    }
    if (to === "answered") {
      fields.push("answered_at = ?");
      args.push(set.at ?? Date.now());
    }
    if (set.snoozeUntil !== undefined) {
      fields.push("snooze_until = ?");
      args.push(set.snoozeUntil);
    }
    if (set.nudgeAfter !== undefined) {
      fields.push("nudge_after = ?");
      args.push(set.nudgeAfter);
    }
    if (set.nudged !== undefined) {
      fields.push("nudged = ?");
      args.push(set.nudged ? 1 : 0);
    }
    return (
      this.db
        .prepare(
          `update reminders set ${fields.join(", ")} where key = ? and state in (${from.map(() => "?").join(", ")})${ifSnoozeUntil === undefined ? "" : " and snooze_until = ?"}`,
        )
        .run(...args, key, ...from, ...(ifSnoozeUntil === undefined ? [] : [ifSnoozeUntil]))
        .changes === 1
    );
  }

  /** Claim a reminder's one second nudge: true only for the call that claimed it. */
  claimNudge(key: string, unsent?: Unsent): boolean {
    return (
      this.db
        .prepare(
          "update reminders set nudged = 1, unsent = ? where key = ? and state = 'open' and nudged = 0",
        )
        .run(unsent ?? null, key).changes === 1
    );
  }

  /** The Focus session in force at a moment, if any. */
  focusAt(now: number): { id: number; started: number; ends: number } | null {
    return (
      (this.db
        .prepare(
          "select id, started, ends from focus_sessions where stopped is null and started <= ? and ends > ? order by id desc limit 1",
        )
        .get(now, now) as { id: number; started: number; ends: number } | undefined) ?? null
    );
  }

  /** Start a Focus session, ending any in force. */
  startFocus(now: number, minutes: number): { id: number; started: number; ends: number } {
    return this.db.transaction(() => {
      this.db
        .prepare("update focus_sessions set stopped = ? where stopped is null and ends > ?")
        .run(now, now);
      const ends = now + minutes * 60_000;
      const id = Number(
        this.db.prepare("insert into focus_sessions(started, ends) values (?, ?)").run(now, ends)
          .lastInsertRowid,
      );
      return { id, started: now, ends };
    })();
  }

  /** End the Focus session in force now, if any. */
  stopFocus(now: number): boolean {
    return (
      this.db
        .prepare(
          "update focus_sessions set stopped = ? where stopped is null and started <= ? and ends > ?",
        )
        .run(now, now, now).changes > 0
    );
  }

  /** Reminders recorded, by key. */
  reminderStates(): Map<string, { state: string; at: number }> {
    const rows = this.db.prepare("select key, state, at from reminders").all() as {
      key: string;
      state: string;
      at: number;
    }[];
    return new Map(rows.map((r) => [r.key, { state: r.state, at: r.at }]));
  }

  /** The recorded reminders among these keys only (at most a few hundred are asked for). */
  reminderStatesFor(keys: string[]): Map<string, { state: string; at: number }> {
    const out = new Map<string, { state: string; at: number }>();
    for (let i = 0; i < keys.length; i += 500) {
      const part = keys.slice(i, i + 500);
      const rows = this.db
        .prepare(
          `select key, state, at from reminders where key in (${part.map(() => "?").join(",")})`,
        )
        .all(...part) as { key: string; state: string; at: number }[];
      for (const r of rows) out.set(r.key, { state: r.state, at: r.at });
    }
    return out;
  }

  /**
   * A note whose reminders could not be read (step 19): looked at again from `since`, in the zone
   * then in force, once it can be. The earliest window is kept.
   */
  pendReminderNote(path: string, since: number, zone: string): void {
    this.db
      .prepare("insert or ignore into reminder_pending(path, since, zone) values (?, ?, ?)")
      .run(path, since, zone);
  }

  pendingReminderNotes(): { path: string; since: number; zone: string }[] {
    return this.db.prepare("select path, since, zone from reminder_pending").all() as {
      path: string;
      since: number;
      zone: string;
    }[];
  }

  clearPendingReminderNote(path: string): void {
    this.db.prepare("delete from reminder_pending where path = ?").run(path);
  }

  /** When reminders were last looked for, ms; undefined before the first time. */
  lastReminderCheck(): number | undefined {
    const row = this.db.prepare("select value from meta where key = 'reminder_check'").get() as
      | { value: string }
      | undefined;
    return row ? Number(row.value) : undefined;
  }

  /** Record when reminders were last looked for, and in which time zone. */
  setLastReminderCheck(at: number, zone?: string): void {
    this.db.prepare("insert or replace into meta values ('reminder_check', ?)").run(String(at));
    if (zone) this.db.prepare("insert or replace into meta values ('reminder_zone', ?)").run(zone);
  }

  /** The time zone reminders were last worked out in. */
  reminderZone(): string | undefined {
    const row = this.db.prepare("select value from meta where key = 'reminder_zone'").get() as
      | { value: string }
      | undefined;
    return row?.value;
  }

  /**
   * The kept offers of a note's lines, found by each line's exact text and which copy of it in the
   * note it is (part C1).
   */
  offerLines(path: string, lines: OfferLineKey[], now: number): Map<string, OfferLineRow> {
    const note = offerHash(path);
    // An offered record past its three days is not found, even before a tidy removes it.
    const get = this.db.prepare(
      "select typed_at, state, day from offer_lines where note = ? and line = ? and copy = ? and (state != 'offered' or typed_at >= ?)",
    );
    const found = new Map<string, OfferLineRow>();
    for (const l of lines) {
      const row = get.get(note, offerHash(l.line), l.copy, now - OFFER_KEPT_MS) as
        | { typed_at: number; state: OfferLineState; day: string }
        | undefined;
      if (row) found.set(offerLineId(l), { typedAt: row.typed_at, state: row.state, day: row.day });
    }
    return found;
  }

  /**
   * Keep a line's offer, or mark it left or answered. An offered record goes three days after its
   * typing; left and answered ones stay until their day has passed; at most 2,000 are kept, offered
   * ones going first, oldest first.
   */
  keepOfferLine(path: string, l: OfferLineKey & OfferLineRow, now: number, today: string): void {
    this.db.transaction(() => {
      // A late "keep" from another tab never undoes a decision on the same typing; a newer typing
      // of the same words is a new line, and starts afresh.
      this.db
        .prepare(
          `insert into offer_lines values (?, ?, ?, ?, ?, ?, ?)
           on conflict (note, line, copy) do update set
             typed_at = excluded.typed_at, state = excluded.state, day = excluded.day,
             kept_at = excluded.kept_at
           where excluded.state != 'offered' or offer_lines.state = 'offered'
             or excluded.typed_at > offer_lines.typed_at`,
        )
        .run(offerHash(path), offerHash(l.line), l.copy, l.typedAt, l.state, l.day, now);
      this.db
        .prepare(
          "delete from offer_lines where (state = 'offered' and typed_at < ?) or (state != 'offered' and day < ?)",
        )
        .run(now - OFFER_KEPT_MS, today);
      this.db
        .prepare(
          `delete from offer_lines where (note, line, copy) in (
            select note, line, copy from offer_lines
            order by state = 'offered', kept_at desc limit -1 offset ?
          )`,
        )
        .run(OFFER_LINES_MAX);
    })();
  }

  /** A note moved or renamed by Pompom: its kept offers go with it. */
  moveOfferLines(from: string, to: string): void {
    this.db
      .prepare("update or replace offer_lines set note = ? where note = ?")
      .run(offerHash(to), offerHash(from));
  }

  /** Several writes as one, all or none. */
  inTransaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /** A client's latest calls, newest first. */
  guestCalls(client: string, limit: number): { at: number; command: string; outcome: string }[] {
    return this.db
      .prepare(
        "select at, command, outcome from guest_calls where client = ? order by id desc limit ?",
      )
      .all(client, limit) as { at: number; command: string; outcome: string }[];
  }

  calls(limit: number): CallRecord[] {
    return (
      this.db.prepare("select * from model_calls order by id desc limit ?").all(limit) as {
        id: number;
        at: number;
        purpose: string;
        model: string;
        state: CallState;
        tokens_in: number | null;
        tokens_out: number | null;
        cost_micro: number | null;
        receipt: string | null;
      }[]
    ).map((r) => ({
      id: r.id,
      at: r.at,
      purpose: r.purpose,
      model: r.model,
      state: r.state,
      ...(r.tokens_in !== null ? { tokensIn: r.tokens_in } : {}),
      ...(r.tokens_out !== null ? { tokensOut: r.tokens_out } : {}),
      ...(r.cost_micro !== null ? { costMicro: r.cost_micro } : {}),
      ...(r.receipt ? { receipt: JSON.parse(r.receipt) as CallReceipt } : {}),
    }));
  }

  /** The known cost of calls since `from`, and how many have unknown cost. */
  spendSince(from: number): { costMicro: number; unknown: number } {
    const r = this.db
      .prepare(
        "select coalesce(sum(cost_micro), 0) c, sum(state = 'cost unknown') u from model_calls where at >= ?",
      )
      .get(from) as { c: number; u: number | null };
    return { costMicro: r.c, unknown: r.u ?? 0 };
  }

  /** A recent save's privacy as recorded when it was saved; unknown for one with none. */
  versionPrivacy(id: number): Privacy {
    const r = this.db.prepare("select privacy from versions where id = ?").get(id) as
      | { privacy: string | null }
      | undefined;
    const p = r?.privacy;
    return p === "public" || p === "private" ? p : "unknown";
  }

  /**
   * Paths where a file recently came into being, by being made or moved there, newest first: the
   * versions saved with nothing before them.
   */
  arrivals(limit: number): string[] {
    return (
      this.db
        .prepare(
          "select path from versions where hash is null group by path order by max(id) desc limit ?",
        )
        .all(limit) as { path: string }[]
    ).map((r) => r.path);
  }

  /**
   * A file comes to `path` (made there, or moved there) by Pompom: what was kept of the path's
   * earlier notes, public when kept, can no longer be judged by the privacy of the note there now,
   * so it counts as unknown from here on, for as long as it is kept (Codex, 14 November 2026: a
   * note moved into Private/ and a new public note made at its old path; the old words counted
   * public then and now). Written down, not worked out when read, so it outlasts the marks that
   * showed it. The change being made keeps its own sides. A file made or moved there by another
   * app leaves no mark, as before.
   */
  arrived(path: string): void {
    // Prepared once: an import or a folder move brings thousands of files, each one arrival.
    this.#arrive ??= [
      "update versions set privacy = 'unknown' where path = @path and privacy = 'public'",
      "update departures set over_privacy = 'unknown' where path = @path and over_privacy = 'public' and change_id != @own",
      ...["before_privacy", "after_privacy", "undo_privacy"].flatMap((side) =>
        ["path", "to_path"].map(
          (at) =>
            `update change_ops set ${side} = 'unknown' where ${at} = @path and ${side} = 'public' and change_id != @own`,
        ),
      ),
    ].map((sql) => this.db.prepare(sql));
    for (const st of this.#arrive) st.run({ path, own: this.applying ?? -1 });
  }
  #arrive: ReturnType<Database.Database["prepare"]>[] | undefined;

  /** Save one version of a file; `content` null records that it did not exist. Returns its id. */
  saveVersion(
    path: string,
    content: Uint8Array | null,
    o: { author: string; reason: string; at: number; moved?: boolean },
  ): number {
    const hash = content ? sha256(content) : null;
    return this.db.transaction(() => {
      if (content) this.putBlob(content);
      else this.arrived(path);
      // These bytes may be a save of this session, classified when it was made: that mark stands
      // if stricter, so settings changed since cannot weaken the version kept.
      const due = this.db
        .prepare("select hash, pending, privacy from due where path = ?")
        .get(path) as
        | { hash: string | null; pending: string | null; privacy: string | null }
        | undefined;
      let privacy = this.#classifyVersion(path, content);
      if (
        hash &&
        due &&
        (due.hash === hash || due.pending === hash) &&
        (due.privacy === "public" || due.privacy === "private" || due.privacy === "unknown")
      )
        privacy = stricter(privacy, due.privacy);
      if (due?.hash && due.hash !== hash) this.#keepOverwritten(path, due.hash, due.privacy, o.at);
      this.markDue(path, o);
      return Number(
        this.db
          .prepare(
            "insert into versions (path, hash, at, author, reason, privacy, moved) values (?, ?, ?, ?, ?, ?, ?)",
          )
          .run(path, hash, o.at, o.author, savedReason(o.reason), privacy, o.moved ? 1 : null)
          .lastInsertRowid,
      );
    })();
  }

  /**
   * A save of Pompom's still waiting for its checkpoint, which the file no longer holds: another
   * app wrote over it, and the change being made now replaces that app's version in turn. Once
   * this change's own save is the one waiting, no record would lead to the earlier save (found by
   * hunt W, 14 November 2026: a sync landing between two saves lost the first one's words). It
   * is kept among the recent saves first, as the version another app then changed, in a row that
   * never expires: an ordinary recent save of the same bytes would go with the next checkpoint,
   * which never had them (Codex, 14 November 2026: save W, V, W, another app's X, then Y). In the
   * caller's transaction.
   */
  #keepOverwritten(path: string, saved: string, was: string | null, at: number): void {
    let bytes: Buffer;
    try {
      bytes = this.blob(saved);
    } catch {
      // Not kept, or damaged: nothing of Pompom's to keep.
      return;
    }
    // As private as the session's saves were when made, or as the bytes read now if stricter.
    const now = this.#classifyVersion(path, bytes);
    const privacy =
      was === "public" || was === "private" || was === "unknown" ? stricter(now, was) : now;
    // One row for each time it happens, so each app's change is told apart for as long as the save
    // that wrote over it can be undone. A row whose save has gone leads nowhere any more and goes,
    // its privacy kept with the bytes (Codex, 19 December 2026).
    const same = this.db
      .prepare(
        `select id, privacy, exists(select 1 from versions o where o.path = v.path and o.at = v.at
           and o.id > v.id and o.reason <> @reason) as held
         from versions v where path = @path and hash = @saved and reason = @reason`,
      )
      .all({ path, saved, reason: OVERWRITTEN }) as {
      id: number;
      privacy: string | null;
      held: number;
    }[];
    let strictest = privacy;
    for (const r of same) {
      strictest = stricter(
        strictest,
        r.privacy === "public" || r.privacy === "private" ? r.privacy : "unknown",
      );
      if (!r.held) this.db.prepare("delete from versions where id = ?").run(r.id);
    }
    this.db
      .prepare(
        "insert into versions (path, hash, at, author, reason, privacy) values (?, ?, ?, ?, ?, ?)",
      )
      .run(path, saved, at, "another app", OVERWRITTEN, strictest);
  }

  /**
   * Store bytes once by their hash and return it. A stored copy is reused only if it still reads
   * back as these bytes; otherwise it is replaced, so a damaged copy is never taken for a saved one.
   */
  putBlob(content: Uint8Array): string {
    const hash = sha256(content);
    const old = this.db.prepare("select data from blobs where hash = ?").get(hash) as
      | { data: Buffer }
      | undefined;
    if (!old || !readsBackAs(old.data, hash)) {
      const data = zstdCompressSync(content);
      if (!readsBackAs(data, hash)) throw new Error("A version could not be stored intact");
      this.db
        .prepare("insert or replace into blobs (hash, size, data) values (?, ?, ?)")
        .run(hash, content.length, data);
    }
    return hash;
  }

  /** Whether these bytes are kept (a save waiting for its checkpoint may have none). */
  #hasBlob(hash: string): boolean {
    return this.db.prepare("select 1 from blobs where hash = ?").get(hash) !== undefined;
  }

  /** The bytes stored under a hash, checked. */
  blob(hash: string): Buffer {
    const row = this.db.prepare("select data from blobs where hash = ?").get(hash) as
      | { data: Buffer }
      | undefined;
    if (!row) throw new Error(`Stored content ${hash.slice(0, 12)} is missing`);
    const bytes = zstdDecompressSync(row.data);
    if (sha256(bytes) !== hash) throw new Error(`Stored content ${hash.slice(0, 12)} is damaged`);
    return bytes;
  }

  versions(path: string): Version[] {
    return (
      this.db.prepare("select * from versions where path = ? order by id desc").all(path) as Array<
        Omit<Version, "checkpointed"> & { checkpointed: number }
      >
    ).map((v) => ({ ...v, checkpointed: v.checkpointed === 1 }));
  }

  /**
   * The saves of a file not yet in a checkpoint, oldest first, at most `limit`; and whether a save
   * after those was made by anyone but you. Only those rows are read, however long the story is.
   */
  openVersions(
    path: string,
    limit: number,
  ): { rows: Version[]; othersAfter: boolean; more: boolean } {
    const all = (
      this.db
        .prepare(
          "select * from versions where path = ? and checkpointed = 0 order by id asc limit ?",
        )
        .all(path, limit + 1) as Array<Omit<Version, "checkpointed"> & { checkpointed: number }>
    ).map((v) => ({ ...v, checkpointed: v.checkpointed === 1 }));
    const rows = all.slice(0, limit);
    const last = rows[rows.length - 1];
    const more = all.length > limit;
    // Only the next few saves after those read are looked through: a longer run of later saves is
    // not known to be all yours, so it counts as someone else's.
    const othersAfter =
      more &&
      last !== undefined &&
      (
        this.db
          .prepare(
            "select author from versions where path = ? and checkpointed = 0 and id > ? order by id asc limit ?",
          )
          .all(path, last.id, LATER + 1) as { author: string }[]
      ).some((v, i) => i >= LATER || !["you", "pompom"].includes(v.author.toLowerCase()));
    return { rows, othersAfter, more };
  }

  /**
   * Like `content`, but "big" without decompressing when the stored copy, or what it would unpack
   * to, is over `max` bytes.
   */
  contentWithin(id: number, max: number): Buffer | null | "big" {
    const row = this.db
      .prepare(
        "select v.hash as hash, length(b.data) as packed from versions v left join blobs b on b.hash = v.hash where v.id = ?",
      )
      .get(id) as { hash: string | null; packed: number | null } | undefined;
    if (!row) throw new Error(`No version ${id}`);
    if (row.hash === null) return null;
    if ((row.packed ?? 0) > max) return "big";
    const data = this.db.prepare("select data from blobs where hash = ?").get(row.hash) as
      | { data: Buffer }
      | undefined;
    if (!data) throw new Error(`Version ${id} has lost its content`);
    let bytes: Buffer;
    try {
      bytes = zstdDecompressSync(data.data, { maxOutputLength: max });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") return "big";
      throw error;
    }
    if (sha256(bytes) !== row.hash) throw new Error(`Version ${id} is damaged`);
    return bytes;
  }

  /** The bytes of a saved version, or null for "did not exist". */
  content(id: number): Buffer | null {
    const row = this.db
      .prepare(
        "select v.hash as hash, b.data as data from versions v left join blobs b on b.hash = v.hash where v.id = ?",
      )
      .get(id) as { hash: string | null; data: Buffer | null } | undefined;
    if (!row) throw new Error(`No version ${id}`);
    if (row.hash === null) return null;
    if (!row.data) throw new Error(`Version ${id} has lost its content`);
    const bytes = zstdDecompressSync(row.data);
    if (sha256(bytes) !== row.hash) throw new Error(`Version ${id} is damaged`);
    return bytes;
  }

  /** This records file's own id, given when it was made. */
  recordsId(): string {
    return String(this.meta("records_id"));
  }

  /** The highest change id `prune` or `forget` ever removed, or 0. */
  prunedThroughId(): number {
    return Number(this.meta("pruned_through_id") ?? 0);
  }

  /** The highest change id the journal has ever given, or 0: kept by SQLite even past a removal. */
  highestChangeId(): number {
    const seq = this.db.prepare("select seq from sqlite_sequence where name = 'changes'").get() as
      | { seq: number }
      | undefined;
    return seq?.seq ?? 0;
  }

  #prunedThrough(id: number | null) {
    if (id === null || id <= this.prunedThroughId()) return;
    this.db
      .prepare("insert or replace into meta(key, value) values ('pruned_through_id', ?)")
      .run(String(id));
  }

  /**
   * Let go of versions older than `before` that a git checkpoint holds. A version no checkpoint holds
   * is never let go, so recent undo can only shrink once history has the change.
   */
  prune(before: number): number {
    const n = this.#pruneRows(before);
    this.#giveBack();
    return n;
  }

  /**
   * Give the pages pruning freed back to the disk, a bounded step at a time, so the file (and each
   * backup that copies it) shrinks to what is kept without a stall. Only once the file gives pages
   * back as it goes: a new file does from the start, an older one after `compact`.
   */
  #giveBack(): void {
    try {
      if (Number(this.db.pragma("auto_vacuum", { simple: true })) !== INCREMENTAL) return;
      if (Number(this.db.pragma("freelist_count", { simple: true })) === 0) return;
      // Never waiting on another connection: a save or a search behind this would wait too.
      this.#withoutWaiting(() => {
        this.db.pragma(`incremental_vacuum(${GIVE_BACK_PAGES})`);
        this.db.pragma("wal_checkpoint(TRUNCATE)");
      });
    } catch {
      // Busy (another connection holds the file): what was pruned stands; the next prune tries again.
    }
  }

  /** Run `fn` with SQLite's busy wait off, so a lock held elsewhere fails at once; then put it back. */
  #withoutWaiting<T>(fn: () => T): T {
    const wait = Number(this.db.pragma("busy_timeout", { simple: true }));
    this.db.pragma("busy_timeout = 0");
    try {
      return fn();
    } finally {
      this.db.pragma(`busy_timeout = ${wait}`);
    }
  }

  /**
   * The one rewrite of an older records file, so it gives pages back from then on: only when at
   * least `minFree` bytes and half the file are free (records: 456 MB, 21 November 2026, the
   * freed pages still holding the bytes let go), and the disk has room for the copy SQLite makes.
   * It never waits on another reader: busy, it gives up at once and stands as it was. The server
   * calls it only when no editing session is open, and only for a file whose kept part is small.
   */
  compact(
    o: { minFree?: number; diskFree?: number; maxKept?: number } = {},
  ): "done" | "not-needed" | "too-large" | "failed" {
    this.compactSizes = null;
    try {
      // Every read here as well as the rewrite never waits on another connection (Codex review).
      return this.#withoutWaiting(() => {
        if (Number(this.db.pragma("auto_vacuum", { simple: true })) === INCREMENTAL)
          return "not-needed";
        const size = Number(this.db.pragma("page_size", { simple: true }));
        const pages = Number(this.db.pragma("page_count", { simple: true }));
        const freePages = Number(this.db.pragma("freelist_count", { simple: true }));
        const free = freePages * size;
        if (free < (o.minFree ?? COMPACT_AT) || freePages * 2 < pages) return "not-needed";
        this.compactSizes = { before: pages * size, after: null };
        const kept = (pages - freePages) * size;
        // VACUUM cannot be stopped once begun and holds the server's thread while it copies what is
        // kept: only a file whose kept part copies within the search budget is rewritten. A larger
        // one still reuses its free pages inside, so it stops growing; it shrinks only when an
        // offline compaction is built (after the release candidate).
        if (kept > (o.maxKept ?? COMPACT_MOST_KEPT)) return "too-large";
        const disk = o.diskFree ?? diskFree(this.#cacheDir);
        // VACUUM writes the kept pages to a temporary copy and through the WAL: room for both.
        if (disk < 2 * kept + 64 * 1024 * 1024) return "failed";
        this.db.pragma("auto_vacuum = INCREMENTAL");
        this.db.exec("VACUUM");
        this.db.pragma("wal_checkpoint(TRUNCATE)");
        // Done whatever happens next: the size after is for the log only.
        try {
          this.compactSizes = {
            before: pages * size,
            after: Number(this.db.pragma("page_count", { simple: true })) * size,
          };
        } catch {
          // Left unknown.
        }
        return "done";
      });
    } catch {
      // Busy or out of room: SQLite rolled the VACUUM back, and the file stands as it was.
      return "failed";
    }
  }

  /** The file's size before the last `compact` and after it, when it was measured: for the log. */
  compactSizes: { before: number; after: number | null } | null = null;

  #pruneRows(before: number): number {
    return this.db.transaction(() => {
      const n = this.db
        .prepare("delete from versions where at < ? and checkpointed = 1")
        .run(before).changes;
      this.db.prepare("delete from last_saves where at < ?").run(before);
      // A finished change goes only once a git checkpoint holds its result, since its stored
      // content may be the only copy. Unfinished ones and those waiting on you always stay.
      const gone =
        "select id from changes where at < ? and checkpointed = 1 and state in ('done', 'reversed')";
      this.#prunedThrough(
        (this.db.prepare(`select max(id) as m from (${gone})`).get(before) as { m: number | null })
          .m,
      );
      this.db.prepare(`delete from departures where change_id in (${gone})`).run(before);
      this.db.prepare(`delete from change_steps where change_id in (${gone})`).run(before);
      this.db.prepare(`delete from change_ops where change_id in (${gone})`).run(before);
      this.db.prepare(`delete from changes where id in (${gone})`).run(before);
      this.db
        .prepare(
          `delete from blobs where hash not in (
            select hash from versions where hash is not null
            union select before_hash from change_ops where before_hash is not null
            union select after_hash from change_ops where after_hash is not null
            union select undo_to from change_ops where undo_to is not null
            union select hash from due where hash is not null and hash != ''
            union select pending from due where pending is not null
            union select over_hash from departures where over_hash is not null)`,
        )
        .run();
      return n;
    })();
  }

  /**
   * Note that a file is about to change, so a git checkpoint is due for it. Recorded in the same
   * transaction as the version saved before the change, so a crash after the change still finds it.
   */
  markDue(path: string, o: { author: string; reason: string; at: number }): void {
    const seq = this.#nextSeq();
    this.db
      .prepare(
        `insert into due (path, author, reason, first_at, last_at, seq, hash) values (?, ?, ?, ?, ?, ?, null)
         on conflict(path) do update set last_at = excluded.last_at, seq = excluded.seq`,
      )
      .run(path, o.author, o.reason, o.at, o.at, seq);
  }

  /** What Pompom left in the file, so the watcher can tell Pompom's own writes from other apps'. */
  setDueHash(
    path: string,
    hash: string | null,
    bytes?: Uint8Array,
    /** Who made the save that landed: its checkpoint is theirs. A save that failed never is. */
    who?: { author: string; reason: string },
  ): void {
    this.db.transaction(() => {
      // Kept until the checkpoint, so the save reaches history even if another app overwrites it.
      if (bytes) this.putBlob(bytes);
      this.db
        .prepare(
          "update due set hash = ?, pending = null, pending_author = null, pending_reason = null where path = ?",
        )
        .run(hash ?? "", path);
      // Whoever wrote it, the last editor's save named there is no longer what the file holds.
      this.db.prepare("delete from last_saves where path = ?").run(path);
      if (who)
        this.db
          .prepare("update due set author = ?, reason = ? where path = ?")
          .run(who.author, who.reason, path);
    })();
  }

  /**
   * An editor's save is in place: kept so that the same save tried again, its answer lost, is known
   * from another window's or app's of the same words (17 December 2026). Only a file's last one.
   */
  setLastSave(path: string, s: LastSave, at: number): void {
    this.db
      .prepare(
        "insert or replace into last_saves (path, save, attempt, over, hash, made, at) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(path, s.save, s.attempt, s.over, s.hash, s.made, at);
  }

  /** The last editor's save of this file, while nothing else of Pompom's has written it since. */
  lastSave(path: string): LastSave | undefined {
    return this.db
      .prepare("select save, attempt, over, hash, made from last_saves where path = ?")
      .get(path) as LastSave | undefined;
  }

  /**
   * A write is about to replace the file with these bytes: kept first, so a crash just after it
   * lands still finds them. Cleared when the write lands or fails.
   */
  setDuePending(path: string, bytes: Uint8Array, who: { author: string; reason: string }): void {
    this.db.transaction(() => {
      const hash = this.putBlob(bytes);
      // How private the save is as it is made, the strictest of the session's saves: its
      // checkpoint carries it, so a change of settings before then cannot weaken it.
      const was = this.db.prepare("select privacy from due where path = ?").get(path) as
        | { privacy: string | null }
        | undefined;
      const now = this.#classifyVersion(path, bytes);
      const keep =
        was?.privacy === "public" || was?.privacy === "private" || was?.privacy === "unknown"
          ? stricter(was.privacy, now)
          : now;
      this.db.prepare("update due set privacy = ? where path = ?").run(keep, path);
      this.db
        .prepare(
          "update due set pending = ?, pending_author = ?, pending_reason = ? where path = ?",
        )
        .run(hash, who.author, who.reason, path);
    })();
  }

  /**
   * Who wrote the file as it is now, from the save Pompom last left in it that no checkpoint has
   * taken yet (a save still going in counts): that save's author, "another app" when the file is no
   * longer what that save left, null when Pompom holds no such record. One lookup on the path.
   */
  authorOfSave(path: string, hash: string): string | null {
    const row = this.db
      .prepare("select hash, pending, author, pending_author from due where path = ?")
      .get(path) as
      | {
          hash: string | null;
          pending: string | null;
          author: string;
          pending_author: string | null;
        }
      | undefined;
    if (!row) return null;
    if (row.hash === hash) return row.author;
    if (row.pending === hash) return row.pending_author ?? row.author;
    // Pompom had saved the file and it has changed since: another app's edit.
    return row.hash !== null || row.pending !== null ? "another app" : null;
  }

  clearDuePending(path: string): void {
    this.db
      .prepare(
        "update due set pending = null, pending_author = null, pending_reason = null where path = ?",
      )
      .run(path);
  }

  /**
   * Keep a version of a file in recent saves without writing it, such as an edit set aside when
   * the user took another app's version instead. It can be put back like any recent save.
   */
  keepVersion(
    path: string,
    content: Uint8Array,
    o: { author: string; reason: string; at: number; gone?: boolean },
  ): number {
    return this.db.transaction(() => {
      const hash = this.putBlob(content);
      // Words a save could not write never expire (markCheckpointed), so a save that fails again
      // and again with the same words keeps them once (Codex, 9 December 2026).
      // Only with the same privacy as now, so a row kept while the note was public never stands
      // for words since made private (Codex's recheck).
      const privacy = this.#keptPrivacy(path, content, o.gone);
      if (o.reason.startsWith(NOT_SAVED)) {
        const same = this.db
          .prepare(
            "select id from versions where path = ? and hash = ? and privacy = ? and checkpointed = 0 and reason like 'Not saved:%' order by id desc limit 1",
          )
          .get(path, hash, privacy) as { id: number } | undefined;
        if (same) return same.id;
      }
      return Number(
        this.db
          .prepare(
            "insert into versions (path, hash, at, author, reason, privacy) values (?, ?, ?, ?, ?, ?)",
          )
          .run(path, hash, o.at, o.author, o.reason, privacy).lastInsertRowid,
      );
    })();
  }

  /**
   * How private a kept version is: as its path and text say, or as the session's saves at that path
   * were, if stricter. A note that went has no file to read, and its unsaved text may have lost the
   * tag line that made it private (Claude's review of hunt W, 14 November 2026). After a checkpoint
   * the session's record is gone: the newest recent save at the path speaks too, and a note that
   * went with no session record is kept as at least "unknown", since nothing says what it last was
   * (Codex).
   */
  #keptPrivacy(path: string, content: Uint8Array, gone = false): string {
    let privacy = this.#classifyVersion(path, content);
    const due = this.db.prepare("select privacy from due where path = ?").get(path) as
      | { privacy: string | null }
      | undefined;
    const last = this.db
      .prepare("select privacy from versions where path = ? order by id desc limit 1")
      .get(path) as { privacy: string | null } | undefined;
    for (const was of [due?.privacy, last?.privacy])
      if (was === "public" || was === "private" || was === "unknown")
        privacy = stricter(privacy, was);
    // Only the session's own record speaks for the version the note held last: a recent save's row
    // may be of the text before it (Codex's recheck: a note made private, checkpointed, then gone).
    const sessionKnew =
      due?.privacy === "public" || due?.privacy === "private" || due?.privacy === "unknown";
    return gone && !sessionKnew ? stricter(privacy, "unknown") : privacy;
  }

  /**
   * A save a crash interrupted, which may or may not have landed: kept in recent saves, where it
   * can be put back, and never guessed into history.
   */
  keepInterrupted(path: string, hash: string, author: string, at: number): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          "insert into versions (path, hash, at, author, reason, privacy) values (?, ?, ?, ?, ?, ?)",
        )
        .run(
          path,
          hash,
          at,
          author,
          "Interrupted by a crash; it may not have been saved",
          "unknown",
        );
      this.db
        .prepare(
          "update due set pending = null, pending_author = null, pending_reason = null where path = ?",
        )
        .run(path);
    })();
  }

  due(): DueCheckpoint[] {
    return this.db.prepare("select * from due order by seq").all() as DueCheckpoint[];
  }

  /** Clear what a checkpoint holds: entries no newer than `upto`, so a later change stays due. */
  clearDue(paths: string[], upto: number): void {
    const del = this.db.prepare("delete from due where path = ? and seq <= ?");
    this.db.transaction(() => {
      for (const p of paths) del.run(p, upto);
    })();
  }

  /** The newest sequence number handed out, for marking what a checkpoint covers. */
  seqNow(): number {
    return Number(this.meta("seq") ?? 0);
  }

  #nextSeq(): number {
    const n = this.seqNow() + 1;
    this.setMeta("seq", String(n));
    return n;
  }

  /** The newest version and change ids: a checkpoint started now holds everything up to these. */
  marks(): { version: number; change: number } {
    const v = this.db.prepare("select max(id) as n from versions").get() as { n: number | null };
    const c = this.db.prepare("select max(id) as n from changes").get() as { n: number | null };
    return { version: v.n ?? 0, change: c.n ?? 0 };
  }

  /** A checkpoint holds these files as they are now: their earlier versions may expire. */
  markCheckpointed(paths: string[], upto: { version: number; change: number }): void {
    const v = this.db.prepare(
      // A save a crash interrupted, a version set aside for another, words typed but not saved, or
      // a save another app wrote over before a checkpoint took it, or words a save could not write
      // ("Not saved: ..."), is never in history, so it never expires with the rest (the last but
      // one: Claude's review of hunt W, 14 November 2026; the last: Fable, 9 December 2026).
      "update versions set checkpointed = 1 where path = ? and id <= ? and checkpointed = 0 and reason not in ('Interrupted by a crash; it may not have been saved', 'Set aside for another app''s version', 'Typed but not saved', ?) and reason not like 'Not saved:%'",
    );
    this.db.transaction(() => {
      for (const p of paths) v.run(p, upto.version, OVERWRITTEN);
    })();
  }

  /**
   * Who the version a file holds now belongs to, and how private it is, for a change about to
   * take the file away (the trash, plan 4.12): read from its editing session as history would
   * read it, so history can commit it later without the session, which the change ends. The
   * session's author when these are the bytes of Pompom's last save there; otherwise another
   * app's, with that save of Pompom's named when another app overwrote it.
   */
  departure(path: string, bytes: Buffer): Omit<Departure, "path"> {
    const hash = sha256(bytes);
    const due = this.db
      .prepare("select author, reason, hash, pending, privacy from due where path = ?")
      .get(path) as
      | {
          author: string;
          reason: string;
          hash: string | null;
          pending: string | null;
          privacy: string | null;
        }
      | undefined;
    const saved = (p: string | null | undefined): Privacy | undefined =>
      p === "public" || p === "private" || p === "unknown" ? p : undefined;
    const now = this.#classifyVersion(path, bytes);
    const gitBlob =
      (
        this.db.prepare("select blob from git_files where path = ?").get(path) as
          | { blob: string }
          | undefined
      )?.blob ?? null;
    if (due && (due.hash === hash || due.pending === hash)) {
      const was = saved(due.privacy);
      return {
        gitBlob,
        author: due.author,
        reason: due.reason,
        privacy: was ? stricter(now, was) : now,
      };
    }
    const over = due?.hash ? due.hash : null;
    let overBytes: Buffer | null = null;
    if (over && due)
      try {
        overBytes = this.blob(over);
      } catch {
        // Not kept: nothing of Pompom's to put in first.
      }
    return {
      gitBlob,
      author: "another app",
      reason: "",
      privacy: now,
      ...(over && due && overBytes
        ? {
            over: {
              hash: over,
              author: due.author,
              reason: due.reason,
              privacy: saved(due.privacy) ?? this.#classifyVersion(path, overBytes),
            },
          }
        : {}),
    };
  }

  /** Record what a change took away (see `departure`), in the caller's transaction. */
  recordDepartures(changeId: number, rows: Departure[]): void {
    const insert = this.db.prepare(
      `insert or replace into departures
         (change_id, path, author, reason, privacy, over_hash, over_author, over_reason, over_privacy, git_blob)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const d of rows)
      insert.run(
        changeId,
        d.path,
        d.author,
        d.reason,
        d.privacy,
        d.over?.hash ?? null,
        d.over?.author ?? null,
        d.over?.reason ?? null,
        d.over?.privacy ?? null,
        d.gitBlob ?? null,
      );
  }

  /** Record what was found committed elsewhere at departed paths ("" for no file). */
  setElsewhere(changeId: number, found: Map<string, string | null>): void {
    const up = this.db.prepare(
      "update departures set elsewhere = ? where change_id = ? and path = ?",
    );
    this.db.transaction(() => {
      for (const [path, blob] of found) up.run(blob ?? "", changeId, path);
    })();
  }

  /** What a change took away, by path, in the order recorded. */
  departures(changeId: number): Departure[] {
    return (
      this.db
        .prepare("select * from departures where change_id = ? order by rowid")
        .all(changeId) as Array<{
        path: string;
        author: string;
        reason: string;
        privacy: string;
        over_hash: string | null;
        over_author: string | null;
        over_reason: string | null;
        over_privacy: string | null;
        git_blob: string | null;
        elsewhere: string | null;
      }>
    ).map((r) => ({
      path: r.path,
      gitBlob: r.git_blob,
      ...(r.elsewhere !== null ? { elsewhere: r.elsewhere } : {}),
      author: r.author,
      reason: r.reason,
      privacy: r.privacy as Privacy,
      ...(r.over_hash
        ? {
            over: {
              hash: r.over_hash,
              author: r.over_author ?? "pompom",
              reason: r.over_reason ?? "",
              privacy: (r.over_privacy ?? "unknown") as Privacy,
            },
          }
        : {}),
    }));
  }

  /**
   * End the editing sessions at these paths, recorded no later than `seq`: the change that took
   * the files away holds what they were (`recordDepartures`), and a note made at the path later
   * starts a session, and a privacy, of its own.
   */
  endSessions(paths: string[], seq: number): void {
    const del = this.db.prepare("delete from due where path = ? and seq <= ?");
    for (const p of paths) del.run(p, seq);
  }

  /** Every path a change after `id` touched, either side of a move: a reading from before is stale. */
  pathsChangedAfter(id: number): Set<string> {
    const out = new Set<string>();
    for (const r of this.db
      .prepare("select path, to_path from change_ops where change_id > ?")
      .iterate(id) as Iterable<{ path: string; to_path: string | null }>) {
      out.add(r.path);
      if (r.to_path) out.add(r.to_path);
    }
    return out;
  }

  /** The commits history made for a change so far, by step: a crash resumes after the last. */
  changeSteps(changeId: number): Map<string, string> {
    return new Map(
      (
        this.db
          .prepare("select step, commit_id from change_steps where change_id = ?")
          .all(changeId) as Array<{ step: string; commit_id: string }>
      ).map((r) => [r.step, r.commit_id]),
    );
  }

  /** A step's commit, recorded before history's branch moves to it. */
  setChangeStep(changeId: number, step: string, commit: string): void {
    this.db
      .prepare("insert or replace into change_steps (change_id, step, commit_id) values (?, ?, ?)")
      .run(changeId, step, commit);
  }

  /** The state a change is in now (done, reversed, open...), or undefined when it is gone. */
  changeState(id: number): string | undefined {
    return (
      this.db.prepare("select state from changes where id = ?").get(id) as
        | { state: string }
        | undefined
    )?.state;
  }

  /**
   * A checkpoint holds this change as it stood in `state`: an Undo that landed meanwhile changed
   * its state and stays to be checkpointed in turn. Its steps' records go with it, and what it
   * took away, now in history: an Undo after this is checkpointed as any change's is.
   */
  markChangeCheckpointed(id: number, state: string): void {
    this.db.transaction(() => {
      const n = this.db
        .prepare("update changes set checkpointed = 1 where id = ? and state = ?")
        .run(id, state).changes;
      if (n) {
        this.db.prepare("delete from change_steps where change_id = ?").run(id);
        this.db.prepare("delete from departures where change_id = ?").run(id);
      }
    })();
  }

  /**
   * What the last change before `id` that touched each of `paths` left there, by hash (null: no
   * file); a path no change still recorded touched is absent. The version history holds once those
   * changes are in. One pass over the ops, and each earlier change's result worked out once.
   */
  resultsBefore(id: number, paths: string[]): Map<string, string | null> {
    const wanted = new Set(paths);
    const last = new Map<string, number>();
    const list = [...wanted];
    for (let i = 0; i < list.length; i += 400) {
      const chunk = list.slice(i, i + 400);
      const marks = chunk.map(() => "?").join(", ");
      for (const r of this.db
        .prepare(
          `select change_id, path, to_path from change_ops where change_id < ? and (path in (${marks}) or to_path in (${marks}))`,
        )
        .iterate(id, ...chunk, ...chunk) as Iterable<{
        change_id: number;
        path: string;
        to_path: string | null;
      }>)
        for (const p of [r.path, r.to_path])
          if (p && wanted.has(p) && (last.get(p) ?? 0) < r.change_id) last.set(p, r.change_id);
    }
    const results = new Map<number, Map<string, string | null>>();
    const out = new Map<string, string | null>();
    for (const [path, prev] of last) {
      let result = results.get(prev);
      if (!result) {
        result = this.changeResult(prev);
        results.set(prev, result);
      }
      if (result.has(path)) out.set(path, result.get(path) ?? null);
    }
    return out;
  }

  /** A checkpoint holds every file a change touched as they are now. */
  markChangesCheckpointed(ids: number[]): void {
    const c = this.db.prepare(
      "update changes set checkpointed = 1 where id = ? and state in ('done', 'reversed')",
    );
    this.db.transaction(() => {
      for (const id of ids) c.run(id);
    })();
  }

  /** Every finished change not yet held by a checkpoint, with the files it touched. */
  /**
   * What a finished change left in each file it touched, by hash (null: no file there), from its
   * own ops: forward for a change that was done, backward for one that was undone.
   */
  changeResult(id: number): Map<string, string | null> {
    const change = this.db.prepare("select state from changes where id = ?").get(id) as
      | { state: string }
      | undefined;
    const ops = this.db
      .prepare("select * from change_ops where change_id = ? order by seq")
      .all(id) as Array<{
      op: string;
      path: string;
      to_path: string | null;
      before_hash: string | null;
      after_hash: string | null;
      undo_to: string | null;
    }>;
    const result = new Map<string, string | null>();
    if (change?.state === "reversed")
      for (const o of [...ops].reverse()) {
        if (o.op === "move" && o.to_path) result.set(o.to_path, null);
        // A rebased undo left the note as it was then, less what the change added (Day-first D).
        result.set(o.path, o.undo_to ?? o.before_hash);
      }
    else
      for (const o of ops) {
        if (o.op === "move") {
          result.set(o.path, null);
          if (o.to_path) result.set(o.to_path, o.after_hash ?? o.before_hash);
        } else if (o.op === "delete") result.set(o.path, null);
        else result.set(o.path, o.after_hash);
      }
    return result;
  }

  /** The version each file held before a change, by path (null: no file there), from its ops. */
  changeBefore(id: number): Map<string, string | null> {
    return new Map(
      (
        this.db
          .prepare("select path, before_hash from change_ops where change_id = ? order by seq")
          .all(id) as Array<{ path: string; before_hash: string | null }>
      ).map((r) => [r.path, r.before_hash]),
    );
  }

  /** The moves a change made, from and to, as it stands now (a reversed change moved back). */
  changeMoves(id: number): [string, string][] {
    const change = this.db.prepare("select state from changes where id = ?").get(id) as
      | { state: string }
      | undefined;
    const ops = this.db
      .prepare(
        "select path, to_path from change_ops where change_id = ? and op = 'move' order by seq",
      )
      .all(id) as Array<{ path: string; to_path: string | null }>;
    const moves = ops
      .filter((o) => o.to_path)
      .map((o): [string, string] => [o.path, o.to_path as string]);
    return change?.state === "reversed" ? moves.reverse().map(([a, b]) => [b, a]) : moves;
  }

  changesNotCheckpointed(
    upto: number,
  ): Array<{ id: number; author: string; reason: string; paths: string[] }> {
    const rows = this.db
      .prepare(
        `select c.id as id, c.author as author,
           case c.state when 'reversed' then 'Undone: ' || c.reason else c.reason end as reason,
           o.path as path,
           o.to_path as to_path from changes c
         join change_ops o on o.change_id = c.id
         where c.checkpointed = 0 and c.state in ('done', 'reversed') and c.id <= ?`,
      )
      .all(upto) as Array<{
      id: number;
      author: string;
      reason: string;
      path: string;
      to_path: string | null;
    }>;
    const by = new Map<number, { id: number; author: string; reason: string; paths: string[] }>();
    for (const r of rows) {
      const c = by.get(r.id) ?? { id: r.id, author: r.author, reason: r.reason, paths: [] };
      for (const p of [r.path, r.to_path]) if (p && !c.paths.includes(p)) c.paths.push(p);
      by.set(r.id, c);
    }
    return [...by.values()].sort((a, b) => a.id - b.id);
  }

  meta(key: string): string | undefined {
    return (
      this.db.prepare("select value from meta where key = ?").get(key) as
        | { value: string }
        | undefined
    )?.value;
  }

  setMeta(key: string, value: string | null): void {
    if (value === null) this.db.prepare("delete from meta where key = ?").run(key);
    else this.db.prepare("insert or replace into meta values (?, ?)").run(key, value);
  }

  /**
   * What the last checkpoint holds for each file, and how the file looked on disk when it was read,
   * so the next comparison reads again only files whose size, time or identity changed. Rebuilt
   * from the branch if lost; a size of -1 means "read it again".
   */
  gitFiles(): Map<string, GitFile> {
    const rows = this.db.prepare("select * from git_files").all() as GitFile[];
    return new Map(rows.map((r) => [r.path, r]));
  }

  /** The record for these paths only, without reading the whole of it. */
  gitFilesFor(paths: string[]): Map<string, GitFile> {
    const one = this.db.prepare("select * from git_files where path = ?");
    const out = new Map<string, GitFile>();
    for (const p of paths) {
      const r = one.get(p) as GitFile | undefined;
      if (r) out.set(p, r);
    }
    return out;
  }

  gitFilesByKey(key: string): GitFile[] {
    return this.db.prepare("select * from git_files where key = ?").all(key) as GitFile[];
  }

  setGitFiles(set: GitFile[], drop: string[]): void {
    const put = this.db.prepare(
      "insert or replace into git_files (path, key, blob, size, ctime, ino) values (?, ?, ?, ?, ?, ?)",
    );
    const del = this.db.prepare("delete from git_files where path = ?");
    this.db.transaction(() => {
      for (const p of drop) del.run(p);
      for (const f of set) put.run(f.path, f.key, f.blob, f.size, f.ctime, f.ino);
    })();
  }

  /** After a checkpoint: the branch's new tip, if it moved, and what it holds, recorded as one. */
  recordCheckpoint(head: string | null, set: GitFile[], drop: string[]): void {
    this.db.transaction(() => {
      if (head !== null) this.setMeta("git-head", head);
      this.setGitFiles(set, drop);
    })();
  }

  clearGitFiles(): void {
    this.db.prepare("delete from git_files").run();
  }

  /**
   * Forget stored contents: every saved version and journal entry whose bytes match, or that
   * belongs to one of `paths`, goes, then the bytes themselves, then the file is rewritten so no
   * freed page keeps them. Changes that are not finished are never touched: the caller checks.
   * With `paths`, `words` is the forgotten path: looked for as a whole where a path is kept, so
   * forgetting `art.md` leaves what is kept for `Start.md`; and taken out of what was said about
   * other notes, whose saves and Undo stay. `unlisted` is a deletion's own list
   * (`.trash/<id>/manifest.yaml`) without the forgotten path: null when it names nothing else,
   * undefined when it never named it.
   */
  forget(o: {
    paths?: string[];
    matches?: (bytes: Buffer) => boolean;
    words?: string[];
    unlisted?: (manifest: string, bytes: Buffer) => string | null | undefined;
  }): {
    versions: number;
    left: number;
  } {
    const hashes = new Set<string>();
    if (o.matches)
      for (const row of this.db.prepare("select hash, data from blobs").iterate() as Iterable<{
        hash: string;
        data: Buffer;
      }>) {
        let bytes: Buffer;
        try {
          bytes = zstdDecompressSync(row.data);
        } catch {
          continue;
        }
        if (o.matches(bytes)) hashes.add(row.hash);
      }
    const paths = o.paths ?? [];
    // The path itself, or its place in the trash in any deletion, one emptied long ago too.
    const inPath = (col: string) =>
      paths.length
        ? `(${col} = @w or (substr(${col}, 1, 7) = '.trash/' and substr(${col}, 7 + instr(substr(${col}, 8), '/')) = '/files/' || @w))`
        : `instr(${col}, @w) > 0`;
    // Words said, a reason or a name: holding the text; or the path, as a whole.
    if (paths.length) {
      const whole = (o.words ?? []).map(wholeWord);
      const out = (text: unknown) =>
        typeof text === "string" ? whole.reduce((t, w) => withoutWord(t, w).text, text) : text;
      const holds = (text: unknown) =>
        typeof text === "string" && whole.some((w) => withoutWord(text, w).found) ? 1 : 0;
      this.db.function("without_path", out as (text: string) => string);
      this.db.function("says_path", holds);
    }
    const says = (col: string) =>
      paths.length ? `says_path(${col})` : `instr(coalesce(${col}, ''), @w) > 0`;
    // Who made it is a name, which a path is not looked for in: a file named `you` takes no one's.
    const by = (col: string) => (paths.length ? "0" : says(col));
    const filing = this.#filingHolding(paths.length > 0);
    const threadHolds = (turns: string) =>
      paths.some((p) => turnsName(turns, p)) ||
      (o.words ?? []).some(
        (w) => !paths.includes(w) && turns.includes(JSON.stringify(w).slice(1, -1)),
      ) ||
      (o.matches?.(Buffer.from(turns)) ?? false);
    // Where the conversation's answer was kept as a note.
    const keptIn = (kept: string | null) =>
      kept !== null &&
      (paths.includes(kept) || (!paths.length && (o.words ?? []).some((w) => kept.includes(w))));
    // Files the trash kept back when it was last emptied, listed on its page.
    const noted = (): { path: string }[] => {
      try {
        const list = JSON.parse(this.meta("trash-kept") ?? "[]") as unknown;
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    };
    const isNoted = (k: { path: string }) =>
      paths.includes(k.path) ||
      (!paths.length && (o.words ?? []).some((w) => String(k.path).includes(w)));
    /** Each stored copy of a deletion's list that names the path, and the same without it. */
    const lists = () => {
      const out: { path: string; hash: string; text: string | null }[] = [];
      if (!o.unlisted) return out;
      const rows = this.db
        .prepare(
          `with held as (select path, hash from versions
             union select path, before_hash from change_ops
             union select path, after_hash from change_ops
             union select path, undo_to from change_ops)
           select h.path as path, b.hash as hash, b.data as data from held h join blobs b on b.hash = h.hash
           where h.path like '.trash/%/manifest.yaml'`,
        )
        .all() as { path: string; hash: string; data: Buffer }[];
      for (const { path, hash, data } of rows) {
        // Pompom's own list, at its one place: never a person's file of that name in the trash.
        if (!/^\.trash\/\d{8}-\d{6}-[0-9a-z]{4}\/manifest\.yaml$/.test(path)) continue;
        let text: string | null | undefined;
        try {
          text = o.unlisted(path, zstdDecompressSync(data));
        } catch {
          continue; // Not a list that reads: nothing there is known to be a path.
        }
        if (text !== undefined) out.push({ path, hash, text });
      }
      return out;
    };
    const byPath = paths.length ? `path in (${paths.map(() => "?").join(",")})` : "0";
    const byHash = hashes.size ? `hash in (${[...hashes].map(() => "?").join(",")})` : "0";
    let versions = 0;
    this.db.transaction(() => {
      // An older Pompom, still running beside this one, may have quoted words since.
      this.#clearQuoted();
      // Names and hashes of notes' last saves: only ever a help to a save tried again, so all go.
      this.db.prepare("delete from last_saves").run();
      versions = this.db
        .prepare(`delete from versions where ${byPath} or ${byHash}`)
        .run(...paths, ...hashes).changes;
      // A pending save holding the text no longer keeps its copy; the file itself is checkpointed.
      if (hashes.size) {
        this.db.prepare(`update due set hash = null where ${byHash}`).run(...hashes);
        this.db
          .prepare(`update due set pending = null where ${byHash.replace("hash in", "pending in")}`)
          .run(...hashes);
      }
      const ops = `select distinct change_id from change_ops where ${byPath.replace("path in", "path in")}
        or ${paths.length ? `to_path in (${paths.map(() => "?").join(",")})` : "0"}
        or ${hashes.size ? `before_hash in (${[...hashes].map(() => "?").join(",")}) or after_hash in (${[...hashes].map(() => "?").join(",")}) or undo_to in (${[...hashes].map(() => "?").join(",")})` : "0"}`;
      const args = [...paths, ...paths, ...hashes, ...hashes, ...hashes];
      const ids = (this.db.prepare(ops).all(...args) as Array<{ change_id: number }>).map(
        (r) => r.change_id,
      );
      // Changes whose own words hold it: their reason, note, author, or a file they touched.
      for (const w of o.words ?? []) {
        // With a path, the words alone go, below: the change is another note's.
        if (!paths.length)
          for (const r of this.db
            .prepare(
              "select id from changes where instr(reason, ?) > 0 or instr(note, ?) > 0 or instr(author, ?) > 0",
            )
            .all(w, w, w) as Array<{ id: number }>)
            ids.push(r.id);
        for (const r of this.db
          .prepare(
            `select distinct change_id as id from change_ops where ${inPath("path")} or ${inPath("coalesce(to_path, '')")}`,
          )
          .all({ w }) as Array<{ id: number }>)
          ids.push(r.id);
      }
      if (ids.length > 0) this.#prunedThrough(Math.max(...ids));
      // A save of Pompom's another app overwrote before the trash, holding the text: let go of,
      // so history never commits it; the trash's own change stays, to commit its removal.
      if (hashes.size)
        this.db
          .prepare(
            `update departures set over_hash = null, over_author = null, over_reason = null, over_privacy = null where ${byHash.replace("hash in", "over_hash in")}`,
          )
          .run(...hashes);
      const spoken = (sql: string, w: string) => {
        const s = this.db.prepare(sql);
        return paths.length ? s.run() : s.run({ w });
      };
      for (const w of o.words ?? [])
        spoken(
          `update departures set reason = '', over_reason = null where ${says("reason")} or ${says("over_reason")}`,
          w,
        );
      // History is rewritten: what was found committed elsewhere is decided again from it.
      this.db.prepare("update departures set elsewhere = null").run();
      for (const id of ids) {
        this.db.prepare("delete from departures where change_id = ?").run(id);
        this.db.prepare("delete from change_steps where change_id = ?").run(id);
        this.db.prepare("delete from change_ops where change_id = ?").run(id);
        this.db.prepare("delete from changes where id = ?").run(id);
      }
      if (paths.length) {
        this.db.exec(
          "update changes set reason = without_path(reason), note = without_path(note) where says_path(reason) or says_path(note)",
        );
        for (const table of ["versions", "due"])
          this.db.exec(`update ${table} set reason = without_path(reason) where says_path(reason)`);
      }
      // What a deletion listed, without the path: the same files are put back or undone as before.
      for (const { path, hash, text } of lists()) {
        // Nothing else listed: no list at all, on that side of each change only.
        const now = text === null ? null : this.putBlob(Buffer.from(text));
        this.db
          .prepare(
            now === null
              ? "delete from versions where @now is null and path = @path and hash = @hash"
              : "update versions set hash = @now where path = @path and hash = @hash",
          )
          .run({ now, path, hash });
        const touched = this.db
          .prepare(
            "select change_id as id, seq from change_ops where path = ? and ? in (before_hash, after_hash, undo_to)",
          )
          .all(path, hash) as { id: number; seq: number }[];
        for (const col of ["before_hash", "after_hash", "undo_to"])
          this.db
            .prepare(`update change_ops set ${col} = ? where path = ? and ${col} = ?`)
            .run(now, path, hash);
        for (const { id, seq } of touched) {
          const at = [id, seq];
          this.db
            .prepare(
              "delete from change_ops where change_id = ? and seq = ? and before_hash is null and after_hash is null",
            )
            .run(...at);
          this.db
            .prepare(
              "update change_ops set op = case when after_hash is null then 'delete' when before_hash is null then 'create' else op end where change_id = ? and seq = ? and op in ('write', 'create', 'delete')",
            )
            .run(...at);
        }
      }
      const kept = noted();
      if (kept.some(isNoted)) {
        const rest = kept.filter((k) => !isNoted(k));
        this.setMeta("trash-kept", rest.length ? JSON.stringify(rest) : null);
      }
      for (const w of o.words ?? []) {
        versions += this.db
          .prepare(
            `delete from versions where ${says("reason")} or ${by("author")} or ${inPath("path")}`,
          )
          .run({ w }).changes;
        this.db
          .prepare(
            `delete from due where ${says("reason")} or ${by("author")} or ${inPath("path")}`,
          )
          .run({ w });
        this.db.prepare(`delete from git_files where ${inPath("path")}`).run({ w });
        for (const f of filing) this.db.prepare(`delete ${f}`).run({ w });
      }
      // Ask's threads that name a forgotten note, hold a forgotten word, or match the bytes.
      for (const row of this.db.prepare("select id, kept, turns from ask_threads").all() as Array<{
        id: string;
        kept: string | null;
        turns: string;
      }>) {
        if (keptIn(row.kept) || threadHolds(row.turns))
          this.db.prepare("delete from ask_threads where id = ?").run(row.id);
      }
      if (paths.length) this.db.prepare(`delete from due where ${byPath}`).run(...paths);
      this.db
        .prepare(
          `delete from blobs where hash not in (
            select hash from versions where hash is not null
            union select before_hash from change_ops where before_hash is not null
            union select after_hash from change_ops where after_hash is not null
            union select undo_to from change_ops where undo_to is not null
            union select hash from due where hash is not null and hash != ''
            union select pending from due where pending is not null
            union select over_hash from departures where over_hash is not null)`,
        )
        .run();
    })();
    // Rewritten whole, so no freed page keeps the bytes; the log file emptied too.
    this.db.pragma("wal_checkpoint(TRUNCATE)");
    this.db.exec("VACUUM");
    const [log] = this.db.pragma("wal_checkpoint(TRUNCATE)") as Array<{ busy: number }>;
    // What is left, checked the same way it was looked for.
    let left = log && log.busy !== 0 ? 1 : 0;
    if (paths.length)
      left += (
        this.db.prepare(`select count(*) as n from versions where ${byPath}`).get(...paths) as {
          n: number;
        }
      ).n;
    for (const w of o.words ?? [])
      left += (
        this.db
          .prepare(
            `select
               (select count(*) from versions where ${says("reason")} or ${by("author")} or ${inPath("path")})
             + (select count(*) from changes where ${says("reason")} or ${says("note")} or ${by("author")})
             + (select count(*) from change_ops where ${inPath("path")} or ${inPath("coalesce(to_path, '')")})
             + (select count(*) from departures where ${inPath("path")} or ${says("reason")} or ${says("over_reason")})
             + (select count(*) from due where ${says("reason")} or ${by("author")} or ${inPath("path")})
             + (select count(*) from git_files where ${inPath("path")})
             ${filing.map((f) => `+ (select count(*) ${f})`).join(" ")} as n`,
          )
          .get({ w }) as { n: number }
      ).n;
    // Threads checked the way they were looked for.
    for (const row of this.db.prepare("select kept, turns from ask_threads").iterate() as Iterable<{
      kept: string | null;
      turns: string;
    }>)
      if (keptIn(row.kept) || threadHolds(row.turns)) left++;
    left += lists().length + noted().filter(isNoted).length;
    if (o.matches)
      for (const row of this.db.prepare("select data from blobs").iterate() as Iterable<{
        data: Buffer;
      }>)
        try {
          if (o.matches(zstdDecompressSync(row.data))) left++;
        } catch {
          left++; // unreadable, so not known to be clean
        }
    return { versions, left };
  }

  #columns(table: string): string[] {
    const found = this.db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>;
    return found.map((c) => c.name);
  }

  /** Blank a Maybe's line kept in words, as Pompom kept it until 12 December 2026. */
  #clearQuoted(): void {
    if (this.#columns("filing_shown").includes("evidence"))
      this.db.exec("update filing_shown set evidence = null where instr(evidence, char(10)) > 0");
  }

  /**
   * Filing's records that hold a word (`@w`), as `from … where …`: block ids, note ids and paths are
   * the user's own words. Places and hashes are not, so text that looks like one takes nothing.
   * With `asPath`, those of the note at that path alone.
   */
  #filingHolding(asPath: boolean): string[] {
    const has = (...cols: string[]) => cols.map((c) => `instr(${c}, @w) > 0`).join(" or ");
    // A note's key without Pompom's own part of it, and meaning's, which names none.
    const key = (c: string) =>
      `case when ${c} like '~%' then '' when ${c} like 'path:%' then substr(${c}, 6) when ${c} like 'id:%' then substr(${c}, 4) else ${c} end`;
    // A table an older Pompom made may not have every column yet.
    const ids = this.#columns("filing_shown")
      .filter((c) => /^(?:dest|block|new)_id$/.test(c))
      .map((c) => (c === "dest_id" ? key(c) : `'^' || ${c}`));
    const found =
      "select 1 from json_each(found) where instr(json_extract(value, '$.path'), @w) > 0";
    const known = this.#columns("filing_shown").includes("dest_id");
    const ofPath: Record<string, string> = {
      filing_pairs: "day = @w or dest = 'path:' || @w",
      filing_shown: `day = @w or dest = @w${known ? " or dest_id = 'path:' || @w" : ""}`,
      filing_meaning:
        "exists (select 1 from json_each(found) where json_extract(value, '$.path') = @w)",
    };
    const holding: Record<string, string> = {
      filing_pairs: `${has("day", key("dest"))} or (passage like '^%' and ${has("passage")})`,
      filing_shown: has("day", "dest", ...ids),
      filing_meaning: `exists (${found})`,
    };
    const there = this.db.prepare("select 1 from sqlite_master where type = 'table' and name = ?");
    return Object.entries(asPath ? ofPath : holding)
      .filter(([table]) => there.get(table))
      .map(([table, where]) => `from ${table} where ${where}`);
  }

  /** Changes not finished that touch one of these paths or bytes: forgetting waits for them. */
  unfinishedChanges(): Array<{ id: number; state: string }> {
    return this.db
      .prepare("select id, state from changes where state not in ('done', 'reversed')")
      .all() as Array<{ id: number; state: string }>;
  }

  /** Record a temporary file before it is made, so cleanup only ever removes Pompom's own. */
  addTemp(path: string): void {
    this.db.prepare("insert or ignore into temps (path) values (?)").run(path);
  }

  /** Once made, the temporary file's identity, so cleanup never removes a different file. */
  setTempId(path: string, dev: number, ino: number): void {
    this.db.prepare("update temps set dev = ?, ino = ? where path = ?").run(dev, ino, path);
  }

  dropTemp(path: string): void {
    this.db.prepare("delete from temps where path = ?").run(path);
  }

  temps(): Array<{ path: string; dev: number | null; ino: number | null }> {
    return this.db.prepare("select path, dev, ino from temps").all() as Array<{
      path: string;
      dev: number | null;
      ino: number | null;
    }>;
  }

  close(): void {
    this.db.close();
  }
}

function readsBackAs(data: Buffer, hash: string): boolean {
  try {
    return sha256(zstdDecompressSync(data)) === hash;
  } catch {
    return false;
  }
}

const PENDING = "restore-pending.json";

/**
 * Put restored records in place of the ones there now, which are kept aside: the current file is
 * made whole first (no write-ahead log beside it), what is about to happen is written down and
 * flushed, then two renames. If a crash comes between, opening the records finishes it. Returns
 * where the old records went, or null if there were none.
 */
export function swapInRecords(cacheDir: string, staged: string, stamp: string): string | null {
  const db = join(cacheDir, "records.db");
  let aside: string | null = null;
  if (existsSync(db)) {
    const old = new Database(privateDatabase(db));
    old.pragma("wal_checkpoint(TRUNCATE)");
    old.pragma("journal_mode = DELETE");
    old.close();
    aside = `${db}.before-restore-${stamp}`;
  }
  // Restored records are another journal from the captures' point of view: an older copy of
  // this one may say a Keep is done that was undone since. A new id makes every capture that
  // remembers the old one treat what it says as unsure (docs/capture-step2-plan.md part A).
  const restored = new Database(privateDatabase(staged));
  try {
    restored
      .prepare("insert or replace into meta(key, value) values ('records_id', ?)")
      .run(randomBytes(12).toString("hex"));
  } finally {
    restored.close();
  }
  // The note, and the staged file's place in the folder, are on disk before anything moves.
  makePrivateDir(cacheDir);
  const pending = join(cacheDir, PENDING);
  // Whole and flushed beside it, then renamed into place: a crash or a full disk never leaves a
  // half-written note, which every later start would stop at.
  writePrivateFile(pending, JSON.stringify({ staged, aside }));
  flushFolder(cacheDir);
  finishRestore(cacheDir);
  return aside;
}

/** What writePrivateFile leaves if stopped before its rename: no other file beside the note. */
const NOTE_HALF_MADE = /^restore-pending\.json\.[0-9a-f]{12}\.tmp$/;

/** Whether a note was made and never written: empty, or only the zeros a power cut leaves. */
function neverWritten(file: string): boolean {
  try {
    return readFileSync(file).every((b) => b === 0);
  } catch {
    return false;
  }
}

function flushFolder(dir: string): void {
  // Windows cannot open a folder to flush it (platform.ts, flushesFolders).
  if (!platform().flushesFolders) return;
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Finish a records swap a crash interrupted, from the note written before it began. A note that
 * cannot be read, or a swap with neither the restored nor any records in place, stops here rather
 * than let fresh, empty records be made over the user's.
 */
export function finishRestore(cacheDir: string): void {
  const pending = join(cacheDir, PENDING);
  const db = join(cacheDir, "records.db");
  // An empty note (zeros, after a power cut) is an older Pompom's, stopped as it wrote it: nothing
  // moves before the note is whole and flushed, so nothing had. Not if there are no records but
  // earlier or restored ones beside their place: that stops below, for the user to look.
  if (existsSync(pending) && neverWritten(pending)) {
    const moved =
      !existsSync(db) &&
      readdirSync(cacheDir).some((f) => /^records\.db\.(before-restore|restoring)-/.test(f));
    if (!moved) rmSync(pending, { force: true });
  }
  if (!existsSync(pending)) {
    // Restored records made ready but never swapped in, with no note: an unfinished restore that
    // never began to move anything. They are not needed.
    for (const f of readdirSync(cacheDir))
      if (f.startsWith("records.db.restoring-") || NOTE_HALF_MADE.test(f))
        rmSync(join(cacheDir, f), { force: true });
    return;
  }
  let p: { staged: string; aside: string | null };
  try {
    p = JSON.parse(readFileSync(pending, "utf8")) as typeof p;
    if (typeof p.staged !== "string") throw new Error("no staged file");
  } catch {
    throw new Error(
      existsSync(db)
        ? `A restore was interrupted and its note (${pending}) cannot be read. Pompom's records (records.db, beside it) are left as they are: move the note to another folder and start Pompom again.`
        : `A restore was interrupted, its note (${pending}) cannot be read, and Pompom's records are not in place. Earlier ones, if there are any, are beside it, named records.db.before-restore-…: rename the newest to records.db, move the note to another folder, and start Pompom again. If there are none, move the note, start Pompom, and restore the backup again.`,
    );
  }
  if (existsSync(p.staged)) {
    if (p.aside && existsSync(db) && !existsSync(p.aside)) {
      renameSync(db, p.aside);
      flushFolder(cacheDir);
    }
    renameSync(p.staged, db);
    flushFolder(cacheDir);
  } else if (!existsSync(db))
    throw new Error(
      `A restore was interrupted with no records in place. The earlier ones are at ${p.aside ?? "(none)"}.`,
    );
  unlinkSync(pending);
  flushFolder(cacheDir);
}

/**
 * A copy of the records, made by SQLite in one consistent read and checked whole, before Pompom moves to
 * a new version (release plan, Updating). Kept owner-only in the cache's `updates/`, the last two
 * only. Returns the copy's path; throws if it could not be made or does not check out.
 */
export async function copyRecordsChecked(cacheDir: string, tag: string): Promise<string> {
  if (!/^[0-9A-Za-z.-]+$/.test(tag)) throw new Error("Not a name for a copy.");
  const dir = makePrivateDir(join(cacheDir, "updates"));
  const copy = join(dir, `records-${Date.now()}-${tag}.db`);
  const drop = (name: string) => {
    for (const end of ["", "-wal", "-shm", "-journal"]) rmSync(`${name}${end}`, { force: true });
  };
  try {
    // Never made here: opening would make an empty one.
    if (!existsSync(join(cacheDir, "records.db"))) throw new Error("There are no records to copy.");
    const source = new Database(privateDatabase(join(cacheDir, "records.db")), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      // One statement over one consistent read of the records, into an empty owner-only file. (Its
      // step-by-step backup API never finished inside a running server on this Mac.)
      source.prepare("vacuum into ?").run(privateDatabase(copy));
    } finally {
      source.close();
    }
    const check = new Database(copy, { fileMustExist: true });
    try {
      // One file on its own, not a WAL beside it, like the records' own copies.
      check.pragma("journal_mode = DELETE");
      if (check.pragma("integrity_check", { simple: true }) !== "ok")
        throw new Error("The copy of the records does not check out.");
    } finally {
      check.close();
    }
  } catch (error) {
    // A copy that failed is never kept, so it can never push out a good one.
    drop(copy);
    throw error;
  }
  const copies = readdirSync(dir)
    .filter((n) => /^records-\d+-[0-9A-Za-z.-]+\.db$/.test(n))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const old of copies.slice(2)) drop(join(dir, old));
  return copy;
}

/** Bytes free to this user on the disk that holds `dir`. */
function diskFree(dir: string): number {
  const s = statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
}
