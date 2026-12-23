// The Files panel's tree, as plain data: what `files list` gave for each open folder is flattened
// into the rows on screen, with Daily folded into years and months and the filter's matches kept
// inside their folders. No React, no network: tested on its own (filesModel.test.ts).

import { GUIDELINES_FILE } from "./guidelines.ts";

export interface EmbedT {
  path: string;
  name: string;
  type: string;
  shared: boolean;
  /** The Markdown that embeds it, for a drag into a note. */
  link?: string;
}
export interface FolderT {
  kind: "folder";
  path: string;
  name: string;
  notes: number;
  openTasks: number;
  lastChange: number | null;
  changedToday: boolean;
  madeByPompom: boolean;
  locked: boolean;
  folded: boolean;
  inbox?: number;
  pinned: boolean;
}
export interface NoteT {
  kind: "note";
  path: string;
  title: string;
  /** The note's icon, one emoji, when it has one (docs/emoji-plan.md, section 6). */
  icon?: string | null;
  fileName: string;
  aliases: string[];
  modified: number;
  openTasks: number;
  changedToday: boolean;
  agentMade: boolean;
  pinned: boolean;
  embeds: EmbedT[];
  /** Found by a filter that names days, as a daily note on one of them. */
  why?: "day";
}
export interface FileT {
  kind: "file";
  path: string;
  name: string;
  type: string;
  size: number;
  modified: number;
  shared: boolean;
  /** The Markdown that embeds it, for a drag into a note. */
  link?: string;
}
export type RowT = FolderT | NoteT | FileT;

export interface ListingT {
  rows: RowT[];
  next?: string;
  noteCount: number;
  otherFiles: { count: number; groups: { type: string; count: number }[]; summary: string };
  own: string[];
  trash?: { count: number; newest: number | null };
  loading: boolean;
  error?: string;
}

export interface PinT {
  path: string;
  kind: "note" | "folder" | "file";
  title: string;
  /** The note's icon, one emoji, when it has one (docs/emoji-plan.md, section 6). */
  icon?: string | null;
  gone: boolean;
  private?: boolean;
}

/** A file or folder opened from outside the vault (docs/markdown-reader-plan.md, Folders). */
export interface OpenedT {
  id: string;
  kind: "file" | "folder";
  name: string;
  /** Where it is, for people: "~/project/docs". */
  where: string;
}

/** A row on screen. `id` is stable across refreshes: it names the thing, not its place. */
export type Vis =
  | { id: string; kind: "group"; label: string }
  | {
      id: string;
      kind: "folder";
      depth: number;
      path: string;
      name: string;
      open: boolean;
      row: FolderT;
      /** A group of Daily notes (a year or a month), not a folder on disk. */
      virtual?: false;
    }
  | { id: string; kind: "span"; depth: number; name: string; open: boolean; openTasks: number }
  | {
      id: string;
      kind: "note";
      depth: number;
      row: NoteT;
      today?: boolean;
      hasEmbeds: boolean;
      open: boolean;
    }
  | { id: string; kind: "embed"; depth: number; note: string; embed: EmbedT }
  | { id: string; kind: "more"; depth: number; folder: string; loading: boolean }
  | { id: string; kind: "hint"; depth: number; text: string }
  | { id: string; kind: "pin"; depth: number; pin: PinT }
  | {
      id: string;
      kind: "own";
      depth: number;
      name: string;
      path: string;
      /** The AGENTS note: a note you write, on its own row above Pompom's own files. */
      guidelines?: true;
    }
  /** The top's own files, which the tree does not list: one row opening the top's page. */
  | { id: string; kind: "top-files"; depth: number; count: number }
  | { id: string; kind: "trash"; depth: number; count: number }
  | { id: string; kind: "match-folder"; depth: number; path: string; name: string }
  /** The line where the name of a new note is typed, under the folder it will be in. */
  | { id: string; kind: "new"; depth: number; folder: string };

export const ROOT = "";
export const folderOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
export const nameOfPath = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const stemOf = (name: string) => name.replace(/\.md$/i, "");

