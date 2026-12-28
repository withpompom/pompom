import { isUtf8 } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  type Dir,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { OpenRecord, recordFile } from "../athand/record.ts";
import { CommandError, PlainError } from "../commands/registry.ts";
import {
  joinsProperties,
  propertiesAt,
  type TextEdit,
  WORDS_JOIN,
} from "../markdown/properties-at.ts";
import { DamagedDatabase, isDamage } from "../platform/damaged-database.ts";
import { platform } from "../platform/platform.ts";
import {
  classifyNote,
  inPrivateFolder,
  type PrivacyPolicy,
  readPolicy,
  screenshotNote,
} from "../privacy/classify.ts";
import { notTheVersion } from "../update/not-the-version.ts";
import { clashKey, inside, PathError, pathKey, resolveInVault } from "../vault/paths.ts";
import { entryKind, type Vault } from "../vault/vault.ts";
import {
  type ChangeOp,
  type ChangeRequest,
  type ChangeResult,
  Journal,
  type PendingChange,
  type Rebase,
} from "./journal.ts";
import { type LockHolder, type LockWaiting, VaultLock } from "./lock.ts";
import { madeOf, Records, sha256 } from "./records.ts";
import { savedAsUtf8 } from "./saved-as-utf8.ts";

/**
 * The private-tag settings as a short fingerprint: what a block move's change is guarded by. A
 * folder or group change also names the notes outside it that its privacy was judged from, each
 * with the hash it was judged at (Codex, 18 November 2026): after a crash the change is finished
 * only while every one of them is as judged.
 */
export const guardOf = (policy: PrivacyPolicy, deps: Array<[string, string | null]> = []) => {
  const hash = createHash("sha256").update(JSON.stringify(policy)).digest("hex").slice(0, 32);
  return deps.length > 0 ? `${hash} ${JSON.stringify(deps)}` : hash;
};

/** Whether a guard still holds: the settings as they are, and each named note at its hash. */
export function guardHoldsNow(
  guard: string,
  policy: PrivacyPolicy,
  read: (path: string) => Buffer | null,
  whole = true,
): boolean {
  const space = guard.indexOf(" ");
  const head = space < 0 ? guard : guard.slice(0, space);
  if (guardOf(policy) !== head) return false;
  if (space < 0 || !whole) return true;
  let deps: unknown;
  try {
    deps = JSON.parse(guard.slice(space + 1));
  } catch {
    return false;
  }
  if (!Array.isArray(deps)) return false;
  for (const d of deps) {
    if (!Array.isArray(d) || typeof d[0] !== "string") return false;
    let bytes: Buffer | null;
    try {
      bytes = read(d[0]);
    } catch {
      // A note that cannot be read is not known to be as judged: only a file truly absent
      // matches one judged absent (Codex's recheck).
      return false;
    }
    if ((bytes ? sha256(bytes) : null) !== d[1]) return false;
  }
  return true;
}

/** The trash folder at the vault root: hidden, so no scan or index sees what is in it. */
export const TRASH = ".trash";

/** Temporary files a write leaves beside its target. Hidden, so no scan sees them. */
const TEMP = /^\..+\.[0-9a-f]{12}\.pompom-tmp$/;

/** The steps of a write, named so tests can stop a process at each one. */
export type WriteStep =
  | "checked"
  | "version-saved"
  | "temp-written"
  | "before-rename"
  | "linked"
  | "renamed";

export interface RemoveRequest {
  path: string;
  expected: string;
  author: string;
  reason: string;
}

export interface MoveRequest {
  from: string;
  to: string;
  /** The hash of `from` the caller read. `to` must not exist. */
  expected: string;
  author: string;
  reason: string;
}

export interface WriteRequest {
  /** Vault path of the file. */
  path: string;
  content: string | Uint8Array;
  /** The hash the caller read, or null if it expects the file not to exist. Required: rule 6. */
  expected: string | null;
  /** Who is writing: "you", an agent's name, or a client's. */
  author: string;
  /** A few words on why, kept with the version. */
  reason: string;
  /**
   * Checked last of all, just before the file is put in place: throwing stops the write with
   * nothing changed. For a write whose right to go where it goes can change meanwhile (Keep: a
   * thread's privacy, read from other notes another app may change).
   */
  lastCheck?: () => void;
  /** Why this write may make a private note public; without it such a write is refused. */
  mayOpen?: MayOpen;
  /**
   * The whole text as the user gave it, or a whole earlier version: the one kind of write not asked
   * whether it puts words into the properties (`joinsProperties`).
   */
  whole?: boolean;
  /** What this write changes, for that question, when it changes the properties too. */
  edits?: readonly TextEdit[];
}

/**
 * The only writes that may make a private note public: the user's own words, saved as they typed
 * them; a change whose own question asks first; and an earlier version they asked to put back.
 * Every other write is one Pompom makes by itself, and is refused when it would (VaultWriter's
 * `#keepsPrivate`; Desk, 12 December 2026).
 */
export type MayOpen = "typed" | "asked" | "put back";

export interface WriteResult {
  path: string;
  hash: string;
  previous: string | null;
  /** The saved previous version, or null when nothing changed. */
  versionId: number | null;
  /** Something else changed the file just after the write; the caller should read it again. */
  changedAfter: boolean;
  /** False if the folder could not be flushed: the file is in place but may not survive a power cut. */
  durable: boolean;
}

/** The file is not at the version the caller read. Nothing was written. */
export class WriteConflict extends CommandError {
  readonly path: string;
  readonly current: string | null;

  constructor(path: string, current: string | null, message?: string) {
    super(
      "conflict",
      message ??
        (current === null
          ? `${path} is no longer there. Read it again before saving.`
          : `${path} changed since it was read. Read it again before saving.`),
    );
    this.path = path;
    this.current = current;
  }
}

/**
 * Another program holds the file open (on Windows: an antivirus scan, the search indexer, an
 * editor), so it could not be replaced or removed, even after waiting a moment. Nothing was
 * changed; a save's new words are kept in recent changes.
 */
export class FileHeld extends CommandError {
  readonly path: string;
  constructor(path: string, what: "saved" | "removed" | "renamed") {
    super(
      "failed",
      `${path} is held open by another program (an antivirus scan, the search indexer or an editor), so it was not ${what}.${what === "saved" ? " What you wrote is kept in recent changes; save again in a moment." : " Try again in a moment."}`,
    );
    this.name = "FileHeld";
    this.path = path;
  }
}

/**
 * The file is marked read-only (its Properties, on Windows), so it could not be replaced. Nothing
 * was changed; a save's new words are kept in recent changes.
 */
export class FileReadOnly extends CommandError {
  readonly path: string;
  constructor(path: string, what: "saved" | "removed" | "renamed") {
    super(
      "failed",
      `${path} is marked read-only, so it was not ${what}.${what === "saved" ? " What you wrote is kept in recent changes; clear Read-only in the file's Properties and save again." : " Clear Read-only in the file's Properties and try again."}`,
    );
    this.name = "FileReadOnly";
    this.path = path;
  }
}

/**
 * How long a held file is waited for, step by step: about half a second, enough for a scan of one
 * note. The writer works without yielding, so the server waits too: `HELD_BATCH_MS` bounds the
 * waiting in one run of work (a batch, such as a folder renamed or a night's filing), after which
 * a held file is reported at once.
 */
export const HELD_WAITS_MS = [10, 20, 40, 80, 150, 250];
export const HELD_BATCH_MS = 1000;

/** Wait without yielding: the writer's work is one step that nothing else may come between. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Whether a file is marked read-only: no write permission for its owner (Windows' attribute). */
function readOnly(path: string): boolean {
  try {
    return (lstatSync(path).mode & 0o200) === 0;
  } catch {
    return false;
  }
}

export interface WriterOptions {
  /** Hold the vault lock until `close`, as the server does. Otherwise it is taken for each write. */
  hold?: boolean;
  /** Who is writing, for the message another writer sees. */
  purpose?: string;
  now?: () => number;
  /** For tests: called at each step of a write or a change, so a test can stop the process there. */
  at?: (step: string, path: string) => void;
  /** For tests: the rename and removal used, and the errors that mean a file is held. */
  rename?: (from: string, to: string) => void;
  unlink?: (path: string) => void;
  heldCodes?: readonly string[];
  heldWaitsMs?: readonly number[];
  heldBatchMs?: number;
}

