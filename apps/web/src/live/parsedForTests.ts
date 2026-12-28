import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/**
 * The same state with its whole text read, for tests. The editor gives a new state's first reading
 * 20 ms; on a busy computer that can run out, and ensureSyntaxTree alone does not mend it: the state
 * goes on answering with its first, cut-short tree until its next transaction (20 December 2026).
 */
export function parsed(state: EditorState): EditorState {
  if (!ensureSyntaxTree(state, state.doc.length, 5000)) throw new Error("not read within 5 s");
  const whole = state.update({}).state;
  if (syntaxTree(whole).length < whole.doc.length) throw new Error("the tree is still cut short");
  return whole;
}
