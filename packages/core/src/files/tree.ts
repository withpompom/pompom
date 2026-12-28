// What the Files panel reads: one folder's rows, from the index, a page at a time. Never the disk.
// For a reader who may not see private notes ("public"), every row, count and sign is worked out
// from the public side of the index alone; a private or unknown note or folder leaves nothing behind.

import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { fileEmbed } from "../links/file-link.ts";
import { publicOnly } from "../privacy/shadow.ts";
import { type FilterCursor, filterNotes } from "../search/search.ts";
import {
  COUNTS_AS_REFERRER,
  FOLDER_SEEN,
  FOLDER_SEEN_COMPLETE,
  fileNameKey,
  fileType,
  NOT_AGENTS,
  noAnswerAside,
  REFERRERS_READ,
  type SearchIndex,
  withinRead,
} from "../search/store.ts";
import { shownWords } from "../tasks/shown-words.ts";
import { GUIDELINES_PATH } from "../vault/guidelines.ts";
import { inPrivateFolder } from "../vault/private.ts";
import type { Vault } from "../vault/vault.ts";
import { FOLDER_ICONS } from "./folder-icons.ts";
import { guarded, unsafe } from "./fresh.ts";
import { POMPOM_FOLDERS } from "./own-folders.ts";
import { freshlyPublic } from "./pin-writes.ts";
import { PRIVATE_PINS, PUBLIC_PINS, pinRuns, readPins } from "./pins.ts";

/** The top's own list leaves out the Guidelines note, which Files names on its own row. */
const NOT_GUIDELINES = `and n.path != '${GUIDELINES_PATH}'`;

export type Audience = "full" | "public";

const DAY = 24 * 60 * 60 * 1000;

export { POMPOM_FOLDERS };

const ownFolder = (path: string) =>
  POMPOM_FOLDERS.find((f) => f.toLowerCase() === path.normalize("NFC").toLowerCase());

export const MAX_PAGE = 500;

const embed = z.object({
  path: z.string(),
  name: z.string(),
  type: z.string(),
  /** Another note embeds it too. */
  shared: z.boolean(),
  /** The Markdown that embeds it, for a drag into a note (links/file-link.ts). */
  link: z.string().optional(),
});

export const folderRow = z.object({
  kind: z.literal("folder"),
  path: z.string(),
  name: z.string(),
  /** Notes in it and below. */
  notes: z.number(),
  /** Open tasks in it and below. */
  openTasks: z.number(),
  /** When a note in it or below last changed by you or an agent; null when none has. */
  lastChange: z.number().nullable(),
  /** Changed in the last day by you or an agent. */
  changedToday: z.boolean(),
  /** One of the folders Pompom's features look in: it cannot be renamed, moved or trashed. */
  madeByPompom: z.boolean(),
  locked: z.boolean(),
  /** Shown folded, not open. */
  folded: z.boolean(),
  /** Notes waiting in Inbox. */
  inbox: z.number().optional(),
  pinned: z.boolean(),
});

export const noteRow = z.object({
  kind: z.literal("note"),
  path: z.string(),
  title: z.string(),
  icon: z.string().nullable().optional(),
  fileName: z.string(),
  aliases: z.array(z.string()),
  modified: z.number(),
  openTasks: z.number(),
  changedToday: z.boolean(),
  /** An agent made it and you have not written in it yet. */
  agentMade: z.boolean(),
  pinned: z.boolean(),
  embeds: z.array(embed),
  /** In a filter that names days: found as a daily note on one of them, not by its name. */
  why: z.literal("day").optional(),
});

export const fileRow = z.object({
  kind: z.literal("file"),
  path: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number(),
  modified: z.number(),
  shared: z.boolean(),
  /** The Markdown that embeds it, for a drag into a note (links/file-link.ts). */
  link: z.string().optional(),
  /**
   * How many notes embed or link it, and up to five of them by name (Used in). For a full-access
   * reader only: naming a note behind a file to a reader without the grant would need each one
   * checked against its bytes now (docs/note-files-plan.md, section 13.2).
   */
  uses: z.number().optional(),
  usedIn: z.array(z.object({ path: z.string(), title: z.string() })).optional(),
});

/** At most this many of a file's notes are named in `usedIn`. */
export const USED_IN = 5;

export const filesListOutput = z.object({
  folder: z.string(),
  sort: z.enum(["name", "recent"]),
  /** Folders, then notes; or the folder's other files with `files`; or the matches of a filter. */
  rows: z.array(z.union([folderRow, noteRow, fileRow])),
  /** Where the next page starts; absent on the last. */
  next: z.string().optional(),
  /** Notes directly in this folder. */
  noteCount: z.number(),
  /**
   * The folder's other files, grouped by type, with how many of them are in no note (`free`, for a
   * full-access reader only). Absent on a later page of `files`, where it was told with the first.
   */
  otherFiles: z
    .object({
      count: z.number(),
      groups: z.array(z.object({ type: z.string(), count: z.number() })),
      summary: z.string(),
      free: z.number().optional(),
    })
    .optional(),
  /** The top of the vault only: AGENTS.md, pompom.yaml and the pin file. */
  own: z.array(z.string()),
  /** The top of the vault only: what the trash holds. Absent for a reader without the grant. */
  trash: z.object({ count: z.number(), newest: z.number().nullable() }).optional(),
  filter: z.string().optional(),
});
export type FilesList = z.infer<typeof filesListOutput>;

export interface TreeInput {
  folder: string;
  sort: "name" | "recent";
  limit: number;
  after?: string | undefined;
  filter?: string | undefined;
  /** The folder's other files, not its folders and notes. */
  files?: boolean | undefined;
  /** With `files`: the page starts at this place in the folder's order, not after `after`. */
  offset?: number | undefined;
  /** With `files`: only the files no note embeds or links. A full-access reader only. */
  free?: boolean | undefined;
}

