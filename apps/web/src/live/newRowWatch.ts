// Words typed in + New row's fields (tableNewRow.ts) are in no note until Add, and are kept nowhere
// but in the page. So each editor with such rows is known here, and leaving its note, an update's
// reload and closing the tab ask before they go (22 December 2026). Without the editor's own code,
// so the page may ask from its start.
export interface RowsWatched {
  /** Whether a row begun in the editor's note has words in it that are not added. */
  typed(): boolean;
  /** Such a row brought into sight, for the question about it. */
  show(): void;
  /** The note itself went (to the trash): nothing is asked of its rows. */
  gone?: boolean;
}
const editors = new Set<RowsWatched>();
/** An editor's rows known from here on. Returns the end. */
export function watchRows(w: RowsWatched): () => void {
  editors.add(w);
  return () => void editors.delete(w);
}
/** The note shown went (to the trash, or moved away): Pompom's own way on from it asks nothing. */
export function newRowsGone() {
  for (const w of editors) w.gone = true;
}
/** The rows with words not added brought into sight. */
export function showNewRows() {
  for (const w of editors) if (!w.gone && w.typed()) w.show();
}
/** How many editors hold such words. */
export const newRowsHeld = (): number => [...editors].filter((w) => !w.gone && w.typed()).length;