/**
 * The one way Pompom writes a file in the vault. Every write holds the vault lock, checks the file
 * is still the version the caller read, saves that version to records first, writes a flushed
 * temporary file beside it, checks again, and renames it into place. A crash at any point leaves
 * the old file or the new one, whole, and never loses the old version. Contents and permission
 * bits are kept; like most editors' safe saves, a replacement does not carry over ACLs or extended
 * attributes.
 */
/**
 * The folders a change moved as a whole, read from its files' moves: each move's paths without
 * the names they share at their end, where the old folder holds no file any more (it may be left
 * empty for a moment) and the new one does. A note moved alone leaves its folder's other files
 * behind, so its folder is not counted.
 */
export function movedFolders(
  moves: { from: string; to: string }[],
  holds: (path: string) => boolean,
): { from: string; to: string }[] {
  const out = new Map<string, string>();
  for (const m of moves) {
    const a = m.from.split("/");
    const b = m.to.split("/");
    while (a.length > 1 && b.length > 1 && a[a.length - 1] === b[b.length - 1]) {
      a.pop();
      b.pop();
    }
    if (a.length === m.from.split("/").length) continue;
    const from = a.join("/");
    const to = b.join("/");
    // Into the Trash too: a folder trashed whole keeps its opens there, so putting it back,
    // where it was or elsewhere, brings them back, and a folder made anew at its path has none.
    if (from === to || out.has(from)) continue;
    if (!holds(from) && holds(to)) out.set(from, to);
  }
  return [...out].map(([from, to]) => ({ from, to }));
}

/** Whether a folder holds any file, at any depth; false when it is not there. */
function holdsFiles(path: string): boolean {
  // Stops at the first file: a large folder costs what it takes to find one, not a full listing.
  let dir: Dir;
  try {
    dir = opendirSync(path);
  } catch {
    return false;
  }
  try {
    for (let e = dir.readSync(); e; e = dir.readSync()) {
      if (!e.isDirectory()) return true;
      if (holdsFiles(join(path, e.name))) return true;
    }
    return false;
  } finally {
    dir.closeSync();
  }
}

/** What a running server calls itself when it holds the vault. */
export const SERVER_PURPOSE = "the Pompom server";

/** Refused because someone holds the vault's lock; `purpose` says who, when it is known. */
export class VaultHeldError extends CommandError {
  readonly purpose: string | undefined;
  /** Its words are fixed (and a process number): no note's text, so any client may be told them. */
  readonly plain: boolean;

  constructor(message: string, purpose: string | undefined, plain = false) {
    super("refused", message);
    this.purpose = purpose;
    this.plain = plain;
    // Another process has the vault open: this computer's state, never a version's fault (2.1).
    notTheVersion(this);
  }
}

/**
 * For each note made anew, by its place in the list, the note it is the new place of: its "delete",
 * paired as the journal pairs them, side by side or the only one of each.
 */
function movedFrom(ops: ChangeOp[]) {
  const md = (op?: ChangeOp) => (op?.op === "delete" && /\.md$/i.test(op.path) ? op : undefined);
  const gone = ops.filter((op) => md(op));
  const made = ops.filter((op) => op.op === "create" && /\.md$/i.test(op.path));
  return (i: number) =>
    made.includes(ops[i] as ChangeOp)
      ? (md(ops[i + 1]) ?? (gone.length === 1 && made.length === 1 ? md(gone[0]) : undefined))
      : undefined;
}

export class VaultWriter {
  readonly vault: Vault;
  readonly records: Records;
  readonly #options: WriterOptions;
  readonly #journal: Journal;
  readonly #cacheDir: string;
  #lock: VaultLock | undefined;
  /** The vault folder this writer opened: a folder made again at the same path is another vault. */
  readonly #folder: { dev: number; ino: number };
  /** Told the paths of every file written, moved or removed: the server updates its index from it. */
  onWrite: ((paths: string[]) => void) | undefined;

  constructor(vault: Vault, cacheDir: string, options: WriterOptions = {}) {
    this.vault = vault;
    this.#options = options;
    this.#cacheDir = cacheDir;
    const st = statSync(vault.root);
    this.#folder = { dev: st.dev, ino: st.ino };
    if (options.hold) this.#lock = this.#acquire();
    let opened: Records | undefined;
    try {
      opened = new Records(cacheDir);
      this.records = opened;
      // Each recent save is classified as it is saved, under the private tags of that moment.
      // A file that is not a note is classified without decoding it (a folder move of many large
      // pictures runs this for each side, inside the journal's transaction).
      this.records.classify = (path, content) =>
        inPrivateFolder(path)
          ? "private"
          : content === null || !/\.md$/i.test(path)
            ? "unknown"
            : classifyNote(path, Buffer.from(content).toString("utf8"), readPolicy(vault));
      this.#journal = new Journal(this.records, {
        hashOf: (path) => this.#hashOf(path),
        idOf: (path) => this.#idOf(path),
        flush: (path) => tryFlush(dirname(this.#checkPath(path).target)),
        finishMove: (r) => this.#finishMove(r),
        read: (path) => this.#current(path, this.#checkPath(path).target).bytes,
        write: (r) => this.#write(r),
        remove: (r) => this.#remove(r),
        move: (r) => this.#move(r),
        at: (step, path) => this.#options.at?.(step, path),
        now: () => this.#options.now?.() ?? Date.now(),
        guardHolds: (guard, whole = true) =>
          guardHoldsNow(
            guard,
            readPolicy(vault),
            (path) => this.#current(path, this.#checkPath(path).target).bytes,
            whole,
          ),
        tidy: (paths, trees) => this.#tidy(paths, trees),
      });
      if (this.#lock) this.#recover();
    } catch (error) {
      // Damage met in journal recovery (said by #recover): the records' handle closed too.
      if (error instanceof DamagedDatabase) {
        try {
          opened?.close();
        } catch {
          // Closing a damaged handle can fail too; the damage is the one to say.
        }
      }
      this.#lock?.release();
      throw error;
    }
  }

  #acquire(): VaultLock {
    const r = VaultLock.tryAcquire(this.vault.root, this.#options.purpose ?? "pompom");
    if (r instanceof VaultLock) return r;
    const who = r.heldBy ? `${r.heldBy.purpose} (process ${r.heldBy.pid})` : "another process";
    // A server that has not started yet (waiting for the secrets store) is said as such: "try
    // again once it has finished" would never come true by waiting. Fixed words and a number only,
    // so a terminal without the Private notes grant is told them too.
    const waits = r.heldBy && serverWaits(r.heldBy);
    if (waits && r.heldBy)
      throw new VaultHeldError(
        `The Pompom server (process ${r.heldBy.pid}) holds the vault while it waits to start: ${waits}`,
        r.heldBy.purpose,
        true,
      );
    throw new VaultHeldError(
      `The vault is being written by ${who}. Try again once it has finished.`,
      r.heldBy?.purpose,
    );
  }

  /**
   * Say, beside the vault lock this writer holds, that it waits to start and for what; with
   * nothing, that it no longer waits. A writer that does not hold the lock has nothing to say.
   */
  noteWaiting(what?: LockWaiting): void {
    this.#lock?.note(what);
  }

  /** Run `fn` holding the lock, after finishing whatever a crash left undone. */
  #locked<T>(fn: () => T): T {
    const held = this.#lock;
    const lock = held ?? this.#acquire();
    try {
      if (!held) this.#recover();
      return fn();
    } finally {
      if (!held) lock.release();
    }
  }

  /** Remove crash leftovers and finish or set aside unfinished changes. Needs the lock. */
  #recover(): void {
    try {
      this.#removeStaleTemps();
      this.#journal.recover();
      this.#settlePending();
      this.#openRecordCatchesUp();
    } catch (error) {
      // Damage met past the records' own opening (recovery reads pages the opening did not), at
      // the start or at a headless writer's first write: said in Pompom's words, naming the file.
      if (isDamage(error) && !(error instanceof DamagedDatabase))
        throw new DamagedDatabase(join(this.#cacheDir, "records.db"), "cache", { cause: error });
      throw error;
    }
  }

  /**
   * Saves a crash left pending: one the file holds landed, and is recorded so; any other may or
   * may not have landed before something else changed the file, so it is kept in recent saves to
   * put back, never guessed into history.
   */
  #settlePending(): void {
    for (const d of this.records.due()) {
      if (!d.pending) continue;
      let now: string | null = null;
      try {
        now = this.#current(d.path, this.#checkPath(d.path).target).hash;
      } catch {
        now = null;
      }
      const who = { author: d.pending_author ?? d.author, reason: d.pending_reason ?? d.reason };
      if (now === d.pending) this.records.setDueHash(d.path, d.pending, undefined, who);
      else
        this.records.keepInterrupted(
          d.path,
          d.pending,
          who.author,
          this.#options.now?.() ?? Date.now(),
        );
    }
  }

