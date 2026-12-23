// A list's markers, always drawn (docs/list-writing-plan.md, sections 3.1, 3.2, 4 and 8; step 1).
// Every item's bullet or number is drawn over the marker's own characters, on the line being
// written as on every other, so the line never changes as the cursor arrives and its words start
// at the same place whatever the marker. The characters stay in the page (an input method always
// has real text before the caret, section 4), out of sight and out of a screen reader's hearing;
// the spoken label is a visually hidden element at the line's start. The caret never rests in a
// marker: the prefix is one step, and a caret that would land in it lands at the words start.
// Behind the `list-writing` piece; with it off, the markers show as typed on the line being
// written (livePreview.ts), as before.
import { completionStatus } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  type Line,
  Prec,
  type Range,
  type SelectionRange,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { levelSaid } from "./levelSaid.ts";
import { listSource, showSource, sourceAt, sourceShown } from "./listSource.ts";
import { labelOfMark } from "./numbers.ts";
import { isResting } from "./resting.ts";

/** Whether the list-writing piece is on: markers always drawn, the caret kept out of them. */
export const listWriting = Facet.define<boolean, boolean>({
  combine: (v) => v.some(Boolean),
});

/** Quote marks, then the indent, then a marker followed by white space or the line's end. */
const CANDIDATE = /^((?:[ \t]*>[ \t]?)*)([ \t]*)([-*+]|\d{1,9}[.)])(?=[ \t]|$)/;

/** The column of `at` in a line, tabs to the next multiple of four, as Markdown counts. */
function columnOf(text: string, at: number): number {
  let col = 0;
  for (let i = 0; i < at; i++) col = text[i] === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/**
 * Where an item's words start after its marker, which ends at `at`: Markdown counts one to four
 * columns of white space as the marker's, and with five or more, one (the rest are the words'
 * own). An item with nothing after its marker but white space has its words start at the line's
 * end. `at` itself when nothing follows the marker: a dash alone, drawn as typed (section 3.1).
 */
export function wordsAfterMarker(text: string, at: number): number {
  let i = at;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  if (i === at || i === text.length) return i;
  return columnOf(text, i) - columnOf(text, at) <= 4 ? i : at + 1;
}

export interface ListPrefix {
  /** Where the marker's drawing starts: after any quote marks, the indent included. */
  from: number;
  /** The marker itself (`-`, `1.`). */
  markFrom: number;
  markTo: number;
  /** The words start: after the marker's white space, or a task's box and its space. */
  words: number;
  /** A task, whose box is drawn by livePreview.ts as before. */
  task: boolean;
  /** The ListMark node, for its label. */
  node: SyntaxNode;
}

/** The list item's prefix on this line, as the editor's parser reads it; null if none. */
export function listPrefix(state: EditorState, line: Line): ListPrefix | null {
  const m = CANDIDATE.exec(line.text);
  if (!m) return null;
  const quotes = m[1]?.length ?? 0;
  const markAt = quotes + (m[2]?.length ?? 0);
  const node = syntaxTree(state).resolveInner(line.from + markAt, 1);
  if (node.name !== "ListMark" || node.from !== line.from + markAt) return null;
  const markTo = node.to;
  const box = node.parent?.getChild("Task")?.firstChild;
  if (box?.name === "TaskMarker") {
    const after = state.sliceDoc(box.to, box.to + 1) === " " ? box.to + 1 : box.to;
    return {
      from: line.from + quotes,
      markFrom: node.from,
      markTo,
      words: after,
      task: true,
      node,
    };
  }
  const words = line.from + wordsAfterMarker(line.text, markTo - line.from);
  return { from: line.from + quotes, markFrom: node.from, markTo, words, task: false, node };
}

/** The drawn label: a disc, circle or square by depth, or the counted number ("2.1."). */
export function markerLabel(state: EditorState, node: SyntaxNode): string {
  const text = state.sliceDoc(node.from, node.to);
  if (/^[-*+]$/.test(text)) {
    let depth = 0;
    for (let n = node.parent; n; n = n.parent)
      if (n.name === "BulletList" || n.name === "OrderedList") depth++;
    return depth <= 1 ? "•" : depth === 2 ? "◦" : "▪";
  }
  // A number nested in numbered items shows as "2.1.", as Reading's (display only).
  return labelOfMark(node, (a, b) => state.sliceDoc(a, b)) ?? text;
}

/** What a screen reader says for a marker: "bullet", or the number as drawn without its stop. */
const spokenOf = (label: string) => (/^[•◦▪]$/.test(label) ? "bullet" : label.replace(/[.)]$/, ""));

