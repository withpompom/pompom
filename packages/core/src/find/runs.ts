// The words a block shows, run by run (docs/find-replace-plan.md, 4.2): what the render map carries
// for the find bar and copying, and what core finds and replaces in. Pure, with no Node or browser
// dependency, so the page's check can use it too.

import type { Nodes } from "mdast";
import { SKIP, visit } from "unist-util-visit";
import type { WikiLink } from "../markdown/remark-obsidian.ts";
import { piecesOf, type ShownRun } from "./spans.ts";

/**
 * A block's words, run by run, with where each run starts in the source (the parser's copy) and,
 * where the words do not sit there one character for one, their pieces (find/spans.ts). A run on a
 * new line, or in a table's next cell, starts a segment of its own: finding never crosses one. A
 * tag's words and a note's name in a link are found but never replaced (`left`); a link's own words
 * (`[[Note|words]]`) are words like any other.
 */
export function textRuns(block: Nodes, parsed: string): ShownRun[] {
  const runs: ShownRun[] = [];
  let line = -1;
  let cell = false;
  const push = (
    at: number,
    text: string,
    end: number,
    startLine: number,
    code = false,
    left?: ShownRun["left"],
  ) => {
    const pieces = piecesOf(parsed, at, end, text, code);
    const seg = cell || (line >= 0 && startLine !== line);
    runs.push({
      at,
      text,
      ...(pieces ? { pieces } : {}),
      ...(seg ? { seg } : {}),
      ...(left ? { left } : {}),
    });
    cell = false;
  };
  visit(block, (t) => {
    if (t.type === "tableCell") cell = runs.length > 0;
    const at = t.position?.start.offset;
    const end = t.position?.end.offset ?? at;
    const startLine = t.position?.start.line ?? -1;
    if (at === undefined || end === undefined) return;
    if (t.type === "text") push(at, t.value, end, startLine);
    else if (t.type === "tag") push(at, `#${t.value}`, end, startLine, false, "tag");
    else if (t.type === ("taskTime" as never))
      push(at, (t as { value: string }).value, end, startLine);
    // Code in a line: its words, a line end in it shown as a space.
    else if (t.type === "inlineCode") {
      // After its opening ticks, however many.
      let ticks = 0;
      while (parsed[at + ticks] === "`") ticks++;
      push(at + ticks, t.value.replace(/\r?\n/g, " "), end, startLine, true);
    } else if (t.type === "wikiLink") {
      // As the page draws it: its own words, else the heading's or the note's name. An embedded
      // note's words belong to that note, and are never this note's.
      const w = t as WikiLink;
      if (w.embed || parsed.slice(at, at + 2) !== "[[") return;
      const inner = at + 2;
      const close = end - 2;
      if (w.display) {
        const bar = parsed.indexOf("|", inner);
        if (bar < 0 || bar >= close) return;
        push(bar + 1, w.display, close, startLine);
      } else if (w.anchor && !w.target) push(inner + 1, w.anchor, close, startLine, false, "name");
      else push(inner, w.target, close, startLine, false, "name");
    } else return;
    line = t.position?.end.line ?? line;
  });
  return runs;
}

/** A code block's fence, in a quote or a list item too (as the find bar has it). */
const FENCE = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:```|~~~)/;

/**
 * The words a note's block shows, for finding and checking: its paragraphs, headings and tables,
 * and its code as written, a line at a time inside the fences, after a quote's marks (as the find
 * bar takes code from the editor). Each paragraph, heading, table and code line starts a segment.
 */
export function shownRuns(block: Nodes, parsed: string): ShownRun[] {
  const runs: ShownRun[] = [];
  visit(block, (n) => {
    if (n.type === "paragraph" || n.type === "heading" || n.type === "table") {
      textRuns(n, parsed).forEach((r, i) => {
        runs.push(i === 0 ? { ...r, seg: true } : r);
      });
      return SKIP;
    }
    if (n.type === "code") {
      const from = n.position?.start.offset;
      const to = n.position?.end.offset;
      if (from === undefined || to === undefined) return SKIP;
      const lines: { at: number; text: string }[] = [];
      let p = from;
      while (p <= to) {
        let e = parsed.indexOf("\n", p);
        if (e < 0 || e > to) e = to;
        lines.push({ at: p, text: parsed.slice(p, e) });
        if (e >= to) break;
        p = e + 1;
      }
      const fenced = FENCE.test(lines[0]?.text ?? "");
      for (let i = fenced ? 1 : 0; i < lines.length; i++) {
        const l = lines[i] as { at: number; text: string };
        if (fenced && i === lines.length - 1 && i > 0 && FENCE.test(l.text)) break;
        const marks = /^(?:[ \t]*>[ \t]?)*/.exec(l.text)?.[0].length ?? 0;
        if (l.text.length > marks)
          runs.push({ at: l.at + marks, text: l.text.slice(marks), seg: true, code: true });
      }
      return SKIP;
    }
    return undefined;
  });
  return runs;
}
