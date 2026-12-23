// The block cursor at rest (docs/keyboard-plan.md, section 2): where the keys stand in a note that
// is drawn whole and not editable. It moves over blocks, not characters, in reading order; the
// editor's selection is collapsed at the start of the block (or covers the selected blocks), so
// everything that reads the selection at rest agrees with it. This file reads the note's blocks
// (the same reading the handle, block moves and folds use) and moves, selects, scrolls, draws and
// writes from them; live/restKeys.ts is the keys that call it.
import { foldable, foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import {
  EditorSelection,
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { type List, sectionEnd } from "../blocks.ts";
import { readNote } from "./blocks.ts";
import { cursorField, setCursor } from "./cursorState.ts";
import { foldedAt, parsedTo } from "./folds.ts";
import { plainHeading } from "./plain.ts";
import { isResting, type Landing, landing } from "./resting.ts";
import type { Move } from "./restKey.ts";
import { noteTitle } from "./rhythm.ts";

export { cursorField } from "./cursorState.ts";

/** One place the block cursor can stand: a top-level block, a list item's own words, a heading. */
export interface Stop {
  /** The start of the block (an item's indent), where the editor's selection is put. */
  from: number;
  /** The end of its own words: an item's children are stops of their own. */
  to: number;
  kind: "block" | "item" | "heading";
  level: number;
  /** The item or heading above it, or -1. */
  parent: number;
  /** The first item under it, or the first block of its section, or -1. */
  child: number;
}

const built = new WeakMap<Text, Stop[]>();

/**
 * The note's stops in reading order, once per version of its text. Null where the block reader
 * gives up (very long notes, where the block menu says "Too long"): there is no block cursor there.
 */
/**
 * A first heading that repeats the note's title is drawn as nothing (rhythm.ts, `foldedTitle`):
 * the page shows it above the text. There is nothing there for the cursor to stand on.
 */
function foldedTitle(state: EditorState, from: number): boolean {
  const title = state.facet(noteTitle);
  if (!title) return false;
  const words = /^#\s+(.*?)(?:\s+#+)?\s*$/.exec(state.doc.lineAt(from).text)?.[1];
  return words !== undefined && plainHeading(words) === title;
}

export const cachedStops = (state: EditorState): Stop[] | null => built.get(state.doc) ?? null;

export function stopsOf(state: EditorState): Stop[] | null {
  const kept = built.get(state.doc);
  if (kept) return kept;
  const r = readNote(state);
  if (!r) return null;
  const { text, blocks } = r;
  const out: Stop[] = [];
  const heads: { at: number; level: number }[] = [];
  const walk = (list: List, parent: number) => {
    for (const it of list.items) {
      const at = out.length;
      let to = it.to;
      const nested = it.lists[0];
      if (nested) {
        to = nested.from;
        while (to > it.from && /\s/.test(text[to - 1] ?? "")) to--;
      }
      out.push({ from: it.from, to, kind: "item", level: 0, parent, child: -1 });
      for (const l of it.lists) walk(l, at);
      if (out.length > at + 1) (out[at] as Stop).child = at + 1;
    }
  };
  blocks.forEach((b, bi) => {
    if (b.list) {
      walk(b.list, -1);
      return;
    }
    if (b.level === 1 && bi === 0 && foldedTitle(state, b.from)) return;
    if (b.level) {
      while (heads.length && (heads[heads.length - 1] as { level: number }).level >= b.level)
        heads.pop();
      const at = out.length;
      out.push({
        from: b.from,
        to: b.to,
        kind: "heading",
        level: b.level,
        parent: heads.length ? (heads[heads.length - 1] as { at: number }).at : -1,
        child: sectionEnd(blocks, bi) > bi ? at + 1 : -1,
      });
      heads.push({ at, level: b.level });
    } else out.push({ from: b.from, to: b.to, kind: "block", level: 0, parent: -1, child: -1 });
  });
  built.set(state.doc, out);
  return out;
}

/** The stop a position is in: the last one starting at or before it (the first, before any). */
export function indexAt(stops: Stop[], pos: number): number {
  let lo = 0;
  let hi = stops.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((stops[mid] as Stop).from <= pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return Math.max(0, found);
}

const foldsOf = (state: EditorState) => {
  const out: Array<[number, number]> = [];
  foldedRanges(state).between(0, state.doc.length, (a, b) => {
    out.push([a, b]);
  });
  return out;
};
/** Stops inside a fold are not drawn: the cursor steps over them. */
const hiddenIn = (folds: Array<[number, number]>, pos: number) =>
  folds.some(([a, b]) => pos > a && pos <= b);

/** The next stop that is drawn, in a direction, or -1. */
function step(state: EditorState, stops: Stop[], from: number, dir: -1 | 1): number {
  const folds = foldsOf(state);
  let j = from + dir;
  while (j >= 0 && j < stops.length && hiddenIn(folds, (stops[j] as Stop).from)) j += dir;
  return j >= 0 && j < stops.length ? j : -1;
}

// ---------------------------------------------------------------------------------------------
// Where a block is on the screen, and the smallest scroll that shows it.

/** A block's top and bottom in the window, from the editor's own heights (also where not drawn). */
function boxOf(view: EditorView, from: number, to: number) {
  const t = view.documentTop;
  return { top: view.lineBlockAt(from).top + t, bottom: view.lineBlockAt(to).bottom + t };
}

/** The part of the window the note shows in: under the sticky top bar, with a little room. */
function insets() {
  const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
  return { top: Math.max(0, bar) + 16, bottom: window.innerHeight - 16 };
}

/**
 * How far to scroll to bring a block into view by the smallest amount: nothing when it is in view
 * already. A block taller than the window shows its start (arriving from above) or its end (from
 * below). No direction: the block is only brought back if it is out of the window altogether.
 */
function scrollFor(view: EditorView, s: Stop, dir: number): number {
  const { top, bottom } = insets();
  const b = boxOf(view, s.from, s.to);
  if (dir === 0 && b.bottom >= top && b.top <= bottom) return 0;
  if (b.bottom - b.top > bottom - top) return dir < 0 ? b.bottom - bottom : b.top - top;
  if (b.top < top) return b.top - top;
  if (b.bottom > bottom) return b.bottom - bottom;
  return 0;
}

const scrollBy = (delta: number) => {
  if (Math.abs(delta) > 0.5) window.scrollBy({ top: delta, behavior: "instant" });
};

/** Scroll a block into view, and look again once its lines are drawn, if they were estimates. */
function reveal(view: EditorView, s: Stop, dir: number) {
  scrollBy(scrollFor(view, s, dir));
  settle(view, s, dir, 0);
}

/**
 * The heights of lines the editor has not drawn yet are estimates, and change once they are: look
 * again on the next frames, and scroll the little more it takes to show the block whole.
 */
function settle(view: EditorView, s: Stop, dir: number, tries: number) {
  if (tries >= 3) return;
  const doc = view.state.doc;
  requestAnimationFrame(() => {
    // The note changed meanwhile: its stops are not these.
    if (!view.dom.isConnected || view.state.doc !== doc || !isResting(view.state)) return;
    const delta = scrollFor(view, s, dir);
    if (Math.abs(delta) > 1) {
      scrollBy(delta);
      settle(view, s, dir, tries + 1);
    }
  });
}

/** The first stop in view, or the last. */
function inView(view: EditorView, stops: Stop[], last: boolean): number {
  const { top, bottom } = insets();
  const at = last ? bottom : top;
  let i = indexAt(stops, view.lineBlockAtHeight(at - view.documentTop).from);
  const b = boxOf(view, (stops[i] as Stop).from, (stops[i] as Stop).to);
  // A block that began above the window (or runs below it) is the next one's neighbour, not the
  // first (last) in view, unless it fills the window.
  if (!last && b.top < top - 2) {
    const n = step(view.state, stops, i, 1);
    if (n >= 0 && boxOf(view, (stops[n] as Stop).from, (stops[n] as Stop).to).top < bottom) i = n;
  } else if (last && b.bottom > bottom + 2) {
    const p = step(view.state, stops, i, -1);
    if (p >= 0 && boxOf(view, (stops[p] as Stop).from, (stops[p] as Stop).to).bottom > top) i = p;
  }
  return i;
}

/**
 * The stops the window shows now, in reading order: drawn by the editor, not inside a fold, and
 * at least partly between the top bar and the window's foot. Found from the editor's heights, so
 * the cost follows what is on screen and not the length of the note (the jump labels, labels.ts).
 */
export function stopsInWindow(view: EditorView): Array<{ stop: Stop; top: number }> {
  const stops = stopsOf(view.state);
  if (!stops?.length) return [];
  const { top, bottom } = insets();
  const { from, to } = view.viewport;
  const folds = foldsOf(view.state);
  const out: Array<{ stop: Stop; top: number }> = [];
  for (
    let i = indexAt(stops, view.lineBlockAtHeight(top - view.documentTop).from);
    i < stops.length;
    i++
  ) {
    const s = stops[i] as Stop;
    if (s.from > to) break;
    if (s.from < from || hiddenIn(folds, s.from)) continue;
    const b = boxOf(view, s.from, s.to);
    if (b.top > bottom) break;
    if (b.bottom < top) continue;
    out.push({ stop: s, top: Math.max(b.top, top) });
  }
  return out;
}

/** The window's own top and foot for things drawn over the note. */
export const windowInsets = insets;

// ---------------------------------------------------------------------------------------------
// Moving and selecting.

/** The browser's own selection in the note would show through the drawn one: clear it. */
function clearNative(view: EditorView) {
  const sel = view.dom.ownerDocument.getSelection();
  if (sel?.rangeCount && view.dom.contains(sel.anchorNode)) sel.removeAllRanges();
}

/** Put the cursor on a stop, with a selection of blocks if `anchor` is another one. */
function choose(view: EditorView, stops: Stop[], head: number, anchor: number | null, dir = 0) {
  const h = stops[head] as Stop;
  const a = anchor !== null && anchor !== head ? (stops[anchor] as Stop) : null;
  const selection = !a
    ? EditorSelection.cursor(h.from)
    : head > (anchor as number)
      ? EditorSelection.range(a.from, h.to)
      : EditorSelection.range(a.to, h.from);
  clearNative(view);
  // Worked out before the cursor's marks change the lines, so no layout is read after them.
  const delta = scrollFor(view, h, dir);
  view.dispatch({
    selection,
    effects: setCursor.of({ at: h.from, anchor: a ? a.from : null, shown: true }),
    userEvent: "select",
  });
  scrollBy(delta);
  settle(view, h, dir, 0);
}

/**
 * One key of movement. False when there is no block cursor in this note (where the block reader
 * gives up), so the key does what it does on any page.
 */
export function moveCursor(view: EditorView, act: Move, extend: boolean): boolean {
  const state = view.state;
  const stops = stopsOf(state);
  const c = state.field(cursorField);
  if (!stops?.length) {
    // The cursor is there but the reader has not caught up (the note was just edited): the key is
    // taken, never left to scroll the page, and the blocks are read again in idle time.
    if (!c.shown) return false;
    warm(view);
    return true;
  }
  const cur = c.at === null ? -1 : indexAt(stops, c.at);
  const { top, bottom } = insets();
  // Arriving from below shows the end of a block taller than the window, from above its start.
  const dir = act === "up" || act === "end" ? -1 : 1;

  // The first key, and the first after the pointer or Escape: the cursor is shown, not moved.
  if (act !== "home" && act !== "end" && (cur < 0 || !c.shown)) {
    const i = cur < 0 ? inView(view, stops, act === "up") : cur;
    choose(view, stops, i, null);
    return true;
  }
  // Home and End need no cursor to start from.
  const from = Math.max(0, cur);
  const s = stops[from] as Stop;
  const here = boxOf(view, s.from, s.to);
  let target = from;

  if (act === "down" || act === "up") {
    // Scrolled away: the key brings the cursor back into view, and stays.
    if (here.bottom < top || here.top > bottom) {
      reveal(view, s, here.bottom < top ? 1 : -1);
      return true;
    }
    // A block taller than the window scrolls a view at a time before the cursor moves on.
    const room = (bottom - top) * 0.9;
    if (act === "down" && here.bottom > bottom + 1) {
      scrollBy(Math.min(here.bottom - bottom, room));
      return true;
    }
    if (act === "up" && here.top < top - 1) {
      scrollBy(-Math.min(top - here.top, room));
      return true;
    }
    target = step(state, stops, from, act === "down" ? 1 : -1);
  } else if (act === "home") target = 0;
  else if (act === "end") target = step(state, stops, stops.length, -1);
  else if (act === "left" || act === "right") {
    const line = state.doc.lineAt(s.from);
    const folded = foldedAt(state, line.to);
    if (act === "left") {
      // An open item with items under it folds; a folded one, or one without, goes to its parent.
      const range = folded ? null : foldable(parsedTo(state), line.from, line.to);
      if (range) {
        view.dispatch({ effects: foldEffect.of(range) });
        return true;
      }
      target = s.parent;
    } else if (folded) {
      view.dispatch({ effects: unfoldEffect.of(folded) });
      return true;
    } else target = s.child >= 0 && step(state, stops, from, 1) === s.child ? s.child : -1;
  }
  if (target < 0 || (target === from && cur >= 0 && c.shown)) {
    // Nowhere to go (the last block, the top): the key is still taken, nothing moves.
    return true;
  }
  const anchor = c.anchor !== null ? indexAt(stops, c.anchor) : from;
  choose(view, stops, target, extend ? anchor : null, dir);
  return true;
}

/** After Page Up or Down has scrolled: the cursor lands on the first block of the new view. */
export function landInView(view: EditorView) {
  const stops = stopsOf(view.state);
  const c = view.state.field(cursorField);
  if (!stops?.length || !c.shown || !isResting(view.state)) return;
  const i = inView(view, stops, false);
  if (i !== indexAt(stops, c.at ?? 0) || c.anchor !== null) choose(view, stops, i, null);
}

/** The block cursor follows the focus to a link or box reached by Tab. */
export function followFocus(view: EditorView, el: HTMLElement) {
  const stops = stopsOf(view.state);
  if (!stops?.length) return;
  let pos: number;
  try {
    pos = view.posAtDOM(el);
  } catch {
    return;
  }
  const i = indexAt(stops, pos);
  const c = view.state.field(cursorField);
  if (c.shown && c.anchor === null && c.at === (stops[i] as Stop).from) return;
  const s = stops[i] as Stop;
  view.dispatch({
    selection: EditorSelection.cursor(s.from),
    effects: setCursor.of({ at: s.from, anchor: null, shown: true }),
    userEvent: "select",
  });
}

/** Escape's part at rest: a block selection goes first, then the cursor. False if neither. */
export function escapeStep(view: EditorView): boolean {
  const c = view.state.field(cursorField);
  // Words selected (kept by the first Escape from writing): the next collapses them to the cursor,
  // on their block.
  if (!c.shown && !view.state.selection.main.empty && isResting(view.state)) {
    const stops = cachedStops(view.state) ?? stopsOf(view.state);
    const head = view.state.selection.main.head;
    const s = stops?.length ? (stops[indexAt(stops, head)] as Stop).from : head;
    clearNative(view);
    view.dispatch({
      selection: EditorSelection.cursor(s),
      effects: setCursor.of({ at: s, anchor: null, shown: true }),
      userEvent: "select",
    });
    return true;
  }
  if (!c.shown || c.at === null) return false;
  const stops = stopsOf(view.state);
  if (c.anchor !== null && stops?.length) {
    const s = stops[indexAt(stops, c.at)] as Stop;
    view.dispatch({
      selection: EditorSelection.cursor(s.from),
      effects: setCursor.of({ at: s.from, anchor: null, shown: true }),
      userEvent: "select",
    });
    return true;
  }
  view.dispatch({ effects: setCursor.of({ shown: false }) });
  return true;
}

/**
 * Where the block menu opens at rest (Space, Cmd-/): on the cursor's block; with the cursor hidden
 * (Escape, the pointer), where it was; with none yet, on the first block in view, which the cursor
 * then stands on. Null where the block reader gives up: the menu opens on the selection then.
 */
export function menuPosition(view: EditorView): number | null {
  const stops = stopsOf(view.state);
  if (!stops?.length) return null;
  const c = view.state.field(cursorField);
  const i = c.at === null ? inView(view, stops, false) : indexAt(stops, c.at);
  const s = stops[i] as Stop;
  if (!c.shown) choose(view, stops, i, null);
  return c.shown && c.at !== null ? c.at : s.from;
}

/**
 * The page scrolls by the least that shows a block the cursor was just put on by an action at rest
 * (blocks.ts), worked out from the editor's own heights; no reading of the note's blocks.
 */
export function revealPosition(view: EditorView, pos: number) {
  const at = Math.min(pos, view.state.doc.length);
  const s = { from: at, to: view.state.doc.lineAt(at).to } as Stop;
  scrollBy(scrollFor(view, s, 1));
  settle(view, s, 1, 0);
}

/** The cursor goes to the block at a place, and the page scrolls only if the block is out of view. */
export function cursorTo(view: EditorView, pos: number) {
  const stops = stopsOf(view.state);
  if (!stops?.length) return;
  const i = indexAt(stops, Math.min(pos, view.state.doc.length));
  const s = stops[i] as Stop;
  const c = view.state.field(cursorField);
  if (c.shown && c.anchor === null && c.at === s.from && view.state.selection.main.head === s.from)
    return;
  choose(view, stops, i, null);
}

/** The pointer moved over the note: the tint fades and hover behaves as it always did. */
export function pointerTakesOver(view: EditorView) {
  if (view.state.field(cursorField).shown)
    view.dispatch({ effects: setCursor.of({ shown: false }) });
}

// ---------------------------------------------------------------------------------------------
// Writing from the cursor.

/** The marks a block's first line starts with: a heading's hashes, an item's bullet and box. */
const MARKS = /^[ \t>]*(?:#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/;

/**
 * Where the words were when Escape stepped out of them, and the block the cursor landed on: Enter
 * on that block, the cursor not moved off it, steps back in exactly there, selection and all (as
 * Cmd-E did until 19 October 2026, when it was dropped for the browser extensions that take it).
 */
const setLeft = StateEffect.define<{ at: number; selection: EditorSelection } | null>();
const leftField = StateField.define<{ at: number; selection: EditorSelection } | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setLeft)) return e.value;
    if (!v) return v;
    // The selection moved some other way than the block cursor's own keys (a click, writing
    // elsewhere): the words were left from there, not from here.
    if (tr.selection && !tr.effects.some((e) => e.is(setCursor))) return null;
    if (!tr.docChanged) return v;
    return { at: tr.changes.mapPos(v.at, 1), selection: v.selection.map(tr.changes) };
  },
});

