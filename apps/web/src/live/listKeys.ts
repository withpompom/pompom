// The keys of writing in lists (docs/list-writing-plan.md, sections 3.3, 3.4 and 6; step 2), with
// the list-writing piece on: Enter on an empty item goes out a level, and at the top level leaves
// the list with the blank line Markdown needs; Backspace at an item's words start takes away one
// layer of marker, never a level; Backspace at a plain line's start, and Delete at the end of the line
// above it, join the two in one press; Delete at an item's end joins the next item's words; Shift-Enter
// writes a plain line of the item; Backspace straight after leaving a list undoes that Enter. Each
// is one change, one undo step, written only where the action means, markers kept as written.
import {
  deleteCharBackward,
  deleteCharForward,
  insertNewline,
  insertNewlineAndIndent,
  isolateHistory,
  undo,
} from "@codemirror/commands";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import {
  DocInput,
  ensureSyntaxTree,
  foldedRanges,
  language,
  syntaxTree,
} from "@codemirror/language";
import {
  type Annotation,
  ChangeSet,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  Prec,
  StateEffect,
  StateField,
  type Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
  type ChangedRange,
  IterMode,
  type Parser,
  type SyntaxNode,
  type Tree,
  TreeFragment,
} from "@lezer/common";
import { blockIdIn, keep } from "./blockIds.ts";
import { blockOf, fenceLine, fenceLines } from "./fences.ts";
import { imeEvent, staleEnd } from "./ime.ts";
import { sayLevel } from "./levelSaid.ts";
import { listPrefix, listWriting, wordsAfterMarker } from "./listMarks.ts";
import { sourceAt } from "./listSource.ts";
import { propertiesEnd } from "./rhythm.ts";
import { hiddenIdentityAt } from "./seriesId.ts";

/** The column of `at` in a line, tabs to the next multiple of four. */
function columnOf(text: string, at: number): number {
  let col = 0;
  for (let i = 0; i < at; i++) col = text[i] === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** The columns of the white space after a line's quote marks: a tab ends where it does on the line. */
const indentCols = (quotes: string, ws: string) =>
  columnOf(quotes + ws, quotes.length + ws.length) - columnOf(quotes, quotes.length);

/** A line's quote marks and the space after the last, as written. */
const quotesOf = (text: string) => /^(?:[ \t]*>[ \t]?)*/.exec(text)?.[0] ?? "";

const ITEM_NAMES = new Set(["ListItem"]);
const isList = (n: SyntaxNode | null) => n?.name === "BulletList" || n?.name === "OrderedList";

interface Item {
  node: SyntaxNode;
  line: Line;
  quotes: string;
  /** The marker as written: `-`, `*`, `12.`, `1)`. */
  marker: string;
  markFrom: number;
  markTo: number;
  /** Where the words start (after a task's box too). */
  words: number;
  /** Where the item's content starts in Markdown (after the marker's white space, before a box). */
  content: number;
  task: boolean;
}

function itemOf(state: EditorState, node: SyntaxNode): Item | null {
  if (!ITEM_NAMES.has(node.name)) return null;
  const line = state.doc.lineAt(node.from);
  const p = listPrefix(state, line);
  if (!p || p.node.parent?.from !== node.from) return null;
  const content = line.from + wordsAfterMarker(line.text, p.markTo - line.from);
  return {
    node,
    line,
    quotes: quotesOf(line.text),
    marker: state.sliceDoc(p.markFrom, p.markTo),
    markFrom: p.markFrom,
    markTo: p.markTo,
    words: p.words,
    content,
    task: p.task,
  };
}

/**
 * An item wherever its marker is: one opened on the same line as another too ("1. - a"), whose
 * marker is not the line's first.
 */
function anyItem(state: EditorState, node: SyntaxNode): Item | null {
  const first = itemOf(state, node);
  const mark = node.getChild("ListMark");
  if (first || !ITEM_NAMES.has(node.name) || !mark) return first;
  const line = state.doc.lineAt(mark.from);
  const content = line.from + wordsAfterMarker(line.text, mark.to - line.from);
  // Every quote it is in, one opened in the item before it on the line too ("- > - a").
  const quotes = /^.*>[ \t]?/.exec(line.text.slice(0, mark.from - line.from))?.[0] ?? "";
  const box = node.getChild("Task")?.getChild("TaskMarker");
  return {
    node,
    line,
    quotes,
    marker: state.sliceDoc(mark.from, mark.to),
    markFrom: mark.from,
    markTo: mark.to,
    words: box ? Math.min(box.to + 1, line.to) : content,
    content,
    task: !!box,
  };
}

/** The item whose marker starts this line, if any. */
function itemAtLine(state: EditorState, line: Line): Item | null {
  const p = listPrefix(state, line);
  return p?.node.parent ? itemOf(state, p.node.parent) : null;
}

/** Columns from the end of the quote marks to where an item's content starts. */
function contentCol(it: Item): number {
  const text = it.line.text;
  const col = (at: number) => columnOf(text, at) - columnOf(text, it.quotes.length);
  const mark = it.markTo - it.line.from;
  const gap = /^[ \t]*/.exec(text.slice(mark))?.[0].length ?? 0;
  // With five columns or more after the marker, only one is the marker's, though a tab holds it.
  return col(mark + gap) - col(mark) > 4 ? col(mark) + 1 : col(it.content - it.line.from);
}

/** Whether an item's first line is its marker alone, white space after it or not. */
const markerAlone = (it: Item) => it.line.text.slice(it.markTo - it.line.from).trim() === "";

/**
 * Columns to where an item's own lines and the items under it start. An item that starts with a
 * blank line holds them one column past its marker, as Markdown reads it ("-" alone, then
 * "  - x"), however many spaces follow the marker.
 */
const holdCol = (it: Item) =>
  markerAlone(it)
    ? columnOf(it.line.text, it.markTo - it.line.from) -
      columnOf(it.line.text, it.quotes.length) +
      1
    : contentCol(it);

/** The quote marks a line of this item has in common with it: one more is a quote inside the item. */
function quotesLike(it: Item, text: string): string {
  const deep = it.quotes.split(">").length - 1;
  return new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${deep}}`).exec(text)?.[0] ?? "";
}

/** White space for `cols` columns after the quotes, tabs where the note indents with tabs. */
function indentFor(cols: number, tabs: boolean): string {
  if (cols <= 0) return "";
  return tabs ? "\t".repeat(Math.floor(cols / 4)) + " ".repeat(cols % 4) : " ".repeat(cols);
}

/**
 * The indent before a plain line of this item: its own indent, then spaces for its marker, and for
 * any marker before it on the line.
 */
function plainIndent(it: Item): string {
  const lead = it.line.text.slice(it.quotes.length, it.markFrom - it.line.from).replace(/\S/g, " ");
  const mark =
    columnOf(it.line.text, it.markFrom - it.line.from) - columnOf(it.line.text, it.quotes.length);
  return lead + " ".repeat(holdCol(it) - mark);
}

/** The last item at the bottom of the lists an item ends in, or the item itself. */
function lastDescendant(node: SyntaxNode): SyntaxNode {
  let n = node;
  for (;;) {
    let list: SyntaxNode | null = n.lastChild;
    while (list?.name === "QuoteMark") list = list.prevSibling;
    const last = isList(list) ? list?.lastChild : null;
    if (last?.name !== "ListItem") return n;
    n = last;
  }
}

/** Whether an item holds a list and then ends in something else. */
const endsPastList = (node: SyntaxNode) =>
  lastDescendant(node).from === node.from &&
  ["BulletList", "OrderedList"].some((l) => node.getChild(l));

/** The item before or after this one in its list, past the quote marks between them in a quote. */
function siblingItem(node: SyntaxNode, forward: boolean): SyntaxNode | null {
  let s = forward ? node.nextSibling : node.prevSibling;
  while (s?.name === "QuoteMark") s = forward ? s.nextSibling : s.prevSibling;
  return s?.name === "ListItem" ? s : null;
}

/**
 * The item straight before this one at its level: in its own list, or, nested, the last of a list of
 * the other kind right above ("1. x" then "- y").
 */
function itemBefore(node: SyntaxNode): SyntaxNode | null {
  const own = siblingItem(node, false);
  if (own || node.parent?.parent?.name !== "ListItem") return own;
  let list = node.parent.prevSibling;
  while (list?.name === "QuoteMark") list = list.prevSibling;
  return isList(list) && list?.lastChild?.name === "ListItem" ? list.lastChild : null;
}

const numberOf = (marker: string) => /^(\d+)([.)])$/.exec(marker);

/** Whether an ordered list counts on by one, item after item. */
function inSequence(state: EditorState, list: SyntaxNode): boolean {
  let prev: number | null = null;
  for (let c = list.firstChild; c; c = c.nextSibling) {
    if (c.name !== "ListItem") continue;
    const m = /^\d+/.exec(state.sliceDoc(c.from, c.from + 10));
    if (!m) return false;
    const n = Number(m[0]);
    if (prev !== null && n !== prev + 1) return false;
    prev = n;
  }
  return true;
}

/** The numbers of the items after `after` in its list, each moved by `by`, if the list counts. */
function renumberAfter(state: EditorState, after: SyntaxNode, by: number): ChangeSpec[] {
  const list = after.parent;
  if (list?.name !== "OrderedList" || !inSequence(state, list)) return [];
  const out: ChangeSpec[] = [];
  for (let c = after.nextSibling; c; c = c.nextSibling) {
    if (c.name !== "ListItem") continue;
    const m = /^\d+/.exec(state.sliceDoc(c.from, c.from + 10));
    if (!m) continue;
    const next = String(Number(m[0]) + by);
    out.push({ from: c.from, to: c.from + m[0].length, insert: next });
    // A number that changes width (9. to 10.) moves where its words start: its own later lines and
    // the items under it move with them, or they would come loose from it (section 3.8).
    const it = next.length !== m[0].length ? itemOf(state, c) : null;
    if (it) out.push(...shiftRest(state, it, m[0].length - next.length));
  }
  return out;
}

/**
 * Re-indent the lines of an item after its first, by `delta` columns fewer (more when negative):
 * its plain lines and the items under it keep the level they are drawn at. A delta can be each line's own.
 */
function shiftRest(
  state: EditorState,
  it: Item,
  delta: number | ((line: number) => number),
  /** The first line to move: the one after the item's first, unless told. */
  first = it.line.number + 1,
): ChangeSpec[] {
  if (delta === 0) return [];
  const out: ChangeSpec[] = [];
  const last = state.doc.lineAt(it.node.to).number;
  for (let n = first; n <= last; n++) {
    const ln = state.doc.line(n);
    const q = quotesLike(it, ln.text);
    const lead = /^[ \t]*/.exec(ln.text.slice(q.length))?.[0] ?? "";
    if (ln.text.slice(q.length + lead.length) === "") continue;
    const cols = indentCols(q, lead);
    const less = typeof delta === "number" ? delta : delta(n);
    if (less === 0) continue;
    const next = Math.max(0, cols - less);
    // In a quote, spaces: a tab there is as wide as the marks before it leave.
    const written = indentFor(next, lead.includes("\t") && !q);
    if (written !== lead)
      out.push({ from: ln.from + q.length, to: ln.from + q.length + lead.length, insert: written });
  }
  return out;
}

/** A line break and the numbered item begun after it, as Enter writes them. */
const NEW_NUMBER = /\n(?:[ \t]*>[ \t]?)*[ \t]*(\d+)[.)][ \t]+(?:\[[^\]\n]\][ \t]+)?$/;

/**
 * What the items whose numbers a change makes wider or narrower (9. to 10.) hold, moved by the same
 * columns, for a change that counts numbers on and leaves the rest: the editor's own Enter in a list
 * (section 3.8; Desk's review, 19 December 2026). So is what follows the cursor in the item Enter
 * parts, when the new item's number is the wider one. Places are those before the change.
 */
export function grownRest(state: EditorState, set: ChangeSet): ChangeSpec[] {
  const out: ChangeSpec[] = [];
  // Two cursors in one item part it twice: what follows moves once.
  const parted = new Set<number>();
  set.iterChanges((from, to, _f, _t, text) => {
    const line = state.doc.lineAt(from);
    const made = NEW_NUMBER.exec(text.toString())?.[1];
    if (made) {
      const it = itemAtLine(state, line) ?? enclosingItem(state, line);
      const was = it && numberOf(it.marker)?.[1];
      if (it && was && made.length > was.length && !parted.has(it.markFrom)) {
        parted.add(it.markFrom);
        out.push(...shiftRest(state, it, (n) => (n > line.number ? was.length - made.length : 0)));
      }
      return;
    }
    const by = to - from - text.length;
    if (by === 0 || !/^\d+$/.test(state.sliceDoc(from, to)) || !/^\d+$/.test(text.toString()))
      return;
    const it = itemAtLine(state, line);
    if (it?.markFrom === from) out.push(...shiftRest(state, it, by));
  }, true);
  return out;
}

/**
 * Whether words written straight under this line would join it: a paragraph or an item's words
 * would take them; a heading, a rule, a fence or a table row would not.
 */
function takesWords(line: Line): boolean {
  const body = line.text.slice(quotesOf(line.text).length);
  if (body.trim() === "") return false;
  return !/^\s{0,3}(?:#{1,6}(?:\s|$)|```|~~~|(?:[-*_][ \t]*){3,}$|\|)/.test(body);
}

