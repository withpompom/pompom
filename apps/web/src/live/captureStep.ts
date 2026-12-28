// A capture added to the open note is one step of the editor's history whose undo is the card's
// Undo (docs/capture-step3-plan.md, section 3 C, decisions 19 and 21): one Cmd-Z takes the words
// out, and `capture unkeep` takes them and the attachments out on disk. In this page the step
// carries the capture with it in the history itself (`invertedEffects`), so whatever came in from
// elsewhere or was undone around it, its undo is known as the capture's. Back and an update reload
// keep the history without that, so an addition brought back that way is known by its words, at or
// touching where they are: the editor's state keeps them beside the history and moves them with
// every change (Codex, review of merge 1 and its recheck; Claude's review of the recheck's fixes).
// Once its words are out, redo passes over it: brought back, they would be words without the
// capture (the capture waits in the tray again, or, its Undo refused, the words are back already).

import { invertedEffects, redo, redoSelection, undo, undoSelection } from "@codemirror/commands";
import {
  type EditorState,
  Prec,
  type StateCommand,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { keysHere } from "../keysHere.ts";
import { textHash } from "../resume.ts";

export interface Added {
  /** The capture kept. */
  id: string;
  /** The note's version the Keep wrote. */
  hash: string;
  /** Where its words are in the editor now. */
  from: number;
  to: number;
  /** The length of the text the addition took the place of (0 when it only added). */
  replaced: number;
  /** Its words, by `textHash`. */
  words: string;
  /** Taken out of the editor by an undo: redo passes over it. */
  out?: boolean;
  /** Brought back from a kept state, whose history no longer carries it: known by its words. */
  kept?: boolean;
}

/** The additions kept, newest last: the history keeps 100 steps, and this a few more. */
const KEPT = 120;

const addition = StateEffect.define<Omit<Added, "words" | "out" | "kept">>();
/** In the history: undoing the step takes capture `id`'s addition out; redoing it brings it back. */
const takeOut = StateEffect.define<string>();
const bringBack = StateEffect.define<string>();
/** Undone by the card's line while the note was open: its step stays, but redo and undo pass it. */
const undoneOutside = StateEffect.define<string>();

/** The change that marks capture `id`'s addition as undone by the card's line (Day-first D). */
export const addedUndoneOutside = (id: string): TransactionSpec => ({
  effects: undoneOutside.of(id),
});
const marks = invertedEffects.of((tr) => {
  const out: StateEffect<string>[] = [];
  for (const e of tr.effects)
    if (e.is(addition)) out.push(takeOut.of(e.value.id));
    else if (e.is(takeOut)) out.push(bringBack.of(e.value));
    else if (e.is(bringBack)) out.push(takeOut.of(e.value));
  return out;
});

/** The one changed range of a transaction, if it changed one. */
function only(tr: Transaction) {
  let n = 0;
  let c = { fromA: 0, toA: 0, fromB: 0, toB: 0 };
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    n++;
    c = { fromA, toA, fromB, toB };
  });
  return n === 1 ? c : undefined;
}

/**
 * The addition this undo takes out, if it is one: the one its step carries, or, for one brought
 * back from a kept state, its words taken out, at or touching where they were known to be.
 */
function takenOut(list: readonly Added[], tr: Transaction): Added | undefined {
  if (!tr.isUserEvent("undo") || !tr.docChanged) return undefined;
  for (const e of tr.effects)
    if (e.is(takeOut)) return list.find((a) => a.id === e.value && !a.out);
  const c = only(tr);
  if (!c) return undefined;
  const words = textHash(tr.startState.sliceDoc(c.fromA, c.toA));
  return list.find(
    (a) =>
      a.kept &&
      !a.out &&
      a.words === words &&
      c.toB - c.fromB === a.replaced &&
      a.from <= c.toA &&
      a.to >= c.fromA,
  );
}

const field = StateField.define<readonly Added[]>({
  create: () => [],
  update(list, tr) {
    let next = list;
    if (tr.docChanged && list.length) {
      const gone = takenOut(list, tr);
      next = list.map((a) => {
        const from = tr.changes.mapPos(a.from, 1);
        const to = Math.max(from, tr.changes.mapPos(a.to, -1));
        return a === gone ? { ...a, from, to, out: true } : { ...a, from, to };
      });
    }
    for (const e of tr.effects)
      if (e.is(addition))
        next = [
          ...next.filter((a) => a.id !== e.value.id),
          { ...e.value, words: textHash(tr.state.sliceDoc(e.value.from, e.value.to)) },
        ].slice(-KEPT);
      else if (e.is(undoneOutside))
        next = next.map((a) => (a.id === e.value ? { ...a, out: true } : a));
      else if (e.is(bringBack))
        // A redo that was not passed over (it came another way than the keys): in again.
        next = next.map((a) => (a.id === e.value ? { ...a, out: false } : a));
    return next;
  },
  toJSON: (list) => list,
  fromJSON: (json) =>
    Array.isArray(json) ? (json as Added[]).map((a) => ({ ...a, kept: true })) : [],
});

