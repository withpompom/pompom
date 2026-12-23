// What the Graph commands say, from one map source. Pompom's own screens read the kept map; every
// other route (a guest agent, the terminal without the grant) reads a map worked out again from its
// own scoped graph, so no topic, count or name can give away a private note (rule 8).
import { z } from "zod";
import { CommandError } from "../commands/registry.ts";
import { discover, layoutLeaf, type Structure } from "./compute.ts";
import type { Entry } from "./own-names.ts";
import { NOTE_LIMIT, type TopicRec } from "./types.ts";

export const NAMED_BY = z.enum(["tag", "note", "words", "folder", "group", "you"]);

export const topicOut = z.object({
  id: z.number(),
  /** The topic this one was split from, when it is a sub-topic. */
  parent: z.number().nullable(),
  name: z.string(),
  named_by: NAMED_BY,
  /** An index into the screen's palette; -1 for the group of loose notes. */
  colour: z.number(),
  x: z.number(),
  y: z.number(),
  /** Its area on the map. */
  r: z.number(),
  notes: z.number(),
  kind: z.enum(["topic", "group"]),
  /** What opening it gives: its notes, its sub-topics, or its notes a page at a time. */
  opens: z.enum(["notes", "topics", "pages"]),
  /** Holds a private note: drawn with the private ring on Pompom's own screens. */
  has_private: z.boolean(),
});
export type TopicOut = z.infer<typeof topicOut>;

export const noteOut = z.object({
  path: z.string(),
  title: z.string(),
  icon: z.string().nullable().optional(),
  folder: z.string(),
  backlinks: z.number(),
  x: z.number(),
  y: z.number(),
  /** Given by `graph map` for a topic's notes, as `--all` gives them for every note. */
  top: z.number().optional(),
  topic: z.number().optional(),
  private: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  made: z.number().optional(),
  edited: z.number().optional(),
});

/** Every note on the map with its place, when the map is small enough to draw whole. */
export const everythingOut = z.object({
  notes: z.array(
    noteOut.extend({
      /** The top-level topic it sits under, and the topic that holds it. */
      top: z.number(),
      topic: z.number(),
      /** Drawn with the private ring on Pompom's own screens; always false for any other route. */
      private: z.boolean(),
      tags: z.array(z.string()),
      /** When it was made and last edited, in ms. */
      made: z.number(),
      edited: z.number(),
    }),
  ),
  links: z.array(z.tuple([z.string(), z.string()])),
  /** Filing edges (a note embedding a daily note's passage), drawn quietly; Pompom's own screens only. */
  filing: z.array(z.tuple([z.string(), z.string()])).optional(),
});

export interface NoteInfo {
  path: string;
  title: string;
  icon?: string | null;
  folder: string;
  backlinks: number;
}

/** Everything the commands need to know about a map, from the kept one or from a scope. */
export interface MapSource {
  /** Notes in the map. */
  total: number;
  topics(parent: number | null): TopicRec[];
  topic(id: number): TopicRec | undefined;
  links(): { a: number; b: number; w: number }[];
  /** The notes of a leaf topic, most linked first. */
  notesOf(
    topic: number,
    offset: number,
    limit: number,
  ): { path: string; x: number; y: number; bl: number }[];
  keyNotes(top: number, limit: number): { path: string; bl: number }[];
  /** The user's name for a top-level topic, if it has one. */
  own(top: number): Entry | undefined;
  hasPrivate(id: number): boolean;
  info(paths: string[]): Map<string, NoteInfo>;
  /** Links between these notes. */
  linksAmong(paths: string[]): [string, string][];
  /** Filing edges among these notes, where the source keeps them apart (Pompom's own screens). */
  filingAmong?(paths: string[]): [string, string][];
  neighbours(path: string): { path: string; dir: "in" | "out" }[];
  placeOf(path: string): { topic: number; x: number; y: number } | undefined;
  /** Whether a note is private (always false for a scope, which holds none). */
  isPrivate(path: string): boolean;
}

export function topicRecord(src: MapSource, t: TopicRec): TopicOut {
  const own = t.parent === null && t.kind === "topic" ? src.own(t.id) : undefined;
  const kids = src.topics(t.id).length;
  return {
    id: t.id,
    parent: t.parent,
    name: own?.name ?? t.name,
    named_by: own ? "you" : t.nameSource,
    colour: t.colour,
    x: t.x,
    y: t.y,
    r: t.r,
    notes: t.notes,
    kind: t.kind,
    opens: !t.leaf && kids > 0 ? "topics" : t.paged || t.notes > NOTE_LIMIT ? "pages" : "notes",
    has_private: src.hasPrivate(t.id),
  };
}

