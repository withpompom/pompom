// Ask's threads (docs/ask-followups-plan.md, 4.1 and 4.9): a question and its follow-ups, kept
// 7 days on this Mac in the records database. Pompom's own records, not notes (rule 1). Every
// operation names its owner, the vault and the client that began the thread, and a thread of
// another owner is "not found", never refused with a reason. Every change is a transaction on the
// thread's revision, so a late model completion cannot recreate a forgotten thread or undo a
// privacy mark, and a step that checked one revision cannot act on another.
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";

export type ThreadClient = "browser" | "terminal";

export interface ThreadOwner {
  vault: string;
  client: ThreadClient;
}

/** The pointer to the note "Ask about this" quoted from, and who that note was. */
export interface TurnOrigin {
  path: string;
  id?: string;
  hash?: string;
}

/**
 * One question and its answer. `sent`, `sources` and `citationMap` are the turn's receipt and
 * citations; their shape is set where the turn is built (the send boundary's history input) and
 * is stored as it comes. `private` is per turn and only ever moves toward private.
 */
export interface ThreadTurn {
  /** The typed question, apart from the quoted words. */
  question: string;
  about?: string;
  origin?: TurnOrigin;
  answer: unknown;
  sources: unknown;
  sent: unknown;
  citationMap?: unknown;
  private: boolean;
  /** Text from a screenshot went into it: the screenshots setting governs each later send. */
  screenshotDerived: boolean;
  /**
   * Its question copied a private note and went on the user's word: private for good. Written
   * only before card 1 of docs/private-strictness-plan.md; such turns stay as they are.
   */
  copied?: true;
  at: number;
}

export interface Thread {
  id: string;
  vault: string;
  client: ThreadClient;
  revision: number;
  createdAt: number;
  updatedAt: number;
  /** Where Keep saved it, if it did. */
  kept?: string;
  turns: ThreadTurn[];
}

export const THREAD_DAYS = 7;
export const THREAD_MS = THREAD_DAYS * 24 * 60 * 60 * 1000;
export const MAX_THREADS = 50;

interface Row {
  id: string;
  vault: string;
  client: ThreadClient;
  revision: number;
  created_at: number;
  updated_at: number;
  kept: string | null;
  turns: string;
}

const thread = (r: Row): Thread => ({
  id: r.id,
  vault: r.vault,
  client: r.client,
  revision: r.revision,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  ...(r.kept ? { kept: r.kept } : {}),
  turns: JSON.parse(r.turns) as ThreadTurn[],
});

export const THREAD_SCHEMA = `
  create table if not exists ask_threads (
    id text primary key,
    vault text not null,
    client text not null,
    revision integer not null,
    created_at integer not null,
    updated_at integer not null,
    kept text,
    turns text not null
  ) without rowid;
  create index if not exists ask_threads_by_owner on ask_threads(vault, client, updated_at);
`;

