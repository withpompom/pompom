// Inline maths by Reading's rule, on its own so the link edges (linkEdges.ts) can read it without
// the typesetter.

/**
 * Inline maths by Reading's rule (micromark-obsidian.ts): the opening $ is not followed by a space,
 * the closing one not preceded by one nor followed by a digit, so a price such as "$15 and $30"
 * stays words (12 October 2026).
 */
export const INLINE_MATHS = /(?<![\\$])\$(?![\s$])((?:\\.|[^$\\\n])*?[^\s\\])\$(?![\d$])/g;

/**
 * Where maths is written in a block's text, `$...$` by Reading's rule and `$$...$$` (one still
 * open runs to the block's end), as document ranges from `from`. LaTeX's backslashes there are
 * Markdown escapes to the parser (`\{`, `\\`, `\,`, `\_`), but the writer's, never hidden.
 */
export function mathsRanges(text: string, from: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(/(?<!\\)\$\$[\s\S]*?(?:\$\$|(?![\s\S]))/g))
    out.push([from + (m.index ?? 0), from + (m.index ?? 0) + m[0].length]);
  for (const m of text.matchAll(INLINE_MATHS))
    out.push([from + (m.index ?? 0), from + (m.index ?? 0) + m[0].length]);
  return out;
}
