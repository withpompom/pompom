// What completion learns from you, and how often it helps (docs/completion-plan.md, sections 5
// and 6): each ghost the editor showed and what became of it, and the ghosts turned down. Kept in
// Pompom's records in the cache for 30 days, on this computer only, never sent (rule 7); and the
// phrases Tab wrote, so for 30 days they are no evidence for themselves (section 2). Only kinds,
// counts and keys hashed with a salt of these records' own, notes' paths too, so no words of any
// note, nor which notes, can be read back from them.

import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";

export type CompletionKind =
  | "word"
  | "name"
  | "abbreviation"
  | "sequence"
  | "phrase"
  | "date"
  | "pinyin";
/**
 * What became of a ghost: taken by Tab, turned down by Escape, typed all through by hand (you were
 * faster), typed past with other letters, or left (the caret moved, the focus went, an input
 * method began).
 */
export type CompletionOutcome = "taken" | "declined" | "typed" | "past" | "left";

export interface CompletionEvent {
  /** The editor's own id for it, so a batch sent twice counts once. */
  id: string;
  kind: CompletionKind;
  outcome: CompletionOutcome;
  /** Letters Tab wrote, for a ghost taken. */
  letters: number;
  /** The answer's key (`spell complete` gives it), for a ghost turned down. */
  key?: string | undefined;
  /**
   * For a phrase taken: its note and the phrase's own counts, as salted hashes (`spell complete`
   * gives them), so for 30 days the words Tab wrote are not counted as your phrase (section 2).
   */
  taken?: { note: string; keys: string[] } | undefined;
}

export interface CompletionCounts {
  shown: number;
  taken: number;
  declined: number;
  typed: number;
  past: number;
  left: number;
  letters: number;
}

/** A note's path as the records keep it for a phrase taken there: hashed with the salt. */
export function takenNote(salt: string, path: string): string {
  return createHash("sha256").update(`${salt}\0${path}`).digest("hex");
}

/** One of a taken phrase's counts (`context` then `\u0001` then the word), in its note, hashed. */
export function takenKey(salt: string, path: string, key: string): string {
  return createHash("sha256").update(`${salt}\0${path}\0${key}`).digest("hex");
}

/** How long events and turn-downs are kept, and a ghost turned down twice is not offered again. */
export const LEARN_DAYS = 30;
const DAY = 86_400_000;

export class CompletionRecords {
  private readonly db: Database.Database;
  private readonly isDeclined: Database.Statement;
  private readonly takenIn: Database.Statement;
  private readonly anyTaken: Database.Statement;
  /** Mixed into every key, so a key cannot be guessed from likely words. */
  readonly salt: string;
  constructor(db: Database.Database) {
    this.db = db;
    db.exec(`
      create table if not exists meta (key text primary key, value text not null);
      create table if not exists completion_events (
        id text primary key,
        at integer not null,
        kind text not null,
        outcome text not null,
        letters integer not null
      ) without rowid;
      create index if not exists completion_events_at on completion_events(at);
      create table if not exists completion_declines (
        key text primary key,
        times integer not null,
        last integer not null
      ) without rowid;
      create table if not exists completion_taken (
        id text primary key,
        at integer not null,
        note text not null,
        keys text not null
      ) without rowid;
      create index if not exists completion_taken_note on completion_taken(note);
    `);
    db.prepare("insert or ignore into meta(key, value) values ('completion_salt', ?)").run(
      randomBytes(16).toString("hex"),
    );
    this.salt = (
      db.prepare("select value from meta where key = 'completion_salt'").get() as { value: string }
    ).value;
    this.isDeclined = db.prepare("select times, last from completion_declines where key = ?");
    this.takenIn = db.prepare("select keys from completion_taken where note = ? and at >= ?");
    this.anyTaken = db.prepare("select 1 from completion_taken limit 1");
    // Kept 30 days whether or not anything is reported again: let older ones go on opening.
    this.prune(Date.now());
  }

