// The words a search matched, marked wherever they are in the note it opened, as Obsidian does.
// They go when you start writing or editing, or press Escape.
import { type EditorState, Prec, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { isResting } from "./resting.ts";

export const setHits = StateEffect.define<string[]>();

const field = StateField.define<string[]>({
  create: () => [],
  update(words, tr) {
    for (const e of tr.effects) if (e.is(setHits)) return e.value;
    // Starting to write ends the search's marks, as does your own edit; a change taken in from
    // elsewhere does not.
    if (isResting(tr.startState) && !isResting(tr.state)) return [];
    if (tr.docChanged && tr.isUserEvent("input")) return [];
    if (tr.docChanged && (tr.isUserEvent("delete") || tr.isUserEvent("move"))) return [];
    return words;
  },
});

/** Words from a search are marked in the note now: Escape takes them away first. */
export const hasHits = (state: EditorState) => state.field(field).length > 0;

/** One pattern for all the words, longest first, matched without regard to case. */
export function hitPattern(words: string[]): RegExp | null {
  const parts = [...new Set(words.map((w) => w.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return parts.length ? new RegExp(parts.join("|"), "giu") : null;
}

const hit = Decoration.mark({ class: "cm-search-hit" });

function marks(view: EditorView): DecorationSet {
  const re = hitPattern(view.state.field(field));
  if (!re) return Decoration.none;
  const out = [];
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.sliceDoc(from, to);
    for (const m of text.matchAll(re)) {
      if (!m[0]) continue;
      const at = from + (m.index ?? 0);
      out.push(hit.range(at, at + m[0].length));
    }
  }
  return Decoration.set(out, true);
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(readonly view: EditorView) {
      this.decorations = marks(view);
      document.addEventListener("keydown", this.escape);
    }
    /** At rest no key reaches the editor: Escape on the page takes the marks away. */
    escape = (e: KeyboardEvent) => {
      const v = this.view;
      if (e.key !== "Escape" || v.hasFocus || !isResting(v.state) || !v.state.field(field).length)
        return;
      if ((e.target as HTMLElement | null)?.closest("input, textarea, [role=dialog]")) return;
      v.dispatch({ effects: setHits.of([]) });
    };
    destroy() {
      document.removeEventListener("keydown", this.escape);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.startState.field(field) !== u.state.field(field))
        this.decorations = marks(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

/** The search's marks, starting with these words. */
export function searchHits(words: string[]) {
  return [
    field.init(() => words),
    plugin,
    Prec.highest(
      keymap.of([
        {
          key: "Escape",
          run: (v) => {
            if (!v.state.field(field).length) return false;
            v.dispatch({ effects: setHits.of([]) });
            return true;
          },
        },
      ]),
    ),
  ];
}