export class AskThreads {
  readonly #db: Database.Database;
  /** Threads with a turn under way in this process: one turn at a time. */
  readonly #busy = new Set<string>();

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** A new, empty thread for this owner; the oldest unkept ones beyond 50 are erased first. */
  create(owner: ThreadOwner, now: number): Thread {
    const id = randomBytes(9).toString("base64url");
    this.#db.transaction(() => {
      this.#db
        .prepare(
          "insert into ask_threads(id, vault, client, revision, created_at, updated_at, turns) values (?, ?, ?, 0, ?, ?, '[]')",
        )
        .run(id, owner.vault, owner.client, now, now);
      const over = this.#db
        .prepare(
          "select id from ask_threads where vault = ? order by (kept is not null), updated_at asc, id asc limit max(0, (select count(*) from ask_threads where vault = ?) - ?)",
        )
        .all(owner.vault, owner.vault, MAX_THREADS) as { id: string }[];
      for (const o of over) this.#db.prepare("delete from ask_threads where id = ?").run(o.id);
    })();
    return this.get(id, owner, now) as Thread;
  }

  /** The owner's thread, or null: gone, expired, or another owner's (not told apart). */
  get(id: string, owner: ThreadOwner, now: number): Thread | null {
    const r = this.#db
      .prepare("select * from ask_threads where id = ? and vault = ? and client = ?")
      .get(id, owner.vault, owner.client) as Row | undefined;
    if (!r || now - r.updated_at > THREAD_MS) return null;
    return thread(r);
  }

  /** The owner's live threads, newest first. */
  list(owner: ThreadOwner, now: number): Thread[] {
    return (
      this.#db
        .prepare(
          "select * from ask_threads where vault = ? and client = ? and updated_at >= ? order by updated_at desc, id desc",
        )
        .all(owner.vault, owner.client, now - THREAD_MS) as Row[]
    ).map(thread);
  }

  /**
   * Take the thread for one turn: false while another turn is under way. Pair with `endTurn`.
   * The lock is in this process only; the revision check on `addTurn` covers the rest.
   */
  beginTurn(id: string): boolean {
    if (this.#busy.has(id)) return false;
    this.#busy.add(id);
    return true;
  }

  endTurn(id: string): void {
    this.#busy.delete(id);
  }

  /**
   * Add a finished turn, only if the thread still exists at the revision the turn began from. A
   * thread forgotten, expired or changed meanwhile (a privacy mark, a Keep) returns null and
   * nothing is written, so a late completion can neither recreate it nor undo that change.
   */
  addTurn(
    id: string,
    owner: ThreadOwner,
    from: number,
    turn: ThreadTurn,
    now: number,
  ): Thread | null {
    return this.#change(id, owner, from, now, (t) => {
      t.turns.push(turn);
      return {};
    });
  }

  /**
   * Mark turns private. Privacy only moves toward private: there is no way to clear a mark. No
   * revision is needed from the caller, since marking more private is always right; the revision
   * moves so a step that checked an earlier one is refused.
   */
  markPrivate(id: string, owner: ThreadOwner, turns: number[], now: number): Thread | null {
    return this.#change(id, owner, undefined, now, (t) => {
      for (const n of turns) {
        const turn = t.turns[n];
        if (turn) turn.private = true;
      }
      return {};
    });
  }

  /** Record where Keep saved the thread, bound to the revision that was checked. */
  setKept(id: string, owner: ThreadOwner, from: number, path: string, now: number): Thread | null {
    return this.#change(id, owner, from, now, () => ({ kept: path }));
  }

  /** Erase one of the owner's threads now. */
  forget(id: string, owner: ThreadOwner): boolean {
    return (
      this.#db
        .prepare("delete from ask_threads where id = ? and vault = ? and client = ?")
        .run(id, owner.vault, owner.client).changes > 0
    );
  }

  /** Erase every thread past its 7 days, and return how many. Run at start and each hour. */
  sweep(now: number): number {
    return this.#db.prepare("delete from ask_threads where updated_at < ?").run(now - THREAD_MS)
      .changes;
  }

  /** Erase every thread of a vault (a restore, or forgetting a vault's records). */
  forgetAll(vault: string): number {
    return this.#db.prepare("delete from ask_threads where vault = ?").run(vault).changes;
  }

  #change(
    id: string,
    owner: ThreadOwner,
    from: number | undefined,
    now: number,
    edit: (t: Thread) => { kept?: string },
  ): Thread | null {
    return this.#db.transaction(() => {
      const r = this.#db
        .prepare("select * from ask_threads where id = ? and vault = ? and client = ?")
        .get(id, owner.vault, owner.client) as Row | undefined;
      if (!r || now - r.updated_at > THREAD_MS) return null;
      if (from !== undefined && r.revision !== from) return null;
      const t = thread(r);
      const more = edit(t);
      this.#db
        .prepare(
          "update ask_threads set revision = revision + 1, updated_at = ?, kept = ?, turns = ? where id = ?",
        )
        .run(now, more.kept ?? r.kept, JSON.stringify(t.turns), id);
      return this.get(id, owner, now);
    })();
  }
}
