// Which note an open names now (docs/at-hand-plan.md, section 3, "Which thing a row means"): the
// note at its path, unless that path now holds a note with another `id:` (a new note where an old
// one was); otherwise the one note with its `id:`, found after a rename outside Pompom. Read in few
// queries: every path the record names at once, prepared once, so the list costs what it lists.
import type Database from "better-sqlite3";
import { PRIVACY_CODE } from "../privacy/classify.ts";

export interface FoundNote {
  path: string;
  title: string;
  icon?: string | null;
  /** Private, or not known to be public (a note that failed to index, or held by a crash). */
  private: boolean;
  /** A saved answer private only through what it was made from (docs/answer-privacy-plan.md, 7). */
  madeFrom?: boolean;
  /** Its file time, as indexed: its last edit. */
  mtime: number;
}

interface NoteRow {
  path: string;
  title: string;
  icon: string | null;
  note_id: string | null;
  private: number;
  answer: number | null;
  own: number;
  mtime: number;
}

/**
 * A saved answer whose own place and properties are public, private only through what it was made
 * from: its mark says so (docs/answer-privacy-plan.md, section 7).
 */
export const madeFrom = (r: { private: number; answer: number | null; own: number }) =>
  r.private !== 0 && r.answer !== null && r.own === PRIVACY_CODE.public;

export class NoteLookup {
  readonly #db: Database.Database;
  readonly #byPath = new Map<string, NoteRow | null>();
  readonly #unknown: Set<string>;
  readonly #one: Database.Statement;
  readonly #withId: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#one = db.prepare(
      "select path, title, icon, note_id, private, answer, own, mtime from notes where path = ?",
    );
    this.#withId = db.prepare(
      "select path, title, icon, note_id, private, answer, own, mtime from notes where note_id = ? limit 2",
    );
    this.#unknown = new Set(
      (
        db.prepare("select path from failed union select path from held").all() as {
          path: string;
        }[]
      ).map((r) => r.path),
    );
  }

  /** Read every one of these paths in one pass, so `find` answers them without a query each. */
  prefetch(paths: Iterable<string>): void {
    const todo = [...new Set(paths)].filter((p) => !this.#byPath.has(p));
    for (let i = 0; i < todo.length; i += 500) {
      const chunk = todo.slice(i, i + 500);
      const rows = this.#db
        .prepare(
          `select path, title, icon, note_id, private, answer, own, mtime from notes where path in (${chunk.map(() => "?").join(", ")})`,
        )
        .all(...chunk) as NoteRow[];
      for (const p of chunk) this.#byPath.set(p, null);
      for (const r of rows) this.#byPath.set(r.path, r);
    }
  }

  #at(path: string): NoteRow | null {
    if (!this.#byPath.has(path))
      this.#byPath.set(path, (this.#one.get(path) as NoteRow | undefined) ?? null);
    return this.#byPath.get(path) ?? null;
  }

  #found(r: NoteRow): FoundNote {
    return {
      path: r.path,
      title: r.title,
      ...(r.icon ? { icon: r.icon } : {}),
      private: r.private !== 0 || this.#unknown.has(r.path),
      ...(madeFrom(r) ? { madeFrom: true } : {}),
      mtime: r.mtime,
    };
  }

  /** The note an open of `path` (with the `id:` it had then) names now, of any privacy. */
  find(path: string, noteId?: string | null): FoundNote | null {
    const here = this.#at(path);
    if (here && !(noteId && here.note_id && here.note_id !== noteId)) return this.#found(here);
    if (!noteId) return null;
    // Only one note with that id: two (a copy made in Finder) name neither.
    const same = this.#withId.all(noteId) as NoteRow[];
    return same.length === 1 && same[0] ? this.#found(same[0]) : null;
  }
}
