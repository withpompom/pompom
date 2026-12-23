// The pieces search by meaning reads (docs/search-by-meaning-plan.md, section 8): a file of its own
// in the cache, `meaning.db`, beside Related's `vectors.db`, so neither store's tables, generations or
// writer's lock touch the other's. A piece's vector is kept once per model by the hash of its text,
// in 8 bits with its scale, so an unchanged piece is never read again, whatever note it moves to,
// and a rename reads nothing. Notes and their pieces' places are rows by path within a generation;
// a generation is bound to the whole model record (`recordId`), and a new model's generation reads
// beside the old one, which keeps answering until the new one is complete (section 6). It is a
// cache (rule 1): deleting it loses nothing that cannot be read again.
import { join } from "node:path";
import Database from "better-sqlite3";
import { privateDatabase } from "../platform/private.ts";
import type { PassageFacts, Piece } from "./pieces.ts";

/** This file's own layout; a change starts it again empty (it is a cache). */
const SCHEMA = "1";

/** One byte a number: each number divided by the vector's largest, times 127. */
export function quantise(v: Float32Array): { q: Int8Array; scale: number } {
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  const scale = max > 0 ? max / 127 : 1;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.round((v[i] as number) / scale);
  return { q, scale };
}

/** Where a piece sits in its note, as cut: refreshed on any edit without running the model. */
export interface Place {
  hash: string;
  line: number;
  words: string;
}

