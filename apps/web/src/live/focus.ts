// Whether you are writing in the text: shared by everything that draws the note differently where
// the cursor is. Marks show where the cursor is only while the editor has the focus: a note opened
// to be read, with its cursor resting on the first line, is drawn as the page throughout.

import {
  Annotation,
  type EditorState,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { gapAt } from "./stay.ts";

/**
 * A change made by a control that works while the note is at rest (resting.ts): a task's box, a
 * block moved by its handle, a section changed from Contents. The only changes of your own the
 * note takes at rest.
 */
export const control = Annotation.define<boolean>();

/**
 * Ask for a render at once, without the pause, if a block you edited is still waiting for its
 * drawing: the note was put at rest (docs/one-page-plan.md, section 1).
 */
export const renderNow = StateEffect.define<null>();

/**
 * Ask for a render of the text at once, whatever the map holds: blocks left out of the last one
 * are wanted (daysSection.ts), or a block was just written whole, such as a table made from the /
 * menu (tableCell.ts). Read by drawn.ts's rerender.
 */
export const renderSoon = StateEffect.define<null>();

/** The text has the focus: told by the editor as it changes. */
export const focusIn = StateEffect.define<boolean>();

const focused = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => {
    for (const e of tr.effects) if (e.is(focusIn)) return e.value;
    return v;
  },
});

/**
 * A note opens ready to write, its cursor in (21 October 2026), yet drawn whole: the cursor's
 * block shows its source only from the first key, click or arrow, so every note opens finished.
 */
export const openFresh = StateEffect.define<null>();
/** Put at rest, or brought from rest to write: no longer as opened. */
export const endFresh = StateEffect.define<null>();
const fresh = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => {
    if (tr.effects.some((e) => e.is(openFresh))) return true;
    if (!v) return false;
    return !(
      tr.annotation(Transaction.userEvent) !== undefined ||
      tr.effects.some((e) => e.is(endFresh) || (e.is(focusIn) && !e.value))
    );
  },
});

/** Opened ready to write and not touched yet: no key, click or arrow since it opened. */
export const isFresh = (state: EditorState) =>
  state.field(fresh, false) === true && state.field(focused, false) === true;

/** Writing: the text has the focus, and the note has been touched since it opened. */
export const writing = StateField.define<boolean>({
  create: () => false,
  update: (_, tr) => tr.state.field(focused) && !tr.state.field(fresh),
  provide: () => [focused, fresh],
});

/**
 * A form beside the text is being typed in (a link's, from its card): the editor has lost the
 * focus to it, but you are still writing, so nothing is drawn shut.
 */
export const setForm = StateEffect.define<boolean>();
export const formOpen = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setForm)) return e.value;
    return v;
  },
});

export const focusChanged = (tr: Transaction) =>
  tr.effects.some((e) => e.is(focusIn)) ||
  tr.startState.field(writing, false) !== tr.state.field(writing, false);

/** Draw again once an input method has finished: nothing redraws while Chinese is composed. */
export const composed = StateEffect.define<null>();

/**
 * A change made while an input method composes: the fields that draw from the whole note keep
 * their drawing, moved through the change, and draw again when composition ends.
 */
export const composing = (tr: Transaction) => tr.isUserEvent("input.type.compose");
export const recomposed = (tr: Transaction) => tr.effects.some((e) => e.is(composed));

/** The lines the selection touches, while you are writing: there, markdown shows as written. */
export function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  if (!state.field(writing, false)) return lines;
  // The cursor above a block (gapCursor.ts) stands over it, not on its first line: a code block's
  // fence stays out of sight.
  const gap = state.field(gapAt, false);
  if (gap !== null && gap !== undefined) return lines;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) lines.add(n);
  }
  return lines;
}

/** A link stepped into by Backspace or Delete, or opened from its card: its source shows until the cursor leaves it. */
export const openLink = StateEffect.define<{ from: number; to: number }>();
export const openedLink = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(openLink)) return e.value;
    if (!v) return v;
    const from = tr.changes.mapPos(v.from, -1);
    const to = tr.changes.mapPos(v.to, -1);
    const head = tr.state.selection.main.head;
    if (head <= from || head >= to) return null;
    return from === v.from && to === v.to ? v : { from, to };
  },
});

/**
 * Whether a selection is in a link `[[…]]` from `from` to `to`: a cursor inside its words (just
 * inside its brackets it looks the same as beside it), or a selection over part of them.
 */
export const within = (
  r: { from: number; to: number; empty: boolean },
  from: number,
  to: number,
) => (r.empty ? r.from >= from + 2 && r.from < to - 2 : r.from < to - 2 && r.to > from + 2);