/** The column (after the quote marks) where a line of an item starts; null for a blank one. */
function colOf(it: Item, line: Line): number | null {
  const q = quotesLike(it, line.text);
  const lead = /^[ \t]*/.exec(line.text.slice(q.length))?.[0] ?? "";
  return line.text.slice(q.length + lead.length) === "" ? null : indentCols(q, lead);
}

/**
 * The lines of the items straight under an item, all they hold included, each with the column its
 * item starts at; one opened on the item's own line aside.
 */
function underLines(state: EditorState, it: Item): Map<number, number> {
  const out = new Map<number, number>();
  for (let list = it.node.firstChild; list; list = list.nextSibling) {
    if (!isList(list)) continue;
    for (const c of list.getChildren("ListItem")) {
      const first = state.doc.lineAt(c.getChild("ListMark")?.from ?? c.from);
      if (first.number <= it.line.number) continue;
      const last = state.doc.lineAt(c.to).number;
      for (let n = first.number; n <= last; n++) out.set(n, colOf(it, first) ?? 0);
    }
  }
  return out;
}

/** The least column of an item's own lines after its first, those of the items under it aside. */
function ownCol(state: EditorState, it: Item, under: Map<number, number>): number {
  let least = Number.POSITIVE_INFINITY;
  const last = state.doc.lineAt(it.node.to).number;
  for (let n = it.line.number + 1; n <= last; n++)
    if (!under.has(n)) least = Math.min(least, colOf(it, state.doc.line(n)) ?? least);
  return least;
}

/** Whether a line holds words (not blank, nor only quote marks). */
const wordy = (line: Line) => line.text.slice(quotesOf(line.text).length).trim() !== "";

// ---------------------------------------------------------------------------------------------
// Enter on an empty item.

/** Whether an item has nothing after its marker (and box). */
const emptyItem = (it: Item) => it.words >= it.line.to;

/** Enter on an empty item: out one level, or out of the list at the top level. */
export function enterEmpty(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.head);
  const it = itemAtLine(state, line);
  if (!it) return r.head === line.to ? enterUnderWords(state, line) : null;
  if (!emptyItem(it) || r.head !== line.to) return null;
  const br = state.lineBreak;
  const list = it.node.parent;
  const up = list?.parent;
  if (up?.name === "ListItem") {
    // Out one level: an item of the list above, at its marker (a bullet under numbers becomes the
    // next number); the numbers after it there count on.
    const parent = itemOf(state, up);
    if (!parent) return null;
    const n = numberOf(parent.marker);
    const marker = n ? `${Number(n[1]) + 1}${n[2]}` : parent.marker;
    const gap = state.sliceDoc(parent.markTo, parent.content) || " ";
    const lead = parent.line.text.slice(parent.quotes.length, parent.markFrom - parent.line.from);
    const insert = `${lead}${marker}${gap}${it.task ? "[ ] " : ""}`;
    const from = line.from + it.quotes.length;
    const changes: ChangeSpec[] = [{ from, to: line.to, insert }];
    // The item's own items come out a level with it, staying under it.
    const newCol = columnOf(`${lead}${marker}${gap}`, lead.length + marker.length + gap.length);
    changes.push(...shiftRest(state, it, contentCol(it) - newCol));
    if (n) changes.push(...renumberAfter(state, up, 1));
    const set = state.changes(changes);
    return {
      changes: set,
      selection: { anchor: set.mapPos(from) + insert.length },
      userEvent: "input",
      scrollIntoView: true,
      effects: sayLevel.of(null),
    };
  }
  // At the top level: the line becomes an empty plain line, kept apart from the list above by a
  // blank line, and from words below by another; between two items the list splits there.
  const blank = it.quotes.trimEnd();
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const nextItem = siblingItem(it.node, true);
  const numbered = !!numberOf(it.marker);
  // Below: a blank line before words that would join the new line, or (numbered) before the
  // rest of a split list, since a number other than 1 cannot follow words straight away.
  const below = !!next && wordy(next) && (!nextItem || numbered);
  const insert = `${blank}${br}${it.quotes}${below ? `${br}${blank}` : ""}`;
  const changes: ChangeSpec[] = [{ from: line.from, to: line.to, insert }];
  // The item's own items, if it has any, become a list of their own at the top level, after the
  // blank line below the new line, rather than code or words of the item above.
  // Each from where it starts: one further in than the others would go under the item above instead.
  const under = underLines(state, it);
  const own = ownCol(state, it, under);
  changes.push(...shiftRest(state, it, (n) => under.get(n) ?? own));
  if (nextItem && numbered) changes.push(...renumberAfter(state, it.node, -1));
  const set = state.changes(changes);
  return {
    changes: set,
    // A line break is one place in the document, however the file writes it.
    selection: { anchor: set.mapPos(line.from, -1) + blank.length + 1 + it.quotes.length },
    userEvent: "input",
    scrollIntoView: true,
    effects: [left.of(true), sayLevel.of(null)],
  };
}

