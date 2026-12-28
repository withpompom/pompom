// The vault as it was: which notes and links there were on any day, read from the vault's history
// once, oldest first, and then a commit at a time (the time slider, docs/graph-plan.md section 9).
// Kept in graph-past.sqlite in the cache as spans rather than snapshots: each version of a note,
// each link as written and each link between two notes, from the commit that began it to the one
// that ended it, so any day is one query. Losing the file loses nothing: it is read again.
//
// Links are kept as written and resolved again whenever a name they could reach appears, goes or
// moves, so `[[B]]` written long before B existed becomes a link the day B is made.
//
// Privacy (rule 8): a past note may be shown outside Pompom's own screens only when the version
// shown was public when saved (its commit's privacy record; none is unknown) and the note it became
// is public now. Which note it became is followed only where that can be shown: a move Pompom
// recorded, or the same note id on both sides. Anything else starts a new line of descent, so an
// older version is never shown under a note that only took its path. Those routes are answered
// only from history read up to the branch as it is, and only for notes whose text is still the
// text read. One case git cannot tell: a note moved away and an identical copy left at its path
// reads as the same note there, as it does for history's own versions.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { VaultHistory, WalkedCommit } from "../history/history.ts";
import { joinRecords, type PrivacyRecord } from "../history/privacy-records.ts";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote, titleOf } from "../markdown/parse.ts";
import { privateDatabase, readableDatabase } from "../platform/private.ts";
import { inPrivateFolder, type Privacy } from "../privacy/classify.ts";
import { decodeUrlPath } from "../vault/paths.ts";

export const PAST_FILE = "graph-past.sqlite";
/**
 * Changes whenever the tables do, or what the parser reads in a past note. 3 (19 December 2026): the
 * links after a bare address that Chinese punctuation ends (markdown/address-end.ts).
 */
const SCHEMA_VERSION = 3;

const SCHEMA = `
create table if not exists meta(k text primary key, v text);
create table if not exists commits(seq integer primary key, id text not null, at real not null,
  upto real not null, rec text not null default '', mv text not null default '');
create index if not exists commits_upto on commits(upto);
create table if not exists notes(row integer primary key, nid integer not null, sid integer not null,
  path text not null, title text not null, aliases text not null, rid text, saved integer not null,
  p text, from_seq integer not null, to_seq integer);
create index if not exists notes_from on notes(from_seq);
create index if not exists notes_alive on notes(nid) where to_seq is null;
create index if not exists notes_saved on notes(saved);
create index if not exists notes_sid on notes(sid);
create table if not exists lines(sid integer primary key, tip text not null, hash text not null,
  ok integer not null);
create index if not exists lines_tip on lines(tip);
create index if not exists lines_hidden on lines(ok) where ok = 0;
create index if not exists lines_ok on lines(ok) where ok = 1;
create table if not exists links(row integer primary key, nid integer not null, target text not null,
  md integer not null, from_seq integer not null, to_seq integer);
create index if not exists links_nid on links(nid);
create table if not exists edges(row integer primary key, a integer not null, b integer not null,
  from_seq integer not null, to_seq integer);
create index if not exists edges_from on edges(from_seq);
`;

const isNote = (p: string) => /\.md$/i.test(p);
/** A note larger than this is not parsed: it is kept with no links. */
const MAX_PARSE = 4 * 1024 * 1024;
/** A commit this new with no privacy record is left for the next read: its record is on the way. */
const RECORD_WAIT_MS = 2 * 60_000;
/** How many notes' text to read from git at a time. */
const PARSE_BATCH = 200;
/** How long to parse before handing control back. */
const PARSE_SLICE_MS = 15;
/** Commits applied in one transaction. */
const CHUNK = 200;

/** What a note's text gives the past graph. */
interface Read {
  title: string;
  aliases: string[];
  id: string | null;
  /** The text's sha256, as the index keeps it, to tell the note at a path now from an older one. */
  hash: string;
  /** Each link as written, once: "1" for a markdown link or "0", then a NUL, then its target. */
  links: string[];
}

interface Live {
  nid: number;
  sid: number;
  row: number;
  path: string;
  aliases: string[];
  rid: string | null;
  hash: string;
  /** Link as written → its row. */
  links: Map<string, number>;
  /** Note it links to → that link's row. */
  out: Map<number, number>;
}

const sig = (md: boolean, target: string) => `${md ? 1 : 0}\0${target}`;
const unsig = (s: string) => ({ md: s[0] === "1", target: s.slice(2) });
/** The name a link looks for; a markdown link's target is a URL, so it is decoded first. */
const keyOfLink = (s: string) => {
  const { md, target } = unsig(s);
  return LinkResolver.keyOf(md ? decodeUrlPath(target) : target);
};
const keysOf = (sigs: Iterable<string>) => {
  const out = new Set<string>();
  for (const s of sigs) out.add(keyOfLink(s));
  return out;
};

function readNote(path: string, bytes: Buffer | undefined): Read {
  if (!bytes || bytes.length > MAX_PARSE)
    return { title: titleOf(path), aliases: [], id: null, hash: "", links: [] };
  const text = bytes.toString("utf8");
  const n = parseNote(path, text);
  const hash = createHash("sha256").update(text).digest("hex");
  const links = new Set<string>();
  for (const l of n.links) if (l.target.trim()) links.add(sig(l.source === "markdown", l.target));
  return { title: n.title, aliases: n.aliases, id: n.id ?? null, hash, links: [...links] };
}

