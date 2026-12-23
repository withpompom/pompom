// No double showing (docs/night-filing-plan.md, section 6): a daily passage that a note's body
// already shows through a working embed is left out of that note's backlinks, filtered before
// counting and paging, so pages stay full and counts true. Other passages from the same day still
// show; if the embed breaks or goes, the backlink returns. Any embed of a daily block counts,
// whoever wrote it.
import { parseNote } from "../markdown/parse.ts";
import type { SearchIndex } from "../search/store.ts";
import { passagesOf } from "./passages.ts";
import { sectionOf } from "./section.ts";

/** Each daily block's lines, by the day's path and hash, so a note opened again parses nothing. */
const ranges = new Map<string, Map<string, [number, number]>>();
const MAX_KEPT = 2000;

function blockLines(path: string, hash: string, read: () => string | undefined) {
  const key = `${path}\n${hash}`;
  const had = ranges.get(key);
  if (had) return had;
  const text = read();
  const out = new Map<string, [number, number]>();
  if (text !== undefined) {
    const note = parseNote(path, text);
    for (const p of passagesOf(note, text).passages)
      if (p.blockId) out.set(p.blockId, [p.line, p.endLine]);
    // A block too short to be a passage of its own is embedded all the same: its own line.
    for (const p of note.paragraphs)
      if (p.blockId && !out.has(p.blockId)) out.set(p.blockId, [p.line, p.line]);
  }
  if (ranges.size >= MAX_KEPT) ranges.delete(ranges.keys().next().value as string);
  ranges.set(key, out);
  return out;
}

/**
 * The daily lines `note`'s own embeds already show: each day's path with the line spans of the
 * blocks embedded from it. `shown` limits them to days the reader may see (they are only ever
 * left out, never added). A backlink from a day whose line falls in a span is covered, however its
 * link reached the note: directly, or only as a shadow among what a guest may see (Codex, 29
 * November 2026).
 */
export function coveredSpans(
  index: SearchIndex,
  read: (path: string) => string | undefined,
  note: { id: number; path: string },
  shown: (path: string) => boolean = () => true,
  /**
   * The note's embeds of daily blocks, as each day's path and the block's anchor, where the caller
   * resolves them itself: a guest's view, where an embed whose global destination is a private
   * namesake still reaches the public day (Codex recheck, 29 November 2026). By default, the
   * index's own destinations.
   */
  dayEmbeds?: Array<{ day: string; anchor: string }>,
): Map<string, Array<[number, number]>> {
  const embeds =
    dayEmbeds ??
    (index.db
      .prepare(
        `select distinct l.dest as day, l.anchor as anchor from links l
       where l.src = ? and l.embed = 1 and l.source = 'body' and l.status = 'ok' and l.anchor like '^%' and l.dest like 'Daily/%'`,
      )
      .all(note.id) as { day: string; anchor: string }[]);
  const out = new Map<string, Array<[number, number]>>();
  if (embeds.length === 0) return out;
  const hashOf = index.db.prepare("select hash from notes where path = ?");
  const byDay = new Map<string, { hash: string; ids: Set<string> }>();
  for (const e of embeds) {
    if (!e.anchor.startsWith("^") || !e.day.startsWith("Daily/")) continue;
    let d = byDay.get(e.day);
    if (!d) {
      const row = hashOf.get(e.day) as { hash: string | null } | undefined;
      if (!row) continue;
      d = { hash: row.hash ?? "", ids: new Set<string>() };
      byDay.set(e.day, d);
    }
    d.ids.add(e.anchor.slice(1));
  }
  for (const [day, d] of byDay) {
    if (day === note.path || !shown(day)) continue;
    const lines = blockLines(day, d.hash, () => read(day));
    const spans = [...d.ids].map((id) => lines.get(id)).filter((r): r is [number, number] => !!r);
    if (spans.length) out.set(day, spans);
  }
  return out;
}

/** Whether a backlink from `from` at `line` sits in one of `spans` (coveredSpans). */
export function inSpans(
  spans: Map<string, Array<[number, number]>>,
  from: string,
  line: number,
): boolean {
  return spans.get(from)?.some(([a, b]) => line >= a && line <= b) ?? false;
}

