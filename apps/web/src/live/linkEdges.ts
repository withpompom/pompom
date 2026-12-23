// Links stay drawn while writing (docs/links-drawn-plan.md, part 1, decided on 17 November
// 2026): in the block being written a link keeps showing as its title, so the line never changes
// height as the cursor passes. Three parts share one helper, `linksIn`, which reads the note's
// own text and syntax (never the drawing, which covers only what is on screen):
//
// - the selection normaliser keeps the cursor off the hidden pieces and out of a title's inner
//   edges, so each arrow press moves the cursor on screen (section 4.2);
// - the rewriter keeps the hidden pieces whole as the writer types, deletes, pastes or drops:
//   typing at an edge goes outside the link (card E), the last letter is deleted by two presses
//   (card D), and a link with no words of its own gets its own words, still to the same note
//   (card W) (section 4.3);
// - after an input method composes, a word begun outside the link and landed inside its title is
//   moved outside, as one Cmd-Z with it (section 4.4); undo's selection is repaired the same way.
//
// Behind the `links-drawn` piece (card X), on by default; off, links behave as before.

import { syntaxTree } from "@codemirror/language";
import {
  Annotation,
  ChangeSet,
  type ChangeSpec,
  CharCategory,
  EditorSelection,
  EditorState,
  Facet,
  findClusterBreak,
  Prec,
  type SelectionRange,
  type Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { dayName } from "../route.ts";
import { openedLink, openLink } from "./focus.ts";
import { INLINE_MATHS } from "./inlineMaths.ts";
import { addressOf } from "./linkNode.ts";

/** Whether the piece is on: links drawn while writing. */
export const linksDrawn = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

/**
 * The block menu's two rows for the link at the caret (beside or inside it; between two that
 * touch, the one before): Edit link, the card's form, and Show the source (section 4.5).
 */
export const caretLink = Facet.define<
  (view: EditorView) => { edit?: () => void; source: () => void } | null,
  ((view: EditorView) => { edit?: () => void; source: () => void } | null) | undefined
>({ combine: (v) => v[0] });

/**
 * Text read as a table cell's (the cell editor, docs/links-drawn-plan.md 4.8): a `|` in a link is
 * written `\|` there, so a wikilink's bar may carry a backslash, which is part of the bar and hidden.
 */
export const escapedBars = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

/** Pompom's own edits of a link (Edit link's Apply, completion, a proposal): let through whole. */
export const linkEdit = Annotation.define<boolean>();

/** One link of the note, as written and as drawn. */
export interface LinkSpan {
  /** The whole link's source. */
  from: number;
  to: number;
  /** Its drawn words. Equal to from and to for a link drawn as one piece. */
  titleFrom: number;
  titleTo: number;
  kind: "md" | "wiki" | "footnote" | "embed" | "maths";
  /** Drawn as one piece (a day, a heading or block link with no words): stepped over whole. */
  whole: boolean;
  /** A wikilink with no words of its own (`[[Tea]]`): its target, for card W. */
  bare?: string;
  /** Escaping backslashes in the title, each hidden: the backslash's own place. */
  escapes: number[];
}

/** `[[target#heading|shown]]`, and `![[...]]` for an embed (as livePreview.ts draws it). */
const WIKILINK = /(!?)\[\[([^[\]|\n]+?)(?:\|([^[\]\n]*?))?\]\]/g;
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)$/i;
const NOT_DRAWN = /^(?:InlineCode|FencedCode|CodeBlock|CodeText|Table|HTMLBlock|Comment)$/;

/** Whether `pos` sits in code, a table or HTML, where links are not drawn this way. */
function inCode(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent)
    if (NOT_DRAWN.test(n.name)) return true;
  return false;
}

const dailyPath = (path: string) =>
  /^Daily\/\d{4}-\d{2}-\d{2}(?:\.md)?$/.test(path)
    ? path.endsWith(".md")
      ? path
      : `${path}.md`
    : path;

