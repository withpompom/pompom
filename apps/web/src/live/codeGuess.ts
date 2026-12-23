// What an unmarked code block holds, offered beside its label (docs/code-language-guess-plan.md,
// sections 5 and 6; option A, 11 November 2026: Mermaid and the near-certain rules). Guessed
// only at rest: once typing has paused for 1.5 seconds, for closed fences with no word written in
// or near the view, one block at a time in idle time, never while an input method composes. The
// guesses live in a field in memory (a cache, rule 1), dropped for a block as soon as a change
// touches it, and fed by an effect that never enters undo.
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, Transaction } from "@codemirror/state";
import { type EditorView, type PluginValue, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { type CodeGuess, guessCode } from "../../../../packages/core/src/markdown/code-guess.ts";
import { writtenLanguage } from "./codeLang.ts";
import { focusChanged, writing } from "./focus.ts";

/** A block's guess: its range when guessed (mapped through changes since) and what it holds. */
interface Guessed {
  from: number;
  to: number;
  guess: CodeGuess | null;
}

/** A block guessed, or found to hold nothing certain (null: not asked again until it changes). */
export const setGuess = StateEffect.define<Guessed>({
  map: (g, changes) => ({ ...g, from: changes.mapPos(g.from), to: changes.mapPos(g.to, -1) }),
});

/** Each guessed block's guess, by the block's start. */
export const codeGuesses = StateField.define<readonly Guessed[]>({
  create: () => [],
  update(value, tr) {
    let next = value;
    if (tr.docChanged) {
      const kept: Guessed[] = [];
      for (const g of value) {
        // A change touching the block drops its guess in the same transaction.
        let touched = false;
        tr.changes.iterChangedRanges((fromA, toA) => {
          if (fromA <= g.to && toA >= g.from) touched = true;
        });
        if (!touched)
          kept.push({ ...g, from: tr.changes.mapPos(g.from), to: tr.changes.mapPos(g.to, -1) });
      }
      next = kept;
    }
    for (const e of tr.effects)
      if (e.is(setGuess)) next = [...next.filter((g) => g.from !== e.value.from), e.value];
    return next;
  },
});

/** The guess for the block starting at `from`, if one was made for it as it is now. */
export function guessAt(state: EditorView["state"], from: number): CodeGuess | null {
  return state.field(codeGuesses, false)?.find((g) => g.from === from)?.guess ?? null;
}

/** How long typing must have paused before blocks are guessed. */
const PAUSE = 1500;

/**
 * The next closed fence with no word written, in or near the view (CodeMirror's viewport runs a
 * margin past the screen), not yet guessed and not being written in.
 */
function unguessed(view: EditorView): { from: number; to: number; code: string } | null {
  const { state } = view;
  const known = state.field(codeGuesses, false) ?? [];
  let found: { from: number; to: number; code: string } | null = null;
  syntaxTree(state).iterate({
    from: view.viewport.from,
    to: view.viewport.to,
    enter: (node) => {
      if (found) return false;
      if (node.name !== "FencedCode") return undefined;
      const { from, to } = node;
      if (known.some((g) => g.from === from)) return false;
      const first = state.doc.lineAt(from);
      const last = state.doc.lineAt(to);
      if (writtenLanguage(first.text) !== "" || last.number <= first.number + 1) return false;
      // Closed, as the parser reads it: a fence mark of its own on its last line, not only the
      // opening one (a fence being typed runs to the note's end).
      const marks = node.node.getChildren("CodeMark");
      const close = marks.length > 1 ? marks[marks.length - 1] : undefined;
      if (!close || state.doc.lineAt(close.from).number !== last.number) return false;
      // Not while any line of it is being written in.
      if (
        state.field(writing, false) === true &&
        state.selection.ranges.some((r) => r.from <= to && r.to >= from)
      )
        return false;
      // In a quote, its lines' quote marks are the quote's, not the code's: as many as its fence has.
      const depth = (/^(?:[ \t]*>[ \t]?)*/.exec(first.text)?.[0].match(/>/g) ?? []).length;
      let code = state.sliceDoc(state.doc.line(first.number + 1).from, last.from - 1);
      if (depth) code = code.replace(new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${depth}}`, "gm"), "");
      found = { from, to, code };
      return false;
    },
  });
  return found;
}

const idle = (run: () => void): (() => void) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 1000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
};

class Scheduler implements PluginValue {
  timer: ReturnType<typeof setTimeout> | null = null;
  cancel: (() => void) | null = null;

  constructor(readonly view: EditorView) {
    this.later();
  }

  update(u: ViewUpdate) {
    if (
      u.docChanged ||
      u.viewportChanged ||
      u.selectionSet ||
      // Done writing (Escape, a click outside): the block written in may be guessed now.
      u.focusChanged ||
      u.transactions.some((t) => t.reconfigured || focusChanged(t))
    )
      this.later();
  }

  /** Typing goes on: start the pause again, and stop any guessing on its way. */
  later() {
    if (this.timer) clearTimeout(this.timer);
    this.cancel?.();
    this.cancel = null;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.next();
    }, PAUSE);
  }

  /** One block, in idle time; then the next. */
  next() {
    // One chain at a time: one on its way is stopped before another starts.
    this.cancel?.();
    this.cancel = idle(() => {
      this.cancel = null;
      const { view } = this;
      if (!view.dom.isConnected) return;
      // Never while an input method composes: asked again once it has ended.
      if (view.composing || view.compositionStarted) return this.later();
      // Not while a block's language list is open: a guess redraws the label and would close it.
      if (document.activeElement?.closest(".cm-lp-code-lang")) return this.later();
      const block = unguessed(view);
      if (!block) return;
      const guess = guessCode(block.code);
      view.dispatch({
        effects: setGuess.of({ from: block.from, to: block.to, guess }),
        annotations: Transaction.addToHistory.of(false),
      });
      // A redraw that started the pause again (the view moved) leaves the next block to it.
      if (!this.timer) this.next();
    });
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    this.cancel?.();
  }
}

/** The guesses and their scheduler, with the code label (the `code-and-pictures` piece). */
export const codeGuessing = [codeGuesses, ViewPlugin.fromClass(Scheduler)];
