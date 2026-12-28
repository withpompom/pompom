// Numbered lists keep their numbers when an item changes level (14 October 2026). Tab makes an
// item the first of a list under the item above it (or the next one, if that item already has a
// list), Shift-Tab makes it follow the item it came out of, and the numbers of the list it left
// close up. The file stays standard markdown: plain "1." "2." numbers, never "1.1". The indent and
// the renumbering are one transaction, so one Cmd-Z puts the whole of it back.

import { indentLess, isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import {
  type Annotation,
  ChangeSet,
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Text,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockOf, fenceLines } from "./fences.ts";
import { sayLevel } from "./levelSaid.ts";
import { listWriting } from "./listMarks.ts";

const NUMBERED = /^([ \t]*)(\d+)([.)])(?=\s|$)/;
/** A tab counts as four columns, as the editor draws it. */
const widthOf = (indent: string) => [...indent].reduce((n, c) => n + (c === "\t" ? 4 : 1), 0);

interface Numbered {
  width: number;
  number: number;
  delimiter: string;
  /** Where the digits start and end in the line. */
  at: number;
  end: number;
}

/** A line's quote marks and the space after the last, as written ("" outside a quote). */
const quotesOf = (text: string) =>
  !quoteAware
    ? ""
    : quoteCap === null
      ? (/^(?:[ \t]*>[ \t]?)*/.exec(text)?.[0] ?? "")
      : quotesTo(text, quoteCap);
/**
 * While a moved item's lines are changed, only the quotes that hold the item count as quote marks:
 * a quote written inside the item (`- a\n  > words`) is its words, moved with it (review, step 8).
 */
let quoteCap: number | null = null;
/**
 * Whether quote marks count: only with the list-writing piece (Tab after a quote's marks is that
 * piece's), so with it off every level change reads lines exactly as before. Set for the length
 * of one command by `withQuotes`.
 */
let quoteAware = false;
function withQuotes<T>(on: boolean, run: () => T): T {
  const was = quoteAware;
  quoteAware = on;
  try {
    return run();
  } finally {
    quoteAware = was;
  }
}
/** How many quotes deep a line is. */
const depthOf = (quotes: string) => quotes.split(">").length - 1;
/** A line's first `depth` quote marks, or fewer if it has fewer. */
const quotesTo = (text: string, depth: number) => {
  if (depth === 0) return "";
  const q = /^(?:[ \t]*>[ \t]?)*/.exec(text)?.[0] ?? "";
  let at = 0;
  for (let d = 0; d < depth; d++) {
    const m = /^[ \t]*>[ \t]?/.exec(q.slice(at));
    if (!m) break;
    at += m[0].length;
  }
  return q.slice(0, at);
};

function numbered(doc: Text, n: number): Numbered | null {
  const text = doc.line(n).text;
  const q = quotesOf(text);
  const m = NUMBERED.exec(text.slice(q.length));
  if (!m) return null;
  const at = q.length + (m[1] as string).length;
  return {
    width: widthOf(m[1] as string),
    number: Number(m[2]),
    delimiter: m[3] as string,
    at,
    end: at + (m[2] as string).length,
  };
}

/**
 * The numbered items that make one list at one level: the lines at this line's indent with the
 * same delimiter, reached through anything indented deeper and any blank lines, until a line at a
 * shallower indent or of another kind.
 */
function groupOf(doc: Text, n: number): number[] {
  const me = numbered(doc, n);
  if (!me) return [];
  const depth = depthOf(quotesOf(doc.line(n).text));
  const walk = (from: number, step: number) => {
    const out: number[] = [];
    for (let l = from; l >= 1 && l <= doc.lines; l += step) {
      const full = doc.line(l).text;
      const q = quotesOf(full);
      const text = full.slice(q.length);
      if (text.trim() === "") {
        // A blank line inside the quote, or none at all; a line out of the quote ends the list.
        if (depthOf(q) < depth) break;
        continue;
      }
      if (depthOf(q) !== depth) break;
      const w = widthOf(/^[ \t]*/.exec(text)?.[0] ?? "");
      if (w > me.width) continue;
      const it = w === me.width ? numbered(doc, l) : null;
      if (!it || it.delimiter !== me.delimiter) break;
      out.push(l);
    }
    return out;
  };
  return [...walk(n - 1, -1).reverse(), n, ...walk(n + 1, 1)];
}

