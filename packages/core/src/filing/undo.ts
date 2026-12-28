// Undoing a filing (docs/night-filing-plan.md, section 9): a change of its own against the files as
// they are now, never a restore of old versions, so what was written since is kept. It takes out
// the entries the filing added, and a date heading or the section only when nothing else is in
// them; and an anchor only if this filing put it there and nothing else uses it now. An entry that
// was edited around or moved is left, and named, rather than guessed at.

import { CommandError } from "../commands/registry.ts";
import { parseNote } from "../markdown/parse.ts";
import type { SearchIndex } from "../search/store.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { TRASH, type VaultWriter, WriteConflict } from "../write/writer.ts";
import { removeAnchor } from "./anchors.ts";
import { passagesOf } from "./passages.ts";
import { withoutEntries } from "./section.ts";
import type { FilingStore, Pair } from "./store.ts";

export interface UndoResult {
  change?: number;
  /** Entries taken out, as `Daily/2026-10-10#^id` in a note. */
  /** `copies` when another note holds the entry too and keeps it: the card then names this one. */
  removed: Array<{ note: string; entry: string; copies?: true }>;
  /**
   * Entries left because they were edited around or moved: for the user to look at. `why` says when it
   * was not that: two notes with one id both hold it and which was filed into is not known
   * ("copies"), this note holds it but may not be the one filed into ("unsure"), or the note, or
   * the entry in it, is not there any more ("gone").
   */
  left: Array<{ note: string; entry: string; why?: "copies" | "unsure" | "gone" }>;
  /** Anchors kept because something else uses them, or the index could not say. */
  anchorsKept: string[];
  /** Notes a tab has unsaved typing in: nothing was written, and undo waits for them. */
  waiting?: string[];
}

/**
 * The notes a pairing's destination may be, by the index: those with its `id` property, or the path
 * it was filed under. More than one when a note was copied outside Pompom, its id with it.
 */
function indexedPaths(index: SearchIndex, dest: string): string[] {
  if (dest.startsWith("path:")) return [dest.slice(5)];
  return (
    index.db
      .prepare("select path from notes where note_id = ? order by path")
      .all(dest.slice(3)) as { path: string }[]
  ).map((r) => r.path);
}

/**
 * Those of them that have the id in the file as it is now: the index may still hold one a note had
 * before, and Undo would write that note (Codex, 13 December 2026).
 */
function destPaths(d: { index: SearchIndex; writer: VaultWriter }, dest: string): string[] {
  const paths = indexedPaths(d.index, dest);
  if (dest.startsWith("path:")) return paths;
  return paths.filter((path) => {
    const bytes = d.writer.read(path);
    return bytes !== null && parseNote(path, bytes.toString("utf8")).id === dest.slice(3);
  });
}

/**
 * Where the notes a filing wrote are now, from the journal, by the path it wrote: each followed
 * through the moves Pompom made since, a move that also changed the note's own links among them
 * (`movesOf`). `now` undefined: deleted for good, or in the trash. `id`: the note's own when it was
 * written, where that version is still kept. The days it wrote are left out.
 */
function writtenBy(
  writer: VaultWriter,
  change: number,
): Map<string, { now: string | undefined; id: string | undefined }> {
  const db = writer.records.db;
  const wrote = db
    .prepare(
      "select path, before_hash as hash from change_ops where change_id = ? and op = 'write'",
    )
    .all(change) as { path: string; hash: string }[];
  const days = new Set(
    db.prepare("select day from filing_pairs where change_id = ?").pluck().all(change) as string[],
  );
  const left = db.prepare(
    `select o.change_id as id from change_ops o
     join changes c on c.id = o.change_id
     where o.path = ? and o.op in ('move', 'delete') and c.state = 'done' and c.id > ?
     order by c.id limit 1`,
  );
  // Made again at its own path since, put back from history say.
  const made = db.prepare(
    `select 1 from change_ops o join changes c on c.id = o.change_id
     where o.path = ? and o.op = 'create' and c.state = 'done' and c.id > ?`,
  );
  const out: ReturnType<typeof writtenBy> = new Map();
  for (const { path, hash } of wrote) {
    let at: string | undefined = path;
    let since = change;
    while (at !== undefined) {
      const next = left.get(at, since) as { id: number } | undefined;
      if (!next) break;
      since = next.id;
      const from: string = at;
      at = writer.movesOf(next.id).find((m) => m.from === from)?.to;
    }
    if (days.has(path) || (at !== undefined && days.has(at))) continue;
    if (at?.startsWith(`${TRASH}/`)) at = undefined;
    if (at === undefined && made.get(path, since) && writer.read(path) !== null) at = path;
    let id: string | undefined;
    try {
      id = parseNote(path, writer.records.blob(hash).toString("utf8")).id;
    } catch {
      // No longer kept: which note it was is not known by its id.
    }
    out.set(path, { now: at, id });
  }
  return out;
}

