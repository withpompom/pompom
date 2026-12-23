/**
 * What a link holds of a heading's words: `|`, `#`, `[`, `]` and `^` left out, repeated spaces
 * made one. The same rule as core's `linkHeading` (links/heading-path.ts).
 */
export const linkHeading = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[|#[\]^]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Heading text as links compare it: case does not matter either. As core's `headingKey`. */
const key = (s: string) => linkHeading(s).toLowerCase();

/**
 * Which heading a heading path (`Section#Sub`) names: the first whose words are the last part and
 * whose parent headings include the earlier parts, in order. Its index, or -1. The same rule as
 * core's `findHeading`, which decides whether such a link resolves.
 */
export function headingPathIndex(headings: { level: number; text: string }[], anchor: string) {
  const parts = anchor.split("#").map(key).filter(Boolean);
  const want = parts[parts.length - 1];
  if (!want) return -1;
  return headings.findIndex((h, i) => {
    if (key(h.text) !== want) return false;
    const ancestors: string[] = [];
    let lv = h.level;
    for (let j = i - 1; j >= 0; j--) {
      const a = headings[j] as { level: number; text: string };
      if (a.level < lv) {
        ancestors.unshift(key(a.text));
        lv = a.level;
      }
    }
    let k = 0;
    for (const a of ancestors) if (k < parts.length - 1 && a === parts[k]) k++;
    return k === parts.length - 1;
  });
}

/**
 * The element a link's anchor names on a rendered note: a block (`^id`) or a heading path
 * (`Section#Sub`), where earlier parts must be among the heading's parents, in order.
 */
export function findAnchor(body: HTMLElement, anchor: string): HTMLElement | null {
  if (anchor.startsWith("^"))
    return body.querySelector<HTMLElement>(`#${CSS.escape(`b-${anchor.slice(1)}`)}`);
  if (anchor.startsWith("h-") || anchor.startsWith("b-")) {
    const byId = body.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`);
    if (byId) return byId;
  }
  const headings = [...body.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].filter(
    (h) => !h.closest(".embed"),
  );
  const i = headingPathIndex(
    headings.map((h) => ({ level: Number(h.tagName.slice(1)), text: h.textContent ?? "" })),
    anchor,
  );
  return headings[i] ?? null;
}

/**
 * The same in a note's render map, for the editor: the block a link's anchor names, by the ids and
 * heading words the map carries, so the editor lands where Reading lands.
 */
export function findAnchorBlock<
  B extends {
    kind: string;
    depth?: number;
    id?: string;
    text?: string;
    headings?: { depth: number; text: string; id?: string }[];
  },
>(blocks: readonly B[], anchor: string): B | undefined {
  if (anchor.startsWith("^")) return blocks.find((b) => b.id === `b-${anchor.slice(1)}`);
  // Headings written in markdown or in HTML, in the note's order, as Reading's page has both;
  // one in HTML lands on its block.
  const headings: { block: B; level: number; text: string; id?: string }[] = [];
  for (const b of blocks)
    if (b.kind === "heading")
      headings.push({
        block: b,
        level: b.depth ?? 1,
        text: b.text ?? "",
        ...(b.id ? { id: b.id } : {}),
      });
    else for (const h of b.headings ?? []) headings.push({ block: b, level: h.depth, ...h });
  if (anchor.startsWith("h-") || anchor.startsWith("b-")) {
    const byId =
      blocks.find((b) => b.id === anchor) ?? headings.find((h) => h.id === anchor)?.block;
    if (byId) return byId;
  }
  return headings[headingPathIndex(headings, anchor)]?.block;
}