/**
 * The changes that renumber the lists a level change touched, on the text after it. A list that
 * got a changed item at its head starts again at 1; one that lost its head keeps the number its
 * list started at; every other item follows the one before it.
 *
 * With `inSequenceOnly` (the list-writing piece, decision L3 of docs/list-writing-plan.md), only
 * lists whose numbers counted on by one before the change are put right: a list written
 * `1. 1. 1.`, or numbered out of order, is left exactly as written, and so is any list that takes
 * in one of its items. The level change keeps every line where it was, so a line's number is the
 * same before and after.
 */
export function renumber(
  before: Text,
  after: Text,
  changed: number[],
  inSequenceOnly = false,
): ChangeSpec[] {
  /** Lines whose list, before the change, did not count on by one. */
  const chosen = new Map<number, boolean>();
  const counts = (l: number): boolean => {
    const known = chosen.get(l);
    if (known !== undefined) return known;
    const group = l <= before.lines ? groupOf(before, l) : [];
    let ok = true;
    let prev: number | null = null;
    for (const m of group) {
      const it = numbered(before, m) as Numbered;
      if (prev !== null && it.number !== prev + 1) ok = false;
      prev = it.number;
    }
    for (const m of group) chosen.set(m, ok);
    if (!group.length) chosen.set(l, true);
    return ok;
  };
  const was = new Map<number, number>();
  const touched = new Set<number>(changed);
  for (const n of changed) {
    if (n > before.lines) continue;
    const group = groupOf(before, n);
    const start = group.length ? (numbered(before, group[0] as number)?.number ?? 1) : 1;
    for (const m of group) {
      was.set(m, start);
      touched.add(m);
    }
  }
  const moved = new Set(changed);
  const done = new Set<number>();
  const out: ChangeSpec[] = [];
  for (const n of [...touched].sort((a, b) => a - b)) {
    if (n > after.lines || !numbered(after, n)) continue;
    const group = groupOf(after, n);
    const first = group[0] as number;
    if (done.has(first)) continue;
    done.add(first);
    if (inSequenceOnly && !group.every(counts)) continue;
    let next = moved.has(first)
      ? 1
      : (was.get(first) ?? (numbered(after, first) as Numbered).number);
    for (const l of group) {
      const it = numbered(after, l) as Numbered;
      if (it.number !== next) {
        const from = after.line(l).from;
        out.push({ from: from + it.at, to: from + it.end, insert: String(next) });
        // A number that changes width (9. to 10.) moves where its words start: with the piece,
        // its own later lines and items move with them, or they come loose (plan, section 3.8).
        const grow = String(next).length - (it.end - it.at);
        if (inSequenceOnly && grow !== 0) out.push(...shiftOwn(after, l, it.width, grow));
      }
      next++;
    }
  }
  return out;
}

/**
 * The lines that belong to the item on line `n` (indented deeper than its `width`, past blank
 * lines), each moved by `by` columns: spaces added after their indent, or taken from its end.
 */
