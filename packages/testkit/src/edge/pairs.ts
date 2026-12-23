// All pairs, not every product (docs/test-patterns-plan.md, 8.4): a small greedy generator in the
// IPOG style, deterministic, so the same parameters always give the same cases. The quick tier pairs
// classes; each case then takes a class's value by a stable hash of the case and the edge id, never
// by position, so adding an entry changes no other case's choice.
import { type AnyEdge, classesOf, type Dimension, edgesOf } from "./catalogue.ts";

export interface Param {
  name: string;
  values: readonly string[];
}

/** One case: a value for each parameter, by name. */
export type Case = Record<string, string>;

/** Every pair of values from two parameters appears in at least one case. */
export function allPairs(params: readonly Param[]): Case[] {
  for (const p of params)
    if (p.values.length === 0) throw new Error(`pairs: ${p.name} has no values`);
  if (new Set(params.map((p) => p.name)).size !== params.length)
    throw new Error("pairs: names repeat");
  // Largest first gives fewer cases; the sort is stable, so ties keep the order given.
  const ps = [...params].sort((a, b) => b.values.length - a.values.length);
  const n = ps.length;
  if (n === 0) return [{}];
  const vals = (i: number) => (ps[i] as Param).values;
  let rows: (string | undefined)[][] = vals(0).map((v) => [v]);
  if (n > 1) rows = vals(0).flatMap((a) => vals(1).map((b) => [a, b]));
  for (let k = 2; k < n; k++) {
    const key = (i: number, vi: string, vk: string) => `${i}\u0000${vi}\u0000${vk}`;
    const open = new Set<string>();
    for (let i = 0; i < k; i++)
      for (const vi of vals(i)) for (const vk of vals(k)) open.add(key(i, vi, vk));
    // Horizontal: give each row the value of k that covers the most open pairs.
    for (const row of rows) {
      let best = vals(k)[0] as string;
      let most = -1;
      for (const vk of vals(k)) {
        let c = 0;
        for (let i = 0; i < k; i++)
          if (row[i] !== undefined && open.has(key(i, row[i] as string, vk))) c++;
        if (c > most) [best, most] = [vk, c];
      }
      row[k] = best;
      for (let i = 0; i < k; i++)
        if (row[i] !== undefined) open.delete(key(i, row[i] as string, best));
    }
    // Vertical: each pair still open goes in a row with a free slot, or a new row.
    for (let i = 0; i < k; i++)
      for (const vi of vals(i))
        for (const vk of vals(k)) {
          if (!open.has(key(i, vi, vk))) continue;
          const free = rows.find((r) => r[k] === vk && r[i] === undefined);
          if (free) free[i] = vi;
          else {
            const row: (string | undefined)[] = new Array(k + 1).fill(undefined);
            row[i] = vi;
            row[k] = vk;
            rows.push(row);
          }
          open.delete(key(i, vi, vk));
        }
  }
  const out = new Map<string, Case>();
  for (const row of rows) {
    const c: Case = {};
    ps.forEach((p, i) => {
      c[p.name] = row[i] ?? (p.values[0] as string);
    });
    out.set(caseKey(c), c);
  }
  return [...out.values()];
}

/** A case's key: its values by name, sorted, so it does not depend on order or position. */
export function caseKey(c: Case): string {
  return Object.keys(c)
    .sort()
    .map((k) => `${k}=${c[k]}`)
    .join(";");
}

/** A stable 53-bit hash of a string (cyrb53). */
export function stableHash(s: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The entry a case takes: the highest hash of case and id, so a new entry moves only the cases it wins. */
export function choose<T extends { id: string }>(key: string, entries: readonly T[]): T {
  let best: T | undefined;
  let top = -1;
  for (const e of entries) {
    const h = stableHash(`${key}\u0000${e.id}`);
    if (h > top || (h === top && best !== undefined && e.id < best.id)) [best, top] = [e, h];
  }
  if (!best) throw new Error("pairs: nothing to choose from");
  return best;
}

export interface EdgeCase {
  key: string;
  /** The class (or, for an extra parameter, the value) each parameter took. */
  classes: Case;
  /** The catalogue entry each dimension took. */
  edges: Partial<Record<Dimension, AnyEdge>>;
}

/**
 * The quick tier's cases: all pairs of the classes of the dimensions a feature reads, and of any
 * extra parameters (the operation is one), each dimension's entry chosen by `choose`.
 */
export function edgeCases(dims: readonly Dimension[], extra: readonly Param[] = []): EdgeCase[] {
  const params = [...dims.map((d) => ({ name: d, values: classesOf(d) })), ...extra];
  return allPairs(params).map((classes) => {
    const key = caseKey(classes);
    const edges: Partial<Record<Dimension, AnyEdge>> = {};
    for (const d of dims)
      edges[d] = choose(key, edgesOf(d).filter((e) => e.class === classes[d]) as AnyEdge[]);
    return { key, classes, edges };
  });
}
