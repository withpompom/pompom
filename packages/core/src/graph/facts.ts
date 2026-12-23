// What the Graph's questions are answered from: every note with its links, topic and times, for
// one route. Pompom's own screens see every note, private ones marked, on the kept map with the user's
// names; every other route sees only what its scope may see, on a map worked out again from those
// notes alone and named from them (the Private rule: no topic, count or time from a hidden note).

import type { Scope } from "../privacy/scope.ts";
import { matchingPaths } from "../search/search.ts";
import type { SearchIndex } from "../search/store.ts";
import { macZone } from "../tasks/clock.ts";
import type { Vault } from "../vault/vault.ts";
import { discover } from "./compute.ts";
import { isDaily, type NoteDates, noteTimes, readDates } from "./dates.ts";
import { Hidden, OwnerSource, readOwnNames } from "./owner.ts";
import { ensureMap } from "./service.ts";
import { ownerInput, scopedInput } from "./source.ts";
import { GraphStore } from "./store.ts";
import type { HistoryTimes, Timeline } from "./timeline.ts";
import type { GInput } from "./types.ts";
import { type MapSource, ScopedSource, type TopicOut, topicRecord } from "./view.ts";

export interface FactNote {
  path: string;
  title: string;
  icon?: string | null;
  folder: string;
  tags: string[];
  /** Notes linking here, and notes this one links to. */
  backlinks: number;
  out: number;
  made: number;
  edited: number;
  private: boolean;
  daily: boolean;
  /** Its top-level topic on the map, or null when it has none. */
  top: number | null;
}

export interface Facts {
  notes: Map<string, FactNote>;
  /** Links between notes, once each way, sorted. */
  edges: [string, string][];
  /** Top-level topics as the route sees them, with their names. */
  topics: TopicOut[];
  /** When history began, if it has. */
  began: number | null;
  now: number;
  timeZone: string;
  /** Notes whose words match, as Search reads them. */
  matching(query: string): Set<string>;
  /** Whether this is an outside route's view, worked out from a scope. */
  scoped: boolean;
}

/** As many notes as any words can light: every note of the largest vault the budgets name. */
const WORD_LIMIT = 200_000;

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** What a route's facts are made from, kept while the notes it sees and the map stay as they are. */
interface Base {
  nodes: { path: string; title: string; icon?: string | null; folder: string; tags: string[] }[];
  edges: [string, string][];
  inbound: Map<string, number>;
  outbound: Map<string, number>;
  hidden: Set<string>;
  topOf: Map<string, number>;
  dates: Map<string, NoteDates>;
  /** The notes with their times, kept for one reading of history. */
  timed?: { key: string; notes: Map<string, FactNote>; began: number | null };
}

function makeBase(o: {
  nodes: { path: string; title: string; icon?: string | null; folder: string; tags: string[] }[];
  edges: [string, string][];
  hidden: Set<string>;
  topOf: Map<string, number>;
  dates: Map<string, NoteDates>;
}): Base {
  const nodes = [...o.nodes].sort((a, b) => byPath(a.path, b.path));
  const known = new Set(nodes.map((n) => n.path));
  const seen = new Set<string>();
  const edges: [string, string][] = [];
  for (const [a, b] of o.edges) {
    if (a === b || !known.has(a) || !known.has(b)) continue;
    const k = `${a}\0${b}`;
    if (seen.has(k)) continue;
    seen.add(k);
    edges.push([a, b]);
  }
  edges.sort((x, y) => byPath(x[0], y[0]) || byPath(x[1], y[1]));
  const inbound = new Map<string, number>();
  const outbound = new Map<string, number>();
  for (const [a, b] of edges) {
    outbound.set(a, (outbound.get(a) ?? 0) + 1);
    inbound.set(b, (inbound.get(b) ?? 0) + 1);
  }
  return { nodes, edges, inbound, outbound, hidden: o.hidden, topOf: o.topOf, dates: o.dates };
}

const HOUR = 3_600_000;

function timed(
  base: Base,
  key: string,
  history: () => { times: Map<string, HistoryTimes>; began: number | null },
  now: number,
): { notes: Map<string, FactNote>; began: number | null } {
  if (base.timed?.key === key) return base.timed;
  const { times, began } = history();
  const notes = new Map<string, FactNote>();
  for (const n of base.nodes) {
    const d = base.dates.get(n.path) ?? { mtime: now, human: 0 };
    const t = noteTimes(n.path, d, times.get(n.path), began, { now });
    notes.set(n.path, {
      path: n.path,
      title: n.title,
      ...(n.icon ? { icon: n.icon } : {}),
      folder: n.folder,
      tags: n.tags,
      backlinks: base.inbound.get(n.path) ?? 0,
      out: base.outbound.get(n.path) ?? 0,
      made: t.made,
      edited: t.edited,
      private: base.hidden.has(n.path),
      daily: isDaily(n.path),
      top: base.topOf.get(n.path) ?? null,
    });
  }
  base.timed = { key, notes, began };
  return base.timed;
}

