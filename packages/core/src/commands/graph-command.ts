import { z } from "zod";
import { defineCommand } from "./registry.ts";

export const graph = defineCommand({
  name: "graph",
  summary: "The vault's notes and the links between them",
  input: z.object({}),
  output: z.object({
    nodes: z.array(
      z.object({ path: z.string(), title: z.string(), folder: z.string(), backlinks: z.number() }),
    ),
    edges: z.array(z.object({ from: z.string(), to: z.string() })),
  }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    const idx = ctx.index();
    // Explicit links between notes only, once per pair; links to attachments and to itself are left out.
    const edges = idx.db
      .prepare(
        "select distinct n.path src, l.dest dst from links l join notes n on n.id = l.src join notes d on d.path = l.dest where l.status = 'ok' and l.dest != n.path order by n.path, l.dest",
      )
      .all() as { src: string; dst: string }[];
    const inbound = new Map<string, Set<string>>();
    for (const e of edges) inbound.set(e.dst, (inbound.get(e.dst) ?? new Set()).add(e.src));
    const nodes = (
      idx.db.prepare("select path, title, icon, folder from notes order by path").all() as {
        path: string;
        title: string;
        icon: string | null;
        folder: string;
      }[]
    ).map((n) => ({
      ...n,
      backlinks: inbound.get(n.path)?.size ?? 0,
    }));
    return { nodes, edges: edges.map((e) => ({ from: e.src, to: e.dst })) };
  },
  scoped({ scope }) {
    return scope.graph();
  },
  format: (o) => {
    const top = [...o.nodes]
      .sort((a, b) => b.backlinks - a.backlinks || a.path.localeCompare(b.path))
      .slice(0, 10);
    return [
      `${o.nodes.length} notes, ${o.edges.length} links between them.`,
      "Most linked:",
      ...top.map((n) => `  ${n.backlinks}  ${n.title}`),
    ].join("\n");
  },
});