function shiftOwn(doc: Text, n: number, width: number, by: number): ChangeSpec[] {
  const out: ChangeSpec[] = [];
  const depth = depthOf(quotesOf(doc.line(n).text));
  for (let k = n + 1; k <= doc.lines; k++) {
    const line = doc.line(k);
    // Only the item's own quote marks are taken off: a quote written inside the item
    // (`9. b\n   > words`) is its content, indented like any other.
    const q = quotesTo(line.text, depth);
    const body = line.text.slice(q.length);
    if (body.trim() === "") {
      if (depthOf(quotesOf(line.text)) < depth) break;
      continue;
    }
    const indent = indentOf(body);
    if (depthOf(q) !== depth || widthOf(indent) <= width) break;
    const at = line.from + q.length + indent.length;
    if (by > 0) out.push({ from: at, insert: " ".repeat(by) });
    else if (indent.endsWith(" ".repeat(-by))) out.push({ from: at + by, to: at });
  }
  return out;
}

/** The lines a selection reaches, as indent commands take them. */
function selectedLines(view: EditorView): number[] {
  const { state } = view;
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number;
    let last = state.doc.lineAt(r.to).number;
    if (last > first && state.doc.line(last).from === r.to) last--;
    for (let n = first; n <= last; n++) lines.add(n);
  }
  return [...lines];
}

/** A list item or a task, its marker and the spaces after it: where its words start. */
const ITEM = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)/;
/** A list item's line, after any quote marks (whose level is said, levelSaid.ts). */
const LIST_LINE = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]|$)/;
const indentOf = (text: string) => (/^[ \t]*/.exec(text) as RegExpExecArray)[0];
/** A line's text after its quote marks. */
const bodyOf = (text: string) => text.slice(quotesOf(text).length);
const isList = (n: SyntaxNode | null) => n?.name === "BulletList" || n?.name === "OrderedList";

/** Code keeps its own indentation, even when its words happen to look like list items. */
function codeLine(state: EditorState, n: number): boolean {
  const line = state.doc.line(n);
  const q = quotesOf(line.text);
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(
    line.from + q.length + indentOf(line.text.slice(q.length)).length,
    1,
  );
  for (; node; node = node.parent)
    if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
  return false;
}

/** The parser's ListItem whose marker starts this line, or null. */
function itemNodeAt(state: EditorState, n: number): SyntaxNode | null {
  const line = state.doc.line(n);
  const q = quotesOf(line.text);
  const at = line.from + q.length + indentOf(line.text.slice(q.length)).length;
  const tree = ensureSyntaxTree(state, line.to, 50) ?? syntaxTree(state);
  const mark = tree.resolveInner(at, 1);
  return mark.name === "ListMark" && mark.from === at ? mark.parent : null;
}

/** An item line's indent after its quote marks, and the column (after the quotes) its words start. */
function shapeOf(doc: Text, n: number): { own: string; words: number } | null {
  const m = ITEM.exec(bodyOf(doc.line(n).text));
  if (!m) return null;
  const own = m[1] as string;
  // Up to four spaces after the marker are part of the item's indent; more start a code block.
  const gap = widthOf(m[3] as string) > 4 ? 1 : widthOf(m[3] as string);
  return { own, words: widthOf(own) + (m[2] as string).length + gap };
}

/** Where Tab or Shift-Tab takes the shallowest item selected, with the list-writing piece. */
interface Lead {
  /** That item's line, and its indent after the quote marks. */
  n: number;
  own: string;
  /** Its new indent; deeper selected items keep their place under it. */
  target: string;
  /** Tab: where the item that becomes its parent starts. */
  parentFrom: number;
}

/** The shallowest selected item, first in reading order. */
function shallowest(doc: Text, lines: number[], code: Set<number>) {
  let best: { n: number; own: string } | null = null;
  for (const n of [...lines].sort((a, b) => a - b)) {
    if (code.has(n)) continue;
    const s = shapeOf(doc, n);
    if (s && (!best || widthOf(s.own) < widthOf(best.own))) best = { n, own: s.own };
  }
  return best;
}

/**
 * How the note already nests its lists, from the first nested item in this list, else in the
 * whole note: with tabs, or with spaces (to the parent's words column, or a set number).
 */
