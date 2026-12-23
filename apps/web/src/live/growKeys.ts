// Option-Up grows the selection and Option-Down shrinks it again (Alt on Linux and Windows), while
// writing (docs/keyboard-plan.md, sections 5 and 9). The steps are worked out in grow.ts. Each step
// is a transaction that changes the selection and nothing else, so undo is untouched. The steps taken
// are kept so Option-Down goes back through exactly those; typing, a click or any other change of
// the selection forgets them. These two chords take over CodeMirror's move-line on Alt-Up and
// Alt-Down; Alt-Shift-Up and Down still move the block (blocks.ts).
import { syntaxTree } from "@codemirror/language";
import {
  type EditorSelection,
  type Extension,
  Prec,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { readNote } from "./blocks.ts";
import { growFrom, proseAt } from "./grow.ts";
import { imeEvent } from "./ime.ts";
import { isResting } from "./resting.ts";
import { knows, refreshNames } from "./vaultNames.ts";

const setTrail = StateEffect.define<EditorSelection[]>();

/** The selections before each step taken, latest last; any other change of selection forgets them. */
const trail = StateField.define<EditorSelection[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTrail)) return e.value;
    return (tr.docChanged || tr.selection) && value.length ? [] : value;
  },
});

function grow(view: EditorView): void {
  refreshNames();
  const { state } = view;
  const { from, to } = state.selection.main;
  const read = readNote(state);
  // The tree is not ready yet: no block, section or note step, and nothing to come back to.
  if (!read) return;
  const next = growFrom(read.text, read.blocks, from, to, knows(state.doc), (pos) =>
    proseAt(syntaxTree(state), pos),
  );
  if (!next) return;
  view.dispatch({
    selection: { anchor: next[0], head: next[1] },
    effects: setTrail.of([...state.field(trail), state.selection]),
    scrollIntoView: true,
    userEvent: "select.grow",
  });
}

function shrink(view: EditorView): void {
  const steps = view.state.field(trail);
  const back = steps[steps.length - 1];
  if (!back) return;
  view.dispatch({
    selection: back,
    effects: setTrail.of(steps.slice(0, -1)),
    scrollIntoView: true,
    userEvent: "select.grow",
  });
}

/**
 * The default keys without what this file and killRing.ts take over: move-line on Alt-Up and
 * Alt-Down, and the Mac's Ctrl-K, so the guarded wrapper is the only thing that deletes on it.
 */
export const withoutMoveLine = <K extends { key?: string; mac?: string }>(
  keys: readonly K[],
): K[] =>
  keys.filter(
    (k) =>
      k.key !== "Alt-ArrowUp" &&
      k.key !== "Alt-ArrowDown" &&
      k.mac !== "Ctrl-k" &&
      k.key !== "Ctrl-k",
  );

export function growKeys(): Extension {
  return [
    trail,
    // The vault's note names are read once when the page is idle after the editor opens, and again
    // on a grow key once a minute at most.
    ViewPlugin.fromClass(
      class {
        constructor() {
          // Once the note is open and the page idle, never during the opening.
          if (typeof requestIdleCallback === "function")
            requestIdleCallback(refreshNames, { timeout: 4000 });
          else setTimeout(refreshNames, 1500);
        }
      },
    ),
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(e, view) {
          if (!e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return false;
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return false;
          // An input method's own Alt-Up and Alt-Down are left to it; at rest the editor has no keys.
          if (imeEvent(e, view) || isResting(view.state)) return false;
          e.preventDefault();
          if (e.key === "ArrowUp") grow(view);
          else shrink(view);
          return true;
        },
      }),
    ),
  ];
}
