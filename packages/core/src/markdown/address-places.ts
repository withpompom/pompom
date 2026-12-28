// Where a plain web address stands when the parser gives it no place: in brackets that are no link,
// as in `[https://example.com]`, micromark leaves the address as words and a later step of remark's
// makes it a link, with no position (19 December 2026). No Node or browser dependency, as tree.ts.
import type { Link, Nodes, Root } from "mdast";

export interface Place {
  from: number;
  to: number;
}

/**
 * The place in `text` of each such link of its tree. The links of one block are found in order,
 * between the nodes around them that have places; a callout's title and first words have none
 * either, so theirs are found in the quote. One written otherwise than it reads (`&amp;` in it) has
 * none, nor have those after it there. Each stretch of the text is searched once: a connected app
 * may send a long note of nothing else.
 */
export function addressPlaces(tree: Root, text: string): Map<Link, Place> {
  const out = new Map<Link, Place>();
  /** Looks through a node's children, all of them between two places; gives back how far it came. */
  const within = (children: readonly Nodes[], from: number, to: number): number => {
    // For each child, where the next one with a place begins.
    const ends: number[] = new Array(children.length);
    let next = to;
    for (let i = children.length - 1; i >= 0; i--) {
      ends[i] = next;
      next = children[i]?.position?.start.offset ?? next;
    }
    let at = from;
    let lost = false;
    // The words since `at`: an address among them that is no link is passed by.
    let words = "";
    for (const [i, node] of children.entries()) {
      const start = node.position?.start.offset;
      if (start !== undefined) {
        at = start;
        lost = false;
        words = "";
      }
      const end = ends[i] as number;
      if (node.type === "text") {
        words += node.value;
        continue;
      }
      if (node.position) {
        const last = node.position.end.offset ?? end;
        if ("children" in node) within(node.children as Nodes[], at, last);
        at = last;
        continue;
      }
      const shown = node.type === "link" ? node.children[0] : undefined;
      if (node.type !== "link" || shown?.type !== "text") {
        if ("children" in node) at = within(node.children as Nodes[], at, end);
        continue;
      }
      if (lost) continue;
      const part = text.slice(at, end);
      let found = part.indexOf(shown.value);
      for (let skip = words.split(shown.value).length - 1; skip > 0 && found >= 0; skip--)
        found = part.indexOf(shown.value, found + shown.value.length);
      words = "";
      if (found < 0) {
        lost = true;
        continue;
      }
      const place = { from: at + found, to: at + found + shown.value.length };
      out.set(node, place);
      at = place.to;
    }
    return at;
  };
  within(tree.children, 0, text.length);
  return out;
}