function nestingOf(state: EditorState, near: SyntaxNode) {
  let top = near;
  for (let n: SyntaxNode | null = near; n; n = n.parent) if (isList(n)) top = n;
  const look = (from: number, to: number) => {
    let found: SyntaxNode | null = null;
    syntaxTree(state).iterate({
      from,
      to,
      enter: (n) => {
        if (found) return false;
        if (n.name === "ListItem" && n.node.parent?.parent?.name === "ListItem") {
          found = n.node;
          return false;
        }
        return undefined;
      },
    });
    return found as SyntaxNode | null;
  };
  const kid = look(top.from, top.to) ?? look(0, state.doc.length);
  const up = kid?.parent?.parent;
  if (!kid || !up) return null;
  const k = shapeOf(state.doc, state.doc.lineAt(kid.from).number);
  const p = shapeOf(state.doc, state.doc.lineAt(up.from).number);
  if (!k || !p) return null;
  const extra = k.own.startsWith(p.own) ? k.own.slice(p.own.length) : k.own;
  return {
    tabs: extra.includes("\t"),
    cols: widthOf(k.own) - widthOf(p.own),
    minimal: widthOf(k.own) === p.words,
  };
}

/**
 * Tab's place for the shallowest selected item (docs/list-writing-plan.md, section 3.11): under
 * the item above it, at the indent of that item's own list if it has one, else nested the way the
 * note nests (spaces or tabs), the editor's tab only where the note has no nesting yet; never
 * fewer columns than the parent's words, nor so many that the line turns to code. "none" for a
 * list's first item, which has nothing to go under; null when no item is selected.
 */
function tabLead(
  state: EditorState,
  lines: number[],
  code: Set<number>,
  unit: string,
): Lead | "none" | null {
  const { doc } = state;
  const best = shallowest(doc, lines, code);
  const item = best && itemNodeAt(state, best.n);
  if (!best || !item) return null;
  // In a quote, the quote marks of each line sit between the items.
  let prev = item.prevSibling;
  while (prev?.name === "QuoteMark") prev = prev.prevSibling;
  if (prev?.name !== "ListItem") return "none";
  const parentLine = doc.lineAt(prev.from);
  const parent = shapeOf(doc, parentLine.number);
  if (!parent) return null;
  const lead = (target: string): Lead => ({ ...best, target, parentFrom: prev.from });
  // The item above has a list already: the item joins it, at its indent.
  for (let c = prev.lastChild; c; c = c.prevSibling) {
    if (!isList(c)) continue;
    const first = c.getChild("ListItem");
    const s = first && shapeOf(doc, doc.lineAt(first.from).number);
    if (s) return lead(s.own);
    break;
  }
  const min = parent.words;
  const spaces = (cols: number) => parent.own + " ".repeat(Math.max(0, cols));
  const style = nestingOf(state, prev);
  let target: string;
  if (style?.tabs) target = `${parent.own}\t`;
  else if (style) target = spaces(style.minimal ? min - widthOf(parent.own) : style.cols);
  // In a quote, a tab's width depends on the quote marks before it: spaces say what is meant.
  else if (quotesOf(parentLine.text)) target = spaces(min - widthOf(parent.own));
  else target = parent.own + unit;
  const w = widthOf(target);
  if (w < min || w > min + 3) target = spaces(min - widthOf(parent.own));
  return lead(target);
}

/** Shift-Tab's place for the shallowest selected item: its parent item's indent. */
function outdentLead(state: EditorState, lines: number[], code: Set<number>): Lead | null {
  const best = shallowest(state.doc, lines, code);
  const item = best && itemNodeAt(state, best.n);
  const up = item?.parent?.parent;
  if (!best || up?.name !== "ListItem") return null;
  const p = shapeOf(state.doc, state.doc.lineAt(up.from).number);
  return p ? { ...best, target: p.own, parentFrom: up.from } : null;
}

/** An item line's new indent when the lead moves: the same step as the lead, if it sits under it. */
function followLead(lead: Lead | null, own: string): string | null {
  return lead && own.startsWith(lead.own) ? lead.target + own.slice(lead.own.length) : null;
}

