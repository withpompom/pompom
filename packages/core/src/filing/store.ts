// Filing's own records, in the cache beside the journal (docs/night-filing-plan.md, section 10):
// what was suggested, and every pairing of a passage and a note with its state. They hold no words
// of any note: a passage is known by its daily note, its block id or its place and a hash, and a
// pairing kept in the day remembers its words only as hashes, enough to tell when they changed by
// more than a third. Losing them never files anything twice: every filed entry is an embed of a
// daily block, which the vault itself shows.
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

/** A pairing's state (section 10). Lapsed is not kept: the suggestion simply returns as new. */
export type PairState = "filing" | "filed" | "undoing" | "kept" | "removed" | "undone";

export interface Pair {
  /** The daily note, by path. */
  day: string;
  /** The passage: its block id, or its place and hash until it has one. */
  passage: string;
  /** The destination, by its `id` property where it has one, else its path. */
  dest: string;
  state: PairState;
  at: number;
  /** The change that filed it, for undo. */
  change?: number;
  /** For kept: the one-key reason. */
  reason?: string;
  /** The passage's words as hashes, one per word or Chinese character. */
  shape: number[];
  /** Whether this filing put the passage's block id there, so undo may take it out. */
  added?: boolean;
}

/** A suggestion as shown, so an answer is bound to what was seen (section 8). */
export interface Shown {
  /** This showing's own id: one card's answers never reach another's suggestions. */
  id: string;
  /** The run that showed it, and the suggestion's own id across runs. */
  run: string;
  key: string;
  day: string;
  /** The day's hash when it was read. */
  dayHash: string;
  pos: number;
  passageHash: string;
  blockId?: string;
  /** The id the anchor would get. */
  newId?: string;
  dest: string;
  /** The destination's durable identity when shown (`destKey`): another note put at its path is
   * not the note the user said yes to. Empty for a showing from before it was kept. */
  destId: string;
  /** The destination's hash, and its days section's, when read. */
  destHash: string;
  sectionHash: string;
  at: number;
  /** Offered beside the suggestion ("also", a tied choice, a note the user chose): never in File all. */
  option?: boolean;
  /**
   * Found by meaning alone, a Maybe (docs/filing-meaning-plan.md, section 2.8): never in File all
   * (Show all), whichever client answers, the terminal included.
   */
  byMeaning?: boolean;
  /**
   * A Maybe's evidence as shown: the note's line and the words quoted from it (section 2.7), kept
   * as a hash, never the words. An answer to an evidence line since changed lapses like any other.
   */
  evidence?: string;
}

/** A passage's identity: its block id once it has one (section 10). */
export const passageKey = (p: { blockId?: string; pos: number; hash: string }) =>
  p.blockId ? `^${p.blockId}` : `@${p.pos}:${p.hash}`;

/** The passage's words as small hashes: words, and each Chinese character on its own. */
export function shapeOf(text: string): number[] {
  const tokens: string[] = [];
  for (const m of text
    .normalize("NFC")
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}]+/gu))
    for (const part of m[0].split(/(?=[㐀-鿿豈-﫿])|(?<=[㐀-鿿豈-﫿])/u))
      if (part) tokens.push(part);
  return tokens.map((t) => createHash("sha256").update(t).digest().readUInt32BE(0));
}

/** Whether the words changed by more than a third, by word-level edit distance (section 10). */
export function changedByAThird(before: number[], after: number[]): boolean {
  const n = before.length;
  const m = after.length;
  if (n === 0) return m > 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const row = [i];
    for (let j = 1; j <= m; j++)
      row[j] = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + (before[i - 1] === after[j - 1] ? 0 : 1),
      );
    prev = row;
  }
  return (prev[m] as number) * 3 > Math.max(n, m);
}