/** "4 pictures, 1 PDF". */
export function summarise(groups: { type: string; count: number }[]): string {
  const label = (type: string, n: number) =>
    type === "picture"
      ? n === 1
        ? "picture"
        : "pictures"
      : type === "pdf"
        ? "PDF"
        : type === "audio"
          ? "audio file"
          : type === "video"
            ? n === 1
              ? "video"
              : "videos"
            : n === 1
              ? "other file"
              : "other files";
  const order = ["picture", "pdf", "audio", "video", "other"];
  return [...groups]
    .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
    .map((g) => `${g.count} ${label(g.type, g.count)}`)
    .join(", ");
}

/** In SQL, a file row `f` that a reader without the Private grant may see. */
function publicFile(f: string, complete: boolean): string {
  // A PDF or picture never (`staysHere`, search/file-type.ts; 12 December 2026).
  // Another file is public when a public note refers to it, or none at all once the whole vault is
  // read. A file only private or unknown notes refer to is hidden, and so is anything in the
  // Private folder. A saved answer's links count for neither, as in `attachmentPrivacy` (Codex,
  // 16 November 2026): a public answer linking a file only private notes use never makes that file
  // public. Nor do an outside app's own notes in `Agents/` (the security review, area 3, finding 1).
  // More notes link it than a check reads, or a saved answer set aside links it: never shown to such
  // a reader, as if it were not there (`withinRead`, `noAnswerAside`; docs/decisions.md, 6 December
  // 2026). The page's own check reads only the notes that make it public (Codex recheck of design
  // (a'), finding 2).
  return `(lower(${f}.path) not like 'private/%'
    and pompom_stays_here(${f}.path) = 0
    and ${f}.path not in (select path from held)
    and ${withinRead(f)}
    and ${noAnswerAside(f)}
    and (exists (select 1 from links l join notes n on n.id = l.src
                 where l.dest = ${f}.path and n.private = 0 and n.answer is null and ${NOT_AGENTS} and n.path not in (select path from failed union select path from held))
         ${complete ? `or not exists (select 1 from links l join notes n on n.id = l.src where l.dest = ${f}.path and n.answer is null and ${COUNTS_AS_REFERRER})` : ""}))`;
}

const encode = (c: unknown) => Buffer.from(JSON.stringify(c)).toString("base64url");
/** A filter page's first row of the next page, for the freshness check; never sent to a client. */
const PEEK = new WeakMap<object, string>();
/** A files page's first file of the next page, whose users are checked too since `next` says it is there. */
const FILE_PEEK = new WeakMap<object, string>();

/**
 * The notes linking each file, of any privacy (failed and held ones aside, which the index already
 * counts as not public), for a reader without the grant: each checked against its file now; a
 * changed one is read into the index and the page built again, so the index's own judgement of the
 * file is the one shown (docs/decisions.md, 6 December 2026). A file whose notes are still not
 * current after that is left out.
 */
function fileUsers(index: SearchIndex, paths: string[]): Map<string, string[]> {
  const q = index.db.prepare(
    `select n.path from (select distinct l.src from links l where l.dest = ? limit ${REFERRERS_READ + 1}) s
     join notes n on n.id = s.src
     where not exists (select 1 from failed x where x.path = n.path)
       and not exists (select 1 from held x where x.path = n.path)`,
  );
  const out = new Map<string, string[]>();
  for (const p of new Set(paths))
    out.set(
      p,
      (q.all(p) as { path: string }[]).map((r) => r.path),
    );
  return out;
}

function decode<T>(s: string | undefined): T | undefined {
  if (!s) return undefined;
  try {
    return JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as T;
  } catch {
    return undefined;
  }
}

interface FolderDb {
  path: string;
  name_key: string;
  entries: number;
  pub_notes: number;
  priv_notes: number;
  pub_tasks: number;
  priv_tasks: number;
  pub_last: number;
  priv_last: number;
  pub_files: number;
  free_files: number;
}

/**
 * Whether a reader without the Private grant may see a folder: it is not private, and it holds a
 * public note or a file that may be seen. Read from the folder's own row, which the index keeps
 * current, so it costs nothing however much lies below.
 */
function publicFolder(f: FolderDb, complete: boolean) {
  if (inPrivateFolder(f.path)) return false;
  return f.pub_notes > 0 || f.pub_files > 0 || (complete && f.free_files > 0);
}

/** A folder the index knows, and whether the reader may see it. */
export function folderState(
  index: SearchIndex,
  path: string,
  audience: Audience,
): "shown" | "hidden" | "none" {
  const row = index.db.prepare("select * from folders where path = ?").get(path) as
    | FolderDb
    | undefined;
  if (!row) return path === "" ? "shown" : "none";
  return audience === "full" || publicFolder(row, index.complete()) ? "shown" : "hidden";
}

/** A pin list as paths, for the side a reader may see. */
function pinned(index: SearchIndex, vault: Vault, audience: Audience): Set<string> {
  const p = readPins(vault, { publicOnly: audience !== "full" });
  if (audience === "full") return new Set([...p.public, ...p.private]);
  // A change to the public pin file that is not finished or is set aside leaves it unreliable: for
  // a reader without the Private grant every pin counts as private until it is settled. The
  // private file is never waited on, so its activity tells this reader nothing.
  return index.changeHeldOn([PUBLIC_PINS]) ? new Set() : new Set(p.public);
}

