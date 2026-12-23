// The editor's own tick (docs/recurring-tasks-plan.md, section 3). Every way of ticking in the
// editor (the box by mouse, at rest or writing, Cmd-Enter and Cmd-L, Space on a focused box) asks
// this one builder for its changes, so a repeating task's tick and its next occurrence are one
// transaction and one Cmd-Z. The successor is worked out here, in the browser, with the same pure
// line rules core's `task complete` uses (`packages/core/src/tasks/repeat-line.ts`): nothing waits
// on the server, and nothing is applied later from it.
import { ensureSyntaxTree } from "@codemirror/language";
import { type ChangeSpec, type EditorState, Facet, type Line } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import {
  anchorOf,
  bracketReads,
  CHECKBOX,
  isLaterOccurrence,
  nextFor,
  repeatOfLine,
  stoppedLine,
  successorOf,
} from "../../../../packages/core/src/tasks/repeat-line.ts";
import { noteDay, todayIs } from "./noteDay.ts";

/**
 * Whether ticking writes a repeating task's next occurrence: the `repeating-tasks` piece, read
 * with the note. Off, or not given, every tick is the one character it always was.
 */
export const repeatingOn = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

/** Where a note's text is not task lines: code, HTML and comments. */
const NOT_TASKS = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock"]);

/** The syntax tree of the whole note, or null when it could not be finished in a moment. */
export function fullTree(state: EditorState): Tree | null {
  return ensureSyntaxTree(state, state.doc.length, 100);
}

/** The list item a line starts, in the tree; null when the line is not a list item's first line. */
function itemOf(tree: Tree, line: Line): SyntaxNode | null {
  for (let n: SyntaxNode | null = tree.resolveInner(line.to, -1); n; n = n.parent) {
    if (NOT_TASKS.has(n.name)) return null;
    if (n.name === "ListItem") return n.from >= line.from && n.from <= line.to ? n : null;
  }
  return null;
}

/** Whether the line at `n` is a real task line: in a list item, not in code, HTML or a comment. */
export function isTaskLine(state: EditorState, tree: Tree | null, n: number): boolean {
  const line = state.doc.line(n);
  if (!CHECKBOX.test(line.text)) return false;
  return tree ? itemOf(tree, line) !== null : true;
}

/**
 * The last line of the list item `line` starts, its sub-tasks and continuation lines included; by
 * its indent when the tree is not ready. Null when the line does not start a list item.
 */
function itemEnd(state: EditorState, tree: Tree | null, line: Line): Line | null {
  if (tree) {
    const item = itemOf(tree, line);
    if (!item) return null;
    // A list item's node can end at the next line's start: its last line is the one before.
    const end = state.doc.lineAt(item.to);
    return end.from === item.to && end.number > line.number ? state.doc.line(end.number - 1) : end;
  }
  const indent = /^\s*/.exec(line.text)?.[0].length ?? 0;
  let last = line;
  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const next = state.doc.line(n);
    if (next.text.trim() === "") continue;
    if ((/^\s*/.exec(next.text)?.[0].length ?? 0) <= indent) break;
    last = next;
  }
  return last;
}

/**
 * The changes that tick (`done`) or untick the task whose box `[` is at `box`: the one character,
 * and, when the tick completes a live repeating task, its next occurrence written after the whole
 * list item, its sub-tasks included. Ticking again where the next one is already in the note
 * (unticked by a click, then ticked) writes none. Unticking never takes a successor away: Cmd-Z
 * does that.
 */
export function tickChanges(
  state: EditorState,
  box: number,
  done: boolean,
  today: string = todayIs(),
): ChangeSpec[] {
  const tick = { from: box + 1, to: box + 2, insert: done ? "x" : " " };
  if (!done || !state.facet(repeatingOn)) return [tick];
  const line = state.doc.lineAt(box);
  const m = CHECKBOX.exec(line.text);
  if (!m || line.from + (m[1] as string).length !== box || m[2] !== " ") return [tick];
  // A notice bracket belongs to this occurrence: the next one is written without it, as core's
  // `task complete` writes it (docs/reminders-review-plan.md, A4).
  const { repeat } = repeatOfLine(line.text);
  if (!repeat) return [tick];
  const tree = fullTree(state);
  if (laterInNote(state, tree, line, repeat)) return [tick];
  const end = itemEnd(state, tree, line);
  const next = nextFor(repeat, today, state.facet(noteDay));
  if (!end || !next) return [tick];
  return [tick, { from: end.to, insert: state.lineBreak + successorOf(line.text, repeat, next) }];
}

