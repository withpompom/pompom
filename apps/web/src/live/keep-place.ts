// Keeping the reader's place while lines above change height or arrive (rule 15): used by a
// reminder set by itself (A3, offer.ts) and by any change from elsewhere put in the editor
// (LiveEditor's replace), such as Move all to today writing tasks at the top of the day's note.
import type { ChangeSet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/**
 * The place to keep while a change is made from `changed.from` to `changed.to`: the cursor where it
 * is in view and outside the change; otherwise the first line in view below the change, or the
 * window's top line. Its position in the document and its top in the window; null when the editor
 * is out of sight. `each`: the changes themselves where there are several in `changed`, so a line
 * between two of them, which neither touches, can be the place. `side`: which end of words put in
 * exactly there the place keeps to, as ChangeSet.mapPos takes it.
 */
export function placeOf(
  v: EditorView,
  changed: { from: number; to: number },
  each?: ChangeSet,
): { pos: number; top: number; side: -1 | 1 } | null {
  const seen = (pos: number, side: -1 | 1 = 1) => {
    const c = v.coordsAtPos(pos);
    return c && c.top >= 0 && c.top <= window.innerHeight ? { pos, top: c.top, side } : null;
  };
  // The cursor, where it is in view and outside the line being rewritten.
  const head = v.state.selection.main.head;
  let side: -1 | 1 = 1;
  let outside = head < changed.from || head > changed.to;
  if (each) {
    outside = true;
    each.iterChanges((from, to, _fromB, _toB, inserted) => {
      if (to < head || from > head) return;
      // Whole lines put in, or text taken out, right after the cursor or right before it leave its
      // own line as it was: it stays on its side of them.
      const own = v.state.doc.lineAt(head);
      const before = to === head && !inserted.line(inserted.lines).length;
      const after = from === head && !inserted.line(1).length;
      // Either would do for a blank line put in: above the words the cursor stands before.
      if (before && (!after || (own.from === head && own.length > 0))) side = 1;
      else if (after) side = -1;
      else outside = false;
    });
  }
  const cursor = outside ? seen(head, side) : null;
  if (cursor) return cursor;
  // At rest, or the cursor out of view: the first line in view below the rewritten line, so
  // what is read below it stays; with the rewritten line above the window, the window's top line.
  const rect = v.contentDOM.getBoundingClientRect();
  const top = v.posAtCoords({ x: rect.left + 1, y: Math.max(rect.top, 0) + 1 }, false);
  // Of several changes, the first that does not end above the window.
  let to = changed.to;
  if (each) {
    let found = false;
    each.iterChangedRanges((_, end) => {
      if (!found && end >= top) {
        found = true;
        to = end;
      }
    });
    if (!found) to = top - 1;
  }
  const below = to + 1 <= v.state.doc.length ? seen(v.state.doc.lineAt(to + 1).from) : null;
  if (top <= to && below) return below;
  return seen(v.state.doc.lineAt(top).from);
}

/**
 * Keep the line with the cursor (at rest, where it was left; out of view, the first line in view) at
 * its place in the window while a line above it changes height (A3; rule 15): read before the
 * change, then scrolled by the difference once drawn, and once more after the confirmation has
 * taken its final shape.
 */
export function keepPlace(
  view: EditorView,
  changed: { from: number; to: number },
): ((changes: ChangeSet) => void) | null {
  const before = placeOf(view, changed);
  if (!before) return null;
  return (changes) => {
    const pos = changes.mapPos(before.pos, 1);
    const settle = () =>
      view.requestMeasure({
        read: (v) => (v.dom.isConnected ? v.coordsAtPos(Math.min(pos, v.state.doc.length)) : null),
        write: (c) => {
          if (c && Math.abs(c.top - before.top) >= 1)
            window.scrollBy({ top: c.top - before.top, behavior: "instant" });
        },
      });
    settle();
    requestAnimationFrame(() => requestAnimationFrame(settle));
  };
}

/**
 * Put `pos` back at `top` in the window at once, after a change is in the editor. Reading where it
 * is makes the editor measure first, keeping its own place as it does, so only what remains is
 * scrolled and the two never add up; nothing is drawn in between.
 */
export function keepAt(view: EditorView, pos: number, top: number): void {
  if (!view.dom.isConnected) return;
  const c = view.coordsAtPos(Math.min(pos, view.state.doc.length));
  if (c && Math.abs(c.top - top) >= 1) window.scrollBy({ top: c.top - top, behavior: "instant" });
}
