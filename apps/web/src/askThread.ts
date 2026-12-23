// Ask's follow-ups in the bar (docs/ask-followups-plan.md, section 4.6): the plain parts of a
// thread's page, kept apart from the screen so they can be tested on their own.

import type { CitedCell } from "./citedRow.ts";

/**
 * A piece of an answer (core's `Segment`): words, perhaps with no source cited in their sentence
 * (docs/ask-signature-plan.md, part B) or saying what your notes do not hold, or a citation with the passage's own words it quoted (and, from a table's row, the cells they are in).
 */
export type Segment =
  | { text: string; noSource?: true; gap?: true }
  | { cite: number; words?: string; cells?: CitedCell[] };

/**
 * An answer's paragraphs, each the segments in it: text split at blank lines, a citation kept with
 * the words before it. Leading and trailing blank text is dropped, and empty paragraphs with it.
 */
export function paragraphsOf(segments: Segment[]): Segment[][] {
  const out: Segment[][] = [[]];
  /** A citation just went back to the paragraph before: its closing marks go with it. */
  let movedBack = false;
  for (const s of segments) {
    if (!("text" in s)) {
      // A citation that would start a paragraph belongs to the words before the break.
      const here = out[out.length - 1] as Segment[];
      const before = out[out.length - 2];
      movedBack = here.length === 0 && !!before?.length;
      if (movedBack) (before as Segment[]).push(s);
      else here.push(s);
      continue;
    }
    let text = s.text;
    if (movedBack) {
      // "... in June\n\n[4]." : the full stop closes the sentence the citation went back to, so it
      // goes back too, never left as a paragraph of its own (seen 7 December 2026).
      // A space before them ("[4] .") goes too. A Latin mark closes the sentence only with a space
      // or the paragraph's end after it: "[4].5 percent" is a decimal and "[4] ./configure" a
      // path, so they stay. Chinese marks need no space after them: of "[4]。./configure" the 。
      // goes and the path stays whole (Codex, 7 December 2026).
      const m = /^[ \t]*([.,;:!?)\]。，；：！？）」』]+)/.exec(text);
      const marks = m?.[1] ?? "";
      const lead = m ? m[0].length - marks.length : 0;
      for (let k = marks.length; k > 0; k--) {
        const next = k < marks.length ? (marks[k] as string) : text.charAt(lead + marks.length);
        const closes =
          !/[.,;:!?)\]]/.test(marks[k - 1] as string) || next === "" || /\s/.test(next);
        if (!closes) continue;
        (out[out.length - 2] as Segment[]).push({ text: marks.slice(0, k) });
        text = text.slice(lead + k);
        break;
      }
      movedBack = false;
    }
    const parts = text.split(/\n[ \t]*\n\s*/);
    parts.forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part !== "")
        (out[out.length - 1] as Segment[]).push({
          text: part,
          ...(s.noSource ? { noSource: true as const } : {}),
          ...(s.gap ? { gap: true as const } : {}),
        });
    });
  }
  return out
    .map((p) => {
      const first = p[0];
      if (first && "text" in first) p[0] = { ...first, text: first.text.replace(/^\s+/, "") };
      const last = p[p.length - 1];
      if (last && "text" in last)
        p[p.length - 1] = { ...last, text: last.text.replace(/\s+$/, "") };
      return p.filter((x) => !("text" in x) || x.text !== "");
    })
    .filter((p) => p.length > 0);
}

/** Whether a paragraph cites none of your notes: with the switch on, it is the model's own. */
export const citesNothing = (p: Segment[]) => !p.some((s) => "cite" in s);

/**
 * The number each cited source is shown by: its place among the sources cited, 1, 2, 3 in the
 * order they were sent, so an answer citing only the fourth note sent says [1], not [4] (Ask
 * finding (c), 7 December 2026). The cite keeps its sent number for follow-ups and lookups; a cite
 * with no source keeps its own. The same rule as shownNumbers in packages/core/src/models/ask.ts.
 */
export function shownNumbers(sources: readonly { n: number }[]): (n: number) => number {
  const order = [...new Set(sources.map((s) => s.n))].sort((a, b) => a - b);
  const shown = new Map(order.map((n, i) => [n, i + 1]));
  return (n) => shown.get(n) ?? n;
}