/**
 * Tab over selected lines: a list item moves in a level, as in Obsidian, and its own following
 * lines with it. A line of words that is not an item moves in only as far as the words of the item
 * above it, so it becomes part of that item, and no further: four more columns would make it a code
 * block, its lines drawn ragged (22 October 2026, a task's description lines). Words with no
 * item above, or already part of it, stay where they are. Inside a quote, all of this happens
 * after the quote marks. With a `lead` (the list-writing piece), items move to its place.
 */
function indentChanges(
  doc: Text,
  lines: number[],
  unit: string,
  code: Set<number>,
  lead: Lead | null,
): ChangeSpec[] {
  const chosen = new Set(lines);
  const out: ChangeSpec[] = [];
  /** The new indent of each line handled so far (after its quote marks), by line number. */
  const now = new Map<number, string>();
  for (const n of [...lines].sort((a, b) => a - b)) {
    const line = doc.line(n);
    const at = line.from + quotesOf(line.text).length;
    const body = bodyOf(line.text);
    if (body.trim() === "") continue;
    const own = indentOf(body);
    if (code.has(n)) {
      out.push({ from: at, insert: unit });
      continue;
    }
    if (ITEM.test(body)) {
      const target = followLead(lead, own);
      if (target === null || target === unit + own) out.push({ from: at, insert: unit });
      else out.push({ from: at, to: at + own.length, insert: target });
      now.set(n, target ?? unit + own);
      continue;
    }
    // The item these words go with: the nearest one above, past blank lines and past lines that
    // are already its words or are moving in with these.
    let owner = 0;
    for (let k = n - 1; k >= 1; k--) {
      const t = bodyOf(doc.line(k).text);
      if (t.trim() === "") continue;
      if (ITEM.test(t)) {
        owner = k;
        break;
      }
      if (!chosen.has(k) && widthOf(indentOf(t)) === 0) break;
    }
    if (!owner) continue;
    const m = ITEM.exec(bodyOf(doc.line(owner).text)) as RegExpExecArray;
    const ownerIndent = now.get(owner) ?? (m[1] as string);
    // Up to four spaces after the marker are part of the item's indent; more start a code block.
    const gap = widthOf(m[3] as string) > 4 ? 1 : (m[3] as string).length;
    const words = ownerIndent + " ".repeat((m[2] as string).length + gap);
    // Already the owner's words, and the owner moved in: they move in with it.
    const within = widthOf(own) >= widthOf(m[1] as string) + (m[2] as string).length + gap;
    // Moving with an owner that moved: by the owner's own step, so the line stays its words.
    const ownerNow = now.get(owner);
    const ownerWas = m[1] as string;
    const target =
      ownerNow !== undefined && within
        ? own.startsWith(ownerWas)
          ? ownerNow + own.slice(ownerWas.length)
          : unit + own
        : words;
    if (widthOf(target) <= widthOf(own)) continue;
    out.push({ from: at, to: at + own.length, insert: target });
    now.set(n, target);
  }
  return out;
}

/** Indent or outdent as CodeMirror does, with the lists' numbers put right in the same edit. */
export const changeLevel = (more: boolean) => (view: EditorView) =>
  withQuotes(view.state.facet(listWriting), () => changeLevelIn(more, view));

function changeLevelIn(more: boolean, view: EditorView): boolean {
  if (view.state.facet(listWriting)) {
    // Tab and Shift-Tab while composing belong to the input method (some pick candidates with it).
    if (view.composing) return false;
    return levelLines(view, selectedLines(view), more);
  }
  if (more) return indent(view);
  const lines = selectedLines(view).filter(
    (n) => numbered(view.state.doc, n) && !codeLine(view.state, n),
  );
  const command = indentLess;
  if (!lines.length) return command(view);
  const before = view.state.doc;
  let done = false;
  command({
    state: view.state,
    dispatch: (tr) => {
      const fix = renumber(before, tr.state.doc, lines);
      const set = tr.state.changes(fix);
      view.dispatch({
        changes: tr.changes.compose(set),
        selection: EditorSelection.create(
          tr.newSelection.ranges.map((r) => r.map(set, 1)),
          tr.newSelection.mainIndex,
        ),
        userEvent: "delete.dedent",
        scrollIntoView: true,
      });
      done = true;
    },
  });
  return done;
}

