// The block cursor's state (docs/keyboard-plan.md, sections 2 and 9). At rest a note has no text
// cursor; this is where the keys stand. It is not a second cursor: the editor's own selection is
// collapsed at the start of the block (or covers the selected blocks), and this field only says
// that the selection is the block cursor's, which block it is on, and whether it is drawn.
//
// Kept apart from cursor.ts (which reads the note's blocks) so resting.ts can set it without a
// cycle: nothing here knows about blocks.
import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

export interface BlockCursor {
  /** A position in the block the cursor is on (the head of a selection of blocks). */
  at: number | null;
  /** A position in the block a selection of blocks began on; null when only one block is chosen. */
  anchor: number | null;
  /** Drawn: false after Escape, while the pointer is over the note, and once writing starts. */
  shown: boolean;
}

/** Set by the cursor's own moves; a selection change without it came from somewhere else. */
export const setCursor = StateEffect.define<Partial<BlockCursor>>();

interface Held extends BlockCursor {
  /** The block's first line marked as the current item for assistive technology. */
  deco: DecorationSet;
}

const current = Decoration.line({ class: "cm-kb-cursor", attributes: { "aria-current": "true" } });

function marked(state: EditorState, v: BlockCursor): Held {
  const deco =
    v.shown && v.at !== null && v.at <= state.doc.length
      ? Decoration.set([current.range(state.doc.lineAt(v.at).from)])
      : Decoration.none;
  return { ...v, deco };
}

export const cursorField = StateField.define<Held>({
  create: (state) => marked(state, { at: null, anchor: null, shown: false }),
  update(v, tr) {
    let next: BlockCursor = v;
    let own = false;
    for (const e of tr.effects)
      if (e.is(setCursor)) {
        next = { ...next, ...e.value };
        own = true;
      }
    if (!own) {
      if (tr.docChanged) {
        const map = (p: number | null) => (p === null ? null : tr.changes.mapPos(p, 1));
        next = { ...next, at: map(next.at), anchor: map(next.anchor) };
        // Typing leaves a hidden cursor's block where it is, most keys: nothing to tell anyone.
        if (!v.shown && next.at === v.at && next.anchor === v.anchor) return v;
        // A block moved by key or from the menu takes the cursor with it (it ends up selected).
        if (v.shown && tr.isUserEvent("move")) {
          const s = tr.state.selection.main;
          next = { ...next, at: s.head, anchor: s.empty ? null : s.anchor };
        }
      } else if (tr.selection && v.shown) {
        // The selection moved some other way (a click, the margin's lane, the browser): that is
        // the pointer's, and the keys start again from the block they were on.
        next = { ...next, anchor: null, shown: false };
      } else return v;
    }
    return marked(tr.state, next);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