/** Every folder above a path, from the top down: "a/b/c.md" gives "a" and "a/b". */
export function ancestors(path: string): string[] {
  const parts = path.split("/");
  parts.pop();
  const out: string[] = [];
  for (let i = 1; i <= parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DAY_NOTE = /^(?:daily\/)(\d{4})-(\d{2})-(\d{2})\.md$/i;

/** A day's note by its path: [year, month, day], or undefined for any other note. */
export function dayOfPath(path: string): [string, string, string] | undefined {
  const m = DAY_NOTE.exec(path);
  return m ? [m[1] as string, m[2] as string, m[3] as string] : undefined;
}

export interface FlattenInput {
  listings: ReadonlyMap<string, ListingT>;
  /** Folders open in the tree, by path. */
  open: ReadonlySet<string>;
  /** Rows the user opened or closed against their default: embeds, years, months, other files. */
  toggled: ReadonlySet<string>;
  pins: readonly PinT[];
  /** Today as YYYY-MM-DD in this Mac's zone. */
  today: string;
}

/**
 * The open panel's words: "on this Mac" on a Mac, where the panel is macOS's own; plain on
 * other systems, whose panels come with their platform layers (the server says so if asked).
 */
export function openPanelLabel(
  platform: string = typeof navigator === "undefined" ? "" : navigator.platform,
): string {
  return /Mac/.test(platform) ? "Open a file or folder on this Mac…" : "Open a file or folder…";
}

const hint = (id: string, depth: number, text: string): Vis => ({ id, kind: "hint", depth, text });

/**
 * A note's row. The files it embeds are not listed under it: shown under every note, even as one
 * quiet row, they were distracting (15 November 2026); a note's files belong in the note itself.
 * The folder's other files and the Attachments folder still list them.
 */
function notesRows(note: NoteT, depth: number, _input: FlattenInput, out: Vis[], today?: boolean) {
  out.push({
    id: `n:${note.path}`,
    kind: "note",
    depth,
    row: note,
    hasEmbeds: false,
    open: false,
    ...(today ? { today } : {}),
  });
}

/** Daily's notes as years, then months, newest first, today's note before them. */
function dailyRows(rows: readonly RowT[], depth: number, input: FlattenInput, out: Vis[]) {
  const days = new Map<string, Map<string, NoteT[]>>();
  const others: RowT[] = [];
  let today: NoteT | undefined;
  for (const r of rows) {
    const d = r.kind === "note" ? dayOfPath(r.path) : undefined;
    if (!d || r.kind !== "note") {
      others.push(r);
      continue;
    }
    const [y, m, day] = d;
    if (`${y}-${m}-${day}` === input.today) today = r;
    const months = days.get(y) ?? new Map<string, NoteT[]>();
    months.set(m, [...(months.get(m) ?? []), r]);
    days.set(y, months);
  }
  if (today) notesRows(today, depth, input, out, true);
  const [ty, tm] = input.today.split("-") as [string, string];
  for (const y of [...days.keys()].sort().reverse()) {
    const months = days.get(y) as Map<string, NoteT[]>;
    const yid = `v:Daily/${y}`;
    const yOpen = (y === ty) !== input.toggled.has(yid);
    // Open tasks, as on a folder's row; today's own are on its row above, not counted again here.
    const tasks = (l: readonly NoteT[]) =>
      l.reduce((n, note) => n + (note === today ? 0 : note.openTasks), 0);
    const openTasks = [...months.values()].reduce((n, l) => n + tasks(l), 0);
    out.push({ id: yid, kind: "span", depth, name: y, open: yOpen, openTasks });
    if (!yOpen) continue;
    for (const m of [...months.keys()].sort().reverse()) {
      const mid = `v:Daily/${y}-${m}`;
      const mOpen = (y === ty && m === tm) !== input.toggled.has(mid);
      const list = (months.get(m) as NoteT[]).sort((a, b) => (a.path < b.path ? 1 : -1));
      out.push({
        id: mid,
        kind: "span",
        depth: depth + 1,
        name: `${MONTHS[Number(m) - 1] ?? m} ${y}`,
        open: mOpen,
        openTasks: tasks(list),
      });
      if (mOpen) for (const n of list) if (n !== today) notesRows(n, depth + 2, input, out);
    }
  }
  for (const r of others) pushRow(r, depth, input, out);
}

function pushRow(r: RowT, depth: number, input: FlattenInput, out: Vis[]) {
  if (r.kind === "folder") return folderRows(r, depth, input, out);
  if (r.kind === "note") return notesRows(r, depth, input, out);
  // Files are not listed: a folder's own files are on its page (docs/note-files-plan.md, 13.1).
}

function folderRows(f: FolderT, depth: number, input: FlattenInput, out: Vis[]) {
  // A folder of files only never opens in the tree, even when its page is shown.
  const open = input.open.has(f.path) && hasInside({ row: f });
  out.push({ id: `f:${f.path}`, kind: "folder", depth, path: f.path, name: f.name, open, row: f });
  if (open) children(f.path, depth + 1, input, out);
}

/** The rows inside an open folder, from what has been read of it. */
function children(path: string, depth: number, input: FlattenInput, out: Vis[]) {
  const l = input.listings.get(path);
  if (!l) return void out.push(hint(`h:${path}`, depth, "Opening…"));
  const before = out.length;
  if (l.error) out.push(hint(`h:${path}`, depth, l.error));
  if (path.toLowerCase() === "daily") dailyRows(l.rows, depth, input, out);
  else for (const r of l.rows) pushRow(r, depth, input, out);
  if (l.next)
    out.push({
      id: `m:${path}`,
      kind: "more",
      depth,
      folder: path,
      loading: l.loading,
    });
  if (out.length === before && !l.loading) out.push(hint(`h:${path}`, depth, "Nothing here yet"));
}

/** The top's files row's words, with their count. */
export const topFilesText = (count: number) =>
  `${count} ${count === 1 ? "file" : "files"} at the top`;

/** The visible rows of the whole tree. */
export function flatten(input: FlattenInput): Vis[] {
  const out: Vis[] = [];
  if (input.pins.length > 0) {
    out.push({ id: "g:pinned", kind: "group", label: "Pinned" });
    for (const pin of input.pins) out.push({ id: `p:${pin.path}`, kind: "pin", depth: 0, pin });
  }
  const top = input.listings.get(ROOT);
  out.push({ id: "g:vault", kind: "group", label: "Vault" });
  if (!top) out.push(hint("h:", 0, "Opening…"));
  else {
    children(ROOT, 0, input, out);
    // The top has its own folders and notes; the AGENTS note, which you write, has a row of its
    // own (docs/agent-guidelines-plan.md, section 3). Pompom's own pompom.yaml has no row: Settings
    // names it and opens it (29 November 2026, through Desk: "Made by Pompom" goes); the Trash
    // is one quiet row at the very bottom.
    if (top.own.includes(GUIDELINES_FILE))
      out.push({
        id: `own:${GUIDELINES_FILE}`,
        kind: "own",
        depth: 0,
        name: "AGENTS",
        path: GUIDELINES_FILE,
        guidelines: true,
      });
    // Files are listed on their folder's page, never in the tree; the top's page has no folder row
    // to open it from, so its files have this one (29 November 2026: a drop at the top seemed
    // lost).
    const files = top.otherFiles?.count ?? 0;
    if (files > 0) out.push({ id: "top-files", kind: "top-files", depth: 0, count: files });
    if (top.trash) out.push({ id: "trash", kind: "trash", depth: 0, count: top.trash.count });
  }
  return out;
}

/** What a filter found, kept inside the folders that hold the matches. */
export function filterRows(
  matches: readonly NoteT[],
  more: { loading: boolean; has: boolean },
): Vis[] {
  const out: Vis[] = [];
  // A filter that names days lists those daily notes first, newest first, as the server sent
  // them (docs/daily-search-plan.md); the other matches follow by path.
  const days = matches.filter((n) => n.why === "day");
  const rest = matches
    .filter((n) => n.why !== "day")
    .sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  // Each section has its own folder headings, so a text match in a folder the day section has
  // already named still sits under its own heading, after the folders before it by path; the day
  // section's headings have ids of their own.
  const section = (notes: readonly NoteT[], prefix: string) => {
    const shown = new Set<string>();
    for (const n of notes) {
      const above = ancestors(n.path);
      above.forEach((p, i) => {
        if (shown.has(p)) return;
        shown.add(p);
        out.push({
          id: `${prefix}${p}`,
          kind: "match-folder",
          depth: i,
          path: p,
          name: nameOfPath(p),
        });
      });
      out.push({
        id: `n:${n.path}`,
        kind: "note",
        depth: above.length,
        row: n,
        hasEmbeds: false,
        open: false,
      });
    }
  };
  section(days, "mfd:");
  section(rest, "mf:");
  if (more.has)
    out.push({
      id: "m:filter",
      kind: "more",
      depth: 0,
      folder: "",
      loading: more.loading,
    });
  return out;
}

/**
 * A folder row has something to open under it: folders or notes the reader may see somewhere
 * inside. One that holds only files, or only folders of files, has no chevron and opens its page,
 * where its files are (docs/note-files-plan.md, section 13.1). Read from the row's own count.
 */
export const hasInside = (v: { row: FolderT }) => v.row.notes > 0;

/** The rows a key can land on: not the group labels and the quiet hints. */
export const focusable = (v: Vis) => v.kind !== "group" && v.kind !== "hint" && v.kind !== "new";

/** A row's name as the tree shows it, for typing to jump. */
export function labelOf(v: Vis): string {
  switch (v.kind) {
    case "folder":
    case "match-folder":
    case "span":
      return v.name;
    case "note":
      return v.row.title;
    case "embed":
      return v.embed.name;
    case "pin":
      return v.pin.title;
    case "own":
      return v.name;
    case "top-files":
      // Typing to jump finds it by its words, never by a count that changes.
      return "Files at the top";
    case "trash":
      return "Trash";
    default:
      return "";
  }
}

/**
 * Typing to jump: the next row after `from` whose name starts with what was typed, going round.
 * One repeated letter steps among the rows that start with it.
 */
export function jump(rows: readonly Vis[], typed: string, from: number): number {
  const q = typed.toLocaleLowerCase();
  if (!q) return -1;
  const same = [...q].every((c) => c === q[0]);
  const start = same ? from + 1 : Math.max(from, 0);
  const needle = same ? (q[0] as string) : q;
  for (let k = 0; k < rows.length; k++) {
    const i = (start + k) % rows.length;
    const row = rows[i] as Vis;
    if (focusable(row) && labelOf(row).toLocaleLowerCase().startsWith(needle)) return i;
  }
  return -1;
}

/** The index of the row to land on when a key moves from `from` by `by` rows, over rows that can hold focus. */
export function step(rows: readonly Vis[], from: number, by: 1 | -1): number {
  for (let i = from + by; i >= 0 && i < rows.length; i += by)
    if (focusable(rows[i] as Vis)) return i;
  return from;
}

/** The row's parent: the nearest row above with a smaller depth. */
export function parentOf(rows: readonly Vis[], at: number): number {
  const row = rows[at];
  if (!row || !("depth" in row)) return -1;
  for (let i = at - 1; i >= 0; i--) {
    const r = rows[i] as Vis;
    if ("depth" in r && r.depth < row.depth && focusable(r)) return i;
  }
  return -1;
}

/**
 * New rows from a refresh, laid among the old ones without moving them: rows still there keep their
 * places (with fresh data), rows that are new go after the row that precedes them in the fresh
 * order, and rows that are gone drop out. A title edited while typing goes on never re-sorts.
 */
export function stableMerge<T extends { path: string }>(
  old: readonly T[],
  fresh: readonly T[],
): T[] {
  const now = new Map(fresh.map((r) => [r.path, r]));
  const kept = old.filter((r) => now.has(r.path)).map((r) => now.get(r.path) as T);
  const have = new Set(kept.map((r) => r.path));
  const out = [...kept];
  for (let i = 0; i < fresh.length; i++) {
    const r = fresh[i] as T;
    if (have.has(r.path)) continue;
    // After its predecessor in the fresh order, which is already placed.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((x) => x.path === (fresh[j] as T).path);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, r);
    have.add(r.path);
  }
  return out;
}

/** A path as the quiet line under a drop or a move names it. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A day as YYYY-MM-DD in this Mac's own zone. */
export function todayKey(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