/** Tab over the selected lines (indentChanges), the lists' numbers put right in the same edit. */
function indent(view: EditorView): boolean {
  return levelLines(view, selectedLines(view), true);
}

/**
 * Shift-Tab's step on one line, after its quote marks: its first tab, or its spaces back to the
 * column a tab stops at; with a `lead` (the list-writing piece), items go to the lead's place.
 */
function outdentChanges(
  doc: Text,
  lines: number[],
  lead: Lead | null,
  floors: Map<number, number>,
): ChangeSpec[] {
  const out: ChangeSpec[] = [];
  for (const n of lines) {
    const line = doc.line(n);
    const at = line.from + quotesOf(line.text).length;
    const body = bodyOf(line.text);
    const ws = indentOf(body);
    if (body.trim() === "" || !ws) continue;
    // An item follows the lead; so do the lead's own later lines (its words, a quote inside it),
    // by the lead's step, so they stay its words (review, step 8: they lost four columns).
    const floor = floors.get(n);
    const target =
      floor === undefined && (ITEM.test(body) || (lead && widthOf(ws) > widthOf(lead.own)))
        ? followLead(lead, ws)
        : null;
    if (target !== null) {
      out.push({ from: at, to: at + ws.length, insert: target });
      continue;
    }
    const spaces = (/^ */.exec(ws) as RegExpExecArray)[0].length;
    let take = ws.startsWith("\t") ? 1 : ((spaces - 1) % 4) + 1;
    // Code goes out no further than its fence: past it, it would leave the item it is in.
    while (take > 0 && widthOf(ws.slice(take)) < (floor ?? 0)) take--;
    if (take) out.push({ from: at, to: at + take });
  }
  return out;
}

/**
 * Whether, after Tab, the lead item reads as an item under the one it went under: the read-again
 * rule (docs/list-writing-plan.md, section 6). If Markdown would read the line as code or as more
 * words of the item above, Tab does nothing.
 */
function readsAsChild(state: EditorState, changes: ChangeSet, lead: Lead): boolean {
  // Only the text is asked about: no filter (at rest, say) may stand in the way of reading it.
  const next = state.update({ changes, filter: false }).state;
  const up = itemNodeAt(next, lead.n)?.parent?.parent;
  return up?.name === "ListItem" && up.from === changes.mapPos(lead.parentFrom, -1);
}

/**
 * Lines moved in (as Tab does) or out a level, the lists' numbers put right, as one change. The
 * block menu's Indent and Outdent pass their own annotations, so the step is made at rest too.
 * With the list-writing piece, Tab follows the list's own indent and does nothing on a list's
 * first item, Shift-Tab takes an item to its parent's indent, and only lists that counted on by
 * one are renumbered (docs/list-writing-plan.md, sections 3.8 and 3.11).
 */
export function levelLines(
  view: EditorView,
  lines: number[],
  more: boolean,
  annotations: Annotation<unknown>[] = [],
): boolean {
  return withQuotes(view.state.facet(listWriting), () =>
    levelLinesIn(view, lines, more, annotations),
  );
}

