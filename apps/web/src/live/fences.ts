// The block of code, table or heading a line is in, and the lines of a code block's fences: for the
// keys that must not move a fence, or words onto one (Desk's review of lists, 19 December 2026).
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Line } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** The note's blocks, read as far as a line where that is quick: a key never judges by half of them. */
export const treeTo = (state: EditorState, line: Line) =>
  ensureSyntaxTree(state, line.to, 50) ?? syntaxTree(state);

/** The fenced code, table or heading a line is in, at its end: past an item's marker on it too. */
export function blockOf(state: EditorState, line: Line): SyntaxNode | null {
  const at = line.from + (line.text.trimEnd().length || line.length);
  for (let n: SyntaxNode | null = treeTo(state, line).resolveInner(at, -1); n; n = n.parent)
    if (/^(?:FencedCode|Table|(?:ATX|Setext)Heading\d)$/.test(n.name)) return n;
  return null;
}

/** The lines of a code block's fences; the closing one null while it is not written. */
export function fenceLines(
  state: EditorState,
  code: SyntaxNode,
): { open: number; close: number | null } {
  // Its first and last children, never all of them: long code has one for every line.
  const last = code.lastChild;
  const open = state.doc.lineAt(code.from).number;
  const close = last?.name === "CodeMark" ? state.doc.lineAt(last.from).number : open;
  return { open, close: close === open ? null : close };
}

/** Whether a line is the opening or closing fence of its code block. */
export function fenceLine(state: EditorState, code: SyntaxNode, line: Line): boolean {
  const { open, close } = fenceLines(state, code);
  return line.number === open || line.number === close;
}
