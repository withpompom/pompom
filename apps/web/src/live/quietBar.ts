// Quiet: no selection bar for now. A right-click on a link sets it as the button goes down, since
// the browser selects the word under it before the link's card takes the selection back, and that
// word's bar would flash for a frame (18 November 2026); the link's card clears it once settled.
// Its own module, so the clicks and the selection bar share it without importing each other.

import { type EditorState, StateEffect, StateField } from "@codemirror/state";

export const quietBar = StateEffect.define<boolean>();

/** Whether the bar is quiet now: set by quietBar, cleared by it or by any change to the text. */
export const barQuietField = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => {
    let quiet = v && !tr.docChanged;
    for (const e of tr.effects) if (e.is(quietBar)) quiet = e.value;
    return quiet;
  },
});

export function barQuiet(state: EditorState): boolean {
  return state.field(barQuietField, false) ?? false;
}