function levelLinesIn(
  view: EditorView,
  chosen: number[],
  more: boolean,
  annotations: Annotation<unknown>[],
): boolean {
  const { state } = view;
  const follow = state.facet(listWriting);
  // With the piece, an item takes its own later lines and the items under it along (plan, section
  // 3.6), so a parent never leaves its children behind at the old level.
  const held = follow ? withoutFences(state, chosen, more) : null;
  // Only fences: they move with their item alone. The key is still taken.
  if (held && held.lines.length === 0 && chosen.length) return true;
  let lines = held ? withOwnLines(state, held.lines) : chosen;
  let floors = held?.floors ?? new Map<number, number>();
  const unit = state.facet(indentUnit);
  const code = new Set(lines.filter((n) => codeLine(state, n)));
  // With the piece, the quotes that hold the first chosen line are the only quote marks of the
  // lines it moves: a quote written inside an item is its words, never a lead of its own (Codex).
  const was = quoteCap;
  if (follow && chosen.length)
    quoteCap = depthOf(quotesOf(state.doc.line(chosen.reduce((a, b) => Math.min(a, b))).text));
  let lead: Lead | null = null;
  let changes: ChangeSet;
  try {
    if (follow) {
      const found = more ? tabLead(state, lines, code, unit) : outdentLead(state, lines, code);
      // A list's first item: nothing to go under. The key is still taken, so the focus stays.
      if (found === "none") return true;
      lead = found;
      // An item with no level to go out to stays, and so does what it holds.
      if (!more && !lead) {
        lines = held?.stay.lines ?? chosen;
        floors = held?.stay.floors ?? floors;
      }
    }
    changes = state.changes(
      more
        ? indentChanges(state.doc, lines, unit, code, lead)
        : outdentChanges(state.doc, lines, lead, floors),
    );
  } finally {
    quoteCap = was;
  }
  // Nothing to move: the key is still taken, so the focus stays in the note.
  if (changes.empty) return true;
  if (more && lead && !readsAsChild(state, changes, lead)) return true;
  const after = changes.apply(state.doc);
  const set = ChangeSet.of(
    renumber(
      state.doc,
      after,
      chosen.filter((n) => numbered(state.doc, n) && !code.has(n)),
      follow,
    ),
    after.length,
  );
  const all = changes.compose(set);
  const items = follow
    ? lines.filter((n) => !code.has(n) && LIST_LINE.test(state.doc.line(n).text))
    : [];
  const firstItem = items.length ? items.reduce((a, b) => Math.min(a, b)) : undefined;
  const said = firstItem === undefined ? null : all.mapPos(state.doc.line(firstItem).from, -1);
  view.dispatch({
    changes: all,
    selection: EditorSelection.create(
      state.selection.ranges.map((r) => r.map(changes, 1).map(set, 1)),
      state.selection.mainIndex,
    ),
    userEvent: more ? "input.indent" : "delete.dedent",
    scrollIntoView: true,
    // With the piece, the new level of the first item moved is said (levelSaid.ts, section 9);
    // nothing when no item moved (paragraphs, words under an item).
    ...(said !== null ? { effects: sayLevel.of(said) } : {}),
    // With the piece, each level change is one undo step of its own (docs/list-writing-plan.md, 5).
    annotations:
      follow && !annotations.some((a) => a.type === isolateHistory)
        ? [isolateHistory.of("full"), ...annotations]
        : annotations,
  });
  return true;
}

interface Held {
  lines: number[];
  /** How far out each line of code may go: to its fence's own column. */
  floors: Map<number, number>;
}

/**
 * The chosen lines without a code block's fences, which move only with the item that holds them: one
 * fence alone, moved, left the rest of the note in the code (Desk's review, 19 December 2026). Code
 * whose item moves goes with it whole; `stay`: the same when no item moves. Tab over code and lines
 * after it moves those lines alone.
 */
