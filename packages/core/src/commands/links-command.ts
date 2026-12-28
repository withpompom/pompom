import { z } from "zod";
import { coveredBacklinks } from "../filing/covered.ts";
import { sectionOf } from "../filing/section.ts";
import { linkSites, linkText } from "../links/link-mention.ts";
import { indexedText, type MentionPassage, mentionPassages } from "../links/mention-passages.ts";
import { mentions } from "../links/mentions.ts";
import { parseTree, textOf } from "../markdown/parse.ts";
import { propertyWords } from "../markdown/remark-obsidian.ts";
import { matchingNotes } from "../search/search.ts";
import type { SearchIndex } from "../search/store.ts";
import { backlinkRows } from "../tables/backlink-row.ts";
import { taskBacklinks } from "../tasks/day-backlinks.ts";
import { shownWords } from "../tasks/shown-words.ts";
import { clashKey, hasHiddenPart, isStagingPath } from "../vault/paths.ts";
import { sha256 } from "../write/records.ts";
import { AUTHOR } from "./author.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";

/**
 * Whether a name is the path of the note a page of Pompom's has open. That note gone (deleted, or
 * renamed outside Pompom), its path is gone, never another note found by the same name: a save went
 * into that one when both held the same text, and Delete or Rename took it whatever it held (12
 * December 2026). A name typed in the terminal is looked up as any name.
 */
export const isPagePath = (ctx: Context, name: string): boolean =>
  ctx.options.client === "browser" && /\.md$/i.test(name);

/** A path as its file is spelt on the disk, where that ignores case and how accents are written. */
function asOnDisk(ctx: Context, path: string): string {
  try {
    return ctx.vault().statAsSpelt(path)?.path ?? path;
  } catch {
    return path;
  }
}

/** The note a user means: a vault path, or a title or alias resolved as a link would be. */
export function findNote(
  ctx: Context,
  name: string,
): { id: number; path: string; title: string; icon: string | null; aliases: string[] } {
  const idx = ctx.index();
  const at = idx.db.prepare("select id, path, title, icon, aliases from notes where path = ?");
  const exact = isPagePath(ctx, name);
  const byPath = at.get(name) ?? at.get(exact ? asOnDisk(ctx, name) : `${name}.md`);
  if (exact && !byPath) throw new CommandError("not_found", `No note called "${name}".`);
  const row = (byPath ??
    (() => {
      const r = idx.resolver().resolveTarget(name, "", false);
      return r.to
        ? idx.db
            .prepare("select id, path, title, icon, aliases from notes where path = ?")
            .get(r.to)
        : undefined;
    })()) as
    | { id: number; path: string; title: string; icon: string | null; aliases: string }
    | undefined;
  if (!row) throw new CommandError("not_found", `No note called "${name}".`);
  return { ...row, aliases: JSON.parse(row.aliases) };
}

/**
 * `findNote` for Pompom's own screens, which open a note the index has not read yet from its file
 * (docs/save-wait-step3-plan.md, Part D): while the index has not read the whole vault (a whole
 * check under way, above all a big vault's first build, or a note that failed to index), a note on
 * the disk is no less a note for not being reached. Only a vault path to a
 * Markdown file there in exactly that spelling, not hidden and not through a linked folder, as the
 * index itself would take it; its id is one no row has, so what the index knows of it is nothing.
 * A guest's scope keeps to the index (`scope.findNote`).
 */
export function findNoteOrFile(
  ctx: Context,
  name: string,
): ReturnType<typeof findNote> & { unread?: true } {
  const idx = ctx.index();
  const path = /\.md$/i.test(name) ? name : `${name}.md`;
  const vault = ctx.vault();
  const fromFile = () => {
    // A page's own path is looked for on the disk all the same: the index may be one file behind
    // (made this moment), and no other note answers for it (Codex, 12 December 2026).
    if (idx.complete() && !isPagePath(ctx, name)) return undefined;
    let there = false;
    try {
      // An empty part (`B//b.md`) or a journal's staging name is never a path the index holds.
      there =
        !path.split("/").includes("") &&
        !hasHiddenPart(path) &&
        !isStagingPath(path) &&
        !vault.throughLink(path) &&
        vault.statAsSpelt(path)?.path === path;
    } catch {}
    if (!there) return undefined;
    const title = path.replace(/^.*\//, "").replace(/\.md$/i, "");
    return { id: -1, path, title, icon: null, aliases: [], unread: true as const };
  };
  let found: ReturnType<typeof findNote>;
  try {
    found = findNote(ctx, name);
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== "not_found") throw error;
    const file = fromFile();
    if (!file) throw error;
    return file;
  }
  // A path the index has not read, found by name as another note (an indexed namesake in another
  // folder): the file asked for is opened, not its namesake (Codex review). The same name told
  // apart by case alone is the same file on a disk that ignores case: its row is kept (recheck).
  if (found.path !== path && found.path !== name && clashKey(found.path) !== clashKey(path))
    return fromFile() ?? found;
  return found;
}