/** The drawn links on the lines from `from` to `to`, in order, from the text and its syntax. */
export function linksIn(state: EditorState, from: number, to: number): LinkSpan[] {
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(Math.min(to, state.doc.length));
  const a = first.from;
  const b = last.to;
  const out: LinkSpan[] = [];
  // [words](address): the parser's own Link, drawn as `build` draws it.
  syntaxTree(state).iterate({
    from: a,
    to: b,
    enter: (node) => {
      if (NOT_DRAWN.test(node.name)) return false;
      if (node.name !== "Link") return;
      const opening = state.sliceDoc(node.from, node.from + 2);
      if (
        opening === "[!" ||
        opening === "[^" ||
        opening === "[[" ||
        state.sliceDoc(node.from - 1, node.from) === "[" ||
        state.sliceDoc(node.to, node.to + 1) === "]"
      )
        return false;
      const marks = node.node.getChildren("LinkMark");
      const open = marks[0];
      const close = marks[1];
      if (!open || !close || !addressOf(node.node)) return false;
      const escapes: number[] = [];
      syntaxTree(state).iterate({
        from: open.to,
        to: close.from,
        enter(n) {
          if (n.name === "Escape") escapes.push(n.from);
        },
      });
      out.push({
        from: node.from,
        to: node.to,
        titleFrom: open.to,
        titleTo: close.from,
        kind: "md",
        // A link with no words shows nothing: one piece.
        whole: open.to >= close.from,
        escapes,
      });
      return false;
    },
  });
  // [[wikilinks]], which the parser does not know: by pattern, outside code.
  const text = state.sliceDoc(a, b);
  for (const m of text.matchAll(WIKILINK)) {
    const start = a + (m.index ?? 0);
    const end = start + m[0].length;
    if (inCode(state, start)) continue;
    if (m[1] === "!") {
      // An embed among words is drawn as its passage: one piece (section 4.7). A picture, or an
      // embed on a line of its own, keeps its own rules.
      const line = state.doc.lineAt(start);
      const alone = line.text.trim() === m[0];
      if (!alone && !IMAGE.test((m[2] ?? "").trim()))
        out.push({
          from: start,
          to: end,
          titleFrom: start,
          titleTo: end,
          kind: "embed",
          whole: true,
          escapes: [],
        });
      continue;
    }
    const shown = m[3] || undefined;
    // In a table cell the bar is written `\|`: its backslash is the bar's, not the target's.
    const cell = state.facet(escapedBars);
    const bar = m[3] === "" ? (cell && (m[2] ?? "").endsWith("\\") ? 2 : 1) : 0;
    const textFrom = start + 2;
    const written = state.sliceDoc(textFrom, end - 2 - bar);
    const hashAt = written.indexOf("#");
    const path = hashAt >= 0 ? written.slice(0, hashAt) : written;
    const slash =
      /(^|\/)\.\.(\/|$)/.test(path) || path.trimEnd().endsWith("/") ? -1 : path.lastIndexOf("/");
    const label = shown ? end - 2 - shown.length : textFrom + slash + 1;
    const titleTo = end - 2 - bar;
    // Drawn as something other than its letters: a day, a heading's step, a block's id.
    const whole =
      !shown && (hashAt >= 0 || dayName(dailyPath(path.trim())) !== undefined || label >= titleTo);
    // In a cell, a `\|` among the words shows as `|`: its backslash is hidden, as a title's escape.
    const escapes: number[] = [];
    if (cell && shown && !whole)
      for (let i = label; i < titleTo - 1; i++)
        if (state.sliceDoc(i, i + 2) === "\\|") escapes.push(i++);
    out.push({
      from: start,
      to: end,
      titleFrom: whole ? start : label,
      titleTo: whole ? end : titleTo,
      kind: "wiki",
      whole,
      ...(shown || whole ? {} : { bare: written }),
      escapes,
    });
  }
  // Footnote marks in the words, drawn as their raised number: one piece (section 4.6).
  for (const m of text.matchAll(/\[\^([^\]\s]+)\](:?)/g)) {
    const start = a + (m.index ?? 0);
    const end = start + m[0].length;
    if (m[2] && state.doc.lineAt(start).from === start) continue;
    // Drawn only when its note is there (as livePreview.ts numbers them).
    if (!footnotesOf(state).has(m[1] as string)) continue;
    if (inCode(state, start)) continue;
    out.push({
      from: start,
      to: end,
      titleFrom: start,
      titleTo: end,
      kind: "footnote",
      whole: true,
      escapes: [],
    });
  }
  // Maths in a line, drawn as its formula: one piece (card M, part 2); its TeX by Show the source.
  for (const m of text.matchAll(INLINE_MATHS)) {
    const start = a + (m.index ?? 0);
    const end = start + m[0].length;
    // As livePreview.ts draws it: not where code starts it.
    if (inCode(state, start)) continue;
    // Not in or across a link's own source: there it keeps the old rule (shown when touched).
    if (out.some((l) => l.from < end && start < l.to)) continue;
    out.push({
      from: start,
      to: end,
      titleFrom: start,
      titleTo: end,
      kind: "maths",
      whole: true,
      escapes: [],
    });
  }
  // One whose source is shown (Show the source) is plain text until the cursor leaves it.
  const opened = state.field(openedLink, false);
  return out
    .filter((l) => !(opened && opened.from === l.from && opened.to === l.to))
    .sort((x, y) => x.from - y.from);
}

/** The footnotes a note defines, read once per text (each key on a line of marks asks). */
const defined = new WeakMap<Text, Set<string>>();
function footnotesOf(state: EditorState): Set<string> {
  let set = defined.get(state.doc);
  if (!set) {
    set = new Set();
    for (const m of state.doc.toString().matchAll(/^\[\^([^\]\s]+)\]:/gm)) set.add(m[1] as string);
    defined.set(state.doc, set);
  }
  return set;
}

/** The link whose source holds `pos` (its edges included), if any. */
export function linkAround(state: EditorState, pos: number): LinkSpan | undefined {
  return linksIn(state, pos, pos).find((l) => l.from <= pos && pos <= l.to);
}

/** The hidden pieces of a link: what is not drawn, which the cursor never stands inside. */
export function hiddenOf(l: LinkSpan): Array<[number, number]> {
  if (l.whole) return [[l.from, l.to]];
  return [
    [l.from, l.titleFrom],
    [l.titleTo, l.to],
  ];
}

/** Whether two places are on one line (a step along it, not Up or Down from another). */
function sameLine(state: EditorState, a: number, b: number): boolean {
  if (a > state.doc.length) return false;
  return state.doc.lineAt(a).number === state.doc.lineAt(b).number;
}

/** The length of the character just after (1) or before (-1) `pos`, a whole one. */
function charLen(state: EditorState, pos: number, dir: 1 | -1): number {
  const line = state.doc.lineAt(pos);
  const at = pos - line.from;
  // A whole grapheme: a flag, an emoji with its skin tone, a letter with its accents.
  if (dir === 1) return at >= line.length ? 0 : findClusterBreak(line.text, at, true) - at;
  return at === 0 ? 0 : at - findClusterBreak(line.text, at, false);
}

/**
 * Where a caret at `pos` belongs, having been at `before`: never inside a hidden piece, never at
 * a title's inner edge (it looks the same as the outer one). A step right from before the link
 * lands after the title's first letter; a step left from after it, before the last.
 */