/** Of the notes a filing wrote, the one this pairing is about: by its path, or the id it had. */
const ownOf = (
  wrote: [string, { now: string | undefined; id: string | undefined }][],
  dest: string,
) =>
  wrote.filter(
    ([path, w]) =>
      dest === `path:${path}` ||
      (w.now !== undefined && dest === `path:${w.now}`) ||
      (w.id !== undefined && dest === `id:${w.id}`),
  );

/**
 * The note a filing went into, as a path now: the one the filing wrote, by the journal, whatever
 * else has its id or its old path (one copied in the Finder, say). Null when that note is gone;
 * undefined when which it is is not known (12 December 2026).
 */
function whereFiled(
  d: { index: SearchIndex; writer: VaultWriter; store: FilingStore },
  change: number,
  dest: string,
): string | null | undefined {
  const paths = destPaths(d, dest);
  const wrote = [...writtenBy(d.writer, change)];
  const own = ownOf(wrote, dest);
  if (own.length === 1) {
    const now = own[0]?.[1].now;
    if (now === undefined) return null;
    // Another note may be there since, the one filed into renamed outside Pompom: then by its id,
    // where one note alone has it.
    if (paths.includes(now) || (dest.startsWith("path:") && d.writer.read(now) !== null))
      return now;
    // Still holding the echo under another id, or none, it may be the note itself, its id changed by
    // hand, and the one that has the id a backup: which is which is not known (Codex, 13 December 2026).
    const there = d.writer.read(now)?.toString("utf8");
    const day = (p: Pair) => d.writer.read(p.day) !== null;
    if (
      there !== undefined &&
      d.store
        .pairsOfChange(change)
        .some((p) => p.dest === dest && holds(d.index, now, there, p, day(p)))
    )
      return undefined;
  } else {
    const mine = paths.filter((p) => wrote.some(([, w]) => w.now === p));
    if (mine.length === 1) return mine[0];
  }
  return paths.length === 1 ? paths[0] : undefined;
}

export const filedInto = (
  d: { index: SearchIndex; writer: VaultWriter; store: FilingStore },
  change: number,
  dest: string,
): string | undefined => whereFiled(d, change, dest) ?? undefined;

/** A note no longer in the vault, by the name the filing wrote it under, where that is known. */
function lostName(writer: VaultWriter, change: number, dest: string): string {
  const wrote = [...writtenBy(writer, change)];
  const own = ownOf(wrote, dest);
  const one = own.length === 1 ? own : wrote;
  return one.length === 1 ? (one[0]?.[0] as string) : dest.replace(/^(id|path):/, "");
}

/**
 * The name a list shows for that note, never an id. `lost`: the note is gone, or which of several
 * it is is not known, so this is the name it was filed under and leads nowhere (Codex, 13 December
 * 2026: the first of several was named, and Undo then wrote another).
 */
export const filedName = (
  d: { index: SearchIndex; writer: VaultWriter; store: FilingStore },
  change: number,
  dest: string,
): { name: string; lost?: true } => {
  const into = whereFiled(d, change, dest);
  return into ? { name: into } : { name: lostName(d.writer, change, dest), lost: true };
};