/** How private a path was in a commit, from its record: null when the commit has none yet. */
function privacyIn(record: PrivacyRecord | null, path: string): Privacy | null {
  if (inPrivateFolder(path)) return "private";
  if (!record) return null;
  return record.files[path]?.p ?? "unknown";
}

/** The moves a record names, as one string, to tell when they change. */
const movesKey = (record: PrivacyRecord | null) =>
  record?.moves?.length ? JSON.stringify([...record.moves].map((m) => m.join("\0")).sort()) : "";

function parseRecord(bytes: Buffer | undefined): PrivacyRecord | null {
  if (!bytes) return null;
  try {
    const r = JSON.parse(bytes.toString("utf8"));
    return r && r.v === 1 && typeof r.files === "object" ? (r as PrivacyRecord) : null;
  } catch {
    return null;
  }
}

/** The notes and links alive in memory while reading, as of the last commit read. */
class State {
  readonly byNid = new Map<number, Live>();
  readonly byPath = new Map<string, number>();
  /** A link's key (the name it looks for) → the notes with a link under it. */
  readonly byKey = new Map<string, Set<number>>();
  readonly resolver = new LinkResolver([], []);
  /** A note id (the `id` property) → the notes alive with it. */
  readonly byId = new Map<string, Set<number>>();
  nextNid = 1;
  nextSid = 1;

  setRid(live: Live, id: string | null) {
    if (live.rid !== null) {
      const set = this.byId.get(live.rid);
      set?.delete(live.nid);
      if (set?.size === 0) this.byId.delete(live.rid);
    }
    live.rid = id;
    if (id !== null) {
      const set = this.byId.get(id) ?? new Set<number>();
      set.add(live.nid);
      this.byId.set(id, set);
    }
  }

  put(live: Live) {
    this.byNid.set(live.nid, live);
    this.byPath.set(live.path, live.nid);
    const id = live.rid;
    live.rid = null;
    this.setRid(live, id);
    this.resolver.addNote({ path: live.path, aliases: live.aliases, headings: [], blockIds: [] });
  }

  take(path: string): Live | undefined {
    const nid = this.byPath.get(path);
    if (nid === undefined) return undefined;
    const live = this.byNid.get(nid) as Live;
    this.byPath.delete(path);
    this.byNid.delete(nid);
    this.resolver.removeFile(path);
    const id = live.rid;
    this.setRid(live, null);
    live.rid = id;
    return live;
  }

  index(nid: number, add: Set<string>, drop: Set<string>) {
    for (const k of drop) {
      const set = this.byKey.get(k);
      set?.delete(nid);
      if (set?.size === 0) this.byKey.delete(k);
    }
    for (const k of add) {
      const set = this.byKey.get(k) ?? new Set<number>();
      set.add(nid);
      this.byKey.set(k, set);
    }
  }
}

/** Whether a route outside Pompom's screens may see the note at a path now, as far as the index says. */
/**
 * A note's lines that may be seen, hidden: through `lines_tip`. Left to itself SQLite reads the
 * partial index `lines_ok` instead, every line that may be seen once per hidden note, which held
 * the server for 26 seconds on a first start at 100,000 notes (Stream D's profile, 1 November 2026).
 */
export const HIDE_LINES = "update lines indexed by lines_tip set ok = 0 where tip = ? and ok = 1";

const seen = (path: string, hidden: Set<string>, known: (path: string) => boolean) =>
  !inPrivateFolder(path) && !hidden.has(path) && known(path);

/** The names a note can be found under, as link keys: its file name and its aliases. */
const namesOf = (path: string, aliases: string[]) => [
  LinkResolver.keyOf(path),
  ...aliases.map((a) => LinkResolver.keyOf(a)),
];

export interface PastNote {
  /** Which note this is across renames, as Pompom's own screens follow it. */
  nid: number;
  path: string;
  title: string;
  /** Where it is now; null if it has since been deleted. */
  now: string | null;
  /** Private or not known to be public, then or now. */
  private: boolean;
  /** The commit that saved the version shown, to open it; null for routes outside Pompom's screens. */
  version: string | null;
}

export interface PastDay {
  /** The last commit read at or before the moment, or 0 before any. */
  seq: number;
  notes: PastNote[];
  /** Pairs of note ids (`nid`). */
  links: [number, number][];
}

export interface PastProgress {
  /** Every commit up to the tip has been read. */
  done: boolean;
  /** When the last commit read was made, or null before any. */
  through: number | null;
  /** When the first commit was made, or null when there is none yet. */
  began: number | null;
}

/** A candidate for routes outside Pompom's screens: public when saved, its note public now. */
export interface ScopedRow {
  nid: number;
  path: string;
  title: string;
  aliases: string[];
  /** The commit that began this version, to find the links written in it. */
  seq: number;
  /** When the commits that began and ended it were made; null while it lasts. */
  from: number;
  to: number | null;
  tip: string;
  /** The text the line's note had at the last commit read. */
  tipHash: string;
}

/**
 * The commit the vault's branch is at, read from git's own files (no git is run): null when it
 * cannot be told.
 */
export function branchTip(root: string): string | null {
  const dir = join(root, ".git");
  try {
    const loose = readFileSync(join(dir, "refs/heads/main"), "utf8").trim();
    if (/^[0-9a-f]{40}$/.test(loose)) return loose;
  } catch {
    // Packed, perhaps.
  }
  try {
    for (const line of readFileSync(join(dir, "packed-refs"), "utf8").split("\n")) {
      const m = /^([0-9a-f]{40}) refs\/heads\/main$/.exec(line.trim());
      if (m) return m[1] as string;
    }
  } catch {
    // None.
  }
  return null;
}