/** What a backlink says when the other note embeds this one, or part of it. */
function embedLabel(raw: string): string {
  const anchor = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1).replace(/\|.*$/, "") : "";
  if (!anchor) return "Embeds this note";
  if (anchor.startsWith("^")) return "Embeds a paragraph from this note";
  return `Embeds the section "${anchor.split("#").pop()}"`;
}

/**
 * The paragraph a link is in: the last paragraph starting on or before its line, when that paragraph
 * holds the link's words. A link in a heading or an HTML block is in no paragraph of the index, and
 * the one before it would show words about something else (15 November 2026: a backlink to
 * Shopping showed a passage without "Shopping"): its own line is shown instead, read as words.
 */
function paragraphAt(
  idx: SearchIndex,
  note: number,
  line: number,
  name: string | null,
  text: () => string | undefined,
): string {
  const r = idx.db
    .prepare("select text from paras where note = ? and line <= ? order by line desc limit 1")
    .get(note, line) as { text: string } | undefined;
  // A Markdown link's words are not kept in the index: its paragraph is shown as before.
  if (!name) return r?.text ?? "";
  const lower = name.toLowerCase();
  if (r?.text.toLowerCase().includes(lower)) return r.text;
  const own = text()?.split("\n")[line - 1];
  if (own !== undefined) {
    const words = textOf(parseTree(own.replace(/<\/?[a-z][^<>]*>/gi, " ")))
      .replace(/\s+/g, " ")
      .trim();
    if (words.toLowerCase().includes(lower)) return words;
  }
  return r?.text ?? "";
}

const link = z.object({
  raw: z.string(),
  to: z.string().nullable(),
  status: z.enum(["ok", "broken", "blocked"]),
  reason: z.string().optional(),
  embed: z.boolean(),
  line: z.number(),
});

const tableRow = z.object({
  in: z.string(),
  cells: z.array(z.object({ header: z.string(), value: z.string() })),
});

/** An unlinked mention: its words, and where it is, so Link can change that line or nothing. */
const mentionPassage = z.object({
  from: z.string(),
  text: z.string(),
  /** Where Link acts: the mention's place in the note's text, and its one-based line; absent
   * where Link cannot act (code, a header, a note not read as indexed, a link it could not write). */
  at: z.number().optional(),
  line: z.number().optional(),
  /** The note's hash when read, which `link mention` checks. */
  hash: z.string().optional(),
  /** Written in a table's row: where, and the row's cells with their columns' names. */
  row: tableRow.optional(),
});