/**
 * Whether a note embeds this passage, as it is parsed, wherever it stands and however its link is
 * written: `2026-10-10#^id`, or an alias of the day, where that is the day it leads to.
 */
const holds = (index: SearchIndex, path: string, text: string, p: Pair, dayThere: boolean) =>
  parseNote(path, text).links.some(
    (l) =>
      l.embed &&
      l.anchor === p.passage &&
      // The day's file gone, the link as Pompom wrote it is all there is to go by: what its words
      // lead to now is another file.
      (dayThere
        ? index.resolver().resolveTarget(l.target, path, l.source === "markdown").to
        : `${l.target}.md`) === p.day,
  );

export function undoFiling(
  d: {
    index: SearchIndex;
    writer: VaultWriter;
    store: FilingStore;
    now: number;
    author: string;
    typingIn?: (paths: string[]) => string[];
  },
  change: number,
): UndoResult {
  const { index, writer, store } = d;
  const all = store.pairsOfChange(change);
  const pairs = all.filter((p) => p.state === "filed");
  // An undo stopped part way and held for the user is not undone yet, even with other entries of the change
  // still filed: never "not found" nor a success, which a screen takes as done (Codex recheck, round
  // 3, and its follow-up).
  if (all.some((p) => p.state === "undoing"))
    throw new CommandError(
      "conflict",
      "Not undone in full: it waits for you in History. Settle it there, then Undo again.",
    );
  if (pairs.length === 0)
    throw new CommandError("not_found", `No filing ${change} to undo, or it was undone already.`);
  const dayThere = (p: Pair) => writer.read(p.day) !== null;
  const entryOf = (p: Pair) => `${p.day.replace(/\.md$/i, "")}#${p.passage}`;
  // Each pairing's note: of several with one id, the one at the path filed into, followed through
  // Pompom's own renames, and no other, though its echo has gone; that not known, none is written:
  // one alone still holding the entry may be a backup (Codex, 13 December 2026).
  const noteOf = new Map<Pair, string>();
  const copied = new Set<Pair>();
  const left: UndoResult["left"] = [];
  for (const p of pairs) {
    const entry = entryOf(p);
    const paths = destPaths(d, p.dest);
    const into = whereFiled(d, change, p.dest);
    // By what each link leads to: one of the same words may lead to another day by now.
    const has = (x: string) =>
      holds(index, x, writer.read(x)?.toString("utf8") ?? "", p, dayThere(p));
    const holding = paths.filter(has);
    if (into && has(into)) {
      noteOf.set(p, into);
      if (holding.length > 1) copied.add(p);
    } else {
      // No note has the id now, taken out or changed by hand say: the one at the path filed into
      // may still hold the entry, and is named, not written.
      const wrote = ownOf([...writtenBy(writer, change)], p.dest);
      const there = wrote.length === 1 ? wrote[0]?.[1].now : undefined;
      const own = there !== undefined && has(there) ? there : undefined;
      const still = own ?? holding[0];
      const holders = new Set([...holding, ...(own ? [own] : [])]).size;
      left.push({
        note:
          into ??
          (into === null ? undefined : (still ?? paths[0])) ??
          lostName(writer, change, p.dest),
        entry,
        why: into !== undefined || still === undefined ? "gone" : holders > 1 ? "copies" : "unsure",
      });
    }
  }
  // Never while a tab holds unsaved typing in a note it would write: it waits, as filing does.
  const touched = [
    ...new Set(pairs.flatMap((p) => [p.day, noteOf.get(p)].filter((x): x is string => !!x))),
  ];
  const waiting = d.typingIn?.(touched) ?? [];
  if (waiting.length) return { removed: [], left: [], anchorsKept: [], waiting };
  const original = new Map<string, Buffer>();
  const texts = new Map<string, string>();
  const read = (path: string) => {
    if (!texts.has(path)) {
      const bytes = writer.read(path);
      if (!bytes) return undefined;
      original.set(path, bytes);
      texts.set(path, bytes.toString("utf8"));
    }
    return texts.get(path);
  };
  const removed: UndoResult["removed"] = [];
  const undone: Pair[] = [];

  // The entries, note by note.
  const byNote = new Map<string, Pair[]>();
  for (const [p, path] of noteOf) byNote.set(path, [...(byNote.get(path) ?? []), p]);
  for (const [path, list] of byNote) {
    const text = read(path);
    if (text === undefined) {
      for (const p of list) left.push({ note: path, entry: entryOf(p), why: "gone" });
      continue;
    }
    // One not saved as UTF-8 by now keeps its entries, and the rest are undone: writing to it would
    // damage its letters, so the writer would refuse the whole undo.
    const r = savedAsUtf8(original.get(path) as Buffer)
      ? withoutEntries(path, text, list.map(entryOf))
      : { text, removed: [], left: list.map(entryOf) };
    texts.set(path, r.text);
    for (const p of list) {
      if (!r.left.includes(entryOf(p))) continue;
      const there = holds(index, path, text, p, dayThere(p));
      left.push({ note: path, entry: entryOf(p), ...(there ? {} : { why: "gone" as const }) });
    }
    for (const p of list)
      if (r.removed.includes(entryOf(p))) {
        removed.push({
          note: path,
          entry: entryOf(p),
          ...(copied.has(p) ? { copies: true as const } : {}),
        });
        undone.push(p);
      }
  }

  // The anchors: only one this filing added, and only when nothing uses it any more, by the index
  // for other notes and by the new texts for the notes changed here.
  const anchorsKept: string[] = [];
  const changedNotes = [...byNote.keys()].filter((n) => texts.has(n));
  const resolver = index.resolver();
  // Notes the index has not taken in as they are now (new, or changed since it read them, whatever
  // their times say): read as they are, so a link made a moment ago still keeps its anchor.
  const known = index.db.prepare("select size, mtime from files where path = ?");
  const fresh = writer.vault
    .files()
    .filter((f) => {
      if (!/\.md$/i.test(f.path) || changedNotes.includes(f.path)) return false;
      const k = known.get(f.path) as { size: number; mtime: number } | undefined;
      return !k || k.size !== f.size || k.mtime !== f.mtimeMs;
    })
    .map((f) => f.path);
  const freshLinks = (day: string, id: string) =>
    fresh.some((path) => {
      let text: string;
      try {
        text = writer.vault.read(path);
      } catch {
        return true;
      }
      if (!text.includes(`^${id}`)) return false;
      return parseNote(path, text).links.some(
        (l) =>
          (l.anchor === `^${id}` || l.anchor === id) &&
          (l.target === ""
            ? path === day
            : resolver.resolveTarget(l.target, path, l.source === "markdown").to === day),
      );
    });
  const unanchored: Array<{ pair: Pair; key: string }> = [];
  // Each passage once, though this filing put it into several notes. An anchor is filing's own
  // if any filing of the passage put it there: the one that did may have been undone first.
  const isUndone = (o: Pair) =>
    undone.some((u) => u.day === o.day && u.passage === o.passage && u.dest === o.dest);
  const passages = new Map<string, Pair>();
  for (const p of undone) passages.set(`${p.day}\n${p.passage}`, p);
  for (const p of passages.values()) {
    const id = p.passage.slice(1);
    const dayPairs = store.pairsOf(p.day).filter((o) => o.passage === p.passage);
    if (!dayPairs.some((o) => o.added)) continue;
    const others = dayPairs.some(
      (o) => !isUndone(o) && (o.state === "filed" || o.state === "filing"),
    );
    const linked = (
      index.db
        .prepare(
          "select n.path as path from links l join notes n on n.id = l.src where l.dest = ? and (l.anchor = ? or l.anchor = ?)",
        )
        .all(p.day, `^${id}`, id) as { path: string }[]
    ).some((r) => !changedNotes.includes(r.path));
    const stillHere = changedNotes.some((n) =>
      parseNote(n, texts.get(n) as string).links.some(
        (l) =>
          (l.anchor === `^${id}` || l.anchor === id) &&
          resolver.resolveTarget(l.target, n, l.source === "markdown").to === p.day,
      ),
    );
    if (others || linked || stillHere || freshLinks(p.day, id)) {
      anchorsKept.push(`${p.day}#^${id}`);
      continue;
    }
    const dayText = read(p.day);
    if (dayText === undefined) continue;
    if (!savedAsUtf8(original.get(p.day) as Buffer)) {
      anchorsKept.push(`${p.day}#^${id}`);
      continue;
    }
    const next = removeAnchor(p.day, dayText, id);
    if (next === dayText) anchorsKept.push(`${p.day}#^${id}`);
    else {
      // Its id gone, the passage is known by its place and words again: the answer follows it.
      const was = passagesOf(parseNote(p.day, dayText), dayText).passages.find(
        (x) => x.blockId === id,
      );
      if (was)
        for (const u of undone)
          if (u.day === p.day && u.passage === p.passage)
            unanchored.push({ pair: u, key: `@${was.pos}:${was.hash}` });
    }
    texts.set(p.day, next);
  }

  const ops: ChangeOp[] = [];
  for (const [path, bytes] of original) {
    const text = texts.get(path) as string;
    if (text !== bytes.toString("utf8"))
      ops.push({ op: "write", path, content: text, expected: sha256(bytes) });
  }
  if (ops.length === 0) return { removed: [], left, anchorsKept };
  const n = removed.length;
  // Marked as being undone first, so a stop part way is settled from the journal (section 8). The
  // passage's answer under its place and words is kept now too: it can only ever match once the
  // anchor is gone, so it is right whether the undo finishes or is put back.
  for (const p of undone) store.setPair({ ...p, state: "undoing", at: d.now });
  for (const u of unanchored)
    store.setPair({ ...u.pair, passage: u.key, state: "undone", at: d.now });
  let result: { id: number };
  try {
    result = writer.change({
      kind: "filing undo",
      author: d.author,
      reason: `Took out ${n} echoed passage${n === 1 ? "" : "s"}`,
      ops,
    });
  } catch (error) {
    // Put back only if the change never began or was put back; one held for the user stays marked.
    settleUnsettled({ index, writer, store });
    if (error instanceof WriteConflict)
      throw new CommandError("conflict", "A note changed just now; nothing was undone. Try again.");
    throw error;
  }
  for (const p of undone) store.setPair({ ...p, state: "undone", at: d.now });
  for (const u of unanchored)
    store.setPair({ ...u.pair, passage: u.key, state: "undone", at: d.now });
  return { change: result.id, removed, left, anchorsKept };
}

