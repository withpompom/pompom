// When each note was made and last edited, read from the vault's history once and then a commit at
// a time, kept in a small database of its own in the cache (graph-history.sqlite). Losing it loses
// nothing: it is read again from history. `pompom forget` rewrites commits, so a kept tip that is no
// longer in the history starts it again from the first commit.
import { join } from "node:path";
import Database from "better-sqlite3";
import type { VaultHistory, WalkedCommit } from "../history/history.ts";
import { privateDatabase } from "../platform/private.ts";

const FILE = "graph-history.sqlite";

const SCHEMA = `
create table if not exists meta(k text primary key, v text);
create table if not exists times(path text primary key, made real, arrived real, edited real) without rowid;
`;

/** Pompom's own upkeep (names moved, links kept in step) is not an edit. */
const UPKEEP = "pompom";

const NAME = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/**
 * The text with only its links to renamed notes pointed at their new names, each link once:
 * `[[Old]]`, `[[Old|shown]]`, `[[Old#part]]`, `![[Old]]`, and `[text](Old.md)`. Prose that names
 * the note is left as it is, so changing it is an edit.
 */
function relinked(text: string, names: Map<string, string>): string {
  const swap = (target: string) => names.get(target.trim().toLowerCase());
  return text
    .replace(/(\[\[)([^\]|#\n]+)(?=[\]|#])/g, (all, open: string, target: string) => {
      const to = swap(target);
      return to === undefined ? all : `${open}${to}`;
    })
    .replace(
      /(\]\()([^)\s]+?)(\.md)(?=[)#\s])/gi,
      (all, open: string, target: string, ext: string) => {
        let decoded = target;
        try {
          decoded = decodeURIComponent(target);
        } catch {
          // Left as written.
        }
        const to = swap(decoded);
        if (to === undefined) return all;
        return `${open}${target.includes("%") ? encodeURI(to) : to.replaceAll(" ", "%20")}${ext}`;
      },
    );
}

/**
 * In each commit that renames notes, the changes that only keep links in step: a note whose text
 * after is its text before with each old name put for the new one (as Pompom's rename and other
 * apps' write it), and a renamed note whose text did not otherwise change. Upkeep, not an edit.
 */
async function upkeepIn(
  history: VaultHistory,
  commits: WalkedCommit[],
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const isNote = (p: string) => /\.md$/i.test(p);
  for (const c of commits) {
    const renames = c.changes.filter(
      (x) => x.kind === "rename" && isNote(x.path) && isNote(x.from ?? ""),
    );
    if (renames.length === 0) continue;
    // Old name (path without .md, or the bare name) to new, compared as links compare: ignoring case.
    const names = new Map<string, string>();
    for (const r of renames) {
      const a = r.from as string;
      names.set(a.replace(/\.md$/i, "").toLowerCase(), r.path.replace(/\.md$/i, ""));
      names.set(NAME(a).toLowerCase(), NAME(r.path));
    }
    const candidates = c.changes.filter(
      (x) =>
        (x.kind === "change" || x.kind === "rename") &&
        isNote(x.path) &&
        x.was &&
        x.now &&
        x.was !== x.now,
    );
    if (candidates.length === 0) continue;
    const blobs = await history.blobs(
      candidates.flatMap((x) => [x.was as string, x.now as string]),
    );
    const set = new Set<string>();
    for (const x of candidates) {
      const before = blobs.get(x.was as string)?.toString("utf8");
      const after = blobs.get(x.now as string)?.toString("utf8");
      if (before === undefined || after === undefined) continue;
      if (relinked(before, names) === after) set.add(x.path);
    }
    for (const r of renames) if (r.was === r.now) set.add(r.path);
    out.set(c.commit, set);
  }
  return out;
}

export interface HistoryTimes {
  /** The commit that first added the note, at whatever path it had then. */
  made: number;
  /** The commit that gave the note the path it has now. */
  arrived: number;
  /** The last commit by you, an agent or another app that changed it; null if none since it came. */
  edited: number | null;
}

export class Timeline {
  readonly db: Database.Database;

  constructor(cacheDir: string) {
    this.db = new Database(privateDatabase(join(cacheDir, FILE)));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(SCHEMA);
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

  /** When the vault's history began (its first commit), or null when it has none yet. */
  get began(): number | null {
    const v = this.#meta("began");
    return v ? Number(v) : null;
  }

  /** Read the commits made since the last look; all of them again if history was rewritten. */
  async sync(history: VaultHistory): Promise<{ read: number; restarted: boolean; raced?: true }> {
    // Another process may read the same commits first; then read on from where it got to.
    for (let tries = 0; ; tries++) {
      const r = await this.#syncOnce(history);
      if (r !== "raced") return r;
      // Still racing: say so, so the reader tries again later rather than counting it read.
      if (tries >= 3) return { read: 0, restarted: false, raced: true };
    }
  }

  async #syncOnce(history: VaultHistory): Promise<{ read: number; restarted: boolean } | "raced"> {
    const from = this.tip;
    let walked = await history.walk(from);
    let restarted = false;
    if (walked === null) {
      restarted = true;
      walked = await history.walk(null);
      if (walked === null) return { read: 0, restarted };
    }
    const { tip, commits } = walked;
    const upkeep = await upkeepIn(history, commits);
    let applied = true;
    this.db
      .transaction(() => {
        // Another process read the same commits first: they are not applied twice.
        if (this.tip !== from) {
          applied = false;
          return;
        }
        if (restarted) this.db.exec("delete from times; delete from meta;");
        for (const c of commits) this.#apply(c, upkeep.get(c.commit));
        if (tip) this.#setMeta("tip", tip);
        const first = commits[0];
        if (first && this.began === null) this.#setMeta("began", String(first.at));
      })
      .immediate();
    return applied ? { read: commits.length, restarted } : "raced";
  }

  #apply(c: WalkedCommit, upkeep: Set<string> = new Set()) {
    const get = this.db.prepare("select made, arrived, edited from times where path = ?");
    const put = this.db.prepare(
      "insert or replace into times(path, made, arrived, edited) values (?, ?, ?, ?)",
    );
    const drop = this.db.prepare("delete from times where path = ?");
    const edit = this.db.prepare("update times set edited = ? where path = ?");
    const isNote = (p: string) => /\.md$/i.test(p);
    const byYou = c.author.toLowerCase() !== UPKEEP;
    // Renames first, reading every old row before any moves, so a swap of two names keeps both.
    const moved = c.changes
      .filter((x) => x.kind === "rename" && (isNote(x.path) || isNote(x.from ?? "")))
      .map((x) => ({ x, row: get.get(x.from) as HistoryTimes | undefined }));
    for (const { x } of moved) drop.run(x.from);
    for (const { x, row } of moved) {
      if (!isNote(x.path)) continue;
      const changed = x.was !== x.now && byYou && !upkeep.has(x.path);
      put.run(
        x.path,
        row?.made ?? c.at,
        c.at,
        changed ? c.at : row ? row.edited : byYou ? c.at : null,
      );
    }
    for (const x of c.changes) {
      if (!isNote(x.path) || x.kind === "rename") continue;
      if (x.kind === "delete") drop.run(x.path);
      else if (x.kind === "add" || !get.get(x.path))
        put.run(x.path, c.at, c.at, byYou ? c.at : null);
      else if (byYou && !upkeep.has(x.path)) edit.run(c.at, x.path);
    }
  }

  /** What history says of these notes (all of them without a list). */
  times(paths?: string[]): Map<string, HistoryTimes> {
    const out = new Map<string, HistoryTimes>();
    if (!paths) {
      for (const r of this.db.prepare("select path, made, arrived, edited from times").all() as ({
        path: string;
      } & HistoryTimes)[])
        out.set(r.path, { made: r.made, arrived: r.arrived, edited: r.edited });
      return out;
    }
    const get = this.db.prepare("select made, arrived, edited from times where path = ?");
    for (const p of paths) {
      const r = get.get(p) as HistoryTimes | undefined;
      if (r) out.set(p, r);
    }
    return out;
  }
}
