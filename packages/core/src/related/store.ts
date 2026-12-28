// The vectors related notes reads (docs/related-notes-plan.md, section 3): a file of its own in the
// cache, `vectors.db`, beside the index, so the index's schema changing never throws away hours of
// reading. Passage vectors are keyed by the hash of their text and the reader's version (model,
// runner, pooling, prefix), so an unchanged passage is never read twice and a renamed note costs
// nothing. Notes are rows by path within a generation: a new reader's version reads the vault again
// beside the old generation, which keeps answering until the new one is complete.
import { join } from "node:path";
import Database from "better-sqlite3";
import { DamagedDatabase, isDamage } from "../platform/damaged-database.ts";
import { privateDatabase } from "../platform/private.ts";
import { DIM, quantise, unquantise } from "./maths.ts";
import { SCRIPTS, type Script } from "./passages.ts";

/** This file's own layout; a change starts it again empty (it is a cache). */
const SCHEMA = "1";

export interface NoteRow {
  path: string;
  /** Hash of the text the note was read from. */
  textHash: string;
  /** Each passage's hash, first line, length and first words (the reason a note is listed). */
  passages: { hash: string; line: number; tokens: number; preview: string; script: Script }[];
  /** The note's script, by most of its tokens. */
  script: Script;
  /** The note's vector, not centred, in 8 bits with its scale. */
  q: Int8Array;
  scale: number;
}

/** What centring and the threshold need, worked out together and swapped in together. */
export interface Stats {
  version: number;
  /**
   * The vault's average note vector, one for each script: a multilingual model puts every Chinese
   * text a little closer to every other, and taking each script's own average away removes that.
   */
  mu: Float32Array[];
  /** The average passage vector of each script, for centring passages in the rescoring. */
  muPassage: Float32Array[];
  /** The rescoring's scores over random pairs of notes. */
  mean: number;
  sd: number;
  /** How many notes were read when these were worked out. */
  notes: number;
  /**
   * What the scores depend on beyond the vectors (the length penalty and the rescoring's version),
   * in the generations made from pieces: when it changes they are worked out again, reading nothing
   * (docs/search-by-meaning-plan.md, step 9, part 3).
   */
  recipe?: string;
}