/** Where the box `[` of a task line is, or null when the line is not a task. */
export function boxOf(line: Line): number | null {
  const m = CHECKBOX.exec(line.text);
  return m ? line.from + (m[1] as string).length : null;
}

/** A later occurrence of the line's series anywhere else in the note, among its real task lines. */
function laterInNote(
  state: EditorState,
  tree: Tree | null,
  line: Line,
  repeat: NonNullable<ReturnType<typeof repeatOfLine>["repeat"]>,
): boolean {
  for (let n = 1; n <= state.doc.lines; n++) {
    if (n === line.number) continue;
    if (isLaterOccurrence(state.doc.line(n).text, repeat) && isTaskLine(state, tree, n))
      return true;
  }
  return false;
}

/**
 * What the block menu can do with the repeating task on the line at `pos` (section 7): skip an open
 * one to its next date, and stop the series. Null when the line is no live repeating task. With the
 * piece off only Stop is offered, as core's `task stop-repeat` works then too, so a line can always
 * be made plain again. Change repeat (Part C) is offered where core's `task change-repeat` reads. `skip` is absent where core's `task skip` would refuse: a done line, the
 * next one already in the note, no later date. Each change is only the part of
 * the line that differs, so a cursor or a selection elsewhere on the line keeps its place.
 */
export function repeatActions(
  state: EditorState,
  pos: number,
  today: string = todayIs(),
): {
  skip?: { to: string; changes: ChangeSpec };
  skipReason?: string;
  stop: ChangeSpec;
  /** Change repeat is offered: an open line, the piece on, no later occurrence in the note. */
  change?: true;
} | null {
  const on = state.facet(repeatingOn);
  const line = state.doc.lineAt(pos);
  const m = CHECKBOX.exec(line.text);
  if (!m || !line.text.includes("🔁")) return null;
  const tree = fullTree(state);
  if (tree && !isTaskLine(state, tree, line.number)) return null;
  const { repeat } = repeatOfLine(line.text);
  const stopped = stoppedLine(line.text);
  if (!repeat || stopped === null) return null;
  const stop = lineChange(line, stopped);
  const canSkip =
    on && m[2] === " " && bracketReads(line.text) && !laterInNote(state, tree, line, repeat);
  const next = canSkip ? nextFor(repeat, today, state.facet(noteDay)) : null;
  const change = on && m[2] === " " && !laterInNote(state, tree, line, repeat);
  if (!next)
    return {
      stop,
      ...(change ? { change: true as const } : {}),
      ...(canSkip && repeat.rule.until
        ? { skipReason: "This is the last one: tick it or stop repeating" }
        : {}),
    };
  // The same line, moved to its next date: its day link and scheduled date changed, a block
  // anchor kept as its last word, nothing ticked and no line added.
  const anchor = anchorOf(line.text);
  const moved = `${successorOf(line.text, repeat, next)}${anchor ? ` ${anchor}` : ""}`;
  return {
    skip: { to: next, changes: lineChange(line, moved) },
    stop,
    ...(change ? { change: true as const } : {}),
  };
}

/** The line made `to`, as the one span that differs: the words common to both ends untouched. */
export function lineChange(line: Line, to: string): ChangeSpec {
  const from = line.text;
  let a = 0;
  while (a < from.length && a < to.length && from[a] === to[a]) a++;
  let b = 0;
  while (
    b < from.length - a &&
    b < to.length - a &&
    from[from.length - 1 - b] === to[to.length - 1 - b]
  )
    b++;
  // Never split a surrogate pair: step back to a whole character at either edge.
  const low = (c: number) => c >= 0xdc00 && c <= 0xdfff;
  if (a > 0 && low(from.charCodeAt(a))) a--;
  if (b > 0 && low(from.charCodeAt(from.length - b))) b--;
  return { from: line.from + a, to: line.to - b, insert: to.slice(a, to.length - b) };
}