/**
 * An empty nested item straight under an item's words, which Markdown reads as the words'
 * underline (`1. a\n\t- `, section 3.1, found in step 0): Enter there goes out a level all the
 * same, to the item it sits in.
 */
function enterUnderWords(state: EditorState, line: Line): TransactionSpec | null {
  const m = /^((?:[ \t]*>[ \t]?)*)[ \t]+(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]\])?[ \t]*$/.exec(
    line.text,
  );
  if (!m || line.number < 2) return null;
  let up: SyntaxNode | null = syntaxTree(state).resolveInner(line.from + (m[1]?.length ?? 0), 1);
  // Only an underline of an item's words; never a line of code or HTML inside an item.
  while (up && up.name !== "ListItem") {
    if (/Code|HTML|Comment/.test(up.name)) return null;
    up = up.parent;
  }
  const parent = up && itemOf(state, up);
  if (!parent || parent.line.number >= line.number) return null;
  const n = numberOf(parent.marker);
  const marker = n ? `${Number(n[1]) + 1}${n[2]}` : parent.marker;
  const gap = state.sliceDoc(parent.markTo, parent.content) || " ";
  const lead = parent.line.text.slice(parent.quotes.length, parent.markFrom - parent.line.from);
  const task = /\[[ xX]\]/.test(line.text) ? "[ ] " : "";
  const insert = `${lead}${marker}${gap}${task}`;
  const from = line.from + (m[1]?.length ?? 0);
  const changes: ChangeSpec[] = [{ from, to: line.to, insert }];
  if (n && up) changes.push(...renumberAfter(state, up, 1));
  const set = state.changes(changes);
  return {
    changes: set,
    selection: { anchor: set.mapPos(from) + insert.length },
    userEvent: "input",
    scrollIntoView: true,
    effects: sayLevel.of(null),
  };
}

/** Set on the Enter that left a list: a Backspace straight after it undoes that Enter. */
const left = StateEffect.define<boolean>();
const justLeft = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) =>
    tr.effects.some((e) => e.is(left)) ? true : tr.docChanged || tr.selection ? false : v,
});

// ---------------------------------------------------------------------------------------------
// Backspace at an item's words start.

/**
 * Whether an item has words of its own on a later line (a paragraph under it, not its items). In a
 * quote the next line's `>` is a child of the item too, and no words (E's review).
 */
function wordsLater(it: Item): boolean {
  for (let c = it.node.firstChild; c; c = c.nextSibling)
    // A task's words are one piece from its box on: they may start on the first line and go on.
    if (c.to > it.line.to && !isList(c) && c.name !== "QuoteMark" && c.name !== "ListMark")
      return true;
  return false;
}

/** Whether another item is opened on an item's own line ("- - x"). */
function opensItem(it: Item): boolean {
  const c = it.node.getChild("ListMark")?.nextSibling ?? null;
  return isList(c) && !!c && c.from <= it.line.to;
}

/** How many items an item sits in, itself counted. */
function depthOf(node: SyntaxNode): number {
  let deep = 0;
  for (let n: SyntaxNode | null = node; n; n = n.parent) if (n.name === "ListItem") deep++;
  return deep;
}

/** Whether another item is opened on at most white space, or an item opened on its line. */
const noWords = (state: EditorState, it: Item) =>
  !wordsLater(it) && (state.sliceDoc(it.words, it.line.to).trim() === "" || opensItem(it));

/** A line that starts an item. */
const STARTS_ITEM = /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]|$)/;

interface Kept {
  /** How deep each item is and where the marker of the one it sits in is, by where its marker is. */
  items: Map<number, { depth: number; under: number }>;
  /** Where each rule drawn across the page is. */
  rules: Set<number>;
  /** How many blocks of indented code there are, and how many headings by a line under words. */
  code: number;
  underlined: number;
}

/**
 * The items, rules and indented code between two places. An item is known by its marker, not where
 * it starts: the parser begins a nested one part of the way through its indent.
 */
function readBlocks(tree: Tree, from: number, to: number): Kept {
  const out: Kept = { items: new Map(), rules: new Set(), code: 0, underlined: 0 };
  const open: number[] = [];
  tree.iterate({
    from,
    to,
    mode: IterMode.IgnoreMounts,
    enter: (n) => {
      if (n.name === "ListItem") open.push(n.node.getChild("ListMark")?.from ?? -1);
      // One that starts before them can end in them.
      else if (n.name.startsWith("SetextHeading")) out.underlined++;
      else if (n.from < from) return;
      else if (n.name === "ListMark")
        out.items.set(n.from, { depth: open.length, under: open.at(-2) ?? -1 });
      else if (n.name === "HorizontalRule") out.rules.add(n.from);
      else if (n.name === "CodeBlock") out.code++;
    },
    leave: (n) => {
      if (n.name === "ListItem") open.pop();
    },
  });
  return out;
}

/** The note read again after a change, down to `to`: what did not change is taken as it was read. */
function readAgain(
  parser: Parser,
  was: Tree,
  before: Text,
  set: ChangeSet,
  doc: Text,
  to: number,
): Tree {
  const changed: ChangedRange[] = [];
  set.iterChangedRanges((fromA, toA, fromB, toB) => changed.push({ fromA, toA, fromB, toB }));
  const fragments = TreeFragment.applyChanges(
    TreeFragment.addTree(was, [], was.length < before.length),
    changed,
  );
  const parse = parser.startParse(new DocInput(doc), fragments);
  if (to < doc.length) parse.stopAt(to);
  for (;;) {
    const tree = parse.advance();
    if (tree) return tree;
  }
}

/** How many quotes a place is in. */
function quotesAt(tree: Tree, at: number): number {
  let deep = 0;
  for (let n: SyntaxNode | null = tree.resolveInner(at, 1); n; n = n.parent)
    if (n.name === "Blockquote") deep++;
  return deep;
}

/** The end of the heading a place is in, when it is one by the line under it. */
function underlinedTo(tree: Tree, at: number): number | null {
  for (let n: SyntaxNode | null = tree.resolveInner(at, -1); n; n = n.parent)
    if (n.name.startsWith("SetextHeading")) return n.to;
  return null;
}

/** The state with the list the cursor is in read to its end: a long note is read a part at a time. */
function readPastList(state: EditorState): EditorState {
  const line = state.doc.lineAt(state.selection.main.head);
  let now = state;
  for (let to = line.to + 4000; ; to *= 2) {
    const tree = syntaxTree(now);
    if (tree.length >= state.doc.length) return now;
    let top: SyntaxNode = tree.resolveInner(line.to, -1);
    while (top.parent?.parent) top = top.parent;
    if (tree.length > line.to && top.to < tree.length && top.nextSibling?.nextSibling) return now;
    if (!ensureSyntaxTree(now, Math.min(state.doc.length, to), 100)) return now;
    // A change of nothing takes in what was read.
    now = now.update({ filter: false }).state;
    if (to >= state.doc.length) return now;
  }
}

/**
 * Backspace at an item's words start: one layer of marker goes, never a level (decision L1). What
 * the key would leave is read again before it is done, and every other item must still be one, at
 * the level it had: plain words swallow an item after them that is empty or starts at a number other
 * than 1, and turn into a heading over an empty "-" or a rule. Such a line is kept apart by a blank
 * one; if that is not enough, or words would become code, the empty item above goes instead
 * (`overEmpty`), so the key is never dead under one (rule 15). One check for the whole kind, instead
 * of a case for each shape of list (Gemini's reviews and Desk, 14 December 2026).
 */
export function backspaceLayer(from: EditorState): TransactionSpec | null {
  const state = readPastList(from);
  const spec = layerOff(state);
  const item = itemAtLine(state, state.doc.lineAt(state.selection.main.head));
  if (!spec || !item) return spec;
  const safe = keepsItems(state, item, spec, item.markFrom);
  if (safe) return safe;
  const over = overEmpty(state, item);
  return (over && keepsItems(state, item, over.spec, over.gone)) ?? {};
}

/**
 * The change, with blank lines where a line after it needs one to stay what it is; null when it does
 * nothing, or when an item but the one whose marker is at `gone` would be lost or change level (the
 * item's own items may come out a level with it).
 */
