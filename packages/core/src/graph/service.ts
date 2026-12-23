// Keeping the map: built once, then a new note joins its neighbours' majority topic and is placed
// beside them, moving nothing else. Topics are found again only on a tidy (or the daily run).
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SearchIndex } from "../search/store.ts";
import {
  communities,
  computeMap,
  layoutLeaf,
  normalise,
  placeDiscs,
  type Structure,
} from "./compute.ts";
import { folderHints, folderOf, foldersOf } from "./folders.ts";
import { Namer } from "./names.ts";
import { FILING_SQL, ownerInput } from "./source.ts";
import { GraphStore } from "./store.ts";
import {
  COLOURS,
  type GNode,
  GROUP_COLOUR,
  LOOSE,
  MAX_TOPICS,
  NOTE_LIMIT,
  type PlaceRec,
  radiusFor,
  type TopicRec,
} from "./types.ts";

export interface MapEnv {
  index: SearchIndex;
  store: GraphStore;
}

/** What a note's links look like: who it links to or is linked from, as one number. */
function signatures(adj: Map<string, string[]>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [p, list] of adj) out.set(p, hash(list.join("\0")));
  return out;
}

function adjacency(edges: [string, string][]): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const [a, b] of edges) {
    (adj.get(a) ?? adj.set(a, []).get(a))?.push(b);
    (adj.get(b) ?? adj.set(b, []).get(b))?.push(a);
  }
  for (const list of adj.values()) list.sort();
  return adj;
}

/** Find topics and lay everything out again, keeping each topic that survives as it was. */
export function tidy(env: MapEnv, o: { keepPrevious: boolean }): { moved: number; notes: number } {
  const { input } = ownerInput(env.index);
  const prior = env.store.built() ? env.store.prior() : undefined;
  const map = computeMap(input, prior);
  const nids = new Map(input.nodes.map((n) => [n.path, n.nid ?? null]));
  const rids = new Map(
    (
      env.index.db.prepare("select path, id from notes").all() as { path: string; id: number }[]
    ).map((r) => [r.path, r.id]),
  );
  env.store.save(map, nids, o.keepPrevious && prior !== undefined, rids);
  env.store.saveSigs(signatures(adjacency(normalise(input).edges)));
  return { moved: map.moved, notes: input.nodes.length };
}

/**
 * Go back to the map before the last tidy, then bring it up to date with the index: notes renamed,
 * added or removed since that tidy are followed, placed or taken out before the map is served.
 */
export function undoTidy(env: MapEnv): boolean {
  if (!env.store.undoTidy()) return false;
  ensureMap(env);
  return true;
}

const ROUNDS = 3;

/** A short nudge from the middle of the neighbours, so notes beside the same ones do not sit on one point. */
function beside(
  t: TopicRec,
  mine: { x: number; y: number }[],
  path: string,
): { x: number; y: number } {
  let cx = mine.reduce((s, m) => s + m.x, 0) / mine.length;
  let cy = mine.reduce((s, m) => s + m.y, 0) / mine.length;
  const angle = ((hash(path) % 3600) / 3600) * Math.PI * 2;
  cx += Math.cos(angle) * 1.2;
  cy += Math.sin(angle) * 1.2;
  const far = Math.hypot(cx - t.x, cy - t.y);
  const limit = t.r * 0.97;
  if (far > limit) {
    cx = t.x + ((cx - t.x) * limit) / far;
    cy = t.y + ((cy - t.y) * limit) / far;
  }
  return { x: cx, y: cy };
}

/**
 * The daily run: the map stays put. Only notes whose links changed since the last look are
 * weighed: one whose topic no longer holds the most of its links goes to the topic that does (a
 * few rounds of label propagation from the current partition, in sorted order, so the same notes
 * always give the same result). A new topic is made only for a cluster of loose notes that includes
 * a changed one. Everything else keeps its topic and its place. Louvain runs only on a tidy.
 */