export function normaliseCaret(
  state: EditorState,
  pos: number,
  before: number | null,
  links = linksIn(state, pos, pos),
): number {
  // Only a step along the line crosses into a title: Up or Down from another line lands at the
  // nearer edge, as a click does.
  if (before !== null && !sameLine(state, before, pos)) before = null;
  for (const l of links) {
    if (pos <= l.from || pos >= l.to) continue;
    if (l.whole) {
      if (before === l.from) return l.to;
      if (before === l.to) return l.from;
      return pos - l.from <= l.to - pos ? l.from : l.to;
    }
    if (pos <= l.titleFrom) {
      if (before !== null && before <= l.from) {
        // After the first letter; for a one-letter title that is its end, outside the link.
        const next = l.titleFrom + charLen(state, l.titleFrom, 1);
        return next >= l.titleTo ? l.to : next;
      }
      return l.from;
    }
    if (pos >= l.titleTo) {
      if (before !== null && before >= l.to) {
        const next = l.titleTo - charLen(state, l.titleTo, -1);
        return next <= l.titleFrom ? l.from : next;
      }
      return l.to;
    }
    // An escaping backslash is hidden: the cursor stands before it, never between it and its letter.
    if (l.escapes.includes(pos - 1)) return before !== null && before < pos ? pos + 1 : pos - 1;
  }
  return pos;
}

/**
 * A selection's end inside a hidden piece goes to the nearer edge. An end that a Shift-arrow moved
 * from a link's outer edge to its inner one (the same place on screen) steps on one letter, as the
 * caret does; an end between an escaping backslash and its letter goes past the letter the way it
 * moved. The rest is kept as it is.
 */
function normaliseEnd(
  state: EditorState,
  pos: number,
  before: number | null,
  links: LinkSpan[],
): number {
  if (before !== null && !sameLine(state, before, pos)) before = null;
  for (const l of links) {
    if (!l.whole && before !== null) {
      if (pos === l.titleTo && before >= l.to && l.titleTo > l.titleFrom)
        return l.titleTo - charLen(state, l.titleTo, -1);
      if (pos === l.titleFrom && before <= l.from && l.titleTo > l.titleFrom)
        return l.titleFrom + charLen(state, l.titleFrom, 1);
    }
    if (l.escapes.includes(pos - 1)) return before !== null && before < pos ? pos + 1 : pos - 1;
    for (const [a, b] of hiddenOf(l)) if (pos > a && pos < b) return pos - a <= b - pos ? a : b;
  }
  return pos;
}

function normaliseRange(
  state: EditorState,
  r: SelectionRange,
  before: SelectionRange | undefined,
  pointer: boolean,
): SelectionRange {
  const links = linksIn(state, r.from, r.to);
  if (!links.length) return r;
  if (r.empty) {
    // A click goes to the nearer edge; only a key's step crosses into the title.
    const head = normaliseCaret(state, r.head, pointer ? null : (before?.head ?? null), links);
    return head === r.head ? r : EditorSelection.cursor(head);
  }
  const anchor = normaliseEnd(state, r.anchor, null, links);
  const head = normaliseEnd(state, r.head, pointer ? null : (before?.head ?? null), links);
  return anchor === r.anchor && head === r.head ? r : EditorSelection.range(anchor, head);
}

/** The selection normaliser: every cursor move, click, Find and drop (not composing, not undo). */
export function normalised(
  state: EditorState,
  selection: EditorSelection,
  previous: EditorSelection | null,
  pointer = false,
): EditorSelection | null {
  let changed = false;
  const ranges = selection.ranges.map((r, i) => {
    const n = normaliseRange(state, r, previous?.ranges[i], pointer);
    if (n !== r) changed = true;
    return n;
  });
  return changed ? EditorSelection.create(ranges, selection.mainIndex) : null;
}

const composing = (tr: Transaction) => tr.isUserEvent("input.type.compose");

/** Whether a transaction is the writer's own typing, deleting, pasting or dropping. */
const writers = (tr: Transaction) =>
  tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move");

/**
 * The rewriter (section 4.3): one change made by the writer, rewritten so the hidden pieces stay
 * whole. Returns null to let it pass as it is.
 */
export function rewrite(tr: Transaction): TransactionSpec | null {
  const start = tr.startState;
  const changes: Change[] = [];
  // Each change apart, even where two touch (two cursors' deletions side by side).
  tr.changes.iterChanges(
    (fromA, toA, _fromB, _toB, inserted) =>
      changes.push({ from: fromA, to: toA, text: inserted.toString() }),
    true,
  );
  if (!changes.length) return null;
  const event = tr.isUserEvent("delete")
    ? (tr.annotation(Transaction.userEvent) ?? "delete")
    : (tr.annotation(Transaction.userEvent) ?? "input");
  const main = start.selection.main;
  if (start.selection.ranges.length > 1) return rewriteEach(tr, changes, event);
  if (changes.length === 1) {
    const c = changes[0] as Change;
    // Where the caret stood in what was typed (closeBrackets puts it between a pair).
    const into = Math.max(0, Math.min(c.text.length, tr.newSelection.main.head - c.from));
    return rewriteOne(start, c, main, event, into);
  }
  // closeBrackets wraps a selection in a pair: inside a title, the key typed over the words.
  const [first, second] = changes as [Change, Change];
  if (
    changes.length === 2 &&
    tr.isUserEvent("input.type") &&
    !main.empty &&
    first.from === main.from &&
    first.to === main.from &&
    second.from === main.to &&
    second.to === main.to &&
    linksIn(start, main.from, main.to).some(
      (l) => !l.whole && l.titleFrom <= main.from && main.to <= l.titleTo,
    )
  )
    return rewriteOne(start, { from: main.from, to: main.to, text: first.text }, main, event);
  // A drop moves words: their deletion and their insertion, each rewritten alike, the dropped
  // words selected after. Exactly a link's words dragged take the whole link with them.
  if (!tr.isUserEvent("move.drop") || changes.length !== 2) return null;
  const del = changes.find((c) => !c.text && c.from < c.to);
  const ins = changes.find((c) => c.text && c.from === c.to);
  if (!del || !ins) return null;
  const titled = linksIn(start, del.from, del.to).find(
    (l) => !l.whole && l.titleFrom === del.from && l.titleTo === del.to,
  );
  const moved = titled ? { ...ins, text: start.sliceDoc(titled.from, titled.to) } : ins;
  const ordered = changes.map((c) => (c === ins ? moved : c));
  const out = rewriteEach(
    tr,
    ordered,
    event,
    ordered.map((c) =>
      c === del ? EditorSelection.range(c.from, c.to) : EditorSelection.cursor(c.from),
    ),
  );
  if (!out) return null;
  const head = (out.selection as EditorSelection).ranges[ordered.indexOf(moved)]?.head;
  return head === undefined
    ? out
    : { ...out, selection: EditorSelection.range(head - moved.text.length, head) };
}