function keepsItems(
  state: EditorState,
  item: Item,
  spec: TransactionSpec,
  gone: number,
): TransactionSpec | null {
  const parser = state.facet(language)?.parser;
  if (!spec.changes) return null;
  if (!parser) return spec;
  // The change reaches no further than the block after the list it is in.
  let top: SyntaxNode = item.node;
  while (top.parent?.parent) top = top.parent;
  const to = state.doc.lineAt(Math.min(state.doc.length, (top.nextSibling ?? top).to)).to;
  const was = ensureSyntaxTree(state, to, 100) ?? syntaxTree(state);
  let set = state.changes(spec.changes);
  let from = item.line.from;
  set.iterChangedRanges((a) => {
    from = Math.min(from, a);
  });
  // The whole line: a marker before the change on it can be lost too ("- --" is a rule).
  from = state.doc.lineAt(from).from;
  const before = readBlocks(was, from, to);
  const quoted = quotesAt(was, item.words);
  let caret = (spec.selection as { anchor: number } | undefined)?.anchor ?? set.mapPos(item.words);
  for (let tries = 0; tries < 4; tries++) {
    const doc = set.apply(state.doc);
    const end = set.mapPos(to, 1);
    const again = readAgain(parser, was, state.doc, set, doc, end);
    const after = readBlocks(again, set.mapPos(from, -1), end);
    const lost: number[] = [];
    let moved = false;
    type Place = { depth: number; under: number };
    const strayed = (then: Place, now: Place) =>
      then.under !== gone && then.under >= 0 && now.under !== set.mapPos(then.under, 1);
    for (const [at, then] of before.items) {
      if (at === gone) continue;
      const now = after.items.get(set.mapPos(at, 1));
      if (!now) lost.push(set.mapPos(at, 1));
      else if (at > item.markFrom && at < item.node.to) {
        if (now.depth > then.depth || strayed(then, now)) moved = true;
      } else if (now.depth !== then.depth || strayed(then, now)) moved = true;
    }
    for (const at of before.rules)
      if (!after.rules.has(set.mapPos(at, 1))) lost.push(set.mapPos(at, 1));
    // The words must not join a quote above, nor be a heading with a line above or under them (a
    // line of dashes or equals signs underlines what is over it).
    const own = doc.lineAt(caret);
    if (lost.length === 0 && !emptyItem(item)) {
      if (after.underlined > before.underlined) {
        const line = doc.lineAt(underlinedTo(again, own.to) ?? own.to);
        lost.push(Math.max(own.from, line.from));
      } else if (quotesAt(again, caret) > quoted) lost.push(own.from);
    }
    // Reading never lets a list that starts empty, or not at 1, straight after words, though the
    // editor's parser does inside another list.
    const next = [...before.items.keys()].find((at) => at >= item.node.to && at !== gone);
    if (next !== undefined && lost.length === 0) {
      const line = doc.lineAt(set.mapPos(next, 1));
      const mark = set.mapPos(next, 1) - line.from;
      const above = line.number > 1 ? doc.line(line.number - 1) : null;
      if (
        above &&
        takesWords(above) &&
        (above.number === own.number || !STARTS_ITEM.test(above.text)) &&
        columnOf(line.text, mark) >= columnOf(own.text, caret - own.from) &&
        !/^(?:[-*+]|1[.)])[ \t]+\S/.test(line.text.slice(mark))
      )
        lost.push(line.from);
    }
    if (lost.length === 0) {
      if (moved || after.code > before.code) return null;
      return tries === 0 ? spec : { ...spec, changes: set, selection: { anchor: caret } };
    }
    const line = doc.lineAt(Math.min(...lost));
    if (line.number === 1 || line.to < caret || !wordy(doc.line(line.number - 1))) return null;
    const apart = quotesLike(item, line.text).trimEnd();
    const blank = { from: line.from, insert: `${apart}${state.lineBreak}` };
    // An item opened on the key's own line ("- 1.") needs it above the line the cursor is on.
    if (line.from <= caret) caret += apart.length + 1;
    set = set.compose(ChangeSet.of(blank, doc.length, state.lineBreak));
  }
  return null;
}

/**
 * Backspace where no marker can go without an item losing its level, with an empty item straight
 * above: the empty one goes. Its parent, or one opened on another item's line: the words take its
 * place and its marker (never its box: they were no task), and the items under them come along. Any
 * other: its line goes. `gone` is where the marker that goes is.
 */
function overEmpty(state: EditorState, it: Item): { spec: TransactionSpec; gone: number } | null {
  const prev = itemBefore(it.node);
  const parent = it.node.parent?.parent;
  const node = prev ? lastDescendant(prev) : parent?.name === "ListItem" ? parent : null;
  const above = node && anyItem(state, node);
  if (!above || !noWords(state, above) || above.line.number >= it.line.number) return null;
  // Words between them are another item's, and would go with it.
  for (let n = above.line.number + 1; n < it.line.number; n++)
    if (wordy(state.doc.line(n))) return null;
  // One opened on another item's line ("- - ") has no line of its own: its place is taken too.
  const lead = state.sliceDoc(above.line.from + above.quotes.length, above.markFrom);
  const changes: ChangeSpec[] = [];
  let gone = above.markFrom;
  if (prev && lead.trim() === "") {
    changes.push({ from: above.line.from, to: it.line.from });
    if (numberOf(above.marker)) changes.push(...renumberAfter(state, above.node, -1));
  } else if (prev && depthOf(above.node) > depthOf(it.node)) {
    // Deeper than the words are: only it goes, and the item it was opened on stays, empty.
    changes.push({ from: above.markFrom, to: above.line.to });
  } else {
    gone = it.markFrom;
    changes.push({ from: above.markTo, to: it.words, insert: " " });
    const mark = above.markTo - above.line.from;
    const hold =
      columnOf(above.line.text, mark) - columnOf(above.line.text, above.quotes.length) + 1;
    changes.push(...shiftRest(state, it, holdCol(it) - hold));
    const list = it.node.parent;
    if (numberOf(it.marker) && list && inSequence(state, list))
      changes.push(...renumberAfter(state, it.node, -1));
  }
  const set = state.changes(changes);
  return {
    spec: {
      changes: set,
      selection: { anchor: set.mapPos(it.words, 1) },
      userEvent: "delete.backward",
      scrollIntoView: true,
    },
    gone,
  };
}

/** The change itself, before what it leaves is read again. */
function layerOff(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.head);
  const it = itemAtLine(state, line);
  if (!it) return joinPlainBack(state, line, r.head) ?? paragraphOut(state, line, r.head);
  if (r.head !== it.words || it.task) return null;
  const br = state.lineBreak;
  const prev = itemBefore(it.node);
  const list = it.node.parent;
  const parentNode = list?.parent?.name === "ListItem" ? list.parent : null;
  // The parent's words on a line above this one (not an item opened on the same line, "- - ").
  const parentAbove = parentNode && state.doc.lineAt(parentNode.from).number < line.number;
  // An empty item: the whole line goes, the caret to the end of the line above. Its own items, if
  // it has any and an item above, stay at their level under that item; the first item of a nested
  // list has none above, so its items come up a level under the parent, as when its words go (3 December 2026: left as an empty plain line of the parent, it was a blank line that loosened
  // the list, a tall gap above its items and another below them). One with a paragraph under it is
  // not empty: that would join the words above (Gemini's review, 14 December 2026).
  if (emptyItem(it) && !wordsLater(it) && (it.node.to <= line.to || prev || parentAbove)) {
    // The note's first line, or the first under its properties (whose closing --- a join would
    // break, so the key did nothing: 19 November 2026): only the marker goes.
    if (line.number === 1 || line.from === propertiesEnd(state))
      return { changes: { from: line.from + it.quotes.length, to: line.to }, userEvent: "delete" };
    // A line break is one place in the document, however the file writes it.
    const changes: ChangeSpec[] = [{ from: line.from - 1, to: line.to }];
    const above = prev
      ? anyItem(state, prev)
      : parentAbove && parentNode
        ? anyItem(state, parentNode)
        : null;
    if (above) changes.push(...shiftRest(state, it, holdCol(it) - holdCol(above)));
    if (numberOf(it.marker)) changes.push(...renumberAfter(state, it.node, -1));
    return {
      changes,
      selection: { anchor: line.from - 1 },
      userEvent: "delete.backward",
      scrollIntoView: true,
    };
  }
  // An item opened on this line comes under the item before, as its words would, not any deeper.
  let holderNode = prev ? (opensItem(it) ? prev : lastDescendant(prev)) : parentNode;
  // An empty item cannot hold the words as a plain line: they would read as its own words, so a
  // task's words seemed to join the empty task above (28 November 2026). The nearest item
  // they sit in that has words holds them, kept apart by a blank line (an item above them that
  // they do not sit in cannot: the empty items stand between); with none, they leave the list as
  // a paragraph.
  let pastEmpty = false;
  while (holderNode) {
    const h = anyItem(state, holderNode);
    if (!h || !noWords(state, h) || (opensItem(it) && opensItem(h))) break;
    pastEmpty = true;
    const up = holderNode.parent?.parent;
    holderNode = up?.name === "ListItem" ? up : null;
  }
  const from = line.from + it.quotes.length;
  const changes: ChangeSpec[] = [];
  /** The items after it: a numbered list counts on. */
  const rest = () => {
    if (siblingItem(it.node, true) && numberOf(it.marker) && list && inSequence(state, list))
      changes.push(...renumberAfter(state, it.node, -1));
  };
  /** Where the caret goes: after this many places from `start`, in the text after the change. */
  let start = from;
  let anchorShift: number;
  if (holderNode) {
    // The words become a plain line of the item straight above them in reading order.
    const holder = anyItem(state, holderNode);
    if (!holder) return null;
    const plain = plainIndent(holder);
    // After a quote mark with no space (">- a"), the first space would be the mark's own.
    const indent = plain && it.quotes && !/[ \t]$/.test(it.quotes) ? ` ${plain}` : plain;
    // Apart by a blank line, unless the line above is already one (a loose list).
    // So too under a quote inside that item, whose words would take these as their own.
    const over = line.number > 1 ? state.doc.line(line.number - 1) : null;
    const quoted = !!over && quotesOf(over.text).length > quotesLike(it, over.text).length;
    // And under a paragraph that ends that item, after a list of its own.
    const ended = !!prev && endsPastList(holderNode);
    // And under a table: straight under its rows, they would be one more (Desk's review, 19 December 2026).
    const tabled = !!over && blockOf(state, over)?.name === "Table";
    const blanked = tabled || (!!over && (pastEmpty || quoted || ended) && takesWords(over));
    if (blanked) {
      // A blank line first (in a quote, a quoted one), then the words at the holder's indent.
      const blank = it.quotes.trimEnd();
      changes.push({ from: line.from, to: it.words, insert: `${blank}${br}${it.quotes}${indent}` });
      start = line.from;
    } else changes.push({ from, to: it.words, insert: indent });
    // The items under it keep the level they are drawn at: beside the items under the item above
    // when there is one (not under the last of them), else under the parent; past empty items, never
    // deeper than the words themselves, or they would lose their bullets.
    const above = prev ? anyItem(state, prev) : null;
    const level = Math.min(holdCol(holder), above ? holdCol(above) : holdCol(holder));
    let less = holdCol(it) - level;
    // Items indented further than they need (a tab) would come under the holder instead.
    const first = underLines(state, it).values().next().value ?? 0;
    if (level < holdCol(holder) && first - less >= holdCol(holder)) less = first - level;
    changes.push(...shiftRest(state, it, less));
    if (pastEmpty) rest();
    else if (numberOf(it.marker)) changes.push(...renumberAfter(state, it.node, -1));
    anchorShift = (blanked ? it.quotes.trimEnd().length + 1 + it.quotes.length : 0) + indent.length;
  } else {
    // The first item of a top-level list, or of a list under empty items: the words become a
    // paragraph.
    const above = line.number > 1 ? state.doc.line(line.number - 1) : null;
    // Kept apart from words above by a blank line: in a quote, a quoted one (the line's own quote
    // marks written once, the blank line's trimmed). A quote under words outside it starts anew.
    const marks = (text: string) => text.split(">").length;
    if (above && takesWords(above) && marks(quotesLike(it, above.text)) === marks(it.quotes)) {
      const blank = it.quotes.trimEnd();
      changes.push({ from: line.from, to: it.words, insert: `${blank}${br}${it.quotes}` });
      start = line.from;
      // A line break is one place in the document, however the file writes it.
      anchorShift = blank.length + 1 + it.quotes.length;
    } else {
      changes.push({ from, to: it.words });
      anchorShift = 0;
    }
    changes.push(...shiftRest(state, it, holdCol(it)));
    // The rest of the list still reads as a list: a numbered one counts from where it started,
    // and one that would start at a number other than 1 is kept apart from the words by a blank.
    rest();
  }
  const set = state.changes(changes);
  return {
    changes: set,
    selection: { anchor: set.mapPos(start, -1) + anchorShift },
    userEvent: "delete.backward",
    scrollIntoView: true,
  };
}

