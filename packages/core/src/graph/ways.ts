// Ways into the Graph: questions with an answer worked out from the notes, each lighting the notes
// it names, under "Show on the graph" (5 November 2026; it was "Ways in"). Notes with no links
// (once "Notes standing alone"), not edited lately, most connected, notes linking two topics (once "where topics meet"), grown lately.
// Daily notes are left out of all but "most connected": a day's note is meant to stand alone, go
// quiet and come every day, so counting them would drown what each question asks.
import type { FactNote, Facts } from "./facts.ts";

export const WAY_IDS = ["alone", "quiet", "connected", "meet", "grown"] as const;
export type WayId = (typeof WAY_IDS)[number];

export const WAY_NAMES: Record<WayId, string> = {
  alone: "Notes with no links",
  quiet: "Not edited lately",
  connected: "Most connected",
  meet: "Notes linking two topics",
  grown: "Grown lately",
};

const DAY = 24 * 60 * 60 * 1000;
/** Six months, for "not edited lately". */
export const QUIET_MS = 182 * DAY;
/** Thirty days, for "grown lately". */
export const GROWN_MS = 30 * DAY;
/** "Never meet" is said only of topics this big, so two small ones apart is not news. */
export const MEET_MIN = 10;
const CONNECTED = 20;

export interface QuietGroup {
  kind: "folder" | "topic";
  /** The folder's path, or the topic's number. */
  id: string | number;
  name: string;
  notes: number;
  /** The last edit of any note in it. */
  last: number;
}

export interface TopicPair {
  a: { id: number; name: string; notes: number };
  b: { id: number; name: string; notes: number };
}

export interface Way {
  id: WayId;
  name: string;
  /** What it found, in a sentence. */
  sentence: string;
  /** The notes it lights, in its order: newest, quietest, most linked first. */
  notes: string[];
  /** For "not edited lately": the folders and topics it found. */
  groups?: QuietGroup[];
  /** For "where topics meet": pairs of topics no link joins. */
  apart?: TopicPair[];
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

/** "3 March 2025", on the wall clock of the zone. */
export function dayWords(at: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date(at));
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return `${v("day")} ${MONTHS[v("month") - 1]} ${v("year")}`;
}

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

const byPath = (a: FactNote, b: FactNote) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const topicName = (f: Facts, id: number | null) =>
  id === null ? undefined : f.topics.find((t) => t.id === id);
const realTopics = (f: Facts) => f.topics.filter((t) => t.kind === "topic");

export function alone(f: Facts): Way {
  const notes = [...f.notes.values()]
    .filter((n) => !n.daily && n.backlinks === 0 && n.out === 0)
    .sort((a, b) => b.made - a.made || byPath(a, b));
  return {
    id: "alone",
    name: WAY_NAMES.alone,
    sentence:
      notes.length === 0
        ? "Every note has a link: each links to another or is linked from one."
        : `${plural(notes.length, "note stands", "notes stand")} alone: nothing links to ${notes.length === 1 ? "it" : "them"} and ${notes.length === 1 ? "it links" : "they link"} to nothing. Newest first.`,
    notes: notes.map((n) => n.path),
  };
}