/**
 * Start writing at the end of the cursor's block, or at its start; with no cursor, at the end. Right
 * after Escape, on the block it landed on, exactly where the words were.
 */
export function writeAt(view: EditorView, where: "start" | "end") {
  const { state } = view;
  const left = state.field(leftField, false);
  const c = state.field(cursorField);
  if (where === "end" && left && c.at === left.at) {
    clearNative(view);
    view.dispatch({
      selection: left.selection,
      effects: [setCursor.of({ shown: false, anchor: null }), setLeft.of(null)],
      scrollIntoView: true,
    });
    view.focus();
    return;
  }
  const stops = stopsOf(state);
  let pos = state.doc.length;
  if (stops?.length && c.shown && c.at !== null) {
    const s = stops[indexAt(stops, c.at)] as Stop;
    if (where === "end") pos = s.to;
    else {
      const line = state.doc.lineAt(s.from);
      pos = Math.min(line.to, s.from + (MARKS.exec(line.text)?.[0].length ?? 0));
    }
  }
  clearNative(view);
  view.dispatch({
    selection: EditorSelection.cursor(pos),
    effects: [setCursor.of({ shown: false, anchor: null }), setLeft.of(null)],
    scrollIntoView: true,
  });
  view.focus();
}

/**
 * Escape from writing: the cursor stands on the block just written in. Right after typing the
 * note's blocks are not read yet, and reading them forces a parse: the cursor lands from the text
 * (the start of the item or paragraph the caret is in), and the blocks are read in idle time.
 */
