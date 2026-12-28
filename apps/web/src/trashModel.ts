// What the Trash sheet shows (docs/trash-plan.md, step 4; design/mockups/trash-sheet-*.png), worked
// out apart from the screen so it can be tested alone: the rows made from `trash list`, `trash show`
// and `trash search`, their day headings, the words on each row, the marks of what was searched
// for, the Private chip, choosing several rows, and the put-backs that choice asks of `trash restore`.
import { fileKind } from "./fileKind.ts";

/** A deletion as `trash list` gives it. */
export interface Deletion {
  id: string;
  /** The file; for a folder trashed whole, the folder; for notes removed together, their common folder. */
  path: string;
  deletedAt: number;
  private: boolean;
  folder?: boolean;
  picked?: boolean;
  /** Notes and folders picked together, in words ("3 notes and 2 folders"). */
  name?: string;
  files?: number;
  notes?: number;
  /** When it leaves the trash. */
  leaves?: number;
  /** Files past that day kept, because history does not hold them. */
  kept?: number;
  missing?: number;
  future?: boolean;
  /** A single note's title and first words, once the trash's index has read it. */
  title?: string;
  first?: string;
}

/** One file of a folder trashed whole or of notes removed together, as `trash show` lists it. */
export interface Entry {
  path: string;
  private: boolean;
}

/** One result of `trash search`. */
export interface Hit {
  id: string;
  path: string;
  kind: "note" | "file" | "folder";
  title: string;
  folder: string;
  private: boolean;
  deletedAt: number;
  passage: { text: string; highlights: [number, number][] };
  group?: { path: string; picked: boolean; files: number };
}

export type Mark = [number, number];

/** A row of the sheet: a deletion, one file inside a grouped one, or a search result. */
export interface Row {
  /** Unique on the sheet: `d:<id>` for a deletion, `e:<id>:<path>` for a file inside one. */
  key: string;
  id: string;
  /** The file inside a grouped deletion, for `trash show --path` and `trash restore --path`. */
  path?: string;
  /** Where it was: the file, or the folder of a grouped deletion. */
  at: string;
  kind: "note" | "picture" | "file" | "folder" | "picked";
  title: string;
  titleMarks: Mark[];
  /** Before the count, when the title's number is a count: "3 notes, removed together". */
  count?: { at: number; length: number; id: "trashed-group" | "trashed-folder" };
  /** The small sign after the title: "folder, 34 notes", "picture". */
  sign?: string;
  signCount?: { at: number; length: number };
  meta: string;
  excerpt?: { text: string; marks: Mark[]; cjk: boolean };
  private: boolean;
  deletedAt: number;
  /** Opens to its files: a folder trashed whole, or notes removed together. */
  opens: boolean;
  /** The row of the deletion this file is inside. */
  parent?: string;
  /** Its place in `trash list`'s answer, for the deletion rows. */
  index?: number;
}

export const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const midnight = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
/** Whole days on the calendar from `from` to `to`, by this computer's clock. */
export const daysBetween = (from: number, to: number) =>
  Math.round((midnight(to) - midnight(from)) / DAY);

export type DayHeading = "Today" | "Yesterday" | "This week" | "Earlier";

/** The quiet heading a deletion sits under (trash plan 4.4). */
export function dayHeading(at: number, now: number): DayHeading {
  const n = daysBetween(at, now);
  if (n <= 0) return "Today";
  if (n === 1) return "Yesterday";
  if (n < 7) return "This week";
  return "Earlier";
}

const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const dayMonth = (ms: number, now: number) => {
  const d = new Date(ms);
  const words = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === new Date(now).getFullYear() ? words : `${words} ${d.getFullYear()}`;
};

/**
 * When it went, as the row says it. Under a day heading the day is already said: "10:42", "Tue
 * 18:20", "2 Nov". In search results, with no headings, the day is named: "today 10:42".
 */
export function whenWords(at: number, now: number, headed: boolean): string {
  const n = daysBetween(at, now);
  if (n <= 0) return headed ? clock(at) : `today ${clock(at)}`;
  if (n === 1) return headed ? clock(at) : `yesterday ${clock(at)}`;
  if (n < 7) return `${WEEKDAYS[new Date(at).getDay()]} ${clock(at)}`;
  return dayMonth(at, now);
}