  write(request: WriteRequest): WriteResult {
    try {
      return this.#locked(() => {
        this.#keepsLetters(request.path, request.expected, request.content, request.mayOpen);
        if (!request.mayOpen) this.#keepsPrivate(request.path, request.expected, request.content);
        if (!request.whole)
          this.#keepsWords(request.path, request.expected, request.content, request.edits);
        return this.#write(request);
      });
    } catch (error) {
      throw this.#fullDisk(error, request.path, request.expected);
    }
  }

  /**
   * A net under every writer of a note (Desk, 12 December 2026): a write Pompom makes by itself (an
   * alias, an id, filing, a tick, a rewritten link) never makes a private note public, whatever the
   * writer missed, nor takes away the mark that keeps a screenshot's words from the cloud model. A
   * note whose privacy is not known counts as private, but for one that only starts with a rule.
   */
  #keepsPrivate(path: string, expected: string | null, content: string | Uint8Array): void {
    if (expected === null || !/\.md$/i.test(path)) return;
    const { bytes, hash } = this.#current(path, this.#checkPath(path).target);
    // Not the version the caller read: the write itself says so.
    if (!bytes || hash !== expected) return;
    this.#refuseOpening(path, bytes, content);
  }

  /**
   * A net under every writer of a note (18 December 2026): text read from a note that is not saved as
   * UTF-8 (GBK, Latin-1) has lost its letters, and a link rewritten in it would write replacement
   * marks over them all; one in UTF-16 with no mark reads as letters with low bytes between. Judged
   * on the bytes that would land: those of an earlier version the user asked to put back pass, as do
   * a note's own. A note not at the version the caller read is refused here: it could be back at that
   * version by the time of the write, unjudged (Codex).
   */
  #keepsLetters(
    path: string,
    expected: string | null,
    content: string | Uint8Array,
    mayOpen?: MayOpen,
  ): void {
    if (expected === null || !/\.md$/i.test(path)) return;
    if (typeof content !== "string" && mayOpen === "put back") return;
    const landing = Buffer.from(content as Uint8Array);
    if (sha256(landing) === expected) return;
    const marks = landing.includes("\uFFFD");
    const { bytes, hash } = this.#current(path, this.#checkPath(path).target);
    // A note that is not there at all: the write itself says so.
    if (hash !== expected && (bytes || marks)) throw new WriteConflict(path, hash);
    // UTF-16 shows no mark in what would land, so there the note itself is asked.
    if (!bytes || savedAsUtf8(bytes) || (!marks && !isUtf8(bytes))) return;
    throw new PlainError(
      "refused",
      "Nothing was changed. The text of a note this would write to is not saved as UTF-8, so writing to it here would damage its letters. Save it as UTF-8 in the app that made it, then try again.",
    );
  }

  /**
   * A net under every writer that changes part of a note (19 December 2026): its words never end up
   * in its properties, where nothing shows them, nor are the properties left with no closing line.
   */
  #keepsWords(
    path: string,
    expected: string | null,
    content: string | Uint8Array,
    edits?: readonly TextEdit[],
  ): void {
    if (expected === null || !/\.md$/i.test(path)) return;
    const after = typeof content === "string" ? content : Buffer.from(content).toString("utf8");
    // With no properties above them, no words can be in them.
    if (!/^\uFEFF?---/.test(after)) return;
    const { bytes, hash } = this.#current(path, this.#checkPath(path).target);
    if (!bytes || hash !== expected) throw new WriteConflict(path, hash);
    if (joinsProperties(bytes.toString("utf8"), after, edits))
      throw new PlainError("refused", WORDS_JOIN);
  }

  /** The same over a change to several files, a note made anew in another place among them. */
  #changeKeepsWords(ops: ChangeOp[]): void {
    const fromOf = movedFrom(ops);
    ops.forEach((op, i) => {
      if (op.op === "write" && !op.whole)
        this.#keepsWords(op.path, op.expected, op.content, op.edits);
      const from = op.op === "create" ? fromOf(i) : undefined;
      if (from && op.op === "create" && !op.whole)
        this.#keepsWords(from.path, from.expected, op.content);
    });
  }

  /** The same over a change to several files, a note made anew in another place among them. */
  #changeKeepsLetters(ops: ChangeOp[], mayOpen?: MayOpen): void {
    const fromOf = movedFrom(ops);
    ops.forEach((op, i) => {
      if (op.op === "write") this.#keepsLetters(op.path, op.expected, op.content, mayOpen);
      const from = op.op === "create" ? fromOf(i) : undefined;
      if (from && op.op === "create")
        this.#keepsLetters(from.path, from.expected, op.content, mayOpen);
    });
  }

  /**
   * The net over a change to several files. A note moved with its own links rewritten is deleted in
   * one place and made in another: judged at its new place, so leaving Private is the move's own
   * question, and only what the rewriting did to its words is asked here.
   */
  #changeKeepsPrivate(ops: ChangeOp[], mayOpen?: MayOpen, only?: readonly string[]): void {
    const fromOf = movedFrom(ops);
    ops.forEach((op, i) => {
      if (op.op !== "write" && op.op !== "create") return;
      if (mayOpen && (!only || only.includes(op.path))) return;
      if (op.op === "write") {
        this.#keepsPrivate(op.path, op.expected, op.content);
        return;
      }
      const from = fromOf(i);
      if (!from) return;
      const was = this.#current(from.path, this.#checkPath(from.path).target);
      if (was.bytes && was.hash === from.expected)
        this.#refuseOpening(op.path, was.bytes, op.content);
    });
  }

  #refuseOpening(path: string, before: Buffer, content: string | Uint8Array): void {
    const after = typeof content === "string" ? content : Buffer.from(content).toString("utf8");
    if (this.opens(path, before.toString("utf8"), after))
      throw new PlainError(
        "refused",
        "Nothing was changed, the note is as it was: this would have made a private note public without asking you.",
      );
  }

  /**
   * Whether a note that is private, or not known to be public, would be public as `after`: what the
   * net refuses, for a job over many notes to leave that one out and go on.
   */
  opens(path: string, before: string, after: string): boolean {
    if (!/\.md$/i.test(path)) return false;
    // Without a tag (its # may be written as an entity) or properties, a note is public by its
    // words: most writes stop here.
    if (!/[#&]|---/.test(before)) return false;
    if (screenshotNote(path, before) && !screenshotNote(path, after)) return true;
    if (inPrivateFolder(path)) return false;
    const policy = readPolicy(this.vault);
    const was = classifyNote(path, before, policy);
    if (was === "public") return false;
    // Unknown only for the rule it starts with: judged by the words under it (a private tag among
    // them still counts).
    const at = propertiesAt(before);
    if (
      was === "unknown" &&
      at.kind === "none" &&
      at.rule &&
      classifyNote(path, before.slice(at.start).replace(/^---[ \t]*(?:\r\n|\n|\r)/, ""), policy) ===
        "public"
    )
      return false;
    return classifyNote(path, after, policy) === "public";
  }

  /**
   * A full disk said in plain words wherever a save meets it (hunt W, finding 9): the system's
   * ENOSPC (making the temporary file, writing it, renaming it into place) and SQLite's
   * SQLITE_FULL (Pompom's records), which would otherwise reach the screen as "Something went
   * wrong". Says the note was not changed only when its bytes on disk are still those it had.
   */
  #fullDisk(error: unknown, path: string, expected: string | null): unknown {
    if (error instanceof CommandError) return error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOSPC" && code !== "SQLITE_FULL") return error;
    let unchanged = false;
    try {
      unchanged = this.#current(path, this.#checkPath(path).target).hash === expected;
    } catch {
      // Not readable just now: nothing claimed about it.
    }
    return new CommandError(
      "failed",
      unchanged
        ? `The disk is full. ${path} was not ${expected === null ? "made" : "changed"}; free some space and save again.`
        : "The disk is full. Free some space and save again.",
    );
  }

  remove(request: RemoveRequest): { durable: boolean } {
    return this.#locked(() => this.#remove(request));
  }

  /**
   * A change to several files at once, which finishes whole or stops safely. `precondition`, when
   * given, is asked under the writer's own lock immediately before the change is journalled; when
   * it says no, nothing is written (a capture's Keep fenced against a lost claim,
   * docs/capture-step2-plan.md part D). The lock order is always the writer's lock first.
   */
  change(
    request: ChangeRequest & {
      precondition?: () => boolean;
      mayOpen?: MayOpen;
      /** The notes the question was about, when not every one the change writes. */
      mayOpenPaths?: readonly string[];
    },
  ): ChangeResult {
    const { precondition, mayOpen, mayOpenPaths, ...asked } = request;
    const result = this.#locked(() => {
      if (precondition && !precondition())
        throw new CommandError("conflict", "This was no longer yours to change, so nothing was.");
      // Before anything is journalled, so a change refused leaves every file as it was.
      this.#changeKeepsLetters(asked.ops, mayOpen);
      this.#changeKeepsPrivate(asked.ops, mayOpen, mayOpenPaths);
      this.#changeKeepsWords(asked.ops);
      return this.#journal.apply(asked);
    });
    // A note moved by being made anew with its own links changed: its kept offers go too.
    for (const m of this.#journal.movesOf(result.id)) this.#movedOffers(m.from, m.to);
    this.#openRecordFollowsChanges([result.id]);
    this.#changed();
    return result;
  }

  /** Told when a change across several files finished or was undone: each is its own checkpoint. */
  onChange: (() => void) | undefined;

  #changed() {
    try {
      this.onChange?.();
    } catch {
      // A listener's trouble is never the change's.
    }
  }

  /**
   * After a change is in place: note what Pompom left in each file (null when it removed it), so the
   * watcher can tell these writes from another app's, then tell the listener.
   */
  #told(
    left: Array<[string, string | null, Uint8Array?]>,
    who: { author: string; reason: string },
  ) {
    try {
      for (const [path, hash, bytes] of left) this.records.setDueHash(path, hash, bytes, who);
    } catch {
      // Only attribution depends on it: a later checkpoint may name another app instead.
    }
    try {
      this.onWrite?.(left.map(([path]) => path));
    } catch {
      // A listener's trouble is never the write's.
    }
  }

  /** A file's bytes as they are now, or null if it is not there. Through the writer's path rules. */
  read(path: string): Buffer | null {
    return this.#current(path, this.#checkPath(path).target).bytes;
  }

  /**
   * Like `read`, but at most `max` bytes are read, from the descriptor the file was checked on:
   * "big" when the file is over the limit, however it changes between a look and the read.
   */
  readWithin(path: string, max: number): Buffer | null | "big" {
    const r = this.#current(path, this.#checkPath(path).target, max);
    return r.big ? "big" : r.bytes;
  }

  /** A file's size in bytes as it is now, or null if it is not there. Nothing is read. */
  sizeOf(path: string): number | null {
    try {
      const st = lstatSync(this.#checkPath(path).target);
      return st.isFile() ? st.size : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** A file's hash as it is now, or null if it is not there. */
  hashOf(path: string): string | null {
    return this.#hashOf(path);
  }

  /** Which file is at this path now (`madeOf`). */
  madeOf(path: string): string | undefined {
    return madeOf(this.#checkPath(path).target);
  }

  /** Undo a finished change as one, if every file is still as it left it. */
  /** The files a change moved, from where to where. */
  movesOf(id: number): { from: string; to: string }[] {
    return this.#journal.movesOf(id);
  }

  /** The folder a change moved or renamed, as asked, if it says. */
  folderMoveOf(id: number) {
    return this.#journal.folderMoveOf(id);
  }

  folderGroupOf(id: number) {
    return this.#journal.folderGroupOf(id);
  }

  /** A change's kind and each file's text before and after it. */
  changeInfo(id: number) {
    return this.#journal.changeInfo(id);
  }

  /**
   * Undo a change. `precondition`, as for `change`, is asked under the writer's lock immediately
   * before; when it says no, nothing is undone (a capture's Undo fenced against a lost claim).
   */
  undoChange(
    id: number,
    author: string,
    precondition?: () => boolean,
    /** The notes outside it that its privacy was judged from, kept in its guard for a restart. */
    deps: Array<[string, string | null]> = [],
    /** For a file changed since: the version its undo leaves instead (`Rebase`, Day-first D). */
    rebase?: Rebase,
  ): void {
    this.#locked(() => {
      if (precondition && !precondition())
        throw new CommandError("conflict", "This was no longer yours to change, so nothing was.");
      this.#journal.undoChange(id, author, guardOf(readPolicy(this.vault), deps), rebase);
    });
    for (const m of this.#journal.movesOf(id)) this.#movedOffers(m.to, m.from);
    this.#openRecordFollowsChanges([id]);
    this.#changed();
  }

  /** Recent changes across several files, newest first. */
  recentChanges(limit = 20) {
    return this.#journal.recent(limit);
  }

  /** Finish a change set aside, or put it back; true when it is settled. */
  settleChange(
    id: number,
    how: "finish" | "put back",
    author: string,
    precondition?: () => boolean,
  ): boolean {
    const settled = this.#locked(() => {
      if (precondition && !precondition())
        throw new CommandError("conflict", "This was no longer yours to change, so nothing was.");
      return this.#journal.settle(id, how, author);
    });
    this.#openRecordFollowsChanges([id]);
    this.#changed();
    return settled;
  }

  /** Finishes, or sets aside for you, whatever a crash left part way; needs the lock as any write. */
  finishLeftovers(): void {
    // A writer holding the lock throughout (the server) recovers here; one that took it just now
    // already has.
    this.#locked(() => {
      if (this.#lock) this.#recover();
    });
  }

  /** Every change made under keys with this prefix (Journal.keyedPrefix). */
  changesKeyed(prefix: string): { id: number; state: string; key: string; at: number }[] {
    return this.#journal.keyedPrefix(prefix);
  }

  /** The key a change was made under, if any (Journal.keyOf). */
  changeKey(id: number): string | null {
    return this.#journal.keyOf(id);
  }

  /** The change made under a key, and its state (Journal.keyed). */
  changeKeyed(key: string): { id: number; state: string } | null {
    return this.#journal.keyed(key);
  }

  /** Changes a crash left that Pompom could not finish, because a file changed meanwhile. */
  needsYou(): PendingChange[] {
    return this.#journal.needsYou();
  }

  /**
   * Remove the folders above these files, from the deepest up, while they are empty. A folder that
   * holds only a `.DS_Store` counts as empty. Never follows a link, never removes a file that is
   * not a `.DS_Store`, never goes above the vault or into a hidden folder.
   */
  tidyFolders(paths: string[], trees: string[] = []): void {
    this.#locked(() => this.#tidy(paths, trees));
  }

  #tidy(paths: string[], trees: string[] = []): void {
    const folders = new Set<string>();
    for (const p of paths) for (let f = folderPart(p); f !== ""; f = folderPart(f)) folders.add(f);
    // A folder that was moved away whole: every folder left below it, and the ones above.
    const below = (dir: string) => {
      try {
        for (const e of readdirSync(join(this.vault.root, dir), { withFileTypes: true })) {
          if (entryKind(join(this.vault.root, dir), e) !== "folder" || e.name.startsWith("."))
            continue;
          folders.add(`${dir}/${e.name}`);
          below(`${dir}/${e.name}`);
        }
      } catch {
        // Not there: nothing below it.
      }
    };
    for (const t of trees) {
      for (let f = t; f !== ""; f = folderPart(f)) folders.add(f);
      // Walked only if its whole path is the vault's own (Codex: a linked tree was walked first).
      try {
        if (realpathSync(join(this.vault.root, t)) !== join(realpathSync(this.vault.root), t))
          continue;
      } catch {
        continue;
      }
      below(t);
    }
    let realRoot: string;
    try {
      realRoot = realpathSync(this.vault.root);
    } catch {
      return;
    }
    for (const f of [...folders].sort((a, b) => b.length - a.length)) {
      if (f.split("/").some((part) => part.startsWith("."))) continue;
      try {
        const dir = join(this.vault.root, f);
        const st = lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
        // The whole way down is the vault's own folders: a link anywhere above leads elsewhere,
        // and nothing there is touched (Codex).
        if (realpathSync(dir) !== join(realRoot, f)) continue;
        const names = readdirSync(dir);
        if (names.some((n) => n !== ".DS_Store")) continue;
        for (const n of names) unlinkSync(join(dir, n));
        rmdirSync(dir);
      } catch {
        // Not empty, or already gone: nothing to tidy.
      }
    }
  }

  /** The vault's path rules, then the walk: no links, one spelling per file. */
  #checkPath(path: string): { target: string; missing: string[] } {
    const now = statSync(this.vault.root, { throwIfNoEntry: false });
    if (!now || now.dev !== this.#folder.dev || now.ino !== this.#folder.ino)
      throw new PathError("The vault folder was removed or replaced since Pompom opened it", path);
    if (/\.pompom-tmp$/.test(path))
      throw new PathError("Hidden files are not part of the vault", path);
    if (path.split("/").some((p) => p === "" || p === "."))
      throw new PathError("Path has an empty part", path);
    if (path.startsWith(`${TRASH}/`)) {
      // The trash is the one hidden folder Pompom writes, and only below a deletion's own folder.
      if (path.split("/").length < 3) throw new PathError("Not a path inside a deletion", path);
      resolveInVault(this.vault.root, path.slice(TRASH.length + 1));
    } else this.vault.resolve(path); // relative, inside, nothing hidden
    return this.#walk(path);
  }

  #hashOf(path: string): string | null {
    return this.#current(path, this.#checkPath(path).target).hash;
  }

  /** The file's identity on disk, or null if it is not there. */
  #idOf(path: string): { dev: number; ino: number } | null {
    try {
      const st = lstatSync(this.#checkPath(path).target);
      return st.isFile() ? { dev: st.dev, ino: st.ino } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Time spent waiting for held files in this run of work; cleared when it ends. */
  #heldSpent = 0;
  #heldClearing = false;

  /**
   * Run a rename or a removal, waiting a moment while another program holds the file (rule 6:
   * never a fallback to writing in place). `still` is asked before each new try, so a file changed
   * meanwhile, or its folder swapped, is never replaced or removed. A file marked read-only is said
   * at once, never waited for. After the last try, or once this run of work has waited its bound,
   * FileHeld says which file is held.
   */
  #whileHeld(
    path: string,
    real: string,
    what: "saved" | "removed" | "renamed",
    op: () => void,
    still: () => void,
  ) {
    const codes = this.#options.heldCodes ?? platform().heldCodes;
    const waits = this.#options.heldWaitsMs ?? HELD_WAITS_MS;
    const most = this.#options.heldBatchMs ?? HELD_BATCH_MS;
    for (let i = 0; ; i++) {
      try {
        if (i > 0) still();
        op();
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!code || !codes.includes(code)) throw error;
        if (readOnly(real)) throw new FileReadOnly(path, what);
        const wait = waits[i];
        if (wait === undefined || this.#heldSpent + wait > most) throw new FileHeld(path, what);
        if (!this.#heldClearing) {
          this.#heldClearing = true;
          setImmediate(() => {
            this.#heldSpent = 0;
            this.#heldClearing = false;
          });
        }
        this.#heldSpent += wait;
        pause(wait);
      }
    }
  }

  #remove(req: RemoveRequest): { durable: boolean } {
    const at = (step: WriteStep) => this.#options.at?.(step, req.path);
    const { target } = this.#checkPath(req.path);
    const before = this.#current(req.path, target);
    if (before.hash !== req.expected) throw new WriteConflict(req.path, before.hash);
    at("checked");
    const dir = dirname(target);
    const dirId = lstatSync(dir);
    this.records.saveVersion(req.path, before.bytes, {
      author: req.author,
      reason: req.reason,
      at: this.#options.now?.() ?? Date.now(),
    });
    at("version-saved");
    at("before-rename");
    this.#sameFolder(req.path, dir, dirId);
    const now = this.#current(req.path, target);
    if (now.hash !== before.hash) throw new WriteConflict(req.path, now.hash);
    this.#whileHeld(
      req.path,
      target,
      "removed",
      () => (this.#options.unlink ?? unlinkSync)(target),
      () => {
        // Its folder too: one swapped for a link meanwhile could lead outside the vault.
        this.#sameFolder(req.path, dir, dirId);
        const again = this.#current(req.path, target);
        if (again.hash !== before.hash) throw new WriteConflict(req.path, again.hash);
      },
    );
    this.#told([[req.path, null]], req);
    at("renamed");
    return { durable: tryFlush(dir) };
  }

  /**
   * Move a file to a path that does not exist. The file is linked at its new name first, which
   * never replaces anything, then its old name is removed: a crash between leaves one file under
   * both names, which the journal finishes. Just before the old name goes, both names must still be
   * that one file, so an editor's replacement saved meanwhile is never deleted.
   */
  #move(req: MoveRequest): { durable: boolean } {
    const at = (step: WriteStep) => this.#options.at?.(step, req.from);
    if (pathKey(req.from) === pathKey(req.to)) return this.#renameCase(req);
    const from = this.#checkPath(req.from).target;
    const to = this.#checkPath(req.to);
    const before = this.#current(req.from, from);
    if (before.hash !== req.expected) throw new WriteConflict(req.from, before.hash);
    const there = this.#current(req.to, to.target);
    if (there.hash !== null) throw new WriteConflict(req.to, there.hash);
    at("checked");
    const fromDir = dirname(from);
    const toDir = dirname(to.target);
    this.#makeParents(toDir, to.missing);
    const fromDirId = lstatSync(fromDir);
    const toDirId = lstatSync(toDir);
    const when = this.#options.now?.() ?? Date.now();
    this.records.saveVersion(req.from, before.bytes, {
      author: req.author,
      reason: req.reason || `Moved to ${req.to}`,
      at: when,
      moved: true,
    });
    this.records.saveVersion(req.to, null, {
      author: req.author,
      reason: req.reason || `Moved from ${req.from}`,
      at: when,
    });
    at("version-saved");
    at("before-rename");
    this.#sameFolder(req.from, fromDir, fromDirId);
    this.#sameFolder(req.to, toDir, toDirId);
    const now = this.#current(req.from, from);
    if (now.hash !== before.hash) throw new WriteConflict(req.from, now.hash);
    const fileId = lstatSync(from);
    try {
      linkSync(from, to.target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new WriteConflict(req.to, this.#current(req.to, to.target).hash);
      throw error;
    }
    at("linked");
    let durable = tryFlush(toDir);
    this.#unlinkIfSame(req.from, req.to, from, to.target, fileId, before.hash);
    this.#told(
      [
        [req.from, null],
        [req.to, before.hash],
      ],
      req,
    );
    at("renamed");
    this.#movedOffers(req.from, req.to);
    this.#openRecordFollows([{ from: req.from, to: req.to }], []);
    durable = tryFlush(fromDir) && durable;
    return { durable };
  }

  /** The kept offers of a moved note's task lines go with it (part C1); only they depend on it. */
  #movedOffers(from: string, to: string) {
    try {
      this.records.moveOfferLines(from, to);
    } catch {
      // A chip that does not come back after a reload is all that is lost.
    }
  }

  /**
   * At hand's record of opens follows what moved, and drops what was removed for good: here, where
   * the writer applies every change to the vault's paths, so no command has to remember it
   * (docs/at-hand-plan.md, section 3). Moving to the Trash is a move, so a note put back keeps its
   * opens; removing from the Trash is a deletion. Never made by a writer that saw no open.
   */
  #openRecordFollows(moves: { from: string; to: string }[], deletions: string[]) {
    if (!moves.length && !deletions.length) return;
    let record: OpenRecord | null = null;
    try {
      record = OpenRecord.ifExists(this.#cacheDir, this.vault.root);
      if (!record) return;
      this.#follow(record, moves, deletions);
    } catch {
      // At hand then lists an old path until it is checked when chosen; nothing else is lost.
    } finally {
      record?.close();
    }
  }

  #follow(record: OpenRecord, moves: { from: string; to: string }[], deletions: string[]) {
    for (const m of moves) record.moved(m.from, m.to);
    const holds = (p: string) => holdsFiles(join(this.vault.root, p));
    for (const f of movedFolders(moves, holds)) record.movedFolder(f.from, f.to);
    if (!deletions.length) return;
    record.removed(deletions);
    // A folder in the Trash whose files are all removed for good: its own opens go too.
    const gone = new Set<string>();
    for (const d of deletions) {
      const parts = d.split("/");
      if (parts[0] !== TRASH) continue;
      for (let n = parts.length - 1; n > 1; n--) gone.add(parts.slice(0, n).join("/"));
    }
    record.removedFolders([...gone].filter((f) => !holds(f)));
  }

  /**
   * The record follows journalled changes, each once whatever runs it: the change itself, its
   * undo, settling it, or recovery after a crash came between the change and its following.
   * A change undone before it was ever followed needs nothing.
   */
  #openRecordFollowsChanges(ids: number[]) {
    let record: OpenRecord | null = null;
    try {
      record = OpenRecord.ifExists(this.#cacheDir, this.vault.root);
      if (!record) return;
      const r = record;
      const state = this.records.db.prepare("select state from changes where id = ?");
      r.db.transaction(() => {
        for (const id of ids) {
          const s = (state.get(id) as { state: string } | undefined)?.state;
          if (s === "done" && !r.followed(id, "do")) {
            this.#follow(r, this.#journal.movesOf(id), this.#journal.deletionsOf(id));
            r.markFollowed(id, "do");
          } else if (s === "reversed" && !r.followed(id, "undo")) {
            if (r.followed(id, "do"))
              this.#follow(
                r,
                this.#journal.movesOf(id).map((m) => ({ from: m.to, to: m.from })),
                [],
              );
            r.markFollowed(id, "do");
            r.markFollowed(id, "undo");
          }
        }
      })();
    } catch {
      // At hand then lists an old path until it is checked when chosen; nothing else is lost.
    } finally {
      record?.close();
    }
  }

  /**
   * After a crash: the changes finished since the record last followed one, and undos of changes
   * it followed, are followed now. Changes made before the record began are never replayed.
   */
  #openRecordCatchesUp() {
    let ids: number[] = [];
    let record: OpenRecord | null = null;
    try {
      record = OpenRecord.ifExists(this.#cacheDir, this.vault.root);
      if (!record) return;
      const last = (
        record.db.prepare("select max(change) as n from followed").get() as { n: number | null }
      ).n;
      // Nothing followed yet (the record's first journalled change, or after Forget): the changes
      // finished since the record began, the only ones its rows can name (Codex's recheck and the
      // Claude review, 6 November 2026).
      const first = last === null ? record.started() : null;
      const undone = (
        record.db
          .prepare(
            "select change from followed f where dir = 'do' and not exists (select 1 from followed u where u.change = f.change and u.dir = 'undo') order by change desc limit 200",
          )
          .all() as { change: number }[]
      ).map((r) => r.change);
      const later = (
        (last !== null
          ? this.records.db
              .prepare(
                "select id from changes where id > ? and state in ('done', 'reversed') order by id limit 200",
              )
              .all(last)
          : this.records.db
              .prepare(
                "select id from changes where at >= ? and state in ('done', 'reversed') order by id limit 200",
              )
              .all(first)) as { id: number }[]
      ).map((r) => r.id);
      const reversed = this.records.db.prepare(
        "select 1 from changes where id = ? and state = 'reversed'",
      );
      ids = [...later, ...undone.filter((id) => reversed.get(id))];
    } catch {
      return;
    } finally {
      record?.close();
    }
    if (ids.length) this.#openRecordFollowsChanges(ids.sort((a, b) => a - b));
  }

  /**
   * Change only the case or Unicode form of a name, such as `Notes.md` to `notes.md`. On a disk that
   * ignores case the two names are one entry, so this is a single rename, which the disk makes
   * whole or not at all.
   */
  #renameCase(req: MoveRequest): { durable: boolean } {
    const at = (step: WriteStep) => this.#options.at?.(step, req.from);
    if (folderPart(req.from) !== folderPart(req.to))
      throw new CommandError("usage", "A change of case alone cannot also move the file.");
    const from = this.#checkPath(req.from).target;
    const before = this.#current(req.from, from);
    if (before.hash !== req.expected) throw new WriteConflict(req.from, before.hash);
    const to = join(dirname(from), req.to.slice(req.to.lastIndexOf("/") + 1));
    at("checked");
    const dir = dirname(from);
    const dirId = lstatSync(dir);
    this.records.saveVersion(req.from, before.bytes, {
      author: req.author,
      reason: req.reason || `Renamed to ${req.to}`,
      at: this.#options.now?.() ?? Date.now(),
      moved: true,
    });
    this.records.markDue(req.to, {
      author: req.author,
      reason: req.reason || `Renamed from ${req.from}`,
      at: this.#options.now?.() ?? Date.now(),
    });
    // Its new spelling is a path of its own in the records: what was kept there of a note before
    // counts as unknown, as for any file Pompom brings to a path (Claude review).
    if (req.to !== req.from) this.records.arrived(req.to);
    at("version-saved");
    at("before-rename");
    this.#sameFolder(req.from, dir, dirId);
    const now = this.#current(req.from, from);
    if (now.hash !== before.hash) throw new WriteConflict(req.from, now.hash);
    const fileId = lstatSync(from);
    let other: ReturnType<typeof lstatSync> | undefined;
    try {
      other = lstatSync(to);
    } catch {
      other = undefined;
    }
    if (other && (other.ino !== fileId.ino || other.dev !== fileId.dev))
      throw new WriteConflict(req.to, null, `${req.to} already exists as another file.`);
    if (other)
      // One entry under two spellings: the disk ignores case.
      this.#whileHeld(
        req.from,
        from,
        "renamed",
        () => (this.#options.rename ?? renameSync)(from, to),
        () => {
          // Still the same folder, the same file under both spellings, at the version read.
          this.#sameFolder(req.from, dir, dirId);
          const again = this.#current(req.from, from);
          if (again.hash !== before.hash) throw new WriteConflict(req.from, again.hash);
          const a = lstatSync(from);
          const b = lstatSync(to);
          if (a.ino !== fileId.ino || a.dev !== fileId.dev || b.ino !== a.ino || b.dev !== a.dev)
            throw new WriteConflict(req.from, again.hash);
        },
      );
    else {
      // A disk that tells the spellings apart: link the new name first, which never replaces a file
      // made meanwhile, then remove the old one only while both are still this file.
      try {
        linkSync(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new WriteConflict(req.to, null, `${req.to} already exists as another file.`);
        throw error;
      }
      this.#unlinkIfSame(req.from, req.to, from, to, fileId, before.hash as string);
    }
    this.#told(
      [
        [req.from, null],
        [req.to, before.hash],
      ],
      req,
    );
    at("renamed");
    this.#movedOffers(req.from, req.to);
    this.#openRecordFollows([{ from: req.from, to: req.to }], []);
    return { durable: tryFlush(dir) };
  }

  /**
   * Remove `from` only if it and `to` are still the one file with the expected content. If `from`
   * was replaced meanwhile, the new link at `to` is taken back and the move refused.
   */
  #unlinkIfSame(
    path: string,
    toPath: string,
    from: string,
    to: string,
    id: { dev: number; ino: number },
    hash: string,
  ): void {
    const same = (p: string) => {
      try {
        const st = lstatSync(p);
        return st.isFile() && st.dev === id.dev && st.ino === id.ino;
      } catch {
        return false;
      }
    };
    if (same(from) && same(to) && this.#current(path, from).hash === hash) {
      unlinkSync(from);
      return;
    }
    // Take the new name back only while it still holds exactly the moved content, which records
    // also keep. If an editor changed it, both names stay for you and the journal sees why.
    let back = false;
    try {
      back = same(to) && this.#current(toPath, to).hash === hash;
    } catch {
      back = false;
    }
    if (back) {
      unlinkSync(to);
      throw new WriteConflict(path, this.#current(path, from).hash);
    }
    throw new CommandError(
      "conflict",
      `${path} changed while it was being moved; both names were kept.`,
    );
  }

  /** Finish a move a crash left half done: `from` goes only if it is still the file at `to`. */
  #finishMove(req: MoveRequest): { durable: boolean } {
    const from = this.#checkPath(req.from).target;
    const to = this.#checkPath(req.to).target;
    const id = lstatSync(to);
    this.#options.at?.("before-rename", req.from);
    this.records.saveVersion(req.from, this.#current(req.from, from).bytes, {
      author: req.author,
      reason: req.reason,
      at: this.#options.now?.() ?? Date.now(),
      moved: true,
    });
    this.#unlinkIfSame(req.from, req.to, from, to, id, req.expected);
    this.#told([[req.from, null]], req);
    this.#movedOffers(req.from, req.to);
    this.#openRecordFollows([{ from: req.from, to: req.to }], []);
    return { durable: tryFlush(dirname(from)) };
  }

  #write(req: WriteRequest): WriteResult {
    const at = (step: WriteStep) => this.#options.at?.(step, req.path);
    const data = typeof req.content === "string" ? Buffer.from(req.content, "utf8") : req.content;
    const hash = sha256(data);
    const { target, missing } = this.#checkPath(req.path);
    const before = this.#current(req.path, target);
    if (before.hash !== req.expected) throw new WriteConflict(req.path, before.hash);
    if (before.hash === hash)
      return {
        path: req.path,
        hash,
        previous: hash,
        versionId: null,
        changedAfter: false,
        durable: true,
      };
    at("checked");

    const dir = dirname(target);
    this.#makeParents(dir, missing);
    const dirId = lstatSync(dir);
    const versionId = this.records.saveVersion(req.path, before.bytes, {
      author: req.author,
      reason: req.reason,
      at: this.#options.now?.() ?? Date.now(),
    });
    at("version-saved");

    // The temporary file is recorded before it exists, so cleanup removes only files Pompom made.
    const temp = join(dir, `.${basename(target)}.${randomBytes(6).toString("hex")}.pompom-tmp`);
    this.records.addTemp(temp);
    // A replacement starts owner-only and takes the old file's permissions below. A new file gets
    // this user's usual permissions, after their umask.
    // Words the system refused are kept in recent changes, not only in the open tab (C's
    // safe-writes stress tests, 4 December 2026; Fable: a read-only folder or a full disk refuses
    // the temporary file itself). Pompom's own refusals keep nothing: a conflict, a moved folder, a
    // changed temporary file, and whatever the caller's last check throws, whatever its shape
    // (Fable: a check's own EACCES is no refusal by the disk).
    // Words a caller's last check has not yet cleared (Put and Keep re-read an answer's sources,
    // which may have turned private) are never kept: they stay where they came from (Codex).
    let fromCheck = false;
    let cleared = !req.lastCheck;
    const keepRefused = (error: unknown) => {
      if (fromCheck || !cleared) return;
      const held = error instanceof FileHeld || error instanceof FileReadOnly;
      const system = systemCode(error);
      if (!held && !system) return;
      try {
        this.records.keepVersion(req.path, data, {
          author: req.author,
          reason: held
            ? "Not saved: another program held the file"
            : `Not saved: the disk refused the write (${system})`,
          at: this.#options.now?.() ?? Date.now(),
        });
      } catch {
        // The error itself still says the file was not saved.
      }
    };
    const lastCheck = () => {
      try {
        req.lastCheck?.();
      } catch (error) {
        // Once a check refused, nothing is kept, even if a held file's wait ends as FileHeld (Codex).
        fromCheck = true;
        throw error;
      }
      cleared = true;
    };
    let fd: number;
    try {
      fd = openSync(
        temp,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        before.mode === undefined ? 0o666 : 0o600,
      );
    } catch (error) {
      keepRefused(error);
      // No temporary file was made: forget the record, so cleanup never takes one of someone else's.
      try {
        this.records.dropTemp(temp);
      } catch {
        // The error below still says the file was not saved.
      }
      throw error;
    }
    const tempId = fstatSync(fd);
    this.records.setTempId(temp, tempId.dev, tempId.ino);
    const dropTemp = () => {
      try {
        const st = lstatSync(temp);
        if (st.ino === tempId.ino && st.dev === tempId.dev) unlinkSync(temp);
      } catch {
        // Already moved into place or gone.
      }
      this.records.dropTemp(temp);
    };
    try {
      // A full disk here is said in plain words by write(), which checks first that the note is
      // still as it was (Codex: said here, another app's change meanwhile was called unchanged).
      this.#sameFolder(req.path, dir, dirId);
      if (before.mode !== undefined) fchmodSync(fd, before.mode);
      let off = 0;
      while (off < data.length) off += writeSync(fd, data, off, data.length - off);
      fsyncSync(fd);
      at("temp-written");

      at("before-rename");
      // The new bytes are kept as pending first, so once the file is replaced they reach history
      // even if a crash follows at once and another app overwrites the file before Pompom starts
      // again. Kept before the last checks, not between them and the rename (Codex: storing them
      // took long enough for another app's save to land unseen). A write that fails clears them.
      this.records.setDuePending(req.path, data, req);
      // The caller's own last check first, which may take a while (Put and Keep read a thread's
      // sources): the checks of the file come after it, so another app's save during it is seen
      // (Codex, 17 November 2026).
      lastCheck();
      // Check again, last of all: the same folder, the same temporary file, and the file still at
      // the version the caller read; then the rename at once.
      this.#sameFolder(req.path, dir, dirId);
      const sameTemp = () => {
        // A temporary file that went is no refusal by the disk (Codex): said as changed, like one
        // put in its place.
        const t = lstatSync(temp, { throwIfNoEntry: false });
        if (!t?.isFile() || t.ino !== tempId.ino || t.dev !== tempId.dev || t.nlink !== 1)
          throw new PathError("The temporary file was changed while saving", req.path);
      };
      sameTemp();
      const now = this.#current(req.path, target);
      if (now.hash !== before.hash) throw new WriteConflict(req.path, now.hash);
      if (before.hash === null) {
        // Create without replacing: a file that appeared meanwhile is never overwritten.
        try {
          linkSync(temp, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST")
            throw new WriteConflict(req.path, this.#current(req.path, target).hash);
          throw error;
        }
      } else
        this.#whileHeld(
          req.path,
          target,
          "saved",
          () => (this.#options.rename ?? renameSync)(temp, target),
          () => {
            // Before each new try: the same folder, the same temporary file (someone sharing the
            // vault could have put another in its place while the file was held), the same note,
            // and the caller's own last check again, first: the wait can be long enough for it
            // to change (Codex, 17 November 2026).
            lastCheck();
            this.#sameFolder(req.path, dir, dirId);
            sameTemp();
            const again = this.#current(req.path, target);
            if (again.hash !== before.hash) throw new WriteConflict(req.path, again.hash);
          },
        );
    } catch (error) {
      // The words are kept first, so a failing close or cleanup cannot skip it (Fable).
      keepRefused(error);
      closeSync(fd);
      dropTemp();
      try {
        this.records.clearDuePending(req.path);
      } catch {
        // A pending save is only ever taken for Pompom's if the file no longer holds what it did.
      }
      throw error;
    }
    // The new file is in place. Nothing after this point may report the write as failed.
    this.#told([[req.path, hash, data]], req);
    let durable = true;
    let changedAfter = true;
    try {
      at("renamed");
      try {
        if (before.hash === null) dropTemp();
        else this.records.dropTemp(temp);
      } catch {
        // Left for the next cleanup.
      }
      try {
        flushFolder(dir);
      } catch {
        durable = false;
      }
      // What is at the path now should be the file just written. If not, something else wrote it.
      try {
        const st = lstatSync(target);
        changedAfter =
          st.ino !== tempId.ino ||
          st.dev !== tempId.dev ||
          this.#current(req.path, target).hash !== hash;
      } catch {
        // Gone: report it.
      }
    } finally {
      closeSync(fd);
    }
    return { path: req.path, hash, previous: before.hash, versionId, changedAfter, durable };
  }

  /**
   * Walk the path one name at a time from the vault root. Each name that exists must be spelt as it
   * is on disk, so one file never has two spellings (case or Unicode form) and two histories; each
   * folder must be a real folder and the file a plain file, never a link. Returns the full path
   * and the names still to be created.
   */
  #walk(path: string): { target: string; missing: string[] } {
    const parts = path.split("/");
    let dir = this.vault.root;
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i] as string;
      const key = pathKey(name);
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch (error) {
        throw new PathError(`Cannot read ${dir}: ${(error as Error).message}`, path);
      }
      const same = names.filter((n) => pathKey(n) === key);
      if (same.length > 1) throw new PathError(`More than one file is named like "${name}"`, path);
      if (same.length === 0) {
        // A new name: none already there may be the same to a system that ignores case.
        const clash = names.find((n) => clashKey(n) === clashKey(name));
        if (clash)
          throw new PathError(`"${name}" is named "${clash}" on disk; use that name`, path);
        return { target: join(dir, ...parts.slice(i)), missing: parts.slice(i, -1) };
      }
      if (same[0] !== name)
        throw new PathError(`"${name}" is named "${same[0]}" on disk; use that name`, path);
      const full = join(dir, name);
      const st = lstatSync(full);
      const last = i === parts.length - 1;
      if (st.isSymbolicLink()) throw new PathError("Path goes through a link", path);
      if (last ? !st.isFile() : !st.isDirectory())
        throw new PathError(last ? "Not a plain file" : "Not a folder", path);
      dir = full;
    }
    return { target: dir, missing: [] };
  }

  /** The folder must still be the one first checked, inside the vault, reached without a link. */
  #sameFolder(path: string, dir: string, id: { ino: number; dev: number }) {
    let now: ReturnType<typeof lstatSync>;
    let real: string;
    try {
      now = lstatSync(dir);
      real = realpathSync(dir);
    } catch {
      throw new PathError("The folder changed while saving", path);
    }
    if (
      now.isSymbolicLink() ||
      now.ino !== id.ino ||
      now.dev !== id.dev ||
      real !== dir ||
      !inside(this.vault.root, real)
    )
      throw new PathError("The folder changed while saving", path);
  }

  /** The file's bytes, hash and permissions now, or nulls if it is not there. */
  #current(
    path: string,
    target: string,
    max?: number,
  ): { bytes: Buffer | null; hash: string | null; mode?: number; big?: true } {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { bytes: null, hash: null };
      throw error;
    }
    if (!st.isFile()) throw new PathError("Not a plain file", path);
    // Read through a descriptor opened without following a link, and check it is the file just
    // looked at: the path was walked name by name, so this is the file the caller named.
    const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.ino !== st.ino || opened.dev !== st.dev)
        throw new PathError("The file changed while it was being read", path);
      if (max === undefined) bytes = readFileSync(fd);
      else {
        // At most one byte more than the limit is ever read, however the file grows meanwhile.
        const buf = Buffer.allocUnsafe(Math.min(opened.size, max) + 1);
        let n = 0;
        while (n < buf.length) {
          const got = readSync(fd, buf, n, buf.length - n, null);
          if (got === 0) break;
          n += got;
        }
        if (n > max) return { bytes: null, hash: null, big: true };
        bytes = buf.subarray(0, n);
      }
    } finally {
      closeSync(fd);
    }
    return { bytes, hash: sha256(bytes), mode: st.mode & 0o7777 };
  }

  /** Create the missing folders, one at a time, each checked to be a real folder once made. */
  #makeParents(dir: string, missing: string[]) {
    let at = dir;
    for (let i = 0; i < missing.length; i++) at = dirname(at);
    for (const name of missing) {
      const parent = at;
      at = join(parent, name);
      try {
        mkdirSync(at, 0o755);
        flushFolder(parent);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const st = lstatSync(at);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new PathError("Not a folder", at);
    }
  }

  /**
   * Remove temporary files that a crashed write left behind. Only files recorded before they were
   * made are touched, and only plain files inside the vault. Runs only while holding the lock.
   */
  #removeStaleTemps(): number {
    let removed = 0;
    for (const { path: temp, dev, ino } of this.records.temps()) {
      try {
        const st = lstatSync(temp);
        const real = realpathSync(dirname(temp));
        // Not yet identified means the process died between making it and recording it.
        const ours = dev === null || (st.dev === dev && st.ino === ino);
        if (
          ours &&
          st.isFile() &&
          TEMP.test(basename(temp)) &&
          real === dirname(temp) &&
          inside(this.vault.root, real)
        ) {
          unlinkSync(temp);
          removed++;
        }
      } catch {
        // Not there any more.
      }
      this.records.dropTemp(temp);
    }
    return removed;
  }

  #held: { record: OpenRecord; id: string } | null = null;
  #recordFile: string | null | undefined;

  /**
   * At hand's record held open between asks, so a server answering `recent` opens no database
   * and runs no access check each time. Checked against the file on disk each call: gone (the
   * cache deleted), it is let go; made again, the new one is opened. Null where there is no
   * record yet, or the cache is inside the vault.
   */
  heldOpenRecord(): OpenRecord | null {
    if (this.#recordFile === undefined)
      this.#recordFile = recordFile(this.#cacheDir, this.vault.root);
    const file = this.#recordFile;
    // The file's identity: Linux may give a file made again the same inode, so its birth and
    // change times too (the change time moves only when the main file is written, at a
    // checkpoint, which costs at most a reopen).
    let id: string | null = null;
    try {
      const st = file ? statSync(file) : null;
      id = st && `${st.dev}:${st.ino}:${st.birthtimeMs}:${st.ctimeMs}`;
    } catch {
      id = null;
    }
    const held = this.#held;
    if (held && held.id !== id) {
      this.#held = null;
      held.record.close();
    }
    if (!id) return null;
    if (!this.#held) {
      const record = OpenRecord.ifExists(this.#cacheDir, this.vault.root);
      if (!record) return null;
      this.#held = { record, id };
    }
    return this.#held.record;
  }

  close(): void {
    try {
      const held = this.#held;
      this.#held = null;
      try {
        held?.record.close();
      } finally {
        this.records.close();
      }
    } finally {
      this.#lock?.release();
      this.#lock = undefined;
    }
  }
}

/** What a refused writer, and pompom doctor, are told the server waits for. */
const WAITING_WORDS: Record<LockWaiting, string> = {
  // No keyring runs here (Linux, D16): only the user can say this computer never moved, which
  // doctor --fix records. A locked or silent store is unlocked instead: doctor --fix cannot help
  // there (Claude review of c-keyring-wait, round 3).
  "secrets-store":
    "no keyring runs here, so the system's secrets store cannot be asked. Run pompom doctor --fix at this computer to let it start.",
  "secrets-locked":
    "the system's secrets store does not answer. Unlock it if the system asks; the server tries again each minute.",
  "https-traces":
    "its HTTPS certificates are here but its key is not in the secrets store. Run pompom doctor --fix at this computer to let it start.",
  "https-key": "its HTTPS key cannot be read. Run pompom doctor --fix to put it right.",
  "https-move":
    "a move to HTTPS started in a terminal has not finished. Finish or cancel it there.",
};

/** What the server holding the lock waits for before it starts, in fixed words; or nothing. */
export function serverWaits(holder: LockHolder): string | undefined {
  return holder.waiting && holder.purpose === SERVER_PURPOSE
    ? WAITING_WORDS[holder.waiting]
    : undefined;
}

const folderPart = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/** Flush a folder, reporting instead of throwing: the change is already made. */
function tryFlush(dir: string): boolean {
  try {
    flushFolder(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Make a folder's entries durable. On macOS, Node's fsync asks the drive to flush its own cache too
 * (libuv uses F_FULLFSYNC), so a power cut after this keeps the entry.
 */
function flushFolder(dir: string): void {
  // Windows cannot open a folder to flush it (platform.ts, flushesFolders).
  if (!platform().flushesFolders) return;
  const fd = openSync(dir, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The system's own code when the system refused a write (EIO, ENOSPC, EACCES and the like): a
 * Node system error carries an upper-case code starting with E. Pompom's own errors (a command's
 * refusal, a conflict) carry none of that shape, so they never count as a refusal by the disk.
 */
function systemCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, errno } = error as NodeJS.ErrnoException;
  if (typeof code !== "string") return undefined;
  // Node names an error Windows gives it no name for UNKNOWN, with the system's number (Fable).
  if (/^E[A-Z0-9]+$/.test(code) || (code === "UNKNOWN" && typeof errno === "number")) return code;
  return undefined;
}
