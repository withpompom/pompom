// Finding topics and laying the map out, the same way every time for the same notes: nodes and
// links are sorted first, every random choice is seeded, and the libraries' versions are pinned.
// Two levels: topics are placed first, then each topic's notes inside its area. A topic of more
// than NOTE_LIMIT notes is split again (a second Louvain level) so nothing is ever drawn or
// returned past the limit; when splitting stops helping its notes are paged, most linked first.
import { folderHints } from "./folders.ts";
import { forceAtlas2, louvain, newGraph } from "./libs.ts";
import { Namer } from "./names.ts";
import {
  COLOURS,
  type GInput,
  type GNode,
  GROUP_COLOUR,
  LOOSE,
  MAX_DEPTH,
  MAX_TOPICS,
  type MapData,
  NOTE_LIMIT,
  type PlaceRec,
  type Prior,
  radiusFor,
  type TopicRec,
} from "./types.ts";

/** A seeded random, so the same vault lays out the same way each time. */
export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The input with nodes sorted by path and links once per pair, sorted, between known notes. */
export function normalise(input: GInput): { nodes: GNode[]; edges: [string, string][] } {
  const nodes = [...input.nodes].sort((a, b) => byPath(a.path, b.path));
  const known = new Set(nodes.map((n) => n.path));
  const seen = new Set<string>();
  const edges: [string, string][] = [];
  for (const [a, b] of input.edges) {
    if (a === b || !known.has(a) || !known.has(b)) continue;
    const e: [string, string] = a < b ? [a, b] : [b, a];
    const key = `${e[0]}\0${e[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(e);
  }
  edges.sort((x, y) => byPath(x[0], y[0]) || byPath(x[1], y[1]));
  return { nodes, edges };
}

/** Louvain on some notes, as groups: biggest first, then by first path; each group sorted. */
export function communities(paths: string[], edges: [string, string][], seed = 1): string[][] {
  const ordered = [...paths].sort(byPath);
  const g = newGraph();
  for (const p of ordered) g.addNode(p);
  for (const [a, b] of edges) if (a !== b && !g.hasEdge(a, b)) g.addEdge(a, b);
  const found: Record<string, number> =
    g.size > 0 ? louvain(g, { randomWalk: false, rng: seeded(seed) }) : {};
  const groups = new Map<number, string[]>();
  let lone = -1;
  for (const p of ordered) {
    const c = found[p] ?? lone--;
    const list = groups.get(c);
    if (list) list.push(p);
    else groups.set(c, [p]);
  }
  return [...groups.values()].sort(
    (a, b) => b.length - a.length || byPath(a[0] as string, b[0] as string),
  );
}

interface Disc {
  id: number;
  r: number;
  x: number;
  y: number;
}

/**
 * Put discs on the plane: pulled together by the links between them, then pushed apart until none
 * overlap. `fixed` discs keep their place and only the others move (a map tidied keeps its topics).
 */
export function placeDiscs(
  discs: Disc[],
  weights: Map<string, number>,
  fixed: Map<number, { x: number; y: number }>,
  seed: number,
): void {
  const k = discs.length;
  if (k === 0) return;
  if (k === 1) {
    const only = discs[0] as Disc;
    const f = fixed.get(only.id);
    only.x = f?.x ?? 0;
    only.y = f?.y ?? 0;
    return;
  }
  const rand = seeded(seed);
  const spread = Math.sqrt(discs.reduce((s, d) => s + d.r * d.r, 0)) * 1.6 + 1;
  const g = newGraph();
  for (const d of discs) g.addNode(String(d.id));
  for (const [key, w] of weights) {
    const [a, b] = key.split(",");
    if (a !== undefined && b !== undefined && g.hasNode(a) && g.hasNode(b) && !g.hasEdge(a, b))
      g.addEdge(a, b, { weight: 1 + Math.log(w) });
  }
  const unfixed = discs.filter((d) => !fixed.has(d.id));
  if (fixed.size === 0 || unfixed.length === discs.length) {
    for (const d of discs) {
      d.x = (rand() * 2 - 1) * spread;
      d.y = (rand() * 2 - 1) * spread;
      g.mergeNodeAttributes(String(d.id), { x: d.x, y: d.y });
    }
    forceAtlas2.assign(g, {
      iterations: 300,
      settings: { ...forceAtlas2.inferSettings(g), gravity: 1, scalingRatio: 6 },
    });
    let far = 1e-9;
    for (const d of discs) {
      d.x = g.getNodeAttribute(String(d.id), "x") as number;
      d.y = g.getNodeAttribute(String(d.id), "y") as number;
      far = Math.max(far, Math.hypot(d.x, d.y));
    }
    const s = spread / far;
    for (const d of discs) {
      d.x *= s;
      d.y *= s;
    }
  } else {
    // Kept topics stay; a new one starts beside the kept topics it is linked to.
    for (const d of discs) {
      const f = fixed.get(d.id);
      if (f) {
        d.x = f.x;
        d.y = f.y;
        continue;
      }
      let wx = 0;
      let wy = 0;
      let wt = 0;
      g.forEachNeighbor(String(d.id), (nb, a) => {
        const o = fixed.get(Number(nb));
        if (!o) return;
        const w = (a as { weight?: number }).weight ?? 1;
        wx += o.x * w;
        wy += o.y * w;
        wt += w;
      });
      const ang = rand() * Math.PI * 2;
      d.x = (wt > 0 ? wx / wt : 0) + Math.cos(ang) * d.r;
      d.y = (wt > 0 ? wy / wt : 0) + Math.sin(ang) * d.r;
    }
  }
  // Push apart.
  for (let it = 0; it < 400; it++) {
    let moved = false;
    for (let i = 0; i < k; i++) {
      const a = discs[i] as Disc;
      for (let j = i + 1; j < k; j++) {
        const b = discs[j] as Disc;
        const need = a.r + b.r + 2;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d >= need) continue;
        if (d < 1e-6) {
          const ang = (i * 2.399963 + j) % (Math.PI * 2);
          dx = Math.cos(ang);
          dy = Math.sin(ang);
          d = 1;
        }
        const push = (need - d) / d;
        const aFixed = fixed.has(a.id);
        const bFixed = fixed.has(b.id);
        if (aFixed && bFixed) continue;
        const share = aFixed || bFixed ? 1 : 0.5;
        if (!aFixed) {
          a.x -= dx * push * share;
          a.y -= dy * push * share;
        }
        if (!bFixed) {
          b.x += dx * push * share;
          b.y += dy * push * share;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/** Shrink or grow some discs, with their centres, so that together they fill `radius` about the origin. */
function fitInside(discs: Disc[], radius: number) {
  let reach = 1e-9;
  for (const d of discs) reach = Math.max(reach, Math.hypot(d.x, d.y) + d.r);
  const s = (radius * 0.92) / reach;
  for (const d of discs) {
    d.x *= s;
    d.y *= s;
    d.r *= s;
  }
}

/** Points on a sunflower spiral inside a circle, in the order given: the first at the middle. */
export function spiral(count: number, r: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const c = (r * 0.92) / Math.sqrt(Math.max(count, 1));
  for (let i = 0; i < count; i++) {
    const rad = c * Math.sqrt(i + 0.5);
    const ang = i * 2.399963229728653;
    out.push({ x: rad * Math.cos(ang), y: rad * Math.sin(ang) });
  }
  return out;
}

/** The structure of a map: topics at every level and which topic each note is in, before notes are placed. */
export interface Structure {
  topics: TopicRec[];
  /** The notes of each leaf topic, sorted by path. */
  members: Map<number, string[]>;
  leafOf: Map<string, number>;
  topOf: Map<string, number>;
  links: { a: number; b: number; w: number }[];
  nextId: number;
  nodes: Map<string, GNode>;
  edges: [string, string][];
}

interface Options {
  /** Where numbering of new topics starts, when there is no earlier map. */
  startId?: number;
}

/**
 * Find the topics and place them (not the notes inside them). Topics from the earlier map are kept
 * where the notes of a new topic mostly belonged to one: same id, name, colour and place.
 */
export function discover(input: GInput, prior?: Prior, options: Options = {}): Structure {
  const { nodes, edges } = normalise(input);
  const nodeMap = new Map(nodes.map((n) => [n.path, n]));
  const found = communities(
    nodes.map((n) => n.path),
    edges,
  );
  const real = found.filter((c) => c.length >= LOOSE);
  const kept = real.slice(0, MAX_TOPICS);
  let loose = [...found.filter((c) => c.length < LOOSE).flat(), ...real.slice(MAX_TOPICS).flat()];
  // Folders, as a weak hint, for the notes the links left loose only (folders.ts).
  const groupOf = new Map<string, number>();
  kept.forEach((c, i) => {
    for (const p of c) groupOf.set(p, i);
  });
  const adj = new Map<string, string[]>();
  for (const [a, b] of edges) {
    (adj.get(a) ?? adj.set(a, []).get(a))?.push(b);
    (adj.get(b) ?? adj.set(b, []).get(b))?.push(a);
  }
  const hints = folderHints(
    loose,
    nodes.map((n) => n.path),
    (p) => groupOf.get(p),
    adj,
  );
  for (const [p, i] of hints.join) kept[i]?.push(p);
  const taken = new Set(hints.join.keys());
  for (const g of hints.fresh) {
    if (kept.length >= MAX_TOPICS) break;
    kept.push(g);
    for (const p of g) taken.add(p);
  }
  for (const c of kept) c.sort(byPath);
  loose = loose.filter((p) => !taken.has(p));
  loose.sort(byPath);

  let nextId = Math.max(prior?.nextId ?? 0, options.startId ?? 1);
  const take = () => nextId++;
  const priorById = new Map((prior?.topics ?? []).map((t) => [t.id, t]));

  // Each new topic takes the id of the old top-level topic that shares most of its notes with it.
  const matched = new Map<number, number>(); // index in kept -> old id
  if (prior) {
    const pairs: { i: number; old: number; n: number }[] = [];
    kept.forEach((c, i) => {
      const counts = new Map<number, number>();
      for (const p of c) {
        const o = prior.topOf.get(p);
        if (o !== undefined && priorById.get(o)?.kind === "topic")
          counts.set(o, (counts.get(o) ?? 0) + 1);
      }
      for (const [old, n] of counts) pairs.push({ i, old, n });
    });
    pairs.sort((a, b) => b.n - a.n || a.i - b.i || a.old - b.old);
    const usedOld = new Set<number>();
    for (const p of pairs) {
      if (matched.has(p.i) || usedOld.has(p.old)) continue;
      matched.set(p.i, p.old);
      usedOld.add(p.old);
    }
  }

  const namer = new Namer(nodes);
  const topics: TopicRec[] = [];
  const members = new Map<number, string[]>();
  const colourUse = new Array<number>(COLOURS).fill(0);
  for (const old of matched.values()) {
    const c = priorById.get(old)?.colour ?? 0;
    if (c >= 0) colourUse[c % COLOURS] = (colourUse[c % COLOURS] ?? 0) + 1;
  }
  const pickColour = () => {
    let best = 0;
    for (let c = 1; c < COLOURS; c++)
      if ((colourUse[c] as number) < (colourUse[best] as number)) best = c;
    colourUse[best] = (colourUse[best] ?? 0) + 1;
    return best;
  };

  kept.forEach((c, i) => {
    const old = matched.has(i) ? priorById.get(matched.get(i) as number) : undefined;
    if (old) {
      topics.push({
        ...old,
        parent: null,
        notes: c.length,
        leaf: true,
        paged: false,
        r: radiusFor(c.length),
      });
    } else {
      const named = namer.name(c.map((p) => nodeMap.get(p) as GNode));
      topics.push({
        id: take(),
        parent: null,
        kind: "topic",
        name: named.name,
        nameSource: named.source,
        colour: pickColour(),
        x: 0,
        y: 0,
        r: radiusFor(c.length),
        notes: c.length,
        leaf: true,
        paged: false,
      });
    }
    members.set((topics[topics.length - 1] as TopicRec).id, c);
  });
  if (loose.length > 0) {
    const oldGroup = (prior?.topics ?? []).find((t) => t.kind === "group" && t.parent === null);
    const id = oldGroup?.id ?? take();
    topics.push({
      id,
      parent: null,
      kind: "group",
      name: "Loose notes",
      nameSource: "group",
      colour: GROUP_COLOUR,
      x: oldGroup?.x ?? 0,
      y: oldGroup?.y ?? 0,
      r: radiusFor(loose.length),
      notes: loose.length,
      leaf: true,
      paged: loose.length > NOTE_LIMIT,
    });
    members.set(id, loose);
  }

  const topOf = new Map<string, number>();
  for (const [id, list] of members) for (const p of list) topOf.set(p, id);

  // Links between topics.
  const weights = new Map<string, number>();
  for (const [a, b] of edges) {
    const ta = topOf.get(a) as number;
    const tb = topOf.get(b) as number;
    if (ta === tb) continue;
    const key = ta < tb ? `${ta},${tb}` : `${tb},${ta}`;
    weights.set(key, (weights.get(key) ?? 0) + 1);
  }

  // Place the topics: kept ones stay, new ones go beside their neighbours.
  const fixed = new Map<number, { x: number; y: number }>();
  if (prior) for (const t of topics) if (priorById.has(t.id)) fixed.set(t.id, { x: t.x, y: t.y });
  placeDiscs(topics, weights, fixed, 17);

  // Split topics of more than NOTE_LIMIT notes, level by level.
  const leafOf = new Map<string, number>(topOf);
  const split = (topic: TopicRec, list: string[], depth: number) => {
    if (list.length <= NOTE_LIMIT) return;
    if (topic.kind === "group" || depth > MAX_DEPTH) {
      topic.paged = true;
      return;
    }
    const inside = new Set(list);
    const within = edges.filter(([a, b]) => inside.has(a) && inside.has(b));
    const parts = communities(list, within, 5 + depth);
    const big = parts.filter((c) => c.length >= LOOSE).slice(0, MAX_TOPICS);
    const small = [
      ...parts.filter((c) => c.length < LOOSE).flat(),
      ...parts
        .filter((c) => c.length >= LOOSE)
        .slice(MAX_TOPICS)
        .flat(),
    ].sort(byPath);
    const sizes = [...big.map((c) => c.length), small.length];
    const largest = Math.max(...sizes);
    if (sizes.filter((s) => s > 0).length < 2 || largest > list.length * 0.9) {
      topic.paged = true;
      return;
    }
    topic.leaf = false;
    members.delete(topic.id);
    const kids: TopicRec[] = [];
    const add = (c: string[], group: boolean) => {
      const named = group ? undefined : namer.name(c.map((p) => nodeMap.get(p) as GNode));
      const kid: TopicRec = {
        id: take(),
        parent: topic.id,
        kind: group ? "group" : "topic",
        name: group ? "Loose notes" : (named?.name as string),
        nameSource: group ? "group" : (named?.source ?? "words"),
        colour: group ? GROUP_COLOUR : topic.colour,
        x: 0,
        y: 0,
        r: radiusFor(c.length),
        notes: c.length,
        leaf: true,
        paged: false,
      };
      kids.push(kid);
      members.set(kid.id, c);
      for (const p of c) leafOf.set(p, kid.id);
    };
    for (const c of big) add(c, false);
    if (small.length > 0) add(small, true);
    // Links between the sub-topics decide where they sit inside the topic.
    const w = new Map<string, number>();
    for (const [a, b] of within) {
      const ka = leafOf.get(a) as number;
      const kb = leafOf.get(b) as number;
      if (ka === kb) continue;
      const key = ka < kb ? `${ka},${kb}` : `${kb},${ka}`;
      w.set(key, (w.get(key) ?? 0) + 1);
    }
    placeDiscs(kids, w, new Map(), 29 + topic.id);
    fitInside(kids, topic.r);
    for (const k of kids) {
      k.x += topic.x;
      k.y += topic.y;
      topics.push(k);
      split(k, members.get(k.id) as string[], depth + 1);
    }
  };
  for (const t of [...topics]) if (t.parent === null) split(t, members.get(t.id) as string[], 1);

  // After splitting, ids of sub-topics are not "top": topOf stays the top-level topic.
  const links = [...weights]
    .map(([key, w]) => {
      const [a, b] = key.split(",").map(Number) as [number, number];
      return { a, b, w };
    })
    .sort((x, y) => x.a - y.a || x.b - y.b);
  return {
    topics,
    members,
    leafOf,
    topOf,
    links,
    nextId,
    nodes: nodeMap,
    edges,
  };
}

/** Where the notes of one leaf topic sit, in the map's own coordinates. */
export function layoutLeaf(
  s: Structure,
  leaf: TopicRec,
  within: [string, string][],
): Map<string, { x: number; y: number }> {
  const list = s.members.get(leaf.id) ?? [];
  const out = new Map<string, { x: number; y: number }>();
  if (list.length === 0) return out;
  if (leaf.kind === "group" || leaf.paged) {
    const ordered =
      leaf.kind === "group" && !leaf.paged
        ? list
        : [...list].sort(
            (a, b) =>
              (s.nodes.get(b)?.backlinks ?? 0) - (s.nodes.get(a)?.backlinks ?? 0) || byPath(a, b),
          );
    const pts = spiral(ordered.length, leaf.r);
    ordered.forEach((p, i) => {
      const pt = pts[i] as { x: number; y: number };
      out.set(p, { x: leaf.x + pt.x, y: leaf.y + pt.y });
    });
    return out;
  }
  if (list.length === 1) {
    out.set(list[0] as string, { x: leaf.x, y: leaf.y });
    return out;
  }
  const g = newGraph();
  const rand = seeded(1000 + leaf.id);
  for (const p of list) g.addNode(p, { x: rand() * 100, y: rand() * 100 });
  for (const [a, b] of within) if (!g.hasEdge(a, b)) g.addEdge(a, b);
  // Fewer rounds for bigger topics: the cost of a layout must follow the size of the vault, not grow past it.
  const iterations = g.order <= 50 ? 200 : g.order <= 200 ? 60 : g.order <= 1000 ? 40 : 25;
  forceAtlas2.assign(g, {
    iterations,
    settings: {
      ...forceAtlas2.inferSettings(g),
      barnesHutOptimize: g.order > 120,
      gravity: 1,
      scalingRatio: 8,
    },
  });
  let cx = 0;
  let cy = 0;
  g.forEachNode((_n, a) => {
    cx += a.x as number;
    cy += a.y as number;
  });
  cx /= g.order;
  cy /= g.order;
  let far = 1e-9;
  g.forEachNode((_n, a) => {
    far = Math.max(far, Math.hypot((a.x as number) - cx, (a.y as number) - cy));
  });
  const scale = (leaf.r * 0.92) / far;
  for (const p of list) {
    const a = g.getNodeAttributes(p);
    out.set(p, {
      x: leaf.x + ((a.x as number) - cx) * scale,
      y: leaf.y + ((a.y as number) - cy) * scale,
    });
  }
  return out;
}

/** The links inside each leaf topic, in one pass. */
export function leafEdges(s: Structure): Map<number, [string, string][]> {
  const out = new Map<number, [string, string][]>();
  for (const e of s.edges) {
    const la = s.leafOf.get(e[0]);
    if (la === undefined || la !== s.leafOf.get(e[1])) continue;
    const list = out.get(la);
    if (list) list.push(e);
    else out.set(la, [e]);
  }
  return out;
}

/** The whole map: topics found, placed, and every note placed inside its topic. */
export function computeMap(input: GInput, prior?: Prior): MapData & { moved: number } {
  const s = discover(input, prior);
  const within = leafEdges(s);
  const place = new Map<string, PlaceRec>();
  for (const topic of s.topics) {
    if (!topic.leaf) continue;
    const spots = layoutLeaf(s, topic, within.get(topic.id) ?? []);
    for (const [path, at] of spots)
      place.set(path, {
        topic: topic.id,
        top: s.topOf.get(path) as number,
        x: at.x,
        y: at.y,
        backlinks: s.nodes.get(path)?.backlinks ?? 0,
      });
  }
  let moved = 0;
  if (prior)
    for (const [p, t] of s.topOf) if (prior.topOf.has(p) && prior.topOf.get(p) !== t) moved++;
  return { topics: s.topics, place, links: s.links, nextId: s.nextId, moved };
}
