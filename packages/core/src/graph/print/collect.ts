// What a view of the Graph prints: its notes or topics, their lines and the list, gathered from
// one map source (graph print plan, sections 1 and 3). Private notes are left off unless they are
// included: then their dots, names and lines are not drawn, the list leaves them out, and every
// count, the heading and the topics' names are worked out from what prints (rule 8).
import { CommandError } from "../../commands/registry.ts";
import { slotsFor } from "../colours.ts";
import type { Facts } from "../facts.ts";
import { readFilter } from "../filter.ts";
import { NOTE_LIMIT, radiusFor, type TopicRec } from "../types.ts";
import { type MapSource, topicRecord } from "../view.ts";
import { WAY_NAMES, way } from "../ways.ts";
import { type GraphView, NOT_PRINTABLE } from "./view.ts";

/** How the route prints: decided from the caller's scope, never by the way it came in. */
export interface Route {
  src: MapSource;
  facts: Facts;
  /** Pompom's own screen, printing the kept map: filing edges, and the user's names for topics always. */
  kept: boolean;
  includePrivate: boolean;
  /** Notes in the source that are private, or not known to be public. */
  isPrivate(path: string): boolean;
  /** Every link you made between the notes the source holds, as [from, to], filing edges apart. */
  edges: [string, string][];
  /**
   * A topic's name worked out again from these of its notes alone, for the kept map with private
   * notes left off, where the user has not named it; undefined where the kept name stands.
   */
  rename?: (members: string[]) => string;
}

export interface PNote {
  path: string;
  title: string;
  folder: string;
  tags: string[];
  made: number;
  x: number;
  y: number;
  /** Its top-level topic, and the topic that holds it. */
  top: number | null;
  topic: number | null;
  private: boolean;
  /** Its colour slot as the screen colours it by topic; -1 for loose notes. */
  slot: number;
  /** Links in from notes that print or could: the fixed order is most linked first. */
  backlinks: number;
}

export interface PTopic {
  id: number;
  parent: number | null;
  kind: "topic" | "group";
  name: string;
  colour: number;
  x: number;
  y: number;
  r: number;
  /** Notes in it that print. */
  notes: number;
  /** Its colour slot, as the screen gives it; -1 for loose notes. */
  slot: number;
}

export interface ListRow {
  path: string;
  title: string;
  private: boolean;
  /** Links you made, by path; a path not in the view is listed by its title, marked. */
  out: string[];
  in: string[];
  /** Daily notes a passage of it was filed from: Pompom's own screen only. */
  filedFrom: string[];
}

