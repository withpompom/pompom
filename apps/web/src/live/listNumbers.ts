// Numbers everywhere (docs/list-writing-plan.md, section 3.8, decision L3; step 6), with the
// list-writing piece on: after a whole item is deleted or cut, or items are moved, a numbered list
// that counted on by one before the change counts on by one after it, from where it started. A
// list written `1. 1. 1.`, or numbered out of order, is left exactly as written. Only the items'
// digits change, and when a number's width changes (`9.` to `10.`), the item's own later lines and
// the items under it move by the same columns, so they stay its own.
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  type ChangeSet,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  type Text,
  Transaction,
} from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { listWriting } from "./listMarks.ts";
import { shiftedLead } from "./turn.ts";

/** A line's marks before its words: quote marks, indent, a marker and a task's box. */
const ITEM_LEAD = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;

/** How long a reading of the note may take, in ms, before the numbers are left as they are. */
const READ_MS = 200;

/** The columns of a run of white space, tabs to the next multiple of four. */
function columnsOf(ws: string): number {
  let col = 0;
  for (const c of ws) col = c === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** A line's first `depth` quote marks (and the space after the last), as written. */
function quotesTo(text: string, depth: number): string {
  let at = 0;
  for (let d = 0; d < depth; d++) {
    const m = /^[ \t]*>[ \t]?/.exec(text.slice(at));
    if (!m) break;
    at += m[0].length;
  }
  return text.slice(0, at);
}

/** How many quotes hold a node. */
function quoteDepth(node: SyntaxNode): number {
  let d = 0;
  for (let n = node.parent; n; n = n.parent) if (n.name === "Blockquote") d++;
  return d;
}

/** How many list items hold a list: 0 for a list at the top of the note or of a quote. */
function itemDepth(node: SyntaxNode): number {
  let d = 0;
  for (let n = node.parent; n; n = n.parent) if (n.name === "ListItem") d++;
  return d;
}

const itemsOf = (list: SyntaxNode): SyntaxNode[] => {
  const out: SyntaxNode[] = [];
  for (let c = list.firstChild; c; c = c.nextSibling) if (c.name === "ListItem") out.push(c);
  return out;
};

/** An item's number as written: its digits and where they are. */
function numberOf(doc: Text, item: SyntaxNode): { n: number; from: number; to: number } | null {
  const mark = item.getChild("ListMark");
  if (!mark) return null;
  const m = /^(\d+)[.)]$/.exec(doc.sliceString(mark.from, mark.to));
  if (!m) return null;
  return { n: Number(m[1]), from: mark.from, to: mark.from + (m[1] as string).length };
}

/** Whether an ordered list counts on by one, item after item, and where it starts. */
function counting(doc: Text, list: SyntaxNode): { ok: boolean; start: number } {
  let prev: number | null = null;
  let start = 1;
  for (const it of itemsOf(list)) {
    const n = numberOf(doc, it)?.n;
    if (n === undefined) return { ok: false, start };
    if (prev === null) start = n;
    else if (n !== prev + 1) return { ok: false, start };
    prev = n;
  }
  return { ok: true, start };
}

/** The numbered lists at or beside some ranges of a reading: a line either side counts. */
function listsNear(state: EditorState, tree: Tree, ranges: Array<[number, number]>) {
  const found = new Map<number, SyntaxNode>();
  const { doc } = state;
  for (const [a, b] of ranges) {
    const from = Math.max(0, doc.lineAt(a).from - 1);
    const to = Math.min(doc.length, doc.lineAt(Math.min(b, doc.length)).to + 1);
    tree.iterate({
      from,
      to,
      enter: (n) => {
        if (n.name === "OrderedList") found.set(n.from, n.node);
      },
    });
  }
  return [...found.values()];
}

/** Whether a line holds words a list's first line would run into (a paragraph's, say). */
function wordsAbove(doc: Text, list: SyntaxNode): boolean {
  const line = doc.lineAt(list.from);
  if (line.number === 1) return false;
  const above = doc.line(line.number - 1).text;
  return above.slice(quotesTo(above, quoteDepth(list)).length).trim() !== "";
}

/**
 * The lines of an item after its first, each moved by `by` columns after its indent: spaces added,
 * or taken from the indent's end where it has them. Blank lines and lines written further left
 * than the item's marker (words Markdown reads lazily as its own) are left as they are.
 */