export class FilingStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
    // Showings from before runs had ids of their own are let go: they only bind answers not yet
    // given, which come back as new.
    const shownColumns = db.prepare("pragma table_info(filing_shown)").all() as { name: string }[];
    if (shownColumns.length && !shownColumns.some((c) => c.name === "run"))
      db.exec("drop table filing_shown");
    db.exec(`
      create table if not exists filing_pairs (
        day text not null,
        passage text not null,
        dest text not null,
        state text not null,
        at integer not null,
        change_id integer,
        reason text,
        shape text not null,
        added integer not null default 0,
        primary key (day, passage, dest)
      ) without rowid;
      create index if not exists filing_pairs_change on filing_pairs(change_id);
      create table if not exists filing_shown (
        id text primary key,
        run text not null,
        key text not null,
        day text not null,
        day_hash text not null,
        pos integer not null,
        passage_hash text not null,
        block_id text,
        new_id text,
        dest text not null,
        dest_hash text not null,
        section_hash text not null,
        at integer not null,
        option integer not null default 0,
        dest_id text not null default ''
      ) without rowid;
    `);
    // A cache from before options were shown keeps its showings: none of them was one. One from
    // before the note's identity was kept has none, so its answers lapse rather than bind blind.
    const columns = (db.prepare("pragma table_info(filing_shown)").all() as { name: string }[]).map(
      (c) => c.name,
    );
    if (!columns.includes("option"))
      db.exec("alter table filing_shown add column option integer not null default 0");
    if (!columns.includes("dest_id"))
      db.exec("alter table filing_shown add column dest_id text not null default ''");
    if (!columns.includes("by_meaning"))
      db.exec("alter table filing_shown add column by_meaning integer not null default 0");
    if (!columns.includes("evidence")) db.exec("alter table filing_shown add column evidence text");
    // Filing by meaning's kept answers (docs/filing-meaning-plan.md, section 2.7): a passage's
    // candidates by a key of everything that decides them (its words, the notes left out, the model
    // and the meaning index's revision), so a change to any is a new key and the answer is worked
    // out again. Paths and scores only, never words.
    db.exec(`create table if not exists filing_meaning (
      key text primary key, found text not null, at integer not null) without rowid`);
  }

  pairsOf(day: string): Pair[] {
    return (
      this.#db.prepare("select * from filing_pairs where day = ?").all(day) as Array<{
        day: string;
        passage: string;
        dest: string;
        state: PairState;
        at: number;
        change_id: number | null;
        reason: string | null;
        shape: string;
        added: number;
      }>
    ).map((r) => ({
      day: r.day,
      passage: r.passage,
      dest: r.dest,
      state: r.state,
      at: r.at,
      ...(r.change_id === null ? {} : { change: r.change_id }),
      ...(r.reason === null ? {} : { reason: r.reason }),
      shape: JSON.parse(r.shape) as number[],
      added: r.added === 1,
    }));
  }

  pairsOfChange(change: number): Pair[] {
    const days = this.#db
      .prepare("select distinct day from filing_pairs where change_id = ?")
      .all(change) as { day: string }[];
    return days.flatMap((d) => this.pairsOf(d.day).filter((p) => p.change === change));
  }

  setPair(p: Pair): void {
    this.#db
      .prepare(
        "insert or replace into filing_pairs(day, passage, dest, state, at, change_id, reason, shape, added) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        p.day,
        p.passage,
        p.dest,
        p.state,
        p.at,
        p.change ?? null,
        p.reason ?? null,
        JSON.stringify(p.shape),
        p.added ? 1 : 0,
      );
  }

  /**
   * Keep a passage in its day, unless it stands echoed in `dest`: looked at and written under one
   * write lock, so an echo another process finishes meanwhile is never written over.
   */
  keep(p: Omit<Pair, "state">, dest: string): boolean {
    return this.#db
      .transaction(() => {
        const echoed = this.pairsOf(p.day).some(
          (o) =>
            o.passage === p.passage &&
            o.dest === dest &&
            (o.state === "filed" || o.state === "filing" || o.state === "undoing"),
        );
        if (!echoed) this.setPair({ ...p, state: "kept" });
        return !echoed;
      })
      .immediate();
  }

  /** Filings made since `at` and not undone, newest first, for undo within the 7 days. */
  filings(at: number): Array<{
    change: number;
    at: number;
    days: string[];
    dests: string[];
    /** Each passage the change showed, once however many notes it went into. */
    passages: Array<{ day: string; passage: string }>;
  }> {
    const rows = this.#db
      .prepare(
        "select change_id, at, day, passage, dest from filing_pairs where state = 'filed' and change_id is not null and at >= ? order by change_id desc",
      )
      .all(at) as Array<{
      change_id: number;
      at: number;
      day: string;
      passage: string;
      dest: string;
    }>;
    const out = new Map<
      number,
      {
        change: number;
        at: number;
        days: string[];
        dests: string[];
        passages: Array<{ day: string; passage: string }>;
      }
    >();
    for (const r of rows) {
      const f = out.get(r.change_id) ?? {
        change: r.change_id,
        at: r.at,
        days: [],
        dests: [],
        passages: [],
      };
      f.at = Math.max(f.at, r.at);
      if (!f.days.includes(r.day)) f.days.push(r.day);
      if (!f.dests.includes(r.dest)) f.dests.push(r.dest);
      if (!f.passages.some((x) => x.day === r.day && x.passage === r.passage))
        f.passages.push({ day: r.day, passage: r.passage });
      out.set(r.change_id, f);
    }
    return [...out.values()];
  }

  /** Take back a pairing recorded for a change that did not happen. */
  dropPair(day: string, passage: string, dest: string, state: PairState): void {
    this.#db
      .prepare("delete from filing_pairs where day = ? and passage = ? and dest = ? and state = ?")
      .run(day, passage, dest, state);
  }

  /** Pairings recorded as being filed, whose change has not been settled here yet. */
  unsettled(): Pair[] {
    const days = this.#db
      .prepare("select distinct day from filing_pairs where state in ('filing', 'undoing')")
      .all() as { day: string }[];
    return days.flatMap((d) =>
      this.pairsOf(d.day).filter((p) => p.state === "filing" || p.state === "undoing"),
    );
  }

  /** Suggestions shown for a note keep their binding when only filing changed its section. */
  rebindSection(dest: string, before: string, after: string): void {
    this.#db
      .prepare("update filing_shown set section_hash = ? where dest = ? and section_hash = ?")
      .run(after, dest, before);
  }

  /** A passage given its block id: its pairings follow it from its place-and-hash name. */
  rename(day: string, from: string, to: string): void {
    if (from === to) return;
    this.#db
      .prepare("update or replace filing_pairs set passage = ? where day = ? and passage = ?")
      .run(to, day, from);
  }

  /** Remember what was shown, replacing anything shown before for the same passage and note. */
  show(s: Shown[]): void {
    const put = this.#db.prepare(
      "insert or replace into filing_shown(id, run, key, day, day_hash, pos, passage_hash, block_id, new_id, dest, dest_hash, section_hash, at, option, dest_id, by_meaning, evidence) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.#db.transaction(() => {
      for (const x of s)
        put.run(
          x.id,
          x.run,
          x.key,
          x.day,
          x.dayHash,
          x.pos,
          x.passageHash,
          x.blockId ?? null,
          x.newId ?? null,
          x.dest,
          x.destHash,
          x.sectionHash,
          x.at,
          x.option ? 1 : 0,
          x.destId,
          x.byMeaning ? 1 : 0,
          x.evidence ?? null,
        );
    })();
  }

  shown(id: string): Shown | undefined {
    const r = this.#db.prepare("select * from filing_shown where id = ?").get(id) as
      | {
          id: string;
          run: string;
          key: string;
          day: string;
          day_hash: string;
          pos: number;
          passage_hash: string;
          block_id: string | null;
          new_id: string | null;
          dest: string;
          dest_hash: string;
          section_hash: string;
          at: number;
          option: number;
          dest_id: string;
          by_meaning: number;
          evidence: string | null;
        }
      | undefined;
    if (!r) return undefined;
    return {
      id: r.id,
      run: r.run,
      key: r.key,
      day: r.day,
      dayHash: r.day_hash,
      pos: r.pos,
      passageHash: r.passage_hash,
      ...(r.block_id === null ? {} : { blockId: r.block_id }),
      ...(r.new_id === null ? {} : { newId: r.new_id }),
      dest: r.dest,
      destId: r.dest_id,
      destHash: r.dest_hash,
      sectionHash: r.section_hash,
      at: r.at,
      ...(r.option ? { option: true } : {}),
      ...(r.by_meaning ? { byMeaning: true } : {}),
      ...(r.evidence === null ? {} : { evidence: r.evidence }),
    };
  }

  /** A kept answer of meaning's, by its key; undefined when there is none. */
  meaningAnswer(
    key: string,
  ): { path: string; score: number; line?: number; noteHash?: string }[] | undefined {
    const r = this.#db.prepare("select found from filing_meaning where key = ?").get(key) as
      | { found: string }
      | undefined;
    return r
      ? (JSON.parse(r.found) as { path: string; score: number; line?: number; noteHash?: string }[])
      : undefined;
  }

  /** A kept answer let go, to be worked out again. */
  forgetMeaningAnswer(key: string): void {
    this.#db.prepare("delete from filing_meaning where key = ?").run(key);
  }

  /** A kept answer still in use: kept another 7 days from now. */
  touchMeaningAnswer(key: string, at: number): void {
    this.#db.prepare("update filing_meaning set at = ? where key = ? and at < ?").run(at, key, at);
  }

  keepMeaningAnswer(
    key: string,
    found: { path: string; score: number; line?: number; noteHash?: string }[],
    at: number,
  ): void {
    this.#db.prepare("insert or replace into filing_meaning (key, found, at) values (?, ?, ?)").run(
      key,
      JSON.stringify(
        found.map((f) => ({
          path: f.path,
          score: f.score,
          ...(f.line !== undefined ? { line: f.line } : {}),
          ...(f.noteHash !== undefined ? { noteHash: f.noteHash } : {}),
        })),
      ),
      at,
    );
  }

  /** Answers kept before this time go: a key no longer asked for is never asked again. */
  forgetMeaningBefore(at: number): void {
    this.#db.prepare("delete from filing_meaning where at < ?").run(at);
  }

  /** Every suggestion one run showed, still unanswered: File all's, so no options and no Maybes. */
  allShown(run: string): Shown[] {
    const ids = this.#db
      .prepare(
        "select id from filing_shown where run = ? and option = 0 and by_meaning = 0 order by at, id",
      )
      .all(run) as {
      id: string;
    }[];
    return ids.map((r) => this.shown(r.id)).filter((s): s is Shown => s !== undefined);
  }

  /** Everything one run showed, options too, still unanswered. */
  shownOf(run: string): Shown[] {
    const ids = this.#db
      .prepare("select id from filing_shown where run = ? order by at, id")
      .all(run) as { id: string }[];
    return ids.map((r) => this.shown(r.id)).filter((s): s is Shown => s !== undefined);
  }

  /** The latest run's id, for a terminal that names none. */
  lastRun(): string | undefined {
    return (
      this.#db.prepare("select run from filing_shown order by at desc, id desc limit 1").get() as
        | { run: string }
        | undefined
    )?.run;
  }

  /** Showings older than a day are let go: an answer to one comes back as new. */
  forgetBefore(at: number): void {
    this.#db.prepare("delete from filing_shown where at < ?").run(at);
  }

  forget(ids: string[]): void {
    const del = this.#db.prepare("delete from filing_shown where id = ?");
    this.#db.transaction(() => {
      for (const id of ids) del.run(id);
    })();
  }
}
