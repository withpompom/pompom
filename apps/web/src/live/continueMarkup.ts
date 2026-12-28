// What an Enter command of the editor's packages would do, worked out as a change rather than made:
// so the key that asks can make it together with a change of its own, in one step, and the note's
// filters see what the key really does, once.
import { insertNewlineAndIndent } from "@codemirror/commands";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import type { ChangeSpec, EditorState, StateCommand, TransactionSpec } from "@codemirror/state";

/** What a command asks for in this state, before any filter; null where it leaves the key. */
function asked(state: EditorState, command: StateCommand): TransactionSpec | null {
  let spec: TransactionSpec | null = null;
  const reading = Object.create(state, {
    update: {
      value: (...specs: TransactionSpec[]) => {
        spec = Object.assign({}, ...specs);
        return null;
      },
    },
  }) as EditorState;
  return command({ state: reading, dispatch: () => {} }) ? spec : null;
}

/** Enter in a list item, a task or a quote, as the Markdown package continues it. */
export const continuation = (state: EditorState) => asked(state, insertNewlineContinueMarkup);

/**
 * Enter with the `spaces` after the cursor gone, as one change: the item continued, or, where
 * Markdown reads no item (the properties, indented code), the editor's plain new line.
 */
export function enterWithout(state: EditorState, spaces: number): TransactionSpec | null {
  const at = state.selection.main.head;
  const trim = state.changes({ from: at, to: at + spaces });
  // Only to work the new line out on: never shown, so no filter.
  const trimmed = state.update({ changes: trim, filter: false }).state;
  const next = continuation(trimmed) ?? asked(trimmed, insertNewlineAndIndent);
  if (!next?.changes) return null;
  // What goes in and what goes out at one place, as one change there: composed, they are two side
  // by side, which the links' rewriter (linkEdges.ts) reads as two.
  const changes: ChangeSpec[] = [];
  trim
    .compose(trimmed.changes(next.changes))
    .iterChanges((from, to, _fromB, _toB, insert) => changes.push({ from, to, insert }));
  return { ...next, changes };
}