function land(view: EditorView): Landing | null {
  const { state } = view;
  const stops = cachedStops(state);
  const head = state.selection.main.head;
  let at: number;
  if (stops?.length) at = (stops[indexAt(stops, head)] as Stop).from;
  else {
    let line = state.doc.lineAt(head);
    for (let i = 0; i < 400 && line.number > 1 && line.text.trim(); i++) {
      if (BLOCK_START.test(line.text)) break;
      const prev = state.doc.line(line.number - 1);
      if (!prev.text.trim()) break;
      line = prev;
    }
    at = line.from;
    warm(view);
  }
  // Words selected stay selected, with the bar of what can be done to them at rest; the cursor
  // waits on their block for the first key.
  const left = setLeft.of({ at, selection: state.selection });
  if (!state.selection.main.empty)
    return {
      selection: state.selection,
      effects: [setCursor.of({ at, anchor: null, shown: false }), left],
    };
  clearNative(view);
  // The selection moves to the block's start on the next frame, not in this transaction: while the
  // editor still counts as written in, a selection change draws the whole note's rhythm again
  // (rhythm.ts, rhythmField.update), which is most of what Escape costs. A key before then sets it.
  return {
    effects: [setCursor.of({ at, anchor: null, shown: true }), left],
    after: () =>
      setTimeout(() => {
        if (!view.dom.isConnected || !isResting(view.state) || view.state.doc !== state.doc) return;
        const c = view.state.field(cursorField);
        if (!c.shown || c.at !== at || !view.state.selection.main.empty) return;
        if (view.state.selection.main.head === at) return;
        view.dispatch({
          selection: EditorSelection.single(at),
          effects: setCursor.of({ at, anchor: null, shown: true }),
          userEvent: "select",
        });
      }, 60),
  };
}

