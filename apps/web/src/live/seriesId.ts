// A repeating task's series id and scheduled date stay hidden in the editor, kept in the file (5 November 2026; docs/reminders-review-plan.md, Part C). At rest the suffix is the repeat chip;
// while writing, the rule's words show and `livePreview.ts` hides " · k3f9q2 · 2026-12-13" after
// them. This keeps every key on the shown side of it, so it is never typed into, split, moved to
// another line or lost by a key:
// - every cursor rests before it, keeping its column for Up and Down; Right from there goes on;
// - text typed or pasted at it, or over a selection ending at it, goes before it;
// - Enter there leaves it on its own line and starts the next one after it;
// - Backspace from where the line visibly ends takes the rule's last letter; Delete there joins the
//   next line before it;
// - a deletion that takes the rule's 🔁 takes it too, so it is never left showing;
// - deleting the whole repeat, the line, or a selection past the line's end, takes it.

import {
  type ChangeSpec,
  EditorSelection,
  EditorState,
  findClusterBreak,
  Prec,
  type SelectionRange,
  Transaction,
} from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { identityOf } from "../../../../packages/core/src/tasks/repeat-line.ts";
import { writing } from "./focus.ts";
import { repeatingOn } from "./repeatTick.ts";

interface Hidden {
  from: number;
  to: number;
  /** Where the suffix's 🔁 is. */
  rule: number;
  lineFrom: number;
  lineEnd: number;
}

/** The hidden part of the line at `pos`, in document positions; null where there is none. */
export function hiddenIdentityAt(state: EditorState, pos: number): Hidden | null {
  // At rest the whole suffix is the repeat chip: nothing is hidden apart from it.
  if (!state.facet(repeatingOn) || state.field(writing, false) !== true) return null;
  const line = state.doc.lineAt(pos);
  const id = identityOf(line.text);
  if (!id) return null;
  return {
    from: line.from + id.from,
    to: line.from + id.to,
    rule: line.from + id.rule,
    lineFrom: line.from,
    lineEnd: line.to,
  };
}

interface Change {
  from: number;
  to: number;
  insert: string;
}

/**
 * Where the cursor of a moved change goes: a place before the change, mapped to before what is
 * inserted there, and how many characters after it.
 */
type Kept = { changes: Change[]; cursor?: { at: number; plus: number } };

/**
 * One change as it may be made beside a hidden part, in positions before the transaction; null
 * when it is left as it is.
 */
function guarded(state: EditorState, tr: Transaction, c: Change): Kept | null {
  const id = hiddenIdentityAt(state, c.from);
  if (!id) return null;
  // The whole repeat, or beyond its line: taken as asked.
  if (c.from <= id.rule && c.to >= id.to) return null;
  if (c.to > id.lineEnd && c.from <= id.from) return null;
  // Takes the 🔁 but stops short of the hidden part: takes that too.
  if (c.from <= id.rule && c.to > id.rule && c.to <= id.from)
    return { changes: [{ from: c.from, to: id.to, insert: c.insert }] };
  // Nothing of it reached: as it is.
  if (c.to < id.from || c.from > id.to) return null;
  if (c.to === id.from && c.from < id.from) return null;
  if (c.from === id.from && c.to === id.from && !c.insert.includes("\n")) return null;
  // Exactly the hidden part, as the one atom a key takes.
  if (c.from === id.from && c.to === id.to && c.insert === "") {
    if (tr.isUserEvent("delete.forward")) {
      if (id.to < id.lineEnd) {
        // A block anchor or a bracket after it: the next shown character goes.
        const end = findClusterBreak(state.sliceDoc(id.to, id.lineEnd), 0, true);
        return {
          changes: [{ from: id.to, to: id.to + end, insert: "" }],
          cursor: { at: id.from, plus: 0 },
        };
      }
      if (id.lineEnd >= state.doc.length) return { changes: [], cursor: { at: id.from, plus: 0 } };
      const next = state.doc.lineAt(id.lineEnd + 1);
      // A repeating line below keeps its own id at its end: nothing is joined into this one.
      if (identityOf(next.text)) return { changes: [], cursor: { at: id.from, plus: 0 } };
      return {
        changes: [
          { from: id.from, to: id.from, insert: next.text },
          { from: id.to, to: next.to, insert: "" },
        ],
        cursor: { at: id.from, plus: 0 },
      };
    }
    // Backspace: the rule's last character, a whole emoji or accented letter at once.
    if (id.from <= id.rule) return { changes: [], cursor: { at: id.from, plus: 0 } };
    const text = state.sliceDoc(id.lineFrom, id.from);
    const back = findClusterBreak(text, text.length, false);
    const at = id.lineFrom + back;
    return { changes: [{ from: at, to: id.from, insert: "" }], cursor: { at, plus: 0 } };
  }
  // A line break at it or inside it: the hidden part stays on its own line.
  if (c.insert.includes("\n") && c.from >= id.from && c.from <= id.to && c.to <= id.to)
    return {
      changes: [{ from: id.to, to: id.to, insert: c.insert }],
      cursor: { at: id.to, plus: c.insert.length },
    };
  // From the rule's words into it or past it: the words go, the hidden part stays.
  const parts: Change[] = [];
  if (c.from < id.from) parts.push({ from: c.from, to: id.from, insert: c.insert });
  else parts.push({ from: id.from, to: id.from, insert: c.insert });
  if (c.to > id.to) parts.push({ from: id.to, to: c.to, insert: "" });
  const start = Math.min(c.from, id.from);
  return { changes: parts, cursor: { at: start, plus: c.insert.length } };
}