/** A folder's rows for this reader. For one without the Private grant, checked against the files as they are now. */
export function listFolder(
  index: SearchIndex,
  vault: Vault,
  audience: Audience,
  now: number,
  input: TreeInput,
): FilesList {
  return guarded(
    index,
    vault,
    audience,
    () => listFolderIndexed(index, vault, audience, now, input),
    // A filter's next page is checked too, by its first row, since `next` says it is there.
    (page) => [
      ...page.rows.flatMap((r) => (r.kind === "note" ? [r.path] : [])),
      ...(PEEK.has(page) ? [PEEK.get(page) as string] : []),
      // The top's own notes (AGENTS.md) are named on the page too.
      ...page.own.filter((p) => p.endsWith(".md")),
    ],
    (page, bad) => {
      // The folder's count was read from the index, which has not caught up with every note: it is
      // made again from the folder's notes as their files are now, so it never says a hidden note
      // is there (Codex review of daily search, 31 October 2026). Rare: only after a second check
      // still finds a note not current. A note the recount finds not current is left out of the
      // rows too, so the page never shows what it has just found hidden.
      const recount = freshCount(index, vault, page.folder);
      const out = new Set([...bad, ...recount.bad]);
      const rows = page.rows.filter((r) => r.kind !== "note" || !out.has(r.path));
      const own = page.own.filter((p) => !out.has(p));
      const noteCount = recount.count;
      // A file whose users were all found not current is left out, as is the page after it; the
      // folder's files are counted again from their users as their files are now.
      const files = page.rows.flatMap((r) => (r.kind === "file" ? [r.path] : []));
      if (page.filter === undefined && (files.length > 0 || (page.otherFiles?.count ?? 0) > 0)) {
        const fresh = freshFiles(index, page.folder, out);
        // "Shared" counts only the embedding notes still current, so it never hints at one found hidden.
        const embedders = index.db.prepare(
          `select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and l.embed = 1
           and n.private = 0 and n.path not in (select path from failed union select path from held)`,
        );
        const kept = rows.flatMap((r): FilesList["rows"] => {
          if (r.kind !== "file") return [r];
          if (!fresh.paths.has(r.path)) return [];
          const n = (embedders.all(r.path) as { path: string }[]).filter(
            (e) => !fresh.gone.has(e.path),
          );
          return [{ ...r, shared: n.length > 1 }];
        });
        // The cursor names the page's last file, and the peek the next one: a page that lost a file,
        // or whose next file is hidden, is not paged on.
        const peek = FILE_PEEK.get(page);
        const lost = kept.length !== rows.length;
        const { next, ...rest } = page;
        return {
          ...rest,
          ...(next !== undefined && !lost && (peek === undefined || fresh.paths.has(peek))
            ? { next }
            : {}),
          rows: kept,
          own,
          noteCount,
          // Later pages of the folder's files carry no summary; the first page's is counted again.
          ...(page.otherFiles ? { otherFiles: fresh.groups } : {}),
        };
      }
      // A filter page with a note not current is not paged on: its cursor and what comes next
      // were read with that note, so they are withheld rather than trusted.
      if (page.filter === undefined) return { ...page, rows, own, noteCount };
      const { next: _next, ...rest } = page;
      return { ...rest, rows, own, noteCount };
    },
    () => empty(input.folder, input),
    // A file on the page, or the next page's first, is shown because notes use it: those notes,
    // unchanged since the index read them.
    (page) =>
      [
        ...fileUsers(index, [
          ...page.rows.flatMap((r) => (r.kind === "file" ? [r.path] : [])),
          ...(FILE_PEEK.has(page) ? [FILE_PEEK.get(page) as string] : []),
        ]).values(),
      ].flat(),
  );
}

/**
 * The files directly in `folder` a reader without the grant may see, each with a user checked
 * against its file now (a file no note uses stays as `publicFile` says). Only after a check found
 * a note not current, so the cost of reading every user is rare.
 */
function freshFiles(
  index: SearchIndex,
  folder: string,
  bad: Set<string>,
): {
  paths: Set<string>;
  gone: Set<string>;
  groups: { count: number; groups: { type: string; count: number }[]; summary: string };
} {
  const rows = index.db
    .prepare(
      `select f.path, f.ftype from files f where f.folder = ? and f.kind = 'file'
       and ${publicFile("f", index.complete())} ${ownFilesHidden(folder)}`,
    )
    .all(folder) as { path: string; ftype: string }[];
  // Each file as `referrersCurrent` reads it: every note linking it read against the index, and the
  // index's own judgement asked after (docs/decisions.md, 6 December 2026); one not current holds
  // the file back until the index has read it. A note many files share is read once.
  const seen = new Map<string, boolean>();
  const gone = new Set(bad);
  const paths = new Set<string>();
  const byType = new Map<string, number>();
  for (const r of rows) {
    // Any kind of file (`publicFile` chose it, within the notes a check reads); judged by the index
    // only while every note linking it is the one the index read.
    const { state, stale } = index.referrersCurrent(r.path, seen);
    for (const p of stale) gone.add(p);
    if (state !== "current" || index.attachmentLeaving(r.path) !== "public") continue;
    paths.add(r.path);
    byType.set(r.ftype, (byType.get(r.ftype) ?? 0) + 1);
  }
  const groups = [...byType].map(([type, count]) => ({ type, count }));
  return { paths, gone, groups: { count: paths.size, groups, summary: summarise(groups) } };
}

/** Notes directly in `folder` a reader without the grant may see, every one checked against its file now. */
function freshCount(
  index: SearchIndex,
  vault: Vault,
  folder: string,
): { count: number; bad: Set<string> } {
  const shown = index.db
    .prepare(
      `select n.path from notes n where n.folder = ? and n.private = 0
       and n.path not in (select path from failed union select path from held)
       ${folder === "" ? NOT_GUIDELINES : ""}`,
    )
    .all(folder) as { path: string }[];
  const paths = shown.map((r) => r.path);
  const bad = unsafe(index, vault, paths);
  return { count: paths.length - bad.size, bad };
}

