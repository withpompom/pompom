// What the map is worked out from: every note for Pompom's own screens, or only what a scope may
// see for any other route (the Private rule: topics, counts and names come from the scoped graph).
import type { Scope } from "../privacy/scope.ts";
import type { SearchIndex } from "../search/store.ts";
import type { GInput, GNode } from "./types.ts";

const parse = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/**
 * Whether a link is a filing edge: an embed of a block of a daily note (`![[Daily/2026-10-10#^id]]`).
 * Two notes joined by a filing edge and nothing else are joined by a filing edge; any ordinary link
 * between them makes theirs an ordinary one.
 */
/** The same test for one link read in code, as FILING_SQL makes it in SQL. */
export const isFiling = (embed: boolean, anchor: string | undefined, dest: string) =>
  embed && (anchor ?? "").startsWith("^") && /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(dest);

export const FILING_SQL =
  "case when l.embed = 1 and l.anchor like '^%' and l.dest glob 'Daily/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md' then 1 else 0 end";

/** Every note and link, with the paths of notes that are private or not known to be public. */
export function ownerInput(index: SearchIndex): { input: GInput; hidden: Set<string> } {
  const db = index.db;
  // A filing edge (a note embedding a passage of a daily note, docs/night-filing-plan.md §6) is
  // drawn quietly and left out of what forms topics: only a note's ordinary links count here.
  const edges = db
    .prepare(
      `select n.path src, l.dest dst from links l join notes n on n.id = l.src join notes d on d.path = l.dest
       where l.status = 'ok' and l.dest != n.path
       group by n.path, l.dest having min(${FILING_SQL}) = 0 order by n.path, l.dest`,
    )
    .all() as { src: string; dst: string }[];
  const inbound = new Map<string, number>();
  for (const e of edges) inbound.set(e.dst, (inbound.get(e.dst) ?? 0) + 1);
  const rows = db
    .prepare(
      `select path, title, icon, folder, note_id nid, tags, headings,
         (private != 0 or path in (select path from failed union select path from held)) hidden
       from notes order by path`,
    )
    .all() as {
    path: string;
    title: string;
    icon: string | null;
    folder: string;
    nid: string | null;
    tags: string;
    headings: string;
    hidden: number;
  }[];
  const hidden = new Set<string>();
  const nodes: GNode[] = rows.map((r) => {
    if (r.hidden) hidden.add(r.path);
    return {
      path: r.path,
      title: r.title,
      icon: r.icon,
      folder: r.folder,
      backlinks: inbound.get(r.path) ?? 0,
      tags: parse<unknown[]>(r.tags, []).filter((t): t is string => typeof t === "string"),
      heads: parse<[number, string][]>(r.headings, []).map((h) => h[1]),
      nid: r.nid,
    };
  });
  return { input: { nodes, edges: edges.map((e) => [e.src, e.dst] as [string, string]) }, hidden };
}

/** The notes and links a scope may see, and nothing of the rest. */
export function scopedInput(scope: Scope, o: { filing?: boolean } = {}): GInput {
  const g = scope.graph(o);
  const meta = scope.graphMeta();
  return {
    nodes: g.nodes.map((n) => ({
      path: n.path,
      title: n.title,
      folder: n.folder,
      backlinks: n.backlinks,
      tags: meta.get(n.path)?.tags ?? [],
      heads: meta.get(n.path)?.heads ?? [],
    })),
    edges: g.edges.map((e) => [e.from, e.to] as [string, string]),
  };
}