type Change = { from: number; to: number; text: string };

/**
 * Several cursors (section 4.2): each cursor's change is rewritten alike, as if it were the only
 * one, from the first to the last, each read where the changes before it have put it. A cursor
 * whose key changed nothing (Backspace at the note's start) keeps its place.
 */
function rewriteEach(
  tr: Transaction,
  changes: Change[],
  event: string,
  given?: readonly SelectionRange[],
): TransactionSpec | null {
  const start = tr.startState;
  const ranges = given ?? start.selection.ranges;
  if (!changes.some((c) => linksIn(start, c.from, c.to).length)) return null;
  // Deletions of cursors side by side reach the filter as one: split again at each cursor in it.
  changes = changes.flatMap((c) => {
    if (c.text) return [c];
    const cuts = ranges
      .filter((r) => r.empty && r.head > c.from && r.head < c.to)
      .map((r) => r.head);
    const ends = [c.from, ...cuts, c.to];
    return ends.slice(1).map((to, i) => ({ from: ends[i] as number, to, text: "" }));
  });
  // Each change with its cursor: the next cursor that touches it, in order.
  const pairs: Array<{ c: Change; r: SelectionRange }> = [];
  const alone: number[] = [];
  let k = 0;
  for (const c of changes) {
    while (k < ranges.length && (ranges[k] as SelectionRange).to < c.from) alone.push(k++);
    const r = ranges[k];
    if (!r || r.from > c.to) return null;
    pairs.push({ c, r });
    k++;
  }
  while (k < ranges.length) alone.push(k++);
  let state = start;
  let all = ChangeSet.empty(start.doc.length);
  const done: Array<{ anchor: number; head: number }> = [];
  for (const { c, r } of pairs) {
    const at = (p: number, side: -1 | 1) => all.mapPos(p, side);
    const m = { from: at(c.from, 1), to: at(c.to, -1), text: c.text };
    if (m.to < m.from) m.to = m.from;
    const range = EditorSelection.range(at(r.anchor, 1), at(r.head, 1));
    const one = state.update({ selection: EditorSelection.create([range]) }).state;
    const spec = rewriteOne(one, m, range, event) ?? {
      changes: { from: m.from, to: m.to, insert: m.text },
      selection: EditorSelection.cursor(m.from + m.text.length),
    };
    const t = one.update({ ...spec, annotations: linkEdit.of(true) });
    for (const d of done) {
      d.anchor = t.changes.mapPos(d.anchor, -1);
      d.head = t.changes.mapPos(d.head, -1);
    }
    const s = t.state.selection.main;
    done.push({ anchor: s.anchor, head: s.head });
    all = all.compose(t.changes);
    state = t.state;
  }
  for (const i of alone) {
    const r = ranges[i] as SelectionRange;
    done.push({ anchor: all.mapPos(r.anchor, 1), head: all.mapPos(r.head, 1) });
  }
  return {
    changes: all,
    selection: EditorSelection.create(
      done.map((d) => EditorSelection.range(d.anchor, d.head)),
      Math.min(start.selection.mainIndex, done.length - 1),
    ),
    userEvent: event,
    scrollIntoView: true,
  };
}