/**
 * The backlinks into `note` that its own embeds already show: as source path and line. `shown`
 * limits them to sources the reader may see (they are only ever left out, never added).
 */
export function coveredBacklinks(
  index: SearchIndex,
  read: (path: string) => string | undefined,
  note: { id: number; path: string },
  shown: (path: string) => boolean = () => true,
): Array<{ from: string; line: number }> {
  const spans = coveredSpans(index, read, note, shown);
  const out: Array<{ from: string; line: number }> = [];
  if (spans.size === 0) return out;
  const links = index.db.prepare(
    "select l.line as line from links l join notes n on n.id = l.src where n.path = ? and l.dest = ? and l.status = 'ok'",
  );
  for (const day of spans.keys())
    for (const r of links.all(day, note.path) as { line: number }[])
      if (inSpans(spans, day, r.line)) out.push({ from: day, line: r.line });
  return out;
}

/** Each note's owned "Echoes from your daily notes" section, as its first and last lines, by path and hash. */
const sections = new Map<string, [number, number] | null>();

function ownedLines(path: string, hash: string, read: () => string | undefined) {
  const key = `${path}\n${hash}`;
  if (sections.has(key)) return sections.get(key) ?? null;
  let lines: [number, number] | null = null;
  const text = read();
  if (text !== undefined) {
    const s = sectionOf(path, text);
    if (s.kind === "owned") {
      const normal = text.normalize("NFC").replace(/\r\n?/g, "\n");
      const lineAt = (offset: number) => normal.slice(0, offset).split("\n").length;
      // The end is where the next heading starts, if one does: the line before it.
      lines = [lineAt(s.start), lineAt(Math.max(s.start, s.end - 1))];
    }
  }
  if (sections.size >= MAX_KEPT) sections.delete(sections.keys().next().value as string);
  sections.set(key, lines);
  return lines;
}

/** A note that shows a daily passage in its "Echoes from your daily notes" section, and where the entry is. */
export interface FiledIn {
  path: string;
  title: string;
  icon?: string | null;
  private: boolean;
  /** The entry's line in that note. */
  at: number;
}

/**
 * A daily note's passages that night filing shows in other notes: embeds inside an "Echoes from your daily notes"
 * section a note records it owns ("Also in Gripper", section 6). An embed made by hand elsewhere is
 * not one. Each passage by its block id, with its lines in the day and every such embed of it, in
 * the order of the notes' paths and lines. Bounded by `limit` embeds read.
 */
export function filedFrom(
  index: SearchIndex,
  read: (path: string) => string | undefined,
  day: string,
  limit = 2000,
): Array<{ blockId: string; lines: [number, number]; embeds: FiledIn[] }> {
  const rows = index.db
    .prepare(
      `select n.path, n.title, n.icon, n.private, n.hash, l.anchor, l.line from links l join notes n on n.id = l.src
       where l.dest = ? and l.embed = 1 and l.source = 'body' and l.status = 'ok' and l.anchor like '^%' and n.path != ?
       order by n.path, l.line limit ?`,
    )
    .all(day, day, limit) as {
    path: string;
    title: string;
    icon: string | null;
    private: number;
    hash: string | null;
    anchor: string;
    line: number;
  }[];
  if (rows.length === 0) return [];
  const dayHash = (
    index.db.prepare("select hash from notes where path = ?").get(day) as
      | { hash: string | null }
      | undefined
  )?.hash;
  const blocks = blockLines(day, dayHash ?? "", () => read(day));
  const out = new Map<string, { blockId: string; lines: [number, number]; embeds: FiledIn[] }>();
  for (const r of rows) {
    const own = ownedLines(r.path, r.hash ?? "", () => read(r.path));
    if (!own || r.line < own[0] || r.line > own[1]) continue;
    const blockId = r.anchor.slice(1);
    const lines = blocks.get(blockId);
    if (!lines) continue;
    const b = out.get(blockId) ?? { blockId, lines, embeds: [] };
    b.embeds.push({
      path: r.path,
      title: r.title,
      ...(r.icon ? { icon: r.icon } : {}),
      private: r.private !== 0,
      at: r.line,
    });
    out.set(blockId, b);
  }
  return [...out.values()].sort((x, y) => x.lines[0] - y.lines[0]);
}