function withoutFences(state: EditorState, chosen: number[], more: boolean): Held & { stay: Held } {
  const stay: Held = { lines: [], floors: new Map() };
  /** The opening fence of each chosen line of code or fence. */
  const opens = new Map<number, number>();
  let block: { to: number; open: number; close: number | null; floor: number } | null = null;
  for (const n of [...chosen].sort((a, b) => a - b)) {
    const line = state.doc.line(n);
    if (!block || line.from > block.to) {
      const code = blockOf(state, line);
      block = null;
      if (code?.name === "FencedCode") {
        const first = state.doc.lineAt(code.from);
        const before = state.sliceDoc(first.from + quotesOf(first.text).length, code.from);
        block = { to: code.to, ...fenceLines(state, code), floor: widthOf(before) };
      }
    }
    // Code opened on an item's own line ("- ```") moves as that item does.
    if (!block || (n === block.open && itemNodeAt(state, n))) {
      stay.lines.push(n);
      continue;
    }
    opens.set(n, block.open);
    if (n === block.open || n === block.close) continue;
    stay.lines.push(n);
    stay.floors.set(n, block.floor);
  }
  const others = stay.lines.filter((n) => !opens.has(n));
  const moving = new Set(withOwnLines(state, others));
  const goes = (n: number) => moving.has(opens.get(n) ?? n);
  return {
    lines: stay.lines.filter((n) => goes(n) || !more || others.length === 0),
    floors: new Map([...stay.floors].filter(([n]) => !goes(n))),
    stay,
  };
}

/** The lines chosen, and each chosen item's own later lines and the items under it. */
function withOwnLines(state: EditorState, lines: number[]): number[] {
  const out = new Set(lines);
  for (const n of lines) {
    if (codeLine(state, n)) continue;
    const item = itemNodeAt(state, n);
    if (!item) continue;
    const last = state.doc.lineAt(item.to).number;
    for (let k = n + 1; k <= last; k++) out.add(k);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The number an item shows when it is nested in numbered items (14 October 2026): "2.1" for
 * the first item of the list under item 2, "2.1.1" one level deeper, then the delimiter the item
 * was written with. Display only; the file keeps "1.". `above` holds the numbers of the ancestor
 * items, outermost first; it is empty, so the label is a plain "1.", for a top-level list.
 */
export function numberLabel(above: number[], own: number, delimiter: string): string {
  return `${[...above, own].join(".")}${delimiter}`;
}

/**
 * An item's number as markdown counts it, as Reading does: the list's first written number, then
 * one more for each item before it. "1. 1. 1." reads 1, 2, 3 in both modes.
 */
function counted(item: SyntaxNode, slice: (from: number, to: number) => string): number | null {
  const list = item.parent;
  const first = list?.getChild("ListItem")?.getChild("ListMark");
  const start = first ? /^(\d+)/.exec(slice(first.from, first.to)) : null;
  if (!start) return null;
  let n = Number(start[1]);
  for (let s = item.prevSibling; s; s = s.prevSibling) if (s.name === "ListItem") n++;
  return n;
}

/**
 * The label to draw for the mark of an item of a numbered list, or null if it is not one. Every
 * number is counted as markdown counts it (so a list starting at 3 gives 3.1, and "1. 1." gives 2.1
 * under its second item, as Reading shows); a bullet among the ancestors makes the number plain.
 */
export function labelOfMark(
  mark: SyntaxNode,
  slice: (from: number, to: number) => string,
): string | null {
  const m = /^(\d+)([.)])$/.exec(slice(mark.from, mark.to));
  const item = mark.parent;
  if (!m || item?.name !== "ListItem" || item.parent?.name !== "OrderedList") return null;
  const own = counted(item, slice) ?? Number(m[1]);
  const above: number[] = [];
  let list: SyntaxNode | null = item.parent;
  for (;;) {
    const up: SyntaxNode | null = list?.parent ?? null;
    if (up?.name !== "ListItem") break;
    // A bullet anywhere above: the numbers stay plain.
    if (up.parent?.name !== "OrderedList") return numberLabel([], own, m[2] as string);
    const n = counted(up, slice);
    if (n === null) return numberLabel([], own, m[2] as string);
    above.unshift(n);
    list = up.parent;
  }
  return numberLabel(above, own, m[2] as string);
}