export const mapOut = z.object({
  /** Notes on the map. */
  notes: z.number(),
  /** The topics: at the top, or the sub-topics of the `topic` asked for. */
  topics: z.array(topicOut),
  /** Links between topics, as thick as `weight`. */
  links: z.array(z.object({ a: z.number(), b: z.number(), weight: z.number() })),
  /** The topic asked for. */
  topic: topicOut.optional(),
  /** Its notes, a page at a time (at most 3,000), with their places. */
  shown: z
    .object({
      notes: z.array(noteOut),
      links: z.array(z.tuple([z.string(), z.string()])),
      page: z.number(),
      pages: z.number(),
    })
    .optional(),
  /** Set by --tidy: how many notes changed topic. */
  tidied: z.object({ moved: z.number() }).optional(),
  undone: z.boolean().optional(),
  /** Whether --undo-tidy has a map to go back to. */
  can_undo_tidy: z.boolean(),
  /** With --all: every note and link, when the map is small enough to draw whole. */
  everything: everythingOut.optional(),
});

export interface NoteDating {
  tags: string[];
  made: number;
  edited: number;
  private: boolean;
}

/**
 * Every note of the map, topic by topic, with the facts colour by needs; undefined when the map
 * holds more notes than are ever drawn at once (then it is read topic by topic).
 */
export function everythingView(
  src: MapSource,
  facts: (path: string) => NoteDating | undefined,
): z.infer<typeof everythingOut> | undefined {
  if (src.total > NOTE_LIMIT) return undefined;
  const notes: z.infer<typeof everythingOut>["notes"] = [];
  const walk = (parent: number | null, top: number | null) => {
    for (const t of src.topics(parent)) {
      const at = top ?? t.id;
      if (!t.leaf) {
        walk(t.id, at);
        continue;
      }
      const rows = src.notesOf(t.id, 0, NOTE_LIMIT);
      const info = src.info(rows.map((r) => r.path));
      for (const r of rows) {
        const i = info.get(r.path);
        if (!i) continue;
        const f = facts(r.path);
        notes.push({
          path: r.path,
          title: i.title,
          ...(i.icon ? { icon: i.icon } : {}),
          folder: i.folder,
          backlinks: r.bl,
          x: r.x,
          y: r.y,
          top: at,
          topic: t.id,
          private: src.isPrivate(r.path) || (f?.private ?? false),
          tags: f?.tags ?? [],
          made: f?.made ?? 0,
          edited: f?.edited ?? 0,
        });
      }
    }
  };
  walk(null, null);
  notes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const paths = notes.map((n) => n.path);
  const filing = src.filingAmong?.(paths);
  return { notes, links: src.linksAmong(paths), ...(filing?.length ? { filing } : {}) };
}

export function mapView(
  src: MapSource,
  o: { topic?: number | undefined; page?: number | undefined },
): Omit<z.infer<typeof mapOut>, "can_undo_tidy"> {
  if (o.topic === undefined) {
    return {
      notes: src.total,
      topics: src.topics(null).map((t) => topicRecord(src, t)),
      links: src.links().map((l) => ({ a: l.a, b: l.b, weight: l.w })),
    };
  }
  const t = src.topic(o.topic);
  if (!t || t.notes === 0) throw new CommandError("not_found", `No topic ${o.topic} on the graph.`);
  const rec = topicRecord(src, t);
  if (!t.leaf) {
    return {
      notes: src.total,
      topics: src.topics(t.id).map((k) => topicRecord(src, k)),
      links: [],
      topic: rec,
    };
  }
  const page = Math.max(0, o.page ?? 0);
  const rows = src.notesOf(t.id, page * NOTE_LIMIT, NOTE_LIMIT);
  const paths = rows.map((r) => r.path);
  const info = src.info(paths);
  const notes = rows.flatMap((r) => {
    const i = info.get(r.path);
    return i
      ? [
          {
            path: r.path,
            title: i.title,
            ...(i.icon ? { icon: i.icon } : {}),
            folder: i.folder,
            backlinks: r.bl,
            x: r.x,
            y: r.y,
          },
        ]
      : [];
  });
  return {
    notes: src.total,
    topics: [],
    links: [],
    topic: rec,
    shown: {
      notes,
      links: src.linksAmong(notes.map((n) => n.path)),
      page,
      pages: Math.max(1, Math.ceil(t.notes / NOTE_LIMIT)),
    },
  };
}