/** Where it went from, in the sheet's own words: "removed today", "removed on 2 Nov". */
export function removedWords(at: number, now: number): string {
  const n = daysBetween(at, now);
  if (n <= 0) return "removed today";
  if (n === 1) return "removed yesterday";
  if (n < 7) return `removed on ${WEEKDAYS[new Date(at).getDay()]}`;
  return `removed on ${dayMonth(at, now)}`;
}

/** How long is left: "29 days left", "goes tomorrow"; never alarming, since history keeps it after. */
export function leftWords(d: Deletion, now: number): string {
  if (d.future) return "dated in the future";
  const leaves = d.leaves ?? d.deletedAt + 30 * DAY;
  if (leaves <= now) return d.kept ? "kept: not in history" : "due to leave";
  const n = daysBetween(now, leaves);
  if (n <= 0) return "goes today";
  if (n === 1) return "goes tomorrow";
  return `${Math.max(2, Math.floor((leaves - now) / DAY))} days left`;
}

/** The folder a path is in, as the row says it. */
export const folderOf = (path: string) => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
};
export const whereWords = (folder: string) => folder || "Top of the vault";
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** A note by its name, without `.md`; any other file by its whole name. */
export const nameOfPath = (path: string) => fileName(path).replace(/\.md$/i, "");

const KIND_SIGN: Record<string, string> = {
  picture: "picture",
  pdf: "PDF",
  audio: "audio",
  video: "video",
  other: "file",
};
const isNote = (path: string) => /\.md$/i.test(path);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Words that are mostly Chinese, set a little larger in the row (as drawn). */
const CJK = /[㐀-鿿豈-﫿]/g;
export const mostlyCjk = (text: string) => (text.match(CJK)?.length ?? 0) * 2 > text.length;

/** The row of one deletion, as the list shows it under its day heading. */
export function deletionRow(d: Deletion, now: number, index?: number): Row {
  const base = {
    key: `d:${d.id}`,
    id: d.id,
    at: d.path,
    private: d.private,
    deletedAt: d.deletedAt,
    titleMarks: [] as Mark[],
    ...(index !== undefined ? { index } : {}),
  };
  const time = `${whenWords(d.deletedAt, now, true)} · ${leftWords(d, now)}`;
  if (d.picked) {
    // As the panel always named them: notes when all are notes, files otherwise.
    const n = d.files === d.notes ? (d.notes ?? 0) : (d.files ?? 0);
    const title = `${plural(n, d.files === d.notes ? "note" : "file")}, removed together`;
    return {
      ...base,
      kind: "picked",
      title,
      count: { at: 0, length: String(n).length, id: "trashed-group" },
      meta: `${whereWords(d.path)} · ${time}`,
      opens: true,
    };
  }
  if (d.folder) {
    const sign = `folder, ${plural(d.notes ?? 0, "note")}`;
    return {
      ...base,
      kind: "folder",
      title: fileName(d.path),
      sign,
      signCount: { at: "folder, ".length, length: String(d.notes ?? 0).length },
      meta: `${whereWords(folderOf(d.path))} · ${time}`,
      opens: true,
    };
  }
  const note = isNote(d.path);
  const kind = note ? "note" : fileKind(d.path) === "picture" ? "picture" : "file";
  const first = d.first?.trim();
  return {
    ...base,
    kind,
    title: note ? d.title?.trim() || nameOfPath(d.path) : fileName(d.path),
    ...(note ? {} : { sign: KIND_SIGN[fileKind(d.path)] }),
    meta: `${whereWords(folderOf(d.path))} · ${time}`,
    ...(first ? { excerpt: { text: first, marks: [], cjk: mostlyCjk(first) } } : {}),
    opens: false,
  };
}