/** One cursor's change, rewritten (or null to let it pass). */
function rewriteOne(
  start: EditorState,
  c: Change,
  sel: SelectionRange,
  event: string,
  into = c.text.length,
): TransactionSpec | null {
  const links = linksIn(start, c.from, c.to);
  if (!links.length) return null;
  const spec = (changes: ChangeSpec, anchor: number, head = anchor): TransactionSpec => ({
    changes,
    selection: EditorSelection.range(anchor, head),
    userEvent: event,
    scrollIntoView: true,
  });
  // A selection from inside a title to the link's outer edge (Shift-arrows from beside it) holds
  // nothing drawn beyond the title's edge: it is a change of the title's words alone.
  for (const l of links) {
    if (l.whole || c.from === c.to) continue;
    const inTitle = (p: number) => p > l.titleFrom && p < l.titleTo;
    let { from, to } = c;
    if (to === l.to && (inTitle(from) || from === l.titleFrom)) to = l.titleTo;
    if (from === l.from && (inTitle(to) || to === l.titleTo)) from = l.titleFrom;
    if (from === c.from && to === c.to) continue;
    // Deleted, the caret stays where the selection's outer end was: beside the link.
    const caret = c.text
      ? from + Math.min(into, c.text.length)
      : to !== c.to
        ? c.to - (to - from)
        : c.from;
    return (
      rewriteOne(start, { from, to, text: c.text }, sel, event, into) ??
      spec({ from, to, insert: c.text }, caret)
    );
  }
  for (const l of links) {
    if (c.to < l.from || c.from > l.to) continue;
    // Typing (or a paste) at an edge goes outside the link (card E), the caret where it was in
    // what was typed. Typed just outside, it is already there: let it pass, with its effects.
    if (c.from === c.to && c.text) {
      if (c.from === l.from || c.from === l.to) continue;
      if (c.from === l.titleTo && !l.whole && sel.empty && sel.head === l.to)
        return spec({ from: l.to, insert: c.text }, l.to + into);
      if (c.from === l.titleFrom && !l.whole && sel.empty && sel.head === l.from)
        return spec({ from: l.from, insert: c.text }, l.from + into);
      if (c.from < l.titleFrom || c.from > l.titleTo || l.whole)
        return spec({ from: l.to, insert: c.text }, l.to + into);
    }
    const select: TransactionSpec = {
      selection: EditorSelection.range(l.from, l.to),
      userEvent: "select",
    };
    const covers = c.from <= l.from && c.to >= l.to;
    if (l.whole) {
      // A link drawn as one piece: a delete reaching into it selects it first (cards D and F),
      // also a key's delete the editor widened to the whole piece from a caret beside it.
      const keyed = sel.empty && /^delete\.(backward|forward)/.test(event);
      if (!c.text && c.from < l.to && c.to > l.from && (!covers || keyed)) return select;
      continue;
    }
    if (covers) continue;
    // A link with no words of its own gets them, still to the same note (card W): its name put
    // before its words with a `|`, so `[[Tea]]` reads `[[Tea|Tea]]` before the change is made in
    // the words. One insertion, so a place in the words (another cursor's) maps through it.
    const named = () => naming(start, l).changes;
    const shift = l.bare !== undefined ? l.titleTo - l.titleFrom + 1 : 0;
    if (c.from >= l.titleFrom && c.to <= l.titleTo) {
      // Within the title's words.
      const [f, t] = c.from < c.to ? widen(l, c.from, c.to) : [c.from, c.to];
      const kept = start.sliceDoc(l.titleFrom, f) + start.sliceDoc(t, l.titleTo);
      if (c.text) {
        // closeBrackets pairs a typed `[`: in a title, the key alone.
        const typed = l.kind === "md" && c.text === "[]" ? "[" : c.text;
        if (typed.includes("\n") || (l.kind === "wiki" && /[[\]|]/.test(typed))) {
          // What a title cannot hold (a line break; `[`, `]` or `|` in a wikilink's words) goes
          // just after the link, what it replaced still deleted unless that was all of it.
          // From a caret, nothing was chosen to replace: Enter's own trimming of the spaces after
          // it is left undone, so the words stay as they were.
          if (!kept || f === t || sel.empty)
            return spec({ from: l.to, insert: typed }, l.to + typed.length);
          return spec(
            [...named(), { from: f, to: t }, { from: l.to, insert: typed }],
            l.to + naming(start, l).grows - (t - f) + typed.length,
          );
        }
        // A bracket or a backslash typed into a title is escaped, so it shows as typed.
        const text = l.kind === "md" ? typed.replace(/[[\]\\]/g, "\\$&") : typed;
        if (l.bare !== undefined)
          return spec(
            [...named(), { from: f, to: t, insert: text }],
            f + shift + Math.min(into, text.length),
          );
        if (text === c.text) continue;
        return spec({ from: f, to: t, insert: text }, f + text.length);
      }
      if (f === t) continue;
      if (!kept)
        // All its words: a selection of exactly the title takes the whole link; a key's press
        // that would take the last letter selects it first (card D).
        return sel.empty ? select : spec({ from: l.from, to: l.to }, l.from);
      if (l.bare !== undefined) return spec([...named(), { from: f, to: t }], f + shift);
      if (f === c.from && t === c.to) continue;
      return spec({ from: f, to: t }, f);
    }
    const inOpen = c.from >= l.from && c.to <= l.titleFrom;
    const inClose = c.from >= l.titleTo && c.to <= l.to;
    if (inOpen || inClose) {
      // Within a hidden piece: what is typed over it goes outside, by the edge it is at.
      if (c.text) {
        const at = inClose ? l.to : l.from;
        return spec({ from: at, insert: c.text }, at + c.text.length);
      }
      if (c.from === c.to) continue;
      // Deleting into a hidden piece from beside the link deletes the title's letter next to it.
      if (inClose) {
        const len = charLen(start, l.titleTo, -1);
        return lastLetter(start, l, l.titleTo - len, l.titleTo, event, sel.head === l.to ? -1 : 1);
      }
      const len = charLen(start, l.titleFrom, 1);
      return lastLetter(start, l, l.titleFrom, l.titleFrom + len, event, 1);
    }
    // Across the link's edge: below, with any other link the change reaches.
  }
  return across(start, c, links, spec);
}

/**
 * A change across links' edges (one link or several): what it covers of each, the hidden pieces of
 * a link it takes part of kept, a link it takes all the words of taken whole; what is typed goes
 * outside the links, where the change began. Null when it touches no link part way.
 */