/** The quote marks and white space before a line's words. */
const leadOf = (text: string) => /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(text)?.[0] ?? "";

/**
 * Backspace before the words of a line of fenced code in an item (Desk's review, 19 December 2026):
 * the code's own indent goes first, a step at a time; then a blank line above, or the line joins
 * the one above. No further out than the fence: past it, the code would leave the item. Never onto
 * the opening fence, whose language it would become: before words on the first line the key does
 * nothing, and an empty first line goes, the cursor at the fence's end. Null where the cursor is elsewhere on the line.
 */
function codeBack(
  state: EditorState,
  line: Line,
  head: number,
  code: SyntaxNode,
): TransactionSpec | null {
  // Every quote the code is in, one inside its item too; more marks are the code's own.
  let deep = 0;
  for (let n = code.parent; n; n = n.parent) if (n.name === "Blockquote") deep++;
  const marks = new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${deep}}`);
  const quotes = (text: string) => marks.exec(text)?.[0] ?? "";
  const q = quotes(line.text);
  const ws = /^[ \t]*/.exec(line.text.slice(q.length))?.[0] ?? "";
  if (head !== line.from + q.length + ws.length) return null;
  const gone = (from: number, to: number, anchor = from): TransactionSpec => ({
    changes: { from, to },
    selection: { anchor },
    userEvent: "delete.backward",
    scrollIntoView: true,
  });
  const { open } = fenceLines(state, code);
  const first = state.doc.line(open);
  // Its quotes, past an item's marker before one of them too ("- > ```").
  const base = /^.*>[ \t]?/.exec(first.text.slice(0, code.from - first.from))?.[0].length ?? 0;
  const fence = columnOf(first.text, code.from - first.from) - columnOf(first.text, base);
  const cols = (n: number) => columnOf(line.text, q.length + n) - columnOf(line.text, q.length);
  if (cols(ws.length) > fence) {
    let keep = ws.length - 1;
    // Spaces back to where a tab would stop, as the editor's own key.
    if (ws.endsWith(" "))
      while (keep > 0 && ws[keep - 1] === " " && cols(keep) > fence && (cols(keep) - fence) % 4)
        keep--;
    // A tab that crosses the fence's column leaves the spaces up to it.
    const at = line.from + q.length + keep;
    const left = Math.max(0, fence - cols(keep));
    return {
      ...gone(at, head, at + left),
      changes: { from: at, to: head, insert: " ".repeat(left) },
    };
  }
  const above = state.doc.line(line.number - 1);
  // The line after may be anything while the block is empty or not closed: the next item, say.
  if (above.number === open) return wordy(line) ? {} : gone(above.to, line.to);
  if (!above.text.slice(quotes(above.text).length).trim())
    return gone(above.from, line.from, head - (line.from - above.from));
  return gone(above.to, head);
}

/**
 * Backspace at the start of a plain line of an item: it joins the line above in one press, its
 * indent going with the line break (section 3.4). An ordinary Backspace would spend a press on each
 * column of an indent nobody sees, the words not moving until the last (try, 11 November 2026).
 */
