// The trash's own search index (docs/trash-plan.md, sections 4.3, 4.11 and 6): `trash.sqlite` in
// the cache, never a table of `index.db`, so nothing in the main search, MCP or Ask can reach what
// is in the trash. It is built with the main search's own tokenising and searched by the main
// search itself (`search/search.ts`), so Chinese, mixed text, typos and day words work as there.
//
// It is a cache of `.trash` and nothing more (rule 1): every read first compares the ids under
// `.trash` and each manifest (by its file's identity, then its hash) with what it holds, and reads
// again only what differs, so a deleted or stale cache rebuilds itself and any process may bring it
// up to date. A deletion is listed at once from its manifest; a big one's files are read in slices
// that yield between them, so typing never waits (rule 15).

import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { parseNote } from "../markdown/parse.ts";
import { privateDatabase } from "../platform/private.ts";
import type { Privacy } from "../privacy/classify.ts";
import { dayQuery } from "../search/day-query.ts";
import { dayWhere } from "../search/day-search.ts";
import {
  around,
  dayRows,
  type MatchReason,
  type Searchable,
  type SearchResult,
  search,
} from "../search/search.ts";
import { DOC_COLUMNS, DOC_WEIGHTS, docValues, folderOfPath } from "../search/store.ts";
import { forIndex, typoWords } from "../search/text.ts";
import { keysFor } from "../search/typo.ts";
import { macZone } from "../tasks/clock.ts";
import { shownWords } from "../tasks/shown-words.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { pathKey } from "../vault/paths.ts";
import { sha256 } from "../write/records.ts";
import { TRASH } from "../write/writer.ts";
import {
  type Deletion,
  type Entry,
  entriesOf,
  fileOf,
  isDeletionId,
  readDeletion,
  type TrashReader,
} from "./trash.ts";

/** Bump when what is stored changes: an index of another version is built again from `.trash`. */
// 2: folder rows never private, and only the bytes a manifest saved indexed (Codex review).
// 3: a picked deletion's `roots` (notes and folders trashed together) kept in its record.
const SCHEMA = "3";
/** A deletion of at most this many files is read in the same turn it is found. */
const INLINE = 64;
/** Files read in one slice of a bigger deletion, before yielding. */
const SLICE = 50;

/** One deletion as the index keeps it: its record, and whether all of its files are read. */
interface DeletionRow {
  id: string;
  sig: string;
  mhash: string;
  complete: number;
}

/** A file row: the synthetic path `<id>/<path>` keeps two deletions of one path apart. */
const rowPath = (id: string, path: string) => `${id}/${path}`;

/** A day as the Mac's calendar shows it, YYYY-MM-DD. */
const dayIn = (ms: number, zone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));

const open = new Map<string, TrashIndex>();

/** A note in the trash a name reaches: its deletion, its path there, title and privacy. */
export interface TrashNamed {
  id: string;
  path: string;
  title: string;
  private: boolean;
  deletedAt: number;
}

/**
 * The trash's index for a cache folder: one per process and file, opened again when the file was
 * deleted or replaced (a deleted cache).
 */
export function trashIndexAt(cacheDir: string): TrashIndex {
  const file = join(cacheDir, "trash.sqlite");
  const kept = open.get(file);
  if (kept?.isFile()) return kept;
  kept?.close();
  const made = new TrashIndex(file);
  open.set(file, made);
  return made;
}

/** Close this process's trash index for a cache folder, before its file is deleted (`forget`). */
export function closeTrashIndexAt(cacheDir: string): void {
  const file = join(cacheDir, "trash.sqlite");
  open.get(file)?.close();
  open.delete(file);
}

/** For tests: close every trash index this process opened. */
export function closeTrashIndexes(): void {
  for (const t of open.values()) t.close();
  open.clear();
}

export class TrashIndex implements Searchable {
  readonly db: Database.Database;
  readonly file: string;
  #ino: bigint;
  #finishing: Promise<void> | null = null;
  #closed = false;

  constructor(file: string) {
    this.file = file;
    this.db = new Database(privateDatabase(file));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.pragma("busy_timeout = 5000");
    this.#ino = statSync(file, { bigint: true }).ino;
    this.#schema();
    // Rows a reader without the Private grant may not see, filled for one search at a time: the
    // main search leaves out what these name (`failed` and `held`, as in the vault's index).
    this.db.exec(
      "create temp table if not exists failed(path text primary key) without rowid; create temp table if not exists held(path text primary key) without rowid;",
    );
  }

