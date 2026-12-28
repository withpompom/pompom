// A note that ends right at its properties, with no line break after their closing `---`. There is no
// line under them to write on, and a letter put straight after the dashes would break them. So the
// closing line itself is drawn as the empty line (livePreview.ts hides its dashes, not its place),
// and the first thing written there takes a line break before it, in the same step. Until then the
// file stays as it is.

import { isolateHistory, undo } from "@codemirror/commands";
import { Annotation, EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { control } from "./focus.ts";
import { propertiesEnd, propertiesShown } from "./rhythm.ts";

/** The properties' closing line when nothing follows it, not even a line break, and they are hidden. */
export function closingLine(state: EditorState): { from: number; to: number } | null {
  // The last line first: this is asked at each key, of notes of any length.
  const { doc } = state;
  const last = doc.line(doc.lines);
  if (!/(?:^|\r)---[ \t]*$/.test(last.text) || propertiesShown(state)) return null;
  return propertiesEnd(state) === doc.length ? { from: last.from, to: last.to } : null;
}

/** The line break made ahead of an input method's word: already what `onNewLine` would add. */
const madeAhead = Annotation.define<boolean>();

/** What someone writes, or Pompom puts in for them: never a change taken in from the file. */
const written = (tr: Transaction) =>
  ((tr.isUserEvent("input") && !tr.isUserEvent("input.putback")) ||
    tr.isUserEvent("move") ||
    tr.annotation(control) === true) &&
  !tr.annotation(madeAhead);

/** What is put on the closing line goes on a line of its own under it, the caret with it. */
const onNewLine = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !written(tr)) return tr;
  const start = tr.startState;
  const line = closingLine(start);
  if (!line) return tr;
  let at = -1;
  let text = "";
  let only = true;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (fromA !== toA || fromA < line.from) only = false;
    if (at < 0) at = fromA;
    text += inserted.sliceString(0, inserted.length, start.lineBreak);
  });
  if (!only) return tr;
  // A line break is one place in the document, however the file writes it.
  const under = line.to + 1;
  const length = start.toText(text).length;
  const moved = (pos: number) => under + Math.max(0, Math.min(length, pos - at));
  const sel = tr.newSelection;
  const selection = EditorSelection.create(
    sel.ranges.map((r) => EditorSelection.range(moved(r.anchor), moved(r.head))),
    sel.mainIndex,
  );
  if (at === line.to)
    return [tr, { changes: { from: at, insert: start.lineBreak }, selection, sequential: true }];
  // Put at the line's start (Cmd-Enter's task box, Tab, a whole line pasted): that is under it too.
  const userEvent = tr.annotation(Transaction.userEvent);
  return {
    changes: { from: line.to, insert: start.lineBreak + text },
    selection,
    scrollIntoView: tr.scrollIntoView,
    ...(userEvent ? { userEvent } : {}),
  };
});

/** The check on its way for a line made ahead, and how to stop asking for one. */
const checking = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();
const stopAsking = new WeakMap<EditorView, () => void>();

/**
 * The line made before an input method's word: the browser composes where its own selection is, and
 * a word moved to another line as it is composed is broken off. Joined to the word in one undo step;
 * a word cancelled, or a key that composed nothing, leaves nothing behind.
 */
function makeAhead(view: EditorView) {
  const { state } = view;
  const { main, ranges } = state.selection;
  const line = closingLine(state);
  if (!line || state.readOnly || ranges.length > 1 || !main.empty || main.head !== line.to) return;
  view.dispatch({
    changes: { from: line.to, insert: state.lineBreak },
    selection: { anchor: line.to + 1 },
    userEvent: "input.type",
    annotations: [isolateHistory.of("before"), madeAhead.of(true)],
  });
  // Refused (at rest, or the note held).
  if (view.state.doc.eq(state.doc)) return;
  const prepared = view.state.doc;
  const check = () => {
    clearTimeout(checking.get(view));
    checking.set(
      view,
      setTimeout(() => {
        if (view.composing || view.compositionStarted) return;
        stop();
        if (view.state.doc.eq(prepared)) undo(view);
      }, 0),
    );
  };
  // The focus gone before the key is up: no keyup comes here.
  const ends = ["compositionend", "keyup", "focusout"] as const;
  const stop = () => {
    for (const e of ends) view.dom.removeEventListener(e, check);
  };
  stopAsking.get(view)?.();
  stopAsking.set(view, stop);
  for (const e of ends) view.dom.addEventListener(e, check);
}

// On the input method's key, which comes first; compositionstart covers one that sends no key
// (as stayKeys.ts does after a drawn block).
const composeUnder = EditorView.domEventHandlers({
  keydown(e, view) {
    if ((e.keyCode === 229 || e.key === "Process") && !e.metaKey && !e.ctrlKey) {
      // A word cancelled and the next begun before the check: the line made for the first is for
      // the second too, or it would be taken away under it (Windows, 20 December 2026). Its own
      // keyup and end ask again.
      clearTimeout(checking.get(view));
      makeAhead(view);
    }
    return false;
  },
  compositionstart(_e, view) {
    makeAhead(view);
    return false;
  },
});

/** After `rhythm` in the editor's extensions: its guard of the properties then sees the new line. */
export const afterProperties = [onNewLine, composeUnder];