const toBlob = (a: Int8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const toI8 = (b: Buffer) =>
  new Int8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export class MeaningStore {
  readonly db: Database.Database;

  constructor(cacheDir: string, o: { readonly?: boolean } = {}) {
    const file = join(cacheDir, "meaning.db");
    this.db = o.readonly
      ? new Database(file, { readonly: true, fileMustExist: true })
      : new Database(privateDatabase(file));
    this.db.pragma("busy_timeout = 5000");
    if (o.readonly) return;
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.#ensure();
  }

  close() {
    this.db.close();
  }

  #ensure() {
    // Checked and made in one immediate transaction: the model's worker and the finder's open the
    // file at the same start, and a check outside it could let one drop what the other just made.
    this.db
      .transaction(() => {
        this.db.exec("create table if not exists meta (key text primary key, value text not null)");
        const v = this.db.prepare("select value from meta where key = 'schema'").get() as
          | { value: string }
          | undefined;
        if (v?.value === SCHEMA) {
          this.#upgrade();
          return;
        }
        for (const t of ["vecs", "pieces", "notes", "gens"])
          this.db.exec(`drop table if exists ${t}`);
        this.db.exec(`
        create table gens (gen integer primary key, model text not null,
          complete integer not null default 0);
        create table vecs (model text not null, hash text not null, q blob not null,
          scale real not null, primary key (model, hash)) without rowid;
        create table notes (gen integer not null, path text not null, text_hash text not null,
          primary key (gen, path)) without rowid;
        create table pieces (gen integer not null, path text not null, idx integer not null,
          hash text not null, line integer not null, words text not null,
          primary key (gen, path, idx)) without rowid;
      `);
        this.db
          .prepare("insert or replace into meta (key, value) values ('schema', ?)")
          .run(SCHEMA);
        this.#upgrade();
      })
      .immediate();
  }

  /**
   * Columns added since the layout's first version, by `alter table`, so the hours of reading
   * already done are kept (step 9, part 1): each piece's passage and tokens, and each note's passage
   * facts, for Related notes' vectors made from pieces. Rows from before have none: the reader cuts
   * their notes again, which reads nothing through the model.
   */
  #upgrade() {
    const has = (table: string, column: string) =>
      (this.db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some(
        (c) => c.name === column,
      );
    if (!has("pieces", "passage")) this.db.exec("alter table pieces add column passage integer");
    if (!has("pieces", "tokens")) this.db.exec("alter table pieces add column tokens integer");
    if (!has("notes", "passages")) this.db.exec("alter table notes add column passages text");
    // Filing by meaning's passages of the day (docs/filing-meaning-plan.md, section 2.2): each
    // passage's vectors by its words' hash, one row a piece, in a table of their own, since `vecs`
    // keeps only what a note's piece uses (`tidy`). A model change (`complete`) drops them too.
    this.db.exec(`create table if not exists passage_vecs (model text not null, hash text not null,
      idx integer not null, q blob not null, scale real not null,
      primary key (model, hash, idx)) without rowid`);
    // Passages the model failed on when last tried (filing's card says how many could not be
    // read): by the words' hash, never the words; a passage read since, or let go, leaves it.
    this.db.exec(`create table if not exists passage_failed (model text not null,
      hash text not null, primary key (model, hash)) without rowid`);
  }

  /** The model failed on this passage when it was last tried; it is tried again next pass. */
  failPassage(model: string, hash: string) {
    this.db
      .prepare("insert or ignore into passage_failed (model, hash) values (?, ?)")
      .run(model, hash);
  }

  /** Of these passages' hashes, those the model failed on when last tried. */
  failedPassages(model: string, hashes: string[]): string[] {
    const has = this.db.prepare(
      "select 1 from passage_failed where model = ? and hash = ? limit 1",
    );
    return [...new Set(hashes)].filter((h) => has.get(model, h));
  }

  /** A day's passage's vectors, one a piece in order, replacing what it had for this model. */
  putPassage(model: string, hash: string, vectors: Float32Array[]) {
    if (vectors.length === 0) throw new Error("A passage has at least one piece.");
    this.db.transaction(() => {
      this.db.prepare("delete from passage_vecs where model = ? and hash = ?").run(model, hash);
      this.db.prepare("delete from passage_failed where model = ? and hash = ?").run(model, hash);
      const put = this.db.prepare(
        "insert into passage_vecs (model, hash, idx, q, scale) values (?, ?, ?, ?, ?)",
      );
      for (const [idx, v] of vectors.entries()) {
        const { q, scale } = quantise(v);
        put.run(model, hash, idx, toBlob(q), scale);
      }
    })();
  }

  /** A passage's vectors by this model, its pieces in order; undefined when not read yet. */
  passageVecs(model: string, hash: string): { q: Int8Array; scale: number }[] | undefined {
    const rows = this.db
      .prepare("select q, scale from passage_vecs where model = ? and hash = ? order by idx")
      .all(model, hash) as { q: Buffer; scale: number }[];
    return rows.length ? rows.map((r) => ({ q: toI8(r.q), scale: r.scale })) : undefined;
  }

  /** Of these passages' hashes, those with no vectors from this model yet. */
  unreadPassages(model: string, hashes: string[]): string[] {
    const has = this.db.prepare("select 1 from passage_vecs where model = ? and hash = ? limit 1");
    return [...new Set(hashes)].filter((h) => !has.get(model, h));
  }

  /**
   * Only these passages' vectors are kept for this model (the reader's whole pass over the days):
   * a passage edited, filed or deleted lets its vectors go.
   */
  keepPassages(model: string, hashes: Iterable<string>) {
    this.db.transaction(() => {
      this.db.exec("create temp table if not exists keep_passages (hash text primary key)");
      this.db.exec("delete from keep_passages");
      const put = this.db.prepare("insert or ignore into keep_passages (hash) values (?)");
      for (const h of hashes) put.run(h);
      this.db
        .prepare(
          "delete from passage_vecs where model = ? and hash not in (select hash from keep_passages)",
        )
        .run(model);
      this.db
        .prepare(
          "delete from passage_failed where model = ? and hash not in (select hash from keep_passages)",
        )
        .run(model);
      this.db.exec("delete from keep_passages");
    })();
  }

  /** One piece's 8-bit vector by its text's hash, for the finder's exact pass. */
  vecByHash(model: string, hash: string): { q: Int8Array; scale: number } | undefined {
    const r = this.db
      .prepare("select q, scale from vecs where model = ? and hash = ?")
      .get(model, hash) as { q: Buffer; scale: number } | undefined;
    return r && { q: toI8(r.q), scale: r.scale };
  }

  /**
   * What the generation holds of each note, for filing by meaning's completeness: the hash of the
   * text it was read as, and whether every piece of it has its vector.
   */
  coverage(gen: number): Map<string, { hash: string; read: boolean }> {
    const rows = this.db
      .prepare(
        `select n.path, n.text_hash as hash, not exists (
           select 1 from pieces p join gens g on g.gen = p.gen
           where p.gen = n.gen and p.path = n.path
           and not exists (select 1 from vecs v where v.model = g.model and v.hash = p.hash)
         ) as read from notes n where n.gen = ?`,
      )
      .all(gen) as { path: string; hash: string; read: number }[];
    return new Map(rows.map((r) => [r.path, { hash: r.hash, read: r.read === 1 }]));
  }

  /** Pieces of the generation still without their vector. */
  unreadCount(gen: number): number {
    return (
      this.db
        .prepare(
          `select count(*) as n from pieces p join gens g on g.gen = p.gen
           where p.gen = ? and not exists
           (select 1 from vecs v where v.model = g.model and v.hash = p.hash)`,
        )
        .get(gen) as { n: number }
    ).n;
  }

  /** The generation reading with this model: the newest one bound to it, or a new one. */
  readingGen(model: string): number {
    const g = this.db
      .prepare("select gen from gens where model = ? order by gen desc limit 1")
      .get(model) as { gen: number } | undefined;
    if (g) return g.gen;
    return Number(
      this.db.prepare("insert into gens (model) values (?)").run(model).lastInsertRowid,
    );
  }

  /**
   * The generation that answers searches: the newest complete one, so a new model's partial reading
   * never replaces old answers; with none complete, the one reading now (first reading, warming up).
   */
  answeringGen(): { gen: number; model: string; complete: boolean } | undefined {
    const r = (this.db
      .prepare("select gen, model, complete from gens where complete = 1 order by gen desc limit 1")
      .get() ??
      this.db.prepare("select gen, model, complete from gens order by gen desc limit 1").get()) as
      | { gen: number; model: string; complete: number }
      | undefined;
    return r && { gen: r.gen, model: r.model, complete: r.complete === 1 };
  }

  isComplete(gen: number): boolean {
    return (
      (
        this.db.prepare("select complete from gens where gen = ?").get(gen) as
          | { complete: number }
          | undefined
      )?.complete === 1
    );
  }

  /** A note's pieces still without a vector (a reading stopped part way), by hash. */
  unreadOf(gen: number, path: string): string[] {
    return (
      this.db
        .prepare(
          `select distinct p.hash from pieces p join gens g on g.gen = p.gen
           where p.gen = ? and p.path = ? and not exists
           (select 1 from vecs v where v.model = g.model and v.hash = p.hash)`,
        )
        .all(gen, path) as { hash: string }[]
    ).map((r) => r.hash);
  }

  /** The hash of the text a note was last read from in this generation. */
  noteHash(gen: number, path: string): string | undefined {
    return (
      this.db.prepare("select text_hash from notes where gen = ? and path = ?").get(gen, path) as
        | { text_hash: string }
        | undefined
    )?.text_hash;
  }

  /** Of these pieces' hashes, those with no vector from this model yet. */
  unread(model: string, hashes: string[]): string[] {
    const has = this.db.prepare("select 1 from vecs where model = ? and hash = ?");
    return [...new Set(hashes)].filter((h) => !has.get(model, h));
  }

  /** One piece's vector, read by this model. */
  putVec(model: string, hash: string, v: Float32Array) {
    const { q, scale } = quantise(v);
    this.db
      .prepare("insert or replace into vecs (model, hash, q, scale) values (?, ?, ?, ?)")
      .run(model, hash, toBlob(q), scale);
    this.#bump();
  }

  /**
   * What the finder answers from changed (a note added, changed, renamed or removed, a piece read,
   * a generation completed): filing by meaning's kept verdicts are worked out again then.
   */
  revision(): number {
    const r = this.db.prepare("select value from meta where key = 'rev'").get() as
      | { value: string }
      | undefined;
    return r ? Number(r.value) : 0;
  }

  #bump() {
    this.db
      .prepare(
        "insert into meta (key, value) values ('rev', '1') on conflict(key) do update set value = cast(cast(value as integer) + 1 as text)",
      )
      .run();
  }

  /**
   * A note's pieces and their places, replacing what it had. Places are written whether or not the
   * vectors are here yet: a piece without its vector is simply not found until it is read.
   */
  putNote(
    gen: number,
    path: string,
    textHash: string,
    pieces: (Pick<Piece, "hash" | "line" | "words"> & Partial<Pick<Piece, "passage" | "tokens">>)[],
    /** The facts of the passages the pieces were cut from, for Related notes (step 9, part 1). */
    passages?: PassageFacts[],
  ) {
    this.db.transaction(() => {
      this.#bump();
      this.db.prepare("delete from pieces where gen = ? and path = ?").run(gen, path);
      this.db
        .prepare(
          "insert or replace into notes (gen, path, text_hash, passages) values (?, ?, ?, ?)",
        )
        .run(gen, path, textHash, passages ? JSON.stringify(passages) : null);
      const add = this.db.prepare(
        "insert into pieces (gen, path, idx, hash, line, words, passage, tokens) values (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const [i, p] of pieces.entries())
        add.run(gen, path, i, p.hash, p.line, p.words, p.passage ?? null, p.tokens ?? null);
    })();
  }

  /**
   * A note's pieces grouped by the passage they were cut from, with each piece's 8-bit vector (or
   * none yet), and the passages' facts: what Related notes makes a note's vector from. Undefined
   * when the note is not in the generation, or was cut before passages were kept.
   */
  passagesOf(
    gen: number,
    path: string,
  ):
    | {
        textHash: string;
        facts: PassageFacts[];
        pieces: {
          passage: number;
          tokens: number;
          hash: string;
          q: Int8Array | null;
          scale: number | null;
        }[];
      }
    | undefined {
    const note = this.db
      .prepare(
        `select n.text_hash, n.passages, g.model from notes n join gens g on g.gen = n.gen
         where n.gen = ? and n.path = ?`,
      )
      .get(gen, path) as { text_hash: string; passages: string | null; model: string } | undefined;
    if (!note?.passages) return undefined;
    const rows = this.db
      .prepare(
        `select p.passage, p.tokens, p.hash, v.q, v.scale from pieces p
         left join vecs v on v.model = ? and v.hash = p.hash
         where p.gen = ? and p.path = ? order by p.idx`,
      )
      .all(note.model, gen, path) as {
      passage: number | null;
      tokens: number | null;
      hash: string;
      q: Buffer | null;
      scale: number | null;
    }[];
    if (rows.some((r) => r.passage === null || r.tokens === null)) return undefined;
    return {
      textHash: note.text_hash,
      facts: JSON.parse(note.passages) as PassageFacts[],
      pieces: rows.map((r) => ({
        passage: r.passage as number,
        tokens: r.tokens as number,
        hash: r.hash,
        q: r.q ? toI8(r.q) : null,
        scale: r.scale,
      })),
    };
  }

  /** True when the note's row was cut before passages were kept: cut again, nothing read. */
  cutBeforePassages(gen: number, path: string): boolean {
    const r = this.db
      .prepare("select passages from notes where gen = ? and path = ?")
      .get(gen, path) as { passages: string | null } | undefined;
    return r !== undefined && r.passages === null;
  }

  removeNote(gen: number, path: string) {
    this.db.transaction(() => {
      this.#bump();
      this.db.prepare("delete from pieces where gen = ? and path = ?").run(gen, path);
      this.db.prepare("delete from notes where gen = ? and path = ?").run(gen, path);
    })();
  }

  /** A renamed note keeps its pieces and vectors: nothing is read again. */
  renameNote(gen: number, from: string, to: string) {
    this.db.transaction(() => {
      this.#bump();
      this.removeNote(gen, to);
      this.db.prepare("update pieces set path = ? where gen = ? and path = ?").run(to, gen, from);
      this.db.prepare("update notes set path = ? where gen = ? and path = ?").run(to, gen, from);
    })();
  }

  paths(gen: number): string[] {
    return (
      this.db.prepare("select path from notes where gen = ? order by path").all(gen) as {
        path: string;
      }[]
    ).map((r) => r.path);
  }

  /**
   * Where a note's piece sits, as last cut, with the hash of the note text it was cut from, read
   * in one query so the two always belong together (a `putNote` between two reads could pair an
   * old piece with the new text's hash; Codex recheck).
   */
  place(gen: number, path: string, idx: number): (Place & { noteHash: string }) | undefined {
    return this.db
      .prepare(
        `select p.hash, p.line, p.words, n.text_hash as noteHash from pieces p
         join notes n on n.gen = p.gen and n.path = p.path
         where p.gen = ? and p.path = ? and p.idx = ?`,
      )
      .get(gen, path, idx) as (Place & { noteHash: string }) | undefined;
  }

  /** Every piece of the generation (or of one note) that has its vector, for the finder. */
  *readPieces(
    gen: number,
    path?: string,
  ): Generator<{ path: string; idx: number; hash: string; q: Int8Array; scale: number }> {
    const model = (
      this.db.prepare("select model from gens where gen = ?").get(gen) as
        | { model: string }
        | undefined
    )?.model;
    if (!model) return;
    // Two statements, so one note's pieces are found by the key, not by a pass over the whole
    // generation (an `or` on the path cannot use it; Fable's review).
    const select = `select p.path, p.idx, p.hash, v.q, v.scale from pieces p
         join vecs v on v.model = ? and v.hash = p.hash where p.gen = ?`;
    const rows = (
      path === undefined
        ? this.db.prepare(`${select} order by p.path, p.idx`).iterate(model, gen)
        : this.db.prepare(`${select} and p.path = ? order by p.idx`).iterate(model, gen, path)
    ) as Iterable<{
      path: string;
      idx: number;
      hash: string;
      q: Buffer;
      scale: number;
    }>;
    for (const r of rows)
      yield { path: r.path, idx: r.idx, hash: r.hash, q: toI8(r.q), scale: r.scale };
  }

  /**
   * The generation has read the whole vault: it answers from now on, and every older generation
   * goes, with the vectors no generation still uses.
   */
  complete(gen: number) {
    this.db.transaction(() => {
      this.db.prepare("update gens set complete = 1 where gen = ?").run(gen);
      this.#bump();
      for (const t of ["pieces", "notes", "gens"])
        this.db.prepare(`delete from ${t} where gen < ?`).run(gen);
      this.db.exec("delete from vecs where model not in (select model from gens)");
      this.db.exec("delete from passage_vecs where model not in (select model from gens)");
      this.db.exec("delete from passage_failed where model not in (select model from gens)");
    })();
  }

  /** Vectors no note's piece uses any more (after edits), let go. */
  tidy(model: string) {
    this.db
      .prepare(
        `delete from vecs where model = ? and hash not in
         (select p.hash from pieces p join gens g on g.gen = p.gen where g.model = ?)`,
      )
      .run(model, model);
  }
}