function listFolderIndexed(
  index: SearchIndex,
  vault: Vault,
  audience: Audience,
  now: number,
  input: TreeInput,
): FilesList {
  const db = index.db;
  const full = audience === "full";
  if (!full) index.syncHeld();
  const folder = input.folder;
  const limit = Math.min(Math.max(1, input.limit), MAX_PAGE);
  const pins = pinned(index, vault, audience);
  const complete = index.complete();
  const shownNote = full
    ? ""
    : "and n.private = 0 and n.path not in (select path from failed union select path from held)";

  // A folder the reader may not see answers as one that is not there.
  if (!full && folder !== "" && inPrivateFolder(folder)) return empty(folder, input);

  const origins = (paths: string[]) => {
    const m = new Map<string, { creator: string | null; byYou: boolean }>();
    for (const p of paths) {
      const o = index.origin(p);
      if (o) m.set(p, o);
    }
    return m;
  };

  const sign = (h: number | null) => (h ? now - h < DAY : false);
  const toFolder = (f: FolderDb): z.infer<typeof folderRow> => {
    const notes = full ? f.pub_notes + f.priv_notes : f.pub_notes;
    const tasks = full ? f.pub_tasks + f.priv_tasks : f.pub_tasks;
    const last = full ? Math.max(f.pub_last, f.priv_last) : f.pub_last;
    const isInbox = f.path.toLowerCase() === "inbox";
    return {
      kind: "folder",
      path: f.path,
      name: f.path.slice(f.path.lastIndexOf("/") + 1),
      notes,
      openTasks: tasks,
      lastChange: last > 0 ? last : null,
      changedToday: sign(last),
      madeByPompom: ownFolder(f.path) !== undefined,
      locked: inPrivateFolder(f.path),
      folded: f.path.toLowerCase() === "attachments",
      ...(isInbox ? { inbox: notes } : {}),
      pinned: pins.has(f.path),
    };
  };

  // A reader who may not see private notes is told only of namesakes it may see. A namesake note
  // made private since the index read it (Codex review), or a namesake file whose users went
  // private since (Codex, 16 November 2026), is passed over as if it were not there, so it shapes
  // neither the link's form nor whether there is one: the link is the one the index gives once it
  // has caught up (Codex recheck, 16 November 2026).
  const seen = full ? undefined : publicOnly(index);
  const linkOf = (path: string): string | undefined => {
    const all = index.resolver().namesakes(path, seen);
    if (full) return fileEmbed(path, all);
    const stale = unsafe(
      index,
      vault,
      all.filter((p) => /\.md$/i.test(p)),
    );
    const namesakes = all.filter((p) =>
      // A namesake file only shapes the link's form here, never is given out: past the referrers
      // `freshlyPublic` reads, the first ones decide, so the link still names the right file
      // (Codex's recheck of c-restricted-agents, finding 4).
      /\.md$/i.test(p)
        ? !stale.has(p)
        : freshlyPublic(index, vault, p, { beyondRead: "trust", leaving: true }),
    );
    return fileEmbed(path, namesakes);
  };

  const withLink = (link: string | undefined) => (link === undefined ? {} : { link });

  const embedsOf = (id: number): z.infer<typeof embed>[] => {
    const rows = db
      .prepare(
        `select distinct l.dest as dest from links l where l.src = ? and l.embed = 1 and l.status = 'ok'
         and l.dest is not null and lower(l.dest) not like '%.md' order by l.dest`,
      )
      .all(id) as { dest: string }[];
    const out: z.infer<typeof embed>[] = [];
    for (const { dest } of rows) {
      if (!full && index.attachmentLeaving(dest) !== "public") continue;
      // "Shared" counts the notes this reader may see, so it never hints at one it may not.
      const n = (
        db
          .prepare(
            `select count(distinct l.src) n from links l join notes n on n.id = l.src
             where l.dest = ? and l.embed = 1 ${shownNote}`,
          )
          .get(dest) as { n: number }
      ).n;
      out.push({
        path: dest,
        name: dest.slice(dest.lastIndexOf("/") + 1),
        type: fileType(dest),
        shared: n > 1,
        ...withLink(linkOf(dest)),
      });
    }
    return out;
  };

  type NoteDb = {
    id: number;
    path: string;
    title: string;
    icon: string | null;
    aliases: string;
    mtime: number;
    human_mtime: number | null;
    name_key: string;
    open: number;
  };
  const noteCols = `n.id, n.path, n.title, n.icon, n.aliases, n.mtime, n.human_mtime, n.name_key,
    (select count(*) from tasks t where t.note = n.id and t.done = 0) as open`;
  const toNote = (n: NoteDb, origin: { creator: string | null; byYou: boolean } | undefined) => {
    const agent =
      origin?.creator != null &&
      !["you", "pompom", "another app"].includes(origin.creator.toLowerCase());
    return {
      kind: "note" as const,
      path: n.path,
      title: n.title,
      ...(n.icon ? { icon: n.icon } : {}),
      fileName: n.path.slice(n.path.lastIndexOf("/") + 1),
      aliases: JSON.parse(n.aliases) as string[],
      modified: n.mtime,
      openTasks: n.open,
      changedToday: sign(n.human_mtime),
      agentMade: agent && origin?.byYou !== true,
      pinned: pins.has(n.path),
      embeds: embedsOf(n.id),
    };
  };

  // For a full-access reader: each file's notes that embed or link it, counted and the first five
  // named, read for the whole page in two statements, not one per file.
  const usesOf = (paths: string[]) => {
    const out = new Map<string, { uses: number; usedIn: { path: string; title: string }[] }>();
    if (paths.length === 0) return out;
    const list = JSON.stringify(paths);
    const counts = db
      .prepare(
        `select l.dest as dest, count(distinct l.src) as n from links l
         where l.dest in (select value from json_each(?)) group by l.dest`,
      )
      .all(list) as { dest: string; n: number }[];
    for (const c of counts) out.set(c.dest, { uses: c.n, usedIn: [] });
    const named = db
      .prepare(
        `select dest, path, title from (
           select u.dest as dest, n.path as path, n.title as title,
             row_number() over (partition by u.dest order by n.name_key, n.path) as k
           from (select distinct l.dest as dest, l.src as src from links l
                 where l.dest in (select value from json_each(?))) u
           join notes n on n.id = u.src)
         where k <= ${USED_IN} order by dest, k`,
      )
      .all(list) as { dest: string; path: string; title: string }[];
    for (const r of named) out.get(r.dest)?.usedIn.push({ path: r.path, title: r.title });
    return out;
  };

  // What is in this folder besides folders and notes, by type; for a full-access reader, how many
  // of them no note embeds or links.
  const groupsOf = () => {
    const rows = db
      .prepare(
        `select f.ftype as type, count(*) as count${full ? `, sum(${NO_NOTE}) as free` : ""} from files f
         where f.folder = ? and f.kind = 'file' ${full ? "" : `and ${publicFile("f", complete)}`}
         ${ownFilesHidden(folder)} group by f.ftype`,
      )
      .all(folder) as { type: string; count: number; free?: number }[];
    const groups = rows.map((r) => ({ type: r.type, count: r.count }));
    return {
      count: rows.reduce((n, r) => n + r.count, 0),
      groups,
      summary: summarise(groups),
      ...(full ? { free: rows.reduce((n, r) => n + (r.free ?? 0), 0) } : {}),
    };
  };
  const noteCount = (
    db
      .prepare(
        `select count(*) n from notes n where n.folder = ? ${shownNote} ${folder === "" ? NOT_GUIDELINES : ""}`,
      )
      .get(folder) as { n: number }
  ).n;

  const top = folder === "";
  const own: string[] = [];
  if (top) {
    const visibleOwn = (path: string) =>
      full ||
      (path.endsWith(".md")
        ? index.privacyOf(path) === "public"
        : index.attachmentPrivacy(path) === "public");
    for (const p of [GUIDELINES_PATH, PUBLIC_PINS, ...(full ? [PRIVATE_PINS, FOLDER_ICONS] : [])])
      if (db.prepare("select 1 from files where path = ?").get(p) && visibleOwn(p)) own.push(p);
  }

  // A later page of a folder's files leaves out the summary, told with the first page.
  const laterFiles = input.files === true && (!!input.after || (input.offset ?? 0) > 0);
  const base = {
    folder,
    sort: input.sort,
    noteCount,
    ...(laterFiles ? {} : { otherFiles: groupsOf() }),
    own,
  };

  // A filter: notes whose title, aliases or folder match, in path order.
  if (input.filter !== undefined && input.filter.trim() !== "") {
    // A cursor from before day phases (`{ a }`) is one of the text phase.
    const got = decode<{ ph?: unknown; a?: unknown }>(input.after);
    const cursor: FilterCursor | undefined =
      got && typeof got.a === "string"
        ? { ph: got.ph === "day" ? "day" : "text", a: got.a }
        : undefined;
    const found = filterNotes(index, input.filter, {
      limit,
      ...(cursor ? { after: cursor } : {}),
      publicOnly: !full,
      now,
    });
    const dayHits = new Set(found.paths.filter((_, i) => found.why[i] === "day"));
    const rows: NoteDb[] = [];
    const byPath = db.prepare(`select ${noteCols} from notes n where n.path = ?`);
    for (const p of found.paths) {
      const r = byPath.get(p) as NoteDb | undefined;
      if (r) rows.push(r);
    }
    const org = origins(rows.map((r) => r.path));
    const page: FilesList = {
      ...base,
      rows: rows.map((r) => ({
        ...toNote(r, org.get(r.path)),
        ...(dayHits.has(r.path) ? { why: "day" as const } : {}),
      })),
      ...(found.next ? { next: encode(found.next) } : {}),
      filter: input.filter,
    };
    if (found.peek) PEEK.set(page, found.peek);
    return page;
  }

  // The folder's other files, a page at a time: after the last one loaded, or from a place in
  // the folder's order (`offset`), so a grid scrolled far down asks for that stretch at once.
  if (input.files) {
    // Only the files in no note: asked by a full-access reader alone. Anyone else gets none,
    // never every file as if it were in no note.
    if (input.free && !full) return { ...base, rows: [] };
    // In the order a person reads names (the name key, then the path), by the index kept for it.
    // The cursor names the file to go on from; its place in the order is that file's own name key,
    // worked out here, never taken from the cursor, so no cursor can make a page repeat or skip.
    const named = input.offset === undefined ? decode<{ p?: unknown }>(input.after)?.p : undefined;
    const cursor = typeof named === "string" ? named : undefined;
    const rows = db
      .prepare(
        `select f.path, f.size, f.mtime, f.ftype, f.name_key as k from files f
         where f.folder = ? and f.kind = 'file' and (f.name_key, f.path) > (?, ?) ${full ? "" : `and ${publicFile("f", complete)}`}
         ${input.free ? `and ${NO_NOTE}` : ""}
         ${ownFilesHidden(folder)} order by f.name_key, f.path limit ? offset ?`,
      )
      .all(
        folder,
        cursor === undefined ? "" : fileNameKey(cursor),
        cursor ?? "",
        limit + 1,
        input.offset ?? 0,
      ) as {
      path: string;
      size: number;
      mtime: number;
      ftype: string;
      k: string;
    }[];
    const page = rows.slice(0, limit);
    const peek = rows.length > limit ? rows[limit]?.path : undefined;
    const shared = db.prepare(
      `select count(distinct l.src) n from links l join notes n on n.id = l.src where l.dest = ? and l.embed = 1 ${shownNote}`,
    );
    const used = full ? usesOf(page.map((f) => f.path)) : undefined;
    const last = page[page.length - 1];
    const out: FilesList = {
      ...base,
      rows: page.map((f) => ({
        kind: "file" as const,
        path: f.path,
        name: f.path.slice(f.path.lastIndexOf("/") + 1),
        type: f.ftype,
        size: f.size,
        modified: f.mtime,
        shared: ((shared.get(f.path) as { n: number }).n ?? 0) > 1,
        ...withLink(linkOf(f.path)),
        ...(used
          ? { uses: used.get(f.path)?.uses ?? 0, usedIn: used.get(f.path)?.usedIn ?? [] }
          : {}),
      })),
      ...(rows.length > limit && last ? { next: encode({ p: last.path }) } : {}),
    };
    if (peek !== undefined) FILE_PEEK.set(out, peek);
    return out;
  }

  // Folders, then notes, keyed so the next page starts exactly after the last row of this one.
  type Cur = { s: 0 | 1; k: string | number; p: string };
  const cur = decode<Cur>(input.after);
  const out: z.infer<typeof folderRow | typeof noteRow>[] = [];
  let last: Cur | undefined;
  const want = limit + 1;

  if (!cur || cur.s === 0) {
    const lastExpr = full ? "max(pub_last, priv_last)" : "pub_last";
    const after =
      cur === undefined
        ? ""
        : input.sort === "name"
          ? "and (name_key > ? or (name_key = ? and path > ?))"
          : `and (${lastExpr} < ? or (${lastExpr} = ? and path > ?))`;
    const args = cur === undefined ? [] : [cur.k, cur.k, cur.p];
    const order = input.sort === "name" ? "name_key, path" : `${lastExpr} desc, path`;
    // What a reader may not see is left out by the query, from indexes that hold only what is
    // seen, so the work follows the rows shown and not the folders hidden beside them.
    const seen = full ? "" : `and ${complete ? FOLDER_SEEN_COMPLETE : FOLDER_SEEN}`;
    const rows = db
      .prepare(`select * from folders where parent = ? ${seen} ${after} order by ${order} limit ?`)
      .all(folder, ...args, want) as FolderDb[];
    for (const f of rows) {
      if (!full && !publicFolder(f, complete)) continue;
      out.push(toFolder(f));
    }
  }

  if (out.length < want) {
    const c = cur && cur.s === 1 ? cur : undefined;
    const rest = want - out.length;
    const skip = folder === "" ? NOT_GUIDELINES : "";
    const after = c
      ? input.sort === "name"
        ? "and (n.name_key > ? or (n.name_key = ? and n.path > ?))"
        : "and (n.mtime < ? or (n.mtime = ? and n.path > ?))"
      : "";
    const order = input.sort === "name" ? "n.name_key, n.path" : "n.mtime desc, n.path";
    const rows = db
      .prepare(
        `select ${noteCols} from notes n where n.folder = ? ${shownNote} ${skip} ${after} order by ${order} limit ?`,
      )
      .all(folder, ...(c ? [c.k, c.k, c.p] : []), rest) as NoteDb[];
    const org = origins(rows.map((r) => r.path));
    for (const r of rows) out.push(toNote(r, org.get(r.path)));
  }

  const page = out.slice(0, limit);
  const tail = page[page.length - 1];
  if (out.length > limit && tail) {
    last =
      tail.kind === "folder"
        ? {
            s: 0,
            k:
              input.sort === "name"
                ? (
                    db.prepare("select name_key from folders where path = ?").get(tail.path) as {
                      name_key: string;
                    }
                  ).name_key
                : (tail.lastChange ?? 0),
            p: tail.path,
          }
        : {
            s: 1,
            k:
              input.sort === "name"
                ? (
                    db.prepare("select name_key from notes where path = ?").get(tail.path) as {
                      name_key: string;
                    }
                  ).name_key
                : tail.modified,
            p: tail.path,
          };
  }
  return {
    ...base,
    rows: page,
    ...(out.length > limit && last ? { next: encode(last) } : {}),
  };
}