const toBlob = (a: Float32Array | Int8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const toF32 = (b: Buffer) =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const toI8 = (b: Buffer) =>
  new Int8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export class VectorStore {
  readonly db: Database.Database;
  /** The bench's full-precision twins only: passages kept in 32 bits at any length. */
  readonly #keep32: boolean;

  constructor(cacheDir: string, o: { readonly?: boolean; keep32?: boolean } = {}) {
    this.#keep32 = o.keep32 ?? false;
    const file = join(cacheDir, "vectors.db");
    this.db = o.readonly
      ? new Database(file, { readonly: true, fileMustExist: true })
      : new Database(privateDatabase(file));
    // A damaged file (not a database, or cut short) is said in plain words naming it, and its
    // handle closed, rather than "Something went wrong" (v0.1.0).
    try {
      this.db.pragma("busy_timeout = 5000");
      if (o.readonly) {
        // A file of the first layout, not yet upgraded by a writer: read as it is (Claude review).
        this.#hasDim = this.#has("gens", "dim");
        this.#hasScale = this.#has("passages", "scale");
        return;
      }
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = NORMAL");
      this.#ensure();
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

  #hasDim = true;
  #hasScale = true;
  #passageGet: Database.Statement | undefined;

  #has(table: string, column: string): boolean {
    return (this.db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some(
      (c) => c.name === column,
    );
  }

  close() {
    this.db.close();
  }

  /** False once closed: work that comes back later (stats worked out in steps) then lets go. */
  get open(): boolean {
    return this.db.open;
  }

  #ensure() {
    this.db.exec("create table if not exists meta (key text primary key, value text not null)");
    const v = this.db.prepare("select value from meta where key = 'schema'").get() as
      | { value: string }
      | undefined;
    if (v?.value === SCHEMA) {
      this.#upgrade();
      return;
    }
    this.db.transaction(() => {
      for (const t of ["passages", "notes", "gens"]) this.db.exec(`drop table if exists ${t}`);
      this.db.exec(`
        create table passages (reader text not null, hash text not null, vec blob not null,
          primary key (reader, hash)) without rowid;
        create table gens (gen integer primary key, reader text not null,
          complete integer not null default 0, stats text, mu blob, mu_passage blob);
        create table notes (gen integer not null, path text not null, text_hash text not null,
          passages text not null, q blob not null, scale real not null,
          primary key (gen, path)) without rowid;
      `);
      this.db.prepare("insert or replace into meta (key, value) values ('schema', ?)").run(SCHEMA);
      this.#upgrade();
    })();
  }

  /**
   * Columns added since the first layout, by `alter table`, so e5-small's vectors are kept through
   * the update and nobody's vault is read again (docs/search-by-meaning-plan.md, step 9, part 2):
   * each generation's vector length, and a passage's scale when it is kept in 8 bits.
   */
  #upgrade() {
    const has = (table: string, column: string) => this.#has(table, column);
    if (!has("gens", "dim"))
      this.db.exec(`alter table gens add column dim integer not null default ${DIM}`);
    if (!has("passages", "scale")) this.db.exec("alter table passages add column scale real");
  }

  /** Numbers per vector in this reader's generations: e5-small's 384 unless recorded. */
  dimOf(reader: string): number {
    if (!this.#hasDim) return DIM;
    const r = this.db
      .prepare("select dim from gens where reader = ? order by gen desc limit 1")
      .get(reader) as { dim: number } | undefined;
    return r?.dim ?? DIM;
  }

  /** Every reader with a generation here. */
  readers(): string[] {
    return (this.db.prepare("select distinct reader from gens").all() as { reader: string }[]).map(
      (r) => r.reader,
    );
  }

  /** The reader of a generation, or undefined. */
  readerOf(gen: number): string | undefined {
    return (
      this.db.prepare("select reader from gens where gen = ?").get(gen) as
        | { reader: string }
        | undefined
    )?.reader;
  }

  /**
   * Every generation of these readers, with their notes and passages, gone: going back from
   * bge-m3 when the meaning file is removed (part 7).
   */
  dropReaders(readers: string[]) {
    this.db.transaction(() => {
      for (const r of readers) {
        this.db
          .prepare("delete from notes where gen in (select gen from gens where reader = ?)")
          .run(r);
        this.db.prepare("delete from gens where reader = ?").run(r);
        this.db.prepare("delete from passages where reader = ?").run(r);
      }
    })();
  }

  /** The generation in use: the newest complete one. */
  activeGen(): { gen: number; reader: string } | undefined {
    return this.db
      .prepare("select gen, reader from gens where complete = 1 order by gen desc limit 1")
      .get() as { gen: number; reader: string } | undefined;
  }

  /** The generation being read, for this reader: the newest, complete or not. */
  readingGen(reader: string, dim = DIM): number {
    const row = this.db
      .prepare("select gen from gens where reader = ? order by gen desc limit 1")
      .get(reader) as { gen: number } | undefined;
    if (row) return row.gen;
    return Number(
      this.db.prepare("insert into gens (reader, dim) values (?, ?)").run(reader, dim)
        .lastInsertRowid,
    );
  }

  /** A generation read whole becomes the one in use, and older ones go. */
  complete(gen: number, o: { otherReaders?: boolean } = {}) {
    this.db.transaction(() => {
      this.db.prepare("update gens set complete = 1 where gen = ?").run(gen);
      this.db.prepare("delete from gens where gen < ?").run(gen);
      // Related moving to search's pieces: every generation of another reader goes, whatever its
      // number, so an e5-small generation begun after the pieces' never wins or deletes them
      // (docs/search-by-meaning-plan.md, step 9, part 5; Claude review).
      if (o.otherReaders)
        this.db
          .prepare("delete from gens where reader <> (select reader from gens where gen = ?)")
          .run(gen);
      // Rows of generations gone, a paused reader's included.
      this.db.exec("delete from notes where gen not in (select gen from gens)");
    })();
  }

  isComplete(gen: number): boolean {
    const r = this.db.prepare("select complete from gens where gen = ?").get(gen) as
      | { complete: number }
      | undefined;
    return r?.complete === 1;
  }

  /** The vectors of these passages this reader has already read. */
  passages(reader: string, hashes: string[]): Map<string, Float32Array> {
    const out = new Map<string, Float32Array>();
    // Prepared once a store: a request rescores up to 80 candidates, each asking here.
    this.#passageGet ??= this.db.prepare(
      this.#hasScale
        ? "select vec, scale from passages where reader = ? and hash = ?"
        : "select vec, null as scale from passages where reader = ? and hash = ?",
    );
    const get = this.#passageGet;
    for (const h of hashes) {
      const r = get.get(reader, h) as { vec: Buffer; scale: number | null } | undefined;
      if (r) out.set(h, r.scale === null ? toF32(r.vec) : unquantise(toI8(r.vec), r.scale));
    }
    return out;
  }

  /**
   * Passage vectors read by this reader. A generation longer than e5-small's keeps them in 8 bits
   * with their scale, as search keeps its pieces, so `vectors.db` does not grow 2.7 times (part 2).
   */
  putPassages(reader: string, vecs: Array<{ hash: string; vec: Float32Array }>) {
    const dim = this.dimOf(reader);
    const put = this.db.prepare(
      "insert or replace into passages (reader, hash, vec, scale) values (?, ?, ?, ?)",
    );
    this.db.transaction(() => {
      for (const p of vecs) {
        if (p.vec.length !== dim) throw new Error("A passage's vector is the wrong length");
        if (dim > DIM && !this.#keep32) {
          const { q, scale } = quantise(p.vec);
          put.run(reader, p.hash, toBlob(q), scale);
        } else put.run(reader, p.hash, toBlob(p.vec), null);
      }
    })();
  }

  /**
   * These notes' 8-bit vectors, by a narrow query on the key: the finder's shortlist rescored from
   * the rows on disk (part 4), so the 8-bit table is never held in memory at 1024 numbers.
   */
  vectorsOf(gen: number, paths: string[]): Map<string, { q: Int8Array; scale: number }> {
    const rows = this.db
      .prepare(
        "select path, q, scale from notes where gen = ? and path in (select value from json_each(?))",
      )
      .all(gen, JSON.stringify(paths)) as { path: string; q: Buffer; scale: number }[];
    return new Map(rows.map((r) => [r.path, { q: toI8(r.q), scale: r.scale }]));
  }

  putNote(gen: number, n: Omit<NoteRow, "script">) {
    this.db
      .prepare(
        "insert or replace into notes (gen, path, text_hash, passages, q, scale) values (?, ?, ?, ?, ?, ?)",
      )
      .run(gen, n.path, n.textHash, JSON.stringify(n.passages), toBlob(n.q), n.scale);
  }

  deleteNote(gen: number, path: string) {
    this.db.prepare("delete from notes where gen = ? and path = ?").run(gen, path);
  }

  note(gen: number, path: string): NoteRow | undefined {
    const r = this.db.prepare("select * from notes where gen = ? and path = ?").get(gen, path) as
      | { path: string; text_hash: string; passages: string; q: Buffer; scale: number }
      | undefined;
    return r && rowOf(r);
  }

  /** Every note of a generation, a few at a time. */
  *notes(gen: number): Generator<NoteRow> {
    const rows = this.db.prepare("select * from notes where gen = ?").iterate(gen) as Iterable<{
      path: string;
      text_hash: string;
      passages: string;
      q: Buffer;
      scale: number;
    }>;
    for (const r of rows) yield rowOf(r);
  }

  /**
   * A page of a generation's notes, by path after `after`: read in pages, the connection is free
   * between them for the writer (an open iterator would hold it).
   */
  notesPage(gen: number, after: string, limit: number): NoteRow[] {
    const rows = this.db
      .prepare("select * from notes where gen = ? and path > ? order by path limit ?")
      .all(gen, after, limit) as {
      path: string;
      text_hash: string;
      passages: string;
      q: Buffer;
      scale: number;
    }[];
    return rows.map(rowOf);
  }

  /** The hash of the text a note's row was made from, read without its passages. */
  textHashOf(gen: number, path: string): string | undefined {
    return (
      this.db.prepare("select text_hash from notes where gen = ? and path = ?").get(gen, path) as
        | { text_hash: string }
        | undefined
    )?.text_hash;
  }

  /** Each note's path and the hash of the text it was read from, for the check at start. */
  readFrom(gen: number): Map<string, string> {
    const rows = this.db.prepare("select path, text_hash from notes where gen = ?").all(gen) as {
      path: string;
      text_hash: string;
    }[];
    return new Map(rows.map((r) => [r.path, r.text_hash]));
  }

  count(gen: number): number {
    return (
      this.db.prepare("select count(*) as n from notes where gen = ?").get(gen) as { n: number }
    ).n;
  }

  setStats(gen: number, s: Stats) {
    this.db.prepare("update gens set stats = ?, mu = ?, mu_passage = ? where gen = ?").run(
      JSON.stringify({
        version: s.version,
        mean: s.mean,
        sd: s.sd,
        notes: s.notes,
        ...(s.recipe ? { recipe: s.recipe } : {}),
      }),
      toBlob(joined(s.mu)),
      toBlob(joined(s.muPassage)),
      gen,
    );
  }

  stats(gen: number): Stats | undefined {
    const r = this.db.prepare("select stats, mu, mu_passage from gens where gen = ?").get(gen) as
      | { stats: string | null; mu: Buffer | null; mu_passage: Buffer | null }
      | undefined;
    if (!r?.stats || !r.mu || !r.mu_passage) return undefined;
    const s = JSON.parse(r.stats) as Omit<Stats, "mu" | "muPassage">;
    return { ...s, mu: split(toF32(r.mu)), muPassage: split(toF32(r.mu_passage)) };
  }

  /** Passage vectors no note of any generation lists any more: at idle, never right after a change. */
  sweep(): number {
    const listed = new Set<string>();
    for (const r of this.db.prepare("select passages from notes").iterate() as Iterable<{
      passages: string;
    }>)
      for (const p of JSON.parse(r.passages) as { hash: string }[]) listed.add(p.hash);
    const readers = new Set(
      (this.db.prepare("select reader from gens").all() as { reader: string }[]).map(
        (r) => r.reader,
      ),
    );
    const del = this.db.prepare("delete from passages where reader = ? and hash = ?");
    let gone = 0;
    this.db.transaction(() => {
      for (const r of this.db.prepare("select reader, hash from passages").all() as {
        reader: string;
        hash: string;
      }[])
        if (!readers.has(r.reader) || !listed.has(r.hash))
          gone += del.run(r.reader, r.hash).changes;
    })();
    return gone;
  }
}

/** A note's script: the one most of its tokens are in. */
export function scriptOfRow(passages: { tokens: number; script: Script }[]): Script {
  let zh = 0;
  let all = 0;
  for (const p of passages) {
    all += p.tokens;
    if (p.script === 1) zh += p.tokens;
  }
  return all > 0 && zh * 2 > all ? 1 : 0;
}

const joined = (vs: Float32Array[]) => {
  const dim = vs[0]?.length ?? DIM;
  const out = new Float32Array(dim * SCRIPTS);
  vs.forEach((v, i) => {
    out.set(v, i * dim);
  });
  return out;
};
const split = (v: Float32Array) => {
  const dim = v.length / SCRIPTS;
  return Array.from({ length: SCRIPTS }, (_, i) => v.slice(i * dim, (i + 1) * dim));
};

function rowOf(r: {
  path: string;
  text_hash: string;
  passages: string;
  q: Buffer;
  scale: number;
}): NoteRow {
  return {
    path: r.path,
    textHash: r.text_hash,
    passages: JSON.parse(r.passages),
    script: scriptOfRow(JSON.parse(r.passages)),
    q: toI8(r.q),
    scale: r.scale,
  };
}