export const links = defineCommand({
  name: "links",
  summary: "Backlinks, outgoing links and unlinked mentions of a note",
  input: z.object({
    note: z.string().min(1).describe("A note's title, alias or path"),
    limit: z
      .number()
      .int()
      .positive()
      .max(5000)
      .default(200)
      .describe("How many backlinks to list"),
    mentions: z.boolean().default(true).describe("Also find unlinked mentions"),
    /** Asked by Today and a day's page alone, which have the To do card beside the links. */
    withoutTodo: z
      .boolean()
      .default(false)
      .describe("For a day: leave out, and count, the open tasks its To do lists"),
  }),
  output: z.object({
    note: z.string(),
    outgoing: z.array(link),
    backlinks: z.array(
      z.object({
        from: z.string(),
        raw: z.string(),
        line: z.number(),
        embed: z.boolean(),
        text: z.string(),
        /** Written in a table's row: where (its heading, or the note's title) and the row's other
         * cells, each with its column's name; `text` is then the row's words. */
        row: tableRow.optional(),
      }),
    ),
    /** All backlinks; the list holds at most `limit` of them. */
    backlinkCount: z.number(),
    /** The count is not complete: there may be more backlinks than `backlinkCount`, left
     *  uncounted. A guest's answer counts the linking notes past the page only up to a cap
     *  (scope.ts, BACKLINK_SOURCES_COUNTED), and says so too when its search past the cap ends on
     *  sources it may not read. */
    more: z.boolean().optional(),
    /**
     * Backlinks left out because this note already shows them as echoes (night filing, "no double
     * showing"): said beside the count (review of the Echoes section, 21 November 2026).
     */
    echoed: z.number().optional(),
    /** A day's backlinks left out because its To do card lists them: open tasks due that day. */
    inTodo: z.number().optional(),
    /** The passages shown in this note's own Echoes section, said in its header as "6 echoes"
     *  (24 November 2026: "how about just '6 echoes'?"). */
    echoes: z.number().optional(),
    unlinked: z.array(mentionPassage),
  }),
  positional: ["note"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note: name, limit, mentions: findMentions, withoutTodo }) {
    const idx = ctx.index();
    // A note not read yet has no links in the index: its page shows none until it is (Part D).
    const note = findNoteOrFile(ctx, name);
    const outgoing = (
      idx.db
        .prepare(
          "select raw, dest, status, reason, embed, line from links where src = ? order by line, rowid",
        )
        .all(note.id) as {
        raw: string;
        dest: string | null;
        status: "ok" | "broken" | "blocked";
        reason: string | null;
        embed: number;
        line: number;
      }[]
    ).map((l) => ({
      raw: l.raw,
      to: l.dest,
      status: l.status,
      ...(l.reason ? { reason: l.reason } : {}),
      embed: l.embed === 1,
      line: l.line,
    }));
    // Passages this note already shows through its embeds are left out of its backlinks, before
    // counting and paging (night filing, no double showing).
    const covered = coveredBacklinks(idx, (p) => readText(ctx, p), note);
    const echoed = (b: { path: string; line: number }) =>
      covered.some((c) => c.from === b.path && c.line === b.line);
    // On a day's page, the open tasks its To do card lists are there and not here as well.
    // One already left out as an echo is counted there.
    const inTodo = (withoutTodo ? taskBacklinks(idx, (p) => readText(ctx, p), note) : []).filter(
      (t) => !echoed({ path: t.from, line: t.line }),
    );
    const todoLinks = new Set(inTodo.map((t) => t.link));
    const todoTasks = new Set(inTodo.map((t) => `${t.task}\0${t.from}`)).size;
    const isCovered = (b: { link: number; path: string; line: number }) =>
      echoed(b) || todoLinks.has(b.link);
    const left = covered.length + inTodo.length;
    // The first page of backlinks comes sorted from SQLite, and the full count separately.
    const back = (
      idx.db
        .prepare(
          "select l.rowid link, n.id, n.path, l.raw, l.line, l.source, l.embed, l.target, l.anchor, l.display from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok' and n.id != ? order by n.path, l.line limit ?",
        )
        .all(note.path, note.id, limit + left) as {
        link: number;
        id: number;
        path: string;
        raw: string;
        line: number;
        source: string;
        embed: number;
        target: string | null;
        anchor: string | null;
        display: string | null;
      }[]
    )
      .filter((b) => b.source === "property" || !isCovered(b))
      .slice(0, limit);
    const backlinkCount =
      (
        idx.db
          .prepare("select count(*) n from links where dest = ? and status = 'ok' and src != ?")
          .get(note.path, note.id) as { n: number }
      ).n - left;
    // Each linking note is read at most once, and only when a link is in no paragraph of its own.
    const texts = new Map<string, string | undefined>();
    const textOfNote = (path: string) => {
      if (!texts.has(path)) texts.set(path, readText(ctx, path));
      return texts.get(path);
    };
    const rowOf = backlinkRows(idx, (p) => readText(ctx, p));
    const backlinks = back.map((b) => {
      const inRow = rowOf(b);
      return {
        from: b.path,
        raw: b.raw,
        line: b.line,
        embed: b.embed === 1,
        // An embed has no text of its own; a link in the properties has no paragraph; one in a
        // table's row is that row's words, not the whole table's.
        text: inRow
          ? inRow.text
          : b.source === "property"
            ? // As words, the way the link reads, never its brackets.
              `In its properties: ${propertyWords(b.raw)}`
            : b.embed === 1
              ? embedLabel(b.raw)
              : paragraphAt(
                  idx,
                  b.id,
                  b.line,
                  // The words a wikilink shows where it is written, as the paragraph's text has them.
                  b.source === "body" ? (b.display ?? (b.target || b.anchor || null)) : null,
                  () => textOfNote(b.path),
                ),
        ...(inRow ? { row: inRow.row } : {}),
      };
    });
    const unlinked = findMentions ? unlinkedOf(idx, note, (p) => readText(ctx, p)) : [];
    // The passages its own Echoes section shows, as its text stands.
    const ownText = readText(ctx, note.path);
    const own = ownText === undefined ? undefined : sectionOf(note.path, ownText);
    const echoes = own?.kind === "owned" ? own.entries.length : 0;
    unlinked.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    return {
      note: note.path,
      outgoing,
      backlinks,
      backlinkCount,
      ...(covered.length ? { echoed: covered.length } : {}),
      ...(todoTasks ? { inTodo: todoTasks } : {}),
      ...(echoes ? { echoes } : {}),
      unlinked,
    };
  },
  scoped({ scope }, { note, limit, mentions: findMentions, withoutTodo }) {
    if (withoutTodo)
      throw new CommandError("refused", "Leaving out the day's To do needs Private access.");
    return scope.links(note, { limit, mentions: findMentions });
  },
  format: (o) => {
    const lines = [
      o.note,
      "",
      `Backlinks (${o.more ? "at least " : ""}${o.backlinkCount}${o.more || o.backlinkCount > o.backlinks.length ? `, first ${o.backlinks.length} shown` : ""})`,
    ];
    for (const b of o.backlinks)
      lines.push(
        `  ${b.from}: ${b.row ? `a row in ${b.row.in}: ` : ""}${shownWords(b.text).replace(/\s+/g, " ").slice(0, 100)}`,
      );
    if (o.inTodo) lines.push(`  ${o.inTodo} more in that day's To do`);
    lines.push("", `Links out (${o.outgoing.length})`);
    for (const l of o.outgoing)
      lines.push(
        `  ${l.embed ? "!" : ""}[[${l.raw}]] ${l.status === "ok" ? `→ ${l.to}` : `${l.status}: ${l.reason ?? ""}`}`,
      );
    lines.push("", `Unlinked mentions (${o.unlinked.length})`);
    for (const u of o.unlinked)
      lines.push(
        `  ${u.from}${u.line ? `:${u.line}` : ""}: ${u.row ? `a row in ${u.row.in}: ` : ""}${shownWords(u.text).replace(/\s+/g, " ").slice(0, 100)}`,
      );
    return lines.join("\n");
  },
});