const topTopics = (src: MapSource) =>
  src
    .topics(null)
    .filter((t) => t.notes > 0)
    .map((t) => topicRecord(src, t));

const ownerBases = new WeakMap<
  SearchIndex,
  { key: string; base: Base; topics?: { names: string; list: TopicOut[] } }
>();

function ownerBase(index: SearchIndex, store: GraphStore): Base {
  const { input, hidden } = ownerInput(index);
  const rows = index.db
    .prepare("select path, mtime, human_mtime human, dates from notes")
    .all() as { path: string; mtime: number; human: number | null; dates: string | null }[];
  const topOf = new Map(
    (store.db.prepare("select path, top from place").all() as { path: string; top: number }[]).map(
      (r) => [r.path, r.top],
    ),
  );
  return makeBase({
    nodes: input.nodes,
    edges: input.edges,
    hidden,
    topOf,
    dates: new Map(rows.map((r) => [r.path, readDates(r)])),
  });
}

/**
 * Every note, for Pompom's own screens, on the kept map with the user's names. What is worked out from
 * the whole index is kept until the index or the map changes, so typing in the box stays quick.
 */
export function ownerFacts(o: {
  index: SearchIndex;
  vault: Vault;
  timeline: Timeline;
  now: number;
}): Facts {
  const { index } = o;
  const store = new GraphStore(index.cacheDir);
  try {
    const keyNow = () => `${index.changeCounter()}:${store.layoutGen}`;
    let hit = ownerBases.get(index);
    if (hit?.key !== keyNow()) {
      ensureMap({ index, store });
      hit = { key: keyNow(), base: ownerBase(index, store) };
      ownerBases.set(index, hit);
    }
    const { notes, began } = timed(
      hit.base,
      `${o.timeline.tip}`,
      () => ({ times: o.timeline.times(), began: o.timeline.began }),
      o.now,
    );
    // Topics with the user's names, kept while the map and the names are as they were.
    const names = readOwnNames(o.vault);
    const said = JSON.stringify(names);
    if (hit.topics?.names !== said)
      hit.topics = {
        names: said,
        list: topTopics(new OwnerSource(store, index, new Hidden(index, store), names)),
      };
    return {
      notes,
      edges: hit.base.edges,
      began,
      topics: hit.topics.list,
      now: o.now,
      timeZone: macZone(),
      scoped: false,
      matching: (query) => new Set(matchingPaths(index, query, WORD_LIMIT)),
    };
  } finally {
    store.close();
  }
}

/**
 * Only what a scope may see, on a map worked out from those notes. Times come from the index and
 * the notes' own properties, never from history: which past versions were private is known only
 * from the privacy records, read with the time slider (Part B), and what history holds of hidden
 * notes must not shape a date, a count or how long a call takes.
 */
/**
 * What a scope may see, as facts. With `ordinary`, its map read without filing edges (Graph
 * print), which the caller has already worked out in a worker: used when the scope is still at the
 * stamp it was read at, so it is never discovered again on the main thread; otherwise worked out
 * here, as for any call.
 */
export function scopedFacts(
  scope: Scope,
  now: number,
  ordinary?: { stamp: string; input: GInput; map: ReturnType<typeof discover> },
): Facts {
  // One memo for the map and the notes, so a call hashes what the scope sees once.
  const { s, base } = scope.memo(ordinary ? "graph-facts-ordinary" : "graph-facts", () => {
    const fresh = ordinary && ordinary.stamp === scope.stamp() ? ordinary : undefined;
    const input = fresh?.input ?? scopedInput(scope, { filing: !ordinary });
    const map = fresh?.map ?? discover(input);
    return {
      s: map,
      base: makeBase({
        nodes: input.nodes,
        edges: input.edges,
        hidden: new Set(),
        topOf: new Map(map.topOf),
        dates: scope.graphDates(),
      }),
    };
  });
  const { notes, began } = timed(
    base,
    `${Math.floor(now / HOUR)}`,
    () => ({ times: new Map(), began: null }),
    now,
  );
  return {
    notes,
    edges: base.edges,
    began,
    topics: topTopics(new ScopedSource(s)),
    now,
    timeZone: macZone(),
    scoped: true,
    matching(query) {
      const out = new Set<string>();
      for (const p of scope.matching(query, WORD_LIMIT)) if (notes.has(p)) out.add(p);
      return out;
    },
  };
}