  /** Whether this handle is still the file at its path (a deleted cache opens a new one). */
  isFile(): boolean {
    if (this.#closed) return false;
    try {
      return statSync(this.file, { bigint: true }).ino === this.#ino;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.db.close();
  }

  #schema(): void {
    const has = this.db
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'meta'")
      .get();
    const version = has
      ? (
          this.db.prepare("select v from meta where k = 'schema'").get() as
            | { v: string }
            | undefined
        )?.v
      : undefined;
    if (version === SCHEMA) return;
    const cols = DOC_COLUMNS.join(", ");
    this.db.exec(`
      drop table if exists meta; drop table if exists deletions; drop table if exists notes;
      drop table if exists names; drop table if exists paras; drop table if exists links;
      drop table if exists vocab; drop table if exists typo_keys; drop table if exists doc_fts;
      create table meta(k text primary key, v text) without rowid;
      create table deletions(id text primary key, deleted_at integer not null, day text not null,
        record text not null, mhash text not null, sig text not null, complete integer not null) without rowid;
      create index deletions_time on deletions(deleted_at desc, id desc);
      create index deletions_day on deletions(day);
      create table notes(id integer primary key, del text not null, entry text not null,
        path text not null unique, kind text not null, saved text not null, hash text not null,
        private integer not null, title text not null, folder text not null, mtime integer not null,
        aliases text not null, headings text not null, props text, tags text not null,
        day text, words text not null);
      create index notes_del on notes(del);
      create index notes_folder on notes(folder);
      create index notes_day on notes(day) where day is not null;
      create table names(key text, note integer);
      create index names_key on names(key);
      create index names_note on names(note);
      create table paras(note integer, pos integer, text text, heading_path text, line integer, primary key (note, pos)) without rowid;
      create table links(src integer, dest text, status text);
      create table vocab(w text primary key, notes integer not null) without rowid;
      create table typo_keys(k text, w text, primary key (k, w)) without rowid;
      create virtual table doc_fts using fts5(${cols}, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
      insert into doc_fts(doc_fts, rank) values ('rank', 'bm25(${DOC_WEIGHTS.map((w) => w.toFixed(1)).join(", ")})');
    `);
    this.db.prepare("insert into meta values ('schema', ?)").run(SCHEMA);
  }

  /** The privacy a row was given when deleted: what the user's own screens mark with the lock. */
  privacyOf(path: string): Privacy | undefined {
    const r = this.db.prepare("select private from notes where path = ?").get(path) as
      | { private: number }
      | undefined;
    return r ? (r.private ? "private" : "public") : undefined;
  }

  /**
   * Bring the deletions up to date with `.trash`: every one, or only `ids` (a change Pompom just
   * made). A deletion that went is dropped; one new or changed is listed at once from its manifest,
   * and its files read now when there are few, otherwise left for `finish`. Returns how many
   * deletions still have files to read.
   */
  update(reader: TrashReader, o: { ids?: string[] } = {}): { pending: number } {
    const root = join(reader.vault.root, TRASH);
    const known = new Map(
      (
        this.db.prepare("select id, sig, mhash, complete from deletions").all() as DeletionRow[]
      ).map((r) => [r.id, r]),
    );
    let ids: string[];
    if (o.ids) ids = o.ids.filter(isDeletionId);
    else {
      let names: string[] = [];
      try {
        const st = lstatSync(root);
        if (st.isDirectory() && !st.isSymbolicLink()) names = readdirSync(root);
      } catch {
        names = [];
      }
      ids = names.filter(isDeletionId);
      const present = new Set(ids);
      for (const id of known.keys()) if (!present.has(id)) this.#drop(id);
    }
    for (const id of ids) {
      const sig = signature(join(root, id, "manifest.yaml"));
      const was = known.get(id);
      if (sig === null) {
        if (was) this.#drop(id);
        continue;
      }
      if (was && was.sig === sig) continue;
      const d = readDeletion(reader, id);
      if (!d?.manifest) {
        if (was) this.#drop(id);
        continue;
      }
      if (was && was.mhash === d.manifest) {
        this.db.prepare("update deletions set sig = ? where id = ?").run(sig, id);
        continue;
      }
      this.#put(reader, d, sig);
    }
    return {
      pending: (
        this.db.prepare("select count(*) n from deletions where complete = 0").get() as {
          n: number;
        }
      ).n,
    };
  }

  /**
   * Read the files of every deletion still part read, a slice at a time, yielding between slices.
   * Callers at the same time share one run. A file that cannot be read now is tried again next time.
   */
  finish(reader: TrashReader): Promise<void> {
    this.#finishing ??= this.#finishAll(reader).finally(() => {
      this.#finishing = null;
    });
    return this.#finishing;
  }

  /**
   * The newest deletion holding a note at exactly this vault path, letter case and all, as the
   * Guidelines note is matched (agent guidelines plan, section 6); undefined when none does. Read
   * from the rows of files already read, and from the records of deletions whose files are still
   * being read (a large one is read a slice at a time), so a newer one is never missed.
   * `publicOnly` leaves out one that was private when deleted, as a reader without the grant sees
   * the trash.
   */
  newestAt(path: string, o: { publicOnly?: boolean } = {}): string | undefined {
    const row = this.db
      .prepare(
        `select n.del as id, d.deleted_at as at from notes n join deletions d on d.id = n.del
         where n.entry = ? and n.kind = 'note' ${o.publicOnly ? "and n.private = 0" : ""}
         order by d.deleted_at desc, n.del desc limit 1`,
      )
      .get(path) as { id: string; at: number } | undefined;
    const unread = this.db
      .prepare(
        "select record from deletions where complete = 0 and deleted_at >= ? order by deleted_at desc, id desc",
      )
      .all(row?.at ?? Number.NEGATIVE_INFINITY) as { record: string }[];
    for (const r of unread) {
      const d = JSON.parse(r.record) as Deletion;
      // Newest first by time, then by id, as the rows are ordered: one of the same time and a
      // lower id than the row found is older (Codex recheck).
      if (row && d.deletedAt === row.at && d.id < row.id) continue;
      const e = d.entries
        ? d.entries.find((x) => x.path === path)
        : d.path === path
          ? { private: d.private }
          : undefined;
      if (e && !(o.publicOnly && e.private)) return d.id;
    }
    return row?.id;
  }

  /**
   * The notes in the trash a link reaches, newest first: what a click on a link to a removed note
   * finds (trash plan 4.6). Matched as the live resolver matches (links/resolve.ts): `path` is the
   * link as a vault path without `.md`; its last part is a note's name (its file name), and with
   * folders in it (`Robots/Plan`) the note's path must end with it, as Obsidian has it; with no
   * folder, `alias` (the link's words exactly as written, `.md` and all) may also be an alias.
   * Letter case and Unicode form are ignored. Notes only, never a folder's row or another file.
   */
  named(path: string, alias?: string): TrashNamed[] {
    const low = (x: string) => x.normalize("NFC").toLowerCase();
    // Already without its `.md`: never stripped twice (a note named `Plan.md.md` is `Plan.md`).
    const target = low(path);
    const parts = target.split("/");
    const last = parts.at(-1) ?? target;
    const as = parts.length === 1 && alias ? low(alias.trim()) : undefined;
    const rows = this.db
      .prepare(
        `select distinct n.del as id, n.entry as path, n.title as title, n.private as private,
           d.deleted_at as deletedAt, n.aliases as aliases
         from names k join notes n on n.id = k.note join deletions d on d.id = n.del
         where k.key in (?, ?) and n.kind = 'note' order by d.deleted_at desc, n.del desc, n.entry`,
      )
      .all(last, as ?? last) as Array<
      Omit<TrashNamed, "private"> & { private: number; aliases: string }
    >;
    const out: TrashNamed[] = [];
    for (const r of rows) {
      const p = low(r.path).replace(/\.md$/i, "");
      const byName =
        low(r.title) === last && (parts.length === 1 || p === target || p.endsWith(`/${target}`));
      const byAlias =
        as !== undefined && (JSON.parse(r.aliases) as string[]).some((a) => low(a) === as);
      if (byName || byAlias)
        out.push({
          id: r.id,
          path: r.path,
          title: r.title,
          private: r.private === 1,
          deletedAt: r.deletedAt,
        });
    }
    return out;
  }

  /** `update`, then `finish`: everything in `.trash` searchable. */
  async ready(reader: TrashReader): Promise<void> {
    if (this.update(reader).pending > 0) await this.finish(reader);
  }

  async #finishAll(reader: TrashReader): Promise<void> {
    // Each deletion as it stands is visited once a run; one that appears or changes meanwhile (a
    // caller that joined this run brought it in) is visited too, so `ready` never settles early.
    const visited = new Map<string, string>();
    for (;;) {
      if (this.#closed) return;
      const next = (
        this.db
          .prepare("select id, mhash from deletions where complete = 0 order by deleted_at desc")
          .all() as Array<{ id: string; mhash: string }>
      ).find((r) => visited.get(r.id) !== r.mhash);
      if (!next) return;
      const { id, mhash } = next;
      visited.set(id, mhash);
      // Files that could not be read this run are passed over, never tried again until the next.
      const tried = new Set<string>();
      for (;;) {
        if (this.#closed) return;
        const left = this.db.transaction(() => {
          // Another turn may have changed or dropped it since: then it is visited again as it is.
          const now = this.db.prepare("select record, mhash from deletions where id = ?").get(id) as
            | { record: string; mhash: string }
            | undefined;
          if (!now || now.mhash !== mhash) return -1;
          return this.#readSome(reader, JSON.parse(now.record) as Deletion, SLICE, tried);
        })();
        await new Promise((r) => setImmediate(r));
        if (left <= 0) break;
      }
    }
  }

  /**
   * Try up to `n` of a deletion's files not read yet and not `tried` this run, in the transaction the
   * caller holds; returns how many are still to try. A file missing, or not the bytes its manifest
   * saved, is added to `tried` and stays unread, so the deletion stays incomplete and is tried again
   * on a later run; it never holds up the rest.
   */
  #readSome(reader: TrashReader, d: Deletion, n: number, tried: Set<string>): number {
    const have = new Set(
      (
        this.db.prepare("select entry from notes where del = ? and kind != 'folder'").all(d.id) as {
          entry: string;
        }[]
      ).map((r) => r.entry),
    );
    const unread = entriesOf(d).filter((e) => !have.has(e.path));
    const todo = unread.filter((e) => !tried.has(e.path));
    let read = 0;
    for (const e of todo.slice(0, n)) {
      if (this.#addFile(reader, d, e)) read++;
      else tried.add(e.path);
    }
    if (unread.length === read)
      this.db.prepare("update deletions set complete = 1 where id = ?").run(d.id);
    return Math.max(0, todo.length - n);
  }

  /** A deletion new or changed: its record now, the rows of files it no longer holds dropped. */
  #put(reader: TrashReader, d: Deletion, sig: string): void {
    const { manifest, ...record } = d;
    this.db.transaction(() => {
      const keep = new Map(entriesOf(d).map((e) => [e.path, e]));
      const rows = this.db
        .prepare("select id, entry, kind, saved, hash, private from notes where del = ?")
        .all(d.id) as Array<{
        id: number;
        entry: string;
        kind: string;
        saved: string;
        hash: string;
        private: number;
      }>;
      for (const r of rows) {
        const e = keep.get(r.entry);
        // A file still held as it was stays; the folder's own row is made again below.
        if (
          r.kind !== "folder" &&
          e &&
          e.hash === r.saved &&
          e.hash === r.hash &&
          (e.private ? 1 : 0) === r.private
        )
          continue;
        this.#dropRow(r.id);
      }
      this.db
        .prepare(
          "insert or replace into deletions(id, deleted_at, day, record, mhash, sig, complete) values (?, ?, ?, ?, ?, ?, 0)",
        )
        .run(
          d.id,
          d.deletedAt,
          dayIn(d.deletedAt, macZone()),
          JSON.stringify(record),
          manifest,
          sig,
        );
      if (d.entries && !d.picked) this.#addFolder(d);
      if (entriesOf(d).length <= INLINE) this.#readSome(reader, d, INLINE, new Set());
    })();
  }

  #drop(id: string): void {
    this.db.transaction(() => {
      for (const r of this.db.prepare("select id from notes where del = ?").all(id) as {
        id: number;
      }[])
        this.#dropRow(r.id);
      this.db.prepare("delete from deletions where id = ?").run(id);
    })();
  }

  #dropRow(rowid: number): void {
    const r = this.db.prepare("select words from notes where id = ?").get(rowid) as
      | { words: string }
      | undefined;
    if (!r) return;
    for (const w of JSON.parse(r.words) as string[]) {
      this.db.prepare("update vocab set notes = notes - 1 where w = ?").run(w);
      const left = this.db.prepare("select notes from vocab where w = ?").get(w) as
        | { notes: number }
        | undefined;
      if (left && left.notes <= 0) {
        this.db.prepare("delete from vocab where w = ?").run(w);
        for (const k of keysFor(w))
          this.db.prepare("delete from typo_keys where k = ? and w = ?").run(k, w);
      }
    }
    this.db.prepare("delete from names where note = ?").run(rowid);
    this.db.prepare("delete from paras where note = ?").run(rowid);
    this.db.prepare("delete from doc_fts where rowid = ?").run(rowid);
    this.db.prepare("delete from notes where id = ?").run(rowid);
  }

  /** A folder trashed whole is a row of its own, so its name finds the folder first. */
  #addFolder(d: Deletion): void {
    const title = d.path.split("/").pop() ?? d.path;
    this.#insert({
      del: d.id,
      entry: d.path,
      kind: "folder",
      saved: "",
      hash: "",
      // Its name is shown wherever any of its files is, so its row is never left out as private:
      // whether it is shown is judged by its deletion (`searchTrash`), never by what it holds.
      private: false,
      title,
      folder: folderOfPath(d.path),
      // Searched by the folder's own path, so `path:Projects` and "Projects" find it.
      searchFolder: d.path,
      mtime: d.deletedAt,
      aliases: [],
      headings: [],
      paragraphs: [],
      props: "",
      tags: [],
      names: [title],
    });
  }

  /** One file of a deletion, read from its saved copy. False when it cannot be read now. */
  #addFile(reader: TrashReader, d: Deletion, e: Entry): boolean {
    let bytes: Buffer | null;
    try {
      bytes = reader.read(fileOf(d.id, e.path));
    } catch {
      bytes = null;
    }
    // Only the very bytes its manifest saved: a copy not yet synced, or changed, is read later.
    if (!bytes || sha256(bytes) !== e.hash) return false;
    const name = e.path.split("/").pop() ?? e.path;
    const folder = folderOfPath(e.path);
    const md = /\.md$/i.test(e.path);
    const note = md ? parseNote(e.path, bytes.toString("utf8")) : undefined;
    const title = note?.title ?? name;
    this.#insert({
      del: d.id,
      entry: e.path,
      kind: md ? "note" : "file",
      saved: e.hash,
      hash: sha256(bytes),
      private: e.private,
      title,
      folder,
      // The folder it was in and its file name are both found, at the folder's weight.
      searchFolder: `${folder} ${name.replace(/\.[^.]+$/, "")}`,
      mtime: d.deletedAt,
      aliases: note?.aliases ?? [],
      headings: note?.headings.map((h) => [h.level, h.text] as [number, string]) ?? [],
      paragraphs:
        note?.paragraphs.map((p) => ({ text: p.text, headingPath: p.headingPath, line: p.line })) ??
        [],
      props: note?.propertyText ?? "",
      tags: note?.tags ?? [],
      // Every name a link may reach it by: its title (the file name), aliases and path.
      names: [title, ...(note?.aliases ?? []), e.path.replace(/\.md$/i, "")],
      ...(md ? { day: dayOfPath(e.path) } : {}),
    });
    return true;
  }

  #insert(r: {
    del: string;
    entry: string;
    kind: "note" | "file" | "folder";
    saved: string;
    hash: string;
    private: boolean;
    title: string;
    folder: string;
    searchFolder: string;
    mtime: number;
    aliases: string[];
    headings: [number, string][];
    paragraphs: Array<{ text: string; headingPath: string[]; line: number }>;
    props: string;
    tags: string[];
    names: string[];
    day?: string | undefined;
  }): void {
    const titles = [r.title, ...r.aliases].join("\n");
    const body = r.paragraphs.map((p) => p.text).join("\n");
    const words = [...new Set(typoWords(`${titles}\n${body}`))];
    const id = Number(
      this.db
        .prepare(
          "insert into notes(del, entry, path, kind, saved, hash, private, title, folder, mtime, aliases, headings, props, tags, day, words) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          r.del,
          r.entry,
          rowPath(r.del, r.entry),
          r.kind,
          r.saved,
          r.hash,
          r.private ? 1 : 0,
          r.title,
          r.folder,
          r.mtime,
          JSON.stringify(r.aliases),
          JSON.stringify(r.headings),
          r.props || null,
          JSON.stringify(r.tags),
          r.day ?? null,
          JSON.stringify(words),
        ).lastInsertRowid,
    );
    const nameIns = this.db.prepare("insert into names(key, note) values (?, ?)");
    for (const n of new Set(r.names.map((x) => x.normalize("NFC").toLowerCase())))
      nameIns.run(n, id);
    const paraIns = this.db.prepare(
      "insert into paras(note, pos, text, heading_path, line) values (?, ?, ?, ?, ?)",
    );
    r.paragraphs.forEach((p, pos) => {
      paraIns.run(id, pos, p.text, JSON.stringify(p.headingPath), p.line);
    });
    const values = docValues({
      title: r.title,
      aliases: r.aliases,
      folder: r.searchFolder,
      tags: r.tags,
      headings: r.headings,
      paragraphs: r.paragraphs.map((p) => p.text),
      props: r.props,
    });
    this.db
      .prepare(
        `insert into doc_fts(rowid, ${DOC_COLUMNS.join(", ")}) values (?, ${DOC_COLUMNS.map(() => "?").join(", ")})`,
      )
      .run(id, ...values);
    const vocabIns = this.db.prepare("insert or ignore into vocab(w, notes) values (?, 0)");
    const vocabInc = this.db.prepare("update vocab set notes = notes + 1 where w = ?");
    const keyIns = this.db.prepare("insert or ignore into typo_keys(k, w) values (?, ?)");
    for (const w of words) {
      if (vocabIns.run(w).changes) for (const k of keysFor(w)) keyIns.run(k, w);
      vocabInc.run(w);
    }
  }

  /** Every deletion, newest first, a page at a time from `after` (`deletedAt:id` of the last row). */
  list(o: { limit: number; after?: string | undefined }): { deletions: Deletion[]; next?: string } {
    const cursor = parseCursor(o.after);
    const rows = this.db
      .prepare(
        cursor
          ? "select record from deletions where (deleted_at, id) < (?, ?) order by deleted_at desc, id desc limit ?"
          : "select record from deletions order by deleted_at desc, id desc limit ?",
      )
      .all(...(cursor ? [cursor.at, cursor.id] : []), o.limit + 1) as { record: string }[];
    const deletions = rows.slice(0, o.limit).map((r) => JSON.parse(r.record) as Deletion);
    const last = deletions.at(-1);
    return {
      deletions,
      ...(rows.length > o.limit && last ? { next: cursorOf(last) } : {}),
    };
  }

  /** A deletion's record as the index holds it. */
  deletion(id: string): Deletion | undefined {
    const r = this.db.prepare("select record from deletions where id = ?").get(id) as
      | { record: string }
      | undefined;
    return r ? (JSON.parse(r.record) as Deletion) : undefined;
  }

  /**
   * A single file's title and first line, for a row of the list: only while the index read the very
   * bytes the manifest saved (`hash`), so a row never shows words that are not what is in the trash.
   */
  summary(id: string, path: string, hash: string): { title: string; first: string } | undefined {
    const r = this.db
      .prepare("select id, title, hash from notes where path = ? and kind != 'folder'")
      .get(rowPath(id, path)) as { id: number; title: string; hash: string } | undefined;
    if (!r || r.hash !== hash) return undefined;
    const p = this.db
      .prepare("select text from paras where note = ? order by pos limit 1")
      .get(r.id) as { text: string } | undefined;
    return { title: r.title, first: p ? around(shownWords(p.text), 0, []).text : "" };
  }
}