/** A file `f` no note embeds or links. */
const NO_NOTE = "not exists (select 1 from links l where l.dest = f.path)";

/** Pompom's own files at the top, listed apart, are not counted among the folder's other files. */
function ownFilesHidden(folder: string): string {
  if (folder === "") return "and f.path != 'pompom.yaml'";
  if (folder.toLowerCase() === "private")
    return "and f.path not in ('Private/pins.yaml', 'Private/folder-icons.yaml')";
  return "";
}

function empty(folder: string, input: TreeInput): FilesList {
  return {
    folder,
    sort: input.sort,
    rows: [],
    noteCount: 0,
    otherFiles: { count: 0, groups: [], summary: "" },
    own: [],
  };
}

export const folderViewOutput = z.object({
  path: z.string(),
  /**
   * The folder's own note, if it has one: `index.md` or `<Folder>/<Folder>.md`, with its first few
   * paragraphs (`intro`), shown at the top of the folder's page as its introduction.
   */
  note: z
    .object({
      path: z.string(),
      title: z.string(),
      icon: z.string().nullable().optional(),
      intro: z.array(z.string()).optional(),
    })
    .optional(),
  /** Its notes, the folder's own note among them, most recently edited first, with the first line of each. */
  notes: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      icon: z.string().nullable().optional(),
      firstLine: z.string(),
      modified: z.number(),
    }),
  ),
  next: z.string().optional(),
  noteCount: z.number(),
});