function joinPlainBack(state: EditorState, line: Line, head: number): TransactionSpec | null {
  const lead = leadOf(line.text);
  if (line.number === 1 || lead.length === 0 || head !== line.from + lead.length) return null;
  const above = state.doc.line(line.number - 1);
  if (inItem(state, line)) {
    const here = blockOf(state, line);
    if (here?.name === "FencedCode") {
      // A fence stays the item's: its indent gone, the code and what follows would leave the item.
      return fenceLine(state, here, line) ? {} : codeBack(state, line, head, here);
    }
    // And no words go onto a closing fence, a heading or a table's row: they would be lost in it.
    // The key does nothing there (Desk's review, 19 December 2026), but between the lines of one
    // underlined heading, which stays one.
    const over = wordy(above) ? blockOf(state, above) : null;
    const same = over?.name.startsWith("Setext") && over.from === here?.from && line.to < over.to;
    // An empty line has no words to lose, and goes; but one under a table keeps the words after it
    // from being a row.
    const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
    const marks = (text: string) => leadOf(text).split(">").length;
    const parts =
      over?.name === "Table" &&
      next &&
      wordy(next) &&
      !itemAtLine(state, next) &&
      marks(next.text) === marks(above.text) &&
      !/^(?:#{1,6}[ \t]|`{3}|~{3})/.test(next.text.slice(leadOf(next.text).length));
    if (over && !same && (wordy(line) || parts)) return {};
  }
  if (!wordy(above)) return null;
  // An empty plain line (only its indent) is no part of the item in the syntax tree: the line
  // above says whether it is one.
  if (!inItem(state, line) && (wordy(line) || !(itemAtLine(state, above) || inItem(state, above))))
    return null;
  return {
    changes: { from: above.to, to: head },
    selection: { anchor: above.to },
    userEvent: "delete.backward",
    scrollIntoView: true,
  };
}

/**
 * Backspace at the start of a paragraph of an item, a blank line above it: the paragraph comes out of
 * the item, and what follows it there comes along by the same columns. Left where it was, a list
 * under the paragraph stood four columns in with no item to hold it, which is code (19 December
 * 2026: the second press on a parent bullet's words).
 */
function paragraphOut(state: EditorState, line: Line, head: number): TransactionSpec | null {
  const lead = leadOf(line.text);
  if (line.number === 1 || !wordy(line) || head !== line.from + lead.length) return null;
  if (wordy(state.doc.line(line.number - 1))) return null;
  const it = enclosingItem(state, line);
  if (!it) return null;
  const q = quotesLike(it, line.text);
  // Words of a quote inside the item are the quote's, not a paragraph of the item.
  if (quotesOf(line.text).length > q.length) return null;
  const indent = line.text.slice(q.length, lead.length);
  const cols = indentCols(q, indent);
  // Indented further than words may be: it is code, and its indent its own.
  if (cols < holdCol(it) || cols - holdCol(it) > 3) return null;
  // A paragraph of the item's own, beginning here: never a line of code or HTML in it.
  let p: SyntaxNode | null = syntaxTree(state).resolveInner(head, 1);
  while (p && p.name !== "Paragraph") p = p.parent;
  if (p?.from !== head || p.parent?.from !== it.node.from) return null;
  const up = it.node.parent?.parent;
  const outer = up?.name === "ListItem" ? anyItem(state, up) : null;
  const to = outer ? holdCol(outer) : 0;
  const written = indentFor(to, indent.includes("\t") && !q);
  // By the item's own indent, not the paragraph's: one written deeper would take them a level too far.
  const rest = shiftRest(state, it, holdCol(it) - to, line.number + 1);
  const spec: TransactionSpec = {
    changes: [{ from: line.from + q.length, to: head, insert: written }, ...rest],
    selection: { anchor: line.from + q.length + written.length },
    userEvent: "delete.backward",
    scrollIntoView: true,
  };
  // The items after it stay items: a "2." straight under its words would be words too.
  const kept = keepsItems(state, it, spec, it.markFrom);
  // With nothing after it to keep, the editor's own Backspace does it.
  if (rest.length === 0 && (!kept || kept === spec)) return null;
  return kept ?? spec;
}

/**
 * How much a change that takes this item's marker harms what is around it: the other items no longer
 * read as items, and the new blocks of indented code. The note is read again with the change in it,
 * down to the end of the block after the list.
 */
function harmOf(state: EditorState, it: Item, set: ChangeSet): number {
  const parser = state.facet(language)?.parser;
  if (!parser) return 0;
  let top: SyntaxNode = it.node;
  while (top.parent?.parent) top = top.parent;
  const to = state.doc.lineAt(Math.min(state.doc.length, (top.nextSibling ?? top).to)).to;
  const was = ensureSyntaxTree(state, to, 100) ?? syntaxTree(state);
  const end = set.mapPos(to, 1);
  const again = readAgain(parser, was, state.doc, set, set.apply(state.doc), end);
  const before = readBlocks(was, it.line.from, to);
  const after = readBlocks(again, set.mapPos(it.line.from, -1), end);
  let harm = Math.max(0, after.code - before.code);
  for (const at of before.items.keys())
    if (at !== it.markFrom && !after.items.has(set.mapPos(at, 1))) harm++;
  return harm;
}

/**
 * A deletion that takes an item's marker any other way than Backspace before its words: Cmd- or
 * Alt-Backspace there, or the marker selected and deleted or cut. Only where other items would be read
 * as code or words, as those under it left indented with no item to hold them (19 December 2026):
 * they come out as by Backspace. Any other deletion is as it was asked.
 */
const markerTaken = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("delete")) return tr;
  const state = tr.startState;
  let from = -1;
  let to = -1;
  let only = true;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (from >= 0 || inserted.length > 0) only = false;
    from = fromA;
    to = toA;
  });
  if (!only || from < 0) return tr;
  const line = state.doc.lineAt(from);
  // The whole line with its line break too, as a cut with nothing selected takes it.
  const lineToo = from === line.from && to === line.to + 1;
  if (to > line.to && !lineToo) return tr;
  const it = itemAtLine(state, line);
  // With the source shown, a marker is text like any other.
  if (!it || from > it.markFrom || to < it.markTo || sourceAt(state, it.markFrom)) return tr;
  const harm = harmOf(state, it, tr.changes);
  if (harm === 0) return tr;
  const isolate = tr.annotation(isolateHistory);
  const kept = keep(tr);
  const instead = (changes: ChangeSpec, anchor: number): TransactionSpec | typeof tr => {
    const set = state.changes(changes);
    if (harmOf(state, it, set) >= harm) return tr;
    return {
      ...kept,
      annotations: [
        ...((kept.annotations as Annotation<unknown>[]) ?? []),
        ...(isolate ? [isolateHistory.of(isolate)] : []),
      ],
      changes: set,
      selection: { anchor },
      scrollIntoView: true,
    };
  };
  // What is left of the line: nothing when only its hidden ids are, which go with the words.
  const ids = [blockIdIn(state, line.to)?.from, hiddenIdentityAt(state, line.to)?.from];
  const wordsEnd = Math.min(line.to, ...ids.filter((at) => at !== undefined));
  if (to < wordsEnd && state.sliceDoc(to, wordsEnd).trim()) {
    // What is taken with the marker first (a task's box, some of the words and the space left before
    // the rest); then the marker by the key's rule.
    const gap =
      to > it.words ? (/^[ \t]*/.exec(line.text.slice(to - line.from))?.[0].length ?? 0) : 0;
    const words = state.changes({ from: it.content, to: Math.max(to + gap, it.words) });
    const plain = state.update({
      changes: words,
      selection: { anchor: it.content },
      filter: false,
    }).state;
    const spec = backspaceLayer(plain);
    if (!spec?.changes) return tr;
    const at = (spec.selection as { anchor: number } | undefined)?.anchor ?? it.markFrom;
    return instead(words.compose(plain.changes(spec.changes)), at);
  }
  // All its words went too: the items under it take its marker's place, the numbers after it counting
  // on. A line left empty keeps its indent, or the items after it in the same item would have none to sit in.
  const column = (at: number) => columnOf(line.text, at - line.from);
  const stood = column(it.markFrom) - column(line.from + it.quotes.length);
  const items = underLines(state, it);
  const under = Math.min(items.values().next().value ?? Infinity, ownCol(state, it, items));
  if (under === Infinity) return tr;
  const start = lineToo ? line.from : it.markFrom;
  const list = it.node.getChild("OrderedList");
  const more = list ? list.getChildren("ListItem").length - 1 : -1;
  return instead(
    [
      { from: start, to: lineToo ? to : line.to },
      ...shiftRest(state, it, under - stood),
      ...(numberOf(it.marker) && more !== 0 ? renumberAfter(state, it.node, more) : []),
    ],
    start,
  );
});

// ---------------------------------------------------------------------------------------------
// Delete at the end of an item's words; Shift-Enter.

/** Delete at an item's end with an item, or a plain line of an item, below: its words join this line. */
export function deleteJoin(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.head);
  if (r.head !== line.to || line.number >= state.doc.lines) return null;
  const here = itemAtLine(state, line) ?? enclosingItem(state, line);
  if (!here) return null;
  const next = state.doc.line(line.number + 1);
  const below = itemAtLine(state, next);
  if (!below) {
    // A plain line of an item below: its words join this line, its indent going with the line
    // break in one press, as Backspace at its start does.
    const lead = leadOf(next.text);
    if (lead.length === 0 || !wordy(line) || !wordy(next) || !inItem(state, next)) return null;
    return {
      changes: { from: line.to, to: next.from + lead.length },
      selection: { anchor: line.to },
      userEvent: "delete.forward",
    };
  }
  const changes: ChangeSpec[] = [{ from: line.to, to: below.words }];
  // The items under the joined one become items under this one, at their own level.
  changes.push(...shiftRest(state, below, contentCol(below) - contentCol(here)));
  if (numberOf(below.marker)) changes.push(...renumberAfter(state, below.node, -1));
  return { changes, selection: { anchor: line.to }, userEvent: "delete.forward" };
}

/** The item a plain line belongs to, if any. */
function enclosingItem(state: EditorState, line: Line): Item | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1); n; n = n.parent)
    if (n.name === "ListItem") return itemOf(state, n);
  return null;
}

/** Whether a line is a plain line inside a list item. */
function inItem(state: EditorState, line: Line): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1); n; n = n.parent)
    if (n.name === "ListItem") return true;
  return false;
}

/** Shift-Enter in an item: a plain line of the item, under its words, with no marker. */
export function plainLine(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.from);
  const it = itemAtLine(state, line);
  let indent: string;
  if (it) {
    if (r.from < it.words) return null;
    indent = it.quotes + plainIndent(it);
  } else if (inItem(state, line)) {
    indent = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line.text)?.[0] ?? "";
  } else return null;
  const insert = state.lineBreak + indent;
  return {
    changes: { from: r.from, to: r.to, insert },
    // A line break is one place in the document, however the file writes it.
    selection: { anchor: r.from + 1 + indent.length },
    userEvent: "input",
    scrollIntoView: true,
  };
}

// ---------------------------------------------------------------------------------------------

/** A key's list rule for one cursor: the change, or null to leave the key to the editor. */
type Rule = (s: EditorState, view?: EditorView) => TransactionSpec | null;
/** What a key does anywhere, as a CodeMirror command. */
type Plain = (target: EditorView) => boolean;

/** Where a cursor ends up after one cursor's rule, in the text after that rule's change alone. */
function headAfter(spec: TransactionSpec, changes: ChangeSet, was: number): number {
  const sel = spec.selection;
  if (sel instanceof EditorSelection) return sel.main.head;
  if (sel) return sel.head ?? sel.anchor;
  return changes.mapPos(was, 1);
}

/**
 * The rule for several cursors (docs/list-writing-plan.md, section 3.4): each cursor where the rule
 * applies takes it, each other cursor does what the key does anywhere (`plain`), all as one change
 * and one undo step. The cursors are taken from the last up, each on the text the ones below it
 * left, so two cursors in one list (the second's renumbering, the first's marker) never collide.
 * Left to the editor when the rule applies at no cursor.
 */