export interface PModel {
  mode: "notes" | "topics";
  /** What it is in words, as the screen says it. */
  what: string;
  /** What lit it: the box's words, or a way in. */
  lit?: string;
  /** For a topic shown a page at a time. */
  pageOf?: { from: number; to: number; of: number };
  notes: PNote[];
  topics: PTopic[];
  /** Links you made among the notes that print, [from, to]. */
  links: [string, string][];
  /** Links between topics, in topics mode. */
  topicLinks: { a: number; b: number; weight: number }[];
  filing: [string, string][];
  list: ListRow[];
  /** Titles of notes the list names that are not in the view. */
  outside: Map<string, string>;
  /** Private notes in the view, printed or left off. */
  privateInView: number;
  colourBy: GraphView["colourBy"];
  lines: boolean;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const fmt = (n: number) => n.toLocaleString("en-GB");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/** Every note under a topic, at any depth, with its place and leaf topic. */
function membersOf(
  src: MapSource,
  t: TopicRec,
): { path: string; x: number; y: number; leaf: number }[] {
  if (t.leaf)
    return src.notesOf(t.id, 0, Number.MAX_SAFE_INTEGER).map((r) => ({ ...r, leaf: t.id }));
  return src.topics(t.id).flatMap((k) => membersOf(src, k));
}

function topOfTopic(src: MapSource, id: number): number {
  let top = id;
  for (let t = src.topic(top); t && t.parent !== null; t = src.topic(t.parent)) top = t.parent;
  return top;
}

/** The links that leave or reach one of these notes. */
function touchingOf(edges: [string, string][], paths: Set<string>): [string, string][] {
  return edges.filter(([a, b]) => a !== b && (paths.has(a) || paths.has(b)));
}

export function collect(route: Route, view: GraphView): PModel {
  if (view.past !== undefined || view.around !== undefined)
    throw new CommandError("refused", `${NOT_PRINTABLE}.`);
  const { src, facts: f } = route;
  const hidden = new Set(view.hidden);

  // What lights the view: a way in, or the box.
  let lit: Set<string> | null = null;
  let litSaid: string | undefined;
  if (view.way) {
    lit = new Set(way(f, view.way).notes);
    litSaid = WAY_NAMES[view.way].toLowerCase();
  } else if (view.filter.trim()) {
    lit = new Set(readFilter(f, view.filter, view.asWords).lit.map((n) => n.path));
    litSaid = view.filter.trim().replace(/\s+/g, " ");
  }
  const priv = (p: string) => route.isPrivate(p) || (f.notes.get(p)?.private ?? false);
  /** Whether a note could print at all: public, or private and included. */
  const allowed = (p: string) => route.includePrivate || !priv(p);
  const shows = (p: string) => allowed(p) && (lit === null || lit.has(p));

  const opened = view.topic === undefined ? undefined : src.topic(view.topic);
  if (view.topic !== undefined && (!opened || opened.notes === 0))
    throw new CommandError("not_found", `No topic ${view.topic} on the graph.`);
  const level: number | null = opened ? opened.id : null;
  const topicsMode = opened
    ? !opened.leaf && src.topics(opened.id).length > 0
    : src.total > NOTE_LIMIT;

  let privateInView = 0;
  /** In topics mode, the notes of the topics that print: what an opened topic is named from. */
  const headMembers: string[] = [];
  const notes: PNote[] = [];
  const topics: PTopic[] = [];
  let pageOf: PModel["pageOf"];
  let topicLinks: PModel["topicLinks"] = [];

  // Colour slots as the screen gives them: each topic its own among those beside it, a note its
  // top-level topic's, or the opened topic's.
  const topSlots = slotsFor(src.topics(null), null);
  const subSlots = level === null ? new Map<number, number>() : slotsFor(src.topics(level), level);
  const slotOf = (id: number): number => {
    const t = src.topic(id);
    if (!t || t.kind === "group") return -1;
    const own = t.parent === null ? topSlots.get(id) : subSlots.get(id);
    if (own !== undefined) return own;
    return topSlots.get(topOfTopic(src, id)) ?? -1;
  };

  const nameOf = (t: TopicRec, members: string[]) => {
    if (t.kind === "group") return t.name;
    // The user's own names always print from the kept map, the private-notes switch or not (22
    // November 2026: a name rarely gives a private note away, and the preview on Pompom's own
    // screen is the safeguard). A name Pompom worked out comes from the printing notes alone.
    if (route.kept) {
      const rec = topicRecord(src, t);
      if (rec.named_by === "you" || route.includePrivate) return rec.name;
    }
    return route.rename ? route.rename(members) : t.name;
  };

  if (!topicsMode) {
    // The notes: the whole map, or one topic's page.
    let rows: { path: string; x: number; y: number; leaf: number }[];
    if (opened) {
      const page = Math.max(0, view.page ?? 0);
      rows = src
        .notesOf(opened.id, page * NOTE_LIMIT, NOTE_LIMIT)
        .map((r) => ({ ...r, leaf: opened.id }));
      if (opened.notes > NOTE_LIMIT || page > 0) {
        // The page the screen shows, counted among the notes that may print alone: notes left
        // off are never counted, so the heading says nothing of them (rule 8).
        const all = src.notesOf(opened.id, 0, Number.MAX_SAFE_INTEGER);
        const before = all.slice(0, page * NOTE_LIMIT).filter((r) => allowed(r.path)).length;
        const on = rows.filter((r) => allowed(r.path)).length;
        const of =
          before +
          on +
          all.slice(page * NOTE_LIMIT + rows.length).filter((r) => allowed(r.path)).length;
        // A page whose notes are all left off prints nothing, and says no range.
        if (on > 0 && (of > on || page > 0)) pageOf = { from: before + 1, to: before + on, of };
      }
    } else rows = src.topics(null).flatMap((t) => membersOf(src, t));
    const info = src.info(rows.map((r) => r.path));
    for (const r of rows) {
      const i = info.get(r.path);
      if (!i) continue;
      const top = topOfTopic(src, r.leaf);
      if (!opened && hidden.has(top)) continue;
      if (lit !== null && !lit.has(r.path)) continue;
      const isPriv = priv(r.path);
      if (isPriv) privateInView++;
      if (!allowed(r.path)) continue;
      const fn = f.notes.get(r.path);
      notes.push({
        path: r.path,
        title: i.title,
        folder: i.folder,
        tags: fn?.tags ?? [],
        made: fn?.made ?? 0,
        x: r.x,
        y: r.y,
        top,
        topic: r.leaf,
        private: isPriv,
        slot: opened ? slotOf(opened.id) : slotOf(top),
        backlinks: 0,
      });
    }
    // Topic names: the opened topic's, or each top-level topic that has notes printing.
    const byTop = new Map<number, string[]>();
    for (const n of notes) {
      const k = opened ? opened.id : (n.top as number);
      (byTop.get(k) ?? byTop.set(k, []).get(k))?.push(n.path);
    }
    for (const [id, members] of [...byTop].sort((a, b) => a[0] - b[0])) {
      const t = src.topic(id) as TopicRec;
      topics.push({
        id,
        parent: t.parent,
        kind: t.kind,
        name: nameOf(t, members),
        colour: t.colour,
        x: t.x,
        y: t.y,
        r: t.r,
        notes: members.length,
        slot: slotOf(id),
      });
    }
  } else {
    // Topics as named circles, sized by the notes in them that print.
    const at = src.topics(level).filter((t) => t.notes > 0);
    const memberOf = new Map<string, number>();
    for (const t of at) {
      if (level === null && hidden.has(t.id)) continue;
      const members = membersOf(src, t).map((m) => m.path);
      for (const p of members) if (lit === null || lit.has(p)) if (priv(p)) privateInView++;
      const printing = members.filter(shows);
      if (printing.length === 0) continue;
      for (const p of printing) memberOf.set(p, t.id);
      const allowedMembers = members.filter(allowed);
      for (const p of printing) headMembers.push(p);
      topics.push({
        id: t.id,
        parent: t.parent,
        kind: t.kind,
        name: nameOf(t, allowedMembers),
        colour: t.colour,
        x: t.x,
        y: t.y,
        // Sized by the notes that may print: the kept size counts private notes left off, and a
        // circle as big as 1,000 notes listed with 100 would give 900 away (Codex, 22 November 2026).
        // Scaled from the kept size, so a topic fitted inside its parent keeps that scale: never
        // larger than on screen.
        r:
          allowedMembers.length === members.length
            ? t.r
            : (t.r * radiusFor(allowedMembers.length)) / radiusFor(members.length),
        notes: printing.length,
        slot: slotOf(t.id),
      });
    }
    if (level === null) {
      // Lines between topics as thick as the links that print between them.
      const weights = new Map<string, number>();
      for (const [a, b] of touchingOf(route.edges, new Set(memberOf.keys()))) {
        const ta = memberOf.get(a);
        const tb = memberOf.get(b);
        if (ta === undefined || tb === undefined || ta === tb) continue;
        const key = ta < tb ? `${ta},${tb}` : `${tb},${ta}`;
        weights.set(key, (weights.get(key) ?? 0) + 1);
      }
      topicLinks = [...weights]
        .map(([k, w]) => {
          const [a, b] = k.split(",").map(Number) as [number, number];
          return { a, b, weight: w };
        })
        .sort((x, y) => x.a - y.a || x.b - y.b);
    }
  }

  // Links you made, with their direction, read from the links themselves.
  const inView = new Set(notes.map((n) => n.path));
  const touching = notes.length ? touchingOf(route.edges, inView) : [];
  const outs = new Map<string, string[]>();
  const ins = new Map<string, string[]>();
  const links: [string, string][] = [];
  const outside = new Set<string>();
  for (const [a, b] of touching) {
    if (!allowed(a) || !allowed(b)) continue;
    if (inView.has(a)) (outs.get(a) ?? outs.set(a, []).get(a))?.push(b);
    if (inView.has(b)) (ins.get(b) ?? ins.set(b, []).get(b))?.push(a);
    if (inView.has(a) && inView.has(b)) links.push([a, b]);
    else outside.add(inView.has(a) ? b : a);
  }
  for (const n of notes) n.backlinks = new Set(ins.get(n.path) ?? []).size;
  const filing = route.kept && src.filingAmong ? src.filingAmong([...inView]) : [];
  const filedFrom = new Map<string, string[]>();
  for (const [a, b] of filing) (filedFrom.get(a) ?? filedFrom.set(a, []).get(a))?.push(b);
  const outsideInfo = src.info([...outside]);
  const outsideTitles = new Map<string, string>();
  for (const p of outside) outsideTitles.set(p, outsideInfo.get(p)?.title ?? p);
  const uniq = (xs: string[] | undefined) => [...new Set(xs ?? [])].sort();
  const list: ListRow[] = notes.map((n) => ({
    path: n.path,
    title: n.title,
    private: n.private,
    out: uniq(outs.get(n.path)),
    in: uniq(ins.get(n.path)),
    filedFrom: uniq(filedFrom.get(n.path)),
  }));

  // What it is, in words, from the sentence the screen shows.
  const linksSaid = view.lines ? ", links you made" : "";
  let what: string;
  if (opened) {
    const name =
      topics.find((t) => t.id === opened.id)?.name ??
      nameOf(opened, topicsMode ? headMembers : [...inView]);
    what = topicsMode
      ? `Topic: ${name}, ${plural(topics.length, "topic")}, ${plural(
          topics.reduce((s, t) => s + t.notes, 0),
          "note",
        )}`
      : `Topic: ${name}, ${plural(notes.length, "note")}${linksSaid}`;
  } else
    what = topicsMode
      ? `The whole graph as topics: ${plural(topics.length, "topic")}, ${plural(
          topics.reduce((s, t) => s + t.notes, 0),
          "note",
        )}`
      : `The whole graph: ${plural(notes.length, "note")}${linksSaid}`;

  return {
    mode: topicsMode ? "topics" : "notes",
    what,
    ...(litSaid ? { lit: litSaid } : {}),
    ...(pageOf ? { pageOf } : {}),
    notes,
    topics,
    links: links.sort((x, y) => cmp(x[0], y[0]) || cmp(x[1], y[1])),
    topicLinks,
    filing,
    list,
    outside: outsideTitles,
    privateInView,
    colourBy: view.colourBy,
    lines: view.lines,
  };
}
