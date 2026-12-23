// Starting a list by typing (docs/list-writing-plan.md, section 3.5; step 3), with the list-writing
// piece on. At a line's start, outside code, a table and the properties, the space after `[] ` or
// `[ ] ` makes a task, `- [] ` a task, and the Chinese keyboards' forms `【】 `, `－ ` and `1。 `
// (decision L6) a task, a bullet and a numbered item. Only Markdown's own forms are written, so
// the forms Markdown already has (`- `, `1. `) are left exactly as typed and never come here.
//
// Two undo steps (section 5): the typed space first, then the rewrite on its own, so one Cmd-Z
// gives back what was typed as plain text, as an undone autocorrection does, and a second takes
// the typing back. After that first Cmd-Z the line does not start a list again until its start is
// typed afresh, so a space typed next stays a space.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  StateField,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { listWriting } from "./listMarks.ts";

/** A line's quote marks and the space after the last, as written. */
const quotesOf = (text: string) => /^(?:[ \t]*>[ \t]?)*/.exec(text)?.[0] ?? "";

/** The forms, as typed before the space (after any quote marks and indent). */
const TASK = /^(?:\[ ?\]|【\s?】)$/;
const MARKED_TASK = /^([-*+]|\d{1,9}[.)]) (?:\[\]|【\s?】)$/;
const BULLET = /^－$/;
const NUMBER = /^(\d{1,9})。$/;
/** Any start of a form: while a line still starts so, a shortcut undone stays undone. */
const FORM_START = /^(?:\[|【|－|\d|[-*+] [[【])/;

/** A list item's marker at a line's start (after quotes), its indent first. */
const ITEM = /^([ \t]*)([-*+]|(\d{1,9})([.)]))[ \t]/;

/** Whether a place is in code, a table, or the properties at the top. */
function outOfBounds(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  if (state.doc.line(1).text === "---" && line.number > 1) {
    let closed = false;
    for (let n = 2; n < line.number && !closed; n++)
      closed = /^(?:---|\.\.\.)$/.test(state.doc.line(n).text);
    if (!closed) return true;
  }
  if (line.number === 1 && line.text === "---") return true;
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent)
    if (/Code|Frontmatter|YAML|Table|HTML|Comment|Math/i.test(n.name)) return true;
  return false;
}

/**
 * What the line's start becomes when a space is typed at `pos`, or null. `pos` is where the space
 * goes; the typed form runs from after the line's quote marks and indent to `pos`.
 */
export function startingForm(
  state: EditorState,
  pos: number,
): { from: number; to: number; insert: string } | null {
  const line = state.doc.lineAt(pos);
  const quotes = quotesOf(line.text);
  const before = line.text.slice(quotes.length, pos - line.from);
  const indent = /^[ \t]*/.exec(before)?.[0] ?? "";
  const typed = before.slice(indent.length);
  if (!typed) return null;
  let marker: string | null = null;
  if (TASK.test(typed)) marker = `${ownMarker(state, line.number, quotes, indent)}[ ]`;
  else if (MARKED_TASK.test(typed))
    marker = `${(MARKED_TASK.exec(typed) as RegExpExecArray)[1]} [ ]`;
  else if (BULLET.test(typed)) marker = "-";
  else if (NUMBER.test(typed)) marker = `${(NUMBER.exec(typed) as RegExpExecArray)[1]}.`;
  if (marker === null) return null;
  const from = line.from + quotes.length + indent.length;
  if (outOfBounds(state, from)) return null;
  return { from, to: pos, insert: marker };
}

/**
 * The marker a task takes: the list's own if the line above is an item at the same indent (its
 * bullet as written, or the next number), else `- `.
 */
function ownMarker(state: EditorState, n: number, quotes: string, indent: string): string {
  if (n < 2) return "- ";
  const above = state.doc.line(n - 1).text;
  if (quotesOf(above) !== quotes) return "- ";
  const m = ITEM.exec(above.slice(quotes.length));
  if (!m || m[1] !== indent) return "- ";
  if (m[3]) return `${Number(m[3]) + 1}${m[4]} `;
  return `${m[2]} `;
}

/** Whether the text before a caret, after a line's quote marks and indent, is a form and its space. */
function formTyped(lineText: string, at: number): boolean {
  const before = lineText.slice(quotesOf(lineText).length, at).trimStart();
  const typed = before.slice(0, -1);
  return (
    /[ \u3000]$/.test(before) &&
    (TASK.test(typed) || MARKED_TASK.test(typed) || BULLET.test(typed) || NUMBER.test(typed))
  );
}

/**
 * A line whose shortcut was undone, by its start: no shortcut fires there until its start is
 * typed afresh. Set by any undo that leaves the caret just after a form and its space, which is
 * what undoing a rewrite gives, however many undos and redos came before.
 */
const heldLine = StateField.define<number | null>({
  create: () => null,
  update(v, tr) {
    let held = v === null ? null : tr.changes.mapPos(v, -1);
    if (tr.isUserEvent("undo")) {
      const head = tr.state.selection.main.head;
      const line = tr.state.doc.lineAt(head);
      if (formTyped(line.text, head - line.from)) return line.from;
    }
    if (held !== null && tr.docChanged) {
      const line = tr.state.doc.lineAt(held);
      const body = line.text.slice(quotesOf(line.text).length).trimStart();
      if (line.from !== held || !FORM_START.test(body)) held = null;
    }
    return held;
  },
});

/** The space typed after a form: the space as typed, then the rewrite as its own undo step. */
function typeSpace(view: EditorView, from: number, to: number, text: string): boolean {
  const { state } = view;
  if (!state.facet(listWriting) || view.composing) return false;
  // A space, or the full-width space Chinese punctuation types (section 4).
  if ((text !== " " && text !== "　") || from !== to || state.selection.ranges.length > 1)
    return false;
  const line = state.doc.lineAt(from);
  if (state.field(heldLine, false) === line.from) return false;
  const form = startingForm(state, from);
  if (!form) return false;
  const typed: TransactionSpec = {
    changes: { from, insert: text },
    selection: { anchor: from + text.length },
    userEvent: "input.type",
  };
  view.dispatch(typed);
  const words = from + text.length;
  // The typed form and its space become the marker and one space.
  const insert = `${form.insert} `;
  view.dispatch({
    changes: { from: form.from, to: words, insert },
    selection: { anchor: form.from + insert.length },
    userEvent: "input.type.start",
    annotations: isolateHistory.of("full"),
  });
  return true;
}

/** Starting a list by typing, with the list-writing piece. */
export function listStarts(on: boolean): Extension {
  if (!on) return [];
  return [heldLine, EditorView.inputHandler.of(typeSpace)];
}