/** A manifest file's identity: a rewrite (a new file renamed into place) changes it. */
function signature(path: string): string | null {
  try {
    const st = lstatSync(path, { bigint: true });
    if (!st.isFile()) return null;
    // The change time too, which no program can set back: a rewrite in place with its modified
    // time restored still changes it.
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return null;
  }
}

export const cursorOf = (d: { id: string; deletedAt: number }) => `${d.deletedAt}:${d.id}`;

export function parseCursor(after: string | undefined): { at: number; id: string } | undefined {
  if (!after) return undefined;
  const m = /^(-?\d+):(.+)$/.exec(after);
  return m ? { at: Number(m[1]), id: m[2] as string } : undefined;
}

/** One trash search result: a file of a deletion, or a folder trashed whole. */
export interface TrashHit {
  id: string;
  /** Where it was in the vault; for a folder, the folder. */
  path: string;
  kind: "note" | "file" | "folder";
  title: string;
  /** The folder it was in. */
  folder: string;
  private: boolean;
  deletedAt: number;
  passage: SearchResult["passage"];
  /** `removed`: removed on a day the whole query names. */
  why: Exclude<MatchReason, "pdf" | "picture"> | "removed";
  /** It was removed with a folder, or with other notes: that deletion, and how many files it holds. */
  group?: { path: string; picked: boolean; files: number };
}