export function quiet(f: Facts): Way {
  const cutoff = f.now - QUIET_MS;
  const notes = [...f.notes.values()].filter((n) => !n.daily);
  // The last edit in each folder, counting every folder below it.
  const last = new Map<string, number>();
  const count = new Map<string, number>();
  for (const n of notes) {
    let folder = n.folder;
    while (folder !== "") {
      last.set(folder, Math.max(last.get(folder) ?? 0, n.edited));
      count.set(folder, (count.get(folder) ?? 0) + 1);
      const cut = folder.lastIndexOf("/");
      folder = cut < 0 ? "" : folder.slice(0, cut);
    }
  }
  const quietFolder = (p: string) => (last.get(p) ?? Number.POSITIVE_INFINITY) < cutoff;
  const groups: QuietGroup[] = [];
  for (const [folder, at] of last) {
    if (at >= cutoff) continue;
    const cut = folder.lastIndexOf("/");
    // Only the highest quiet folder of a quiet branch: its quiet folders below say nothing more.
    if (cut >= 0 && quietFolder(folder.slice(0, cut))) continue;
    groups.push({
      kind: "folder",
      id: folder,
      name: folder,
      notes: count.get(folder) ?? 0,
      last: at,
    });
  }
  const topicLast = new Map<number, { at: number; n: number }>();
  for (const n of notes) {
    if (n.top === null) continue;
    const t = topicLast.get(n.top) ?? { at: 0, n: 0 };
    topicLast.set(n.top, { at: Math.max(t.at, n.edited), n: t.n + 1 });
  }
  for (const t of realTopics(f)) {
    const seen = topicLast.get(t.id);
    if (!seen || seen.at >= cutoff) continue;
    groups.push({ kind: "topic", id: t.id, name: t.name, notes: seen.n, last: seen.at });
  }
  groups.sort(
    (a, b) =>
      a.last - b.last ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
      a.name.localeCompare(b.name),
  );
  const quietFolders = new Set(groups.filter((g) => g.kind === "folder").map((g) => g.id));
  const quietTopics = new Set(groups.filter((g) => g.kind === "topic").map((g) => g.id));
  const inGroup = (n: FactNote) => {
    if (n.top !== null && quietTopics.has(n.top)) return true;
    for (let folder = n.folder; folder !== ""; ) {
      if (quietFolders.has(folder)) return true;
      const cut = folder.lastIndexOf("/");
      folder = cut < 0 ? "" : folder.slice(0, cut);
    }
    return false;
  };
  const lit = notes.filter(inGroup).sort((a, b) => a.edited - b.edited || byPath(a, b));
  const folders = groups.filter((g) => g.kind === "folder").length;
  const topics = groups.length - folders;
  const first = groups[0];
  const what = [
    folders > 0 ? plural(folders, "folder") : "",
    topics > 0 ? plural(topics, "topic") : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return {
    id: "quiet",
    name: WAY_NAMES.quiet,
    sentence: first
      ? `${what} ${groups.length === 1 ? "has" : "have"} had no edit for six months. ${first.name} is the quietest, untouched since ${dayWords(first.last, f.timeZone)}.`
      : "Every folder and topic has had an edit in the last six months.",
    notes: lit.map((n) => n.path),
    groups,
  };
}

export function connected(f: Facts): Way {
  const notes = [...f.notes.values()]
    .filter((n) => n.backlinks > 0)
    .sort((a, b) => b.backlinks - a.backlinks || byPath(a, b))
    .slice(0, CONNECTED);
  const top = notes[0];
  return {
    id: "connected",
    name: WAY_NAMES.connected,
    sentence: top
      ? `The ${notes.length === 1 ? "note" : `${notes.length} notes`} most linked to. ${top.title} leads, with ${plural(top.backlinks, "note")} linking to it.`
      : "No note is linked to yet.",
    notes: notes.map((n) => n.path),
  };
}

/** A link to or from a daily note: a day touches every topic, so it says nothing of how they meet. */
const dailyEnd = (f: Facts, a: string, b: string) =>
  !!f.notes.get(a)?.daily || !!f.notes.get(b)?.daily;

/** Links between each pair of top-level topics, daily notes left out. */
function topicLinks(f: Facts): Map<string, number> {
  const out = new Map<string, number>();
  for (const [a, b] of f.edges) {
    if (dailyEnd(f, a, b)) continue;
    const ta = f.notes.get(a)?.top ?? null;
    const tb = f.notes.get(b)?.top ?? null;
    if (ta === null || tb === null || ta === tb) continue;
    const k = ta < tb ? `${ta}:${tb}` : `${tb}:${ta}`;
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/** Pairs of topics of at least MEET_MIN notes that no link joins, the largest first. */
export function apartPairs(f: Facts): TopicPair[] {
  const joined = topicLinks(f);
  const big = realTopics(f)
    .filter((t) => t.notes >= MEET_MIN)
    .sort((a, b) => b.notes - a.notes || a.id - b.id);
  const out: TopicPair[] = [];
  for (let i = 0; i < big.length; i++)
    for (let j = i + 1; j < big.length; j++) {
      const a = big[i] as (typeof big)[0];
      const b = big[j] as (typeof big)[0];
      const k = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
      if (joined.has(k)) continue;
      out.push({
        a: { id: a.id, name: a.name, notes: a.notes },
        b: { id: b.id, name: b.name, notes: b.notes },
      });
    }
  out.sort((x, y) => y.a.notes + y.b.notes - (x.a.notes + x.b.notes));
  return out;
}

export function meet(f: Facts): Way {
  const isTopic = new Set(realTopics(f).map((t) => t.id));
  const reach = new Map<string, Set<number>>();
  const cross = new Map<string, number>();
  for (const [a, b] of f.edges) {
    if (dailyEnd(f, a, b)) continue;
    const ta = f.notes.get(a)?.top ?? null;
    const tb = f.notes.get(b)?.top ?? null;
    if (ta === null || tb === null || ta === tb || !isTopic.has(ta) || !isTopic.has(tb)) continue;
    (reach.get(a) ?? reach.set(a, new Set()).get(a))?.add(tb);
    (reach.get(b) ?? reach.set(b, new Set()).get(b))?.add(ta);
    cross.set(a, (cross.get(a) ?? 0) + 1);
    cross.set(b, (cross.get(b) ?? 0) + 1);
  }
  const notes = [...reach.keys()]
    .map((p) => f.notes.get(p) as FactNote)
    .sort(
      (a, b) =>
        (reach.get(b.path)?.size ?? 0) - (reach.get(a.path)?.size ?? 0) ||
        (cross.get(b.path) ?? 0) - (cross.get(a.path) ?? 0) ||
        byPath(a, b),
    );
  const apart = apartPairs(f);
  const first = notes[0];
  const sentences: string[] = [];
  if (first) {
    const n = (reach.get(first.path)?.size ?? 0) + (first.top !== null ? 1 : 0);
    sentences.push(
      `${plural(notes.length, "note links", "notes link")} one topic to another. ${first.title} touches the most topics: ${n}.`,
    );
  } else sentences.push("No link joins one topic to another yet.");
  const pair = apart[0];
  if (pair)
    sentences.push(
      `${pair.a.name} and ${pair.b.name} never meet: no link joins them${apart.length > 1 ? `, nor ${apart.length - 1} other ${apart.length === 2 ? "pair" : "pairs"} of topics` : ""}.`,
    );
  return {
    id: "meet",
    name: WAY_NAMES.meet,
    sentence: sentences.join(" "),
    notes: notes.map((n) => n.path),
    apart,
  };
}

/** The topic that holds more than half of these notes, if one does. */
export function mostlyIn(f: Facts, notes: FactNote[]): string | undefined {
  const counts = new Map<number, number>();
  for (const n of notes) if (n.top !== null) counts.set(n.top, (counts.get(n.top) ?? 0) + 1);
  for (const [id, c] of counts)
    if (c * 2 > notes.length) {
      const t = topicName(f, id);
      if (t && t.kind === "topic") return t.name;
    }
  return undefined;
}

export function grown(f: Facts): Way {
  const since = f.now - GROWN_MS;
  const notes = [...f.notes.values()]
    .filter((n) => !n.daily && n.made >= since)
    .sort((a, b) => b.made - a.made || byPath(a, b));
  const fresh = new Set(notes.map((n) => n.path));
  const links = f.edges.filter(([a, b]) => fresh.has(a) || fresh.has(b)).length;
  const where = mostlyIn(f, notes);
  return {
    id: "grown",
    name: WAY_NAMES.grown,
    sentence:
      notes.length === 0
        ? `No new notes since ${dayWords(since, f.timeZone)}.`
        : `Since ${dayWords(since, f.timeZone)}: ${plural(notes.length, "new note")}${where ? `, mostly in ${where}` : ""}, with ${plural(links, "link")} to and from ${notes.length === 1 ? "it" : "them"}.`,
    notes: notes.map((n) => n.path),
  };
}

export function way(f: Facts, id: WayId): Way {
  switch (id) {
    case "alone":
      return alone(f);
    case "quiet":
      return quiet(f);
    case "connected":
      return connected(f);
    case "meet":
      return meet(f);
    case "grown":
      return grown(f);
  }
}

/** A way named in words, as the filter box reads it: its name, or a few words for it. */
export const WAY_WORDS: [RegExp, WayId][] = [
  // The old name, "notes standing alone", still finds it.
  [
    /^(?:notes\s+)?with\s+no\s+links\b|^no\s+links\b|^(?:notes\s+)?standing\s+alone\b|^孤立(?:的)?笔记|^孤立|^没有链接/i,
    "alone",
  ],
  [/^not\s+edited\s+lately\b|^很久没(?:有)?改|^久未编辑/i, "quiet"],
  [/^most\s+connected\b|^联系最多|^链接最多/i, "connected"],
  [/^(?:notes\s+)?linking\s+two\s+topics\b|^where\s+topics\s+meet\b|^话题交汇/i, "meet"],
  [/^grown\s+lately\b|^最近新增/i, "grown"],
];
