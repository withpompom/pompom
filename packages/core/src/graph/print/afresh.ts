// A map laid out afresh from the notes a route may see: its topics, and every note's place inside
// its leaf topic (graph print plan, section 5). Run in the print worker.
import { discover, layoutLeaf, leafEdges } from "../compute.ts";
import type { GInput } from "../types.ts";

export function layoutAfresh(input: GInput) {
  const structure = discover(input);
  const within = leafEdges(structure);
  const places = new Map<string, { x: number; y: number }>();
  for (const t of structure.topics)
    if (t.leaf)
      for (const [p, at] of layoutLeaf(structure, t, within.get(t.id) ?? [])) places.set(p, at);
  return { structure, places };
}
