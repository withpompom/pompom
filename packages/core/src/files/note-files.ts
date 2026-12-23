// A note's own files (docs/note-files-plan.md, sections 2 and 8): every file that is not a note
// and that the note embeds or links to, each once, in the order they first appear. The screen's
// "2 pictures, 1 PDF" and its row of tiles are worked out from this list, so there is one source.
//
// Pompom's own screens (and a reader with the Private grant) read it from the index here; a reader
// who may not see private notes gets it through the Scope (privacy/scope.ts, `noteFiles`), which
// reads the note as it is now and checks every file and every counted note afresh.

import { z } from "zod";
import { fileEmbed } from "../links/file-link.ts";
import { fileType } from "../search/file-type.ts";
import type { SearchIndex } from "../search/store.ts";
import { USED_IN } from "./tree.ts";

export const noteFile = z.object({
  path: z.string(),
  name: z.string(),
  /** picture, pdf, audio, video or other: core's `fileType`, the Files panel's kinds. */
  kind: z.enum(["picture", "pdf", "audio", "video", "other"]),
  /** Bytes, as the index last saw the file. */
  size: z.number(),
  /** Embedded (`![[…]]`, `![](…)`, or `![[…]]` in a property), or only linked to. */
  how: z.enum(["embedded", "linked"]),
  /** The line it first appears on in the note's body; null when it is named only in properties. */
  line: z.number().nullable(),
  /** The body embeds it, so it has a place to show; otherwise a click opens it. */
  inText: z.boolean(),
  /** How many other notes embed or link it, among those the reader may see. */
  others: z.number(),
  /** The Markdown that embeds it from another note (Copy link). */
  link: z.string(),
  /**
   * The first of those other notes, by name, for a picture's Used in (16 November 2026):
   * Pompom's own screens only, as a folder's tiles name them; never given to a scoped reader.
   */
  usedIn: z.array(z.object({ path: z.string(), title: z.string() })).optional(),
});
export type NoteFile = z.infer<typeof noteFile>;

/** One link of the note, in the order the note holds them. */
export interface FileUse {
  dest: string;
  embed: boolean;
  /** "property" for a link in the note's properties; anything else is in the body. */
  source: string;
  line: number;
}

/**
 * Each file once, embedded files first and then linked ones, each by where it first appears in the
 * body; files named only in properties last, in the properties' order. `uses` come in the note's
 * own order (the index's rows by rowid, or the parser's), which decides ties on one line.
 */
export function groupUses(uses: readonly FileUse[]): {
  dest: string;
  how: "embedded" | "linked";
  line: number | null;
  inText: boolean;
}[] {
  const by = new Map<
    string,
    { dest: string; embedded: boolean; first: number; line: number | null; place: number | null }
  >();
  uses.forEach((u, i) => {
    const body = u.source !== "property";
    const f = by.get(u.dest) ?? {
      dest: u.dest,
      embedded: false,
      first: i,
      line: null,
      place: null,
    };
    if (u.embed) f.embedded = true;
    if (body && (f.line === null || u.line < f.line)) f.line = u.line;
    if (body && u.embed && (f.place === null || u.line < f.place)) f.place = u.line;
    by.set(u.dest, f);
  });
  const order = (f: { embedded: boolean; line: number | null }) =>
    f.line === null ? 2 : f.embedded ? 0 : 1;
  return [...by.values()]
    .sort((a, b) => order(a) - order(b) || (a.line ?? 0) - (b.line ?? 0) || a.first - b.first)
    .map((f) => ({
      dest: f.dest,
      how: f.embedded ? ("embedded" as const) : ("linked" as const),
      line: f.place ?? f.line,
      inText: f.place !== null,
    }));
}

/** The note's files for Pompom's own screens: every file, every note counted. */
export function noteFilesFull(index: SearchIndex, notePath: string): NoteFile[] {
  const db = index.db;
  const note = db.prepare("select id from notes where path = ?").get(notePath) as
    | { id: number }
    | undefined;
  if (!note) return [];
  // One read of the note's links that reach a file (not a note, not a folder, not missing).
  const rows = db
    .prepare(
      `select l.dest as dest, l.embed as embed, l.source as source, l.line as line, f.size as size
       from links l join files f on f.path = l.dest and f.kind = 'file'
       where l.src = ? and l.status = 'ok' and l.dest is not null and lower(l.dest) not like '%.md'
       order by l.rowid`,
    )
    .all(note.id) as { dest: string; embed: number; source: string; line: number; size: number }[];
  if (rows.length === 0) return [];
  const sizes = new Map(rows.map((r) => [r.dest, r.size]));
  // The other notes that embed or link each, in one grouped read.
  const others = new Map(
    (
      db
        .prepare(
          `select l.dest as dest, count(distinct l.src) as n from links l
           where l.dest in (select dest from links where src = ?) and l.src != ? and l.status = 'ok'
           group by l.dest`,
        )
        .all(note.id, note.id) as { dest: string; n: number }[]
    ).map((r) => [r.dest, r.n]),
  );
  // The first few of them by name, in the order a folder's tiles name them, in one read.
  const named = new Map<string, { path: string; title: string }[]>();
  for (const r of db
    .prepare(
      `select dest, path, title from (
         select u.dest as dest, n.path as path, n.title as title,
           row_number() over (partition by u.dest order by n.name_key, n.path) as k
         from (select distinct l.dest as dest, l.src as src from links l
               where l.dest in (select dest from links where src = ?) and l.src != ?
                 and l.status = 'ok') u
         join notes n on n.id = u.src)
       where k <= ${USED_IN} order by dest, k`,
    )
    .all(note.id, note.id) as { dest: string; path: string; title: string }[]) {
    const list = named.get(r.dest) ?? [];
    list.push({ path: r.path, title: r.title });
    named.set(r.dest, list);
  }
  const resolver = index.resolver();
  return groupUses(rows.map((r) => ({ ...r, embed: r.embed === 1 }))).map((f) => ({
    ...toFile(f, sizes.get(f.dest) ?? 0, others.get(f.dest) ?? 0, resolver.namesakes(f.dest)),
    usedIn: named.get(f.dest) ?? [],
  }));
}

export function toFile(
  f: ReturnType<typeof groupUses>[number],
  size: number,
  others: number,
  namesakes: readonly string[],
): NoteFile {
  return {
    path: f.dest,
    name: f.dest.slice(f.dest.lastIndexOf("/") + 1),
    kind: fileType(f.dest) as NoteFile["kind"],
    size,
    how: f.how,
    line: f.line,
    inText: f.inText,
    others,
    link: fileEmbed(f.dest, namesakes),
  };
}