/** The additions, serialised as `additions`. */
export const additions = field;

/**
 * The change that puts a capture's addition in the editor and remembers it there: `changes` made
 * on the text as it is now, by the capture it adds.
 */
export function withAddition(
  state: EditorState,
  changes: { from: number; to: number; insert: string },
  capture: { id: string; hash: string },
): TransactionSpec {
  const set = state.changes(changes);
  let at = { fromA: changes.from, toA: changes.to, fromB: changes.from, toB: changes.from };
  set.iterChangedRanges((fromA, toA, fromB, toB) => {
    at = { fromA, toA, fromB, toB };
  });
  return {
    changes: set,
    effects: addition.of({
      id: capture.id,
      hash: capture.hash,
      from: at.fromB,
      to: at.toB,
      replaced: at.toA - at.fromA,
    }),
  };
}

/** The addition this undo takes out, if it is one. */
export function additionUndoneBy(tr: Transaction): Added | undefined {
  const list = tr.startState.field(field, false);
  return list?.length ? takenOut(list, tr) : undefined;
}

/** What the history's undo or redo would do now, tried without dispatching anything. */
function tryStep(state: EditorState, again: boolean): Transaction | undefined {
  let next: Transaction | undefined;
  (again ? redo : undo)({
    state,
    dispatch: (tr) => {
      next = tr;
    },
  });
  return next;
}

/** Whether the next undo would take out an addition still in the editor. */
export function undoIsAddition(state: EditorState): boolean {
  const next = tryStep(state, false);
  return next !== undefined && additionUndoneBy(next) !== undefined;
}

/** Whether the next redo would bring back an addition whose words an undo took out. */
export function redoIsAddition(state: EditorState): boolean {
  const list = state.field(field, false)?.filter((a) => a.out);
  if (!list?.length) return false;
  const next = tryStep(state, true);
  if (!next?.docChanged) return false;
  if (next.effects.some((e) => e.is(bringBack))) return true;
  // One brought back from a kept state: its words, where they were taken out.
  const c = only(next);
  if (!c) return false;
  const words = textHash(next.state.sliceDoc(c.fromB, c.toB));
  return list.some(
    (a) =>
      a.kept &&
      a.words === words &&
      c.toA - c.fromA === a.replaced &&
      a.from <= c.toA &&
      a.to >= c.fromA,
  );
}

/** The editor's part: whether an addition's Undo is being made, and its line. */
interface Guard {
  busy(): boolean;
  say(words: string): void;
}
const guards = new WeakMap<EditorView, Guard>();
export const guardSteps = (view: EditorView, g: Guard) => guards.set(view, g);

/** Undo, waiting while an addition's Undo is being made (the step is kept for the next Cmd-Z). */
export const undoStep = (view: EditorView) => stepBack(view, undo);
/** The same for the selection's own undo, which takes the words back too once no selection is left. */
export const undoSelectionStep = (view: EditorView) => stepBack(view, undoSelection);
function stepBack(view: EditorView, step: StateCommand): boolean {
  const g = guards.get(view);
  if (g?.busy() && undoIsAddition(view.state)) {
    g.say(keysHere("One moment: the last change is still being made. Press Cmd-Z again."));
    return true;
  }
  return step(view);
}

/**
 * The system's own Undo and Redo (the Edit menu, a shake, an input method's bar) wait and pass over
 * as the keys do: CodeMirror's history would take them straight to its undo.
 */
export const systemSteps = Prec.high(
  EditorView.domEventHandlers({
    beforeinput(e, view) {
      const again = e.inputType === "historyRedo";
      if (!again && e.inputType !== "historyUndo") return false;
      e.preventDefault();
      (again ? redoStep : undoStep)(view);
      return true;
    },
  }),
);

/** Redo, passing over an addition taken out (the key is still the editor's; nothing changes). */
export const redoStep = (view: EditorView) => redoPassesOver(view) || redo(view);
/** The same for the selection's own redo, which puts words back once no selection is left. */
export const redoSelectionStep = (view: EditorView) => redoPassesOver(view) || redoSelection(view);

/** Whether redo would pass over an addition now. */
export function redoPassesOver(view: EditorView): boolean {
  return redoIsAddition(view.state);
}

/** The editor's part: the additions, the history's marks, and the system's Undo and Redo. */
export const additionSteps = [field, marks, systemSteps];