/** What routes outside Pompom's screens are answered from. */
export interface ScopedPast {
  notes: ScopedRow[];
  links: ScopedLinkRow[];
}

export interface ScopedLinkRow {
  nid: number;
  md: boolean;
  target: string;
  /** The commits that began and ended it: a link belongs to the versions of its note in between. */
  from: number;
  to: number | null;
}

/**
 * What was in memory when a process last read, kept for its next read so one more commit costs
 * one commit: by file, for the reading it belongs to and the commit it is at.
 */
const kept = new Map<string, { at: string; st: State }>();

export class PastGraph {
  readonly db: Database.Database;
  readonly #file: string;

  constructor(cacheDir: string, o: { readOnly?: true } = {}) {
    this.#file = join(cacheDir, PAST_FILE);
    if (o.readOnly) {
      this.db = new Database(readableDatabase(this.#file), {
        readonly: true,
        fileMustExist: true,
        timeout: 5000,
      });
      return;
    }
    this.db = new Database(privateDatabase(this.#file));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    // Kept in another shape before: read again from history.
    if (this.db.pragma("user_version", { simple: true }) !== SCHEMA_VERSION)
      this.db.transaction(() => {
        for (const t of ["meta", "commits", "notes", "lines", "links", "edges"])
          this.db.exec(`drop table if exists ${t}`);
        this.db.exec(SCHEMA);
        this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
      })();
  }

  /** The past as last read, for a route that only reads: null when it has never been read. */
  static peek(cacheDir: string): PastGraph | null {
    if (!existsSync(join(cacheDir, PAST_FILE))) return null;
    try {
      const pg = new PastGraph(cacheDir, { readOnly: true });
      try {
        pg.db.prepare("select 1 from lines limit 1").get();
        // Read by an older reader of notes: as if never read, until a route that writes reads it.
        if (pg.db.pragma("user_version", { simple: true }) === SCHEMA_VERSION) return pg;
        pg.close();
        return null;
      } catch {
        pg.close();
        return null;
      }
    } catch {
      return null;
    }
  }

  close() {
    this.db.close();
  }

  #meta(k: string): string | undefined {
    return (this.db.prepare("select v from meta where k = ?").get(k) as { v: string } | undefined)
      ?.v;
  }

  #setMeta(k: string, v: string) {
    this.db
      .prepare("insert into meta(k, v) values (?, ?) on conflict(k) do update set v = excluded.v")
      .run(k, v);
  }

  /** The last commit read, or null before any. */
  get tip(): string | null {
    return this.#meta("tip") || null;
  }

  /** History has been read to its tip at least once since it began (or since it was rewritten). */
  get readOnce(): boolean {
    return this.#meta("read-once") === "1";
  }

  /** Changes whenever what routes outside Pompom's screens may see of the past changes. */
  get publicGen(): string {
    return `${this.#meta("epoch") ?? ""}:${this.#meta("pubgen") ?? ""}`;
  }

  progress(): PastProgress {
    const first = this.db.prepare("select at from commits where seq = 1").get() as
      | { at: number }
      | undefined;
    const last = this.db.prepare("select upto from commits order by seq desc limit 1").get() as
      | { upto: number }
      | undefined;
    return {
      done: this.#meta("done") === "1",
      through: last?.upto ?? null,
      began: first?.at ?? null,
    };
  }

  /** The last commit read made before a moment (the end of a day, exclusive): 0 before the first. */
  seqAt(at: number): number {
    const r = this.db.prepare("select max(seq) s from commits where upto < ?").get(at) as {
      s: number | null;
    };
    return r.s ?? 0;
  }