/** The marker's word for a screen reader, visually hidden, at the line's very start. */
class Spoken extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: Spoken) {
    return other.text === this.text;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-spoken";
    s.textContent = `${this.text} `;
    return s;
  }
  ignoreEvent() {
    return true;
  }
}

/** The marker drawn over its characters: the label in data-label, drawn by CSS. */
export function drawnMark(label: string, from: number, to: number): Range<Decoration> {
  const dot = /^[•◦▪]$/.test(label);
  return Decoration.mark({
    class: `cm-lp-hangmark cm-lp-listmark ${dot ? "is-dot" : "is-number"}${label.length > 9 ? " is-long" : ""}`,
    attributes: { "data-label": label, "aria-hidden": "true" },
    inclusiveStart: false,
    inclusiveEnd: false,
  }).range(from, to);
}

export const spokenAt = (label: string, at: number) =>
  Decoration.widget({ widget: new Spoken(spokenOf(label)), side: -1 }).range(at);

/** The prefix as one step for the cursor. */
const step = Decoration.mark({});
/** Show the source (listSource.ts): the marker as written, hanging in the slot, in muted ink. */
const source = Decoration.mark({ class: "cm-lp-hangmark cm-lp-source" });
/** Its indent: white space, out of the line's flow, so it keeps the level's drawn width. */
const sourceIndent = Decoration.mark({ class: "cm-lp-hangmark cm-lp-source-indent" });

function build(view: EditorView): { marks: DecorationSet; atoms: DecorationSet } {
  const { state } = view;
  const marks: Range<Decoration>[] = [];
  const atoms: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "HTMLBlock")
          return false;
        if (node.name !== "ListMark") return undefined;
        const ln = state.doc.lineAt(node.from);
        const p = listPrefix(state, ln);
        if (p && p.markFrom === node.from && sourceAt(state, ln.from)) {
          // As written, the task's box too (livePreview.ts leaves it), editable: no step.
          if (p.markFrom > p.from) marks.push(sourceIndent.range(p.from, p.markFrom));
          marks.push(source.range(p.markFrom, Math.max(p.words, p.markTo)));
          return undefined;
        }
        // A task's box is livePreview's; a marker not at its line's start (`- - a`) is words.
        if (!p || p.task || p.markFrom !== node.from) return undefined;
        // A dash or number alone: plain text where it was typed, at the line's start, until a
        // space follows (section 3.1); the line is no item yet (rhythm.ts), so nothing hangs.
        if (p.words === p.markTo) return undefined;
        const label = markerLabel(state, node.node);
        marks.push(spokenAt(label, ln.from));
        marks.push(drawnMark(label, p.from, p.words));
        atoms.push(step.range(p.markFrom, p.words));
        return undefined;
      },
    });
  }
  return { marks: Decoration.set(marks, true), atoms: Decoration.set(atoms, true) };
}

/**
 * The marker set. It does not read the selection: it is rebuilt when the text, the parse or the
 * viewport changes, and while Chinese is being composed it only moves with the text, so the input
 * method is never disturbed (section 8). Rebuilding makes equal decorations, which the editor does
 * not redraw, so typing in an item's words changes no marker in the page.
 */
const markers = ViewPlugin.fromClass(
  class {
    marks: DecorationSet;
    atoms: DecorationSet;
    constructor(view: EditorView) {
      ({ marks: this.marks, atoms: this.atoms } = build(view));
    }
    update(u: ViewUpdate) {
      if (u.view.composing) {
        if (u.docChanged) {
          this.marks = this.marks.map(u.changes);
          this.atoms = this.atoms.map(u.changes);
        }
        return;
      }
      if (
        u.docChanged ||
        u.viewportChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.startState.field(sourceShown, false) !== u.state.field(sourceShown, false) ||
        u.transactions.some((t) => t.reconfigured)
      )
        ({ marks: this.marks, atoms: this.atoms } = build(u.view));
    }
  },
  { decorations: (v) => v.marks },
);

/**
 * The caret never rests inside a list prefix (section 3.2). A caret that would land there by a
 * click, an arrow, Up or Down, a stored place or a search hit lands at the words start instead;
 * moving left from the words start (Left, Option-Left) goes on to the end of the line above in
 * one press (Shift-Left too). A drag to a line's start (whole items) is left as it is. Undo and redo
 * put the caret back exactly where it was, as does anything that changes the text.
 */
