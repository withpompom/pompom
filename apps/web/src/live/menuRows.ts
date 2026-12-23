// Rows of the menus that keep the @ menu's keys (docs/completion-plan.md, 15.2): Enter takes a row
// only once the arrows have moved to it (or, in the @ menu, when it is exactly what was typed), and
// in the tag, value and heading menus Tab takes the chosen row. The keys are in insert.ts (atKeys).
import type { Completion } from "@codemirror/autocomplete";

/**
 * How long CodeMirror refuses a row, and the arrows, after its menu first shows. Set in the
 * editor's own autocompletion() config, so the @ menu's waiting Enter (insert.ts) can rely on it.
 */
export const MENU_INTERACTION_DELAY = 75;

/** Rows whose Enter waits for the arrows. */
export const guardedRows = new WeakSet<Completion>();
/** Rows Enter takes at once: exactly what was typed (the @ menu). */
export const exactRows = new WeakSet<Completion>();
/** Rows Tab takes. */
export const tabRows = new WeakSet<Completion>();

/** Marks a row as one of these menus'. */
export function menuRow<C extends Completion>(c: C, o: { exact?: boolean; tab?: boolean } = {}): C {
  guardedRows.add(c);
  if (o.exact) exactRows.add(c);
  if (o.tab) tabRows.add(c);
  return c;
}