  /**
   * Keep what the editor reports. An event already kept (the same id) changes nothing; a turn-down
   * counts against its answer's key, twice within 30 days and it is not offered for 30 days more.
   */
  record(events: readonly CompletionEvent[], now: number): number {
    return this.db.transaction(() => {
      const put = this.db.prepare(
        "insert or ignore into completion_events(id, at, kind, outcome, letters) values (?, ?, ?, ?, ?)",
      );
      const decline = this.db.prepare(
        `insert into completion_declines(key, times, last) values (?, 1, ?)
         on conflict(key) do update set
           times = case when completion_declines.last >= ? then completion_declines.times + 1 else 1 end,
           last = excluded.last`,
      );
      const take = this.db.prepare(
        "insert or ignore into completion_taken(id, at, note, keys) values (?, ?, ?, ?)",
      );
      let n = 0;
      for (const e of events) {
        if (
          put.run(e.id, now, e.kind, e.outcome, e.outcome === "taken" ? e.letters : 0).changes === 0
        )
          continue;
        n++;
        if (e.outcome === "declined" && e.key) decline.run(e.key, now, now - LEARN_DAYS * DAY);
        if (e.outcome === "taken" && e.kind === "phrase" && e.taken?.keys.length)
          take.run(e.id, now, e.taken.note, e.taken.keys.join(" "));
      }
      this.prune(now);
      return n;
    })();
  }

  /** Whether an answer was turned down twice and is not offered now. */
  declined(key: string, now: number): boolean {
    const row = this.isDeclined.get(key) as { times: number; last: number } | undefined;
    return !!row && row.times >= 2 && row.last >= now - LEARN_DAYS * DAY;
  }

  /**
   * The phrases taken in the last 30 days in the notes given (by their salted hashes): for each
   * note, each of the phrase's counts with how many times Tab wrote it. Nothing read when none was
   * ever taken.
   */
  taken(notes: Iterable<string>, now: number): Map<string, Map<string, number>> {
    const out = new Map<string, Map<string, number>>();
    if (!this.anyTaken.get()) return out;
    const since = now - LEARN_DAYS * DAY;
    for (const note of notes) {
      if (out.has(note)) continue;
      const rows = this.takenIn.all(note, since) as { keys: string }[];
      if (!rows.length) continue;
      const keys = new Map<string, number>();
      for (const r of rows) for (const k of r.keys.split(" ")) keys.set(k, (keys.get(k) ?? 0) + 1);
      out.set(note, keys);
    }
    return out;
  }

  /** Counts by kind over the last `days` days. */
  stats(days: number, now: number): Record<CompletionKind, CompletionCounts> {
    const empty = (): CompletionCounts => ({
      shown: 0,
      taken: 0,
      declined: 0,
      typed: 0,
      past: 0,
      left: 0,
      letters: 0,
    });
    this.prune(now);
    const out = {
      word: empty(),
      name: empty(),
      abbreviation: empty(),
      sequence: empty(),
      phrase: empty(),
      date: empty(),
      pinyin: empty(),
    };
    const rows = this.db
      .prepare(
        "select kind, outcome, count(*) as n, sum(letters) as letters from completion_events where at >= ? group by kind, outcome",
      )
      .all(now - days * DAY) as { kind: string; outcome: string; n: number; letters: number }[];
    for (const r of rows) {
      const c = out[r.kind as CompletionKind];
      if (!c || !(r.outcome in c)) continue;
      c[r.outcome as CompletionOutcome] += r.n;
      c.shown += r.n;
      c.letters += r.letters;
    }
    return out;
  }

  /** Forget all of it: the events, the turn-downs and the phrases taken. */
  forget(): number {
    return this.db.transaction(() => {
      const a = this.db.prepare("delete from completion_events").run().changes;
      const b = this.db.prepare("delete from completion_declines").run().changes;
      const c = this.db.prepare("delete from completion_taken").run().changes;
      return a + b + c;
    })();
  }

  private prune(now: number): void {
    const before = now - LEARN_DAYS * DAY;
    this.db.prepare("delete from completion_events where at < ?").run(before);
    this.db.prepare("delete from completion_declines where last < ?").run(before);
    this.db.prepare("delete from completion_taken where at < ?").run(before);
  }
}
