// Any Markdown file (docs/markdown-reader-plan.md, Folders): search in an opened folder, through an
// index of its own in Pompom's cache. Built on the first search, not on opening, so opening stays
// instant; brought up to date from the folder's listing at each search (by size and time, so only
// changed files are read again); removed with the grant. The vault's search never includes it, and
// it never includes the vault. Every file is read through the grant's one table (reach.ts), so the
// index holds nothing a read of the grant would refuse.
import { lstatSync, rmSync, type Stats } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { privateDatabase } from "../platform/private.ts";
import { chars, chineseWords, forIndex, HAS_CJK, pairs, segment } from "../search/text.ts";
import { listFolder } from "./files.ts";
import type { OpenedGrant } from "./grants.ts";
import { type ReachGuard, reach, readReached } from "./reach.ts";
import { datalessAmong, type FlagsOfMany, flagsWithin, maybeDataless } from "./volumes.ts";
import { MAX_BYTES } from "./writer.ts";

const SCHEMA = "1";

/** All of a search's questions to macOS about cloud files fit in this long: someone is typing. */
const LOOK_MS = 1000;

/** Files already found to be in the cloud are asked about again this often, not at every key. */
const ASK_AGAIN_MS = 60_000;

/** How a search looks at the disk; the tests give their own. */
export interface SearchLook {
  flagsOfMany?: FlagsOfMany;
  lstat?: (path: string) => Stats;
  now?: () => number;
}
const CJK = /[㐀-鿿豈-﫿]/;

/** Where a grant's index lives: its own file, so closing the grant removes it whole. */
export const searchFile = (cacheDir: string, grantId: string) =>
  join(cacheDir, "opened-search", `${grantId}.db`);