function across(
  start: EditorState,
  c: Change,
  links: LinkSpan[],
  spec: (changes: ChangeSpec, anchor: number) => TransactionSpec,
): TransactionSpec | null {
  const inside = (p: number) => links.find((l) => !l.whole && l.from < p && p < l.to);
  const first = inside(c.from);
  const last = inside(c.to);
  if ((!first && !last) || (c.from === c.to && !c.text)) return null;
  // Within one link's words: its own rules above have let it pass.
  if (first && first === last && c.from >= first.titleFrom && c.to <= first.titleTo) return null;
  const rebuilt = (l: LinkSpan, words: string) =>
    !words
      ? ""
      : l.bare !== undefined
        ? `[[${l.bare}|${words}]]`
        : start.sliceDoc(l.from, l.titleFrom) + words + start.sliceDoc(l.titleTo, l.to);
  const a = first?.escapes.includes(c.from - 1) ? c.from - 1 : c.from;
  const b = last?.escapes.includes(c.to - 1) ? c.to + 1 : c.to;
  const before =
    first && a > first.titleFrom ? start.sliceDoc(first.titleFrom, Math.min(a, first.titleTo)) : "";
  const after =
    last && b < last.titleTo ? start.sliceDoc(Math.max(b, last.titleFrom), last.titleTo) : "";
  const from = first ? first.from : a;
  const to = last ? last.to : b;
  let insert: string;
  let caret: number;
  if (first && first === last) {
    const link = rebuilt(first, before + after);
    const startsOut = a <= first.titleFrom;
    insert = startsOut ? c.text + link : link + c.text;
    caret = from + (startsOut ? c.text.length : insert.length);
  } else {
    const head = first ? rebuilt(first, before) : "";
    insert = head + c.text + (last ? rebuilt(last, after) : "");
    caret = from + head.length + c.text.length;
  }
  return spec({ from, to, insert }, caret);
}

/**
 * The text from `from` to `to` as a copy or Cut takes it: a link taken whole is its Markdown; one
 * taken part way gives only its words, without what is hidden (section 4.3).
 */
export function copiedSlice(state: EditorState, from: number, to: number): string {
  if (!state.facet(linksDrawn) || from >= to) return state.sliceDoc(from, to);
  const cuts: Array<[number, number]> = [];
  for (const l of linksIn(state, from, to)) {
    if (l.whole || to <= l.from || from >= l.to || (from <= l.from && to >= l.to)) continue;
    cuts.push(...hiddenOf(l), ...l.escapes.map((e): [number, number] => [e, e + 1]));
  }
  if (!cuts.length) return state.sliceDoc(from, to);
  cuts.sort((x, y) => x[0] - y[0]);
  let out = "";
  let at = from;
  for (const [a, b] of cuts) {
    if (b <= at) continue;
    if (a >= to) break;
    if (a > at) out += state.sliceDoc(at, a);
    at = Math.max(at, b);
  }
  if (at < to) out += state.sliceDoc(at, to);
  return out;
}

/** The link whose title is exactly the selection, if any: Cut takes the whole link (section 4.3). */
export function titleSelected(state: EditorState): LinkSpan | undefined {
  const r = state.selection.main;
  if (r.empty || state.selection.ranges.length !== 1) return undefined;
  return linksIn(state, r.from, r.to).find(
    (l) => !l.whole && l.titleFrom === r.from && l.titleTo === r.to,
  );
}

/** A deletion in a title widened to take an escaping backslash and its letter together. */
function widen(l: LinkSpan, from: number, to: number): [number, number] {
  return [l.escapes.includes(from - 1) ? from - 1 : from, l.escapes.includes(to - 1) ? to + 1 : to];
}

/**
 * Card W's first step for a link with no words of its own: its name and a `|` put before its
 * words, `[[Tea]]` to `[[Tea|Tea]]` (an empty `|` at its end, `[[Tea|]]`, taken away), so the
 * link keeps leading to its note whatever is done to the words after. Insertions only, so a place
 * in the words maps through. Nothing for any other link.
 */
function naming(
  state: EditorState,
  l: LinkSpan,
): { changes: Array<{ from: number; to?: number; insert?: string }>; grows: number } {
  if (l.bare === undefined) return { changes: [], grows: 0 };
  const insert = `${state.sliceDoc(l.titleFrom, l.titleTo)}|`;
  const bar = state.sliceDoc(l.titleTo, l.titleTo + 1) === "|";
  return {
    changes: [
      { from: l.titleFrom, insert },
      ...(bar ? [{ from: l.titleTo, to: l.titleTo + 1 }] : []),
    ],
    grows: insert.length - (bar ? 1 : 0),
  };
}

/** Deleting a title's letter beside the link; its last letter selects the whole link (card D). */
function lastLetter(
  state: EditorState,
  l: LinkSpan,
  from: number,
  to: number,
  event: string,
  side: -1 | 1,
): TransactionSpec {
  [from, to] = widen(l, from, to);
  if (from <= l.titleFrom && to >= l.titleTo)
    return { selection: EditorSelection.range(l.from, l.to), userEvent: "select" };
  // Card W: a link with no words of its own gets them (its name and a `|` before its words).
  const named = naming(state, l);
  const after = l.to + named.grows - (to - from);
  return {
    changes: [...named.changes, { from, to }],
    selection: EditorSelection.cursor(side === -1 ? after : l.from),
    userEvent: event,
    scrollIntoView: true,
  };
}

/**
 * A link being typed (section 4.10): one the writer's key has just made, with the caret inside it,
 * as when the editor closes `[[` with `]]` as it is typed and the first letter goes between them,
 * or an address is typed or pasted into `[words]()`.
 * Its source shows, as typed, until the cursor leaves it; then it is drawn.
 */
export function beingTyped(tr: Transaction): { from: number; to: number } | null {
  if (!tr.isUserEvent("input.type") && !tr.isUserEvent("input.paste")) return null;
  if (tr.newSelection.ranges.length !== 1) return null;
  const head = tr.newSelection.main;
  if (!head.empty) return null;
  const l = linksIn(tr.state, head.head, head.head).find(
    (k) => k.from < head.head && head.head < k.to,
  );
  if (!l) return null;
  // Made by this key: the place it starts held no link before.
  const was = tr.changes.invertedDesc.mapPos(l.from, -1);
  if (linksIn(tr.startState, was, was).some((k) => k.from === was)) return null;
  return { from: l.from, to: l.to };
}

