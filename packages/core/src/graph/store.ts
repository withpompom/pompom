// The kept map: topics and one place per note, in a small database of its own in the cache. Losing
// it loses only the map you have learned; a fresh one is made, the same every time for the same notes.

import { join } from "node:path";
import Database from "better-sqlite3";
import { privateDatabase } from "../platform/private.ts";
import type { MapData, PlaceRec, Prior, TopicRec } from "./types.ts";

const SCHEMA = `
create table if not exists meta(k text primary key, v text);
create table if not exists topics(id integer primary key, parent integer, kind text, name text, name_source text,
  colour integer, x real, y real, r real, notes integer, leaf integer, paged integer);
create table if not exists place(path text primary key, topic integer, top integer, x real, y real, bl integer, nid text, rid integer);
create index if not exists place_topic on place(topic, bl desc, path);
create index if not exists place_top on place(top, bl desc, path);
create table if not exists tlinks(a integer, b integer, w integer, primary key(a, b));
create table if not exists nbsig(path text primary key, sig integer) without rowid;
create table if not exists prev_topics as select * from topics where 0;
create table if not exists prev_place as select * from place where 0;
create table if not exists prev_tlinks as select * from tlinks where 0;
`;

interface TopicRow {
  id: number;
  parent: number | null;
  kind: "topic" | "group";
  name: string;
  name_source: TopicRec["nameSource"];
  colour: number;
  x: number;
  y: number;
  r: number;
  notes: number;
  leaf: number;
  paged: number;
}

const toTopic = (r: TopicRow): TopicRec => ({
  id: r.id,
  parent: r.parent,
  kind: r.kind,
  name: r.name,
  nameSource: r.name_source,
  colour: r.colour,
  x: r.x,
  y: r.y,
  r: r.r,
  notes: r.notes,
  leaf: r.leaf === 1,
  paged: r.paged === 1,
});