/** A line that starts a block of its own: a heading or a list item. */
const BLOCK_START = /^\s*(?:#{1,6}\s|(?:[-*+]|\d+[.)])\s)/;

/** Read the note's blocks in idle time, if they are not yet. */
function warm(view: EditorView) {
  const read = () => {
    if (view.dom.isConnected) void stopsOf(view.state);
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(read, { timeout: 1000 });
  else setTimeout(read, 0);
}

// ---------------------------------------------------------------------------------------------
// Drawing: a faint tint behind the block (a stronger one behind selected blocks), and the hint.

const el = (cls: string) => {
  const d = document.createElement("div");
  d.className = cls;
  return d;
};

const HINT_MS = 2000;

/**
 * Typed text at rest holds Space, J, K, G and `.` still (docs/keyboard-plan.md, section 2) until a
 * deliberate move: an arrow, Home, End, a page key, Enter, Escape or the pointer. Not a time: a
 * sentence typed slowly, or a word started a moment after the last, must never act. The block menu
 * starts it too when a key with no row is typed into a menu opened by a key.
 */
const typing = new WeakSet<EditorView>();
export const typingBegan = (view: EditorView) => void typing.add(view);
export const typingEnded = (view: EditorView) => void typing.delete(view);
export const isTyping = (view: EditorView) => typing.has(view);

const drawn = ViewPlugin.fromClass(
  class {
    tint = el("kb-tint");
    note = el("kb-hint");
    timer: ReturnType<typeof setTimeout> | undefined;
    /** The hint's words while it shows. */
    saying = "";
    constructor(readonly view: EditorView) {
      this.tint.setAttribute("aria-hidden", "true");
      this.note.setAttribute("role", "status");
      view.dom.append(this.tint, this.note);
    }
    update(u: ViewUpdate) {
      const was = u.startState.field(cursorField);
      const now = u.state.field(cursorField);
      // Nothing is drawn, and nothing is read, while the cursor is hidden (typing, above all).
      if (
        ((was.shown || now.shown) && was !== now) ||
        (now.shown && (u.docChanged || u.geometryChanged || u.viewportChanged)) ||
        (this.saying && u.geometryChanged)
      )
        this.sync();
    }
    /** Say a few words beside the cursor's block, or at the note's end, for two seconds. */
    say(text: string) {
      this.saying = text;
      if (this.note.textContent !== text) this.note.textContent = text;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.saying = "";
        this.note.textContent = "";
        this.note.classList.remove("is-on");
      }, HINT_MS);
      this.sync();
    }
    sync() {
      this.view.requestMeasure<{
        tint: { top: number; height: number; selection: boolean } | null;
        hint: number | null;
        pinned: boolean;
        left: number;
        width: number;
      }>({
        key: this,
        read: (view) => {
          const st = view.state;
          const c = st.field(cursorField);
          const stops = isResting(st) ? stopsOf(st) : null;
          const base = view.dom.getBoundingClientRect();
          const content = view.contentDOM.getBoundingClientRect();
          const t = view.documentTop - base.top;
          let tint: { top: number; height: number; selection: boolean } | null = null;
          let hint: number | null = null;
          if (stops?.length && c.shown && c.at !== null) {
            const hi = indexAt(stops, c.at);
            const lo = c.anchor !== null ? indexAt(stops, c.anchor) : hi;
            const a = stops[Math.min(hi, lo)] as Stop;
            const b = stops[Math.max(hi, lo)] as Stop;
            const top = view.lineBlockAt(a.from).top + t;
            const bottom = view.lineBlockAt(b.to).bottom + t;
            tint = { top, height: bottom - top, selection: hi !== lo };
            if (this.saying) hint = bottom;
          } else if (this.saying) hint = view.lineBlockAt(st.doc.length).bottom + t;
          // The hint is always in the window, even when its block or the note's end is not.
          let pinned = false;
          if (hint !== null) {
            const { top, bottom } = insets();
            const at = Math.min(Math.max(hint, top - base.top), bottom - 32 - base.top);
            pinned = at !== hint;
            hint = at;
          }
          return { tint, hint, pinned, left: content.left - base.left, width: content.width };
        },
        write: (m) => {
          const tn = this.tint;
          if (m.tint) {
            tn.style.top = `${m.tint.top}px`;
            tn.style.height = `${m.tint.height}px`;
            tn.style.left = `${m.left - 8}px`;
            tn.style.width = `${m.width + 16}px`;
          }
          tn.classList.toggle("is-on", !!m.tint);
          tn.classList.toggle("is-selection", !!m.tint?.selection);
          const hn = this.note;
          if (m.hint !== null && this.saying) {
            hn.style.top = `${m.hint + 2}px`;
            hn.style.left = `${m.left}px`;
          }
          hn.classList.toggle("is-on", m.hint !== null && !!this.saying);
          hn.classList.toggle("is-pinned", m.pinned);
        },
      });
    }
    destroy() {
      clearTimeout(this.timer);
      this.tint.remove();
      this.note.remove();
    }
  },
);