/**
 * Whether the key just pressed moves to a place rather than a step along the line (Home, End, Up,
 * Down, Cmd-arrows, Page Up): the editor can land such a move inside a hidden piece at the link's
 * far edge, the same place a step from that edge lands, so the key tells them apart. A place is
 * then the nearer edge, as a click's (End beside a link ending its line stays after it).
 */
let lineKey = false;
/** A key was pressed this moment: a selection it makes is a move, not Pompom's own placing. */
let keyNow = false;
const LINE_KEYS = new Set(["Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown"]);
/** Emacs-style line keys on a Mac (the editor's defaultKeymap): Ctrl-A, E, P, N and V. */
const CTRL_LINE = new Set(["a", "e", "p", "n", "v"]);
export function noteKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean }) {
  // Only the keys that go to a place: a step (an arrow, Ctrl-F or Ctrl-B, Alt-arrows by a word)
  // steps into a title as any letter does (Claude's review: Ctrl-F was stuck before a link).
  lineKey =
    LINE_KEYS.has(e.key) ||
    (e.metaKey === true && e.key.startsWith("Arrow")) ||
    (e.ctrlKey === true && !e.metaKey && CTRL_LINE.has(e.key.toLowerCase()));
  keyNow = true;
  // For this key's own move only.
  setTimeout(forgetKey, 0);
}

/** The key's moment over (tests call it to stand for the next tick). */
export function forgetKey() {
  lineKey = false;
  keyNow = false;
}

/** The normaliser and the rewriter, as one filter, after the others that move the cursor. */
export const linkFilter = EditorState.transactionFilter.of((tr) => {
  const state = tr.startState;
  if (!state.facet(linksDrawn) || tr.annotation(linkEdit)) return tr;
  // Undo, redo, composing and a completion taken (a whole `[[...]]` of Pompom's own) pass.
  // A link an input method has just made (`[[` closed by the editor, then 中文 composed in it)
  // shows its source as typed, as a typed one does (Claude's review); nothing else while composing.
  if (composing(tr)) {
    const typed = tr.docChanged ? beingTyped(tr) : null;
    return typed ? [tr, { effects: openLink.of(typed), sequential: true }] : tr;
  }
  if (tr.isUserEvent("undo") || tr.isUserEvent("redo") || tr.isUserEvent("input.complete"))
    return tr;
  if (tr.docChanged) {
    if (!writers(tr)) return tr;
    const out = rewrite(tr);
    if (out) return out;
    const typed = beingTyped(tr);
    return typed ? [tr, { effects: openLink.of(typed), sequential: true }] : tr;
  }
  if (!tr.selection) return tr;
  const next = normalised(
    tr.state,
    tr.selection,
    state.selection,
    // A click, a line key, or a place Pompom set with no key (restoring a place, a jump): the
    // nearer edge. A step is a key's or the editor's own select.
    tr.isUserEvent("select.pointer") || lineKey || !(keyNow || tr.isUserEvent("select")),
  );
  return next ? [tr, { selection: next, sequential: true }] : tr;
});

/**
 * After an input method composes and after undo or redo, which pass every filter: a word begun
 * outside a link and landed inside its title is moved outside, joined to the word's own Cmd-Z;
 * a caret brought back to an inner edge goes to the outer one, as a selection alone.
 */
export const linkAfter = ViewPlugin.fromClass(
  class {
    began: { pos: number; link: LinkSpan } | null = null;
    /** A word being composed inside the words of a link with none of its own (card W). */
    bare: { from: number; target: string } | null = null;
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      if (!u.state.facet(linksDrawn)) return;
      for (const tr of u.transactions) {
        if (this.bare && tr.docChanged)
          this.bare = { ...this.bare, from: tr.changes.mapPos(this.bare.from, -1) };
        if (this.began && tr.docChanged)
          this.began = {
            pos: tr.changes.mapPos(this.began.pos, 1),
            link: {
              ...this.began.link,
              from: tr.changes.mapPos(this.began.link.from, -1),
              titleTo: tr.changes.mapPos(this.began.link.titleTo, -1),
            },
          };
        if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
          const next = normalised(u.state, u.state.selection, null);
          if (next)
            queueMicrotask(() => this.view.dispatch({ selection: next, userEvent: "select" }));
        }
      }
    }
  },
  {
    eventHandlers: {
      compositionstart(_e, view) {
        if (!view.state.facet(linksDrawn)) return;
        const r = view.state.selection.main;
        const l = r.empty ? linkAround(view.state, r.head) : undefined;
        // Only one begun outside: at the link's end, after it (its start: typing goes before).
        this.began = l && !l.whole && r.head === l.to ? { pos: r.head, link: l } : null;
        const inside = linkAround(view.state, r.from);
        this.bare =
          inside?.bare !== undefined &&
          (r.empty
            ? r.from > inside.titleFrom && r.to < inside.titleTo
            : r.from >= inside.titleFrom && r.to <= inside.titleTo)
            ? { from: inside.from, target: inside.bare }
            : null;
      },
      compositionend(_e, view) {
        const began = this.began;
        const bare = this.bare;
        this.began = null;
        this.bare = null;
        if (bare)
          // Card W, once the word is composed: the link keeps leading to its note.
          setTimeout(() => {
            const s = view.state;
            const l = linkAround(s, bare.from);
            if (!l || l.from !== bare.from || l.bare === undefined || l.bare === bare.target)
              return;
            const insert = `[[${bare.target}|${s.sliceDoc(l.titleFrom, l.titleTo)}]]`;
            const fromEnd = l.to - s.selection.main.head;
            view.dispatch({
              changes: { from: l.from, to: l.to, insert },
              selection: EditorSelection.cursor(l.from + insert.length - Math.max(fromEnd, 2)),
              userEvent: "input.type.compose",
              annotations: linkEdit.of(true),
            });
          }, 0);
        if (!began) return;
        // The editor reads the composed word a moment later.
        setTimeout(() => {
          const s = view.state;
          const l = linkAround(s, began.link.from);
          if (!l || l.whole) return;
          // The composed word, if it went inside the title: from where the title ended to now.
          const word = s.sliceDoc(began.link.titleTo, l.titleTo);
          if (!word || l.titleTo - began.link.titleTo !== word.length) return;
          view.dispatch({
            changes: [
              { from: began.link.titleTo, to: l.titleTo },
              { from: l.to, insert: word },
            ],
            selection: EditorSelection.cursor(l.to),
            userEvent: "input.type.compose",
          });
        }, 0);
      },
    },
  },
);

