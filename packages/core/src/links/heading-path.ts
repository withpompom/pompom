/**
 * What a link can hold of a heading's words: as Obsidian writes a heading link, its `|`, `#`, `[`,
 * `]` and `^` are left out (they would end or break the link), repeated spaces made one. The menu
 * after `[[Note#` writes this (docs/completion-plan.md, 15.4).
 */
export const linkHeading = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[|#[\]^]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Heading text as links compare it: as Obsidian does, case and repeated spaces do not matter, and
 * the characters a link cannot hold are left out on both sides, so "Results | Discussion" is found
 * by `[[Note#Results Discussion]]`. Headings that become the same go to the first. The page's own
 * copy is `apps/web/src/anchors.ts`.
 */
export const headingKey = (s: string) => linkHeading(s).toLowerCase();

/**
 * Which heading a link anchor such as `Section#Sub` names: the first heading whose text is the last
 * part and whose parent headings include the earlier parts, in order. Returns its index, or -1.
 */
export function findHeading(headings: { level: number; text: string }[], anchor: string): number {
  const parts = anchor.split("#").map(headingKey).filter(Boolean);
  const want = parts[parts.length - 1];
  if (!want) return -1;
  return headings.findIndex((h, i) => {
    if (headingKey(h.text) !== want) return false;
    const ancestors: string[] = [];
    let level = h.level;
    for (let j = i - 1; j >= 0; j--) {
      const a = headings[j] as { level: number; text: string };
      if (a.level < level) {
        ancestors.unshift(headingKey(a.text));
        level = a.level;
      }
    }
    let k = 0;
    for (const a of ancestors) if (k < parts.length - 1 && a === parts[k]) k++;
    return k === parts.length - 1;
  });
}
