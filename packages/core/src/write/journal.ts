import { CommandError, PlainError } from "../commands/registry.ts";
import { joinsProperties, type TextEdit, WORDS_JOIN } from "../markdown/properties-at.ts";
import { pathKey } from "../vault/paths.ts";
import type { Departure, Records } from "./records.ts";
import { sha256 } from "./records.ts";
import type { MoveRequest, RemoveRequest, WriteRequest, WriteResult } from "./writer.ts";
import { WriteConflict } from "./writer.ts";

/** One file's part in a change. Each path may appear in only one part. */
export type ChangeOp =
  | {
      op: "write";
      path: string;
      content: string | Uint8Array;
      expected: string;
      /** As a write's own (`WriteRequest`): whether its words may be judged to join the properties. */
      whole?: boolean;
      edits?: readonly TextEdit[];
    }
  | { op: "create"; path: string; content: string | Uint8Array; whole?: boolean }
  | { op: "delete"; path: string; expected: string }
  | { op: "move"; from: string; to: string; expected: string };

export interface ChangeRequest {
  /** What kind of change, such as "rename" or "task move". */
  kind: string;
  author: string;
  reason: string;
  ops: ChangeOp[];
  /**
   * What must still hold for the change to be finished after a crash, such as the private-tag
   * settings a block move was judged under. If it no longer holds, the change is set aside.
   */
  guard?: string;
  /** The caller's own name for this change, unique to the attempt, to find it again (`touching`). */
  key?: string;
  /**
   * A folder's own move or rename, as asked: which folder went where. Kept with the change so its
   * undo knows the folder exactly, not by guessing from the files (folder icons, docs/icons-plan.md).
   */
  folderMove?: { from: string; to: string };
  /**
   * Several folders moved or trashed in one change (`files move`): each folder as asked (`to` null
   * for the trash), and the empty ones among them, which hold no file the change could journal:
   * the command makes and removes those itself, and an undo makes them again. Stored in the same
   * column as `folderMove`; a build that knows only `folderMove` reads past it.
   */
  folderGroup?: FolderGroup;
}

/** The folders of a group's change: what `ChangeRequest.folderGroup` keeps. */
export interface FolderGroup {
  folders: Array<{ from: string; to: string | null }>;
  empty: Array<{ from: string; to: string | null; below: string[] }>;
}

export interface ChangeResult {
  id: number;
  /** False if a folder could not be flushed: the change stays open and is checked at next start. */
  durable: boolean;
}

export interface PendingChange {
  id: number;
  kind: string;
  reason: string;
  at: number;
  /** The files that changed meanwhile, so the change could not be finished. */
  changed: string[];
  /** Every file the change touches. */
  paths: string[];
}

/** What the journal needs from the writer: its single-file steps, run under the lock. */
export interface JournalFiles {
  hashOf(path: string): string | null;
  idOf(path: string): { dev: number; ino: number } | null;
  /** Flush the folder holding `path`; false if it could not be. */
  flush(path: string): boolean;
  read(path: string): Buffer | null;
  write(r: WriteRequest): WriteResult;
  remove(r: RemoveRequest): { durable: boolean };
  move(r: MoveRequest): { durable: boolean };
  /** Remove `from` only if it is still the same file as `to`. */
  finishMove(r: MoveRequest): { durable: boolean };
  at(step: string, path: string): void;
  now(): number;
  /**
   * Whether a change's guard still holds; without it every guard holds. `whole` false checks the
   * privacy settings only, not the outside notes a guard also names.
   */
  guardHolds?(guard: string, whole?: boolean): boolean;
  /** Remove the folders above these files if they are empty (a `.DS_Store` alone does not count). */
  tidy?(paths: string[], trees?: string[]): void;
}

interface OpRow {
  change_id: number;
  seq: number;
  op: ChangeOp["op"];
  path: string;
  to_path: string | null;
  before_hash: string | null;
  after_hash: string | null;
  done: number;
  /** A rebased undo (see `Rebase`): the version the file had when the undo began. */
  undo_from?: string | null;
  /** And the version the undo leaves there. */
  undo_to?: string | null;
}

/**
 * A rebased undo (Day-first D): for a file the change wrote or made that has been changed since,
 * the version its undo should leave instead, worked out from the file now and the change's own
 * two sides (a capture's block taken out of today's note, the lines written since kept), or null
 * to refuse as an undo does. Asked under the writer's lock; never asked for a file still as the
 * change left it, nor for a move or a deletion.
 */
export type Rebase = (part: {
  op: "write" | "create";
  path: string;
  now: Buffer;
  before: Buffer | null;
  after: Buffer;
}) => Buffer | null;

/**
 * Where a file stands in its change. For a folder's change of case alone (see `isFolderCase`):
 * "p1" is linked at the temporary name but not yet gone from the old one, "mid" is at the
 * temporary name, and "p2" is linked at the new name but not yet gone from the temporary one.
 */
type OpState = "before" | "after" | "partial" | "other" | "p1" | "mid" | "p2";

const bytesOf = (c: string | Uint8Array) => (typeof c === "string" ? Buffer.from(c, "utf8") : c);

/** History's words for parts put back because the change stopped part-way. */
const COULD_NOT_FINISH = "Undoing a change that could not finish";