const caretOutOfPrefix = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged) return tr;
  const state = tr.state;
  if (!state.facet(listWriting) || isResting(state)) return tr;
  if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return tr;
  const before = tr.startState.selection;
  const after = tr.selection;
  let changed = false;
  const ranges = after.ranges.map((r, i): SelectionRange => {
    const ln = state.doc.lineAt(r.head);
    if (r.head - ln.from > 200) return r;
    const p = listPrefix(state, ln);
    if (!p || r.head >= p.words || p.words === p.markTo) return r;
    // Show the source: the marker is text to edit, the caret goes into it; never into the indent
    // before it, which is drawn as the level's width, not as characters.
    const shown = sourceAt(state, ln.from);
    if (shown && r.head >= p.markFrom) return r;
    const was = before.ranges.length === after.ranges.length ? before.ranges[i] : before.main;
    // A step left by a key (Left, Option-Left), not a place set by the app or a click.
    const leftward =
      tr.isUserEvent("select") &&
      !tr.isUserEvent("select.pointer") &&
      !!was &&
      was.head >= p.words &&
      was.head <= ln.to &&
      was.head > r.head &&
      was.head >= ln.from;
    // A drag to a line's start selects whole items: kept.
    if (!r.empty && r.head === ln.from && tr.isUserEvent("select.pointer")) return r;
    let head: number;
    if (shown) head = leftward ? (ln.number > 1 ? ln.from - 1 : p.markFrom) : p.markFrom;
    else if (leftward) head = ln.number > 1 ? ln.from - 1 : p.words;
    else if (r.empty || r.head > ln.from) head = p.words;
    else return r;
    if (head === r.head) return r;
    changed = true;
    return r.empty ? EditorSelection.cursor(head) : EditorSelection.range(r.anchor, head);
  });
  if (!changed) return tr;
  return [tr, { selection: EditorSelection.create(ranges, after.mainIndex), sequential: true }];
});

/** Each caret in a list's prefix put at that item's words start, or null if none is. */
function caretsToWords(state: EditorState): EditorSelection | null {
  let moved = false;
  const ranges = state.selection.ranges.map((r) => {
    const ln = state.doc.lineAt(r.head);
    const p = listPrefix(state, ln);
    if (!r.empty || !p || r.head >= p.words || r.head < p.from || p.words === p.markTo) return r;
    moved = true;
    return EditorSelection.cursor(p.words);
  });
  return moved ? EditorSelection.create(ranges, state.selection.mainIndex) : null;
}

/**
 * Escape with a list's source showing draws it again (listSource.ts) before anything else Escape
 * does, a caret left in a marker going to its words start; a list of suggestions closes first.
 */
const sourceEscape = Prec.highest(
  keymap.of([
    {
      key: "Escape",
      run: (view) => {
        if (!view.state.field(sourceShown, false)) return false;
        if (completionStatus(view.state) === "active") return false;
        const shownOff = view.state.update({ effects: showSource.of(null) }).state;
        const selection = caretsToWords(shownOff);
        view.dispatch({ effects: showSource.of(null), ...(selection ? { selection } : {}) });
        return true;
      },
    },
  ]),
);

/**
 * Undo, redo or Back landing in a marker (plan, section 3.2): Show the source opens again for its
 * list, so the caret is where it was and can be seen.
 */
const reopenSource = EditorState.transactionExtender.of((tr) => {
  if (!tr.isUserEvent("undo") && !tr.isUserEvent("redo")) return null;
  const state = tr.state;
  if (!state.facet(listWriting) || isResting(state)) return null;
  const r = state.selection.main;
  const ln = state.doc.lineAt(r.head);
  const p = listPrefix(state, ln);
  if (!p || r.head < p.markFrom || r.head >= p.words || sourceAt(state, ln.from)) return null;
  // The whole list at the top of what holds it, as the block menu's row shows it.
  let list: SyntaxNode | null = null;
  for (let n: SyntaxNode | null = p.node.parent; n; n = n.parent) {
    if (n.name === "Blockquote") break;
    if (n.name === "BulletList" || n.name === "OrderedList") list = n;
  }
  if (!list) return null;
  return { effects: showSource.of({ from: state.doc.lineAt(list.from).from, to: list.to }) };
});

/** Where Home goes on a list line with the piece on: the words start; null if not a list line. */
export function listWordsStart(state: EditorState, line: Line): number | null {
  if (!state.facet(listWriting)) return null;
  const p = listPrefix(state, line);
  return p && p.words > p.markTo ? p.words : null;
}

/** The piece's editor parts: the marker set, its prefixes as one step, the caret's rule. */
export function listMarks(on: boolean): Extension {
  if (!on) return [];
  return [
    listWriting.of(true),
    levelSaid,
    listSource,
    sourceEscape,
    reopenSource,
    markers,
    EditorView.atomicRanges.of((view) => view.plugin(markers)?.atoms ?? Decoration.none),
    caretOutOfPrefix,
  ];
}
