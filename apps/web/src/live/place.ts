// A place in the note (docs/rendering-consistency-plan.md, then the one-page plan): a block of the
// note, known by where its markdown is (the render map's ranges), which of its lines is at the top
// of the window, and how far that line is below the top bar; kept for Back and put back on return.
import { EditorView } from "@codemirror/view";

export interface Place {
  /** The block's range, as the render map has it. */
  from: number;
  to: number;
  /** Which of its lines is at the top of the window, from 0. */
  line: number;
  /** How far that line's top is below the top bar, in pixels. */
  offset: number;
}

/** The bottom of the sticky top bar: where the window's reading area starts. */
export function topOfWindow(): number {
  return document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
}

/** The height of the editor's lines where a position is: its line's own. */
function lineHeightAt(view: EditorView, pos: number): number {
  const node = view.domAtPos(pos).node;
  const el = (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest(".cm-line");
  const h = el ? Number.parseFloat(getComputedStyle(el).lineHeight) : Number.NaN;
  return Number.isFinite(h) && h > 0 ? h : view.defaultLineHeight;
}

/**
 * The place at the top of the editor's window, in the blocks of the render map it is in; `scrolled`
 * is how far the window has moved since the moment asked for, when that is not now.
 */
export function editorPlace(
  view: EditorView,
  blocks: { from: number; to: number }[],
  scrolled = 0,
): Place | null {
  const top = topOfWindow() - scrolled;
  const left = view.contentDOM.getBoundingClientRect().left + 2;
  const pos = view.posAtCoords({ x: left, y: top + 2 }, false);
  // The innermost block of the map holding it, or the first after it.
  let block: { from: number; to: number } | undefined;
  for (const b of blocks)
    if (b.from <= pos && b.to >= pos && (!block || b.to - b.from < block.to - block.from))
      block = b;
  if (!block) block = blocks.find((b) => b.from >= pos);
  if (!block) return null;
  const first = view.coordsAtPos(block.from, 1);
  const here = view.coordsAtPos(Math.max(pos, block.from), 1);
  if (!first || !here) return null;
  const line = Math.max(0, Math.round((here.top - first.top) / lineHeightAt(view, block.from)));
  return { from: block.from, to: block.to, line, offset: here.top - top };
}

/** Scroll the editor's page so a place is where it was. */
export function showEditorPlace(view: EditorView, place: Place): boolean {
  const first = view.coordsAtPos(place.from, 1);
  if (!first) {
    // Not laid out yet: brought into the editor's view first, then placed exactly.
    view.dispatch({ effects: EditorView.scrollIntoView(place.from, { y: "start" }) });
    return false;
  }
  const top = first.top + place.line * lineHeightAt(view, place.from);
  window.scrollBy(0, top - (topOfWindow() + place.offset));
  return true;
}
