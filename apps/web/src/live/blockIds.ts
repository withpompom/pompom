// A block id at a line's end (" ^f-m6r7") is Pompom's own anchor, what filing and links to a block
// point at, never your words: it stays hidden even on the line being written (4 November 2026).
// So the caret never stops inside or after it, typing at the line's end goes before it, and no
// edit of the line cuts it in half. Deleting the whole line takes it with the line.
// Only ids of Pompom's own shape are kept so on the line being written: any other (an Obsidian
// note's own, or "E = mc ^2" that only looks like one) shows there as written, so a word typed
// at a line's end never vanishes, and is hidden at rest as before.
// Enter at a line's end, or over words ending there, starts the new line after its id: the id
// never moves to the next line.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  type Annotation,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";

/** A block id at a line's end, with the space before it. */
export const BLOCK_ID_END = / \^[A-Za-z0-9-]+$/;

/** One Pompom made (filing/anchors.ts, newBlockId): "f-" and four or more of base 36. */
export const POMPOM_ID_END = / \^f-[a-z0-9]{4,}$/;

const CODE = new Set(["FencedCode", "CodeBlock", "InlineCode", "CodeText"]);

/** Whether a place is in code, where `^` is the code's own (`a ^b`). */
function inCode(state: EditorState, pos: number, tree: Tree = syntaxTree(state)): boolean {
  for (let n: SyntaxNode | null = tree.resolveInner(pos, -1); n; n = n.parent)
    if (CODE.has(n.name)) return true;
  return false;
}

/**
 * Where a line's block id begins (its space) and the line ends, or undefined when it has none or
 * it is in code; by default only one of Pompom's own shape.
 */
export function blockIdIn(state: EditorState, pos: number, shape = POMPOM_ID_END) {
  const id = blockIdOn(state.doc, pos, shape);
  return id && !inCode(state, id.to) ? id : undefined;
}

/** A line's block id by its text alone. */
export function blockIdOn(
  doc: Text,
  pos: number,
  shape = BLOCK_ID_END,
): { from: number; to: number; line: number } | undefined {
  const line = doc.lineAt(pos);
  const m = shape.exec(line.text);
  if (!m) return undefined;
  return { from: line.from + m.index, to: line.to, line: line.from };
}

/** A block id as core reads one: at a line's end, or alone on a line under its block (a table's). */
const ANY_ID = /(?:(?<![ \t])[ \t]+|\n(?:[ \t>]*\n)?[ \t>]*)\^[A-Za-z0-9-]+[ \t]*$/gm;

/** Whether a paragraph goes on after a place: a `^word` at a line's end there is words, no id. */
function goesOn(state: EditorState, pos: number, tree: Tree): boolean {
  for (let n: SyntaxNode | null = tree.resolveInner(pos, -1); n; n = n.parent)
    if (n.name === "Paragraph" || n.name === "Task")
      return state.doc.sliceString(pos, n.to).trim() !== "";
  return false;
}

/**
 * Maths between `$$` and `$$`, as core draws it (tree.ts): never over a blank line, and one left
 * open is words. Nor over the start of a list item, unless the maths began a line outside a list:
 * `$$` as a price on two items (`- Dishoom $$`) is no maths.
 */
const DISPLAY_MATHS =
  /^[ \t>]*\$\$(?!\$)(?:(?!\n[ \t>]*\n)[\s\S])*?\$\$|(?<![\\$])\$\$(?!\$)(?:(?!\n[ \t>]*(?:\n|(?:[-*+]|\d+[.)])[ \t]))[\s\S])*?\$\$/gm;

/**
 * A piece of the note to write a second time: its words without any block id (an id is one block's
 * own), but code and maths whole, where ` ^ERROR` or ` ^T` at a line's end is their own. Its lines
 * are parted by "\n", whatever the note's line ends are.
 */