export function dailyTopics(env: MapEnv): { moved: number; created: number; notes: number } {
  const { index, store } = env;
  const { input } = ownerInput(index);
  const { nodes, edges } = normalise(input);
  const adj = adjacency(edges);
  const sigs = signatures(adj);
  const before = store.sigs();
  if (!before) {
    // No earlier look to compare with: this one becomes it.
    store.saveSigs(sigs);
    return { moved: 0, created: 0, notes: nodes.length };
  }
  const nodeOf = new Map(nodes.map((n) => [n.path, n]));
  const places = store.allPlaces();
  const topics = new Map(store.allTopics().map((t) => [t.id, t]));
  const changed = new Set<string>();
  for (const n of nodes)
    if (before.get(n.path) !== (sigs.get(n.path) ?? hash(""))) changed.add(n.path);
  for (const n of nodes) if (!sigs.has(n.path) && before.has(n.path)) changed.add(n.path);

  // Label propagation from the partition as it is, over the top-level topics.
  const now = new Map<string, number>();
  const topNow = (p: string) => now.get(p) ?? places.get(p)?.top;
  let frontier = [...changed].filter((p) => places.has(p)).sort();
  for (let round = 0; round < ROUNDS && frontier.length > 0; round++) {
    const next = new Set<string>();
    for (const p of frontier) {
      const own = topNow(p) as number;
      const counts = new Map<number, number>();
      for (const nb of adj.get(p) ?? []) {
        const t = topNow(nb);
        if (t !== undefined) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      const ownCount = counts.get(own) ?? 0;
      let best: number | undefined;
      let bestCount = ownCount;
      for (const [t, c] of [...counts].sort((a, b) => a[0] - b[0]))
        if (c > bestCount && topics.get(t)?.kind === "topic") {
          best = t;
          bestCount = c;
        }
      if (best === undefined) continue;
      now.set(p, best);
      for (const nb of adj.get(p) ?? []) next.add(nb);
    }
    frontier = [...next].filter((p) => places.has(p)).sort();
  }

  const relink = (p: string, from: number, to: number) => {
    for (const nb of adj.get(p) ?? []) {
      const t = places.get(nb)?.top;
      if (t === undefined) continue;
      if (t !== from) store.bumpLink(from, t, -1);
      if (t !== to) store.bumpLink(to, t, 1);
    }
  };

  let moved = 0;
  for (const [p, to] of [...now].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const at = places.get(p) as PlaceRec & { nid: string | null };
    if (at.top === to) continue;
    // The leaf most of its neighbours in that topic sit in, and a spot beside them.
    const votes = new Map<number, { x: number; y: number }[]>();
    for (const nb of adj.get(p) ?? []) {
      const o = places.get(nb);
      if (o && o.top === to) (votes.get(o.topic) ?? votes.set(o.topic, []).get(o.topic))?.push(o);
    }
    let leaf: number | undefined;
    for (const [id, list] of [...votes].sort((a, b) => a[0] - b[0]))
      if (leaf === undefined || list.length > (votes.get(leaf)?.length as number)) leaf = id;
    if (leaf === undefined) continue;
    const t = store.topic(leaf) as TopicRec;
    const spot = beside(t, votes.get(leaf) as { x: number; y: number }[], p);
    const bl = nodeOf.get(p)?.backlinks ?? at.backlinks;
    relink(p, at.top, to);
    store.move(p, { topic: leaf, top: to, x: spot.x, y: spot.y, backlinks: bl });
    places.set(p, { ...at, topic: leaf, top: to, x: spot.x, y: spot.y, backlinks: bl });
    moved++;
  }

  let created = openNewTopics(env, { nodes, edges, adj, nodeOf, places, changed });
  // Folders, as a weak hint, for the notes still loose (folders.ts): every loose note, not only
  // changed ones, since none of them is in a topic a person could have come to know.
  const gid = store.groupId();
  const loose =
    gid === undefined ? [] : [...places].filter(([, a]) => a.top === gid).map(([p]) => p);
  if (gid !== undefined && loose.length > 0) {
    // A topic's kind, read once each (the store asks the database every time).
    const kinds = new Map<number, string | undefined>();
    const kindOf = (t: number) => {
      if (!kinds.has(t)) kinds.set(t, topics.get(t)?.kind ?? store.topic(t)?.kind);
      return kinds.get(t);
    };
    const topicOf = (p: string) => {
      const t = places.get(p)?.top;
      return t !== undefined && t !== gid && kindOf(t) === "topic" ? t : undefined;
    };
    const all = nodes.map((n) => n.path);
    const hints = folderHints(loose, all, topicOf, adj);
    const folders = foldersOf(all);
    const up = (k: string) => (k.includes("/") ? k.slice(0, k.lastIndexOf("/")) : null);
    // The notes in topics by folder, every level: where a note joining by its folder is placed.
    const inFolder = new Map<string, string[]>();
    if (hints.join.size)
      for (const q of all) {
        if (topicOf(q) === undefined) continue;
        for (let k = folderOf(q, folders); k; k = up(k))
          (inFolder.get(k) ?? inFolder.set(k, []).get(k))?.push(q);
      }
    const inFolderOf = new Map<string, string[]>();
    const mates = (key: string, to: number) => {
      const id = `${to}\0${key}`;
      if (!inFolderOf.has(id))
        inFolderOf.set(
          id,
          (inFolder.get(key) ?? []).filter((q) => places.get(q)?.top === to),
        );
      return inFolderOf.get(id) as string[];
    };
    // Each note beside its neighbours in that topic, else its folder's notes there; a note with
    // neither (its group was drawn there by another member's links) beside those that went first.
    const joined = new Map<number, string[]>();
    const place = (p: string, to: number, near: string[]) => {
      const at = places.get(p) as PlaceRec & { nid: string | null };
      const votes = new Map<number, { x: number; y: number }[]>();
      for (const q of near) {
        const o = places.get(q) as PlaceRec;
        (votes.get(o.topic) ?? votes.set(o.topic, []).get(o.topic))?.push(o);
      }
      let leaf: number | undefined;
      for (const [id, list] of [...votes].sort((a, b) => a[0] - b[0]))
        if (leaf === undefined || list.length > (votes.get(leaf)?.length as number)) leaf = id;
      if (leaf === undefined) return false;
      const t = store.topic(leaf) as TopicRec;
      const spot = beside(t, votes.get(leaf) as { x: number; y: number }[], p);
      const bl = nodeOf.get(p)?.backlinks ?? at.backlinks;
      relink(p, at.top, to);
      store.move(p, { topic: leaf, top: to, x: spot.x, y: spot.y, backlinks: bl });
      places.set(p, { ...at, topic: leaf, top: to, x: spot.x, y: spot.y, backlinks: bl });
      (joined.get(to) ?? joined.set(to, []).get(to))?.push(p);
      moved++;
      return true;
    };
    const later: [string, number][] = [];
    for (const [p, to] of hints.join) {
      const key = folderOf(p, folders);
      const anchors = (adj.get(p) ?? []).filter((nb) => places.get(nb)?.top === to);
      if (!place(p, to, anchors.length ? anchors : key ? mates(key, to) : [])) later.push([p, to]);
    }
    for (const [p, to] of later) place(p, to, joined.get(to) ?? []);
    created += openNewTopics(env, { nodes, edges, adj, nodeOf, places, changed }, hints.fresh);
  }
  store.pruneLinks();
  if (moved > 0 || created > 0) store.bumpGen();
  store.saveSigs(sigs);
  return { moved, created, notes: nodes.length };
}

/**
 * A cluster of loose notes that includes a changed one gets a topic of its own, or each group
 * `given` does (a folder's, folders.ts). Returns how many.
 */
function openNewTopics(
  env: MapEnv,
  d: {
    nodes: GNode[];
    edges: [string, string][];
    adj: Map<string, string[]>;
    nodeOf: Map<string, GNode>;
    places: Map<string, PlaceRec & { nid: string | null }>;
    changed: Set<string>;
  },
  given?: string[][],
): number {
  const { store } = env;
  const gid = store.groupId();
  if (gid === undefined) return 0;
  const loose = [...d.places].filter(([, a]) => a.top === gid).map(([p]) => p);
  if (!given && loose.length < LOOSE) return 0;
  const inside = new Set(loose);
  const within = d.edges.filter(([a, b]) => inside.has(a) && inside.has(b));
  const clusters = given
    ? given.filter((c) => c.length <= NOTE_LIMIT && c.every((p) => inside.has(p)))
    : communities(loose, within).filter(
        (c) => c.length >= LOOSE && c.length <= NOTE_LIMIT && c.some((p) => d.changed.has(p)),
      );
  if (clusters.length === 0) return 0;
  const namer = new Namer(d.nodes);
  let made = 0;
  for (const c of clusters) {
    const all = store.topics(null);
    if (all.filter((t) => t.kind === "topic").length >= MAX_TOPICS) break;
    const use = new Array<number>(COLOURS).fill(0);
    for (const t of all)
      if (t.colour >= 0) use[t.colour % COLOURS] = (use[t.colour % COLOURS] ?? 0) + 1;
    let colour = 0;
    for (let k = 1; k < COLOURS; k++) if ((use[k] as number) < (use[colour] as number)) colour = k;
    const named = namer.name(c.map((p) => d.nodeOf.get(p) as GNode));
    const topic: TopicRec = {
      id: store.takeId(),
      parent: null,
      kind: "topic",
      name: named.name,
      nameSource: named.source,
      colour,
      x: 0,
      y: 0,
      r: radiusFor(c.length),
      notes: 0,
      leaf: true,
      paged: false,
    };
    // Beside the topics its notes link to; the others stay where they are.
    const weights = new Map<string, number>();
    const mine = new Set(c);
    for (const p of c)
      for (const nb of d.adj.get(p) ?? []) {
        const t = d.places.get(nb)?.top;
        if (t === undefined || mine.has(nb) || t === gid) continue;
        const key = t < topic.id ? `${t},${topic.id}` : `${topic.id},${t}`;
        weights.set(key, (weights.get(key) ?? 0) + 1);
      }
    const discs = [...all.map((t) => ({ ...t })), topic];
    placeDiscs(discs, weights, new Map(all.map((t) => [t.id, { x: t.x, y: t.y }])), 17 + topic.id);
    const placed = discs[discs.length - 1] as TopicRec;
    topic.x = placed.x;
    topic.y = placed.y;
    store.addTopic(topic);
    const group = c.slice().sort();
    const lay = layoutLeaf(
      { members: new Map([[topic.id, group]]), nodes: d.nodeOf } as unknown as Structure,
      topic,
      within.filter(([a, b]) => mine.has(a) && mine.has(b)),
    );
    for (const p of group) {
      const at = d.places.get(p) as PlaceRec & { nid: string | null };
      for (const nb of d.adj.get(p) ?? []) {
        const t = d.places.get(nb)?.top;
        if (t === undefined) continue;
        if (t !== at.top) store.bumpLink(at.top, t, -1);
        if (t !== topic.id) store.bumpLink(topic.id, t, 1);
      }
      const spot = lay.get(p) as { x: number; y: number };
      const rid = store.ridOf(p);
      store.remove(p);
      const next = {
        topic: topic.id,
        top: topic.id,
        x: spot.x,
        y: spot.y,
        backlinks: d.nodeOf.get(p)?.backlinks ?? 0,
      };
      store.add(p, next, at.nid, rid);
      d.places.set(p, { ...at, ...next });
    }
    made++;
  }
  return made;
}

/** How long the topics go before the server looks at them again by itself: about a day. */
export const DAILY_TOPICS_MS = 20 * 60 * 60 * 1000;

/**
 * The daily run, if the last one was long enough ago (kept in the map's own store, in the cache):
 * what the server calls at a quiet time (docs/graph-plan.md, section 2). Null when it is not due.
 * With no map yet it makes one first (`made`), so even the Graph's first opening is quick: at
 * 100,000 notes that takes seconds, which only a quiet time can spare (24 October 2026).
 */
export function dailyTopicRunIfDue(
  index: SearchIndex,
  now = Date.now(),
  everyMs = DAILY_TOPICS_MS,
) {
  const store = new GraphStore(index.cacheDir);
  try {
    const made = !store.built();
    if (!made && now - Number(store.kept("daily-topics") ?? 0) < everyMs) return null;
    ensureMap({ index, store });
    const r = dailyTopics({ index, store });
    store.keep("daily-topics", String(now));
    return { ...r, made };
  } finally {
    store.close();
  }
}

/** The daily run for a server to call at a quiet hour: opens the kept map, looks at what changed, closes it. */
export function dailyTopicRun(index: SearchIndex) {
  const store = new GraphStore(index.cacheDir);
  try {
    ensureMap({ index, store });
    return dailyTopics({ index, store });
  } finally {
    store.close();
  }
}

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** The map made, or brought up to date with notes added, removed or renamed since. */
export function ensureMap(env: MapEnv): { added: number; removed: number; built: boolean } {
  const { index, store } = env;
  if (!store.built()) {
    tidy(env, { keepPrevious: false });
    return { added: 0, removed: 0, built: true };
  }
  // The same notes as at the last look (counted, summed and weighed by their names): nothing to do.
  // A note moved outside Pompom keeps its row id, so the sum of the paths' hashes is what shows it.
  index.db.function("pompom_path_hash", { deterministic: true }, (p) => hash(String(p)));
  const sig = index.db
    .prepare(
      "select count(*) c, coalesce(sum(id), 0) s, coalesce(sum(length(path) * (id % 101 + 1)), 0) w, coalesce(sum(pompom_path_hash(path)), 0) h, coalesce(sum(pompom_path_hash(coalesce(note_id, '') || char(0) || id || char(0) || path)), 0) i from notes",
    )
    .get() as { c: number; s: number; w: number; h: number; i: number };
  const base = `${sig.c}:${sig.s}:${sig.w}:${sig.h}:${sig.i}`;
  const key = `${base}:${store.layoutGen}`;
  if (store.kept("sync") === key) return { added: 0, removed: 0, built: false };
  const known = store.paths();
  const rows = index.db.prepare("select path, note_id nid, id from notes order by path").all() as {
    path: string;
    nid: string | null;
    id: number;
  }[];
  // A map from an earlier version learns the row ids once.
  if (!store.hasRids()) store.backfillRids(new Map(rows.map((r) => [r.path, r.id])));
  // A path that survives may hold another note now (one moved onto it): its kept ids follow the
  // note that is there, so a later rename of it is matched to the right place.
  store.refreshIds(new Map(rows.map((r) => [r.path, { nid: r.nid, rid: r.id }])));
  const now = new Set<string>();
  const fresh: { path: string; nid: string | null; id: number }[] = [];
  for (const r of rows) {
    now.add(r.path);
    if (!known.has(r.path)) fresh.push(r);
  }
  const gone: string[] = [];
  for (const p of known.keys()) if (!now.has(p)) gone.push(p);
  if (fresh.length === 0 && gone.length === 0) {
    store.keep("sync", key);
    return { added: 0, removed: 0, built: false };
  }

  // A renamed note keeps its place: found again by its row in the index (which a move keeps),
  // then by the id it carries.
  const goneByNid = new Map<string, string>();
  const goneByRid = new Map<number, string>();
  for (const p of gone) {
    const k = known.get(p);
    if (k?.nid) goneByNid.set(k.nid, p);
    if (k?.rid != null) goneByRid.set(k.rid, p);
  }
  const removed = new Set<string>();
  // Its neighbours by ordinary links: a filing edge never pulls a new note towards a day.
  const neighbours = index.db.prepare(
    `select d.path p, 'out' dir from links l join notes n on n.id = l.src join notes d on d.path = l.dest
       where n.path = ? and l.status = 'ok' and d.path != n.path
       group by d.path having min(${FILING_SQL}) = 0
     union
     select n.path p, 'in' dir from links l join notes n on n.id = l.src join notes d on d.path = l.dest
       where d.path = ? and l.status = 'ok' and n.path != d.path
       group by n.path having min(${FILING_SQL}) = 0`,
  );
  const topicsById = new Map<number, TopicRec>();
  const topicOf = (id: number) => {
    let t = topicsById.get(id);
    if (!t) {
      t = store.topic(id);
      if (t) topicsById.set(id, t);
    }
    return t;
  };
  for (const n of fresh) {
    const byRow = goneByRid.get(n.id);
    // Two different ids are two different notes, whatever row they sit in.
    const rowOk =
      byRow !== undefined && !(n.nid && known.get(byRow)?.nid && n.nid !== known.get(byRow)?.nid);
    const old = rowOk ? byRow : n.nid ? goneByNid.get(n.nid) : undefined;
    if (old && !removed.has(old)) {
      const at = store.placeOf(old);
      if (at) {
        store.remove(old);
        removed.add(old);
        store.add(n.path, at, n.nid, n.id);
        store.renamePrevious(old, n.path);
        continue;
      }
    }
    const near = neighbours.all(n.path, n.path) as { p: string; dir: "in" | "out" }[];
    const votes = new Map<number, number>();
    const spots: { topic: number; top: number; x: number; y: number }[] = [];
    const seenNeighbour = new Set<string>();
    let backlinks = 0;
    for (const nb of near) {
      if (nb.dir === "in") backlinks++;
      if (seenNeighbour.has(nb.p)) continue;
      seenNeighbour.add(nb.p);
      const at = store.placeOf(nb.p);
      if (!at) continue;
      votes.set(at.topic, (votes.get(at.topic) ?? 0) + 1);
      spots.push(at);
    }
    let topic: number | undefined;
    for (const [t, v] of [...votes].sort((a, b) => a[0] - b[0]))
      if (topic === undefined || v > (votes.get(topic) as number)) topic = t;
    if (topic !== undefined) {
      const t = topicOf(topic) as TopicRec;
      const mine = spots.filter((s) => s.topic === topic);
      const { x: cx, y: cy } = beside(t, mine, n.path);
      const top = (mine[0] as { top: number }).top;
      store.add(n.path, { topic, top, x: cx, y: cy, backlinks }, n.nid, n.id);
      for (const s of spots) store.bumpLink(top, s.top, 1);
    } else {
      // Nothing links it to anything: it joins the loose notes, at the end of their spiral.
      let gid = store.groupId();
      if (gid === undefined) {
        gid = store.takeId();
        const g: TopicRec = {
          id: gid,
          parent: null,
          kind: "group",
          name: "Loose notes",
          nameSource: "group",
          colour: GROUP_COLOUR,
          x: store.east() + radiusFor(1) + 10,
          y: 0,
          r: radiusFor(1),
          notes: 0,
          leaf: true,
          paged: false,
        };
        store.addTopic(g);
      }
      topicsById.delete(gid);
      const g = topicOf(gid) as TopicRec;
      const k = g.notes;
      const c = 1.1;
      const rad = c * Math.sqrt(k + 0.5);
      const ang = k * 2.399963229728653;
      store.growTopic(gid, rad / 0.92 + 1);
      store.add(
        n.path,
        {
          topic: gid,
          top: gid,
          x: g.x + rad * Math.cos(ang),
          y: g.y + rad * Math.sin(ang),
          backlinks,
        },
        n.nid,
        n.id,
      );
      topicsById.delete(gid);
    }
  }
  for (const p of gone) if (!removed.has(p)) store.remove(p);
  // Adding, taking out and re-placing moved the generation on; the map is now as the index is.
  store.keep("sync", `${base}:${store.layoutGen}`);
  return { added: fresh.length, removed: gone.length, built: false };
}

/**
 * A note, or a folder of notes, was renamed or moved: the kept map follows, so each keeps its
 * topic and its place even without an `id:` property. Called after the change is made.
 */
export function followMapRename(index: SearchIndex, change: { from: string; to: string }): number {
  if (!existsSync(join(index.cacheDir, "graph.sqlite"))) return 0;
  const store = new GraphStore(index.cacheDir);
  try {
    if (!store.built()) return 0;
    return store.renamePaths(change.from, change.to);
  } catch {
    // The map finds the notes again by their ids, or places them as new.
    return 0;
  } finally {
    store.close();
  }
}