/** What the folder overview shows: the folder's own note, else a page of its notes. */
export function viewFolder(
  index: SearchIndex,
  vault: Vault,
  audience: Audience,
  input: { path: string; limit: number; after?: string | undefined },
): z.infer<typeof folderViewOutput> | undefined {
  type View = z.infer<typeof folderViewOutput> | undefined;
  // A folder on disk with nothing in it is a folder too, though the index, which knows folders by
  // what they hold, has no row for it: its last note trashed, or made outside Pompom (a friend's report,
  // 6 November 2026). Shown empty, on Pompom's own screens and the terminal with the grant only.
  if (
    audience === "full" &&
    input.path !== "" &&
    folderState(index, input.path, audience) === "none" &&
    emptyFolderOnDisk(vault, input.path)
  )
    return { path: input.path, notes: [], noteCount: 0 };
  return guarded<View>(
    index,
    vault,
    audience,
    () => viewFolderIndexed(index, audience, input),
    (v) => (v ? [...(v.note ? [v.note.path] : []), ...v.notes.map((n) => n.path)] : []),
    (v, bad) => {
      if (!v) return v;
      const { note, ...rest } = v;
      return {
        ...rest,
        ...(note && !bad.has(note.path) ? { note } : {}),
        notes: v.notes.filter((n) => !bad.has(n.path)),
      };
    },
    () => undefined,
  );
}

