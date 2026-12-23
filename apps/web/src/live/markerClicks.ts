// A click on a list's marker (docs/list-writing-plan.md, section 3.6; step 5). A click on a bullet
// or number selects its whole item, its later lines and the items under it (a folded item's
// hidden children too), as the editor's own selection, so everything that acts on a selection
// acts on it. A press and drag from the marker moves the item with the drop line, as the block
// handle's drag does (blocks.ts). At rest the click puts the block cursor on the item and selects
// it, the note staying at rest (a drag there is the handle's). A task's box is unchanged: a click
// ticks it. Behind the `list-writing` piece, whose drawn markers these are (listMarks.ts).
import { foldedRanges } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { dragBlock, itemAt } from "./blocks.ts";
import { indexAt, stopsOf } from "./cursor.ts";
import { setCursor } from "./cursorState.ts";
import { focusOwner, isResting } from "./resting.ts";

/** The marker an event is on, or null. */
function markOf(view: EditorView, e: MouseEvent): HTMLElement | null {
  const target = e.target instanceof Element ? e.target : null;
  const mark = target?.closest<HTMLElement>(".cm-lp-listmark");
  return mark && view.contentDOM.contains(mark) ? mark : null;
}

/** The item a marker belongs to: the position of its line, or null if the event is not on one. */
function markerAt(view: EditorView, e: MouseEvent): number | null {
  const mark = markOf(view, e);
  return mark ? view.state.doc.lineAt(view.posAtDOM(mark, 0)).from : null;
}

/** The marker made draggable for one press, so the browser starts a drag from it. */
const lifted = new WeakMap<EditorView, HTMLElement>();
function drop(view: EditorView) {
  const m = lifted.get(view);
  if (m) m.draggable = false;
  lifted.delete(view);
}

/** The item's range, whole lines, with its children; null for a marker that is not an item's. */
function itemRange(view: EditorView, at: number): { from: number; to: number } | null {
  const unit = itemAt(view, at);
  if (!unit) return null;
  const { doc } = view.state;
  return { from: doc.lineAt(unit.from).from, to: doc.lineAt(unit.to).to };
}

/**
 * Where the block cursor stands at rest on a clicked item: its last item that is drawn (a folded
 * item's hidden children are stepped over, as the cursor's keys step over them), the item itself
 * when it has none under it.
 */
function lastDrawnStop(state: EditorState, at: number, to: number): number {
  const stops = stopsOf(state);
  if (!stops?.length) return at;
  const folds: Array<[number, number]> = [];
  foldedRanges(state).between(at, to, (a, b) => {
    folds.push([a, b]);
  });
  for (let i = indexAt(stops, to); i >= 0; i--) {
    const s = stops[i]?.from ?? at;
    if (s <= at) return at;
    if (!folds.some(([a, b]) => s > a && s <= b)) return s;
  }
  return at;
}

/** Where the press on a marker began, until the button is let go: a drag from it moves the item. */
const pressed = new WeakMap<EditorView, number>();

const plain = (e: MouseEvent) =>
  e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.detail <= 1;

/**
 * Before the editor's own handling: the item is selected first, so the editor sees the press
 * inside the selection and lets it be dragged; let go without moving, it stays selected (the
 * mouse style below keeps it).
 */
const press = Prec.highest(
  EditorView.domEventHandlers({
    mousedown(e, view) {
      pressed.delete(view);
      if (!plain(e)) return false;
      const at = markerAt(view, e);
      if (at === null) return false;
      const range = itemRange(view, at);
      if (!range) return false;
      if (isResting(view.state)) {
        // At rest: the block cursor on the item, its last item the head, as Shift-Down would
        // make it; the press goes no further, so it starts no writing.
        const head = lastDrawnStop(view.state, at, range.to);
        view.dispatch({
          selection: EditorSelection.range(range.from, range.to),
          effects: setCursor.of({ at: head, anchor: head === at ? null : at, shown: true }),
          userEvent: "select.pointer",
        });
        // The keys at rest are heard from the column (restKeys.ts): the focus goes there, from a
        // field it may have been in, as a press on the handle does.
        focusOwner(view);
        return true;
      }
      pressed.set(view, at);
      view.dispatch({
        selection: EditorSelection.range(range.from, range.to),
        userEvent: "select.pointer",
      });
      const mark = markOf(view, e);
      if (mark && !view.state.readOnly) {
        mark.draggable = true;
        lifted.set(view, mark);
      }
      // Let go anywhere, in the words or not: kept until the click's own selection is made, then
      // forgotten, so a later drag of selected words is never taken for this item's.
      document.addEventListener(
        "mouseup",
        () =>
          setTimeout(() => {
            pressed.delete(view);
            drop(view);
          }, 0),
        { capture: true, once: true },
      );
      return false;
    },
    dragend(_e, view) {
      drop(view);
      return false;
    },
    dragstart(e, view) {
      const at = pressed.get(view);
      if (at === undefined) return false;
      pressed.delete(view);
      if (!dragBlock(view, e, at)) return false;
      // The block's own drag, not the editor's drag of the selected text. The editor's handler
      // still runs after this one (it marks its press as a drag, so the selection stops following
      // the pointer), then adds the text: taken off again once the event leaves the editor's
      // words, so a drop anywhere else takes nothing, as the handle's drag.
      view.dom.addEventListener(
        "dragstart",
        (d) => {
          d.dataTransfer?.clearData("Text");
          d.dataTransfer?.clearData("text/plain");
          if (d.dataTransfer) d.dataTransfer.effectAllowed = "move";
        },
        { once: true },
      );
      return false;
    },
  }),
);

/** The press on a marker selects its item however the pointer moves, until it is let go. */
const style = EditorView.mouseSelectionStyle.of((view, e) => {
  if (!plain(e)) return null;
  const at = markerAt(view, e);
  if (at === null) return null;
  const range = itemRange(view, at);
  if (!range) return null;
  return {
    get: () => EditorSelection.create([EditorSelection.range(range.from, range.to)]),
    update: () => false,
  };
});

/** The marker's clicks, with the list-writing piece on. */
export function markerClicks(on: boolean): Extension {
  return on ? [press, style] : [];
}
