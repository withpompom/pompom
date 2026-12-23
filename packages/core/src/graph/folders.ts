// Folders as a weak hint for topics (22 October 2026; docs/graph-plan.md, section 2): only for
// notes the links left loose, after the topics are found, so a topic made by links never changes.
// A Notion page's subpages arrive as a folder beside the page; an Obsidian folder note sits inside
// its folder. A group of loose notes sharing a folder joins the topic its notes link into, or that
// holds others of the same folder; else, with enough notes, it becomes a topic of its own.
import { POMPOM_FOLDERS } from "../files/own-folders.ts";
import { NOTE_LIMIT } from "./types.ts";

/** A folder group needs this many notes to become a topic of its own (links alone need LOOSE). */
export const FOLDER_TOPIC = 3;
/** A link into a topic counts this many times a note of the same folder in it. */
const LINK_WEIGHT = 2;

const fold = (s: string) => s.normalize("NFC").toLowerCase();
/** Pompom's own folders: never a hint, with Daily, Inbox, Attachments and Agents not even inside. */
const OWN = new Set(POMPOM_FOLDERS.map(fold));
const PRIVATE = fold("Private");

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const stem = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** The folders the notes sit in, every level, folded for comparing. */
export function foldersOf(paths: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const p of paths) for (let d = dirOf(p); d; d = dirOf(d)) out.add(fold(d));
  return out;
}

/**
 * The folder a note counts in, folded, or null when it gives no hint: the vault's top level, Daily
 * and Pompom's other own folders, and Private itself (its subfolders do count). A note that stands
 * for a folder counts in it: `F/F.md` and `F/index.md` (Obsidian), and `F.md` beside a folder `F`
 * (Notion's page with its subpages).
 */
export function folderOf(path: string, folders: Set<string>): string | null {
  const dir = dirOf(path);
  const name = stem(path);
  let key = dir;
  const beside = dir ? `${dir}/${name}` : name;
  if (folders.has(fold(beside))) key = beside;
  const k = fold(key);
  if (!k) return null;
  const top = k.split("/")[0] as string;
  if (top === PRIVATE ? k === PRIVATE : OWN.has(top)) return null;
  return k;
}

const parentOf = (key: string): string | null => {
  const up = dirOf(key);
  return up || null;
};

/**
 * What the folders say about the loose notes. `topicOf` gives the topic of a note in one (any key:
 * a group's index while topics are found, a topic's id on the daily look); loose notes give
 * undefined. Returns the notes that join a topic, and the groups that become topics of their own,
 * in the order of their folders, each sorted. The same notes always give the same answer.
 */
export function folderHints<T extends number>(
  loose: string[],
  all: string[],
  topicOf: (p: string) => T | undefined,
  adj: Map<string, string[]>,
): { join: Map<string, T>; fresh: string[][] } {
  const folders = foldersOf(all);
  const keyOf = new Map<string, string | null>();
  const key = (p: string) => {
    if (!keyOf.has(p)) keyOf.set(p, folderOf(p, folders));
    return keyOf.get(p) as string | null;
  };
  // Notes in topics, counted by folder and every folder above it, per topic.
  const placed = new Map<string, Map<T, number>>();
  for (const p of all) {
    const t = topicOf(p);
    if (t === undefined) continue;
    for (let k = key(p); k; k = parentOf(k)) {
      const m = placed.get(k) ?? placed.set(k, new Map()).get(k);
      m?.set(t, (m.get(t) ?? 0) + 1);
    }
  }
  // Loose notes by folder; a group too small to stand alone joins its parent folder's loose notes.
  const groups = new Map<string, string[]>();
  for (const p of [...loose].sort()) {
    const k = key(p);
    if (k) (groups.get(k) ?? groups.set(k, []).get(k))?.push(p);
  }
  const deepestFirst = (a: string, b: string) =>
    b.split("/").length - a.split("/").length || (a < b ? -1 : 1);
  for (const k of [...groups.keys()].sort(deepestFirst)) {
    const g = groups.get(k);
    const up = parentOf(k);
    if (!g || g.length >= FOLDER_TOPIC || !up || !groups.has(up)) continue;
    groups.get(up)?.push(...g);
    groups.delete(k);
  }

  const join = new Map<string, T>();
  const fresh: string[][] = [];
  for (const k of [...groups.keys()].sort()) {
    const g = (groups.get(k) as string[]).sort();
    const score = new Map<T, number>();
    for (const p of g)
      for (const nb of adj.get(p) ?? []) {
        const t = topicOf(nb);
        if (t !== undefined) score.set(t, (score.get(t) ?? 0) + LINK_WEIGHT);
      }
    for (const [t, n] of placed.get(k) ?? []) score.set(t, (score.get(t) ?? 0) + n);
    let best: T | undefined;
    for (const [t, n] of [...score].sort((a, b) => a[0] - b[0]))
      if (best === undefined || n > (score.get(best) as number)) best = t;
    if (best !== undefined) for (const p of g) join.set(p, best);
    // A folder too big for one topic's notes stays loose: links have nothing to split it by.
    else if (g.length >= FOLDER_TOPIC && g.length <= NOTE_LIMIT) fresh.push(g);
  }
  return { join, fresh };
}