export const topicsOut = z.object({
  topics: z.array(
    topicOut.extend({
      /** The notes that stand for it: the most linked. */
      key_notes: z.array(
        z.object({
          path: z.string(),
          title: z.string(),
          icon: z.string().nullable().optional(),
          backlinks: z.number(),
        }),
      ),
      sub_topics: z.number(),
    }),
  ),
  /** Said when a name of the user's was moved to the private file, or when its old copy stays in history. */
  notice: z.string().optional(),
});

export function topicsView(src: MapSource): z.infer<typeof topicsOut> {
  const tops = src.topics(null);
  const keys = new Map(tops.map((t) => [t.id, src.keyNotes(t.id, 5)]));
  const info = src.info([...keys.values()].flatMap((k) => k.map((n) => n.path)));
  return {
    topics: tops.map((t) => ({
      ...topicRecord(src, t),
      key_notes: (keys.get(t.id) ?? []).flatMap((n) => {
        const i = info.get(n.path);
        return i
          ? [{ path: n.path, title: i.title, ...(i.icon ? { icon: i.icon } : {}), backlinks: n.bl }]
          : [];
      }),
      sub_topics: src.topics(t.id).length,
    })),
  };
}

export const aroundOut = z.object({
  note: z.object({
    path: z.string(),
    title: z.string(),
    icon: z.string().nullable().optional(),
    topic: z.number().nullable(),
    x: z.number().nullable(),
    y: z.number().nullable(),
  }),
  notes: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      icon: z.string().nullable().optional(),
      folder: z.string(),
      /** Links away from the note: 1 or 2. */
      depth: z.number(),
      backlinks: z.number(),
      /** Its topic and place on the kept map; null for a route that has no kept map to show. */
      topic: z.number().nullable(),
      x: z.number().nullable(),
      y: z.number().nullable(),
      private: z.boolean(),
    }),
  ),
  links: z.array(z.tuple([z.string(), z.string()])),
  /** Neighbours not shown because the picture holds at most 60. */
  more: z.number(),
});

const AROUND_LIMIT = 60;

export function aroundView(src: MapSource, path: string, depth: 1 | 2): z.infer<typeof aroundOut> {
  const centre = src.info([path]).get(path);
  if (!centre) throw new CommandError("not_found", "That note is not on the graph.");
  const rank = (a: NoteInfo, b: NoteInfo) =>
    b.backlinks - a.backlinks || (a.path < b.path ? -1 : 1);
  const firstPaths = [...new Set(src.neighbours(path).map((n) => n.path))].filter(
    (p) => p !== path,
  );
  const firstInfo = src.info(firstPaths);
  const first = firstPaths
    .flatMap((p) => (firstInfo.has(p) ? [firstInfo.get(p) as NoteInfo] : []))
    .sort(rank);
  const chosen: { i: NoteInfo; depth: number }[] = first
    .slice(0, AROUND_LIMIT)
    .map((i) => ({ i, depth: 1 }));
  let reachable = first.length;
  if (depth === 2) {
    const seen = new Set([path, ...first.map((f) => f.path)]);
    const secondPaths = new Set<string>();
    for (const f of first.slice(0, AROUND_LIMIT))
      for (const n of src.neighbours(f.path)) if (!seen.has(n.path)) secondPaths.add(n.path);
    const secondInfo = src.info([...secondPaths]);
    const second = [...secondPaths]
      .flatMap((p) => (secondInfo.has(p) ? [secondInfo.get(p) as NoteInfo] : []))
      .sort(rank);
    reachable += second.length;
    for (const i of second.slice(0, Math.max(0, AROUND_LIMIT - chosen.length)))
      chosen.push({ i, depth: 2 });
  }
  const at = (p: string) => src.placeOf(p);
  const me = at(path);
  const paths = chosen.map((c) => c.i.path);
  return {
    note: {
      path,
      title: centre.title,
      ...(centre.icon ? { icon: centre.icon } : {}),
      topic: me?.topic ?? null,
      x: me?.x ?? null,
      y: me?.y ?? null,
    },
    notes: chosen.map((c) => {
      const p = at(c.i.path);
      return {
        path: c.i.path,
        title: c.i.title,
        ...(c.i.icon ? { icon: c.i.icon } : {}),
        folder: c.i.folder,
        depth: c.depth,
        backlinks: c.i.backlinks,
        topic: p?.topic ?? null,
        x: p?.x ?? null,
        y: p?.y ?? null,
        private: src.isPrivate(c.i.path),
      };
    }),
    links: src.linksAmong([path, ...paths]),
    more: Math.max(0, reachable - chosen.length),
  };
}