/**
 * Pairings left as being filed by a stop part way (section 8): settled from the journal's record
 * of their change. Finished, they are filed; put back, or never begun, they go; still waiting for
 * the user, they stay held, so none of them is filed again until the user chooses.
 */
export function settleUnsettled(d: {
  index: SearchIndex;
  writer: VaultWriter;
  store: FilingStore;
}) {
  const db = d.writer.records.db;
  const find = (kind: string) =>
    db.prepare(
      `select c.id as id, c.state as state from changes c
       where c.kind = '${kind}'
         and exists (select 1 from change_ops o where o.change_id = c.id and o.path = ?)
         and c.at >= ?
       order by c.id limit 1`,
    );
  const filing = find("filing");
  const undoing = find("filing undo");
  for (const p of d.store.unsettled()) {
    const q = p.state === "filing" ? filing : undoing;
    // Any of the notes with its id: the change wrote one of them.
    const c = indexedPaths(d.index, p.dest)
      .map((dest) => q.get(dest, p.at) as { id: number; state: string } | undefined)
      .find((x) => x !== undefined);
    if (p.state === "undoing") {
      if (c?.state === "done") d.store.setPair({ ...p, state: "undone" });
      else if (!c || c.state === "reversed") d.store.setPair({ ...p, state: "filed" });
    } else if (c?.state === "done") d.store.setPair({ ...p, state: "filed", change: c.id });
    else if (!c || c.state === "reversed") d.store.dropPair(p.day, p.passage, p.dest, "filing");
    // Otherwise the change waits for the user (`change pending`): the pairing stays held.
  }
}