function viewFolderIndexed(
  index: SearchIndex,
  audience: Audience,
  input: { path: string; limit: number; after?: string | undefined },
): z.infer<typeof folderViewOutput> | undefined {
  const full = audience === "full";
  if (!full) index.syncHeld();
  const path = input.path;
  if (folderState(index, path, audience) !== "shown") return undefined;
  const db = index.db;
  const shown = full
    ? ""
    : "and n.private = 0 and n.path not in (select path from failed union select path from held)";
  const leaf = path.slice(path.lastIndexOf("/") + 1);
  const own = (
    db
      .prepare(
        `select n.path, n.title, n.icon from notes n where n.folder = ? ${shown} order by n.path`,
      )
      .all(path) as { path: string; title: string; icon: string | null }[]
  ).find((n) => {
    const name = n.path
      .slice(n.path.lastIndexOf("/") + 1)
      .replace(/\.md$/i, "")
      .toLowerCase();
    return name === "index" || (path !== "" && name === leaf.toLowerCase());
  });
  const noteCount = (
    db.prepare(`select count(*) n from notes n where n.folder = ? ${shown}`).get(path) as {
      n: number;
    }
  ).n;
  // The folder always opens its page; its own note is the page's introduction and stays in the list
  // (14 November 2026: "a folder always opens its folder page").
  // On the first page only: a later page adds rows to a list already introduced.
  const note =
    own && !input.after
      ? { ...ownNote(db, own), ...(own.icon ? { icon: own.icon } : {}) }
      : undefined;
  const limit = Math.min(Math.max(1, input.limit), MAX_PAGE);
  const cur = decode<{ k: number; p: string }>(input.after);
  const rows = db
    .prepare(
      `select n.path, n.title, n.icon, n.mtime, (select p.text from paras p where p.note = n.id order by p.pos limit 1) as first
       from notes n where n.folder = ? ${shown}
       ${cur ? "and (n.mtime < ? or (n.mtime = ? and n.path > ?))" : ""}
       order by n.mtime desc, n.path limit ?`,
    )
    .all(path, ...(cur ? [cur.k, cur.k, cur.p] : []), limit + 1) as {
    path: string;
    title: string;
    icon: string | null;
    mtime: number;
    first: string | null;
  }[];
  const page = rows.slice(0, limit);
  const tail = page[page.length - 1];
  return {
    path,
    ...(note ? { note } : {}),
    notes: page.map((r) => ({
      path: r.path,
      title: r.title,
      ...(r.icon ? { icon: r.icon } : {}),
      firstLine: shownWords((r.first ?? "").split("\n")[0] ?? "").slice(0, 160),
      modified: r.mtime,
    })),
    noteCount,
    ...(rows.length > limit && tail ? { next: encode({ k: tail.mtime, p: tail.path }) } : {}),
  };
}

/** How much of a folder's own note its page shows: a few short paragraphs, never the whole note. */
const INTRO_PARAS = 3;
const INTRO_CHARS = 420;