/** Remove a grant's index, with SQLite's files beside it. Never throws. */
export function removeSearch(cacheDir: string, grantId: string): void {
  const file = searchFile(cacheDir, grantId);
  for (const p of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`])
    rmSync(p, { force: true });
}

export interface OpenedHit {
  /** The file's name inside the grant. */
  file: string;
  /** Its first heading, or its name without the extension. */
  title: string;
  /** A short passage around the first match, in the file's own words. */
  excerpt: string;
}

export interface OpenedSearchResult {
  hits: OpenedHit[];
  /** The folder holds more Markdown than one grant lists: only the first files are searched. */
  capped: boolean;
  /** False when a folder was asked for and the index holds nothing below it. */
  listed?: boolean;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC").toLowerCase();
const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;

/** The title a file shows: its first `# ` heading, else its name without the extension. */
export function titleOf(rel: string, text: string): string {
  const h1 = /^#[ \t]+(.+?)[ \t#]*$/m.exec(text);
  if (h1?.[1]) return h1[1].trim();
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return name.replace(/\.[^.]+$/, "");
}

const headings = (text: string) =>
  [...text.matchAll(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm)].map((m) => m[1]).join("\n");

function open(cacheDir: string, grantId: string): Database.Database {
  const db = new Database(privateDatabase(searchFile(cacheDir, grantId)));
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  let have: unknown;
  try {
    have = db.prepare("select value from meta where key = 'schema'").pluck().get();
  } catch {
    have = undefined;
  }
  if (have !== SCHEMA) {
    db.exec(`
      drop table if exists docs; drop table if exists files; drop table if exists meta;
      create table meta (key text primary key, value text);
      create table files (rel text primary key, size integer, mtime real, title text, text text);
      create virtual table docs using fts5(rel unindexed, name, heads, body, cpairs, cchars,
        tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
      insert into meta values ('schema', '${SCHEMA}');
    `);
  }
  return db;
}

/** Bring the index up to the folder's listing: new and changed files read, gone ones dropped. */
function sync(
  db: Database.Database,
  grant: OpenedGrant,
  guard: ReachGuard,
  root: string,
  look: SearchLook,
): boolean {
  const lstat = look.lstat ?? lstatSync;
  const listing = listFolder(root);
  const known = new Map(
    (
      db.prepare("select rel, size, mtime from files").all() as {
        rel: string;
        size: number;
        mtime: number;
      }[]
    ).map((r) => [r.rel, r]),
  );
  const put = db.prepare("insert or replace into files values (?, ?, ?, ?, ?)");
  const dropFile = db.prepare("delete from files where rel = ?");
  const dropDoc = db.prepare("delete from docs where rel = ?");
  const putDoc = db.prepare("insert into docs values (?, ?, ?, ?, ?, ?)");
  const found: { rel: string; real: string; st: Stats }[] = [];
  for (const rel of listing.files) {
    const real = join(root, rel);
    try {
      found.push({ rel, real, st: lstat(real) });
    } catch {
      // Gone since it was listed.
    }
  }
  const now = (look.now ?? Date.now)();
  const asked = Number(db.prepare("select value from meta where key = 'asked'").pluck().get() ?? 0);
  const askAgain = now - asked >= ASK_AGAIN_MS || now < asked;
  // Left unread for now, with no question to macOS: a file found to be in the cloud, unchanged and
  // still with no blocks. A big folder of these would otherwise cost a program at every key.
  const waiting = new Set(
    askAgain
      ? []
      : found
          .filter(({ rel, real, st }) => {
            const was = known.get(rel);
            return (
              was?.size === -st.size &&
              was.mtime === st.mtimeMs &&
              maybeDataless(real, st, guard.own.home)
            );
          })
          .map((f) => f.real),
  );
  // A cloud file with no blocks may be in the cloud or only compressed: macOS's own flag says
  // which. A file already read at this size and time is not asked about: its words are known.
  const toAsk = found.filter(({ rel, real, st }) => {
    const was = known.get(rel);
    return !waiting.has(real) && !(was && was.size === st.size && was.mtime === st.mtimeMs);
  });
  // Begun one file further on at each asking: if macOS is too slow for the whole list inside the
  // limit, the same first files must not use it up every time.
  const turn = Number(db.prepare("select value from meta where key = 'turn'").pluck().get() ?? 0);
  const first = toAsk.length ? turn % toAsk.length : 0;
  const { away, unknown } = datalessAmong(
    [...toAsk.slice(first), ...toAsk.slice(0, first)],
    guard.own.home,
    look.flagsOfMany ?? flagsWithin(LOOK_MS),
  );
  db.transaction(() => {
    const seen = new Set(listing.files);
    if (askAgain) {
      const set = db.prepare("insert or replace into meta values (?, ?)");
      set.run("asked", String(now));
      set.run("turn", String(turn + 1));
    }
    for (const { rel, real, st } of found) {
      if (waiting.has(real)) continue;
      // A cloud file not downloaded yet is indexed by its name only, never read (reading would
      // download the whole folder), and so is one macOS could not tell about; its size is kept
      // negative so it is read once it is there.
      const unread = away.has(real) || unknown.has(real);
      let size = unread ? -st.size : st.size;
      const was = known.get(rel);
      if (was && was.size === size && was.mtime === st.mtimeMs) continue;
      // Read through the grant's table, as `opened read` would: nothing it refuses is indexed.
      const r = reach(grant, rel, "read", guard);
      let text = "";
      if (r.ok && r.kind === "markdown" && !unread && st.size <= MAX_BYTES) {
        try {
          const bytes = readReached(r.real, MAX_BYTES);
          // Grown past the limit since its size was looked at: by its name only, as a big file is.
          text = bytes.length > MAX_BYTES ? "" : bytes.toString("utf8").replace(/^﻿/, "");
        } catch {
          // By its name for now, and its size kept negative so it is read again next time.
          text = "";
          size = -st.size;
        }
      } else if (!r.ok) {
        dropFile.run(rel);
        dropDoc.run(rel);
        continue;
      }
      const title = titleOf(rel, text);
      dropDoc.run(rel);
      put.run(rel, size, st.mtimeMs, title, text);
      const all = `${rel}\n${text}`;
      putDoc.run(
        rel,
        segment(`${title} ${rel.replace(/[/._-]+/g, " ")}`),
        segment(headings(text)),
        forIndex(text),
        pairs(all).join(" "),
        chars(all).join(" "),
      );
    }
    for (const rel of known.keys()) {
      if (seen.has(rel)) continue;
      dropFile.run(rel);
      dropDoc.run(rel);
    }
  })();
  return listing.capped;
}

type Unit = { text: string; kind: "phrase" | "cjk" | "latin"; prefix: boolean };

function parse(query: string): Unit[] {
  const typingLast = /[\p{L}\p{N}]$/u.test(query) && !/"\s*$/.test(query);
  const pieces = [...query.matchAll(/"([^"]+)"|[㐀-鿿豈-﫿]+|(?:(?![㐀-鿿豈-﫿])[\p{L}\p{N}])+/gu)];
  return pieces.map((m, i): Unit => {
    if (m[1]) return { text: fold(m[1]), kind: "phrase", prefix: false };
    if (HAS_CJK.test(m[0])) return { text: m[0], kind: "cjk", prefix: false };
    return { text: fold(m[0]), kind: "latin", prefix: typingLast && i === pieces.length - 1 };
  });
}

const WORDS = "{name heads body}";

function cjkExpr(run: string): string {
  if ([...run].length === 1) return `{cchars} : ${quote(run)}`;
  const words = chineseWords(run).map(quote).join(" ");
  return `(${WORDS} : (${words}) OR {cpairs} : "${pairs(run).join(" ")}")`;
}

function unitExpr(u: Unit): string {
  if (u.kind === "latin") return `${WORDS} : ${quote(u.text)}${u.prefix ? "*" : ""}`;
  if (u.kind === "cjk") return cjkExpr(u.text);
  if (!HAS_CJK.test(u.text)) return `${WORDS} : ${quote(u.text)}`;
  const parts = u.text.match(/[㐀-鿿豈-﫿]+|(?:(?![㐀-鿿豈-﫿])[\p{L}\p{N}])+/gu) ?? [];
  return parts.map((p) => (CJK.test(p) ? cjkExpr(p) : `${WORDS} : ${quote(p)}`)).join(" AND ");
}

/** A short passage around the first place any unit occurs, in the file's own words. */
export function excerptOf(text: string, units: Unit[], width = 160): string {
  const hay = fold(text);
  let at = -1;
  for (const u of units) {
    const needle = u.kind === "phrase" ? u.text : u.text;
    const i = hay.indexOf(needle);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  if (at === -1) return body.replace(/\s+/g, " ").trim().slice(0, width);
  const start = Math.max(0, at - Math.floor(width / 3));
  const piece = text
    .slice(start, start + width)
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${piece}${start + width < text.length ? "…" : ""}`;
}

/**
 * Search the Markdown in a folder grant (a real path, already judged by the caller), bringing its
 * index up to date first. `root` is the grant's real folder; `folder`, a folder inside it already
 * judged by reach.ts ("" for all of it), limits the search before the limit is taken, so matches
 * elsewhere in the grant never crowd out its own (Codex, outside files step 0).
 */
export function searchOpened(
  cacheDir: string,
  grant: OpenedGrant,
  guard: ReachGuard,
  root: string,
  query: string,
  limit = 50,
  look: SearchLook = {},
  folder = "",
): OpenedSearchResult {
  const db = open(cacheDir, grant.id);
  try {
    const capped = sync(db, grant, guard, root, look);
    const start = folder ? `${folder}/` : "";
    if (
      start &&
      !db
        .prepare("select 1 from files where substr(rel, 1, length(?)) = ? limit 1")
        .get(start, start)
    )
      return { hits: [], capped, listed: false };
    const units = parse(query.trim());
    if (units.length === 0) return { hits: [], capped };
    const match = units.map(unitExpr).join(" AND ");
    const rows = db
      .prepare(
        `select f.rel, f.title, f.text from docs d join files f on f.rel = d.rel
         where docs match ? and substr(f.rel, 1, length(?)) = ?
         order by bm25(docs, 0, 10, 5, 1, 1, 1) limit ?`,
      )
      .all(match, start, start, limit) as { rel: string; title: string; text: string }[];
    return {
      hits: rows.map((r) => ({ file: r.rel, title: r.title, excerpt: excerptOf(r.text, units) })),
      capped,
    };
  } finally {
    db.close();
  }
}