  /** Which reading the file holds and the commit it is at: changes whenever either does. */
  #at(): string {
    let epoch = this.#meta("epoch");
    if (!epoch) {
      epoch = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      this.#setMeta("epoch", epoch);
    }
    return `${epoch}:${this.tip ?? ""}`;
  }

  #state(): State {
    const k = kept.get(this.#file);
    if (k && k.at === this.#at()) return k.st;
    kept.delete(this.#file);
    return this.#load();
  }

  #load(): State {
    const st = new State();
    st.nextNid = Number(this.#meta("nid") ?? 1);
    st.nextSid = Number(this.#meta("sid") ?? 1);
    for (const r of this.db
      .prepare(
        "select n.row, n.nid, n.sid, n.path, n.aliases, n.rid, coalesce(l.hash, '') hash from notes n left join lines l on l.sid = n.sid where n.to_seq is null",
      )
      .all() as {
      row: number;
      nid: number;
      sid: number;
      path: string;
      aliases: string;
      rid: string | null;
      hash: string;
    }[])
      st.put({
        nid: r.nid,
        sid: r.sid,
        row: r.row,
        path: r.path,
        aliases: JSON.parse(r.aliases) as string[],
        rid: r.rid,
        hash: r.hash,
        links: new Map(),
        out: new Map(),
      });
    for (const r of this.db
      .prepare("select row, nid, target, md from links where to_seq is null")
      .all() as { row: number; nid: number; target: string; md: number }[])
      st.byNid.get(r.nid)?.links.set(sig(r.md === 1, r.target), r.row);
    for (const live of st.byNid.values()) st.index(live.nid, keysOf(live.links.keys()), new Set());
    for (const r of this.db.prepare("select row, a, b from edges where to_seq is null").all() as {
      row: number;
      a: number;
      b: number;
    }[])
      st.byNid.get(r.a)?.out.set(r.b, r.row);
    return st;
  }

  /**
   * Read the commits made since the last look, oldest first; all of them again if history was
   * rewritten (`pompom forget`), or when a commit read without its privacy record turns out to
   * have recorded moves. `pause` runs between chunks, so a server can let other work in; a
   * failure part way keeps what was read, and the next call reads on. `hidden` gives the notes a
   * route outside Pompom's screens may not see now (private, or not known to be public) and
   * `known` whether the index has a note at a path, for the lines those routes are answered from;
   * each such route still checks every note against its own scope and the index's text.
   */
  async sync(
    history: VaultHistory,
    o: {
      hidden: () => Set<string>;
      known?: (path: string) => boolean;
      pause?: () => Promise<void>;
      now?: number;
    },
  ): Promise<{ read: number; restarted: boolean; done: boolean; raced?: true }> {
    const now = o.now ?? Date.now();
    const known = o.known ?? (() => true);
    let read = 0;
    let restarted = false;
    let hiddenNow: Set<string> | undefined;
    const hidden = () => {
      hiddenNow ??= o.hidden();
      return hiddenNow;
    };
    for (let races = 0; ; ) {
      let listing = await this.#records(history);
      const replay = (await this.#refresh(history, listing)) === "replay";
      const from = this.tip;
      /** The commit the walk starts after. */
      let base = from;
      let walked = replay ? null : await history.walk(from);
      if (walked === null) {
        restarted = true;
        base = null;
        walked = await history.walk(null);
        if (walked === null) break;
        kept.delete(this.#file);
        this.db.transaction(() => {
          // What outside routes see changes, and its count goes on, never back to a value it had.
          const gen = Number(this.#meta("pubgen") ?? 0);
          this.db.exec(
            "delete from meta; delete from commits; delete from notes; delete from links; delete from edges; delete from lines;",
          );
          this.#setMeta("pubgen", String(gen + 1));
        })();
      }
      // Stop before a commit so new that its privacy record may still be being written.
      let commits = walked.commits;
      // A commit dated ahead of this clock is not waited for: it may be years ahead.
      const waitingIn = (records: Map<string, string[]>) =>
        commits.findIndex(
          (c) => !records.has(c.commit) && now - c.at >= 0 && now - c.at < RECORD_WAIT_MS,
        );
      let waiting = waitingIn(listing);
      // The records were listed before the walk: a commit made between, its record written just
      // after it, is looked for once more, so a vault saved every few seconds is still read to
      // its tip rather than always one commit short.
      if (waiting !== -1) {
        listing = await this.#records(history);
        waiting = waitingIn(listing);
      }
      if (waiting !== -1) commits = commits.slice(0, waiting);
      const st = this.#state();
      let raced = false;
      let expect = this.tip;
      // Another process read on between the walk and now: walk again from where it got to.
      if (expect !== base) {
        if (++races >= 4) return { read, restarted, done: false, raced: true };
        continue;
      }
      for (let i = 0; i < commits.length; i += CHUNK) {
        if (i > 0) await o.pause?.();
        const chunk = commits.slice(i, i + CHUNK);
        const reads = await this.#readAll(history, chunk);
        const records = await this.#recordsFor(
          history,
          chunk.map((c) => c.commit),
          listing,
        );
        // Kept again only once the chunk is in: a failure part way leaves it to be loaded afresh.
        kept.delete(this.#file);
        const ok = this.db
          .transaction(() => {
            // Another process read on first: start again from where it got to.
            if (this.tip !== expect) return false;
            let seq =
              (this.db.prepare("select max(seq) s from commits").get() as { s: number | null }).s ??
              0;
            let upto =
              (
                this.db.prepare("select upto from commits where seq = ?").get(seq) as
                  | { upto: number }
                  | undefined
              )?.upto ?? Number.NEGATIVE_INFINITY;
            const touched = new Set<number>();
            for (const c of chunk) {
              seq++;
              upto = Math.max(upto, c.at);
              const rec = records.get(c.commit) ?? null;
              this.db
                .prepare(
                  "insert into commits(seq, id, at, upto, rec, mv) values (?, ?, ?, ?, ?, ?)",
                )
                .run(
                  seq,
                  c.commit,
                  c.at,
                  upto,
                  (listing.get(c.commit) ?? []).join(","),
                  movesKey(rec),
                );
              this.#apply(st, c, seq, rec, reads, touched);
            }
            this.#lines(st, touched, hidden(), known);
            const last = chunk.at(-1) as WalkedCommit;
            this.#setMeta("tip", last.commit);
            this.#setMeta("nid", String(st.nextNid));
            this.#setMeta("sid", String(st.nextSid));
            return this.#at();
          })
          .immediate();
        if (ok === false) {
          raced = true;
          break;
        }
        expect = (chunk.at(-1) as WalkedCommit).commit;
        kept.set(this.#file, { at: ok, st });
        read += chunk.length;
      }
      if (raced) {
        if (++races >= 4) return { read, restarted, done: false, raced: true };
        continue;
      }
      const done = expect === walked.tip || (walked.tip === null && read === 0);
      if (done !== (this.#meta("done") === "1")) this.#setMeta("done", done ? "1" : "0");
      if (done && !this.readOnce) this.#setMeta("read-once", "1");
      break;
    }
    this.#flip(hidden(), known);
    return { read, restarted, done: this.#meta("done") === "1" };
  }

  /** Commit → its record blobs, as the records stand now; none if they cannot be read. */
  async #records(history: VaultHistory): Promise<Map<string, string[]>> {
    try {
      return await history.privacy.listing();
    } catch {
      return new Map();
    }
  }

  async #recordsFor(
    history: VaultHistory,
    commits: string[],
    listing: Map<string, string[]>,
  ): Promise<Map<string, PrivacyRecord | null>> {
    const blobs = await history.blobs(commits.flatMap((c) => listing.get(c) ?? []));
    const out = new Map<string, PrivacyRecord | null>();
    for (const c of commits) {
      const ids = listing.get(c);
      if (ids?.length) out.set(c, joinRecords(ids.map((b) => parseRecord(blobs.get(b)))));
    }
    return out;
  }

  /**
   * Records written or joined since the commits were read: their versions' privacy, again. A
   * commit read without a record whose record names moves was read without them: "replay".
   */
  async #refresh(
    history: VaultHistory,
    listing: Map<string, string[]>,
  ): Promise<boolean | "replay"> {
    const stale = (
      this.db.prepare("select seq, id, rec, mv from commits").all() as {
        seq: number;
        id: string;
        rec: string;
        mv: string;
      }[]
    ).filter((c) => (listing.get(c.id) ?? []).join(",") !== c.rec);
    if (!stale.length) return false;
    const records = await this.#recordsFor(
      history,
      stale.map((c) => c.id),
      listing,
    );
    // Moves other than those the commit was read with: what it renamed must be read again.
    if (stale.some((c) => movesKey(records.get(c.id) ?? null) !== c.mv)) return "replay";
    this.db.transaction(() => {
      let bump = false;
      const rows = this.db.prepare("select row, path, sid, p from notes where saved = ?");
      const set = this.db.prepare("update notes set p = ? where row = ?");
      const mark = this.db.prepare("update commits set rec = ? where seq = ?");
      const shown = this.db.prepare("select ok from lines where sid = ?");
      for (const c of stale) {
        const rec = records.get(c.id) ?? null;
        for (const r of rows.all(c.seq) as {
          row: number;
          path: string;
          sid: number;
          p: Privacy | null;
        }[]) {
          const p = privacyIn(rec, r.path);
          if (p === r.p) continue;
          set.run(p, r.row);
          // Only a version becoming, or ceasing to be, public changes what may be seen.
          if (
            (p === "public" || r.p === "public") &&
            (shown.get(r.sid) as { ok: number } | undefined)?.ok === 1
          )
            bump = true;
        }
        mark.run((listing.get(c.id) ?? []).join(","), c.seq);
      }
      if (bump) this.#bump();
    })();
    return true;
  }

  /** The text of every note the chunk adds, changes or moves, read as the past graph needs it. */
  async #readAll(history: VaultHistory, chunk: WalkedCommit[]): Promise<Map<string, Read>> {
    const wanted = new Map<string, string>();
    for (const c of chunk)
      for (const x of c.changes)
        if (x.kind !== "delete" && isNote(x.path) && x.now)
          wanted.set(`${x.now}\0${x.path}`, x.now);
    const out = new Map<string, Read>();
    const entries = [...wanted];
    let slice = performance.now();
    for (let i = 0; i < entries.length; i += PARSE_BATCH) {
      const part = entries.slice(i, i + PARSE_BATCH);
      const blobs = await history.blobs([...new Set(part.map((e) => e[1]))]);
      for (const [key, blob] of part) {
        const path = key.slice(key.indexOf("\0") + 1);
        out.set(key, readNote(path, blobs.get(blob)));
        // Parsing is the slow part: let whatever else is waiting run.
        if (performance.now() - slice > PARSE_SLICE_MS) {
          await new Promise((r) => setImmediate(r));
          slice = performance.now();
        }
      }
    }
    return out;
  }

  #apply(
    st: State,
    c: WalkedCommit,
    seq: number,
    rec: PrivacyRecord | null,
    reads: Map<string, Read>,
    /** Every line of descent a version began or ended on. */
    touched: Set<number>,
  ) {
    const db = this.db;
    const insNote = db.prepare(
      "insert into notes(nid, sid, path, title, aliases, rid, saved, p, from_seq) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const endNote = db.prepare("update notes set to_seq = ? where row = ?");
    const insLink = db.prepare("insert into links(nid, target, md, from_seq) values (?, ?, ?, ?)");
    const endLink = db.prepare("update links set to_seq = ? where row = ?");
    const insEdge = db.prepare("insert into edges(a, b, from_seq) values (?, ?, ?)");
    const endEdge = db.prepare("update edges set to_seq = ? where row = ?");
    const readOf = (path: string, blob: string | undefined) =>
      reads.get(`${blob}\0${path}`) ?? {
        title: titleOf(path),
        aliases: [],
        id: null,
        hash: "",
        links: [],
      };

    /** Names that appeared, went or moved: every link under one is resolved again. */
    const names = new Set<string>();
    /** Notes whose own links are resolved again. */
    const dirty = new Set<number>();

    const version = (live: Live, r: Read) => {
      touched.add(live.sid);
      live.hash = r.hash;
      live.row = Number(
        insNote.run(
          live.nid,
          live.sid,
          live.path,
          r.title,
          JSON.stringify(r.aliases),
          r.id,
          seq,
          privacyIn(rec, live.path),
          seq,
        ).lastInsertRowid,
      );
    };
    const setLinks = (live: Live, r: Read) => {
      const before = new Set(live.links.keys());
      const after = new Set(r.links);
      for (const s of before)
        if (!after.has(s)) {
          endLink.run(seq, live.links.get(s));
          live.links.delete(s);
        }
      for (const s of after)
        if (!before.has(s)) {
          const { md, target } = unsig(s);
          live.links.set(s, Number(insLink.run(live.nid, target, md ? 1 : 0, seq).lastInsertRowid));
        }
      const was = keysOf(before);
      const now = keysOf(after);
      st.index(
        live.nid,
        new Set([...now].filter((k) => !was.has(k))),
        new Set([...was].filter((k) => !now.has(k))),
      );
    };
    const end = (live: Live) => {
      touched.add(live.sid);
      endNote.run(seq, live.row);
      for (const row of live.links.values()) endLink.run(seq, row);
      for (const row of live.out.values()) endEdge.run(seq, row);
      st.index(live.nid, new Set(), keysOf(live.links.keys()));
      for (const k of namesOf(live.path, live.aliases)) names.add(k);
    };
    const add = (path: string, blob: string | undefined) => {
      const r = readOf(path, blob);
      const live: Live = {
        nid: st.nextNid++,
        sid: st.nextSid++,
        row: 0,
        path,
        aliases: r.aliases,
        rid: r.id,
        hash: r.hash,
        links: new Map(),
        out: new Map(),
      };
      version(live, r);
      st.put(live);
      setLinks(live, r);
      for (const k of namesOf(path, r.aliases)) names.add(k);
      dirty.add(live.nid);
    };

    // A recorded move whose source or destination appears in another move too says nothing sure.
    const recorded = rec?.moves ?? [];
    const sure = recorded.filter(
      ([a, b]) =>
        recorded.filter(([x, y]) => x === a && y !== b).length === 0 &&
        recorded.filter(([x, y]) => y === b && x !== a).length === 0,
    );
    const moves = new Set(sure.map(([a, b]) => `${a}\0${b}`));
    /**
     * Made by Pompom itself, which records every move it makes (not another app's changes, nor a
     * record made late), and with no move it recorded unclear.
     */
    const trusted =
      rec !== null &&
      !rec.late &&
      c.author.toLowerCase() !== "another app" &&
      sure.length === recorded.length;
    const paths = new Set<string>();
    for (const x of c.changes) {
      paths.add(x.path);
      if (x.from) paths.add(x.from);
    }
    const renames: { from: string; to: string; now: string | undefined; certain: boolean }[] = [];
    const deletes = new Map<string, WalkedCommit["changes"][number]>();
    const adds = new Map<string, WalkedCommit["changes"][number]>();
    const changes: WalkedCommit["changes"] = [];
    for (const x of c.changes) {
      if (x.kind === "rename") {
        const from = x.from as string;
        if (isNote(from) && isNote(x.path))
          renames.push({ from, to: x.path, now: x.now, certain: moves.has(`${from}\0${x.path}`) });
        else if (isNote(from)) deletes.set(from, x);
        else if (isNote(x.path)) adds.set(x.path, x);
      } else if (!isNote(x.path)) continue;
      else if (x.kind === "delete") deletes.set(x.path, x);
      else if (x.kind === "add") adds.set(x.path, x);
      else changes.push(x);
    }
    // The moves Pompom recorded stand over git's guesses: a move git saw as a deletion and an
    // addition (the text changed a lot), and two notes swapping names, which git sees as two edits.
    for (const [a, b] of sure) {
      if (!isNote(a) || !isNote(b) || renames.some((r) => r.from === a && r.to === b)) continue;
      let now: string | undefined;
      const added = adds.get(b);
      const changed = changes.findIndex((x) => x.path === b);
      const paired = renames.findIndex((r) => r.to === b);
      if (added) {
        now = added.now;
        adds.delete(b);
      } else if (changed !== -1) {
        now = changes[changed]?.now;
        changes.splice(changed, 1);
      } else if (paired !== -1) {
        // Git paired the new path with another note, which was then deleted.
        const other = renames.splice(paired, 1)[0] as (typeof renames)[number];
        now = other.now;
        deletes.set(other.from, { kind: "delete", path: other.from });
      } else continue;
      // Git paired the old path with somewhere else: that is a note of its own.
      for (let k = renames.length - 1; k >= 0; k--) {
        const r = renames[k] as (typeof renames)[number];
        if (r.from !== a) continue;
        renames.splice(k, 1);
        adds.set(r.to, { kind: "add", path: r.to, ...(r.now ? { now: r.now } : {}) });
      }
      deletes.delete(a);
      renames.push({ from: a, to: b, now, certain: true });
    }

    // A note id follows a note only when nothing else in the commit or the vault carries it.
    const idsHere = new Map<string, number>();
    for (const x of [...adds.values(), ...changes])
      if (x.path) {
        const id = readOf(x.path, x.now).id;
        if (id !== null) idsHere.set(id, (idsHere.get(id) ?? 0) + 1);
      }
    for (const r of renames) {
      const id = readOf(r.to, r.now).id;
      if (id !== null) idsHere.set(id, (idsHere.get(id) ?? 0) + 1);
    }
    const unique = (id: string | null, nid: number) =>
      id !== null &&
      (idsHere.get(id) ?? 0) <= 1 &&
      [...(st.byId.get(id) ?? [])].every((n) => n === nid);
    // A note deleted at one path and added at another with the same id, git not pairing them.
    for (const d of [...deletes.keys()]) {
      const nid = st.byPath.get(d);
      const live = nid === undefined ? undefined : st.byNid.get(nid);
      if (!live || live.rid === null) continue;
      const same = [...adds].filter(([p, x]) => readOf(p, x.now).id === live.rid);
      const only = same[0];
      if (same.length !== 1 || !only || !unique(live.rid, live.nid)) continue;
      deletes.delete(d);
      adds.delete(only[0]);
      renames.push({ from: d, to: only[0], now: only[1].now, certain: true });
    }

    // Renames: every moved note lifted first, so two notes swapping names each keep their own.
    const lifted = renames.map((r) => ({ r, live: st.take(r.from) }));
    // A note still at a path another moves onto, not itself moved away: it is gone.
    for (const { r } of lifted) {
      const there = st.take(r.to);
      if (there) end(there);
    }
    for (const { r, live } of lifted) {
      if (!live) {
        add(r.to, r.now);
        continue;
      }
      for (const k of namesOf(live.path, live.aliases)) names.add(k);
      const read = readOf(r.to, r.now);
      // The same note only where that can be shown; git's guess alone keeps it for Pompom's screens.
      const same = r.certain || (read.id === live.rid && unique(read.id, live.nid));
      if (!same) {
        touched.add(live.sid);
        live.sid = st.nextSid++;
      }
      endNote.run(seq, live.row);
      live.path = r.to;
      live.aliases = read.aliases;
      live.rid = read.id;
      version(live, read);
      st.put(live);
      setLinks(live, read);
      for (const k of namesOf(live.path, read.aliases)) names.add(k);
      dirty.add(live.nid);
    }
    for (const path of deletes.keys()) {
      const live = st.take(path);
      if (live) end(live);
    }
    for (const [path, x] of adds) {
      if (st.byPath.has(path)) changes.push(x);
      else add(path, x.now);
    }
    for (const x of changes) {
      const nid = st.byPath.get(x.path);
      if (nid === undefined) {
        add(x.path, x.now);
        continue;
      }
      const live = st.byNid.get(nid) as Live;
      const read = readOf(x.path, x.now);
      if (live.rid !== null && read.id !== null && live.rid !== read.id) {
        // Another note, by its id, now at this path.
        st.take(x.path);
        end(live);
        add(x.path, x.now);
        continue;
      }
      // Changed alongside other files with no move recorded and no id to follow: a note moved
      // elsewhere and a new one put at its path look just like this, so the descent breaks.
      // Pompom records every move it makes, so its own commits need no more.
      const kept = trusted || (read.id === live.rid && unique(read.id, live.nid));
      if (!kept && [...paths].some((t) => t !== x.path)) {
        touched.add(live.sid);
        live.sid = st.nextSid++;
      }
      endNote.run(seq, live.row);
      if (JSON.stringify(read.aliases) !== JSON.stringify(live.aliases)) {
        for (const a of [...live.aliases, ...read.aliases]) names.add(LinkResolver.keyOf(a));
        st.resolver.removeNote(live.path);
        live.aliases = read.aliases;
        st.resolver.addNote({ path: live.path, aliases: live.aliases, headings: [], blockIds: [] });
      }
      st.setRid(live, read.id);
      version(live, read);
      setLinks(live, read);
      dirty.add(live.nid);
    }

    // Resolve again every link that could now reach somewhere else.
    for (const k of names) for (const nid of st.byKey.get(k) ?? []) dirty.add(nid);
    for (const nid of dirty) {
      const live = st.byNid.get(nid);
      if (!live) continue;
      const out = new Set<number>();
      for (const s of live.links.keys()) {
        const { md, target } = unsig(s);
        const r = st.resolver.resolveTarget(target, live.path, md);
        if (!r.to || r.to === live.path) continue;
        const to = st.byPath.get(r.to);
        if (to !== undefined) out.add(to);
      }
      for (const [to, row] of live.out)
        if (!out.has(to)) {
          endEdge.run(seq, row);
          live.out.delete(to);
        }
      for (const to of out)
        if (!live.out.has(to))
          live.out.set(to, Number(insEdge.run(live.nid, to, seq).lastInsertRowid));
    }
  }

  /** What routes outside Pompom's screens may see of the past changed. */
  #bump() {
    this.#setMeta("pubgen", String(Number(this.#meta("pubgen") ?? 0) + 1));
  }

  /**
   * Each line of descent alive now, with the note it reached and whether routes outside Pompom's
   * screens may see that note: kept for the lines a chunk touched, so the cost follows the change.
   */
  #lines(st: State, touched: Set<number>, hidden: Set<string>, known: (path: string) => boolean) {
    if (!touched.size) return;
    const at = new Map<number, Live>();
    for (const live of st.byNid.values()) if (touched.has(live.sid)) at.set(live.sid, live);
    const get = this.db.prepare("select tip, ok from lines where sid = ?");
    const put = this.db.prepare(
      "insert into lines(sid, tip, hash, ok) values (?, ?, ?, ?) on conflict(sid) do update set tip = excluded.tip, hash = excluded.hash, ok = excluded.ok",
    );
    const drop = this.db.prepare("delete from lines where sid = ?");
    let bump = false;
    for (const sid of touched) {
      const was = get.get(sid) as { tip: string; ok: number } | undefined;
      const live = at.get(sid);
      if (live === undefined) {
        if (was) drop.run(sid);
        if (was?.ok === 1) bump = true;
        continue;
      }
      const tip = live.path;
      const ok = seen(tip, hidden, known) ? 1 : 0;
      put.run(sid, tip, live.hash, ok);
      // A version begun or ended on a line that may be seen changes what may be seen.
      if (ok === 1 || was?.ok === 1) bump = true;
    }
    if (bump) this.#bump();
  }

  /** Lines whose note became hidden or shown since: the cost follows the hidden notes alone. */
  #flip(hidden: Set<string>, known: (path: string) => boolean) {
    this.db.transaction(() => {
      let bump = false;
      const hide = this.db.prepare(HIDE_LINES);
      for (const path of hidden) if (hide.run(path).changes) bump = true;
      const show = this.db.prepare("update lines set ok = 1 where sid = ?");
      for (const r of this.db.prepare("select sid, tip from lines where ok = 0").all() as {
        sid: number;
        tip: string;
      }[])
        if (seen(r.tip, hidden, known)) {
          show.run(r.sid);
          bump = true;
        }
      if (bump) this.#bump();
    })();
  }

  /** Every note and link on the day a commit made, as Pompom's own screens show them. */
  day(seq: number, hiddenNow: (path: string) => boolean): PastDay {
    const alive = "n.from_seq <= ? and (n.to_seq is null or n.to_seq > ?)";
    const rows = this.db
      .prepare(
        `select n.nid, n.path, n.title, n.p, c.id version from notes n join commits c on c.seq = n.saved where ${alive} order by n.path`,
      )
      .all(seq, seq) as {
      nid: number;
      path: string;
      title: string;
      p: Privacy | null;
      version: string;
    }[];
    const now = new Map<number, string>();
    for (const r of this.db.prepare("select nid, path from notes where to_seq is null").all() as {
      nid: number;
      path: string;
    }[])
      now.set(r.nid, r.path);
    const notes = rows.map((r): PastNote => {
      const at = now.get(r.nid) ?? null;
      return {
        nid: r.nid,
        path: r.path,
        title: r.title,
        now: at,
        private: inPrivateFolder(r.path) || r.p !== "public" || (at !== null && hiddenNow(at)),
        version: r.version,
      };
    });
    const links = (
      this.db
        .prepare(
          "select a, b from edges where from_seq <= ? and (to_seq is null or to_seq > ?) order by a, b",
        )
        .all(seq, seq) as {
        a: number;
        b: number;
      }[]
    ).map((e) => [e.a, e.b] as [number, number]);
    return { seq, notes, links };
  }

  /** The versions and links as written that routes outside Pompom's screens may be answered from. */
  candidates(): ScopedPast {
    const notes = (
      this.db
        .prepare(
          "select n.nid, n.path, n.title, n.aliases, n.from_seq, c.at from_at, e.at to_at, l.tip, l.hash from lines l join notes n on n.sid = l.sid join commits c on c.seq = n.from_seq left join commits e on e.seq = n.to_seq where l.ok = 1 and n.p = 'public' order by n.row",
        )
        .all() as {
        nid: number;
        path: string;
        title: string;
        aliases: string;
        from_seq: number;
        from_at: number;
        to_at: number | null;
        tip: string;
        hash: string;
      }[]
    )
      .map((r) => ({
        nid: r.nid,
        path: r.path,
        title: r.title,
        aliases: JSON.parse(r.aliases) as string[],
        seq: r.from_seq,
        from: r.from_at,
        to: r.to_at,
        tip: r.tip,
        tipHash: r.hash,
      }))
      .filter((r) => !inPrivateFolder(r.path));
    const links = (
      this.db
        .prepare(
          "select k.nid, k.target, k.md, k.from_seq, k.to_seq from links k where k.nid in (select distinct n.nid from lines l join notes n on n.sid = l.sid where l.ok = 1 and n.p = 'public') order by k.row",
        )
        .all() as {
        nid: number;
        target: string;
        md: number;
        from_seq: number;
        to_seq: number | null;
      }[]
    ).map((r) => ({
      nid: r.nid,
      md: r.md === 1,
      target: r.target,
      from: r.from_seq,
      to: r.to_seq,
    }));
    return { notes, links };
  }
}

/**
 * The moment a route outside Pompom's screens sees: the candidates alive then whose note is shown
 * now, with their links as written resolved among those notes alone, so a hidden note never takes
 * a link, and never shows by its absence. Each is placed by the times of its own commits, never by
 * the order of all commits, so a private commit's date cannot move what is shown.
 */
export function scopedDay(c: ScopedPast, at: number, shown: (path: string) => boolean): PastDay {
  const alive = (r: { from: number; to: number | null }) =>
    r.from < at && (r.to === null || r.to >= at);
  const rows = c.notes.filter((r) => alive(r) && shown(r.tip));
  const resolver = new LinkResolver(
    [],
    rows.map((r) => ({ path: r.path, aliases: r.aliases, headings: [], blockIds: [] })),
  );
  const byPath = new Map(rows.map((r) => [r.path, r.nid]));
  const pathOf = new Map(rows.map((r) => [r.nid, r.path]));
  const seen = new Set<string>();
  const links: [number, number][] = [];
  // Each link as written in the version shown, never one from another version of the note.
  const version = new Map(rows.map((r) => [r.nid, r.seq]));
  for (const l of c.links) {
    const from = pathOf.get(l.nid);
    const v = version.get(l.nid);
    if (from === undefined || v === undefined || l.from > v || (l.to !== null && l.to <= v))
      continue;
    const r = resolver.resolveTarget(l.target, from, l.md);
    if (!r.to || r.to === from) continue;
    const to = byPath.get(r.to);
    if (to === undefined || seen.has(`${l.nid}\0${to}`)) continue;
    seen.add(`${l.nid}\0${to}`);
    links.push([l.nid, to]);
  }
  links.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return {
    seq: 0,
    notes: rows
      .map((r) => ({
        nid: r.nid,
        path: r.path,
        title: r.title,
        now: r.tip,
        private: false,
        version: null,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    links,
  };
}