export function withoutBlockIds(state: EditorState, from: number, to: number): string {
  const text = state.doc.sliceString(from, to, "\n");
  const tree = ensureSyntaxTree(state, to, 200) ?? syntaxTree(state);
  const maths = [...text.matchAll(DISPLAY_MATHS)].map((m) => [m.index, m.index + m[0].length]);
  return text.replace(ANY_ID, (id, at: number) => {
    const end = at + id.length;
    const own =
      inCode(state, from + end, tree) ||
      goesOn(state, from + id.trimEnd().length + at, tree) ||
      maths.some(([a, b]) => end > (a as number) && end < (b as number));
    return own ? id : "";
  });
}

/**
 * Enter at the end of a numbered item with items after it: the new line and the next items'
 * numbers come in one step. The new line starts after the line's hidden id, as for one change, and
 * the numbers are kept (Codex review, 29 November 2026).
 */
function enterWithRenumbering(
  tr: Transaction,
  all: { fromA: number; toA: number; text: string }[],
): TransactionSpec | Transaction {
  const enter = all.filter((c) => c.text.startsWith("\n"));
  const e = enter[0];
  if (enter.length !== 1 || !e) return tr;
  const start = tr.startState;
  const id = blockIdIn(start, e.fromA);
  if (!id || !endsAtId(e, id) || !all.every((c) => c === e || c.fromA > id.to)) return tr;
  if (e.fromA < id.from && !wordsLeft(start, e.fromA, id)) return tr;
  return enterAfterId(tr, id, all, e);
}

/**
 * Whether a change ends where the line's id begins: the editor's plain Enter also takes the
 * spaces after the caret, the id's own space among them, so it may reach just into the id.
 */
function endsAtId(c: { fromA: number; toA: number }, id: { from: number; to: number }): boolean {
  return c.fromA <= id.from && c.toA >= id.from && c.toA < id.to;
}

/** Whether anything is left before the id once the line is cut at `from` (a list mark counts). */
function wordsLeft(state: EditorState, from: number, id: { from: number }): boolean {
  return from > state.doc.lineAt(id.from).from;
}

/**
 * Enter at the line's end, or over words that end at it (select the last word, Enter): the words
 * go, and the new line starts after the id, so the id stays with what is left of the line (D's
 * review, 29 November 2026: a selection ending at the id took the id down onto the new line).
 */
function enterAfterId(
  tr: Transaction,
  id: { from: number; to: number },
  all: { fromA: number; toA: number; text: string }[],
  e: { fromA: number; toA: number; text: string },
): TransactionSpec {
  const start = tr.startState;
  const changes = start.changes(
    all.flatMap((c): ChangeSpec[] =>
      c === e
        ? [
            { from: c.fromA, to: id.from },
            { from: id.to, insert: c.text },
          ]
        : [{ from: c.fromA, to: c.toA, insert: c.text }],
    ),
  );
  return { ...keep(tr), changes, selection: EditorSelection.cursor(changes.mapPos(id.to, 1)) };
}

/**
 * The caret kept before a hidden block id, and edits kept off it:
 * - a deletion or a replacement on the line that runs into the id stops at its space, and one only
 *   inside it does nothing, or with Delete joins the next line's words before it;
 * - deleting every word of the line takes the id with them, so it never joins another block;
 * - joining the line below (Backspace at its start, Delete at this one's end) puts its words before
 *   this line's id, which the joined block keeps.
 * Changes across more lines, several at once (more than one cursor) and an input method's
 * composing are left as they are: moving a composition away from where the browser draws it would
 * break it, and the caret is already kept before the id, so one starts there.
 */