/**
 * A note's unlinked mentions: notes naming it, by title or alias, without linking to it. The index
 * finds candidates by each name; the text check confirms them.
 */
export function unlinkedOf(
  idx: SearchIndex,
  note: { id: number; path: string; title: string; icon?: string | null; aliases: string[] },
  read?: (path: string) => string | undefined,
): MentionPassage[] {
  const names = [note.title, ...note.aliases];
  const candidates = new Set<number>();
  for (const n of names) for (const id of matchingNotes(idx, `"${n}"`, 300)) candidates.add(id);
  const linked = new Set<string>();
  if (candidates.size)
    for (const r of idx.db
      .prepare(
        "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok'",
      )
      .all(note.path) as { path: string }[])
      linked.add(r.path);
  const unlinked: MentionPassage[] = [];
  const noteOf = idx.db.prepare("select path, title, hash from notes where id = ?");
  const parasOf = idx.db.prepare("select text, line from paras where note = ? order by pos");
  for (const id of candidates) {
    const n = noteOf.get(id) as { path: string; title: string; hash: string | null };
    if (n.path === note.path || linked.has(n.path)) continue;
    const paras = parasOf.all(id) as { text: string; line: number }[];
    if (!paras.some((p) => names.some((name) => mentions(p.text, name)))) continue;
    // Read only a note that does name it, and only as the index read it.
    const text = read ? indexedText(read, n.path, n.hash) : undefined;
    const target = text ? linkTarget(idx, note, n.path) : undefined;
    unlinked.push(...mentionPassages(n.path, n.title, paras, names, text, target));
  }
  return unlinked;
}

/**
 * The words a link from `from` to `note` is written with: its title, or its path without `.md`
 * where the title would reach another note from there (two notes called "Dentist"); undefined when
 * neither reaches it from there, as the resolver would read it (Codex review: a path that is the
 * end of another note's path), so Link is not offered.
 */
