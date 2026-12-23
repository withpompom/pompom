// The words typed in this editor, this session (docs/reminders-review-plan.md, A3): each run of
// characters that came from a key or an input method, kept as a range that follows the text through
// later changes. Only these words give a line the authority to set its own reminder ("remind me"):
// words that arrived by paste, import, an agent, a change from disk or an undo never do, even after
// the line is edited around them, and none are kept across a reload.
import {
  type EditorState,
  RangeSet,
  RangeSetBuilder,
  RangeValue,
  StateField,
  type Transaction,
} from "@codemirror/state";

class Typed extends RangeValue {
  // Typing just after a run is a new run of its own; one just before it is not taken in.
  override startSide = 1;
  override endSide = -1;
  override point = false;
  eq(other: RangeValue) {
    return other instanceof Typed;
  }
}
const typed = new Typed();

/**
 * Typed by hand: key by key, or through an input method (`input.type.compose`); never a paste, a
 * completion (its words may come from the vault) or anything Pompom or an agent changed.
 */
const byHand = (tr: Transaction) =>
  tr.docChanged && tr.isUserEvent("input.type") && !tr.isUserEvent("input.paste");

/** The set without the given ranges: a run with words put inside it is split around them. */
function without(set: RangeSet<Typed>, cut: { from: number; to: number }[]): RangeSet<Typed> {
  if (!cut.length || set.size === 0) return set;
  const out = new RangeSetBuilder<Typed>();
  for (let it = set.iter(); it.value; it.next()) {
    let parts = [{ from: it.from, to: it.to }];
    for (const c of cut)
      parts = parts.flatMap((p) =>
        c.to <= p.from || c.from >= p.to
          ? [p]
          : [
              { from: p.from, to: c.from },
              { from: c.to, to: p.to },
            ].filter((q) => q.to > q.from),
      );
    for (const p of parts) out.add(p.from, p.to, typed);
  }
  return out.finish();
}

export const typedWords = StateField.define<RangeSet<Typed>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    const add: { from: number; to: number }[] = [];
    tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
      if (toB > fromB) add.push({ from: fromB, to: toB });
    });
    // Words that did not come from the keys never count as typed, even inside a typed run: a run
    // keeps both its ends through an insertion in its middle, so they are cut out of it.
    if (!byHand(tr)) return without(next, add);
    if (!add.length) return next;
    next = next.update({ add: add.map((r) => typed.range(r.from, r.to)), sort: true });
    // Kept small: runs that touch are joined, so a long session holds few ranges.
    const joined = new RangeSetBuilder<Typed>();
    let from = -1;
    let to = -1;
    for (let it = next.iter(); it.value; it.next()) {
      if (it.from <= to) to = Math.max(to, it.to);
      else {
        if (from >= 0) joined.add(from, to, typed);
        from = it.from;
        to = it.to;
      }
    }
    if (from >= 0) joined.add(from, to, typed);
    return joined.finish();
  },
});

/** Whether every character from `from` to `to` was typed by hand in this session. */
export function typedOver(state: EditorState, from: number, to: number): boolean {
  const set = state.field(typedWords, false);
  if (!set || to <= from) return false;
  let reached = from;
  set.between(from, to, (f, t) => {
    if (f <= reached && t > reached) reached = t;
  });
  return reached >= to;
}

/** The typed runs within a line, as offsets in its text: what core checks on leaving the note. */
export function typedIn(state: EditorState, from: number, to: number): [number, number][] {
  const set = state.field(typedWords, false);
  const out: [number, number][] = [];
  set?.between(from, to, (f, t) => {
    const a = Math.max(f, from) - from;
    const b = Math.min(t, to) - from;
    if (b > a) out.push([a, b]);
  });
  return out;
}
