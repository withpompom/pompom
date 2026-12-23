// Many changes in one step (Replace all: a thousand) mapped against many places (the render's
// blocks, the find bar's matches): CodeMirror walks every change for each place asked about, which
// is a thousand times a thousand. This finds the place's changes by halving instead, giving exactly
// what CodeMirror's own `mapPos`, `touchesRange` and `iterChanges` give (changeIndex.test.ts checks
// them against each other). A step of few changes, as typing makes, is left to CodeMirror.
import { type ChangeSet, MapMode, type Text } from "@codemirror/state";

/** Below this many changes CodeMirror's own walk is as quick. */
const MANY = 32;

export interface ChangeIndex {
  /** How many changes the step makes, each counted as CodeMirror keeps it. */
  count: number;
  /** As `ChangeDesc.mapPos`. */
  mapPos(pos: number, assoc?: number, mode?: MapMode): number | null;
  /** As `ChangeDesc.touchesRange`. */
  touchesRange(from: number, to?: number): boolean | "cover";
  /**
   * The changes `iterChanges` gives (adjacent ones joined) that are not wholly before `from` or
   * after `to`: those with `toA >= from` and `fromA <= to`, in order.
   */
  near(
    from: number,
    to: number,
    f: (fromA: number, toA: number, fromB: number, toB: number, inserted: Text) => void,
  ): void;
}

const cache = new WeakMap<ChangeSet, ChangeIndex>();

/** The index of a step's changes, made once for each step and shared. */
export function changeIndex(changes: ChangeSet): ChangeIndex {
  let got = cache.get(changes);
  if (!got) {
    got = make(changes);
    cache.set(changes, got);
  }
  return got;
}

function make(changes: ChangeSet): ChangeIndex {
  let count = 0;
  changes.iterChangedRanges(() => {
    count++;
  }, true);
  if (count < MANY)
    return {
      count,
      mapPos: (pos, assoc = -1, mode = MapMode.Simple) => changes.mapPos(pos, assoc, mode),
      touchesRange: (from, to = from) => changes.touchesRange(from, to),
      near(from, to, f) {
        changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
          if (fromA > to || toA < from) return;
          f(fromA, toA, fromB, toB, inserted);
        });
      },
    };
  // The sections as CodeMirror keeps them: unchanged stretches (ins -1) and changes, in order.
  const posA: number[] = [];
  const len: number[] = [];
  const posB: number[] = [];
  const ins: number[] = [];
  let a = 0;
  let b = 0;
  const push = (pa: number, l: number, pb: number, i: number) => {
    posA.push(pa);
    len.push(l);
    posB.push(pb);
    ins.push(i);
  };
  changes.iterChanges((fromA, toA, fromB, toB) => {
    if (fromA > a) push(a, fromA - a, b, -1);
    push(fromA, toA - fromA, fromB, toB - fromB);
    a = toA;
    b = toB;
  }, true);
  if (changes.length > a) push(a, changes.length - a, b, -1);
  const n = posA.length;
  /** The first section ending at or after `pos`. */
  const firstEnding = (pos: number) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((posA[mid] as number) + (len[mid] as number) < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // The joined changes, as `iterChanges` gives them by default.
  const joined: { fromA: number; toA: number; fromB: number; toB: number; inserted: Text }[] = [];
  changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    joined.push({ fromA, toA, fromB, toB, inserted });
  });
  return {
    count,
    mapPos(pos, assoc = -1, mode = MapMode.Simple) {
      // Every section before the first one ending at or after `pos` only moves `posB` on, so the
      // walk starts there, as CodeMirror's (state/src/change.ts, `mapPos`).
      for (let i = firstEnding(pos); i < n; i++) {
        const pA = posA[i] as number;
        const l = len[i] as number;
        const pB = posB[i] as number;
        const k = ins[i] as number;
        const endA = pA + l;
        if (k < 0) {
          if (endA > pos) return pB + (pos - pA);
        } else {
          if (
            mode !== MapMode.Simple &&
            endA >= pos &&
            ((mode === MapMode.TrackDel && pA < pos && endA > pos) ||
              (mode === MapMode.TrackBefore && pA < pos) ||
              (mode === MapMode.TrackAfter && endA > pos))
          )
            return null;
          if (endA > pos || (endA === pos && assoc < 0 && !l))
            return pos === pA || assoc < 0 ? pB : pB + k;
        }
      }
      if (pos > changes.length)
        throw new RangeError(
          `Position ${pos} is out of range for changeset of length ${changes.length}`,
        );
      return changes.newLength;
    },
    touchesRange(from, to = from) {
      for (let i = firstEnding(from); i < n && (posA[i] as number) <= to; i++) {
        if ((ins[i] as number) < 0) continue;
        const pA = posA[i] as number;
        const end = pA + (len[i] as number);
        return pA < from && end > to ? "cover" : true;
      }
      return false;
    },
    near(from, to, f) {
      let lo = 0;
      let hi = joined.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((joined[mid]?.toA as number) < from) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < joined.length; i++) {
        const c = joined[i] as (typeof joined)[number];
        if (c.fromA > to) break;
        f(c.fromA, c.toA, c.fromB, c.toB, c.inserted);
      }
    },
  };
}
