// Moving blocks while editing (docs/block-move-plan.md). A unit is a top-level block, a list item
// with everything under it, or a heading with its section. Alt-Shift-Up and Down move the units
// the selection touches; a handle beside the unit under the mouse drags it, and a click on the
// handle opens its menu (Cmd-/ opens it from the keyboard). Every move is read again before it is
// made, and nothing moves that would read differently (rule 6).

import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, foldable, foldEffect, unfoldEffect } from "@codemirror/language";
import {
  ChangeSet,
  type EditorState,
  type Extension,
  Prec,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Text,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import {
  type Block,
  blockAt,
  copyOfUnit,
  deleteUnit,
  edgeRun,
  type List,
  liftItems,
  type Moved,
  moveRun,
  placesOf,
  type Run,
  readBlocks,
  readsTheSameAround,
  runOf,
  runOfUnit,
  stepRun,
  type Unit,
  unitAt,
} from "../blocks.ts";
import { dimOn, setDim } from "../dimStore.ts";
import { keysHere } from "../keysHere.ts";
import { printPage } from "../windowPrint.ts";
import { askChangeRepeat } from "./changeRepeat.ts";
import { hint, revealPosition, typingBegan } from "./cursor.ts";
import { type BlockCursor, cursorField, setCursor } from "./cursorState.ts";
import { emojiMarks } from "./emoji.ts";
import { openEmojiPicker } from "./emojiPicker.ts";
import { setFind } from "./find.ts";
import { foldedAt, parsedTo } from "./folds.ts";
import { imeEvent } from "./ime.ts";
import { openMenuAt, openMenuOn } from "./insert.ts";
import { caretLink } from "./linkEdges.ts";
import { listWriting } from "./listMarks.ts";
import { numbersPutRight } from "./listNumbers.ts";
import { showSource } from "./listSource.ts";
import { letterOf, type MenuName, rowFor } from "./menuLetters.ts";
import { pickIcon } from "./noteIcon.ts";
import { levelLines } from "./numbers.ts";
import { acceptOffer, askNow, offerAt } from "./offer.ts";
import {
  askEarlier,
  earlierChoices,
  everyChoices,
  taskWhen,
  writeEarlier,
  writeEvery,
} from "./remindEarlier.ts";
import { dayWords } from "./repeatStory.ts";
import { repeatActions } from "./repeatTick.ts";
import { caretOpen, control, focusOwner, isResting, ownerOf, rest } from "./resting.ts";
import { noteTitle, TITLE_SOURCE, titleBefore } from "./rhythm.ts";
import { askAbout } from "./selectionBar.ts";
import { echoRuns, inEchoes } from "./stay.ts";
import { caretTitle } from "./titleLink.ts";
import { noteBullet, TURN_KINDS, type TurnKind, turnInto, turnList } from "./turn.ts";

/** What the page around the editor does for a move to another note. */
export interface BlockActions {
  /** Move this unit to another note: its first and last line (from 1), and what it is. */
  toNote?(u: { first: number; last: number; label: string; level?: number }): void;
  /** Open the margin's card for the block at a position (the story of that block). */
  story?(at: number): void;
}

/** How long the first full read of a long note may take before moves give up on it. */
const READ_MS = 200;
const TOO_LONG = "This note is too long to move blocks in";
const HELD = "Held while the note changes";
const ECHOES_LAST = "Echoes stay at the end";
/** Why a piece of the note that holds its Echoes is not moved to another note, nor copied in this one. */
const ECHOES_HERE = "Echoes stay in this note";
const ECHOES_ONCE = "Echoes are shown once";
/** Whether a piece of the note holds any of its Echoes (a heading of yours above them, say). */
const holdsEchoes = (state: EditorState, u: { from: number; to: number } | null | undefined) =>
  !!u && echoRuns(state).some((h) => h.from < u.to && h.to > u.from);

const reduced = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** A top-level block, or a list item with what is under it: what the margin marks and selects. */
export interface BlockSpan {
  from: number;
  to: number;
}

const spans = new WeakMap<Text, BlockSpan[]>();
/** The blocks if they are already worked out for this text: no parse, so safe while typing. */
export function knownBlockSpans(state: EditorState): BlockSpan[] | null {
  return spans.get(state.doc) ?? null;
}
/** The note's blocks for the margin, in order: each list item is a block, nested ones after it. */
export function blockSpans(state: EditorState): BlockSpan[] | null {
  const kept = spans.get(state.doc);
  if (kept) return kept;
  const r = read(state);
  if (!r) return null;
  const out: BlockSpan[] = [];
  const walk = (list: List) =>
    list.items.forEach((it) => {
      out.push({ from: it.from, to: it.to });
      for (const l of it.lists) walk(l);
    });
  for (const b of r.blocks) {
    if (b.list) walk(b.list);
    else out.push({ from: b.from, to: b.to });
  }
  spans.set(state.doc, out);
  return out;
}

/** The block a position is in: the last one starting at or before it, if it reaches it. */
export function spanAt(list: BlockSpan[], pos: number): BlockSpan | undefined {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((list[mid] as BlockSpan).from <= pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  // Nested items start after their parent: the innermost one that still reaches the position.
  for (let i = found; i >= 0 && i > found - 40; i--) {
    const b = list[i] as BlockSpan;
    if (b.to >= pos) return b;
  }
  return list[found];
}

/** The note read as blocks, once per version of its text. */
const readings = new WeakMap<Text, { text: string; blocks: Block[] }>();
function read(state: EditorState): { text: string; blocks: Block[] } | null {
  const kept = readings.get(state.doc);
  if (kept) return kept;
  const tree = ensureSyntaxTree(state, state.doc.length, READ_MS);
  if (!tree) return null;
  const text = state.doc.toString();
  const r = { text, blocks: readBlocks(text, tree) };
  readings.set(state.doc, r);
  return r;
}

/** The note read as blocks, for the block cursor (live/cursor.ts): the same reading the handle uses. */
export const readNote = read;

// ---------------------------------------------------------------------------------------------
// Where a moved unit landed: tinted for a moment. A section being dragged: shaded.

const marks = StateEffect.define<{
  landed?: [number, number] | null;
  dragged?: [number, number] | null;
}>();
const markField = StateField.define<{
  landed: [number, number] | null;
  dragged: [number, number] | null;
  deco: DecorationSet;
}>({
  create: () => ({ landed: null, dragged: null, deco: Decoration.none }),
  update(v, tr) {
    let { landed, dragged } = v;
    if (tr.docChanged) {
      const map = (r: [number, number] | null): [number, number] | null =>
        r ? [tr.changes.mapPos(r[0], 1), tr.changes.mapPos(r[1], -1)] : null;
      landed = map(landed);
      dragged = map(dragged);
    }
    let changed = tr.docChanged;
    for (const e of tr.effects)
      if (e.is(marks)) {
        if (e.value.landed !== undefined) landed = e.value.landed;
        if (e.value.dragged !== undefined) dragged = e.value.dragged;
        changed = true;
      }
    if (!changed) return v;
    const b = new RangeSetBuilder<Decoration>();
    const doc = tr.state.doc;
    const lines: Array<[number, string]> = [];
    for (const [r, cls] of [
      [landed, "cm-block-landed"],
      [dragged, "cm-block-dragged"],
    ] as const) {
      if (!r || r[1] < r[0]) continue;
      for (let l = doc.lineAt(r[0]).number; l <= doc.lineAt(Math.min(r[1], doc.length)).number; l++)
        lines.push([doc.line(l).from, cls]);
    }
    lines.sort((x, y) => x[0] - y[0]);
    for (const [from, cls] of lines) b.add(from, from, Decoration.line({ class: cls }));
    return { landed, dragged, deco: b.finish() };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/** Tint lines (from 1) for a moment, as where a moved block landed. */
export function showLandedLines(view: EditorView, first: number, last: number) {
  const doc = view.state.doc;
  if (first < 1 || first > doc.lines) return;
  showLanded(view, doc.line(first).from, doc.line(Math.min(last, doc.lines)).to);
}

/**
 * Where a file the note's files row went to: its line glows for a moment, a still outline when the
 * system asks for reduced motion (docs/note-files-plan.md, section 1).
 */
export function showFileLanded(view: EditorView, line: number) {
  const doc = view.state.doc;
  if (line < 1 || line > doc.lines) return;
  const l = doc.line(line);
  view.dispatch({ effects: marks.of({ landed: [l.from, l.to] }) });
  // A second tile pressed while the first glows: its own glow lasts its full time.
  clearTimeout(fileLandedTimers.get(view));
  fileLandedTimers.set(
    view,
    setTimeout(
      () => {
        if (view.dom.isConnected) view.dispatch({ effects: marks.of({ landed: null }) });
      },
      reduced() ? 1600 : 1200,
    ),
  );
}
const fileLandedTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

function showLanded(view: EditorView, from: number, to: number) {
  if (reduced()) return;
  view.dispatch({ effects: marks.of({ landed: [from, to] }) });
  setTimeout(() => {
    if (view.dom.isConnected) view.dispatch({ effects: marks.of({ landed: null }) });
  }, 1200);
}

// ---------------------------------------------------------------------------------------------
// Making a move.

/** The smallest change that turns `a` into `b`. */
function difference(a: string, b: string) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { from: s, to: a.length - e, insert: b.slice(s, b.length - e) };
}

/** A move worked out, ready to check and make. */
interface Plan {
  moved: Moved;
  /** What rule 6 allows: blocks moved whole, or items, with this many more lists. */
  kind: "blocks" | "items";
  lists: number;
  /** Where the moved text started before. */
  oldFrom: number;
}

const runFrom = (blocks: Block[], run: Run) =>
  run.level === "items" ? (run.list.items[run.start]?.from ?? 0) : (blocks[run.start]?.from ?? 0);

function plan(
  text: string,
  blocks: Block[],
  run: Run,
  moved: Moved | null,
  lift = false,
): Plan | null {
  if (!moved) return null;
  const kind = run.level === "items" && !lift ? "items" : lift ? "items" : "blocks";
  const p: Plan = { moved, kind, lists: lift ? 1 : 0, oldFrom: runFrom(blocks, run) };
  // A whole list moved as a block, by an item run that covers it: blocks.
  if (run.level === "items" && !lift && moved && isWholeListStep(run)) p.kind = "blocks";
  return readsTheSameAround(text, moved.text, blocks, p.kind, p.lists) ? p : null;
}

const isWholeListStep = (run: Run) =>
  run.level === "items" && run.start === 0 && run.end === run.list.items.length - 1;

/** One step up or down for a run, as a plan; null when it cannot go there. */
function stepPlan(text: string, blocks: Block[], run: Run, by: -1 | 1): Plan | null {
  const moved = stepRun(text, blocks, run, by);
  const lift =
    run.level === "items" &&
    run.list.block !== undefined &&
    !isWholeListStep(run) &&
    ((by < 0 && run.start === 0) || (by > 0 && run.end === run.list.items.length - 1));
  return plan(text, blocks, run, moved, lift) ?? joinPlan(text, blocks, run, moved, lift, by);
}

/**
 * Items that step out of their list and land beside another list would run into it, so the plain
 * step reads differently and was refused: Move then did nothing, after working once (13
 * October 2026). Instead they join that list, as its last items going up or its first going down.
 */
function joinPlan(
  text: string,
  blocks: Block[],
  run: Run,
  moved: Moved | null,
  lift: boolean,
  by: -1 | 1,
): Plan | null {
  if (!moved || run.level !== "items") return null;
  if (!lift && !isWholeListStep(run)) return null;
  const t = moved.text;
  let joined: Moved;
  if (by < 0) {
    const gap = /(?:\r?\n)[ \t]*(?:\r?\n[ \t]*)+$/.exec(t.slice(0, moved.from));
    if (!gap) return null;
    const nl = gap[0].startsWith("\r\n") ? "\r\n" : "\n";
    const cut = gap[0].length - nl.length;
    joined = {
      text: t.slice(0, moved.from - gap[0].length) + nl + t.slice(moved.from),
      from: moved.from - cut,
      to: moved.to - cut,
    };
  } else {
    const gap = /^(?:\r?\n)[ \t]*(?:\r?\n[ \t]*)+/.exec(t.slice(moved.to));
    if (!gap) return null;
    const nl = gap[0].startsWith("\r\n") ? "\r\n" : "\n";
    joined = {
      text: t.slice(0, moved.to) + nl + t.slice(moved.to + gap[0].length),
      from: moved.from,
      to: moved.to,
    };
  }
  // A lifted run joins a list instead of making one; a whole list joins another, one list fewer.
  const lists = lift ? 0 : -1;
  const p: Plan = { moved: joined, kind: "items", lists, oldFrom: runFrom(blocks, run) };
  return readsTheSameAround(text, joined.text, blocks, "items", lists) ? p : null;
}

/** A planned move as a transaction: only the text between the two places changes. */
function moveOf(state: EditorState, p: Plan, keepSelection: boolean, several: boolean) {
  const before = state.doc.toString();
  const d = difference(before, p.moved.text);
  const s = state.selection.main;
  const len = p.moved.to - p.moved.from;
  // Within one unit its text moves whole, so the selection keeps its place in it; across several,
  // the gaps between them may change, so it covers them all.
  const map = (pos: number) =>
    Math.min(Math.max(p.moved.from + (pos - p.oldFrom), p.moved.from), p.moved.from + len);
  const selection = !keepSelection
    ? { anchor: p.moved.from }
    : several
      ? s.anchor <= s.head
        ? { anchor: p.moved.from, head: p.moved.to }
        : { anchor: p.moved.to, head: p.moved.from }
      : { anchor: map(s.anchor), head: map(s.head) };
  const { changes, set } = withNumbers(state, {
    from: d.from,
    to: d.to,
    insert: d.insert.split("\n").join(state.lineBreak),
  });
  const at = (pos: number, side: -1 | 1) => set.mapPos(pos, side);
  const from = at(p.moved.from, -1);
  const to = at(p.moved.to, 1);
  const tr = state.update({
    changes,
    selection: { anchor: at(selection.anchor, 1), head: at(selection.head ?? selection.anchor, 1) },
    // At rest the page scrolls by the least that shows the block (below), never by a jump.
    ...(isResting(state) ? {} : { scrollIntoView: true }),
    userEvent: "move",
    // A move is its own step in the undo history, never joined with typing after it; made at rest
    // too, as a control's.
    annotations: [isolateHistory.of("full"), control.of(true)],
  });
  return { tr, from, to };
}

/** Whether a planned move is let through: the note's Echoes stay whole and last (daysSection.ts). */
const letThrough = (state: EditorState, p: Plan) =>
  !echoRuns(state).length || moveOf(state, p, false, false).tr.docChanged;

/** Make a planned move; false when the note's Echoes stand in its way. */
function make(view: EditorView, p: Plan, keepSelection: boolean, several = false): boolean {
  const { tr, from, to } = moveOf(view.state, p, keepSelection, several);
  if (!tr.docChanged) return false;
  view.dispatch(tr);
  showLanded(view, from, to);
  showAt(view, from);
  return true;
}

/**
 * A change, with the list-writing piece, and the numbers of the lists it touched put right in the
 * same step (listNumbers.ts, plan section 3.8); `set` maps a place after the change to after both.
 */
function withNumbers(state: EditorState, change: { from: number; to: number; insert: string }) {
  const first = state.changes(change);
  if (!state.facet(listWriting)) return { changes: first, set: ChangeSet.empty(first.newLength) };
  const next = state.update({ changes: first, filter: false }).state;
  const set = next.changes(numbersPutRight(state, next, first));
  return { changes: first.compose(set), set };
}

/**
 * The last move made by the keys or the menu's Move up and down, so the move straight back gives
 * exactly the text there was: blocks that become neighbours get a blank line between them, which
 * an ordinary move back would keep.
 */
const lastStep = new WeakMap<
  EditorView,
  { by: -1 | 1; at: number; before: string; after: string; anchor: number; head: number }
>();

/** Step the run at a place (or the selection's) up or down. */
function stepAt(view: EditorView, by: -1 | 1, unitPos?: number): boolean {
  // Held still, while it is saved for a move to another note or a rename: nothing moves.
  if (view.state.readOnly) return true;
  const now = view.state.doc.toString();
  const last = lastStep.get(view);
  const s = view.state.selection.main;
  if (
    last &&
    last.by === -by &&
    last.after === now &&
    (unitPos === undefined || unitPos === last.at)
  ) {
    // Straight back: the text as it was, the selection where it was.
    lastStep.delete(view);
    const d = difference(now, last.before);
    view.dispatch({
      changes: { from: d.from, to: d.to, insert: d.insert.split("\n").join(view.state.lineBreak) },
      selection: {
        anchor: Math.min(last.anchor, last.before.length),
        head: Math.min(last.head, last.before.length),
      },
      annotations: [control.of(true), isolateHistory.of("full")],
      ...(isResting(view.state) ? {} : { scrollIntoView: true }),
      userEvent: "move",
    });
    showAt(view, Math.min(last.anchor, last.head, last.before.length));
    return true;
  }
  const r = read(view.state);
  if (!r) return true;
  const run =
    unitPos === undefined
      ? runOf(r.text, r.blocks, s.from, s.to)
      : (() => {
          const u = unitAt(r.text, r.blocks, unitPos);
          return u ? runOfUnit(u) : undefined;
        })();
  if (!run) return true;
  const p = stepPlan(r.text, r.blocks, run, by);
  if (!p) return true;
  if (!make(view, p, unitPos === undefined, run.level !== "section" && run.end > run.start))
    return true;
  lastStep.set(view, {
    by,
    at: p.moved.from,
    before: now,
    after: view.state.doc.toString(),
    anchor: s.anchor,
    head: s.head,
  });
  return true;
}

function edgeAt(view: EditorView, edge: "top" | "bottom", unitPos?: number): boolean {
  if (view.state.readOnly) return true;
  const r = read(view.state);
  if (!r) return true;
  const s = view.state.selection.main;
  const run =
    unitPos === undefined
      ? runOf(r.text, r.blocks, s.from, s.to)
      : (() => {
          const u = unitAt(r.text, r.blocks, unitPos);
          return u ? runOfUnit(u) : undefined;
        })();
  if (!run) return true;
  const p = plan(r.text, r.blocks, run, edgeRun(r.text, r.blocks, run, edge));
  if (p) make(view, p, unitPos === undefined, run.level !== "section" && run.end > run.start);
  return true;
}

/**
 * A move by the keys or the menu, said aloud where it cannot be made: at the top or bottom, held,
 * or in a note too long to read. A key that does nothing is a bug (rule 15), so the hint says why.
 */
function restMove(
  view: EditorView,
  how: "up" | "down" | "top" | "bottom",
  unitPos?: number,
): boolean {
  if (view.state.readOnly || !read(view.state)) {
    hint(view, view.state.readOnly ? HELD : TOO_LONG);
    return true;
  }
  const before = view.state.doc;
  if (how === "up") stepAt(view, -1, unitPos);
  else if (how === "down") stepAt(view, 1, unitPos);
  else edgeAt(view, how, unitPos);
  if (view.state.doc === before) {
    const r = read(view.state);
    const s = view.state.selection.main;
    const u = r && unitPos !== undefined ? unitAt(r.text, r.blocks, unitPos) : undefined;
    const run = !r
      ? undefined
      : unitPos === undefined
        ? runOf(r.text, r.blocks, s.from, s.to)
        : u && runOfUnit(u);
    const p =
      !r || !run
        ? null
        : how === "up" || how === "down"
          ? stepPlan(r.text, r.blocks, run, how === "up" ? -1 : 1)
          : plan(r.text, r.blocks, run, edgeRun(r.text, r.blocks, run, how));
    hint(view, p ? ECHOES_LAST : refusal(r?.blocks ?? [], run, how));
  }
  return true;
}

/**
 * Why a move was refused: "Already at the top" or "Already at the bottom" only when the run really
 * is first or last among its siblings; any other refusal (the note would read differently) says so.
 */
function refusal(blocks: Block[], run: Run | undefined, how: "up" | "down" | "top" | "bottom") {
  const up = how === "up" || how === "top";
  if (!run) return "This block can't move there";
  let edge: boolean;
  if (run.level === "items") {
    const b = run.list.block;
    edge = up
      ? run.start === 0 && (b === undefined || b === 0)
      : run.end === run.list.items.length - 1 && (b === undefined || b === blocks.length - 1);
  } else if (run.level === "blocks") edge = up ? run.start === 0 : run.end === blocks.length - 1;
  else {
    const places = placesOf(blocks, run);
    const k = places.indexOf(run.start);
    edge = up ? k <= 0 : places[k + 1] === blocks.length;
  }
  return edge
    ? up
      ? "Already at the top"
      : "Already at the bottom"
    : "This block can't move there";
}

function unitAtCursor(view: EditorView): Unit | undefined {
  const r = read(view.state);
  if (!r) return undefined;
  return unitAt(r.text, r.blocks, view.state.selection.main.head);
}

function deleteAt(view: EditorView, unitPos?: number): boolean {
  if (view.state.readOnly) return true;
  // At rest with blocks selected by the keys, the chord deletes them all.
  const why = deleteTarget(view, targetOf(view, unitPos ?? view.state.selection.main.head));
  if (why) controls.get(view)?.say(why);
  return true;
}

const linesOf = (state: EditorState, u: { from: number; to: number }) => ({
  first: state.doc.lineAt(u.from).number,
  last: state.doc.lineAt(u.to).number,
});

// ---------------------------------------------------------------------------------------------
// Sections, for the contents panel: by the line of their heading.

export interface SectionPlace {
  /** The index to move before, as `placesOf` gives it. */
  index: number;
  /** The line of the heading it would go before, or null for the end of the note. */
  line: number | null;
  /** The heading it would then sit under, or null at the top level. */
  under: string | null;
}

function sectionRun(
  view: EditorView,
  line: number,
): { run: Run; text: string; blocks: Block[] } | null {
  const r = read(view.state);
  if (!r || line < 1 || line > view.state.doc.lines) return null;
  const pos = view.state.doc.line(line).from;
  const run = runOf(r.text, r.blocks, pos, pos);
  return run?.level === "section" ? { run, ...r } : null;
}

/** The heading a place among the parts falls under, leaving out the section being moved. */
function underAt(text: string, blocks: Block[], run: Run, index: number): string | null {
  if (run.level !== "section") return null;
  const level = blocks[run.heading]?.level ?? 1;
  for (let i = index - 1; i >= 0; i--) {
    if (i >= run.start && i <= run.end) continue;
    const b = blocks[i] as Block;
    if (b.level && b.level < level)
      return (
        text
          .slice(b.from, b.to)
          .split("\n")[0]
          ?.replace(/^\s*#+\s*/, "")
          .replace(/\s+#+\s*$/, "") ?? null
      );
  }
  return null;
}

/** Where a section can be dropped, leaving out the places that would not move it. */
export function sectionPlaces(view: EditorView, line: number): SectionPlace[] {
  const s = sectionRun(view, line);
  if (s?.run.level !== "section") return [];
  const run = s.run;
  return placesOf(s.blocks, run)
    .filter((i) => i < run.start || i > run.end + 1)
    .map((i) => ({
      index: i,
      line: s.blocks[i] ? view.state.doc.lineAt((s.blocks[i] as Block).from).number : null,
      under: underAt(s.text, s.blocks, run, i),
    }));
}

/** Move the section whose heading is on a line to a place; false if it cannot go there. */
export function moveSectionTo(view: EditorView, line: number, index: number): boolean {
  if (view.state.readOnly) return false;
  const s = sectionRun(view, line);
  if (!s) return false;
  const p = plan(s.text, s.blocks, s.run, moveRun(s.text, s.blocks, s.run, index));
  if (!p) return false;
  return make(view, p, false);
}

/** Move the section whose heading is on a line one step; the new line of its heading, or null. */
export function stepSection(view: EditorView, line: number, by: -1 | 1): number | null {
  if (view.state.readOnly) return null;
  const s = sectionRun(view, line);
  if (!s) return null;
  const p = stepPlan(s.text, s.blocks, s.run, by);
  if (!p) return null;
  return make(view, p, false) ? view.state.doc.lineAt(p.moved.from).number : null;
}

// ---------------------------------------------------------------------------------------------
// The menu.

interface MenuItem {
  /** The row's id, which the letter table (menuLetters.ts) names. */
  id: string;
  label: string;
  /** The chord beside it in lighter grey; for Turn into, the markdown mark it writes. */
  key: string;
  /** The letter that chooses it (drawn first), from the table. */
  letter?: string | undefined;
  /** Why it cannot apply now, shown in place of its key. */
  off?: string | undefined;
  /** Says what happened in its own row for a moment (Copied), before the menu closes. */
  feedback?: true;
  /** Takes the focus itself (a form, the find bar, another menu): the menu does not give it back. */
  keeps?: true;
  /** A submenu: its row ends in a ›. */
  opens?: true;
  /** Starts a group of its own: a thin line above it (15 November 2026: grouped, as drawn). */
  group?: true | undefined;
  /**
   * Never applies to this kind of block (a table cannot be indented): left out of the menu, not
   * greyed. A row that applies but not just now stays, grey, with its reason.
   */
  never?: true | undefined;
  /** A feedback item may return (or resolve to) the words to show; anything else is ignored. */
  run(): unknown;
}

const KEYS = {
  up: "Alt-Shift-Up",
  down: "Alt-Shift-Down",
  top: "Alt-Shift-Cmd-Up",
  bottom: "Alt-Shift-Cmd-Down",
  note: "Alt-Shift-M",
  delete: "Alt-Shift-Delete",
  story: "Alt-Shift-I",
};

/** Why a row that acts on one block is off when blocks are selected. */
const ONE = "One block at a time";

/**
 * What the menu's actions are on: one block (the unit at a place), or the blocks selected by the
 * keys at rest (docs/keyboard-plan.md, section 2). `starts` are the starts of the blocks, in order.
 */
interface Target {
  many: boolean;
  starts: number[];
  /** The text the actions are on: the block's unit, or the selection. */
  from: number;
  to: number;
}

function targetOf(view: EditorView, at: number): Target {
  const { state } = view;
  const sel = state.selection.main;
  const c = state.field(cursorField, false);
  if (isResting(state) && c?.shown && c.anchor !== null && !sel.empty) {
    const starts = (blockSpans(state) ?? [])
      .filter((s) => s.from >= sel.from && s.from < sel.to)
      .map((s) => s.from);
    if (starts.length > 1) return { many: true, starts, from: sel.from, to: sel.to };
  }
  const r = read(state);
  const u = r ? unitAt(r.text, r.blocks, at) : undefined;
  return { many: false, starts: [at], from: u?.from ?? at, to: u?.to ?? at };
}

const lineBreaks = (state: EditorState, s: string) => s.split("\n").join(state.lineBreak);

/**
 * At rest, an action's result carries the block cursor in the same transaction: the selection
 * collapsed at the block it made, found by mapping the places the change was made at, never by
 * reading the note's blocks again after the change (the new reading comes when the cursor's own
 * drawing asks for it). While writing, the caret is where the action put it.
 */
function cursorAt(view: EditorView, pos: number) {
  return isResting(view.state)
    ? {
        selection: { anchor: pos },
        effects: setCursor.of({ at: pos, anchor: null, shown: true }),
      }
    : {};
}

/** A block's marks before its words: a list's bullet or number, a task's box, a heading's #, a quote's >. */
const MARKS = /^[ \t]*(?:(?:>[ \t]?)|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)*/;

/**
 * Add emoji (docs/emoji-plan.md, section 4): the picker at the block's start, after its marks and
 * before its words, with one space after. At rest, one change at rest each, the block
 * cursor kept on the block; while writing, the caret goes after the emoji.
 */
function addEmoji(view: EditorView, lineFrom: number) {
  const line = view.state.doc.lineAt(lineFrom);
  const at = line.from + (MARKS.exec(line.text)?.[0].length ?? 0);
  void openEmojiPicker({
    view,
    at,
    replace: { from: at, to: at, text: "" },
    after: " ",
    put: (from, end) =>
      isResting(view.state)
        ? cursorAt(view, view.state.doc.lineAt(from).from)
        : { selection: { anchor: end }, scrollIntoView: true },
  });
}

/** After an action at rest: the page scrolls by the least that shows the block it made. */
function showAt(view: EditorView, pos: number) {
  if (isResting(view.state)) revealPosition(view, pos);
}

/** One change that turns the note's text into `after`, as its own step in the history. */
function replaceText(
  view: EditorView,
  before: string,
  after: string,
  userEvent: string,
  cursor: number,
) {
  const d = difference(before, after);
  view.dispatch({
    changes: { from: d.from, to: d.to, insert: lineBreaks(view.state, d.insert) },
    ...cursorAt(view, cursor),
    ...(isResting(view.state) ? {} : { scrollIntoView: true }),
    userEvent,
    annotations: [control.of(true), isolateHistory.of("full")],
  });
}

/** Another kind of block, by changing the marks at the start of its lines. Why not, or null. */
function turnAt(view: EditorView, at: number, kind: TurnKind): string | null {
  const r = read(view.state);
  const u = r ? unitAt(r.text, r.blocks, at) : undefined;
  if (!r || !u) return "Not here";
  if (view.state.readOnly) return HELD;
  if (u.kind === "item" && isListKind(kind) && view.state.facet(listWriting))
    return turnWholeList(view, r, u, kind);
  const t = turnInto(r.text, u, kind);
  if ("off" in t) return t.off;
  const rested = isResting(view.state);
  // The block starts where the change does, after any blank line it adds before it.
  const start = t.from + (/^\n*/.exec(t.insert)?.[0].length ?? 0);
  view.dispatch({
    changes: { from: t.from, to: t.to, insert: lineBreaks(view.state, t.insert) },
    ...(rested
      ? cursorAt(view, start)
      : { selection: { anchor: t.from + t.insert.length }, scrollIntoView: true }),
    userEvent: "input.turn",
    annotations: [control.of(true), isolateHistory.of("full")],
  });
  showAt(view, start);
  return null;
}

/** How many lists a note's blocks hold, at every depth. */
function listsIn(blocks: Block[]): number {
  let n = 0;
  const walk = (list: NonNullable<Block["list"]>) => {
    n++;
    for (const it of list.items) for (const l of it.lists) walk(l);
  };
  for (const b of blocks) if (b.list) walk(b.list);
  return n;
}

const isListKind = (k: TurnKind): k is "bullet" | "number" | "task" =>
  k === "bullet" || k === "number" || k === "task";

/**
 * With the list-writing piece, an item turned into another list kind turns its whole list at that
 * level, nested items keeping their own kinds (plan, section 3.10), as one step; the caret keeps
 * its place in the words.
 */
function turnWholeList(
  view: EditorView,
  r: { text: string; blocks: Block[] },
  u: Extract<Unit, { kind: "item" }>,
  kind: "bullet" | "number" | "task",
): string | null {
  const changes = view.state.changes(
    turnList(
      r.text,
      u.list.items,
      kind,
      noteBullet(r.blocks.flatMap((b) => (b.list ? [b.list] : []))),
    ).map((c) => ({ ...c, insert: lineBreaks(view.state, c.insert) })),
  );
  if (changes.empty) return null;
  // Read again (plan, section 6): a list that would run into the one beside it is not turned.
  const after = changes.apply(view.state.doc).toString();
  // Lists at every depth are counted: a nested list can join its neighbour inside the same item
  // (Codex review: `- parent\n  1. a\n  - other` turned to bullets ran into one list).
  if (
    readBlocks(after).length !== r.blocks.length ||
    listsIn(readBlocks(after)) !== listsIn(r.blocks)
  )
    return "It would join the list beside it";
  const start = changes.mapPos(u.from, -1);
  view.dispatch({
    changes,
    ...(isResting(view.state)
      ? cursorAt(view, start)
      : { selection: view.state.selection.map(changes, 1), scrollIntoView: true }),
    userEvent: "input.turn",
    annotations: [control.of(true), isolateHistory.of("full")],
  });
  showAt(view, start);
  return null;
}

/**
 * Show the source of the list an item is in (listSource.ts): the whole top-level list, the caret
 * at the item's words, writing (so its markers can be edited) even from rest.
 */
function showListSource(view: EditorView, blocks: Block[], u: Extract<Unit, { kind: "item" }>) {
  const b = blocks[blockAt(blocks, u.from)];
  if (!b?.list) return;
  const line = view.state.doc.lineAt(u.from);
  const words = /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(line.text);
  if (isResting(view.state)) view.focus();
  view.dispatch({
    selection: { anchor: line.from + (words?.[0].length ?? 0) },
    effects: showSource.of({ from: b.from, to: b.to }),
    scrollIntoView: true,
  });
  view.focus();
}

/** The blocks of a selection turned, last first so each is read again as the others left it. */
function turnMany(view: EditorView, starts: number[], kind: TurnKind): string | null {
  const r = read(view.state);
  if (!r) return TOO_LONG;
  if (view.state.readOnly) return HELD;
  let text = r.text;
  let reason: string | null = null;
  let turned = 0;
  let lead = 0;
  // Each selected item's place among the selected items of its list, so numbers count from 1.
  const place = new Map<number, number>();
  const seen = new Map<number, number>();
  for (const at of starts) {
    const u = unitAt(r.text, r.blocks, at);
    if (u?.kind !== "item") continue;
    const n = seen.get(u.list.from) ?? 0;
    place.set(at, n);
    seen.set(u.list.from, n + 1);
  }
  for (const at of [...starts].reverse()) {
    const blocks = readBlocks(text);
    const u = unitAt(text, blocks, at);
    if (!u) continue;
    const item = u.kind === "item" ? u.list.items[u.index] : undefined;
    if (item && isListKind(kind) && view.state.facet(listWriting)) {
      // Markers as written are kept, and an item's lines move with a wider or narrower marker.
      const bullet = noteBullet(blocks.flatMap((b) => (b.list ? [b.list] : [])));
      for (const c of turnList(text, [item], kind, bullet, place.get(at) ?? 0).reverse())
        text = text.slice(0, c.from) + c.insert + text.slice(c.to);
      turned++;
      continue;
    }
    const t = turnInto(text, u, kind);
    if ("off" in t) {
      reason ??= t.off;
      continue;
    }
    text = text.slice(0, t.from) + t.insert + text.slice(t.to);
    turned++;
    // The first block's own blank line before it, where the cursor then starts.
    lead = at === starts[0] ? (/^\n*/.exec(t.insert)?.[0].length ?? 0) : lead;
  }
  if (!turned) return reason ?? "Not here";
  const first = starts[0] as number;
  replaceText(view, r.text, text, "input.turn", first + lead);
  showAt(view, first + lead);
  return null;
}

/** Whether a selection can be turned into a kind: at least one of its blocks can. */
function turnManyOff(view: EditorView, starts: number[], kind: TurnKind): string | undefined {
  const r = read(view.state);
  if (!r) return "Not here";
  let reason: string | undefined;
  for (const at of starts) {
    const u = unitAt(r.text, r.blocks, at);
    if (!u) continue;
    const t = turnInto(r.text, u, kind);
    if (!("off" in t)) return undefined;
    reason ??= t.off;
  }
  return reason ?? "Not here";
}

/**
 * The starts of the units a selection touches, in order: each line's block, list item or heading,
 * once each (a paragraph over several lines is one). For the selection bar's Turn into.
 */
function selectedUnits(view: EditorView): number[] {
  const r = read(view.state);
  if (!r) return [];
  const sel = view.state.selection.main;
  const doc = view.state.doc;
  const first = doc.lineAt(sel.from).number;
  let last = doc.lineAt(sel.to).number;
  // A selection up to the start of the next line (a triple click) ends on the line before.
  if (last > first && sel.to === doc.line(last).from) last--;
  const starts = new Set<number>();
  for (let n = first; n <= last; n++) {
    const line = doc.line(n);
    if (!line.text.trim()) continue;
    // A heading's line is its section's start; the lines under it are units of their own.
    const u = unitAt(r.text, r.blocks, line.from);
    if (u) starts.add(u.from);
  }
  return [...starts];
}

/**
 * Turn the blocks a selection touches into another kind (the selection bar, decided 3 November
 * 2026): one change, one Cmd-Z, as the block menu's Turn into. Why not, or null.
 */
export function turnSelection(view: EditorView, kind: TurnKind): string | null {
  if (view.state.readOnly) return HELD;
  const starts = selectedUnits(view);
  if (!starts.length) return "Not here";
  if (starts.length === 1) return turnAt(view, starts[0] as number, kind);
  // Some turned and some could not: said, so none stays the same unnoticed (Claude review).
  const skipped = skippedBy(view, starts, kind);
  const why = turnMany(view, starts, kind);
  if (!why && skipped) controls.get(view)?.say(`Some stayed as they were: ${skipped}`);
  return why;
}

/** Why one of the blocks cannot be turned into a kind, or undefined when every one can. */
function skippedBy(view: EditorView, starts: number[], kind: TurnKind): string | undefined {
  const r = read(view.state);
  if (!r) return undefined;
  for (const at of starts) {
    const u = unitAt(r.text, r.blocks, at);
    const t = u ? turnInto(r.text, u, kind) : undefined;
    if (t && "off" in t) return t.off;
  }
  return undefined;
}

/** Why the selection's blocks cannot be turned into a kind, or undefined when one of them can. */
export function turnSelectionOff(view: EditorView, kind: TurnKind): string | undefined {
  const starts = selectedUnits(view);
  return starts.length ? turnManyOff(view, starts, kind) : "Not here";
}

/** The unit again, right after itself, without any block id it had (an id is one block's own). */
function duplicateAt(view: EditorView, t: Target): string | null {
  const r = read(view.state);
  if (!r) return TOO_LONG;
  if (view.state.readOnly) return HELD;
  if (!t.many) {
    const u = unitAt(r.text, r.blocks, t.starts[0] as number);
    if (!u) return "Not here";
    if (holdsEchoes(view.state, u)) return ECHOES_ONCE;
    const text = view.state.sliceDoc(u.from, u.to).replace(/ \^[A-Za-z0-9-]+$/gm, "");
    const gap = u.kind === "item" ? "\n" : "\n\n";
    // The copy starts where the old block ended, after the gap.
    const copy = u.to + gap.length;
    view.dispatch({
      changes: { from: u.to, insert: lineBreaks(view.state, gap + text) },
      ...(isResting(view.state)
        ? cursorAt(view, copy)
        : { selection: { anchor: copy }, scrollIntoView: true }),
      userEvent: "input.duplicate",
      annotations: [control.of(true), isolateHistory.of("full")],
    });
    showAt(view, copy);
    return null;
  }
  // The selected blocks again, after the last of them (and what is under it).
  const first = unitAt(r.text, r.blocks, t.starts[0] as number);
  const last = unitAt(r.text, r.blocks, t.starts[t.starts.length - 1] as number);
  if (!first || !last) return "Not here";
  if (holdsEchoes(view.state, { from: t.from, to: Math.max(last.to, t.to) })) return ECHOES_ONCE;
  const text = view.state.sliceDoc(t.from, t.to).replace(/ \^[A-Za-z0-9-]+$/gm, "");
  const gap = first.kind === "item" && last.kind === "item" ? "\n" : "\n\n";
  const at = Math.max(last.to, t.to);
  view.dispatch({
    changes: { from: at, insert: lineBreaks(view.state, gap + text) },
    ...cursorAt(view, at + gap.length),
    ...(isResting(view.state) ? {} : { scrollIntoView: true }),
    userEvent: "input.duplicate",
    annotations: [control.of(true), isolateHistory.of("full")],
  });
  showAt(view, at + gap.length);
  return null;
}

/** The block, or the selected blocks, taken out. Why not, or null. */
function deleteTarget(view: EditorView, t: Target): string | null {
  if (view.state.readOnly) return HELD;
  const r = read(view.state);
  if (!r) return TOO_LONG;
  const u = t.many ? { from: t.from, to: t.to } : unitAt(r.text, r.blocks, t.starts[0] as number);
  if (!u) return "Not here";
  const out = deleteUnit(r.text, u);
  const d = difference(r.text, out.text);
  // The cursor goes to the block that took its place; the last block gone, to the one before it
  // (from the reading of the note as it was, which is kept).
  let at = Math.min(out.at, out.text.length);
  if (out.at >= out.text.length) {
    const before = (blockSpans(view.state) ?? []).filter((x) => x.from < u.from).pop();
    at = before?.from ?? 0;
  }
  const rested = isResting(view.state);
  const { changes, set } = withNumbers(view.state, {
    from: d.from,
    to: d.to,
    insert: lineBreaks(view.state, d.insert),
  });
  at = set.mapPos(at, -1);
  view.dispatch({
    changes,
    ...(rested
      ? cursorAt(view, at)
      : {
          selection: { anchor: set.mapPos(Math.min(out.at, out.text.length), -1) },
          scrollIntoView: true,
        }),
    userEvent: "delete.block",
    annotations: [control.of(true), isolateHistory.of("full")],
  });
  showAt(view, at);
  return null;
}

/** Fold the block's section or items, or open it again. Why not, or null. */
function foldTarget(view: EditorView, at: number, want?: "fold" | "unfold"): string | null {
  const { state } = view;
  const line = state.doc.lineAt(at);
  const folded = foldedAt(state, line.to);
  if (folded) {
    if (want === "fold") return "Nothing to fold";
    view.dispatch({ effects: unfoldEffect.of(folded) });
    return null;
  }
  const range = foldable(parsedTo(state), line.from, line.to);
  if (!range || want === "unfold")
    return want === "unfold" ? "Nothing to unfold" : "Nothing to fold";
  // While writing the caret leaves the part that is hidden, to the end of the item's own line.
  view.dispatch({
    effects: foldEffect.of(range),
    ...(isResting(state) ? {} : { selection: { anchor: range.from } }),
  });
  return null;
}

/** Text to the clipboard: "Copied", or "Use Cmd-C" (Ctrl-C off a Mac). */
async function toClipboard(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return "Copied";
  } catch {
    return keysHere("Use Cmd-C");
  }
}

/** A link to the unit: a heading's own, or the block's id, written at the end of its line if it has none. */
async function copyLinkAt(view: EditorView, at: number): Promise<string> {
  const r = read(view.state);
  const u = r ? unitAt(r.text, r.blocks, at) : undefined;
  if (!u) return "Nothing here";
  const note = view.state.facet(noteTitle);
  let link: string;
  // An echo is the day's own passage: its link is to that passage, and nothing is written here.
  const passage = inEchoes(view.state, u.from, u.to)
    ? /^\s*!(\[\[[^\]\n]+\]\])/.exec(view.state.sliceDoc(u.from, u.to))?.[1]
    : undefined;
  if (passage) return toClipboard(passage);
  if (u.kind === "section") {
    const heading = view.state.doc
      .lineAt(u.from)
      .text.replace(/^\s*#+\s*/, "")
      .replace(/\s+#+\s*$/, "");
    link = `[[${note}#${heading}]]`;
  } else {
    // An item's id goes on its own first line; a block's, on its last.
    const line = view.state.doc.lineAt(u.kind === "item" ? u.from : u.to);
    let id = / \^([A-Za-z0-9-]+)\s*$/.exec(line.text)?.[1];
    if (!id) {
      if (view.state.readOnly) return "Held while the note changes";
      const taken = view.state.doc.toString();
      do id = Math.random().toString(36).slice(2, 8);
      while (id.length < 6 || taken.includes(`^${id}`));
      view.dispatch({
        changes: { from: line.to, insert: ` ^${id}` },
        userEvent: "input.id",
        // Written once, and kept out of the undo history: a Cmd-Z never takes away the id of a
        // link just copied (docs/keyboard-plan.md, section 9).
        annotations: [control.of(true), Transaction.addToHistory.of(false)],
      });
    }
    link = `[[${note}#^${id}]]`;
  }
  return toClipboard(link);
}

/** The last menu action, for `.` (Turn into, Duplicate and Fold only; never Delete, Move or Ask). */
type Repeatable =
  | { type: "turn"; kind: TurnKind }
  | { type: "duplicate" }
  | { type: "fold"; want: "fold" | "unfold" };
const lastAction = new WeakMap<EditorView, Repeatable>();

/**
 * `.` at rest: the last menu action again, on the cursor's block (or the selected blocks). "ok", or
 * the words to say: why it could not, or "Nothing to repeat". Each repeat is its own step in undo.
 */
export function repeatLast(view: EditorView): string {
  const last = lastAction.get(view);
  if (!last) return "Nothing to repeat";
  const at = view.state.selection.main.from;
  const t = targetOf(view, at);
  let reason: string | null;
  if (last.type === "turn")
    reason = t.many ? turnMany(view, t.starts, last.kind) : turnAt(view, at, last.kind);
  else if (last.type === "duplicate") reason = duplicateAt(view, t);
  else reason = t.many ? ONE : foldTarget(view, at, last.want);
  return reason ?? "ok";
}

/** The kinds a block can be turned into, each checked now so one that cannot says why. */
function turnItems(view: EditorView, t: Target, back: () => void, said: (m: string) => void) {
  const r = read(view.state);
  const at = t.starts[0] as number;
  const u = r ? unitAt(r.text, r.blocks, at) : undefined;
  const items: MenuItem[] = [{ id: "back", label: "‹ Back", key: "", run: back }];
  for (const k of TURN_KINDS) {
    const turned = r && u ? turnInto(r.text, u, k.kind) : { off: "Not here" };
    const off = t.many
      ? turnManyOff(view, t.starts, k.kind)
      : "off" in turned
        ? turned.off
        : undefined;
    items.push({
      id: k.kind,
      label: k.label,
      key: k.shows,
      letter: letterOf("turn", k.kind),
      off,
      run: () => {
        const why = t.many ? turnMany(view, t.starts, k.kind) : turnAt(view, at, k.kind);
        if (why) return said(why);
        lastAction.set(view, { type: "turn", kind: k.kind });
      },
    });
  }
  return items;
}

/** The note's "…" menu, as a submenu of the block menu (Note ›): the rows and letters it has. */
function noteItems(view: EditorView, back: () => void): MenuItem[] {
  const rested = isResting(view.state);
  return [
    { id: "back", label: "‹ Back", key: "", run: back },
    {
      id: "find",
      label: "Find in this note",
      key: "Cmd-F",
      letter: letterOf("note", "find"),
      keeps: true,
      run: () => {
        view.dispatch({ effects: setFind.of({ query: "", current: 0 }) });
        view.dom.ownerDocument.querySelector<HTMLInputElement>(".find-bar input")?.focus();
      },
    },
    ...(view.plugin(emojiMarks)
      ? [
          {
            id: "icon",
            label: "Icon…",
            key: "",
            letter: letterOf("note", "icon"),
            keeps: true,
            run: () => {
              // Under the title's icon or its Add icon, where the icon shows; else the note's top.
              const at =
                ownerOf(view)?.querySelector<HTMLElement>(".note-icon, .note-icon-add") ??
                view.contentDOM;
              pickIcon(view, at);
            },
          } satisfies MenuItem,
        ]
      : []),
    {
      id: "print",
      label: "Print",
      key: "Cmd-P",
      letter: letterOf("note", "print"),
      run: () => printPage(),
    },
    {
      id: "dim-the-rest",
      label: `Dim the rest: ${dimOn() ? "on" : "off"}`,
      key: "",
      letter: letterOf("note", "dim-the-rest"),
      run: () => void setDim(!dimOn()),
    },
    {
      id: "done-writing",
      label: "Done writing",
      key: "Esc",
      letter: letterOf("note", "done-writing"),
      off: rested ? "Already reading" : undefined,
      run: () => rest(view),
    },
  ];
}

/** The menu's items for a target, each checked now so one that cannot apply says why. */
function menuItems(
  view: EditorView,
  t: Target,
  actions: BlockActions,
  go: { turn(): void; note(): void; earlier(): void },
  said: (m: string) => void,
): MenuItem[] {
  const at = t.starts[0] as number;
  const r = read(view.state);
  const u = r ? unitAt(r.text, r.blocks, at) : undefined;
  const sel = view.state.selection.main;
  const run = !r
    ? undefined
    : t.many
      ? runOf(r.text, r.blocks, sel.from, sel.to)
      : u && runOfUnit(u);
  const can = (p: Plan | null) => !!p && letThrough(view.state, p);
  // Off because the note would read differently, or because it would pass the Echoes.
  const unmoved = (p: Plan | null, how: "up" | "down" | "top" | "bottom") =>
    p ? ECHOES_LAST : refusal(r?.blocks ?? [], run, how);
  // Pompom's own lines in the Echoes section, read-only: what would change them is left out.
  const echo = t.starts.every((s) => inEchoes(view.state, s));
  const changes = new Set(
    "remind page-title edit-link link-source turn duplicate move-up move-down move-top move-bottom to-note indent outdent below emoji source delete".split(
      " ",
    ),
  );
  const tooLong = view.state.readOnly ? HELD : !r ? TOO_LONG : undefined;
  const up = r && run ? stepPlan(r.text, r.blocks, run, -1) : null;
  const down = r && run ? stepPlan(r.text, r.blocks, run, 1) : null;
  const top = r && run ? plan(r.text, r.blocks, run, edgeRun(r.text, r.blocks, run, "top")) : null;
  const bottom =
    r && run ? plan(r.text, r.blocks, run, edgeRun(r.text, r.blocks, run, "bottom")) : null;
  const kindOff =
    u && ["Code", "Table"].includes(u.label) ? "Not for this kind of block" : undefined;
  const one = t.many ? ONE : undefined;
  const titleSource =
    t.many || (u?.kind === "item" && view.state.facet(listWriting))
      ? null
      : titleBefore(view.state, at);
  const line = u ? view.state.doc.lineAt(u.from) : undefined;
  const folded = line ? foldedAt(view.state, line.to) : null;
  const foldOff =
    one ??
    (folded || (line && foldable(parsedTo(view.state), line.from, line.to))
      ? undefined
      : "Nothing to fold");
  const L = (id: string) => letterOf("block", id);
  // For moves of selected blocks the chords' own code is used: it moves the selection.
  const unitPos = t.many ? undefined : at;
  const askText = () => view.state.sliceDoc(t.from, t.to);
  // Indent and Outdent: on a list item, or on the words under one, as Tab and Shift-Tab take them.
  const firstLine = view.state.doc.lineAt(t.from);
  const inList =
    /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/.test(firstLine.text) ||
    (/^\s+\S/.test(firstLine.text) && !/^\s*(?:```|~~~)/.test(firstLine.text));
  const indented = /^\s/.test(firstLine.text);
  const level = (more: boolean) => {
    // As the menu's other edits: a step of its own, made at rest too.
    const lines: number[] = [];
    for (let n = firstLine.number; n <= view.state.doc.lineAt(t.to).number; n++) lines.push(n);
    levelLines(view, lines, more, [control.of(true), isolateHistory.of("full")]);
  };

  // Option-Enter while writing, with the caret on a link or embed: Open comes first, and is focused.
  const open = isResting(view.state) || t.many ? null : view.state.facet(caretOpen)?.(view);
  const useTitle = isResting(view.state) || t.many ? null : view.state.facet(caretTitle)?.(view);
  // Links drawn while writing: Edit link and Show the source, the keyboard's way to the address.
  const linkRows = isResting(view.state) || t.many ? null : view.state.facet(caretLink)?.(view);
  // A day offered from the line's words (offer.ts): first, while its chip shows.
  const offered = !t.many && line ? offerAt(view.state, line.from) : undefined;
  // Remind… on any open task line with no day yet (part C3): read as of now, shown before it writes.
  const repeating = !t.many && line ? repeatActions(view.state, line.from) : null;
  const remindable =
    !offered &&
    !t.many &&
    line !== undefined &&
    /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s/.test(line.text) &&
    !/\[\[(?:Daily\/)?\d{4}-\d{2}-\d{2}(?:[|#][^\]]*)?\]\]/.test(line.text);
  // A repeating task's rows are a group of their own: the line goes above the first that shows.
  const repeatRows = [
    repeating && (repeating.skip || repeating.skipReason) ? "skip" : "",
    repeating ? "stop-repeat" : "",
    repeating?.change ? "change-repeat" : "",
    !t.many && taskWhen(view.state, at) ? "earlier" : "",
  ].filter((id) => id !== "");
  const repeatGroup = (id: string) => (repeatRows[0] === id ? (true as const) : undefined);
  const rows: MenuItem[] = [
    ...(open ? [{ id: "open", label: "Open", key: "", run: open } satisfies MenuItem] : []),
    ...(linkRows
      ? [
          ...(linkRows.edit
            ? [
                {
                  id: "edit-link",
                  label: "Edit link",
                  key: "",
                  keeps: true,
                  run: linkRows.edit,
                } satisfies MenuItem,
              ]
            : []),
          {
            id: "link-source",
            label: "Show the source",
            key: "",
            keeps: true,
            run: linkRows.source,
          } satisfies MenuItem,
        ]
      : []),
    ...(useTitle
      ? [{ id: "page-title", label: "Use page title", key: "", run: useTitle } satisfies MenuItem]
      : []),
    ...(offered
      ? [
          {
            id: "remind",
            label: offered.says.startsWith("Remind") ? "Make it a reminder" : "Give it this day",
            key: offered.says.replace(/^(Remind|Due) /, ""),
            letter: L("remind"),
            run: () => void acceptOffer(view, offered),
          } satisfies MenuItem,
        ]
      : remindable && line
        ? [
            {
              id: "remind",
              label: "Remind…",
              key: "",
              letter: L("remind"),
              run: () => void askNow(view, line.from),
            } satisfies MenuItem,
          ]
        : []),
    {
      id: "turn",
      group: true,
      label: "Turn into",
      key: "›",
      letter: L("turn"),
      opens: true,
      off: tooLong,
      run: go.turn,
    },
    {
      id: "duplicate",
      label: "Duplicate",
      key: "",
      letter: L("duplicate"),
      off: tooLong ?? (!u ? "Not here" : holdsEchoes(view.state, u) ? ECHOES_ONCE : undefined),
      run: () => {
        const why = duplicateAt(view, t);
        if (why) return said(why);
        lastAction.set(view, { type: "duplicate" });
      },
    },
    {
      id: "copy",
      label: "Copy",
      key: "",
      letter: L("copy"),
      feedback: true,
      off: t.to > t.from ? undefined : "Not here",
      run: () => toClipboard(copyOfUnit(view.state.sliceDoc(t.from, t.to))),
    },
    {
      id: "link",
      never: kindOff ? true : undefined,
      label: "Copy link to block",
      key: "",
      letter: L("link"),
      feedback: true,
      off: one ?? kindOff ?? (u ? undefined : "Not here"),
      run: () => copyLinkAt(view, at),
    },
    {
      id: "move-up",
      group: true,
      label: "Move up",
      key: KEYS.up,
      off: tooLong ?? (can(up) ? undefined : unmoved(up, "up")),
      run: () => stepAt(view, -1, unitPos),
    },
    {
      id: "move-down",
      label: "Move down",
      key: KEYS.down,
      off: tooLong ?? (can(down) ? undefined : unmoved(down, "down")),
      run: () => stepAt(view, 1, unitPos),
    },
    {
      id: "move-top",
      label: "Move to top",
      key: KEYS.top,
      off: tooLong ?? (can(top) ? undefined : unmoved(top, "top")),
      run: () => edgeAt(view, "top", unitPos),
    },
    {
      id: "move-bottom",
      label: "Move to bottom",
      key: KEYS.bottom,
      off: tooLong ?? (can(bottom) ? undefined : unmoved(bottom, "bottom")),
      run: () => edgeAt(view, "bottom", unitPos),
    },
    {
      id: "to-note",
      label: "Move to another note…",
      key: KEYS.note,
      letter: L("to-note"),
      keeps: true,
      off:
        one ??
        tooLong ??
        (holdsEchoes(view.state, u) ? ECHOES_HERE : actions.toNote ? undefined : "Not here"),
      run: () => {
        if (u && actions.toNote)
          actions.toNote({
            ...linesOf(view.state, u),
            label: u.label,
            ...(u.kind === "section" ? { level: u.level } : {}),
          });
      },
    },
    // Tab and Shift-Tab as rows (22 October 2026: no other way to them), so a list's level
    // never needs a key: the block's lines move in or out as those keys move them.
    {
      id: "indent",
      never: inList ? undefined : true,
      label: "Indent",
      key: "Tab",
      letter: L("indent"),
      off: inList ? undefined : "List items only",
      run: () => level(true),
    },
    {
      id: "outdent",
      never: inList ? undefined : true,
      label: "Outdent",
      key: "Shift-Tab",
      letter: L("outdent"),
      off: !inList ? "List items only" : indented ? undefined : "Already at the left",
      run: () => level(false),
    },
    {
      id: "below",
      group: true,
      label: "New line below",
      key: "",
      letter: L("below"),
      keeps: true,
      off: one ?? tooLong ?? (u ? undefined : "Not here"),
      run: () => addBelowUnit(view, u),
    },
    ...(view.plugin(emojiMarks)
      ? [
          {
            id: "emoji",
            never: kindOff ? true : undefined,
            label: "Add emoji",
            key: "",
            letter: L("emoji"),
            keeps: true,
            off: one ?? tooLong ?? kindOff ?? (u && line ? undefined : "Not here"),
            run: () => line && addEmoji(view, line.from),
          } satisfies MenuItem,
        ]
      : []),
    {
      id: "ask",
      label: "Ask about this",
      key: "",
      letter: L("ask"),
      keeps: true,
      off: t.to > t.from ? undefined : "Not here",
      run: () => askAbout(view, askText()),
    },
    {
      id: "fold",
      group: true,
      label: folded ? "Unfold" : "Fold",
      key: "",
      letter: L("fold"),
      off: foldOff,
      run: () => {
        const want = folded ? "unfold" : "fold";
        const why = foldTarget(view, at, want);
        if (why) return said(why);
        lastAction.set(view, { type: "fold", want });
      },
    },
    // Show the source (plan, section 3.9): with list writing, a list's markers as written. With the
    // caret on a link, the link's own row of that name comes first and this one is left out, so the
    // menu never holds two rows saying the same (docs/links-drawn-plan.md, 4.5).
    // On the first block after a title line kept off (card T), a block that is not a list item
    // shows that heading line as written, the cursor at its end.
    ...((view.state.facet(listWriting) || titleSource) && !linkRows
      ? [
          {
            id: "source",
            never: u?.kind === "item" || titleSource ? undefined : true,
            label: "Show the source",
            key: "",
            letter: L("source"),
            off:
              one ?? tooLong ?? (u?.kind === "item" || titleSource ? undefined : "List items only"),
            run: () => {
              if (u?.kind === "item" && view.state.facet(listWriting))
                showListSource(view, r?.blocks ?? [], u);
              else if (titleSource) {
                if (isResting(view.state)) view.focus();
                view.dispatch({
                  selection: { anchor: titleSource.to },
                  scrollIntoView: true,
                  userEvent: TITLE_SOURCE,
                });
                view.focus();
              }
            },
          } satisfies MenuItem,
        ]
      : []),
    {
      id: "story",
      label: "This block's history",
      key: KEYS.story,
      letter: L("story"),
      off: one ?? (actions.story ? undefined : "Not here"),
      run: () => actions.story?.(at),
    },
    // A repeating task (docs/recurring-tasks-plan.md, section 7): Skip to its next date, and Stop
    // repeating; each its own step, one Cmd-Z. Remind earlier asks this one or every one (A4).
    ...(repeating && (repeating.skip || repeating.skipReason)
      ? [
          {
            id: "skip",
            group: repeatGroup("skip"),
            label: repeating.skip ? `Skip to ${dayWords(repeating.skip.to)}` : "Skip",
            key: "",
            letter: L("skip"),
            off: repeating.skipReason ?? tooLong,
            run: () => {
              if (!repeating.skip) return;
              view.dispatch({
                changes: repeating.skip.changes,
                annotations: [control.of(true), isolateHistory.of("full")],
              });
            },
          } satisfies MenuItem,
        ]
      : []),
    ...(repeating
      ? [
          {
            id: "stop-repeat",
            group: repeatGroup("stop-repeat"),
            label: "Stop repeating",
            key: "",
            off: tooLong,
            run: () =>
              view.dispatch({
                changes: repeating.stop,
                annotations: [control.of(true), isolateHistory.of("full")],
              }),
          } satisfies MenuItem,
        ]
      : []),
    // Change repeat (docs/reminders-review-plan.md, Part C): a field with the rule's own words.
    ...(repeating?.change
      ? [
          {
            id: "change-repeat",
            group: repeatGroup("change-repeat"),
            label: "Change repeat…",
            key: "",
            letter: L("change-repeat"),
            keeps: true,
            off: tooLong,
            run: () => askChangeRepeat(view, at),
          } satisfies MenuItem,
        ]
      : []),
    ...(!t.many && taskWhen(view.state, at)
      ? [
          {
            id: "earlier",
            group: repeatGroup("earlier"),
            label: "Remind earlier",
            key: "›",
            letter: L("earlier"),
            opens: true,
            run: go.earlier,
          } satisfies MenuItem,
        ]
      : []),
    {
      id: "note",
      group: true,
      label: "Note",
      key: "›",
      letter: L("note"),
      opens: true,
      run: go.note,
    },
    {
      id: "delete",
      group: true,
      label: "Delete",
      key: KEYS.delete,
      letter: L("delete"),
      off: tooLong,
      run: () => {
        const why = deleteTarget(view, t);
        if (why) said(why);
      },
    },
  ];
  return echo ? rows.filter((it) => !changes.has(it.id)) : rows;
}

/** Remind earlier's rows: a reminder before the task, at a time worked out or typed (part B). */
function earlierItems(
  view: EditorView,
  at: number,
  back: () => void,
  every: () => void,
): MenuItem[] {
  const t = taskWhen(view.state, at);
  const items: MenuItem[] = [{ id: "back", label: "‹ Back", key: "", run: back }];
  if (!t) return items;
  // On a repeating task these rows are for this one only, as a bracket; every one is a row of its
  // own, a notice kept in the suffix (docs/reminders-review-plan.md, A4).
  if (everyChoices(t.text, t.time).length)
    items.push({
      id: "every",
      label: "Every one",
      key: "›",
      letter: letterOf("earlier", "every"),
      opens: true,
      run: every,
    });
  for (const c of earlierChoices(t))
    items.push({
      id: c.id,
      label: c.label,
      key: c.at ? `${c.at.day.slice(5).replace("-", "/")} ${c.at.time}` : "",
      letter: letterOf("earlier", c.id),
      off: c.off,
      ...(c.id === "words" ? { keeps: true as const } : {}),
      run: () => {
        if (c.at) writeEarlier(view, t.from, t.text, c.at);
        else askEarlier(view, t);
      },
    });
  return items;
}

/** Every one's rows: a notice before each occurrence, kept in the repeat's suffix (A4). */
function everyItems(view: EditorView, at: number, back: () => void): MenuItem[] {
  const t = taskWhen(view.state, at);
  const items: MenuItem[] = [{ id: "back", label: "‹ Back", key: "", run: back }];
  if (!t) return items;
  for (const c of everyChoices(t.text, t.time, t.day))
    items.push({
      id: c.id,
      label: c.label,
      key: c.current ? "Set" : c.at ? `${c.at.day.slice(5).replace("-", "/")} ${c.at.time}` : "",
      letter: letterOf("every", c.id),
      off: c.off,
      run: () => writeEvery(view, t.from, t.text, c.notice),
    });
  return items;
}

/** The + beside a unit: an empty line after it, and the menu of what to add on it. */
function addBelowUnit(view: EditorView, unit: Unit | undefined) {
  if (!unit || view.state.readOnly) return;
  const indent =
    unit.kind === "item" ? (/^[ \t>]*/.exec(view.state.doc.lineAt(unit.from).text)?.[0] ?? "") : "";
  openMenuOn(view, unit.to, unit.kind === "item" ? { indent } : null);
}

/** A key event as the menu's keys are written: "Alt-Shift-Up". */
function keyName(e: KeyboardEvent): string {
  const names: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", Backspace: "Delete" };
  const k = names[e.key] ?? (e.code.startsWith("Key") ? e.code.slice(3) : e.key);
  return [e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : "", e.metaKey || e.ctrlKey ? "Cmd" : "", k]
    .filter(Boolean)
    .join("-");
}

// ---------------------------------------------------------------------------------------------
// The handle, the drop line, the menu and dragging, drawn over the editor.

const EDGE = 60;

/** What the page's key layer (restKeys.ts) asks of a note's block menu and its chords. */
interface MenuControl {
  open(at: number): void;
  /** The list item at a place with the items under it, as a click on its marker selects it. */
  pick(at: number): { from: number; to: number } | null;
  /** Start moving the unit at a place, as the handle's drag does. */
  drag(e: DragEvent, at: number): void;
  isOpen(): boolean;
  say(text: string): void;
  toNote(): void;
  story(): void;
}
const controls = new WeakMap<EditorView, MenuControl>();

/** Open the block menu of the block at a place, as a key does (Space, Cmd-/): false if there is none. */
export function openBlockMenu(view: EditorView, at: number): boolean {
  const c = controls.get(view);
  if (!c) return false;
  c.open(at);
  return true;
}

/**
 * The list item at a place, with the items under it; null when the place is not in one Pompom reads
 * as an item (a list inside a quote or callout is read with its quote for now, a lone dash typed
 * under a paragraph is part of the paragraph).
 */
export const itemAt = (view: EditorView, at: number) => controls.get(view)?.pick(at) ?? null;

/** Start moving the unit at a place by a drag that began elsewhere (a list marker). */
export function dragBlock(view: EditorView, e: DragEvent, at: number): boolean {
  const c = controls.get(view);
  if (!c) return false;
  c.drag(e, at);
  return true;
}

/** Whether the block menu is open. */
export const blockMenuOpen = (view: EditorView) => controls.get(view)?.isOpen() ?? false;

/**
 * The handle's chords at rest, with the focus on the note's column (docs/keyboard-plan.md, section 9):
 * Alt-Shift-M, I and Delete, on the cursor's block. False where the editor has no menu.
 */
export function blockChord(view: EditorView, which: "to-note" | "story" | "delete"): boolean {
  const c = controls.get(view);
  if (!c) return false;
  if (which === "to-note") c.toNote();
  else if (which === "story") c.story();
  else deleteAt(view);
  return true;
}

function handlesFor(actions: BlockActions) {
  return ViewPlugin.fromClass(
    class {
      handle: HTMLDivElement;
      /** The + beside the handle: a new line after the block, with the menu of what to add. */
      plus: HTMLDivElement;
      line: HTMLDivElement;
      hint: HTMLSpanElement;
      /** The margin left of the text: moving the mouse up and down it brings the handle along. */
      zone: HTMLDivElement;
      menu: HTMLDivElement | null = null;
      /** The unit whose handle is showing, by where it starts. */
      current = -1;
      /** A drag under way: what moves, and where it would land now. */
      drag: {
        unit: Unit;
        run: Run;
        text: string;
        blocks: Block[];
        target: { kind: "same"; index: number } | { kind: "lift"; index: number } | null;
      } | null = null;
      pointerY = 0;
      frame = 0;
      lastFrame = 0;
      constructor(readonly view: EditorView) {
        // Not a <button>: Chrome starts no drag from a form control.
        this.handle = document.createElement("div");
        this.handle.className = "block-handle";
        this.handle.setAttribute("role", "button");
        this.handle.setAttribute("aria-haspopup", "menu");
        this.handle.tabIndex = -1;
        this.handle.draggable = true;
        this.handle.hidden = true;
        this.handle.textContent = "⋮⋮";
        this.handle.dataset.tooltip = keysHere("Drag to move, or click for more (Cmd-/)");
        this.plus = document.createElement("div");
        this.plus.className = "block-plus";
        this.plus.setAttribute("role", "button");
        this.plus.setAttribute("aria-label", "Add a block below");
        this.plus.dataset.tooltip = "Add a block below (or type / on an empty line)";
        this.plus.tabIndex = -1;
        this.plus.hidden = true;
        this.plus.textContent = "+";
        this.plus.addEventListener("click", () => this.addBelow());
        this.line = document.createElement("div");
        this.line.className = "block-drop";
        this.line.hidden = true;
        this.hint = document.createElement("span");
        this.hint.className = "block-drop-hint";
        this.line.append(this.hint);
        this.zone = document.createElement("div");
        this.zone.className = "block-zone";
        // The whole margin drags too, not only the handle: the unit whose handle is showing.
        this.zone.draggable = true;
        this.zone.addEventListener("mousemove", (e) => this.overAt(e.clientY));
        // A click in the margin, not a drag, is aimed at the line beside it (a press a pixel short of
        // its first letter): the caret goes to the line's start and writing begins there, at rest
        // too (19 October 2026: Enter at the start of the first line moved nothing).
        this.zone.addEventListener("click", (e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          const text = view.contentDOM.getBoundingClientRect();
          const pos = view.posAtCoords({ x: text.left + 1, y: e.clientY }, false);
          view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
          view.focus();
        });
        // A picture is a widget, whose events the editor's own handlers never see: its moves are
        // heard here, so the pointer over a picture shows that picture's handle.
        view.contentDOM.addEventListener("mousemove", this.overPicture);
        // The + stands over the zone's right edge: it counts as the margin, and drags like it.
        for (const el of [this.zone, this.plus]) {
          el.addEventListener("mouseenter", () => this.handle.classList.add("is-near"));
          el.addEventListener("mouseleave", () => this.handle.classList.remove("is-near"));
        }
        this.plus.draggable = true;
        // Standing at an empty line, the + keeps its line while the pointer is on it.
        this.plus.addEventListener("mousemove", (e) => {
          if (this.gapAt < 0) this.overAt(e.clientY);
        });
        // The handle comes before the note's text in the page, so one Tab from the column reaches the
        // cursor's own handle, before any link has moved the cursor on (docs/keyboard-plan.md, step 5).
        view.dom.prepend(this.handle);
        view.dom.append(this.zone, this.plus, this.line);
        this.handle.addEventListener("click", (e) => {
          e.preventDefault();
          // Shift-click takes the unit into the selection, to move, delete or ask about together.
          if (e.shiftKey && this.current >= 0) return this.select(this.current);
          if (this.current >= 0) this.openMenu(this.current);
        });
        this.handle.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (this.current >= 0) this.openMenu(this.current, "block", "key");
          }
        });
        for (const el of [this.handle, this.zone, this.plus]) {
          el.addEventListener("dragstart", (e) => this.start(e, el !== this.handle));
          el.addEventListener("dragend", () => this.end());
          // The margin is outside the text, where the editor hears no drag: moving up and down it
          // moves the drop line too, and letting go there drops the unit.
          el.addEventListener("dragover", (e) => this.dragOver(e));
          el.addEventListener("drop", (e) => this.drop(e));
        }
        window.addEventListener("blur", this.cancel);
        controls.set(view, {
          open: (at) => this.openMenu(at, "block", "key"),
          pick: (at) => {
            const r = read(view.state);
            const unit = r ? unitAt(r.text, r.blocks, at) : undefined;
            return unit?.kind === "item" ? { from: unit.from, to: unit.to } : null;
          },
          drag: (e, at) => {
            this.current = at;
            this.start(e, false);
          },
          isOpen: () => !!this.menu,
          say: (text) => this.flash(text),
          toNote: () => {
            const t = targetOf(view, view.state.selection.main.head);
            if (t.many) return this.flash(ONE);
            if (view.state.readOnly) return this.flash(HELD);
            const u = unitAtCursor(view);
            if (holdsEchoes(view.state, u)) return this.flash(ECHOES_HERE);
            if (u && actions.toNote)
              actions.toNote({
                ...linesOf(view.state, u),
                label: u.label,
                ...(u.kind === "section" ? { level: u.level } : {}),
              });
          },
          story: () => {
            const t = targetOf(view, view.state.selection.main.head);
            if (t.many) return this.flash(ONE);
            const u = unitAtCursor(view);
            actions.story?.(u ? u.from : view.state.selection.main.head);
          },
        });
      }
      cancel = () => {
        if (this.drag) this.end();
      };
      update(u: ViewUpdate) {
        // The note changed underneath a drag, or is held still now: nothing will move.
        if ((u.docChanged || u.state.readOnly) && this.drag) this.end();
        // The note changed under the menu (an id added, another app's change): it goes, and at
        // rest the focus goes back to the note's column.
        if (u.docChanged && this.menu) this.closeMenu(isResting(u.state));
        if ((u.selectionSet || u.docChanged) && coarse()) {
          const unit = unitAtCursor(this.view);
          if (unit) this.show(unit);
        }
        // The block cursor "hovers": the handle and + stand beside its block as beside the one
        // under the pointer (docs/keyboard-plan.md, section 2).
        const was = u.startState.field(cursorField, false);
        const now = u.state.field(cursorField, false);
        if (
          now &&
          (((now.shown || was?.shown) && now !== was) ||
            (this.cursorOn && (u.viewportChanged || u.heightChanged)))
        )
          this.standBy(now, u.state);
      }
      /** The block cursor is showing, and the handle stands by it. */
      cursorOn = false;
      standBy(c: BlockCursor, state: EditorState) {
        const on = c.shown && c.at !== null && isResting(state);
        this.cursorOn = on;
        this.handle.classList.toggle("is-cursor", on);
        this.plus.classList.toggle("is-cursor", on);
        // At rest the cursor's handle is the one handle in the Tab order, among the links (a screen
        // reader's browse mode reaches it as a button); every other stays out of it.
        this.handle.tabIndex = on ? 0 : -1;
        if (!on || c.at === null || this.drag || this.menu) return;
        this.current = c.at;
        // Placed after the update, from the note as it is then: the editor's layout is not read
        // inside an update, and the text may have changed again before the measure.
        this.view.requestMeasure({
          key: this,
          read: (view) => {
            const now = view.state.field(cursorField);
            if (!now.shown || now.at === null || now.at > view.state.doc.length) return null;
            const r = read(view.state);
            const unit = r ? unitAt(r.text, r.blocks, now.at) : undefined;
            return unit ? { unit, top: this.beside(unit.from) } : null;
          },
          write: (m) => {
            if (m && this.cursorOn && !this.drag && !this.menu) this.show(m.unit, m.top);
          },
        });
      }
      rel(pos: number, bottom = false) {
        const c = this.view.coordsAtPos(pos);
        const base = this.view.dom.getBoundingClientRect().top;
        if (c) return (bottom ? c.bottom : c.top) - base;
        // Not drawn yet (the cursor has just jumped far): where the editor's heights put it.
        const b = this.view.lineBlockAt(pos);
        return (bottom ? b.bottom : b.top) + this.view.documentTop - base;
      }
      /**
       * Where the handle's top goes beside the line at `pos`: its middle on the middle of the
       * line's first row of text, whatever the line's size or what starts it (a bullet drawn as a
       * widget, a literal mark, a heading). Set by the top alone it sat low beside some lines
       * (10 November 2026).
       */
      beside(pos: number) {
        const line = this.view.state.doc.lineAt(pos);
        const at = line.from + (/^[ \t]*/.exec(line.text)?.[0].length ?? 0);
        const top = this.rel(at);
        const high = this.rel(at, true) - top;
        // Taller than a row of large text: a drawn table or picture, or a line not drawn yet whose
        // whole block was measured. The handle then stands at its top, as before.
        if (high > 2 * this.view.defaultLineHeight) return Math.round(top);
        return Math.round(top + high / 2 - (this.handle.offsetHeight || 26) / 2);
      }
      /** Show the handle beside a unit, in the margin's fixed column. */
      show(unit: Unit, top = this.beside(unit.from)) {
        this.current = unit.from;
        this.handle.hidden = false;
        // Nothing is added in the Echoes section, nor is it dragged (start).
        this.plus.hidden = inEchoes(this.view.state, unit.from);
        this.handle.style.top = `${top}px`;
        this.plus.style.top = this.handle.style.top;
        const name =
          { Section: "heading", Task: "task", "List item": "list item" }[unit.label] ??
          unit.label.toLowerCase();
        this.handle.setAttribute("aria-label", `Actions for this ${name}`);
        // One fixed column, whatever the depth: beside a nested item it collided with the fold
        // arrow (13 October 2026).
        this.handle.style.left = "";
        this.plus.style.left = "";
      }
      over(e: MouseEvent) {
        if (this.pictureAt(e) === undefined) this.overAt(e.clientY, e.clientX);
      }
      /**
       * Over a picture: its own line, found from the picture itself. Measured by height, a picture
       * drawn in place of its line is read as the empty line above it (1 November 2026: no
       * handle over a picture). Undefined when the pointer is over no picture.
       */
      pictureAt(e: MouseEvent): number | undefined {
        const pic = (e.target as Element | null)?.closest?.(".cm-lp-picture, .cm-lp-picture-row");
        if (!pic || !this.view.contentDOM.contains(pic)) return undefined;
        try {
          return this.view.state.doc.lineAt(this.view.posAtDOM(pic)).from;
        } catch {
          return undefined;
        }
      }
      overPicture = (e: MouseEvent) => {
        const at = this.pictureAt(e);
        if (at !== undefined) this.overAt(e.clientY, e.clientX, at);
      };
      /** The unit at this height, as if the mouse were over the text there; or at `known`. */
      overAt(y: number, x?: number, known?: number) {
        if (this.drag || this.menu) return;
        const left = this.view.contentDOM.getBoundingClientRect().left + 4;
        const pos = known ?? this.view.posAtCoords({ x: x ?? left, y }, false);
        if (pos === null) return;
        const r = read(this.view.state);
        if (!r) return;
        // Over the margin, the start of the line: the innermost item that starts there.
        const at = x === undefined ? this.view.state.doc.lineAt(pos).from : pos;
        const unit = unitAt(r.text, r.blocks, at);
        const doc = this.view.state.doc;
        const line = doc.lineAt(pos);
        // Over an empty line (22 October 2026: the margin skipped them): the + stands at that
        // line, adding below the block above it; there is nothing there to drag, so no handle.
        if (line.text.trim() === "" && line.from >= 0) {
          let k = line.number - 1;
          while (k >= 1 && doc.line(k).text.trim() === "") k--;
          const above = k >= 1 ? unitAt(r.text, r.blocks, doc.line(k).from) : undefined;
          if (above) this.show(above);
          this.current = above ? above.from : -1;
          this.gapAt = line.from;
          this.handle.hidden = true;
          this.plus.hidden = !!above && inEchoes(this.view.state, above.from);
          this.plus.style.top = `${this.beside(line.from)}px`;
          return;
        }
        this.gapAt = -1;
        if (unit) this.show(unit);
      }
      /** The empty line the pointer is over, or -1. */
      gapAt = -1;

      /** Shift-click: the unit, and everything between it and the selection, selected. */
      select(at: number) {
        const r = read(this.view.state);
        const unit = r ? unitAt(r.text, r.blocks, at) : undefined;
        if (!unit) return;
        const sel = this.view.state.selection.main;
        const from = sel.empty ? unit.from : Math.min(sel.from, unit.from);
        const to = sel.empty ? unit.to : Math.max(sel.to, unit.to);
        this.view.dispatch({ selection: { anchor: from, head: to }, userEvent: "select" });
        // At rest it selects, and the note stays at rest.
        if (!isResting(this.view.state)) this.view.focus();
      }

      /** The + : an empty line after the unit, and the menu of what to add on it. */
      addBelow() {
        const r = read(this.view.state);
        const unit = r && this.current >= 0 ? unitAt(r.text, r.blocks, this.current) : undefined;
        if (this.view.state.readOnly) return;
        // An empty line with no block above (the note's start): the menu opens on that line.
        if (!unit && this.gapAt >= 0) return openMenuAt(this.view, this.gapAt);
        if (!unit) return;
        const indent =
          unit.kind === "item"
            ? (/^[ \t>]*/.exec(this.view.state.doc.lineAt(unit.from).text)?.[0] ?? "")
            : "";
        openMenuOn(this.view, unit.to, unit.kind === "item" ? { indent } : null);
      }

      // The menu.
      openMenu(at: number, mode: MenuName = "block", via: "key" | "pointer" = "pointer") {
        this.closeMenu(false);
        const view = this.view;
        const t = targetOf(view, at);
        const r = read(view.state);
        const unit = r ? unitAt(r.text, r.blocks, at) : undefined;
        if (unit) this.show(unit);
        const back = () => this.openMenu(at, "block", via);
        const said = (m: string) => this.flash(m);
        // Rows that never apply to this kind of block are left out, not greyed.
        const items = (
          mode === "turn"
            ? turnItems(view, t, back, said)
            : mode === "note"
              ? noteItems(view, back)
              : mode === "earlier"
                ? earlierItems(view, at, back, () => this.openMenu(at, "every", via))
                : mode === "every"
                  ? everyItems(view, at, () => this.openMenu(at, "earlier", via))
                  : menuItems(
                      view,
                      t,
                      actions,
                      {
                        turn: () => this.openMenu(at, "turn", via),
                        note: () => this.openMenu(at, "note", via),
                        earlier: () => this.openMenu(at, "earlier", via),
                      },
                      said,
                    )
        ).filter((it) => !it.never);
        // Opened by a key at rest: a key with no row may be someone typing a word.
        const typed = via === "key" && isResting(view.state);
        const menu = document.createElement("div");
        menu.className = "block-menu";
        menu.setAttribute("role", "menu");
        const title = document.createElement("p");
        title.className = "block-menu-title";
        title.textContent =
          mode === "turn"
            ? "Turn into"
            : mode === "note"
              ? "Note"
              : mode === "earlier"
                ? everyChoices(view.state.doc.lineAt(at).text).length
                  ? "Remind earlier, this one"
                  : "Remind earlier"
                : mode === "every"
                  ? "Remind earlier, every one"
                  : t.many
                    ? `${t.starts.length} blocks`
                    : (unit?.label ?? "Block");
        title.id = `block-menu-title-${Math.random().toString(36).slice(2, 8)}`;
        menu.setAttribute("aria-labelledby", title.id);
        menu.append(title);
        const rows: HTMLDivElement[] = [];
        for (const it of items) {
          // A thin line between groups, never above the first row.
          if (it.group && rows.length > 0) {
            const line = document.createElement("div");
            line.className = "block-menu-sep";
            line.setAttribute("role", "separator");
            menu.append(line);
          }
          const row = document.createElement("div");
          row.className = `block-menu-item${it.off ? " is-off" : ""}`;
          row.setAttribute("role", "menuitem");
          row.tabIndex = -1;
          if (it.off) row.setAttribute("aria-disabled", "true");
          if (it.letter) row.setAttribute("aria-keyshortcuts", it.letter);
          const chord = /^[A-Z]/.test(it.key);
          row.setAttribute(
            "aria-label",
            it.off || chord ? `${it.label}, ${it.off ?? keysHere(it.key)}` : it.label,
          );
          // The letter leads, then the label (and for Turn into the mark it writes, quietly), then
          // the chord or the reason in lighter grey.
          const letter = document.createElement("kbd");
          letter.className = "block-menu-letter";
          letter.textContent = it.letter ?? "";
          letter.setAttribute("aria-hidden", "true");
          const label = document.createElement("span");
          label.className = "block-menu-label";
          label.textContent = it.label;
          const lead = document.createElement("span");
          lead.className = "block-menu-lead";
          lead.append(label);
          if (mode === "turn" && it.key) {
            const mark = document.createElement("span");
            mark.className = "block-menu-mark";
            mark.textContent = it.key;
            lead.append(mark);
          }
          row.append(letter, lead);
          if (it.off || (mode !== "turn" && it.key)) {
            const key = document.createElement(it.off || !chord ? "span" : "kbd");
            key.className = it.off ? "block-menu-off" : "block-menu-key";
            key.textContent = it.off ?? keysHere(it.key);
            row.append(key);
          }
          row.addEventListener("mousedown", (e) => e.preventDefault());
          // One row looks current, as in the Mac's menus: the pointer moving onto a row takes the
          // keyboard's place there (screenshot, 12 November 2026: Remind… and Ask about this
          // lit at once). On a move, not on entering, so a pointer resting where the menu opens
          // leaves the first row as it is.
          if (!it.off)
            row.addEventListener("mousemove", () => {
              if (document.activeElement !== row) row.focus({ preventScroll: true });
            });
          row.addEventListener("click", () => this.choose(it, label));
          menu.append(row);
          rows.push(row);
        }
        // What a letter on an off row says, for a moment.
        const reason = document.createElement("p");
        reason.className = "block-menu-said";
        reason.setAttribute("role", "status");
        menu.append(reason);
        let reasonTimer: ReturnType<typeof setTimeout> | undefined;
        const showReason = (text: string) => {
          reason.textContent = text;
          clearTimeout(reasonTimer);
          reasonTimer = setTimeout(() => {
            reason.textContent = "";
          }, 1800);
        };
        // The footer names the keys: the menu's, and at rest the page's.
        const foot = document.createElement("div");
        foot.className = "block-menu-foot";
        const keys = document.createElement("p");
        keys.textContent = "Letter chooses · Space closes";
        foot.append(keys);
        if (isResting(view.state) && mode === "block") {
          const page = document.createElement("p");
          page.textContent = `On the page: ↑↓ blocks · Shift selects · Enter writes · . repeats · G jumps · / finds · ${
            /Mac|iP(hone|ad|od)/.test(navigator.platform) ? "Cmd" : "Ctrl"
          }-Z undoes`;
          foot.append(page);
        }
        menu.append(foot);
        const focus = (i: number) =>
          rows[(i + rows.length) % rows.length]?.focus({ preventScroll: true });
        const go = (it: MenuItem | undefined) => {
          if (!it) return;
          if (it.off) return showReason(it.off);
          this.choose(
            it,
            rows[items.indexOf(it)]?.querySelector(".block-menu-label") as HTMLElement,
          );
        };
        menu.addEventListener("keydown", (e) => {
          // An input method's key is its own, whatever the menu would make of it.
          if (imeEvent(e, view)) return;
          const i = rows.indexOf(document.activeElement as HTMLDivElement);
          const plain = !e.altKey && !e.metaKey && !e.ctrlKey;
          // The menu holds the keys: a letter chosen here is not also the page's own (N, which opens
          // the reminders, is Numbered and New line below).
          if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
          // Space closes the menu, however it was opened, and chooses nothing.
          if (plain && (e.key === " " || e.code === "Space")) {
            e.preventDefault();
            return this.closeMenu(true);
          }
          if (e.key === "Escape") {
            e.preventDefault();
            // A submenu goes back to the menu; the menu closes.
            return mode === "block" ? this.closeMenu(true) : back();
          }
          if (e.key === "Tab") {
            e.preventDefault();
            return this.closeMenu(true);
          }
          if (plain && mode !== "block" && (e.key === "ArrowLeft" || e.key === "Backspace")) {
            e.preventDefault();
            return back();
          }
          if (!e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            return focus(i + (e.key === "ArrowDown" ? 1 : -1));
          }
          if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            return focus(e.key === "Home" ? 0 : rows.length - 1);
          }
          if (e.key === "Enter") {
            e.preventDefault();
            return go(items[i]);
          }
          if (!plain) {
            // Each item's own chord works while the menu is open (by the key's place).
            const name = keyName(e);
            const it = items.find((x) => /^[A-Z]/.test(x.key) && x.key === name);
            if (it) {
              e.preventDefault();
              go(it);
            }
            return;
          }
          // A letter: the row that has it, if any. A letter with no row does nothing; the letter
          // of a row left out for this kind of block (Indent on a paragraph) is no row either.
          const found = rowFor(mode, e);
          const it = found === undefined ? undefined : items.find((x) => x.id === found);
          const printable = [...e.key].length === 1 && /\S/.test(e.key);
          if (it || printable) e.preventDefault();
          if (it) go(it);
          else if (printable && typed) {
            // Someone typing, not choosing: at most one letter could act. The menu goes, the
            // typing pause begins, and the page says what to do (restKeys.ts holds the rest still).
            this.closeMenu(true);
            typingBegan(view);
            hint(view, view.state.readOnly ? HELD : "Press Enter to write here");
          }
        });
        menu.addEventListener("focusout", (e) => {
          if (!menu.contains(e.relatedTarget as Node | null) && e.relatedTarget !== this.handle)
            setTimeout(() => {
              if (this.menu === menu && !menu.contains(document.activeElement))
                this.closeMenu(false);
            }, 0);
        });
        // On the page, not inside the note: a short note's frame clips what spills past its edge, so
        // a menu inside it was cut off (24 October 2026). Placed by page coordinates, so it
        // scrolls with the page as before.
        const ed = view.dom.getBoundingClientRect();
        const top = (rel: number) => `${ed.top + window.scrollY + rel}px`;
        const hl = Number.parseFloat(this.handle.style.left);
        menu.style.top = top(this.rel(at) + 28);
        menu.style.left = `${ed.left + window.scrollX + (Number.isFinite(hl) ? hl : -40)}px`;
        document.body.append(menu);
        // Near the bottom of the window, the menu opens above the handle, so it is all in view.
        const box = menu.getBoundingClientRect();
        if (box.bottom > window.innerHeight) {
          const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
          // Above the handle only where it fits under the top bar.
          if (box.height + 8 < box.top - 28 - bar)
            menu.style.top = top(this.rel(at) - box.height - 4);
          else {
            // Too tall for either side of the handle: slid up until its foot is in the window (the
            // footer names the keys), but not under the top bar.
            const slide = Math.min(box.bottom - (window.innerHeight - 8), box.top - bar - 8);
            if (slide > 0) menu.style.top = top(this.rel(at) + 28 - slide);
          }
        }
        this.menu = menu;
        this.handle.setAttribute("aria-expanded", "true");
        focus(items.findIndex((x) => !x.off) < 0 ? 0 : items.findIndex((x) => !x.off));
      }
      /** The handle says a word for a moment. */
      say(text: string) {
        const was = this.handle.textContent;
        this.handle.textContent = text;
        this.handle.classList.add("is-said");
        setTimeout(() => {
          this.handle.textContent = was;
          this.handle.classList.remove("is-said");
        }, 1200);
      }
      /** Words about an action that could not be done, where the eye is: the menu, else the handle. */
      flash(text: string) {
        const said = this.menu?.querySelector<HTMLElement>(".block-menu-said");
        if (said) said.textContent = text;
        else this.say(text);
      }
      choose(it: MenuItem, label?: HTMLElement) {
        if (it.off) return;
        if (it.feedback) {
          // The menu stays a moment, saying what happened in the row itself.
          const menu = this.menu;
          void Promise.resolve(it.run()).then((said) => {
            if (typeof said !== "string") return;
            if (label?.isConnected) {
              label.textContent = said;
              // Space closes it at once; the timer then finds it gone.
              setTimeout(() => {
                if (this.menu === menu) this.closeMenu(true);
              }, 700);
              return;
            }
            // The menu closed itself (the note changed, as an id was added): the handle says it.
            this.say(said);
          });
          return;
        }
        // A submenu or a form takes the focus itself, so the menu gives way without giving it back.
        this.closeMenu(!(it.keeps || it.opens));
        // `.` repeats only the last menu action, and only these: anything else done from the menu
        // (Delete, Move, Ask, Copy…) leaves nothing to repeat.
        if (
          !it.opens &&
          it.id !== "back" &&
          it.id !== "duplicate" &&
          it.id !== "fold" &&
          !TURN_KINDS.some((k) => k.kind === it.id)
        )
          lastAction.delete(this.view);
        const said = it.run();
        if (typeof said === "string") this.say(said);
      }
      closeMenu(refocus: boolean) {
        if (!this.menu) return;
        this.menu.remove();
        this.menu = null;
        this.handle.setAttribute("aria-expanded", "false");
        if (refocus) {
          if (!isResting(this.view.state)) this.view.focus();
          else focusOwner(this.view);
        }
      }

      // Dragging.
      start(e: DragEvent, fromZone: boolean) {
        if (this.view.state.readOnly) return e.preventDefault();
        const r = read(this.view.state);
        const unit = r && this.current >= 0 ? unitAt(r.text, r.blocks, this.current) : undefined;
        if (!r || !unit || !e.dataTransfer || inEchoes(this.view.state, unit.from))
          return e.preventDefault();
        this.closeMenu(false);
        this.drag = { unit, run: runOfUnit(unit), text: r.text, blocks: r.blocks, target: null };
        e.dataTransfer.effectAllowed = "move";
        // Its own kind, so a drop anywhere else takes nothing.
        e.dataTransfer.setData("application/x-pompom-block", String(unit.from));
        // A faint copy of the unit follows the pointer.
        const ghost = document.createElement("div");
        ghost.className = "block-ghost";
        // The unit's own lines as drawn, the first six; its text where a line is not drawn.
        const doc = this.view.state.doc;
        const first = doc.lineAt(unit.from).number;
        const last = doc.lineAt(unit.to).number;
        let drawn = true;
        const copies: Node[] = [];
        for (let l = first; l <= Math.min(last, first + 5); l++) {
          const at = this.view.domAtPos(doc.line(l).from).node;
          const el = (at instanceof Element ? at : at.parentElement)?.closest(".cm-line");
          if (!el) {
            drawn = false;
            break;
          }
          copies.push(el.cloneNode(true));
        }
        if (drawn && copies.length) {
          ghost.classList.add("cm-content");
          ghost.append(...copies);
        } else
          ghost.textContent = r.text.slice(unit.from, unit.to).split("\n").slice(0, 6).join("\n");
        if (last - first > 5) ghost.classList.add("is-cut");
        document.body.append(ghost);
        e.dataTransfer.setDragImage(ghost, 12, 12);
        setTimeout(() => ghost.remove(), 0);
        void fromZone;
        if (unit.kind === "section")
          this.view.dispatch({ effects: marks.of({ dragged: [unit.from, unit.to] }) });
        this.lastFrame = 0;
        this.lastOver = performance.now();
        this.pointerY = e.clientY;
        // The pointer is followed over the whole page, so the note scrolls wherever it is.
        document.addEventListener("dragover", this.follow, true);
        this.frame = requestAnimationFrame(this.scroll);
      }
      /** When the pointer was last heard of in a drag: a drag gone quiet scrolls nothing. */
      lastOver = 0;
      follow = (e: DragEvent) => {
        this.pointerY = e.clientY;
        this.lastOver = performance.now();
      };
      /** Near the window's top or bottom, the note scrolls by itself, by time. */
      scroll = (t: number) => {
        if (!this.drag) return;
        const dt = this.lastFrame ? Math.min(t - this.lastFrame, 50) : 16;
        this.lastFrame = t;
        const y = this.pointerY;
        const h = window.innerHeight;
        if (t - this.lastOver > 300) {
          this.frame = requestAnimationFrame(this.scroll);
          return;
        }
        const near = y < EDGE ? -(EDGE - y) / EDGE : y > h - EDGE ? (y - (h - EDGE)) / EDGE : 0;
        if (near && y > 0) {
          const speed = reduced() ? 400 * Math.sign(near) : 900 * near;
          window.scrollBy(0, (speed * dt) / 1000);
        }
        this.frame = requestAnimationFrame(this.scroll);
      };
      /** The places it could go, each with its height on screen and where the line starts. */
      targets() {
        const d = this.drag;
        if (!d) return [];
        const { run, blocks, text } = d;
        const out: Array<{
          target: { kind: "same" | "lift"; index: number };
          y: number;
          x: number;
          under?: string | null;
        }> = [];
        const bottom = (pos: number) => this.rel(pos, true) + 6;
        const top = (pos: number) => this.rel(pos) - 4;
        // No place among the Echoes, nor after them at the note's end.
        const echoes = echoRuns(this.view.state);
        const closed = (i: number) => {
          const b = blocks[i];
          const at = b ? b.from : (blocks.at(-1)?.to ?? 0);
          return echoes.some((h) => at > h.from && at <= h.to);
        };
        if (run.level === "items") {
          const items = run.list.items;
          const indent = /^[ \t]*/.exec(text.slice(items[0]?.from ?? 0))?.[0].length ?? 0;
          const x = indent
            ? (this.view.coordsAtPos((items[0]?.from ?? 0) + indent)?.left ?? 0) -
              this.view.dom.getBoundingClientRect().left
            : 0;
          for (let i = 0; i <= items.length; i++) {
            if (i >= run.start && i <= run.end + 1) continue;
            const it = items[i];
            out.push({
              target: { kind: "same", index: i },
              y: it ? top(it.from) : bottom((items[items.length - 1] as { to: number }).to),
              x,
            });
          }
          if (run.list.block !== undefined && !isWholeListStep(run))
            for (let i = 0; i <= blocks.length; i++) {
              if (i === run.list.block || i === run.list.block + 1 || closed(i)) continue;
              const b = blocks[i];
              out.push({
                target: { kind: "lift", index: i },
                y: b ? top(b.from) : bottom((blocks[blocks.length - 1] as Block).to),
                x: 0,
              });
            }
          return out;
        }
        for (const i of placesOf(blocks, run)) {
          if ((i >= run.start && i <= run.end + 1) || closed(i)) continue;
          const b = blocks[i];
          out.push({
            target: { kind: "same", index: i },
            y: b ? top(b.from) : bottom((blocks[blocks.length - 1] as Block).to),
            x: 0,
            under: run.level === "section" ? underAt(text, blocks, run, i) : undefined,
          });
        }
        return out;
      }
      dragOver(e: DragEvent) {
        if (!this.drag) return false;
        e.preventDefault();
        this.pointerY = e.clientY;
        const y = e.clientY - this.view.dom.getBoundingClientRect().top;
        let best: ReturnType<typeof this.targets>[number] | undefined;
        for (const t of this.targets())
          if (!best || Math.abs(t.y - y) < Math.abs(best.y - y)) best = t;
        if (!best) {
          this.drag.target = null;
          this.line.hidden = true;
          return true;
        }
        this.drag.target = best.target;
        this.line.style.top = `${best.y}px`;
        this.line.style.left = `${best.x}px`;
        this.hint.textContent =
          best.under === undefined
            ? ""
            : best.under === null
              ? "at the top level"
              : `under ${best.under}`;
        this.line.hidden = false;
        return true;
      }
      drop(e: DragEvent) {
        const d = this.drag;
        if (!d) return false;
        e.preventDefault();
        const t = d.target;
        this.end();
        // The note must still be the one the drag began on, and not held still.
        if (!t || this.view.state.readOnly || this.view.state.doc.toString() !== d.text)
          return true;
        const moved =
          t.kind === "same"
            ? moveRun(d.text, d.blocks, d.run, t.index)
            : d.run.level === "items"
              ? liftItems(d.text, d.blocks, d.run.list, d.run.start, d.run.end, t.index)
              : null;
        const p = plan(d.text, d.blocks, d.run, moved, t.kind === "lift");
        if (p) make(this.view, p, false);
        return true;
      }
      end() {
        const was = this.drag;
        this.drag = null;
        this.line.hidden = true;
        cancelAnimationFrame(this.frame);
        document.removeEventListener("dragover", this.follow, true);
        if (was?.unit.kind === "section" && this.view.dom.isConnected)
          this.view.dispatch({ effects: marks.of({ dragged: null }) });
      }
      destroy() {
        controls.delete(this.view);
        this.view.contentDOM.removeEventListener("mousemove", this.overPicture);
        window.removeEventListener("blur", this.cancel);
        document.removeEventListener("dragover", this.follow, true);
        cancelAnimationFrame(this.frame);
        this.zone.remove();
        this.handle.remove();
        this.plus.remove();
        this.line.remove();
        this.menu?.remove();
      }
    },
    {
      eventHandlers: {
        mousemove(e) {
          this.over(e);
        },
        dragover(e) {
          return this.dragOver(e);
        },
        drop(e) {
          return this.drop(e);
        },
      },
    },
  );
}

/** Anything else done in the editor (typing, moving the cursor) forgets the last move. */
const forget = EditorView.updateListener.of((u) => {
  if (u.transactions.some((t) => (t.docChanged || t.selection) && !t.isUserEvent("move")))
    lastStep.delete(u.view);
});

/** The editor's block mover, with what the page does for a move to another note. */
export function blockMover(actions: BlockActions = {}): Extension {
  const handles = handlesFor(actions);
  const toNote = (v: EditorView) => {
    if (v.state.readOnly) return true;
    const u = unitAtCursor(v);
    if (holdsEchoes(v.state, u)) hint(v, ECHOES_HERE);
    else if (u && actions.toNote)
      actions.toNote({
        ...linesOf(v.state, u),
        label: u.label,
        ...(u.kind === "section" ? { level: u.level } : {}),
      });
    return true;
  };
  const story = (v: EditorView) => {
    const u = unitAtCursor(v);
    actions.story?.(u ? u.from : v.state.selection.main.head);
    return true;
  };
  return [
    forget,
    markField,
    Prec.highest(
      keymap.of([
        { key: "Alt-Shift-ArrowUp", run: (v) => stepAt(v, -1) },
        { key: "Alt-Shift-ArrowDown", run: (v) => stepAt(v, 1) },
        { key: "Alt-Shift-Mod-ArrowUp", run: (v) => edgeAt(v, "top") },
        { key: "Alt-Shift-Mod-ArrowDown", run: (v) => edgeAt(v, "bottom") },
        { key: "Alt-Shift-m", run: toNote },
        { key: "Alt-Shift-M", run: toNote },
        { key: "Alt-Shift-i", run: story },
        { key: "Alt-Shift-I", run: story },
        { key: "Alt-Shift-Backspace", run: (v) => deleteAt(v) },
        { key: "Alt-Shift-Delete", run: (v) => deleteAt(v) },
        {
          key: "Mod-/",
          run: (v) => {
            const p = v.plugin(handles);
            const u = unitAtCursor(v);
            if (p && u) p.openMenu(u.from, "block", "key");
            return true;
          },
        },
      ]),
    ),
    // Option-Enter (Alt-Enter elsewhere) opens the block menu, with Open first on a link or embed.
    // An input method's own Alt-Enter is left to it.
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(e, v) {
          if (e.key !== "Enter" || !e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return false;
          if (imeEvent(e, v)) return false;
          const p = v.plugin(handles);
          const u = unitAtCursor(v);
          if (!p || !u) return false;
          e.preventDefault();
          p.openMenu(u.from, "block", "key");
          return true;
        },
      }),
    ),
    handles,
    restMoves,
    EditorView.theme({ "&": { position: "relative" } }),
  ];
}

/**
 * At rest no key reaches the editor, but blocks selected in the margin still move by Alt-Shift-Up
 * and Down (with Cmd, to the top or the bottom), through the editor, the note staying at rest.
 */
const restMoves = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      document.addEventListener("keydown", this.key);
    }
    key = (e: KeyboardEvent) => {
      const v = this.view;
      if (e.defaultPrevented || !e.altKey || !e.shiftKey || !/^Arrow(Up|Down)$/.test(e.key)) return;
      if (!isResting(v.state)) return;
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && t !== ownerOf(v) && !v.contentDOM.contains(t)) return;
      // With the focus nowhere in particular, the page's note takes the key (as restKeys.ts does).
      if (
        (!t || t === document.body) &&
        v.dom.parentElement !== document.querySelector(".live-editor")
      )
        return;
      // An input method's own Alt-Shift-arrow is left to it.
      if (imeEvent(e, v)) return;
      const s = v.state.selection.main;
      // The block cursor alone moves its block (docs/keyboard-plan.md, section 2): the cursor is the
      // selection collapsed at the block's start, so the block under it is the one moved. With none
      // showing there is no block to move.
      if (s.empty && !(v.state.field(cursorField).shown && v.dom.getClientRects().length)) {
        e.preventDefault();
        hint(v, "Choose a block first, with the arrows");
        return;
      }
      e.preventDefault();
      const up = e.key === "ArrowUp";
      const edge = e.metaKey || e.ctrlKey;
      restMove(
        v,
        edge ? (up ? "top" : "bottom") : up ? "up" : "down",
        // The cursor's block; its place is the cursor's own for the moment after Escape before the
        // selection settles on it.
        s.empty ? (v.state.field(cursorField).at ?? s.head) : undefined,
      );
    };
    destroy() {
      document.removeEventListener("keydown", this.key);
    }
  },
);