const folderPart = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/**
 * A move that changes only the case of a folder's name (`Projects/a.md` to `projects/a.md`). A disk
 * that ignores case keeps the old spelling of a folder that still exists, so these go through a
 * temporary name inside the same change: every file of the folder moves out, the emptied folder
 * goes, and every file moves in under the new spelling.
 */
const isFolderCase = (row: OpRow) =>
  row.op === "move" &&
  pathKey(row.path) === pathKey(row.to_path as string) &&
  folderPart(row.path) !== folderPart(row.to_path as string);

/** The temporary name a folder's change of case goes through: its first differing folder renamed. */
export function viaOf(from: string, to: string, id: number): string {
  const a = from.split("/");
  const b = to.split("/");
  let i = 0;
  while (a[i] === b[i]) i++;
  return [...a.slice(0, i), `${a[i]}.pompom-case-${id}`, ...a.slice(i + 1)].join("/");
}

/** The folder a change of case renames: the path's start up to the first folder spelt differently. */
const caseRoot = (from: string, to: string) => {
  const a = from.split("/");
  const b = to.split("/");
  let i = 0;
  while (a[i] === b[i]) i++;
  return a.slice(0, i + 1).join("/");
};

/** Whether a planned move is a folder's change of case alone, which the journal does in two steps. */
export const isCaseMove = (from: string, to: string) =>
  pathKey(from) === pathKey(to) && folderPart(from) !== folderPart(to);

/**
 * Changes that touch several files: a rename that updates links, a task moved between days, a
 * save point restored. The whole change is recorded first: every file, its hash before and after,
 * and the new content. Then each file is changed in turn. If the process dies part-way, the next
 * start finishes the change, but only if every file is still at a version the journal knows. A
 * file someone else changed meanwhile is left alone, and the change waits for you.
 */
/** Pompom's trash, where a move takes a file out of the vault and out of history. */
const intoTrash = (path: string) => path.startsWith(".trash/");

export class Journal {
  readonly #records: Records;
  readonly #files: JournalFiles;

  constructor(records: Records, files: JournalFiles) {
    this.#records = records;
    this.#files = files;
  }