/** A folder's own note with its first few paragraphs, a heading repeating its title left out. */
function ownNote(
  db: SearchIndex["db"],
  own: { path: string; title: string },
): { path: string; title: string; intro: string[] } {
  const paras = db
    .prepare(
      "select p.text from paras p join notes n on p.note = n.id where n.path = ? order by p.pos limit ?",
    )
    .all(own.path, INTRO_PARAS + 2) as { text: string }[];
  const intro: string[] = [];
  let left = INTRO_CHARS;
  for (const { text } of paras) {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t || t.replace(/^#+\s*/, "") === own.title) continue;
    // A picture or an embed alone, a rule or a fence says nothing as an opening.
    if (
      /^(?:(?:!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\))\s*)+$|^(?:-{3,}|\*{3,}|_{3,}|```.*|~~~.*)$/.test(
        t,
      )
    )
      continue;
    if (intro.length >= INTRO_PARAS || left <= 0) break;
    intro.push(t.length > left ? `${t.slice(0, left).trimEnd()}…` : t);
    left -= t.length;
  }
  return { path: own.path, title: own.title, intro };
}

export const pinOutput = z.object({
  path: z.string(),
  kind: z.enum(["note", "folder", "file"]),
  title: z.string(),
  icon: z.string().nullable().optional(),
  /** What it pointed at is gone: shown struck through, with Unpin. */
  gone: z.boolean(),
  /** Whether the pin is kept in the private pin file. Only for a reader who may see private pins. */
  private: z.boolean().optional(),
});

/**
 * The pins this reader may see: the public run, then the private run, each in its file's order. For a reader without the grant, only
 * public pins of things that are public now: judged again each time, so a note that became private
 * disappears from the list even before its pin has moved to the private file.
 */
export function listPins(
  index: SearchIndex,
  vault: Vault,
  audience: Audience,
): z.infer<typeof pinOutput>[] {
  type Pins = z.infer<typeof pinOutput>[];
  return guarded<Pins>(
    index,
    vault,
    audience,
    () => listPinsIndexed(index, vault, audience),
    (pins) => pins.filter((p) => p.kind === "note" && !p.gone).map((p) => p.path),
    (pins, bad) => pins.filter((p) => !bad.has(p.path)),
    () => [],
  );
}

function listPinsIndexed(
  index: SearchIndex,
  vault: Vault,
  audience: Audience,
): z.infer<typeof pinOutput>[] {
  const full = audience === "full";
  if (!full) index.syncHeld();
  const read = readPins(vault, { publicOnly: !full });
  // Only what can alter this reader's answer is waited on: never the private file, whose activity
  // would tell it private pins exist (docs/at-hand-tab-plan.md, section 2).
  if (!full && index.changeHeldOn([PUBLIC_PINS])) return [];
  // Each path once: one found in both files is listed on the side its privacy gives.
  const pins = full ? pinRuns({ index, vault }, read) : read;
  const out: z.infer<typeof pinOutput>[] = [];
  const db = index.db;
  const all: [string, boolean][] = [
    ...pins.public.map((p): [string, boolean] => [p, false]),
    ...(full ? pins.private.map((p): [string, boolean] => [p, true]) : []),
  ];
  for (const [path, priv] of all) {
    const row = /\.md$/i.test(path)
      ? (db.prepare("select title, icon from notes where path = ?").get(path) as
          | { title: string; icon: string | null }
          | undefined)
      : undefined;
    const isFolder = !row && !/\.md$/i.test(path) && folderState(index, path, "full") !== "none";
    const isFile =
      !row && !isFolder && db.prepare("select 1 from files where path = ?").get(path) !== undefined;
    const kind =
      row || /\.md$/i.test(path) ? "note" : isFolder ? "folder" : isFile ? "file" : "folder";
    const gone = !row && !isFolder && !isFile;
    if (!full) {
      if (gone) continue;
      if (inPrivateFolder(path)) continue;
      if (row ? index.privacyOf(path) !== "public" : false) continue;
      if (isFolder && folderState(index, path, "public") !== "shown") continue;
      if (isFile && !freshlyPublic(index, vault, path, { leaving: true })) continue;
    }
    out.push({
      path,
      kind,
      title: row?.title ?? path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, ""),
      ...(row?.icon ? { icon: row.icon } : {}),
      gone,
      ...(full ? { private: priv } : {}),
    });
  }
  return out;
}

/**
 * Whether a folder of the vault is there on disk, the vault's own (no link on the way, spelt as on
 * disk, nothing hidden), holding no notes or files the index could know: what an emptied folder is.
 */
export function emptyFolderOnDisk(vault: Vault, path: string): boolean {
  try {
    const dir = vault.resolve(path);
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    // The disk's own spelling, so a case-insensitive disk's other spelling is not this folder.
    if (realpathSync.native(dir) !== join(realpathSync.native(vault.root), path)) return false;
    const walk = (d: string): boolean =>
      readdirSync(d, { withFileTypes: true }).every((e) =>
        e.name.startsWith(".")
          ? true
          : e.isDirectory() && !e.isSymbolicLink()
            ? walk(join(d, e.name))
            : false,
      );
    return walk(dir);
  } catch {
    return false;
  }
}

/**
 * What would stop an emptied folder being removed: the first entry in it or its empty folders that
 * is neither a folder nor a `.DS_Store` file Finder left (a hidden file or folder, such as
 * `.obsidian`), by its path in the vault; undefined when nothing would. Only looks.
 */
export function emptyFolderBlocker(vault: Vault, path: string): string | undefined {
  const look = (d: string, rel: string): string | undefined => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".")) {
        const inner = look(join(d, e.name), `${rel}/${e.name}`);
        if (inner) return inner;
      } else if (!(e.name === ".DS_Store" && e.isFile())) return `${rel}/${e.name}`;
    }
    return undefined;
  };
  return look(vault.resolve(path), path);
}

/**
 * Remove an emptied folder and the empty folders inside it, with the `.DS_Store` files Finder
 * leaves, nothing else: checked whole first (emptyFolderBlocker), so a folder holding anything else
 * is named and left exactly as it was. Its parents are left as they are, empty or not. A file that
 * appears meanwhile stops the removal there (a folder is removed only when empty).
 */
export function removeEmptyFolder(vault: Vault, path: string): string | undefined {
  if (!emptyFolderOnDisk(vault, path)) return undefined;
  const blocker = emptyFolderBlocker(vault, path);
  if (blocker) return blocker;
  const rm = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".")) rm(join(d, e.name));
      else if (e.name === ".DS_Store" && e.isFile()) unlinkSync(join(d, e.name));
    }
    rmdirSync(d);
  };
  rm(vault.resolve(path));
  return undefined;
}