export function shiftItemLines(doc: Text, item: SyntaxNode, by: number): ChangeSpec[] {
  if (by === 0) return [];
  const out: ChangeSpec[] = [];
  const depth = quoteDepth(item);
  const first = doc.lineAt(item.from);
  const markCol = columnsOf(
    first.text.slice(quotesTo(first.text, depth).length, item.from - first.from),
  );
  // Where the item's words start once its marker has changed width.
  const mark = item.getChild("ListMark");
  const q0 = quotesTo(first.text, depth).length;
  const gap = mark ? (/^[ \t]*/.exec(first.text.slice(mark.to - first.from))?.[0] ?? "") : "";
  const words = mark ? columnsOf(first.text.slice(q0, mark.to - first.from) + gap) + by : 0;
  const last = doc.lineAt(item.to).number;
  /** The column of a later line left where it was, whose deeper lines stay with it. */
  let kept: number | null = null;
  for (let k = first.number + 1; k <= last; k++) {
    const line = doc.line(k);
    const q = quotesTo(line.text, depth);
    const body = line.text.slice(q.length);
    if (body.trim() === "") continue;
    const lead = /^[ \t]*/.exec(body)?.[0] ?? "";
    if (columnsOf(lead) <= markCol) continue;
    // Under a line that kept its place (a tab that still holds), its own lines keep theirs too.
    if (kept !== null && columnsOf(lead) > kept) continue;
    kept = null;
    const moved = shiftedLead(lead, by, words - by);
    const at = line.from + q.length;
    if (moved !== null) out.push({ from: at, to: at + lead.length, insert: moved });
    else if (lead.includes("\t")) kept = columnsOf(lead);
  }
  return out;
}

/** Each item of a list numbered on from `start`; widths that change move the item's lines. */
function numberFrom(doc: Text, list: SyntaxNode, start: number): ChangeSpec[] {
  const out: ChangeSpec[] = [];
  itemsOf(list).forEach((it, i) => {
    const m = numberOf(doc, it);
    if (!m || m.n === start + i) return;
    const want = String(start + i);
    out.push({ from: m.from, to: m.to, insert: want });
    out.push(...shiftItemLines(doc, it, want.length - (m.to - m.from)));
  });
  return out;
}

const treeOf = (state: EditorState) => ensureSyntaxTree(state, state.doc.length, READ_MS);

/**
 * The changes, on `after`'s text, that put right the numbers of the lists a change touched. A list
 * there is numbered on only if every numbered list the change touched at its level counted on by
 * one before it; it starts where the list it came from started (so a list that lost its head keeps
 * its start), or, made new, where it starts now. A list under words that would take it in keeps a
 * first 1, since only a list starting at 1 may follow them.
 */
export function numbersPutRight(
  before: EditorState,
  after: EditorState,
  changes: ChangeSet,
): ChangeSpec[] {
  const was: Array<[number, number]> = [];
  const now: Array<[number, number]> = [];
  changes.iterChangedRanges((fa, ta, fb, tb) => {
    was.push([fa, ta]);
    now.push([fb, tb]);
  });
  if (!was.length) return [];
  const t0 = treeOf(before);
  const t1 = treeOf(after);
  if (!t0 || !t1) return [];
  const old = listsNear(before, t0, was).map((node) => ({
    node,
    depth: itemDepth(node),
    ...counting(before.doc, node),
  }));
  if (!old.length) return [];
  const back = changes.invert(before.doc);
  const out: ChangeSpec[] = [];
  for (const list of listsNear(after, t1, now)) {
    const depth = itemDepth(list);
    const same = old.filter((o) => o.depth === depth);
    if (!same.length || same.some((o) => !o.ok)) continue;
    const at = back.mapPos(list.from, 1);
    const home = same.find((o) => o.node.from <= at && at <= o.node.to);
    const first = itemsOf(list)[0];
    const own = first ? numberOf(after.doc, first)?.n : undefined;
    if (own === undefined) continue;
    let start = home ? home.start : own;
    if (start !== own && own === 1 && wordsAbove(after.doc, list)) start = 1;
    out.push(...numberFrom(after.doc, list, start));
  }
  // A list under a paragraph that lost its first item: what is left no longer starts at 1, so
  // Markdown reads it as the paragraph's words. Its items, still written, count from 1 again.
  for (const o of old) {
    if (!o.ok || o.start !== 1) continue;
    let n = o.start;
    for (const it of itemsOf(o.node)) {
      const m = numberOf(before.doc, it);
      if (!m) continue;
      const at = changes.mapPos(m.from, 1);
      // Taken away, or touched by the change: not one of the items left.
      let hit = false;
      changes.iterChangedRanges((fa, ta) => {
        if (fa < m.to && ta > m.from) hit = true;
      });
      if (hit) continue;
      const mark = t1.resolveInner(at, 1);
      if (mark.name === "ListMark" && mark.from === at) {
        n++;
        continue;
      }
      const want = String(n++);
      if (want !== String(m.n)) out.push({ from: at, to: at + (m.to - m.from), insert: want });
    }
  }
  return out;
}