/** Say something quiet beside the cursor's block ("Press Enter to write here"). */
export function hint(view: EditorView, text: string) {
  view.plugin(drawn)?.say(text);
}

/**
 * The note's blocks are read again after every edit. Reading them takes a few milliseconds in a
 * long note, so it is done in idle time once typing pauses, and Escape and the first key after it
 * find them ready (docs/keyboard-plan.md, section 9, Speed).
 */
const prewarm = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    idle: number | undefined;
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      if (!u.docChanged) return;
      this.stop();
      this.later(400);
    }
    /**
     * After a pause in typing, in idle time: the blocks are read (the margin does the same after
     * its pause), so Escape and the first Down after an edit find them ready.
     */
    later(ms: number) {
      this.timer = setTimeout(() => {
        const read = () => void stopsOf(this.view.state);
        if (typeof requestIdleCallback === "function")
          this.idle = requestIdleCallback(read, { timeout: 2000 });
        else read();
      }, ms);
    }
    stop() {
      clearTimeout(this.timer);
      if (this.idle !== undefined && typeof cancelIdleCallback === "function")
        cancelIdleCallback(this.idle);
      this.idle = undefined;
    }
    destroy() {
      this.stop();
    }
  },
);

/** The block cursor: its state, its drawing, and where it lands after writing. */
export const blockCursor: Extension = [cursorField, leftField, drawn, prewarm, landing.of(land)];