/** What a query asks of the trash beyond words: `path:Folder` and `#tag`. */
export function trashFilters(query: string): { words: string; folders: string[]; tags: string[] } {
  const folders: string[] = [];
  const tags: string[] = [];
  const words = query
    .replace(/(^|\s)path:(?:"([^"]+)"|(\S+))/gi, (_m, lead: string, q?: string, w?: string) => {
      const f = (q ?? w ?? "").replace(/^\/+|\/+$/g, "");
      if (f) folders.push(f);
      return lead;
    })
    .replace(/(^|\s)#([^\s#]+)/g, (_m, lead: string, t: string) => {
      tags.push(t);
      return lead;
    })
    .trim();
  return { words, folders, tags };
}

const quoteFts = (s: string) => `"${s.replaceAll('"', '""')}"`;

/**
 * Search the trash: ranked as the main search ranks (it is the main search, on this index), with
 * the passage and its highlights. When the whole query names days, what was removed on them comes
 * first, then trashed daily notes of those days. `path:` and `#tag` narrow it; with no other words
 * they list what they name, a folder trashed whole first.
 *
 * `shown`, for a reader without the Private grant: the deletions as `publicTrash` judges them now,
 * holding only their public entries. Only rows among them whose indexed bytes are the saved ones
 * are searched, as the main search does for public notes: hidden rows are left out before any cut,
 * ranking uses only what is shown, and there is no typo help.
 */