  apply(req: ChangeRequest): ChangeResult {
    if (req.ops.length === 0) throw new CommandError("usage", "A change needs at least one file.");
    const seen = new Set<string>();
    for (const op of req.ops)
      for (const p of op.op === "move" ? [op.from, op.to] : [op.path]) {
        if (seen.has(p))
          throw new CommandError("usage", `${p} appears twice in one change; split the change.`);
        seen.add(p);
      }

    // Every file must be as the caller read it before anything is recorded or touched.
    const before: Array<Buffer | null> = [];
    for (const op of req.ops) {
      if (op.op === "move") {
        const bytes = this.#files.read(op.from);
        const from = bytes ? sha256(bytes) : null;
        if (from !== op.expected) throw new WriteConflict(op.from, from);
        // A change of case is one entry on disk: there is no other file at `to` to check.
        if (pathKey(op.from) !== pathKey(op.to)) {
          const to = this.#files.hashOf(op.to);
          if (to !== null) throw new WriteConflict(op.to, to);
        }
        before.push(bytes);
      } else {
        const bytes = this.#files.read(op.path);
        const hash = bytes ? sha256(bytes) : null;
        const expected = op.op === "create" ? null : op.expected;
        if (hash !== expected) throw new WriteConflict(op.path, hash);
        before.push(bytes);
      }
    }

    // A guarded change is judged under settings that must still hold as it is made, not only
    // after a crash: checked before anything is recorded, and again before each part (Codex).
    // Whole before anything is recorded; before each part the settings only, so a change of many
    // parts never reads its outside notes again for every part (Codex's recheck).
    const guarded = (whole = false) => {
      if (req.guard && this.#files.guardHolds && !this.#files.guardHolds(req.guard, whole))
        throw new CommandError(
          "conflict",
          "The private tags changed while this was being done, so nothing was changed. Look again first.",
        );
    };
    guarded(true);
    const db = this.#records.db;
    const id = db.transaction(() => {
      const changeId = Number(
        db
          .prepare(
            "insert into changes (kind, author, reason, state, at, guard, op_key, folder_move) values (?, ?, ?, 'open', ?, ?, ?, ?)",
          )
          .run(
            req.kind,
            req.author,
            req.reason,
            this.#files.now(),
            req.guard ?? null,
            req.key ?? null,
            req.folderMove
              ? JSON.stringify(req.folderMove)
              : req.folderGroup
                ? JSON.stringify({ group: req.folderGroup })
                : null,
          ).lastInsertRowid,
      );
      const insert = db.prepare(
        "insert into change_ops (change_id, seq, op, path, to_path, before_hash, after_hash, before_privacy, after_privacy) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      req.ops.forEach((op, seq) => {
        const old = before[seq];
        // Every version the change starts from is stored with it, moves included.
        const beforeHash = old ? this.#records.putBlob(old) : null;
        const afterHash =
          op.op === "write" || op.op === "create"
            ? this.#records.putBlob(bytesOf(op.content))
            : op.op === "move"
              ? op.expected
              : null;
        // How private each side is as the change is made, judged as a saved version is: the
        // words before at their path, the words after at theirs (a move's at its new path).
        const from = op.op === "move" ? op.from : op.path;
        const beforePrivacy = old ? this.#records.classifyAt(from, old) : null;
        const afterPrivacy =
          op.op === "write" || op.op === "create"
            ? this.#records.classifyAt(op.path, bytesOf(op.content))
            : op.op === "move" && old
              ? this.#records.classifyAt(op.to, old)
              : null;
        insert.run(
          changeId,
          seq,
          op.op,
          from,
          op.op === "move" ? op.to : null,
          beforeHash,
          afterHash,
          beforePrivacy,
          afterPrivacy,
        );
      });
      // A file going to the trash: whose version it holds, and how private, read now from its
      // editing session, which the change ends, so history can commit that version after the
      // move instead of before it (trash plan 4.12).
      const departures: Departure[] = [];
      req.ops.forEach((op, seq) => {
        const old = before[seq];
        if (op.op === "move" && old && intoTrash(op.to))
          departures.push({ path: op.from, ...this.#records.departure(op.from, old) });
      });
      if (departures.length) this.#records.recordDepartures(changeId, departures);
      return changeId;
    })();
    this.#files.at("journal-recorded", "");

    const rows = this.#rows(id);
    const done: OpRow[] = [];
    let durable = true;
    try {
      let cased = false;
      for (const row of rows) {
        guarded();
        if (isFolderCase(row)) {
          // All of a folder's renamed files go together, at the place of the first.
          if (!cased) durable = this.#caseForward(rows, req.author, req.reason) && durable;
          cased = true;
        } else {
          durable = this.#forward(row, req.author, req.reason) && durable;
          this.#markDone(row);
        }
        done.push(row);
        this.#files.at(`op-${row.seq}-done`, row.path);
      }
    } catch (error) {
      this.#stopped(id, rows, done, req.author, error);
      throw error;
    }
    // The editing sessions of the files that went to the trash end with it: what they held is
    // recorded with the change, and a note made at one of those paths starts its own.
    // A change whose folders could not all be flushed stays open: the next start checks it again,
    // and ends those sessions when it finishes it.
    if (durable) {
      this.#endTrashSessions(id);
      this.#setState(id, "done");
    }
    this.#files.at("journal-done", "");
    return { id, durable };
  }

  /**
   * A part failed. Work out where the part in flight actually stands, then undo what was made, or,
   * if any file is at a version the journal does not know, leave everything for you.
   */
  #stopped(id: number, rows: OpRow[], done: OpRow[], author: string, error: unknown) {
    // A refused part touched nothing: the writer refuses before changing a file, or takes its
    // own step back first. Anything else may have changed the file, so it is checked.
    const inflight =
      error instanceof WriteConflict ? undefined : rows.find((r) => !done.includes(r));
    if (inflight && isFolderCase(inflight)) {
      if (this.#state(inflight) === "other") {
        this.#setAside(
          id,
          rows.filter((r) => this.#state(r) === "other"),
        );
        return;
      }
    } else if (inflight) {
      const state = this.#state(inflight);
      if (state === "after") {
        this.#markDone(inflight);
        done.push(inflight);
      } else if (state === "partial") {
        // Linked at its new name but not yet gone from the old one: take the new name back.
        try {
          this.#files.remove({
            path: inflight.to_path as string,
            expected: inflight.before_hash as string,
            author,
            reason: "Undoing a move that could not finish",
          });
        } catch {
          this.#setAside(id, [inflight]);
          return;
        }
      } else if (state === "other") {
        this.#setAside(
          id,
          rows.filter((r) => this.#state(r) === "other"),
        );
        return;
      }
    }
    this.#reverse(id, done, author);
  }

  /**
   * Finish every change a crash left open. Run under the lock, before anything else writes. A
   * change with any file at a version the journal does not know is set aside for you, untouched.
   */
  /** End the editing sessions of the files this change took to the trash (see `apply`). */
  #endTrashSessions(id: number): void {
    const gone = this.#rows(id).flatMap((r) =>
      r.op === "move" && r.to_path && intoTrash(r.to_path) ? [r.path] : [],
    );
    if (gone.length) this.#records.endSessions(gone, this.#records.seqNow());
  }

  recover(): { finished: number[]; setAside: number[] } {
    const finished: number[] = [];
    const setAside: number[] = [];
    const open = this.#records.db
      .prepare(
        "select id, author, reason, state, guard from changes where state in ('open', 'reversing') order by id",
      )
      .all() as Array<{
      id: number;
      author: string;
      reason: string;
      state: string;
      guard: string | null;
    }>;
    for (const change of open) {
      const rows = this.#rows(change.id);
      // What it was judged under no longer holds: it waits for you, untouched.
      if (change.guard && this.#files.guardHolds && !this.#files.guardHolds(change.guard)) {
        this.#setAside(change.id, rows);
        setAside.push(change.id);
        continue;
      }
      if (change.state === "reversing") {
        // An undo was under way: carry on undoing, never forward again.
        if (this.#undo(change.id, rows, change.author)) finished.push(change.id);
        else setAside.push(change.id);
        continue;
      }
      const others = rows.filter((r) => this.#state(r) === "other");
      if (others.length > 0) {
        this.#setAside(change.id, others);
        setAside.push(change.id);
        continue;
      }
      let durable = true;
      try {
        if (rows.some(isFolderCase))
          durable = this.#caseForward(rows, change.author, change.reason);
        for (const row of rows) {
          if (isFolderCase(row)) continue;
          // Where each file stands is checked again just before it is touched.
          const state = this.#state(row);
          if (state === "other") throw new Error("changed meanwhile");
          if (state === "before")
            durable = this.#forward(row, change.author, change.reason) && durable;
          else if (state === "partial")
            durable =
              this.#files.finishMove({
                from: row.path,
                to: row.to_path as string,
                expected: row.before_hash as string,
                author: change.author,
                reason: `Finishing the move to ${row.to_path}`,
              }).durable && durable;
          this.#markDone(row);
        }
      } catch {
        const changed = this.#rows(change.id).filter((r) => this.#state(r) === "other");
        this.#setAside(change.id, changed.length > 0 ? changed : rows);
        setAside.push(change.id);
        continue;
      }
      // Parts already made before the crash may not have been flushed: flush every folder now.
      for (const row of rows)
        for (const p of row.to_path ? [row.path, row.to_path] : [row.path])
          durable = this.#flush(p) && durable;
      if (durable) {
        this.#endTrashSessions(change.id);
        this.#setState(change.id, "done");
        finished.push(change.id);
      }
    }
    return { finished, setAside };
  }

  /**
   * Undo a finished change as one: every file it changed must still be as it left it, or nothing
   * is touched and the files that changed since are named.
   */
  /**
   * The files a change moved, from where to where: a move, or a file deleted in one place and
   * made in another by the same change (a note whose own links changed as it moved), paired by
   * what was deleted matching what was made.
   */
  movesOf(id: number): { from: string; to: string }[] {
    const rows = this.#rows(id);
    const out = rows
      .filter((r) => r.to_path)
      .map((r) => ({ from: r.path, to: r.to_path as string }));
    // A note made here and deleted there, side by side: the note moved with its own links changed,
    // as a folder's change does for each of its notes.
    const md = (r: OpRow | undefined) => r !== undefined && /\.md$/i.test(r.path);
    let paired = false;
    rows.forEach((r, i) => {
      const next = rows[i + 1];
      if (r.op === "create" && next?.op === "delete" && md(r) && md(next)) {
        out.push({ from: next.path, to: r.path });
        paired = true;
      }
    });
    const deleted = rows.filter((r) => r.op === "delete");
    const made = rows.filter((r) => r.op === "create");
    // One deleted and one made: that is the file, moved with its text changed.
    if (!paired && deleted.length === 1 && made.length === 1)
      out.push({ from: (deleted[0] as OpRow).path, to: (made[0] as OpRow).path });
    return out;
  }

  /** The files a change removed for good: its deletions that were not one half of a move. */
  deletionsOf(id: number): string[] {
    const moved = new Set(this.movesOf(id).map((m) => m.from));
    return this.#rows(id)
      .filter((r) => r.op === "delete" && !moved.has(r.path))
      .map((r) => r.path);
  }

  /** The folder a change moved or renamed, as asked (`ChangeRequest.folderMove`), if it says. */
  folderMoveOf(id: number): { from: string; to: string } | undefined {
    const row = this.#records.db.prepare("select folder_move from changes where id = ?").get(id) as
      | { folder_move: string | null }
      | undefined;
    if (!row?.folder_move) return undefined;
    try {
      const v = JSON.parse(row.folder_move) as { from?: unknown; to?: unknown };
      return typeof v.from === "string" && typeof v.to === "string"
        ? { from: v.from, to: v.to }
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The folders a change moved or trashed, as asked: a group's (`ChangeRequest.folderGroup`), or one
   * folder's move or rename (`folderMove`) read as a group of one. Undefined when it says neither.
   */
  folderGroupOf(id: number): FolderGroup | undefined {
    const row = this.#records.db.prepare("select folder_move from changes where id = ?").get(id) as
      | { folder_move: string | null }
      | undefined;
    if (!row?.folder_move) return undefined;
    try {
      const v = JSON.parse(row.folder_move) as {
        from?: unknown;
        to?: unknown;
        group?: { folders?: unknown; empty?: unknown };
      };
      if (typeof v.from === "string" && typeof v.to === "string")
        return { folders: [{ from: v.from, to: v.to }], empty: [] };
      const str = (x: unknown): x is string => typeof x === "string";
      const dest = (x: unknown): x is string | null => x === null || typeof x === "string";
      const folders = Array.isArray(v.group?.folders)
        ? (v.group.folders as Array<{ from?: unknown; to?: unknown }>).flatMap((f) =>
            str(f?.from) && dest(f.to) ? [{ from: f.from, to: f.to }] : [],
          )
        : [];
      const empty = Array.isArray(v.group?.empty)
        ? (v.group.empty as Array<{ from?: unknown; to?: unknown; below?: unknown }>).flatMap(
            (f) =>
              str(f?.from) && dest(f.to)
                ? [
                    {
                      from: f.from,
                      to: f.to,
                      below: Array.isArray(f.below) ? f.below.filter(str) : [],
                    },
                  ]
                : [],
          )
        : [];
      return folders.length + empty.length > 0 ? { folders, empty } : undefined;
    } catch {
      return undefined;
    }
  }

  /** A change's kind, and each file's part in it, in order, with its text before and after. */
  changeInfo(id: number):
    | {
        kind: string;
        state: string;
        files: Array<{ op: string; path: string; before: Buffer | null; after: Buffer | null }>;
      }
    | undefined {
    const change = this.#records.db
      .prepare("select kind, state from changes where id = ?")
      .get(id) as { kind: string; state: string } | undefined;
    if (!change) return undefined;
    const blob = (h: string | null) => {
      if (!h) return null;
      try {
        return this.#records.blob(h);
      } catch {
        return null;
      }
    };
    return {
      ...change,
      files: this.#rows(id).map((r) => ({
        op: r.op,
        path: r.path,
        before: blob(r.before_hash),
        after: r.op === "write" || r.op === "create" ? blob(r.after_hash) : null,
      })),
    };
  }

  /**
   * Undo a finished change. A guarded change takes the guard its undo was judged under, so a crash
   * part-way through the undo finishes it only while that still holds.
   */
  undoChange(id: number, author: string, guard?: string, rebase?: Rebase): void {
    const change = this.#records.db
      .prepare("select state, guard from changes where id = ?")
      .get(id) as { state: string; guard: string | null } | undefined;
    if (!change) throw new CommandError("not_found", `No change ${id}.`);
    if (change.state !== "done")
      throw new CommandError(
        "refused",
        `Change ${id} is not one that finished, so it cannot be undone.`,
      );
    // Judged from the change's own two sides, never from a rebase an earlier undo left that did
    // not go ahead.
    const plain = this.#rows(id).map((r) => ({ ...r, undo_from: null, undo_to: null }));
    const rebased = new Map<number, { from: string; to: Buffer }>();
    const moved: OpRow[] = [];
    for (const r of plain) {
      if (this.#state(r) === "after") continue;
      const target =
        rebase && (r.op === "write" || r.op === "create") ? this.#rebased(r, rebase) : null;
      // Never a note made public by its undo while words written since stay in it: taking out
      // the capture's private tag would leave them public without anyone deciding so (Codex).
      if (
        target &&
        this.#records.classifyAt(r.path, target.now) !== "public" &&
        this.#records.classifyAt(r.path, target.to) === "public"
      )
        throw new CommandError(
          "refused",
          `taking it out would make ${r.path} public, with words written in it since. Nothing was touched.`,
        );
      // Worked out now, not a version there was: its words never join the properties above them.
      if (target && joinsProperties(target.now.toString("utf8"), target.to.toString("utf8")))
        throw new PlainError("refused", WORDS_JOIN);
      if (target) rebased.set(r.seq, { from: target.from, to: target.to });
      else moved.push(r);
    }
    if (moved.length > 0)
      throw new CommandError(
        "conflict",
        `Not undone: ${moved.map((r) => r.to_path ?? r.path).join(", ")} changed since. Nothing was touched.`,
      );
    // Recorded with the intent in one step, so a crash part-way finishes the same undo at the
    // next start: each rebased file's version now and the one its undo leaves, stored first.
    const db = this.#records.db;
    db.transaction(() => {
      const set = db.prepare(
        "update change_ops set undo_from = ?, undo_to = ?, undo_privacy = ? where change_id = ? and seq = ?",
      );
      for (const r of plain) {
        const t = rebased.get(r.seq);
        if (t)
          set.run(
            t.from,
            this.#records.putBlob(t.to),
            this.#records.classifyAt(r.path, t.to),
            id,
            r.seq,
          );
        else set.run(null, null, null, id, r.seq);
      }
      // Undoing it changes the files again, so a checkpoint is due for the change once more.
      db.prepare("update changes set checkpointed = 0 where id = ?").run(id);
      if (guard) db.prepare("update changes set guard = ? where id = ?").run(guard, id);
      this.#setState(id, "reversing");
    })();
    this.#files.at("undo-recorded", "");
    const rows = this.#rows(id);
    // Asked for, of a change that finished: History says so, not that something went wrong.
    if (!this.#undo(id, rows, author, "Undid the change"))
      throw new CommandError(
        "conflict",
        `Change ${id} could not be fully undone; it is waiting for you.`,
      );
  }

  /**
   * Settle a change that was set aside: finish it (as the next start would, judged again), or put
   * it back (undo what was made). True when it is settled; false when it is set aside again.
   */
  settle(id: number, how: "finish" | "put back", author: string): boolean {
    const change = this.#records.db.prepare("select state from changes where id = ?").get(id) as
      | { state: string }
      | undefined;
    if (!change) throw new CommandError("not_found", `No change ${id}.`);
    if (change.state !== "needs-you")
      throw new CommandError("refused", `Change ${id} is not waiting for you.`);
    if (how === "put back") {
      this.#setState(id, "reversing");
      return this.#undo(id, this.#rows(id), author);
    }
    // Finishing goes forward to what the change made, judged by the change's own two sides (a
    // rebased undo's are read only while the change is being undone or waits); its undo's target
    // stays stored throughout, so a crash here or a second set-aside can still Put it back (Codex).
    this.#setState(id, "open");
    const finished = this.recover().finished.includes(id);
    if (finished)
      this.#records.db
        .prepare(
          "update change_ops set undo_from = null, undo_to = null, undo_privacy = null where change_id = ?",
        )
        .run(id);
    return finished;
  }

  /** Recent changes across several files, newest first. */
  recent(limit: number): Array<{
    id: number;
    kind: string;
    reason: string;
    state: string;
    at: number;
    paths: string[];
  }> {
    const rows = this.#records.db
      .prepare("select id, kind, reason, state, at from changes order by id desc limit ?")
      .all(limit) as Array<{ id: number; kind: string; reason: string; state: string; at: number }>;
    return rows.map((c) => ({
      ...c,
      paths: this.#rows(c.id).flatMap((r) => (r.to_path ? [r.path, r.to_path] : [r.path])),
    }));
  }

  /**
   * The change made under a key its caller named before making it (a clip's Keep), so a caller can
   * learn after a crash whether its change was finished, put back or waits for you. The key is
   * unique to one attempt, so another's change at the same path is never taken for it.
   */
  /** The key a change was made under, if it has one. */
  keyOf(id: number): string | null {
    const row = this.#records.db.prepare("select op_key from changes where id = ?").get(id) as
      | { op_key: string | null }
      | undefined;
    return row?.op_key ?? null;
  }

  keyed(key: string): { id: number; state: string } | null {
    const row = this.#records.db
      .prepare("select id, state from changes where op_key = ? order by id desc limit 1")
      .get(key) as { id: number; state: string } | undefined;
    return row ?? null;
  }

  /**
   * Every change made under keys that start with a prefix (a capture's `capture:<id>:`), oldest
   * first: for a capture whose revision and attempt are no longer known (docs/capture-step2-plan.md
   * part A, a lost queue).
   */
  keyedPrefix(prefix: string): { id: number; state: string; key: string; at: number }[] {
    return this.#records.db
      .prepare(
        "select id, state, op_key as key, at from changes where op_key >= ? and op_key < ? order by id",
      )
      .all(prefix, `${prefix}\uffff`) as { id: number; state: string; key: string; at: number }[];
  }

  needsYou(): PendingChange[] {
    const rows = this.#records.db
      .prepare(
        "select id, kind, reason, at, note from changes where state = 'needs-you' order by id",
      )
      .all() as Array<{ id: number; kind: string; reason: string; at: number; note: string }>;
    return rows.map((c) => ({
      id: c.id,
      kind: c.kind,
      reason: c.reason,
      at: c.at,
      changed: c.note ? (JSON.parse(c.note) as string[]) : [],
      paths: this.#rows(c.id).flatMap((r) => (r.to_path ? [r.path, r.to_path] : [r.path])),
    }));
  }

  /**
   * Runs one change's parts with the records told which change it is: a file it brings to a path
   * leaves its own sides as they were (`Records.applying`).
   */
  #own<T>(id: number | undefined, run: () => T): T {
    const was = this.#records.applying;
    this.#records.applying = id;
    try {
      return run();
    } finally {
      this.#records.applying = was;
    }
  }

  #rows(id: number): OpRow[] {
    return this.#records.db
      .prepare("select * from change_ops where change_id = ? order by seq")
      .all(id) as OpRow[];
  }

  #hash(path: string): string | null | undefined {
    try {
      return this.#files.hashOf(path);
    } catch {
      return undefined; // not a plain file, or not readable: not a version the journal knows
    }
  }

  /** Where one file stands against the journal's record of it. */
  #state(row: OpRow): OpState {
    if (row.op === "move") {
      const from = this.#hash(row.path);
      const to = this.#hash(row.to_path as string);
      const h = row.before_hash;
      if (isFolderCase(row)) {
        const via = this.#hash(viaOf(row.path, row.to_path as string, row.change_id));
        const same = (a: string, b: string) => {
          const x = this.#files.idOf(a);
          const y = this.#files.idOf(b);
          return x && y && x.dev === y.dev && x.ino === y.ino;
        };
        const viaPath = viaOf(row.path, row.to_path as string, row.change_id);
        if (via === h) {
          if (from === h) return same(row.path, viaPath) ? "p1" : "other";
          if (to === h) return same(viaPath, row.to_path as string) ? "p2" : "other";
          return from == null && to == null ? "mid" : "other";
        }
        if (via === null || via === undefined) {
          if (from === h && to == null) return "before";
          if (to === h && from == null) return "after";
        }
        return "other";
      }
      if (pathKey(row.path) === pathKey(row.to_path as string)) {
        // A change of case: one entry on disk, spelt one way or the other. The other spelling is
        // refused by the writer's path rules, which reads as undefined here.
        if (from === h && to === undefined) return "before";
        if (from === undefined && to === h) return "after";
        return "other";
      }
      if (from === h && to === null) return "before";
      if (from === null && to === h) return "after";
      if (from === h && to === h) {
        // Both names must be the one file, linked by the move, not two files that happen to match.
        const a = this.#files.idOf(row.path);
        const b = this.#files.idOf(row.to_path as string);
        return a && b && a.dev === b.dev && a.ino === b.ino ? "partial" : "other";
      }
      return "other";
    }
    const now = this.#hash(row.path);
    if (now === undefined) return "other";
    // Under a rebased undo the file's two sides are the version it had when the undo began and
    // the one the undo leaves, not the change's own: while it is undone or waits for you, never
    // while it goes forward (Finish) or once done.
    if (row.undo_from && this.#undoing(row.change_id)) {
      if (now === row.undo_from) return "after";
      if (now === row.undo_to) return "before";
      return "other";
    }
    if (now === row.after_hash) return "after";
    if (now === row.before_hash) return "before";
    return "other";
  }

  /** Whether a change is being undone or waits for you, when a rebased undo's sides count. */
  #undoing(id: number): boolean {
    const c = this.#records.db.prepare("select state from changes where id = ?").get(id) as
      | { state: string }
      | undefined;
    return c?.state === "reversing" || c?.state === "reversed" || c?.state === "needs-you";
  }

  /**
   * The version a rebased undo leaves in a file changed since its change (see `Rebase`), with the
   * version it has now; null when the rebase refuses, or the file is gone or not a plain file.
   */
  #rebased(row: OpRow, rebase: Rebase): { from: string; to: Buffer; now: Buffer } | null {
    let now: Buffer | null;
    try {
      now = this.#files.read(row.path);
    } catch {
      return null;
    }
    if (!now) return null;
    let before: Buffer | null = null;
    let after: Buffer;
    try {
      before = row.before_hash ? this.#records.blob(row.before_hash) : null;
      after = this.#records.blob(row.after_hash as string);
    } catch {
      return null;
    }
    const to = rebase({ op: row.op as "write" | "create", path: row.path, now, before, after });
    if (!to) return null;
    const from = sha256(now);
    // A target the same as the file now changes nothing: refused, so a rebase cannot make an undo
    // that leaves the change's words in place.
    if (sha256(to) === from) return null;
    return { from, to, now };
  }

  /**
   * Make one file's part of the change, from where it stands before. Returns whether it is flushed
   * to disk. Throws if another app changed the file just after Pompom wrote it.
   */
  #forward(row: OpRow, author: string, reason: string): boolean {
    return this.#own(row.change_id, () => this.#forwardOwn(row, author, reason));
  }

  #forwardOwn(row: OpRow, author: string, reason: string): boolean {
    const f = this.#files;
    switch (row.op) {
      case "write":
      case "create": {
        const r = f.write({
          path: row.path,
          content: this.#records.blob(row.after_hash as string),
          expected: row.before_hash,
          author,
          reason,
        });
        if (r.changedAfter)
          throw new CommandError(
            "conflict",
            `${row.path} was changed by another app while Pompom was saving it; the change stopped.`,
          );
        return r.durable;
      }
      case "delete":
        return f.remove({ path: row.path, expected: row.before_hash as string, author, reason })
          .durable;
      case "move":
        return f.move({
          from: row.path,
          to: row.to_path as string,
          expected: row.before_hash as string,
          author,
          reason,
        }).durable;
    }
  }

  /** Undo the parts already made, newest first. The intent is recorded before the first step. */
  #reverse(id: number, _done: OpRow[], author: string) {
    this.#setState(id, "reversing");
    this.#undo(id, this.#rows(id), author);
  }

  /**
   * Undo a change, newest part first, from wherever each file stands: a part still as before is
   * left, a part made is undone, a half-made move loses its new name. Any file at a version the
   * journal does not know stops the undo and leaves the change for you. True when fully undone.
   */
  #undo(id: number, rows: OpRow[], author: string, reason = COULD_NOT_FINISH): boolean {
    return this.#own(id, () => this.#undoOwn(id, rows, author, reason));
  }

  #undoOwn(id: number, rows: OpRow[], author: string, reason: string): boolean {
    const f = this.#files;
    // Only parts that were made are undone; a part never reached is no concern of the undo.
    const made = this.#made(rows);
    try {
      if (made.some((r) => this.#state(r) === "other")) throw new Error("changed meanwhile");
      let durable = true;
      for (const row of [...made].reverse()) {
        if (isFolderCase(row)) continue;
        const state = this.#state(row);
        if (state === "before") continue;
        if (state === "other") throw new Error("changed meanwhile");
        f.at("reversing", row.path);
        if (state === "partial") {
          f.remove({
            path: row.to_path as string,
            expected: row.before_hash as string,
            author,
            reason,
          });
          continue;
        }
        if (row.undo_from && row.undo_to && (row.op === "write" || row.op === "create")) {
          // A rebased undo: the note as it is now, less only what the change added.
          const r = f.write({
            path: row.path,
            content: this.#records.blob(row.undo_to),
            expected: row.undo_from,
            author,
            reason,
          });
          if (r.changedAfter) throw new Error("changed meanwhile");
        } else if (row.op === "write" || row.op === "delete") {
          const r = f.write({
            path: row.path,
            content: this.#records.blob(row.before_hash as string),
            expected: row.after_hash,
            author,
            reason,
          });
          if (r.changedAfter) throw new Error("changed meanwhile");
        } else if (row.op === "create")
          f.remove({ path: row.path, expected: row.after_hash as string, author, reason });
        else
          f.move({
            from: row.to_path as string,
            to: row.path,
            expected: row.before_hash as string,
            author,
            reason,
          });
      }
      if (made.some(isFolderCase)) this.#caseBack(made.filter(isFolderCase), author, reason);
      // Only where a part was made: a folder a part never reached may not exist.
      for (const row of made)
        for (const p of row.to_path ? [row.path, row.to_path] : [row.path])
          durable = this.#flush(p) && durable;
      // Not flushed: stays "reversing", and the next start flushes and finishes the undo.
      if (durable) this.#setState(id, "reversed");
      return durable;
    } catch {
      this.#setAside(
        id,
        this.#rows(id).filter((r) => r.done === 1 && this.#state(r) === "other"),
      );
      return false;
    }
  }

  /**
   * The parts that were made, from where each file stands and not from the flag alone: a crash
   * between the move and the note of it leaves a file moved with no mark, and it must be put back.
   */
  #made(rows: OpRow[]): OpRow[] {
    return rows.filter((r) => {
      if (r.done === 1) return true;
      const state = this.#state(r);
      return state !== "before" && state !== "other";
    });
  }

  /**
   * A folder's change of case, forward: every file goes out to its temporary name, the emptied
   * folder is removed, and every file comes in under the new spelling. Each file is taken from
   * wherever it stands, so this finishes what a crash left part-way too. True when flushed.
   */
  #caseForward(rows: OpRow[], author: string, reason: string): boolean {
    return this.#own(rows[0]?.change_id, () => this.#caseForwardOwn(rows, author, reason));
  }

  #caseForwardOwn(rows: OpRow[], author: string, reason: string): boolean {
    const f = this.#files;
    const cases = rows.filter(isFolderCase);
    const via = (r: OpRow) => viaOf(r.path, r.to_path as string, r.change_id);
    for (const r of cases) {
      const state = this.#state(r);
      if (state === "other") throw new Error("changed meanwhile");
      const out = { from: r.path, to: via(r), expected: r.before_hash as string, author, reason };
      if (state === "before") f.move(out);
      else if (state === "p1") f.finishMove(out);
      this.#markDone(r);
    }
    // Whole trees, as a folder move tidies: an empty subfolder would keep the old capitals alive.
    const roots = [...new Set(cases.map((r) => caseRoot(r.path, r.to_path as string)))];
    const viaRoots = [...new Set(cases.map((r) => caseRoot(via(r), r.to_path as string)))];
    f.tidy?.(
      cases.map((r) => r.path),
      roots,
    );
    let durable = true;
    for (const r of cases) {
      const state = this.#state(r);
      const into = {
        from: via(r),
        to: r.to_path as string,
        expected: r.before_hash as string,
        author,
        reason,
      };
      if (state === "mid") durable = f.move(into).durable && durable;
      else if (state === "p2") durable = f.finishMove(into).durable && durable;
      else if (state !== "after") throw new Error("changed meanwhile");
    }
    f.tidy?.(
      cases.map((r) => via(r)),
      viaRoots,
    );
    for (const r of cases) durable = this.#flush(r.to_path as string) && durable;
    return durable;
  }

  /** Undo a folder's change of case: the same two steps, the other way. */
  #caseBack(cases: OpRow[], author: string, reason: string) {
    const f = this.#files;
    const via = (r: OpRow) => viaOf(r.path, r.to_path as string, r.change_id);
    for (const r of cases) {
      const state = this.#state(r);
      const h = r.before_hash as string;
      if (state === "after")
        f.move({ from: r.to_path as string, to: via(r), expected: h, author, reason });
      else if (state === "p2") f.remove({ path: r.to_path as string, expected: h, author, reason });
      else if (state === "p1") f.remove({ path: via(r), expected: h, author, reason });
    }
    f.tidy?.(
      cases.map((r) => r.to_path as string),
      [...new Set(cases.map((r) => caseRoot(r.to_path as string, r.path)))],
    );
    for (const r of cases) {
      if (this.#state(r) === "mid")
        f.move({ from: via(r), to: r.path, expected: r.before_hash as string, author, reason });
    }
    f.tidy?.(
      cases.map((r) => via(r)),
      [...new Set(cases.map((r) => caseRoot(via(r), r.path)))],
    );
  }

  /** Flush a path's folder. A path spelt the other way than the disk has it is the other name's job. */
  #flush(path: string): boolean {
    try {
      return this.#files.flush(path);
    } catch {
      return true;
    }
  }

  #markDone(row: OpRow) {
    this.#records.db
      .prepare("update change_ops set done = 1 where change_id = ? and seq = ?")
      .run(row.change_id, row.seq);
  }

  #setState(id: number, state: "done" | "reversed" | "reversing" | "open") {
    this.#records.db.prepare("update changes set state = ? where id = ?").run(state, id);
  }

  #setAside(id: number, changed: OpRow[]) {
    const paths = changed.flatMap((r) => (r.to_path ? [r.path, r.to_path] : [r.path]));
    this.#records.db
      .prepare("update changes set state = 'needs-you', note = ? where id = ?")
      .run(JSON.stringify(paths), id);
  }
}