/** A map worked out again from what a scope may see. Its topics are named from those notes only, never with the user's names. */
export class ScopedSource implements MapSource {
  readonly #s: Structure;
  readonly #byId: Map<number, TopicRec>;
  readonly #adj = new Map<string, { path: string; dir: "in" | "out" }[]>();
  readonly #leaf = new Map<number, Map<string, { x: number; y: number }>>();
  readonly total: number;

  /** `places`: every note's place, when the map was laid out already (in the print worker). */
  constructor(s: Structure, places?: Map<string, { x: number; y: number }>) {
    this.#s = s;
    this.total = s.nodes.size;
    this.#byId = new Map(s.topics.map((t) => [t.id, t]));
    if (places)
      for (const [path, at] of places) {
        const leaf = s.leafOf.get(path);
        if (leaf === undefined) continue;
        (this.#leaf.get(leaf) ?? this.#leaf.set(leaf, new Map()).get(leaf))?.set(path, at);
      }
    for (const [a, b] of s.edges) {
      (this.#adj.get(a) ?? this.#adj.set(a, []).get(a))?.push({ path: b, dir: "out" });
      (this.#adj.get(b) ?? this.#adj.set(b, []).get(b))?.push({ path: a, dir: "in" });
    }
  }

  static of(input: Parameters<typeof discover>[0]): ScopedSource {
    return new ScopedSource(discover(input));
  }

  allPaths() {
    return [...this.#s.nodes.keys()];
  }
  topics(parent: number | null) {
    return this.#s.topics.filter((t) => t.parent === parent && t.notes > 0);
  }
  topic(id: number) {
    return this.#byId.get(id);
  }
  links() {
    return this.#s.links;
  }
  notesOf(topic: number, offset: number, limit: number) {
    const t = this.#byId.get(topic) as TopicRec;
    let spots = this.#leaf.get(topic);
    if (!spots) {
      const within = this.#s.edges.filter(
        ([a, b]) => this.#s.leafOf.get(a) === topic && this.#s.leafOf.get(b) === topic,
      );
      spots = layoutLeaf(this.#s, t, within);
      this.#leaf.set(topic, spots);
    }
    const rows = [...spots].map(([path, at]) => ({
      path,
      x: at.x,
      y: at.y,
      bl: this.#s.nodes.get(path)?.backlinks ?? 0,
    }));
    rows.sort((a, b) => b.bl - a.bl || (a.path < b.path ? -1 : 1));
    return rows.slice(offset, offset + limit);
  }
  keyNotes(top: number, limit: number) {
    const rows: { path: string; bl: number }[] = [];
    for (const [path, t] of this.#s.topOf)
      if (t === top) rows.push({ path, bl: this.#s.nodes.get(path)?.backlinks ?? 0 });
    rows.sort((a, b) => b.bl - a.bl || (a.path < b.path ? -1 : 1));
    return rows.slice(0, limit);
  }
  own(_top: number): Entry | undefined {
    return undefined;
  }
  hasPrivate() {
    return false;
  }
  info(paths: string[]) {
    const out = new Map<string, NoteInfo>();
    for (const p of paths) {
      const n = this.#s.nodes.get(p);
      if (n) out.set(p, { path: p, title: n.title, folder: n.folder, backlinks: n.backlinks });
    }
    return out;
  }
  linksAmong(paths: string[]) {
    const set = new Set(paths);
    const out: [string, string][] = [];
    for (const a of paths)
      for (const n of this.#adj.get(a) ?? [])
        if (n.dir === "out" && set.has(n.path)) out.push([a, n.path]);
    return out.sort((x, y) =>
      x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0,
    );
  }
  neighbours(path: string) {
    return this.#adj.get(path) ?? [];
  }
  placeOf() {
    return undefined;
  }
  isPrivate() {
    return false;
  }
}
