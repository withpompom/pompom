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
import { ensureSyntaxTree, foldedRanges, syntaxTree } from "@codemirror/language";
import {
  ChangeSet,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { imeEvent, staleEnd } from "./ime.ts";
import { sayLevel } from "./levelSaid.ts";
import { listPrefix, listWriting, wordsAfterMarker } from "./listMarks.ts";
import { propertiesEnd } from "./rhythm.ts";

/** The column of `at` in a line, tabs to the next multiple of four. */
function columnOf(text: string, at: number): number {
  let col = 0;
  for (let i = 0; i < at; i++) col = text[i] === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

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

/** The item whose marker starts this line, if any. */
function itemAtLine(state: EditorState, line: Line): Item | null {
  const p = listPrefix(state, line);
  return p?.node.parent ? itemOf(state, p.node.parent) : null;
}

/** Columns from the end of the quote marks to where an item's content starts. */
const contentCol = (it: Item) =>
  columnOf(it.line.text, it.content - it.line.from) - columnOf(it.line.text, it.quotes.length);

/** White space for `cols` columns after the quotes, tabs where the note indents with tabs. */
function indentFor(cols: number, tabs: boolean): string {
  if (cols <= 0) return "";
  return tabs ? "\t".repeat(Math.floor(cols / 4)) + " ".repeat(cols % 4) : " ".repeat(cols);
}

/** The indent before a plain line of this item: its own indent, then spaces for its marker. */
function plainIndent(it: Item): string {
  const lead = it.line.text.slice(it.quotes.length, it.markFrom - it.line.from);
  const width =
    columnOf(it.line.text, it.content - it.line.from) -
    columnOf(it.line.text, it.markFrom - it.line.from);
  return lead + " ".repeat(width);
}

/** The last item at the bottom of an item's nested lists, or the item itself. */
function lastDescendant(node: SyntaxNode): SyntaxNode {
  let n = node;
  for (;;) {
    let list: SyntaxNode | null = n.lastChild;
    while (list && !isList(list)) list = list.prevSibling;
    const last = list?.lastChild;
    if (!list || !last || last.name !== "ListItem") return n;
    n = last;
  }
}

/** The item before or after this one in its list, past the quote marks between them in a quote. */
function siblingItem(node: SyntaxNode, forward: boolean): SyntaxNode | null {
  let s = forward ? node.nextSibling : node.prevSibling;
  while (s?.name === "QuoteMark") s = forward ? s.nextSibling : s.prevSibling;
  return s?.name === "ListItem" ? s : null;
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
 * its plain lines and the items under it keep the level they are drawn at.
 */
function shiftRest(state: EditorState, it: Item, delta: number): ChangeSpec[] {
  if (delta === 0) return [];
  const out: ChangeSpec[] = [];
  const last = state.doc.lineAt(it.node.to).number;
  for (let n = it.line.number + 1; n <= last; n++) {
    const ln = state.doc.line(n);
    const q = quotesOf(ln.text);
    const lead = /^[ \t]*/.exec(ln.text.slice(q.length))?.[0] ?? "";
    if (ln.text.slice(q.length + lead.length) === "") continue;
    const cols = columnOf(lead, lead.length);
    const next = Math.max(0, cols - delta);
    const written = indentFor(next, lead.includes("\t"));
    if (written !== lead)
      out.push({ from: ln.from + q.length, to: ln.from + q.length + lead.length, insert: written });
  }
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

/** The column (after the quote marks) where an item's first later line with words starts. */
function firstRestCol(state: EditorState, it: Item): number {
  const last = state.doc.lineAt(it.node.to).number;
  for (let n = it.line.number + 1; n <= last; n++) {
    const ln = state.doc.line(n);
    const q = quotesOf(ln.text);
    const lead = /^[ \t]*/.exec(ln.text.slice(q.length))?.[0] ?? "";
    if (ln.text.slice(q.length + lead.length) !== "") return columnOf(lead, lead.length);
  }
  return 0;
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
  changes.push(...shiftRest(state, it, firstRestCol(state, it)));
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

/** Backspace at an item's words start: one layer of marker goes, never a level (decision L1). */
export function backspaceLayer(state: EditorState): TransactionSpec | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(r.head);
  const it = itemAtLine(state, line);
  if (!it) return joinPlainBack(state, line, r.head);
  if (r.head !== it.words || it.task) return null;
  const br = state.lineBreak;
  const prev = siblingItem(it.node, false);
  // An empty item: the whole line goes, the caret to the end of the line above. Its own items, if
  // it has any and an item above, stay at their level under that item.
  if (emptyItem(it) && (it.node.to <= line.to || prev)) {
    // The note's first line, or the first under its properties (whose closing --- a join would
    // break, so the key did nothing: 19 November 2026): only the marker goes.
    if (line.number === 1 || line.from === propertiesEnd(state))
      return { changes: { from: line.from + it.quotes.length, to: line.to }, userEvent: "delete" };
    // A line break is one place in the document, however the file writes it.
    const changes: ChangeSpec[] = [{ from: line.from - 1, to: line.to }];
    const above = prev && itemOf(state, prev);
    if (above) changes.push(...shiftRest(state, it, contentCol(it) - contentCol(above)));
    if (numberOf(it.marker)) changes.push(...renumberAfter(state, it.node, -1));
    return {
      changes,
      selection: { anchor: line.from - 1 },
      userEvent: "delete.backward",
      scrollIntoView: true,
    };
  }
  const list = it.node.parent;
  const parentNode = list?.parent?.name === "ListItem" ? list.parent : null;
  const holderNode = prev ? lastDescendant(prev) : parentNode;
  const from = line.from + it.quotes.length;
  const changes: ChangeSpec[] = [];
  /** Where the caret goes: after this many places from `start`, in the text after the change. */
  let start = from;
  let anchorShift: number;
  if (holderNode) {
    // The words become a plain line of the item straight above them in reading order.
    const holder = itemOf(state, holderNode);
    if (!holder) return null;
    const indent = plainIndent(holder);
    changes.push({ from, to: it.words, insert: indent });
    // The items under it keep the level they are drawn at: beside the items under the item above
    // when there is one (not under the last of them), else under the parent.
    const level = prev ? itemOf(state, prev) : holder;
    changes.push(...shiftRest(state, it, contentCol(it) - contentCol(level ?? holder)));
    if (numberOf(it.marker)) changes.push(...renumberAfter(state, it.node, -1));
    anchorShift = indent.length;
  } else {
    // The first item of a top-level list: the words become a paragraph.
    const above = line.number > 1 ? state.doc.line(line.number - 1) : null;
    // Kept apart from words above by a blank line: in a quote, a quoted one (the line's own quote
    // marks written once, the blank line's trimmed).
    if (above && takesWords(above)) {
      const blank = it.quotes.trimEnd();
      changes.push({ from: line.from, to: it.words, insert: `${blank}${br}${it.quotes}` });
      start = line.from;
      // A line break is one place in the document, however the file writes it.
      anchorShift = blank.length + 1 + it.quotes.length;
    } else {
      changes.push({ from, to: it.words });
      anchorShift = 0;
    }
    changes.push(...shiftRest(state, it, contentCol(it)));
    // The rest of the list still reads as a list: a numbered one counts from where it started,
    // and one that would start at a number other than 1 is kept apart from the words by a blank.
    const next = siblingItem(it.node, true);
    const n = numberOf(it.marker);
    if (next && n) {
      const counts = list ? inSequence(state, list) : false;
      if (counts) changes.push(...renumberAfter(state, it.node, -1));
      const nextNumber = counts
        ? Number(n[1])
        : Number(/^\d+/.exec(state.sliceDoc(next.from, next.from + 10))?.[0]);
      if (nextNumber !== 1) {
        const nextLine = state.doc.lineAt(next.from);
        changes.push({ from: nextLine.from, insert: `${it.quotes.trimEnd()}${br}` });
      }
    }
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
 * Backspace at the start of a plain line of an item: it joins the line above in one press, its
 * indent going with the line break (section 3.4). An ordinary Backspace would spend a press on each
 * column of an indent nobody sees, the words not moving until the last (try, 11 November 2026).
 */
function joinPlainBack(state: EditorState, line: Line, head: number): TransactionSpec | null {
  const lead = leadOf(line.text);
  if (line.number === 1 || lead.length === 0 || head !== line.from + lead.length) return null;
  const above = state.doc.line(line.number - 1);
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
  const changes: ChangeSpec[] = [
    { from: line.from, insert: `${lead}${marker}${gap}${box ? "[ ] " : ""}${state.lineBreak}` },
  ];
  if (number !== undefined) {
    let item: SyntaxNode | null = tree.resolveInner(line.from + lead.length, 1);
    while (item && !(item.name === "ListItem" && state.doc.lineAt(item.from).from === line.from))
      item = item.parent;
    const numberAt = (n: SyntaxNode) => /^\d+(?=[.)])/.exec(state.sliceDoc(n.from, n.from + 10));
    const next = item?.nextSibling;
    const counts = !next || Number(numberAt(next)?.[0]) !== Number(number);
    for (let n = item, at = Number(number); counts && n?.name === "ListItem"; at++) {
      const figures = numberAt(n)?.[0];
      if (!figures || Number(figures) !== at) break;
      changes.push({ from: n.from, to: n.from + figures.length, insert: String(at + 1) });
      n = n.nextSibling;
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

/** Each key's rule, for one cursor or several. */
export const enterRule = forCursors(
  (s) => enterFolded(s) ?? enterEmpty(s),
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
