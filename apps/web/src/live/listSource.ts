// Show the source of a list (docs/list-writing-plan.md, section 3.9, decision L7; step 7), with
// the list-writing piece: a row in the block menu shows that whole list's markers as written (`-`,
// `*`, `1.`, `[ ]`), in muted ink, hanging in the slot so the words do not move, editable as text;
// the indent, being white space, keeps its drawn width. The list draws again when the cursor
// leaves it, on Escape, or when the note comes to rest. This is how a number is changed.
import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isResting } from "./resting.ts";

/** Show a list's source (its range), or draw it again (null). */
export const showSource = StateEffect.define<{ from: number; to: number } | null>();

/** The list whose markers show as written, while the cursor is in it. */
export const sourceShown = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(v, tr) {
    let out = v;
    if (out && tr.docChanged)
      out = { from: tr.changes.mapPos(out.from, -1), to: tr.changes.mapPos(out.to, 1) };
    for (const e of tr.effects) if (e.is(showSource)) out = e.value;
    if (!out) return null;
    if (isResting(tr.state)) return null;
    // The cursor left the list: it draws again. The list grows as its lines are typed, so its end
    // is the end of the line the range ends on.
    const end = tr.state.doc.lineAt(Math.min(out.to, tr.state.doc.length)).to;
    const { head } = tr.state.selection.main;
    if (head < out.from || head > end) return null;
    // An edit that left the caret on a line the list no longer holds (Enter leaving it, Enter
    // between items then typing): drawn again, rather than the range growing over the words after
    // it. A line still starting with what is left of a marker (`. a`, a number being retyped) keeps
    // it shown.
    if (
      tr.docChanged &&
      !inList(tr.state, head) &&
      !/^[ \t>]*[\d.)*+-]*[ \t]/.test(tr.state.doc.lineAt(head).text)
    )
      return null;
    return out.to === end && out === v ? v : { from: out.from, to: end };
  },
});

/** Whether a place is inside a list (its items, their later lines, or the blank lines between). */
function inList(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const)
    for (
      let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side);
      n;
      n = n.parent
    )
      if (n.name === "BulletList" || n.name === "OrderedList") return true;
  return false;
}

/** Whether a place's markers show as written. */
export function sourceAt(state: EditorView["state"], pos: number): boolean {
  const s = state.field(sourceShown, false);
  return !!s && pos >= s.from && pos <= s.to;
}

/**
 * While a list's source shows, the editor's scroller lets what hangs left of the text column be
 * seen: a top-level task's `- [ ] ` is wider than the 24 px slot, and the scroller's own clip hid
 * its dash (styles.css, `.cm-lp-source-on`). Nothing moves: only the clip is lifted.
 */
const ON: Record<string, string> = { class: "cm-lp-source-on" };
const OFF: Record<string, string> = {};
const unclipped = EditorView.editorAttributes.compute([sourceShown], (state) =>
  state.field(sourceShown) ? ON : OFF,
);

/** Every list's source drawn again (Escape, in listMarks.ts, which puts the caret back too). */
export const listSource = [sourceShown, unclipped];