export function forCursors(rule: Rule, plain: Plain): Rule {
  return (state, view) => {
    const ranges = state.selection.ranges;
    if (ranges.length < 2) return rule(state, view);
    const order = ranges.map((r, i) => ({ r, i })).sort((a, b) => b.r.from - a.r.from);
    let now = state;
    let total = ChangeSet.empty(state.doc.length);
    const heads: number[] = new Array(ranges.length);
    let first: TransactionSpec | null = null;
    for (const { r, i } of order) {
      // The changes so far are all below this cursor: it stands where it stood.
      const at = EditorSelection.create([r.map(total)]);
      const one = now.update({ selection: at, filter: false }).state;
      ensureSyntaxTree(one, one.doc.lineAt(r.to).to + 1, 200);
      const spec = rule(one);
      let changes: ChangeSet;
      let head: number;
      if (spec) {
        first ??= spec;
        changes = one.changes(spec.changes ?? []);
        head = headAfter(spec, changes, at.main.head);
      } else {
        let tr: Transaction | null = null;
        const dispatch = (t: Transaction) => {
          tr = t;
        };
        // The real view where there is one, so the command still steps over atomic markers
        // (the text above this cursor is as the view has it).
        const target = view
          ? (Object.create(view, {
              state: { value: one },
              dispatch: { value: dispatch },
            }) as EditorView)
          : ({ state: one, dispatch } as unknown as EditorView);
        plain(target);
        const done = tr as Transaction | null;
        changes = done ? done.changes : ChangeSet.empty(one.doc.length);
        head = done ? done.newSelection.main.head : at.main.head;
      }
      for (let k = 0; k < heads.length; k++)
        if (heads[k] !== undefined) heads[k] = changes.mapPos(heads[k] as number, 1);
      heads[i] = head;
      total = total.compose(changes);
      now = now.update({ changes, filter: false }).state;
    }
    if (!first) return null;
    return {
      changes: total,
      selection: EditorSelection.create(
        heads.map((h) => EditorSelection.cursor(h)),
        state.selection.mainIndex,
      ),
      userEvent: first.userEvent,
      scrollIntoView: true,
      // The first rule's effects, such as the level said (levelSaid.ts), for the main cursor.
      ...(first.effects ? { effects: first.effects } : {}),
    };
  };
}

/** Set when a composition ends; taken by the very next key, the only one that can confirm it. */
let confirmPending = false;

/** Whether the caret is at an item's words start (a task's too). */
function atWordsStart(state: EditorState): boolean {
  const r = state.selection.main;
  if (!r.empty) return false;
  const p = listPrefix(state, state.doc.lineAt(r.head));
  return !!p && r.head === p.words;
}

/** Whether the key now being handled belongs to an input method; set by each keydown. */
let imeNow = false;

/**
 * Input methods keep their keys (section 4). A key that belongs to a composition (composing,
 * keyCode 229, "Process") reaches no list rule: the rules check `imeNow`. It is not stopped here,
 * since a handled key has its default prevented, which would take it from the input method. The
 * first Backspace straight after a composition ends, at an item's words start (a task's too), is
 * dropped, so a cancelled composition never takes a marker; any later key acts.
 */
const imeWatch = EditorView.domEventHandlers({
  compositionend() {
    // Not the editor's own end of a stale composition (staleComposition in ime.ts).
    confirmPending = !staleEnd();
    return false;
  },
  keydown(e, view) {
    const pending = confirmPending;
    confirmPending = false;
    imeNow =
      e.isComposing ||
      e.keyCode === 229 ||
      e.key === "Process" ||
      view.composing ||
      view.compositionStarted;
    if (!view.state.facet(listWriting) || imeNow || !pending) return false;
    return e.key === "Backspace" && imeEvent(e, view) && atWordsStart(view.state);
  },
});

/**
 * With the piece, an Enter that ends or splits a line in a list is one undo step of its own, as
 * the list rules' own changes are (section 5): one Cmd-Z after Enter and some words takes back the
 * words, the next the Enter. The editor's continuing Enter is made elsewhere, so it is marked here.
 */
const enterOwnStep = EditorState.transactionExtender.of((tr) => {
  if (!tr.docChanged || tr.annotation(Transaction.userEvent) !== "input") return null;
  if (!tr.startState.facet(listWriting) || tr.annotation(isolateHistory)) return null;
  let from = -1;
  tr.changes.iterChanges((a, _b, _c, _d, text) => {
    if (text.lines > 1 && from < 0) from = a;
  });
  if (from < 0) return null;
  const line = tr.startState.doc.lineAt(from);
  if (!itemAtLine(tr.startState, line) && !inItem(tr.startState, line)) return null;
  return { annotations: isolateHistory.of("full") };
});

const run = (make: Rule) => (view: EditorView) => {
  if (!view.state.facet(listWriting) || view.composing || imeNow) return false;
  const spec = make(view.state, view);
  if (!spec) return false;
  // Each list action is one undo step of its own, apart from the typing around it (section 5).
  view.dispatch({ ...spec, annotations: isolateHistory.of("full") });
  return true;
};

/** Backspace straight after Enter left a list: that Enter undone, the empty item back. */
const backAfterLeaving = (view: EditorView) => {
  if (!view.state.facet(listWriting) || view.composing || imeNow) return false;
  if (!view.state.field(justLeft, false) || view.state.selection.ranges.length > 1) return false;
  return undo(view);
};

/** Whether the key being handled is an input method's (for Tab, in editor.ts). */
export const listImeKey = () => imeNow;

/**
 * Whether an empty item put first in this list would be read as text: straight under a paragraph,
 * `- ` underlines a heading and `1. ` is its words (and the `2.` after it too), unless the list
 * sits in one of its own kind. A blank line above keeps it an item (19 December 2026). `stays`: the
 * item is left empty, the cursor elsewhere. Then in a list of its own kind too, but for `-`, which
 * Pompom's Reading takes for an item there: the editor alone reads the others so.
 */
function needsBlankAbove(state: EditorState, list: SyntaxNode, stays: boolean): boolean {
  let above = list.prevSibling;
  while (above?.name === "QuoteMark") above = above.prevSibling;
  if (above?.name !== "Paragraph" && above?.name !== "Task") return false;
  if (state.doc.lineAt(above.to).number + 1 !== state.doc.lineAt(list.from).number) return false;
  const mark = list.getChild("ListItem")?.getChild("ListMark");
  if (stays && mark && state.sliceDoc(mark.from, mark.to) !== "-") return true;
  return !inOwnKind(list);
}

/** Whether a list sits in one of its own kind, where the editor reads an item straight under words. */
function inOwnKind(list: SyntaxNode): boolean {
  for (let n = list.parent; n; n = n.parent) if (n.name === list.name) return true;
  return false;
}

/**
 * Enter at the start of an item's words: an empty item above, drawn as an item (its marker with
 * the space after it, a task's box too), the line moved down whole with the cursor still before its
 * words (21 October 2026 for tasks; 18 November 2026 for every item: "press Enter when the
 * cursor just before the word of the list item, item marker appeared above the line", a bare "-"
 * that was not drawn as a bullet). In a numbered list that counts, the moved line and the items
 * after it count on by one, past blank lines, wrapped lines and nested lists.
 */
export function itemAbove(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.head);
  const before = state.sliceDoc(line.from, r.head);
  const m = /^(\s*(?:>\s*)*)(?:([-*+])|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?$/.exec(before);
  if (!m || r.head === line.to || !state.sliceDoc(r.head, line.to).trim()) return null;
  const tree = syntaxTree(state);
  const [, lead = "", bullet, number, delim, gap = " ", box] = m;
  // Only a list item as the parser reads it: not a rule's dashes, a numbered line running on from a
  // paragraph, or such a line in code, HTML or a comment (Claude review).
  let isItem = false;
  for (let n: SyntaxNode | null = tree.resolveInner(line.from + lead.length, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|HTMLBlock|Comment|CommentBlock)$/.test(n.name)) return null;
    if (n.name === "ListItem" && state.doc.lineAt(n.from).from === line.from) isItem = true;
  }
  if (!isItem) return null;
  const marker = bullet ?? `${number}${delim}`;
  const br = state.lineBreak;
  let item: SyntaxNode | null = tree.resolveInner(line.from + lead.length, 1);
  while (item && !(item.name === "ListItem" && state.doc.lineAt(item.from).from === line.from))
    item = item.parent;
  const list = item?.parent;
  const isFirst = !!list && list.getChild("ListItem")?.from === item?.from;
  const blank =
    !box && isFirst && needsBlankAbove(state, list, true) ? quotesOf(line.text).trimEnd() + br : "";
  const changes: ChangeSpec[] = [
    { from: line.from, insert: `${blank}${lead}${marker}${gap}${box ? "[ ] " : ""}${br}` },
  ];
  if (number !== undefined) {
    const numberAt = (n: SyntaxNode) => /^\d+(?=[.)])/.exec(state.sliceDoc(n.from, n.from + 10));
    const next = item && siblingItem(item, true);
    const counts = !next || Number(numberAt(next)?.[0]) !== Number(number);
    for (let n = item, at = Number(number); counts && n?.name === "ListItem"; at++) {
      const figures = numberAt(n)?.[0];
      if (!figures || Number(figures) !== at) break;
      const next = String(at + 1);
      changes.push({ from: n.from, to: n.from + figures.length, insert: next });
      // A number grown wider (9. to 10.) moves what is under it, or it falls out (section 3.8).
      const grown = next.length !== figures.length ? itemOf(state, n) : null;
      if (grown) changes.push(...shiftRest(state, grown, figures.length - next.length));
      n = siblingItem(n, true);
    }
  }
  const set = state.changes(changes);
  return {
    changes: set,
    selection: { anchor: set.mapPos(r.head, 1) },
    scrollIntoView: true,
    userEvent: "input",
  };
}