export class GraphStore {
  readonly db: Database.Database;
  /** Statements prepared once each: the map asks some once per note, and preparing costs more. */
  readonly #stmts = new Map<string, Database.Statement>();
  #q(sql: string): Database.Statement {
    let st = this.#stmts.get(sql);
    if (!st) {
      st = this.db.prepare(sql);
      this.#stmts.set(sql, st);
    }
    return st;
  }

  constructor(cacheDir: string) {
    this.db = new Database(privateDatabase(join(cacheDir, "graph.sqlite")));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(SCHEMA);
    // A map kept by an earlier version has no row ids; they are filled in at the next look.
    const cols = this.db.prepare("pragma table_info(place)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "rid")) {
      this.db.exec(
        "alter table place add column rid integer; alter table prev_place add column rid integer;",
      );
      this.#setMeta("rid", "0");
    }
  }

  /** Whether every note's index row id is kept (see `backfillRids`). */
  hasRids(): boolean {
    return this.#meta("rid") !== "0";
  }

  /** Fill in the index row ids a map from an earlier version lacks, so a rename is found by them. */
  backfillRids(rids: Map<string, number>) {
    this.db.transaction(() => {
      const set = this.#q("update place set rid = ? where path = ?");
      for (const [path, id] of rids) set.run(id, path);
      this.#setMeta("rid", "1");
    })();
  }

  /**
   * The index row id and `id:` each kept path holds now, in the map and in the map before the last
   * tidy: a path can survive while the note at it changes (another note moved onto it).
   */
  refreshIds(now: Map<string, { nid: string | null; rid: number }>): number {
    let n = 0;
    this.db.transaction(() => {
      for (const table of ["place", "prev_place"]) {
        const set = this.#q(`update ${table} set nid = ?, rid = ? where path = ?`);
        const rows = this.#q(`select path, nid, rid from ${table}`).all() as {
          path: string;
          nid: string | null;
          rid: number | null;
        }[];
        for (const r of rows) {
          const id = now.get(r.path);
          if (!id || (id.nid === r.nid && id.rid === r.rid)) continue;
          set.run(id.nid, id.rid, r.path);
          n++;
        }
      }
    })();
    return n;
  }

  ridOf(path: string): number | null {
    return (
      (
        this.#q("select rid from place where path = ?").get(path) as
          | { rid: number | null }
          | undefined
      )?.rid ?? null
    );
  }

  close() {
    this.db.close();
  }

  /** A value kept beside the map, such as which topics hold private notes. */
  kept(k: string): string | undefined {
    return this.#meta(k);
  }

  keep(k: string, v: string) {
    this.#setMeta(k, v);
  }

  /** Changes whenever topics are found again or the map goes back. */
  get layoutGen(): number {
    return Number(this.#meta("gen") ?? 0);
  }

  #meta(k: string): string | undefined {
    return (this.#q("select v from meta where k = ?").get(k) as { v: string } | undefined)?.v;
  }

  #setMeta(k: string, v: string) {
    this.#q("insert into meta(k, v) values (?, ?) on conflict(k) do update set v = excluded.v").run(
      k,
      v,
    );
  }

  built(): boolean {
    return this.#meta("built") === "1";
  }

  get nextId(): number {
    return Number(this.#meta("next_id") ?? 1);
  }

  takeId(): number {
    const id = this.nextId;
    this.#setMeta("next_id", String(id + 1));
    return id;
  }

  /** The kept map as an earlier map for the next one to keep its topics from. */
  prior(): Prior {
    const topics = this.allTopics();
    const topOf = new Map<string, number>();
    for (const r of this.db.prepare("select path, top from place").iterate() as Iterable<{
      path: string;
      top: number;
    }>)
      topOf.set(r.path, r.top);
    return { topics, topOf, nextId: this.nextId };
  }

  allTopics(): TopicRec[] {
    return (this.#q("select * from topics order by id").all() as TopicRow[]).map(toTopic);
  }

  topic(id: number): TopicRec | undefined {
    const r = this.#q("select * from topics where id = ?").get(id) as TopicRow | undefined;
    return r ? toTopic(r) : undefined;
  }

  /** Topics at one level that hold notes: the top level, or the children of a topic. */
  topics(parent: number | null): TopicRec[] {
    const rows = (
      parent === null
        ? this.#q("select * from topics where parent is null and notes > 0 order by id").all()
        : this.#q("select * from topics where parent = ? and notes > 0 order by id").all(parent)
    ) as TopicRow[];
    return rows.map(toTopic);
  }

  links(): { a: number; b: number; w: number }[] {
    return this.#q("select a, b, w from tlinks order by a, b").all() as {
      a: number;
      b: number;
      w: number;
    }[];
  }

  /** Replace the map. With `keepPrevious`, the map it replaces is kept for `undoTidy`. */
  save(
    map: MapData,
    nids: Map<string, string | null>,
    keepPrevious: boolean,
    rids: Map<string, number> = new Map(),
  ) {
    this.db.transaction(() => {
      if (keepPrevious) {
        this.db.exec(`delete from prev_topics; delete from prev_place; delete from prev_tlinks;
          insert into prev_topics select * from topics; insert into prev_place select * from place;
          insert into prev_tlinks select * from tlinks;`);
        this.#setMeta("prev_next_id", String(this.nextId));
        this.#setMeta("prev", "1");
      } else {
        this.db.exec("delete from prev_topics; delete from prev_place; delete from prev_tlinks;");
        this.#setMeta("prev", "0");
      }
      this.db.exec("delete from topics; delete from place; delete from tlinks;");
      const t = this.#q("insert into topics values (?,?,?,?,?,?,?,?,?,?,?,?)");
      for (const x of map.topics)
        t.run(
          x.id,
          x.parent,
          x.kind,
          x.name,
          x.nameSource,
          x.colour,
          x.x,
          x.y,
          x.r,
          x.notes,
          x.leaf ? 1 : 0,
          x.paged ? 1 : 0,
        );
      const p = this.#q("insert into place values (?,?,?,?,?,?,?,?)");
      for (const [path, r] of map.place)
        p.run(
          path,
          r.topic,
          r.top,
          r.x,
          r.y,
          r.backlinks,
          nids.get(path) ?? null,
          rids.get(path) ?? null,
        );
      const l = this.#q("insert into tlinks values (?,?,?)");
      for (const x of map.links) l.run(x.a, x.b, x.w);
      this.#setMeta("next_id", String(map.nextId));
      this.#setMeta("built", "1");
      this.#setMeta("rid", "1");
      this.#setMeta("gen", String(this.layoutGen + 1));
    })();
  }

  /** Every note's place and the id it carries, for the daily run to look at in one pass. */
  allPlaces(): Map<string, PlaceRec & { nid: string | null }> {
    const out = new Map<string, PlaceRec & { nid: string | null }>();
    for (const r of this.db
      .prepare("select path, topic, top, x, y, bl, nid from place")
      .iterate() as Iterable<{
      path: string;
      topic: number;
      top: number;
      x: number;
      y: number;
      bl: number;
      nid: string | null;
    }>)
      out.set(r.path, {
        topic: r.topic,
        top: r.top,
        x: r.x,
        y: r.y,
        backlinks: r.bl,
        nid: r.nid,
      });
    return out;
  }

  /** A note changes topic or place; the topics it leaves and joins are counted again. */
  move(path: string, at: PlaceRec) {
    const r = this.#q("select topic from place where path = ?").get(path) as
      | { topic: number }
      | undefined;
    if (!r) return;
    this.db.transaction(() => {
      this.#q("update place set topic = ?, top = ?, x = ?, y = ?, bl = ? where path = ?").run(
        at.topic,
        at.top,
        at.x,
        at.y,
        at.backlinks,
        path,
      );
      if (r.topic !== at.topic) {
        this.#count(r.topic, -1);
        this.#count(at.topic, 1);
      }
    })();
  }

  /** A note, or every note under a folder, is now at another path; its topic and place go with it. */
  renamePaths(from: string, to: string): number {
    const rows = this.#q("select path from place where path = ? or substr(path, 1, ?) = ?").all(
      from,
      from.length + 1,
      `${from}/`,
    ) as { path: string }[];
    const set = this.#q("update place set path = ? where path = ?");
    const sig = this.#q("update or replace nbsig set path = ? where path = ?");
    // The map before the last tidy follows too, or undoing the tidy would lose the note's place.
    // prev_place has no key on path, so a row already at the new path (a note since gone) is
    // removed first rather than left beside it (Codex).
    const prevFree = this.#q("delete from prev_place where path = ?");
    const prevMove = this.#q("update prev_place set path = ? where path = ?");
    const prev = {
      run: (next: string, path: string) => (prevFree.run(next), prevMove.run(next, path)),
    };
    let n = 0;
    this.db.transaction(() => {
      for (const { path } of rows) {
        const next = `${to}${path.slice(from.length)}`;
        // A note already at the new path (the map caught up first) is replaced by this one.
        const there = this.#q("select topic from place where path = ?").get(next) as
          | { topic: number }
          | undefined;
        if (there) this.remove(next);
        set.run(next, path);
        sig.run(next, path);
        prev.run(next, path);
        n++;
      }
      if (n > 0) this.bumpGen();
    })();
    return n;
  }

  /** A rename found at a look (not told by a command) is followed in the map before the last tidy too. */
  renamePrevious(from: string, to: string) {
    this.db.transaction(() => {
      this.#q("delete from prev_place where path = ?").run(to);
      this.#q("update prev_place set path = ? where path = ?").run(to, from);
    })();
  }

  /** Links between topics that no longer hold any link are dropped. */
  pruneLinks() {
    this.db.exec("delete from tlinks where w <= 0");
  }

  /** What each note's links looked like at the last look, so the daily run can see which changed. */
  sigs(): Map<string, number> | undefined {
    if (this.#meta("sigs") !== "1") return undefined;
    const out = new Map<string, number>();
    for (const r of this.db.prepare("select path, sig from nbsig").iterate() as Iterable<{
      path: string;
      sig: number;
    }>)
      out.set(r.path, r.sig);
    return out;
  }

  saveSigs(sigs: Map<string, number>) {
    this.db.transaction(() => {
      this.db.exec("delete from nbsig");
      const put = this.#q("insert into nbsig values (?, ?)");
      for (const [p, s] of sigs) put.run(p, s);
      this.#setMeta("sigs", "1");
    })();
  }

  /** Something the sync key and the kept private topics depend on changed: a note was added, taken out, moved or re-placed. */
  bumpGen() {
    this.#setMeta("gen", String(this.layoutGen + 1));
  }

  groupId(): number | undefined {
    return (
      this.#q("select id from topics where kind = 'group' and parent is null").get() as
        | { id: number }
        | undefined
    )?.id;
  }

  /** The farthest east any top-level topic reaches. */
  east(): number {
    return (
      (
        this.#q("select max(x + r) e from topics where parent is null").get() as {
          e: number | null;
        }
      ).e ?? 0
    );
  }

  hasPrevious(): boolean {
    return this.#meta("prev") === "1";
  }

  /** Put the map before the last tidy back. */
  undoTidy(): boolean {
    if (!this.hasPrevious()) return false;
    this.db.transaction(() => {
      this.db.exec(`delete from topics; delete from place; delete from tlinks;
        insert into topics select * from prev_topics; insert or replace into place select * from prev_place;
        insert into tlinks select * from prev_tlinks; delete from prev_topics; delete from prev_place; delete from prev_tlinks;`);
      this.#setMeta("next_id", this.#meta("prev_next_id") ?? String(this.nextId));
      this.#setMeta("prev", "0");
      this.#setMeta("gen", String(this.layoutGen + 1));
    })();
    return true;
  }

  /** Every note in the map with its own id and topic, for matching it to the index. */
  paths(): Map<string, { nid: string | null; topic: number; rid: number | null }> {
    const out = new Map<string, { nid: string | null; topic: number; rid: number | null }>();
    for (const r of this.db
      .prepare("select path, nid, topic, rid from place")
      .iterate() as Iterable<{
      path: string;
      nid: string | null;
      topic: number;
      rid: number | null;
    }>)
      out.set(r.path, { nid: r.nid, topic: r.topic, rid: r.rid });
    return out;
  }

  placeOf(path: string): (PlaceRec & { path: string }) | undefined {
    const r = this.#q("select path, topic, top, x, y, bl from place where path = ?").get(path) as
      | { path: string; topic: number; top: number; x: number; y: number; bl: number }
      | undefined;
    return r
      ? { path: r.path, topic: r.topic, top: r.top, x: r.x, y: r.y, backlinks: r.bl }
      : undefined;
  }

  /** Notes of a leaf topic, most linked first. */
  notesOf(
    topic: number,
    offset: number,
    limit: number,
  ): { path: string; x: number; y: number; bl: number }[] {
    return this.#q(
      "select path, x, y, bl from place where topic = ? order by bl desc, path limit ? offset ?",
    ).all(topic, limit, offset) as { path: string; x: number; y: number; bl: number }[];
  }

  /** The most linked notes under a top-level topic. */
  keyNotes(top: number, limit: number): { path: string; bl: number }[] {
    return this.#q("select path, bl from place where top = ? order by bl desc, path limit ?").all(
      top,
      limit,
    ) as {
      path: string;
      bl: number;
    }[];
  }

  topOfPath(path: string): number | undefined {
    return (
      this.#q("select top from place where path = ?").get(path) as { top: number } | undefined
    )?.top;
  }

  /** Paths under a top-level topic. */
  membersOfTop(top: number): string[] {
    return (
      this.#q("select path from place where top = ? order by path").all(top) as {
        path: string;
      }[]
    ).map((r) => r.path);
  }

  setName(id: number, name: string, source: TopicRec["nameSource"]) {
    this.#q("update topics set name = ?, name_source = ? where id = ?").run(name, source, id);
  }

  /** A note joins a topic: counted in it and every topic above it. */
  add(path: string, at: PlaceRec, nid: string | null, rid: number | null = null) {
    this.db.transaction(() => {
      this.#q("insert or replace into place values (?,?,?,?,?,?,?,?)").run(
        path,
        at.topic,
        at.top,
        at.x,
        at.y,
        at.backlinks,
        nid,
        rid,
      );
      this.#count(at.topic, 1);
      this.bumpGen();
    })();
  }

  remove(path: string) {
    const r = this.#q("select topic from place where path = ?").get(path) as
      | { topic: number }
      | undefined;
    if (!r) return;
    this.db.transaction(() => {
      this.#q("delete from place where path = ?").run(path);
      this.#count(r.topic, -1);
      this.bumpGen();
    })();
  }

  #count(topic: number, by: number) {
    let id: number | null = topic;
    while (id !== null) {
      this.#q("update topics set notes = notes + ? where id = ?").run(by, id);
      id =
        (
          this.#q("select parent from topics where id = ?").get(id) as
            | { parent: number | null }
            | undefined
        )?.parent ?? null;
    }
  }

  addTopic(t: TopicRec) {
    this.#q("insert into topics values (?,?,?,?,?,?,?,?,?,?,?,?)").run(
      t.id,
      t.parent,
      t.kind,
      t.name,
      t.nameSource,
      t.colour,
      t.x,
      t.y,
      t.r,
      t.notes,
      t.leaf ? 1 : 0,
      t.paged ? 1 : 0,
    );
  }

  growTopic(id: number, r: number) {
    this.#q("update topics set r = max(r, ?) where id = ?").run(r, id);
  }

  bumpLink(a: number, b: number, by: number) {
    if (a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    this.#q(
      "insert into tlinks values (?,?,?) on conflict(a, b) do update set w = w + excluded.w",
    ).run(x, y, by);
  }
}