/** Keys, typing and pasting on a repeating line, kept on the shown side of the hidden part. */
const keepIdentity = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  // An input method's own composing is never moved under it: every cursor already rests before
  // the hidden part, so what it writes lands there.
  if (tr.isUserEvent("input.type.compose")) return tr;
  if (!(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
  const start = tr.startState;
  if (!start.facet(repeatingOn) || start.field(writing, false) !== true) return tr;
  const changes: Change[] = [];
  tr.changes.iterChanges((from, to, _f, _t, inserted) =>
    changes.push({ from, to, insert: inserted.toString() }),
  );
  const main = start.selection.main;
  let moved = false;
  let atCursor = false;
  const out: Change[] = [];
  const cursors: { at: number; plus: number }[] = [];
  for (const c of changes) {
    const kept = guarded(start, tr, c);
    if (!kept) {
      out.push(c);
      continue;
    }
    moved = true;
    if (start.selection.ranges.length === 1 && c.from <= main.from && main.to <= c.to)
      atCursor = true;
    out.push(...kept.changes);
    if (kept.cursor !== undefined) cursors.push(kept.cursor);
  }
  if (!moved) return tr;
  const set = start.changes(out as ChangeSpec[]);
  // A single cursor goes where its moved change says, other changes made with it or not (Enter in an
  // item counts the numbers under it on); several follow their changes.
  const one = cursors[0];
  const selection =
    (changes.length === 1 || atCursor) && cursors.length === 1 && one
      ? EditorSelection.cursor(set.mapPos(one.at, -1) + one.plus)
      : start.selection.map(set, 1);
  return {
    changes: set,
    selection,
    userEvent: tr.annotation(Transaction.userEvent) ?? "input",
    scrollIntoView: true,
  };
});

/** A cursor inside or after the hidden part, put before it, keeping its column for Up and Down. */
function rested(state: EditorState, r: SelectionRange): SelectionRange {
  if (!r.empty) return r;
  const id = hiddenIdentityAt(state, r.head);
  if (!id || r.head <= id.from || r.head > id.to) return r;
  return EditorSelection.cursor(id.from, -1, r.bidiLevel ?? undefined, r.goalColumn);
}

/** Every cursor rests before the hidden part: a click past the line's end, End, or an arrow. */
const restBefore = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr;
  if (tr.isUserEvent("input.type.compose")) return tr;
  const state = tr.state;
  if (!state.facet(repeatingOn) || state.field(writing, false) !== true) return tr;
  const sel = state.selection;
  const ranges = sel.ranges.map((r) => rested(state, r));
  if (ranges.every((r, i) => r === sel.ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }];
});

/** Right from where a repeating line visibly ends steps over the hidden part, as at any end. */
const rightOver = Prec.high(
  keymap.of([
    {
      key: "ArrowRight",
      run(view) {
        const { state } = view;
        const sel = state.selection;
        if (!sel.ranges.every((r) => r.empty)) return false;
        let any = false;
        const ranges = sel.ranges.map((r) => {
          const id = hiddenIdentityAt(state, r.head);
          if (!id || r.head !== id.from) return r;
          const to = id.to < id.lineEnd ? id.to + 1 : id.lineEnd + 1;
          if (to > state.doc.length) return r;
          any = true;
          return EditorSelection.cursor(to);
        });
        if (!any) return false;
        view.dispatch({
          selection: EditorSelection.create(ranges, sel.mainIndex),
          scrollIntoView: true,
          userEvent: "select",
        });
        return true;
      },
    },
  ]),
);

export const seriesIdHidden = [keepIdentity, restBefore, rightOver];