export const blockIdGuard = EditorState.transactionFilter.of((tr) => {
  const start = tr.startState;
  if (
    tr.docChanged &&
    (tr.isUserEvent("input") || tr.isUserEvent("delete")) &&
    !tr.isUserEvent("input.type.compose")
  ) {
    const all: { fromA: number; toA: number; text: string }[] = [];
    tr.changes.iterChanges((fromA, toA, _fb, _tb, inserted) =>
      all.push({ fromA, toA, text: inserted.toString() }),
    );
    if (all.length !== 1) return enterWithRenumbering(tr, all);
    const { fromA, toA, text } = all[0] as { fromA: number; toA: number; text: string };
    const doc = start.doc;
    const upper = doc.lineAt(fromA);
    const id = blockIdIn(start, fromA);
    if (!id) return tr;
    const lower = doc.lineAt(toA);
    let specs: { from: number; to?: number; insert?: string }[];
    let at: number;
    if (upper.number === lower.number) {
      // Enter at the line's end (the caret kept before the hidden id): the new line starts after
      // the id, so the id stays with the words it anchors. Before, the id went down onto the new
      // line, and an echo showed the next thing written there (28 November 2026).
      if (
        text.startsWith("\n") &&
        endsAtId({ fromA, toA }, id) &&
        (fromA === id.from || wordsLeft(start, fromA, id))
      )
        return enterAfterId(tr, id, all, all[0] as (typeof all)[number]);
      if (toA <= id.from) {
        if (
          fromA === upper.from &&
          toA === id.from &&
          toA > fromA &&
          !text &&
          tr.isUserEvent("delete")
        )
          return { ...keep(tr), changes: { from: upper.from, to: upper.to } };
        return tr;
      }
      if (fromA < id.from) {
        specs = [{ from: fromA, to: id.from, insert: text }];
        at = fromA + text.length;
      } else if (text) {
        specs = [{ from: id.from, insert: text }];
        at = id.from + text.length;
      } else if (tr.isUserEvent("delete.forward") && upper.number < doc.lines) {
        const next = doc.line(upper.number + 1);
        specs = join(start, id, next);
        at = id.from;
      } else return { ...keep(tr) };
    } else if (
      // From the id's start (Delete steps over the hidden id, so it asks for the id and the
      // line break) or from the line's very end (Backspace at the next line's start).
      (fromA === id.to || (fromA === id.from && tr.isUserEvent("delete.forward"))) &&
      toA === lower.from &&
      lower.number === upper.number + 1 &&
      !text
    ) {
      specs = join(start, id, lower);
      at = id.from;
    } else return tr;
    // `at` is already where the caret goes in the new text: the words before it are unchanged.
    return { ...keep(tr), changes: start.changes(specs), selection: EditorSelection.cursor(at) };
  }
  if (!tr.selection) return tr;
  const state = tr.state;
  let moved = false;
  const ranges = tr.selection.ranges.map((r) => {
    const fix = (pos: number) => {
      const id = blockIdIn(state, pos);
      if (id && pos > id.from && pos <= id.to) {
        moved = true;
        return id.from;
      }
      return pos;
    };
    if (r.empty) return EditorSelection.cursor(fix(r.head));
    const anchor = fix(r.anchor);
    const head = fix(r.head);
    return anchor === head ? EditorSelection.cursor(head) : EditorSelection.range(anchor, head);
  });
  if (!moved) return tr;
  return [
    tr,
    { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true },
  ];
});

/** What a rewritten change keeps of the one it replaces. */
export function keep(tr: Transaction): TransactionSpec {
  const annotations: Annotation<unknown>[] = [];
  const event = tr.annotation(Transaction.userEvent);
  if (event !== undefined) annotations.push(Transaction.userEvent.of(event));
  const history = tr.annotation(Transaction.addToHistory);
  if (history !== undefined) annotations.push(Transaction.addToHistory.of(history));
  const remote = tr.annotation(Transaction.remote);
  if (remote !== undefined) annotations.push(Transaction.remote.of(remote));
  return { annotations, effects: tr.effects, scrollIntoView: tr.scrollIntoView };
}

/** The line below joined: its words before this line's id, its own id (if any, not code) let go. */
function join(
  state: EditorState,
  id: { from: number; to: number },
  next: { from: number; to: number },
) {
  const doc = state.doc;
  const below = blockIdIn(state, next.from, BLOCK_ID_END);
  const words = doc.sliceString(next.from, below ? below.from : next.to);
  return [
    { from: id.from, insert: words },
    { from: id.to, to: next.to },
  ];
}