export function searchTrash(
  index: TrashIndex,
  query: string,
  o: {
    limit: number;
    privateOnly?: boolean;
    now?: number;
    zone?: string;
    shown?: Deletion[];
  },
): TrashHit[] {
  const { words, folders, tags } = trashFilters(query);
  const db = index.db;
  const scoped = o.shown !== undefined;
  const shown = new Map((o.shown ?? []).map((d) => [d.id, d]));
  type Row = {
    id: number;
    del: string;
    entry: string;
    path: string;
    kind: "note" | "file" | "folder";
    saved: string;
    hash: string;
    private: number;
    title: string;
    folder: string;
    mtime: number;
    tags: string;
  };
  const rowOf = db.prepare("select * from notes where path = ?");
  const allowed = (r: Row): boolean => {
    if (!scoped) return true;
    const d = shown.get(r.del);
    if (!d) return false;
    if (r.kind === "folder") return !d.picked && d.entries !== undefined && r.entry === d.path;
    // Only the very bytes judged public: the index read what the manifest saved.
    return entriesOf(d).some((e) => e.path === r.entry && e.hash === r.hash && r.saved === e.hash);
  };
  const inFolder = (r: Row, f: string) => {
    const at = r.kind === "folder" ? r.entry : r.folder;
    const k = pathKey(at);
    const want = pathKey(f);
    return k === want || k.startsWith(`${want}/`);
  };
  const tagged = (r: Row, t: string) => {
    const want = t.normalize("NFC").toLowerCase();
    return (JSON.parse(r.tags) as string[]).some((x) => {
      const k = x.normalize("NFC").toLowerCase();
      return k === want || k.startsWith(`${want}/`);
    });
  };
  // A folder's privacy is its deletion's (any file private), never its row's.
  const isPrivate = (r: Row) =>
    r.kind === "folder" ? recordOf(r.del)?.private !== false : r.private === 1;
  const keep = (r: Row) =>
    allowed(r) &&
    (!o.privateOnly || isPrivate(r)) &&
    folders.every((f) => inFolder(r, f)) &&
    tags.every((t) => tagged(r, t));
  const firstPara = db.prepare(
    "select text, heading_path, line from paras where note = ? order by pos limit 1",
  );
  const opening = (r: Row): SearchResult["passage"] => {
    const p = firstPara.get(r.id) as
      | { text: string; heading_path: string; line: number }
      | undefined;
    return {
      text: around(shownWords(p?.text ?? ""), 0, []).text,
      highlights: [],
      headingPath: p ? (JSON.parse(p.heading_path) as string[]) : [],
      line: p?.line ?? 0,
    };
  };
  // Each deletion's record read once a search: a folder's lists 2,000 entries.
  const records = new Map<string, Deletion | undefined>();
  const recordOf = (id: string) => {
    if (scoped) return shown.get(id);
    if (!records.has(id)) records.set(id, index.deletion(id));
    return records.get(id);
  };
  const hit = (r: Row, why: TrashHit["why"], passage: SearchResult["passage"]): TrashHit => {
    const d = recordOf(r.del);
    return {
      id: r.del,
      path: r.entry,
      kind: r.kind,
      title: r.title,
      folder: r.kind === "folder" ? folderOfPath(r.entry) : r.folder,
      private: scoped ? false : isPrivate(r),
      deletedAt: r.mtime,
      passage,
      why,
      ...(d?.entries && r.kind !== "folder"
        ? { group: { path: d.path, picked: d.picked === true, files: d.entries.length } }
        : {}),
    };
  };

  // Rows left out by the main search itself, before any cut: what a reader without the grant may
  // not see, or for the Private chip, what was public.
  const withHidden = <T>(run: () => T): T => {
    if (!scoped && !o.privateOnly) return run();
    const hidden = scoped
      ? (db.prepare("select * from notes where private = 0").all() as Row[]).filter(
          (r) => !allowed(r),
        )
      : (db.prepare("select * from notes").all() as Row[]).filter((r) => !isPrivate(r));
    const put = db.prepare("insert or ignore into temp.held(path) values (?)");
    db.prepare("delete from temp.held").run();
    for (const r of hidden) put.run(r.path);
    try {
      return run();
    } finally {
      db.prepare("delete from temp.held").run();
    }
  };

  const limit = Math.max(1, Math.floor(o.limit));
  // Only `path:`, `#tag` or the Private chip: everything they name, folders trashed whole first.
  if (!words) {
    if (folders.length === 0 && tags.length === 0 && !o.privateOnly) return [];
    const rows = db
      .prepare("select * from notes order by kind = 'folder' desc, mtime desc, del desc, path")
      .all() as Row[];
    const out: TrashHit[] = [];
    for (const r of rows) {
      if (!keep(r)) continue;
      out.push(hit(r, "text", opening(r)));
      if (out.length >= limit) break;
    }
    return out;
  }

  const out: TrashHit[] = [];
  const seen = new Set<string>();
  // What was removed on the days the whole query names: a folder as its row, the rest as files.
  const days = dayQuery(words, new Date(o.now ?? Date.now()), o.zone ?? macZone());
  if (days) {
    const { where, values } = dayWhere(days);
    if (where.length > 0) {
      const dels = db
        .prepare(
          `select n.id from (select id, deleted_at, day from deletions) n where ${where.join(" and ")} order by n.deleted_at desc, n.id desc`,
        )
        .all(...values) as { id: string }[];
      const rowsOf = db.prepare(
        "select * from notes where del = ? order by kind = 'folder' desc, path",
      );
      const room = dayRows(limit);
      for (const { id } of dels) {
        const rows = rowsOf.all(id) as Row[];
        const folder = rows.find((r) => r.kind === "folder" && keep(r));
        for (const r of folder ? [folder] : rows.filter(keep)) {
          if (out.length >= room) break;
          out.push(hit(r, "removed", opening(r)));
          seen.add(r.path);
        }
        if (out.length >= room) break;
      }
    }
  }

  // `path:` and `#tag` are part of the match, so a narrow search is not crowded out by others.
  const match = [
    ...folders.map((f) => `{folder} : ${quoteFts(forIndex(f.replaceAll("/", " ")))}`),
    ...tags.map((t) => `{tags} : ${quoteFts(forIndex(t.replaceAll("/", " ")))}`),
  ].join(" AND ");
  const found = withHidden(() =>
    search(index, words, {
      limit: limit * 4,
      ...(scoped ? { publicOnly: true } : o.privateOnly ? { leaveOut: true } : {}),
      ...(o.now !== undefined ? { now: o.now } : {}),
      ...(o.zone ? { zone: o.zone } : {}),
      ...(match ? { match } : {}),
    }),
  );
  for (const f of found) {
    if (out.length >= limit) break;
    // The trash's own index has no PDF pages or pictures' words, and its search never asks for them.
    if (seen.has(f.path) || f.why === "pdf" || f.why === "picture") continue;
    const r = rowOf.get(f.path) as Row | undefined;
    if (!r || !keep(r)) continue;
    seen.add(f.path);
    out.push(hit(r, f.why, f.passage));
  }
  return out;
}

/** Whether a deletion's file is still the saved copy, as `trash show` and restore require. */
export function savedCopy(reader: TrashReader, d: Deletion, path: string): Buffer | undefined {
  const e = entriesOf(d).find((x) => x.path === path);
  if (!e) return undefined;
  const bytes = reader.read(fileOf(d.id, e.path));
  return bytes && sha256(bytes) === e.hash ? bytes : undefined;
}

/** Whether the cache folder has a trash index yet (for tests and diagnostics). */
export const hasTrashIndex = (cacheDir: string) => existsSync(join(cacheDir, "trash.sqlite"));