/** A file inside a folder trashed whole or notes removed together, under its row once opened. */
export function entryRow(d: Deletion, e: Entry): Row {
  const note = isNote(e.path);
  return {
    key: `e:${d.id}:${e.path}`,
    id: d.id,
    path: e.path,
    at: e.path,
    kind: note ? "note" : fileKind(e.path) === "picture" ? "picture" : "file",
    title: note ? nameOfPath(e.path) : fileName(e.path),
    titleMarks: [],
    ...(note ? {} : { sign: KIND_SIGN[fileKind(e.path)] }),
    meta: whereWords(folderOf(e.path)),
    private: e.private,
    deletedAt: d.deletedAt,
    opens: false,
    parent: `d:${d.id}`,
  };
}

/** The third line of a row of notes removed together: what they were. */
export function entriesLine(entries: Entry[]): string {
  return entries.map((e) => nameOfPath(e.path)).join(", ");
}

/** What a search asked for, as words to mark: day words and `path:` and `#tag` are left unmarked. */
export function searchTerms(words: string): string[] {
  return words
    .split(/\s+/)
    .map((w) => w.replace(/^#/, ""))
    .filter((w) => w && !/^path:/i.test(w))
    .map((w) => w.toLocaleLowerCase());
}

/** Where the terms are in a text, case aside, joined where they touch. */
export function marksOf(text: string, terms: string[]): Mark[] {
  const lower = text.toLocaleLowerCase();
  const out: Mark[] = [];
  for (const t of terms) {
    if (!t) continue;
    for (let at = lower.indexOf(t); at >= 0; at = lower.indexOf(t, at + t.length))
      out.push([at, at + t.length]);
  }
  return joinMarks(out);
}

export function joinMarks(marks: Mark[]): Mark[] {
  const sorted = [...marks].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Mark[] = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** A text cut into its plain and marked pieces, for drawing. */
export function pieces(text: string, marks: Mark[]): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [a, b] of joinMarks(marks)) {
    const from = Math.max(a, at);
    const to = Math.min(b, text.length);
    if (from >= to) continue;
    if (from > at) out.push({ text: text.slice(at, from), mark: false });
    out.push({ text: text.slice(from, to), mark: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

/** A search result as a row: no day heading, so the day is named, and the passage found marked. */
export function hitRow(h: Hit, now: number, words: string, leaves?: number): Row {
  const terms = searchTerms(words);
  const inGroup = h.group !== undefined && h.kind !== "folder";
  const left = leftWords(
    {
      id: h.id,
      path: h.path,
      deletedAt: h.deletedAt,
      private: h.private,
      ...(leaves ? { leaves } : {}),
    },
    now,
  );
  const when = whenWords(h.deletedAt, now, false);
  const meta = inGroup
    ? h.group?.picked
      ? `removed with other notes · ${when}`
      : `in ${fileName(h.group?.path ?? "")}, removed with the folder · ${when}`
    : `${whereWords(h.kind === "folder" ? folderOf(h.path) : h.folder)} · ${when} · ${left}`;
  const note = h.kind === "note";
  const title = h.title || (note ? nameOfPath(h.path) : fileName(h.path));
  const text = h.passage.text.trim();
  // The passage's own marks, from the trash's search, and the words typed, for what it did not mark.
  const lead = h.passage.text.length - h.passage.text.trimStart().length;
  const own = h.passage.highlights
    .map(([a, b]): Mark => [a - lead, b - lead])
    .filter(([a, b]) => a >= 0 && b <= text.length);
  return {
    key: inGroup ? `e:${h.id}:${h.path}` : `d:${h.id}`,
    id: h.id,
    ...(inGroup ? { path: h.path } : {}),
    at: h.path,
    kind:
      h.kind === "folder"
        ? "folder"
        : note
          ? "note"
          : fileKind(h.path) === "picture"
            ? "picture"
            : "file",
    title,
    titleMarks: marksOf(title, terms),
    ...(h.kind === "folder"
      ? { sign: "folder" }
      : note
        ? {}
        : { sign: KIND_SIGN[fileKind(h.path)] }),
    meta,
    ...(text
      ? {
          excerpt: {
            text,
            marks: joinMarks([...own, ...marksOf(text, terms)]),
            cjk: mostlyCjk(text),
          },
        }
      : {}),
    private: h.private,
    deletedAt: h.deletedAt,
    opens: false,
  };
}

export interface Section {
  heading: DayHeading;
  rows: Row[];
}

/** Rows newest first under their day headings; a heading is a label, never a fold. */
export function sections(rows: Row[], now: number): Section[] {
  const out: Section[] = [];
  for (const r of rows) {
    const heading = dayHeading(r.deletedAt, now);
    const last = out.at(-1);
    if (last && last.heading === heading) last.rows.push(r);
    else out.push({ heading, rows: [r] });
  }
  return out;
}

/** The rows in the order the keys move through them: each opened row followed by its files. */
export function visibleOrder(
  rows: Row[],
  opened: ReadonlySet<string>,
  entries: ReadonlyMap<string, Row[]>,
): Row[] {
  const out: Row[] = [];
  for (const r of rows) {
    out.push(r);
    if (r.opens && opened.has(r.key)) out.push(...(entries.get(r.key) ?? []));
  }
  return out;
}

/** The Private chip with nothing typed: only what was private when it went. */
export const onlyPrivate = (rows: Row[]) => rows.filter((r) => r.private);

/** The rows chosen, and the one the keys are on. */
export interface Choice {
  keys: string[];
  anchor?: string;
}

/**
 * Choosing rows, as the Files panel does: a click or a key chooses one; Cmd (Ctrl) adds or takes
 * away one; Shift chooses every row from the anchor to this one, in the order shown.
 */
export function choose(
  c: Choice,
  key: string,
  how: "one" | "toggle" | "range",
  order: string[],
): Choice {
  if (how === "one") return { keys: [key], anchor: key };
  if (how === "toggle") {
    const has = c.keys.includes(key);
    return { keys: has ? c.keys.filter((k) => k !== key) : [...c.keys, key], anchor: key };
  }
  const from = order.indexOf(c.anchor ?? key);
  const to = order.indexOf(key);
  if (from < 0 || to < 0) return { keys: [key], anchor: key };
  const [a, b] = from <= to ? [from, to] : [to, from];
  return { keys: order.slice(a, b + 1), ...(c.anchor ? { anchor: c.anchor } : { anchor: key }) };
}

/** What one put-back asks of `trash restore`. */
export interface RestoreInput {
  id: string;
  also?: string[];
  path?: string;
  paths?: string[];
}

/**
 * The put-backs for the rows chosen: whole deletions in one `trash restore` (one change, one Undo);
 * files inside one grouped deletion in one more each. A file whose deletion is also chosen whole
 * goes back with it.
 */
export function restoreInputs(rows: Row[]): RestoreInput[] {
  const whole = rows.filter((r) => r.path === undefined).map((r) => r.id);
  const wholeSet = new Set(whole);
  const out: RestoreInput[] = [];
  const [first, ...rest] = [...new Set(whole)];
  if (first) out.push({ id: first, ...(rest.length ? { also: rest } : {}) });
  const byDeletion = new Map<string, string[]>();
  for (const r of rows)
    if (r.path !== undefined && !wholeSet.has(r.id))
      byDeletion.set(r.id, [...(byDeletion.get(r.id) ?? []), r.path]);
  for (const [id, paths] of byDeletion)
    out.push(paths.length === 1 ? { id, path: paths[0] as string } : { id, paths });
  return out;
}

/** The name a put-back line gives: the one row's title, or how many. */
export function namesWords(rows: Row[]): string {
  if (rows.length === 1) return rows[0]?.title ?? "";
  return rows.every((r) => r.kind === "note")
    ? plural(rows.length, "note")
    : plural(rows.length, "item");
}

/** "Gripper plan 2" from the free name a clash offers ("Projects/Gripper plan 2.md"). */
export const clashName = (path: string) => nameOfPath(path);

/** A daily note keeps its day's name: it is never offered a new one. */
export const isDailyNote = (path: string) => /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(path);

/** How many results a search found, as the foot says it. */
export const matchWords = (n: number) =>
  n === 1 ? "1 in the trash matches" : `${n} in the trash match`;

/** The shell's quoting for a path in the copied `pompom forget` command. */
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