/** Escape with a link's source shown draws it again, the cursor after it. */
const sourceEscape = keymap.of([
  {
    key: "Escape",
    run: (view) => {
      const o = view.state.field(openedLink, false);
      if (!o || !view.state.facet(linksDrawn)) return false;
      view.dispatch({ selection: { anchor: o.to }, userEvent: "select" });
      return true;
    },
  },
]);

/**
 * Alt-Backspace and Alt-Delete (Ctrl elsewhere) at or in a link take the title's words a word at a
 * time and stop at the link's edge, so one press never takes words outside and inside together.
 */
export function deleteWord(forward: boolean) {
  return (view: EditorView): boolean => {
    const s = view.state;
    if (!s.facet(linksDrawn) || s.selection.ranges.length !== 1) return false;
    const head = s.selection.main;
    if (!head.empty) return false;
    const l = linkAround(s, head.head);
    if (!l || l.whole) return false;
    let at: number;
    if (forward) {
      if (head.head === l.from) at = l.titleFrom;
      else if (head.head > l.titleFrom && head.head < l.titleTo) at = head.head;
      else return false;
    } else if (head.head === l.to) at = l.titleTo;
    else if (head.head > l.titleFrom && head.head < l.titleTo) at = head.head;
    else return false;
    // As the editor's own word step: spaces, then one run of letters of the same kind.
    const kind = s.charCategorizer(at);
    let cat: CharCategory | undefined;
    let pos = at;
    while (forward ? pos < l.titleTo : pos > l.titleFrom) {
      const len = charLen(s, pos, forward ? 1 : -1);
      const ch = forward ? s.sliceDoc(pos, pos + len) : s.sliceDoc(pos - len, pos);
      const next = kind(ch);
      if (cat === undefined || cat === CharCategory.Space) cat = next;
      else if (next !== cat) break;
      pos += forward ? len : -len;
    }
    if (pos === at) return false;
    const [from, to] = widen(l, Math.min(at, pos), Math.max(at, pos));
    const event = forward ? "delete.forward" : "delete.backward";
    if (from <= l.titleFrom && to >= l.titleTo) {
      view.dispatch({ selection: EditorSelection.range(l.from, l.to), userEvent: "select" });
      return true;
    }
    const words = s.sliceDoc(l.titleFrom, from) + s.sliceDoc(to, l.titleTo);
    // Card W: a link with no words of its own gets them, still to the same note.
    const insert = l.bare !== undefined ? `[[${l.bare}|${words}]]` : undefined;
    const end = insert !== undefined ? l.from + insert.length : l.to - (to - from);
    const wordsFrom = insert !== undefined ? end - 2 - words.length : l.titleFrom;
    let caret = wordsFrom + (from - l.titleFrom);
    if (head.head === l.to) caret = end;
    else if (head.head === l.from || caret === wordsFrom) caret = l.from;
    else if (caret === wordsFrom + words.length) caret = end;
    view.dispatch({
      changes: insert !== undefined ? { from: l.from, to: l.to, insert } : { from, to },
      selection: EditorSelection.cursor(caret),
      userEvent: event,
      annotations: linkEdit.of(true),
      scrollIntoView: true,
    });
    return true;
  };
}

/**
 * Enter with exactly a piece of maths or an embed among words selected (the first Backspace beside
 * it selects it) shows its source until the cursor leaves it, rather than replacing it with a line
 * break (sections 4.7 and 4.9).
 */
export function openPiece(view: EditorView): boolean {
  const { state } = view;
  if (state.selection.ranges.length !== 1 || state.readOnly) return false;
  const r = state.selection.main;
  if (r.empty) return false;
  const l = linksIn(state, r.from, r.from).find(
    (x) => (x.kind === "maths" || x.kind === "embed") && x.from === r.from && x.to === r.to,
  );
  if (!l) return false;
  view.dispatch({
    selection: { anchor: l.kind === "maths" ? l.to - 1 : l.to - 2 },
    effects: openLink.of({ from: l.from, to: l.to }),
    userEvent: "select",
  });
  return true;
}

const wordKeys = Prec.high(
  keymap.of([
    { key: "Mod-Backspace", mac: "Alt-Backspace", run: deleteWord(false) },
    { key: "Mod-Delete", mac: "Alt-Delete", run: deleteWord(true) },
    { key: "Enter", run: openPiece },
  ]),
);

/** The piece's editor parts. */
/** Each key noted before the editor's own keymaps act on it (Prec.highest, CodeMirror's dispatch). */
const keyNoted = Prec.highest(
  EditorView.domEventHandlers({
    keydown(e) {
      noteKey(e);
      return false;
    },
  }),
);

export function linksDrawnParts(on: boolean) {
  return on ? [linksDrawn.of(true), linkFilter, linkAfter, sourceEscape, wordKeys, keyNoted] : [];
}
