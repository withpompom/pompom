// Pasting copied list lines (docs/list-writing-plan.md, section 13; Desk's review of lists, 19
// December 2026, A3). Lines copied from deep in a list carry the indent they had there: pasted on an
// empty line they became code, and on an empty item a second marker on the same line. With the
// list-writing piece on, whole list lines pasted where a line or an item is still empty take the
// level of that place, and keep their levels among themselves. Anything else, and anywhere else, is
// pasted as it was copied; so is everything in code, a table, the properties and a quote.
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { listWriting } from "./listMarks.ts";

/** A list line: its indent, its marker with the space after it, and a task's box. */
const ITEM = /^([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)(\[[ xX]\][ \t]+)?/;
/** A line that is an item with no words yet, box or not. */
const EMPTY_ITEM = /^([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)(\[[ xX]\][ \t]*)?$/;

/** A divider, which a list's marker can begin: `* * *`. */
const DIVIDER = /^[ \t]*([-*])(?:[ \t]*\1){2,}[ \t]*$/;
/** What kind of list a marker makes: `-`, `.` or `)`; every bullet counts as one kind. */
const kindOf = (marker: string) => /[.)]/.exec(marker)?.[0] ?? "-";

/** The column a run of white space ends at, tabs to the next multiple of four, from `col`. */
function columns(space: string, col = 0): number {
  for (const c of space) col = c === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}
const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0] ?? "";

/** A line with `cut` columns of its indent taken off. */
function outdented(line: string, cut: number): string {
  if (cut === 0) return line;
  const indent = indentOf(line);
  // Whole characters where they come to the cut exactly, so tabs stay tabs.
  for (let i = 1; i <= indent.length; i++)
    if (columns(indent.slice(0, i)) === cut) return line.slice(i);
  return " ".repeat(Math.max(0, columns(indent) - cut)) + line.slice(indent.length);
}

/** Whether a place is one where list lines mean something else: code, a table, the properties. */
function elsewhere(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  if (state.doc.line(1).text === "---") {
    let closed = false;
    for (let n = 2; n < line.number && !closed; n++)
      closed = /^(?:---|\.\.\.)$/.test(state.doc.line(n).text);
    if (!closed) return true;
  }
  for (const side of [-1, 1] as const)
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent)
      if (/Code|Frontmatter|YAML|Table|HTML|Comment|Math/i.test(n.name)) return true;
  return false;
}

/**
 * What a paste writes, from `from` to the caret: copied list lines at the level of the empty line or
 * the empty item the caret is on. Null when the paste stays as it was copied. Line breaks are `\n`.
 */
export function listPasted(
  state: EditorState,
  text: string,
): { from: number; insert: string } | null {
  const sel = state.selection;
  if (!state.facet(listWriting) || sel.ranges.length > 1 || !sel.main.empty) return null;
  const lines = text.split("\n");
  const first = ITEM.exec(lines[0] ?? "");
  if (!first || DIVIDER.test(lines[0] ?? "")) return null;
  const at = sel.main.head;
  const line = state.doc.lineAt(at);
  const empty = /^[ \t]*$/.test(line.text) ? null : EMPTY_ITEM.exec(line.text);
  // Only at the end of a line with no words: before or among words, a paste is the person's own.
  if (at !== line.to || (!empty && line.text.trim() !== "") || elsewhere(state, at)) return null;

  const over =
    !line.text && line.number > 1 ? ITEM.exec(state.doc.line(line.number - 1).text) : null;
  // Straight under an item, lines that are items there too keep the level they were copied with.
  if (over && columns(first[1] ?? "") < columns(`${over[1]}${over[2]}`.replace(/[^ \t]/g, " ")) + 4)
    return null;

  // Each line's indent counted from the shallowest item so far, so no line keeps a level that
  // nothing above it in the paste holds up.
  let base = columns(first[1] ?? "");
  const level = lines.map((l) => {
    if (ITEM.test(l)) base = Math.min(base, columns(indentOf(l)));
    return outdented(l, base);
  });

  const target = empty?.[1] ?? line.text;
  let grow = 0;
  let from = at;
  if (empty) {
    // The empty item's own marker stands for the first one pasted. A pasted box takes the place of
    // an empty one, so a task that was ticked stays ticked.
    const mark = first[2] ?? "";
    const own = empty[2] ?? "";
    const beside = level.slice(1).some((l) => ITEM.test(l) && indentOf(l) === "");
    // One numbered line alone may be words that begin with a number ("2019. What a year").
    if (kindOf(mark) !== "-" && !beside) return null;
    level[0] = (level[0] ?? "").slice(mark.length);
    if (first[3]) from -= (empty[3] ?? "").length;
    else if (empty[3] && !/[ \t]$/.test(empty[3])) level[0] = ` ${level[0]}`;
    if (!beside || kindOf(mark) === kindOf(own)) {
      // What is in the first item stays in it under a wider marker ("10. " for "- ").
      grow = Math.max(0, own.length - mark.length);
    } else {
      // Another kind of list: its first marker comes too, or the next items would be no list. A
      // list that starts past 1 straight under words would be more of those words, so it stays.
      const above = line.number > 1 ? state.doc.line(line.number - 1).text.trim() : "";
      if (above && /^\d/.test(mark) && Number.parseInt(mark, 10) !== 1) return null;
      from = line.from + (empty[1] ?? "").length;
      level[0] = `${mark}${first[3] ? "" : (empty[3] ?? "")}${level[0]}`;
    }
  }
  let inFirst = true;
  const room = columns(target) + grow;
  const out = level.map((l, i) => {
    if (i === 0 || l === "") return l;
    const indent = indentOf(l);
    if (indent === "") inFirst = false;
    const more = inFirst ? " ".repeat(grow) : "";
    // After an indent that ends between tab stops, a tab would count for less: spaces instead.
    const kept = (inFirst ? room : columns(target)) % 4 ? " ".repeat(columns(indent)) : indent;
    return `${target}${more}${kept}${l.slice(indent.length)}`;
  });
  const insert = out.join("\n");
  return insert === text && from === at ? null : { from, insert };
}