/** Whether a change takes away a whole numbered item's marker. */
function takesNumber(state: EditorState, changes: ChangeSet): boolean {
  const tree = treeOf(state);
  if (!tree) return false;
  let found = false;
  changes.iterChangedRanges((fa, ta) => {
    if (found || ta <= fa) return;
    tree.iterate({
      from: fa,
      to: ta,
      enter: (n) => {
        if (found) return false;
        if (
          n.name === "ListMark" &&
          n.from >= fa &&
          n.to <= ta &&
          /\d/.test(state.sliceDoc(n.from, n.to))
        )
          found = true;
        return undefined;
      },
    });
  });
  return found;
}

/** Whether a line starts with a list item's marker (after its quote marks and indent). */
function itemLine(state: EditorState, tree: Tree, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const lead = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line.text)?.[0].length ?? 0;
  const mark = tree.resolveInner(line.from + lead, 1);
  return mark.name === "ListMark" && mark.from === line.from + lead;
}

/**
 * A selection taken away (cut, Delete or Backspace over it, section 3.4): a selection of whole
 * items, from a line's start to a line's end, takes its lines too, so no empty line is left in the
 * list; and the numbers after it count on, as one undo step. Null when the change is not one.
 */
export function selectionTaken(tr: Transaction): ChangeSet | null {
  const start = tr.startState;
  if (!tr.docChanged || !tr.isUserEvent("delete")) return null;
  const sel = start.selection;
  if (sel.ranges.length !== 1) return null;
  // A cut with no selection takes the caret's whole line (the editor's own): only renumbered.
  const lineCut = sel.main.empty && tr.isUserEvent("delete.cut");
  if (sel.main.empty && !lineCut) return null;
  // Only what was meant went: nothing typed, one range.
  let range: [number, number] | null = null;
  let plain = true;
  tr.changes.iterChanges((fa, ta, _fb, _tb, ins) => {
    if (range || ins.length) plain = false;
    range = [fa, ta];
  });
  if (!plain || !range) return null;
  const [from, to] = range as [number, number];
  if (!lineCut && (from !== sel.main.from || to !== sel.main.to)) return null;
  // Cheap first: a taken number has digits and its delimiter.
  if (!/\d[.)]|^[ \t>]*[-*+\d]/m.test(start.sliceDoc(from, to))) return null;
  const doc = start.doc;
  const a = doc.lineAt(from);
  const b = doc.lineAt(to);
  // From the line's start, or anywhere in its quote marks and indent before the marker, to a
  // line's end, and the line after free to close up: blank, the note's end, or another item no
  // deeper than the first (not words, which would join the item above, nor the first's children).
  const lead = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(a.text)?.[0] ?? "";
  const after = b.number < doc.lines ? doc.line(b.number + 1).text : "";
  const afterLead = ITEM_LEAD.exec(after);
  const closes =
    after.trim() === "" ||
    (!!afterLead &&
      columnsOf(/^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(after)?.[0] ?? "") <= columnsOf(lead));
  const tree = treeOf(start);
  if (!tree) return null;
  const whole =
    !lineCut &&
    from - a.from <= lead.length &&
    to === b.to &&
    closes &&
    itemLine(start, tree, from);
  let changes = tr.changes;
  if (whole) {
    // The line break after the items goes too; at the note's end, the one before them.
    const cut =
      to < doc.length
        ? { from: a.from, to: to + 1 }
        : a.number > 1
          ? { from: a.from - 1, to }
          : { from: a.from, to };
    changes = start.changes(cut);
  } else if (!takesNumber(start, changes)) return null;
  const next = start.update({ changes, filter: false }).state;
  const fix = numbersPutRight(start, next, changes);
  return changes.compose(next.changes(fix));
}

/** The filter that makes `selectionTaken`'s change in place of the plain deletion. */
const takenFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.startState.facet(listWriting)) return tr;
  const changes = selectionTaken(tr);
  if (!changes) return tr;
  // The caret where the selection was: at the words of an item that took its place.
  const doc = changes.apply(tr.startState.doc);
  let head = changes.mapPos(tr.startState.selection.main.from, -1);
  const line = doc.lineAt(head);
  const lead = ITEM_LEAD.exec(line.text);
  if (lead && head === line.from) head = line.from + lead[0].length;
  return {
    changes,
    selection: EditorSelection.cursor(head),
    userEvent: tr.annotation(Transaction.userEvent) ?? "delete",
    scrollIntoView: tr.scrollIntoView,
    annotations: [isolateHistory.of("full")],
  };
});

/** The piece's part for selections taken away. */
export function listNumbers(on: boolean): Extension {
  return on ? takenFilter : [];
}