export function linkTarget(
  idx: SearchIndex,
  note: { path: string; title: string },
  from: string,
): string | undefined {
  const reaches = (t: string) => idx.resolver().resolveTarget(t, from, false).to === note.path;
  if (reaches(note.title)) return note.title;
  const bare = note.path.replace(/\.md$/i, "");
  return reaches(bare) ? bare : undefined;
}

/** A note's text as it is now, or undefined if it cannot be read. */
function readText(ctx: Context, path: string): string | undefined {
  try {
    return ctx.vault().read(path);
  } catch {
    return undefined;
  }
}

/**
 * Whether a link's name reaches a note from the note it is written in, as the resolver reads it
 * (a title, an alias, a file name, a path's end; any note, not only search's first rows): what the
 * `[[` list asks before it offers to Create a note of that name. Yes or no, never which note, and
 * never a failure for a name that reaches nothing.
 */
export const linkReaches = defineCommand({
  name: "link reaches",
  summary: "Whether a link's name reaches a note from the note it is in",
  input: z.object({
    link: z.string().min(1).max(1000).describe("The link's name, as written between [[ and ]]"),
    from: z.string().max(1000).default("").describe("The note the link is in"),
  }),
  output: z.object({ reaches: z.boolean() }),
  positional: ["link"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { link, from }) {
    // The note being written by its exact path, inside the vault (it may not be saved yet).
    if (from) ctx.vault().resolve(from);
    const r = ctx.index().resolver().resolveTarget(link.trim(), from, false);
    return { reaches: r.status === "ok" && !!r.to && /\.md$/i.test(r.to) };
  },
  format: (o) => (o.reaches ? "It reaches a note." : "It reaches no note."),
});

/**
 * Link one unlinked mention where it is written (23 November 2026): the user's own action on the user's own
 * words, so written at once, in ink, with history, as one change `change undo` takes back. The
 * line must be the one listed, in the note as listed (its hash), or nothing is written.
 */
export const linkMention = defineCommand({
  name: "link mention",
  summary: "Make an unlinked mention a link, where it is written",
  input: z.object({
    note: z.string().min(1).describe("The note mentioned: its title, alias or path"),
    from: z.string().min(1).max(1000).describe("The note the mention is in"),
    at: z.number().int().min(0).describe("The mention's place in the note, as `links` lists it"),
    hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe("The note's hash, as `links` lists it"),
  }),
  output: z.object({
    from: z.string(),
    line: z.number(),
    /** The link written, such as [[Dentist|dentist]]. */
    link: z.string(),
    /** The words it shows, as they were written: what a screen says was linked. */
    words: z.string(),
    hash: z.string(),
    /** The journalled change, which `change undo` takes back. */
    change: z.number(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note: name, from, at, hash }) {
    const idx = ctx.index();
    const note = findNote(ctx, name);
    const w = ctx.writer();
    const bytes = w.read(from);
    if (!bytes) throw new CommandError("not_found", `No note called "${from}".`);
    if (sha256(bytes) !== hash)
      throw new CommandError("conflict", `${from} has changed since it was listed. Look again.`);
    const text = bytes.toString("utf8");
    const again = () =>
      new CommandError("conflict", `${from} no longer mentions ${note.title} there. Look again.`);
    // Bytes that are not UTF-8 would not be written back as they were.
    if (!Buffer.from(text, "utf8").equals(bytes)) throw again();
    // Only a place the list itself offers: the same reader, on this very text, finds a mention
    // starting here (Codex review: a valid hash with another line reached code and properties).
    const site = linkSites(text, [note.title, ...note.aliases]).find((s) => s.at === at);
    const target = linkTarget(idx, note, from);
    const link =
      site && target !== undefined ? linkText(target, site.words, site.inTable) : undefined;
    if (!site || link === undefined) throw again();
    const r = w.change({
      kind: "link mention",
      author: AUTHOR,
      reason: `Linked a mention of ${note.title}`,
      ops: [
        {
          op: "write",
          path: from,
          content: text.slice(0, site.at) + link + text.slice(site.end),
          expected: hash,
        },
      ],
    });
    return {
      from,
      line: site.line,
      link,
      words: site.words,
      hash: sha256(w.read(from) ?? Buffer.from("")),
      change: r.id,
    };
  },
  scoped() {
    // The user's own action on the user's words: never for a client without the Private grant.
    throw new CommandError("refused", "Mentions cannot be linked here.");
  },
  format: (o) => `Linked ${o.link} in ${o.from}, line ${o.line}.`,
});
