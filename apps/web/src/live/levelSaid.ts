// Levels said on change (docs/list-writing-plan.md, section 9, "Levels"; step 8), with the
// list-writing piece: Tab, Shift-Tab and an Enter that goes out a level say the item's new level in
// a polite live region ("Level 2"), or "Out of the list" when the line is no longer an item. Once
// per action: only a transaction carrying `sayLevel` speaks, so typing never does. The block
// cursor at rest says its own words (announce.ts), with the level when deeper than 1.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, StateEffect } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

/**
 * Put on a list action that changes a level, so the new level is said: of the line at the place
 * given (the first item Tab or Shift-Tab moved), or of the main cursor's line (null).
 */
export const sayLevel = StateEffect.define<number | null>();

/** How deep a place's item is (1 at the top), or 0 when the place is in no list item. */
export function itemDepth(state: EditorState, pos: number): number {
  const line = state.doc.lineAt(pos);
  // The line's own item: read from its first character that is not quote marks or white space,
  // so the caret's place in the line (before the marker, in the words, past their end) does not
  // matter, and a lazy line of words under an item is no item of its own.
  const lead = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line.text)?.[0].length ?? 0;
  if (lead >= line.text.length) return 0;
  // Straight after a change in a long note the parse may not have reached the line yet.
  const tree = ensureSyntaxTree(state, line.to, 50) ?? syntaxTree(state);
  const at = tree.resolveInner(line.from + lead, 1);
  if (at.name !== "ListMark" || at.from !== line.from + lead) return 0;
  let depth = 0;
  for (let n = at.parent; n; n = n.parent) if (n.name === "ListItem") depth++;
  return depth;
}

/** What is said after a level change, for the line at `pos` or the main cursor's. */
export function levelWords(state: EditorState, pos: number | null = null): string {
  const depth = itemDepth(state, pos ?? state.selection.main.head);
  return depth ? `Level ${depth}` : "Out of the list";
}

export const levelSaid = ViewPlugin.fromClass(
  class {
    region: HTMLElement;
    constructor(readonly view: EditorView) {
      this.region = document.createElement("div");
      this.region.className = "cm-lp-level-said";
      this.region.setAttribute("aria-live", "polite");
      this.region.setAttribute("aria-atomic", "true");
      this.region.setAttribute("role", "status");
      view.dom.append(this.region);
    }
    update(u: ViewUpdate) {
      // The last level change in this update, its place carried through any later change.
      let said: { pos: number | null } | null = null;
      for (const t of u.transactions) {
        if (said?.pos != null) said.pos = t.changes.mapPos(said.pos, 1);
        for (const e of t.effects) if (e.is(sayLevel)) said = { pos: e.value };
      }
      if (!said) return;
      let text = levelWords(u.state, said.pos);
      // The same words twice (two items in turn taken to level 2) are heard again: a tick of
      // difference makes the region speak.
      if (this.region.textContent === text) text += "​";
      this.region.textContent = text;
    }
    destroy() {
      this.region.remove();
    }
  },
);