/**
 * Enter on a folded item's line, before or after its "…": a new item at the item's own level after
 * the folded block, a task for a task, the next number for a numbered one, and the block stays
 * folded (8 December 2026: Enter there gave a blank row and an indented line with no box, as
 * if typed at the end of the hidden last child; Notion and Obsidian add the sibling).
 */
export function enterFolded(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return null;
  let fold: { from: number; to: number } | null = null;
  // The outermost fold the caret stands at: nested folds can share an end, and End puts the caret
  // there (Opus review: the inner one gave a child of the folded item).
  foldedRanges(state).between(r.head, r.head, (from, to) => {
    if ((r.head === from || r.head === to) && (!fold || from < fold.from)) fold = { from, to };
  });
  const f = fold as { from: number; to: number } | null;
  if (!f) return null;
  const line = state.doc.lineAt(f.from);
  if (f.from !== line.to) return null;
  const it = itemAtLine(state, line);
  if (!it) return null;
  const n = numberOf(it.marker);
  const marker = n ? `${Number(n[1]) + 1}${n[2]}` : it.marker;
  const gap = state.sliceDoc(it.markTo, it.content) || " ";
  const lead = line.text.slice(it.quotes.length, it.markFrom - line.from);
  const insert = `${state.lineBreak}${it.quotes}${lead}${marker}${gap}${it.task ? "[ ] " : ""}`;
  const changes: ChangeSpec[] = [{ from: f.to, insert }];
  // The numbers after it count on, as far as they ran one by one (past a quote's marks too), and a
  // number grown wider (9. to 10.) moves what is under it (section 3.8).
  let at = n ? Number(n[1]) + 1 : 0;
  for (let c = n ? siblingItem(it.node, true) : null; c; c = siblingItem(c, true), at++) {
    const m = /^\d+/.exec(state.sliceDoc(c.from, c.from + 10));
    if (!m || Number(m[0]) !== at) break;
    const next = String(at + 1);
    changes.push({ from: c.from, to: c.from + m[0].length, insert: next });
    const grown = next.length !== m[0].length ? itemOf(state, c) : null;
    if (grown) changes.push(...shiftRest(state, grown, m[0].length - next.length));
  }
  const set = state.changes(changes);
  return {
    changes: set,
    selection: { anchor: set.mapPos(f.to, 1) },
    scrollIntoView: true,
    userEvent: "input",
  };
}

/**
 * Enter in or after the words of an item with items under it: what follows the caret becomes the
 * first of them, with their marker, and they stay where they are (19 December 2026: a new item
 * beside it took them all). A folded item is left to `enterFolded` and the editor, as what it holds
 * is out of sight.
 */
function enterParent(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.from);
  if (r.to > line.to) return null;
  const it = itemAtLine(state, line) ?? enclosingItem(state, line);
  if (!it || (line.number === it.line.number && r.from <= it.words)) return null;
  // Only among its own words: not a paragraph after them, a quote or code in it.
  for (let n = it.node.firstChild; n; n = n.nextSibling) {
    if (n.name === "ListMark" || (n.to < line.from && n.name === "QuoteMark")) continue;
    if (!/^(?:Paragraph|Task)$/.test(n.name) || r.to > state.doc.lineAt(n.to).to) return null;
    break;
  }
  let list: SyntaxNode | null = it.node.firstChild;
  while (list && !isList(list)) list = list.nextSibling;
  const child = list?.getChild("ListItem");
  const first = child ? itemOf(state, child) : null;
  if (!child || !first || first.line.number <= line.number) return null;
  // A folded item, its fold starting at the end of its line.
  let folded = false;
  foldedRanges(state).between(it.line.from, first.line.from, () => {
    folded = true;
  });
  if (folded) return null;
  const head = line.text.slice(0, r.from - line.from).trimEnd();
  const tail = line.text.slice(r.to - line.from);
  // On a later line of the words with nothing left before the caret, the line goes down whole.
  const whole = line.number > it.line.number && !head.slice(quotesOf(head).length).trim();
  const from = whole
    ? state.doc.line(line.number - 1).to
    : Math.max(line.from + head.length, line.number === it.line.number ? it.words : line.from);
  const to = r.to + tail.length - tail.trimStart().length;
  const lead = first.line.text.slice(0, first.markFrom - first.line.from);
  const gap = state.sliceDoc(first.markTo, first.content) || " ";
  const br = state.lineBreak;
  // In a loose list, a blank line as before the item it goes above; and where an empty item would
  // not be read as one without it.
  // Hidden ids at the line's end stay on it (blockIds.ts, seriesId.ts): they are no words.
  const ids = [blockIdIn(state, line.to)?.from, hiddenIdentityAt(state, line.to)?.from];
  const wordsEnd = Math.min(line.to, ...ids.filter((at) => at !== undefined));
  const none = !state.sliceDoc(r.to, Math.max(r.to, wordsEnd)).trim();
  // It goes straight under the item's own words, whatever stands between them and the list (a quote,
  // code): empty, or numbered from other than 1, it would be read as more of those words.
  const n = numberOf(first.marker);
  const bare =
    !!list && ((none && !first.task && !inOwnKind(list)) || (n !== null && Number(n[1]) !== 1));
  const blank =
    wordy(state.doc.line(first.line.number - 1)) && !bare ? "" : `${br}${it.quotes.trimEnd()}`;
  const insert = `${blank}${br}${lead}${first.marker}${gap}${first.task ? "[ ] " : ""}`;
  const changes: ChangeSpec[] = [{ from, to, insert }];
  // What is between them and the caret goes with the words, under the new item's: later lines of
  // words, and code with the indents inside it.
  const col = columnOf(`${lead}${first.marker}${gap}`, (lead + first.marker + gap).length);
  const into = col - columnOf(first.line.text, first.quotes.length);
  for (let n = line.number + 1; n < first.line.number; n++) {
    const ln = state.doc.line(n);
    if (!wordy(ln)) continue;
    const q = quotesLike(it, ln.text);
    const was = /^[ \t]*/.exec(ln.text.slice(q.length))?.[0] ?? "";
    const cols = indentCols(q, was);
    const written = indentFor(Math.max(into, cols + into - holdCol(it)), was.includes("\t") && !q);
    changes.push({
      from: ln.from + q.length,
      to: ln.from + q.length + was.length,
      insert: written,
    });
  }
  // Their numbers count on from the new item's, where they ran one by one.
  if (n && list && inSequence(state, list)) {
    const next = String(Number(n[1]) + 1);
    changes.push({
      from: first.markFrom,
      to: first.markFrom + (n[1] as string).length,
      insert: next,
    });
    changes.push(...shiftRest(state, first, (n[1] as string).length - next.length));
    changes.push(...renumberAfter(state, child, 1));
  }
  const set = state.changes(changes);
  return {
    changes: set,
    // A line break is one place in the document, however the file writes it.
    selection: { anchor: from + state.toText(insert).length },
    userEvent: "input",
    scrollIntoView: true,
    effects: sayLevel.of(null),
  };
}

/** Each key's rule, for one cursor or several. */
export const enterRule = forCursors(
  (s) => enterFolded(s) ?? enterEmpty(s) ?? enterParent(s),
  (t) => insertNewlineContinueMarkup(t) || insertNewlineAndIndent(t),
);
export const plainRule = forCursors(plainLine, insertNewline);
export const backspaceRule = forCursors(backspaceLayer, deleteCharBackward);
export const deleteRule = forCursors(deleteJoin, deleteCharForward);

/** The keys, ahead of the Markdown and Obsidian keys. */
export function listKeys(on: boolean): Extension {
  if (!on) return [];
  return [
    justLeft,
    enterOwnStep,
    // Before the filter that counts numbers on after a deletion (listNumbers.ts): it sees one range.
    Prec.lowest(markerTaken),
    Prec.highest(imeWatch),
    Prec.highest(
      keymap.of([
        // At the start of an item's words the editor's own Enter rule decides (keys.ts): a line
        // above to write on at the note's start, otherwise an empty item above (itemAbove).
        {
          key: "Enter",
          run: (v) => !(!imeNow && !v.composing && itemAbove(v.state)) && run(enterRule)(v),
        },
        { key: "Shift-Enter", run: run(plainRule) },
        {
          key: "Backspace",
          run: (v) => backAfterLeaving(v) || run(backspaceRule)(v),
        },
        { key: "Delete", run: run(deleteRule) },
      ]),
    ),
  ];
}
