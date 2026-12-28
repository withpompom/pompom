// Putting back what a change deleted, each stretch in its own place, and undoing a change. It works
// on text only (no files, no git): the note before a change, just after it, and as it is now.
//
// The diff in diff.ts is built to show changes. This module is built to prove where text goes: an
// alignment pairs the blocks of two versions and marks each pairing sure or unsure, and a stretch
// is placed exactly only when its neighbours are sure and still meet, or its seam is found once.
// Anything less is placed with less certainty, said so, and never written without a look.

import { propertiesAt, wordsFrom } from "../markdown/properties-at.ts";
import { type BlockKind, commonPairs, intern, noteBlocks, wordTokens } from "./diff.ts";

// ---------------------------------------------------------------------------------------------
// Blocks with their places in the text

/** A block of a version, by its offsets in that version's text (UTF-16 code units). */
export interface Located {
  kind: BlockKind;
  /** The block's own range, its leading blank lines included, as diff.ts tiles the body. */
  start: number;
  end: number;
  /** Where its words start, after the blank lines it owns, and end, after its last line break. */
  contentStart: number;
  contentEnd: number;
  /** Its words exactly as written, without blank lines around them or the last line break. */
  core: string;
}

/** Where each line starts: after `\n`, `\r\n` and a lone `\r`, as the parser counts them. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  const pattern = /\r\n|\r|\n/g;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) starts.push(m.index + m[0].length);
  return starts;
}

/** The offsets of whole lines `from` to `to` (from 1, inclusive), line endings included. */
export function lineRange(text: string, from: number, to: number): { from: number; to: number } {
  const starts = lineStarts(text);
  const at = (n: number) => (n - 1 < starts.length ? (starts[n - 1] as number) : text.length);
  return { from: at(from), to: at(to + 1) };
}

const BLANK_LINES = /^(?:[ \t]*(?:\r\n|\r|\n))*/;

/** Where the body starts: just after the properties, or at the top. */
export const bodyStart = wordsFrom;

/** The last few versions read, as one put-back reads the same versions several times. */
const located = new Map<string, Located[]>();

/** The blocks of a version that hold any words, with their offsets. */
export function locate(text: string): Located[] {
  const known = located.get(text);
  if (known) return known;
  const blocks = locateFresh(text);
  located.set(text, blocks);
  if (located.size > 8) located.delete(located.keys().next().value as string);
  return blocks;
}

function locateFresh(text: string): Located[] {
  const starts = lineStarts(text);
  const lineAt = (n: number) => (n - 1 < starts.length ? (starts[n - 1] as number) : text.length);
  const out: Located[] = [];
  for (const b of noteBlocks(text)) {
    const start = lineAt(b.lines.from);
    const end = lineAt(b.lines.to + 1);
    const own = text.slice(start, end);
    const lead = BLANK_LINES.exec(own)?.[0].length ?? 0;
    // The last character that is not a space or a line break, and the end of its line.
    let last = own.length - 1;
    while (last >= lead && /\s/.test(own[last] as string)) last--;
    if (last < lead) continue; // blank lines only
    const brk = /\r\n|\r|\n/.exec(own.slice(last + 1));
    const lineEnd = brk ? last + 1 + brk.index : own.length;
    const contentEnd = brk ? lineEnd + brk[0].length : own.length;
    out.push({
      kind: b.kind,
      start,
      end,
      contentStart: start + lead,
      contentEnd: start + contentEnd,
      core: own.slice(lead, lineEnd),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Alignment: every block of one version paired with a block of another, sure or unsure

/** Where a block of one version is in another: surely at one block, present but unsure, or not. */
export type Found = { state: "sure"; to: number } | { state: "unsure" } | { state: "missing" };

interface Bag {
  words: Map<string, number>;
  total: number;
}

function bagOf(text: string): Bag {
  const words = new Map<string, number>();
  let total = 0;
  for (const t of wordTokens(text))
    if (!/^\s+$/.test(t)) {
      words.set(t, (words.get(t) ?? 0) + 1);
      total++;
    }
  return { words, total };
}

/** The share of words two texts have in common, from 0 to 1 (characters, for Chinese). */
function dice(a: Bag, b: Bag): number {
  if (a.total + b.total === 0) return 1;
  const [small, large] = a.words.size <= b.words.size ? [a.words, b.words] : [b.words, a.words];
  let common = 0;
  for (const [t, n] of small) common += Math.min(n, large.get(t) ?? 0);
  return (2 * common) / (a.total + b.total);
}

/** An edit's best match must reach this, and lead the next best by the margin, to be sure. */
const LIKE = 0.5;
const MARGIN = 0.15;
/** Below this, two blocks are not taken for one at all. */
const FAINT = 0.4;
/** At most this many candidates are scored for each block, the nearest to where it would be. */
const CANDIDATES = 48;

const countsOf = (blocks: Located[]) => {
  const m = new Map<string, number>();
  for (const b of blocks) m.set(b.core, (m.get(b.core) ?? 0) + 1);
  return m;
};

/** Pairings by the same words only: sure when the words are found once in each version. */
export function alignExact(x: Located[], y: Located[]): Found[] {
  const cx = countsOf(x);
  const cy = countsOf(y);
  const where = new Map<string, number>();
  y.forEach((b, j) => {
    where.set(b.core, j);
  });
  return x.map((b) => {
    const n = cy.get(b.core) ?? 0;
    if (n === 0) return { state: "missing" };
    if (n === 1 && cx.get(b.core) === 1) return { state: "sure", to: where.get(b.core) as number };
    return { state: "unsure" };
  });
}

/** Indexes of a longest run of pairs whose targets rise, so windows between them are in order. */
function rising(pairs: Array<[number, number]>): Array<[number, number]> {
  const tails: number[] = [];
  const back: number[] = [];
  const at: number[] = [];
  pairs.forEach(([, j], k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((pairs[tails[mid] as number] as [number, number])[1] < j) lo = mid + 1;
      else hi = mid;
    }
    back[k] = lo > 0 ? (tails[lo - 1] as number) : -1;
    tails[lo] = k;
    at[k] = lo;
  });
  const out: Array<[number, number]> = [];
  for (
    let k = tails.length ? (tails[tails.length - 1] as number) : -1;
    k >= 0;
    k = back[k] as number
  )
    out.push(pairs[k] as [number, number]);
  return out.reverse();
}

/**
 * Pair every block of `x` with one of `y`. Sure: the same words, found once in each; or an edited
 * block whose best match is clearly ahead of the next best, both ways. Unsure: repeated words, or
 * two near matches. Missing: nothing like it.
 */
export function align(x: Located[], y: Located[]): Found[] {
  const out = alignExact(x, y);
  const cx = countsOf(x);
  const taken = new Set<number>();
  y.forEach((b, j) => {
    if (cx.has(b.core)) taken.add(j);
  });
  const anchors = rising(
    out.flatMap((f, i): Array<[number, number]> => (f.state === "sure" ? [[i, f.to]] : [])),
  );
  const open = out.flatMap((f, i) => (f.state === "missing" ? [i] : []));
  if (open.length === 0) return out;
  const bagsX = new Map<number, Bag>();
  const bagsY = new Map<number, Bag>();
  const bx = (i: number) => {
    let b = bagsX.get(i);
    if (!b) {
      b = bagOf((x[i] as Located).core);
      bagsX.set(i, b);
    }
    return b;
  };
  const by = (j: number) => {
    let b = bagsY.get(j);
    if (!b) {
      b = bagOf((y[j] as Located).core);
      bagsY.set(j, b);
    }
    return b;
  };
  const scores: Array<{ i: number; j: number; s: number }> = [];
  let a = 0;
  for (const i of open) {
    while (a < anchors.length && (anchors[a] as [number, number])[0] < i) a++;
    const lowI = a > 0 ? (anchors[a - 1] as [number, number])[0] : -1;
    const lowJ = a > 0 ? (anchors[a - 1] as [number, number])[1] : -1;
    const highI = a < anchors.length ? (anchors[a] as [number, number])[0] : x.length;
    const highJ = a < anchors.length ? (anchors[a] as [number, number])[1] : y.length;
    // Where it would be, between the anchors, and the nearest candidates to that.
    const guess = lowJ + ((i - lowI) * (highJ - lowJ)) / Math.max(1, highI - lowI);
    const cands: number[] = [];
    for (let j = lowJ + 1; j < highJ; j++) if (!taken.has(j)) cands.push(j);
    cands.sort((p, q) => Math.abs(p - guess) - Math.abs(q - guess));
    for (const j of cands.slice(0, CANDIDATES)) {
      const s = dice(bx(i), by(j));
      if (s >= FAINT) scores.push({ i, j, s });
    }
  }
  const bestOf = (key: "i" | "j") => {
    const m = new Map<number, { s: number; other: number; second: number }>();
    for (const sc of scores) {
      const k = sc[key];
      const other = key === "i" ? sc.j : sc.i;
      const cur = m.get(k);
      if (!cur) m.set(k, { s: sc.s, other, second: 0 });
      else if (sc.s > cur.s) m.set(k, { s: sc.s, other, second: cur.s });
      else if (sc.s > cur.second) cur.second = sc.s;
    }
    return m;
  };
  const forX = bestOf("i");
  const forY = bestOf("j");
  for (const [i, b] of forX) {
    const back = forY.get(b.other);
    const sure =
      b.s >= LIKE &&
      back?.other === i &&
      b.s - b.second >= MARGIN &&
      (back?.s ?? 0) - (back?.second ?? 0) >= MARGIN;
    out[i] = sure ? { state: "sure", to: b.other } : { state: "unsure" };
  }
  return out;
}

/**
 * Where each block of `before` is in `now`: directly, by the same words found once in each, or
 * through the change, paired sure from before to after and from after to now. The direct route
 * finds blocks unchanged since, including stretches put back earlier; the route through the change
 * finds a neighbour edited in the same burst.
 */
export function finder(
  before: Located[],
  after: Located[],
  now: Located[],
  sameAfterAndNow: boolean,
): Found[] {
  const direct = alignExact(before, now);
  const ba = align(before, after);
  const an = sameAfterAndNow ? null : align(after, now);
  return before.map((_, i): Found => {
    const d = direct[i] as Found;
    const first = ba[i] as Found;
    const t: Found =
      first.state === "sure"
        ? an
          ? (an[first.to] as Found)
          : { state: "sure", to: first.to }
        : first;
    if (d.state === "sure") return t.state === "sure" && t.to !== d.to ? { state: "unsure" } : d;
    if (t.state === "sure") return t;
    if (d.state === "unsure" || t.state === "unsure") return { state: "unsure" };
    return { state: "missing" };
  });
}

// ---------------------------------------------------------------------------------------------
// What a change removed and added, as stretches of text

/** Text the change removed: `from` to `to` in the version before it. */
export interface Removal {
  from: number;
  to: number;
  /** Where the cut is in the version after, when known. */
  at?: number;
  /** Something was typed in its place: a rewrite, which putting back deletions leaves alone. */
  replaced?: boolean;
  /** For a rewrite: the words typed in its place, in the version after. */
  pair?: { from: number; to: number };
}
/** Text the change added: `from` to `to` in the version after it. */
export interface Addition {
  from: number;
  to: number;
}

export interface Changes {
  removed: Removal[];
  added: Addition[];
  /** Too much changed to compare closely: nothing can be placed surely. */
  rough: boolean;
}

interface Op {
  op: "eq" | "del" | "ins";
  /** Range in the before text (empty for an addition). */
  b: [number, number];
  /** Range in the after text (empty for a removal). */
  a: [number, number];
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The stretch of a hunk compared word by word, with tiny equal runs between edits folded in. */
function refine(B: string, A: string, ops: Op[], rs: number, re: number, xs: number, xe: number) {
  const [rs0, re0, xs0, xe0] = [rs, re, xs, xe];
  // The same start and the same end, never splitting a character in two.
  while (rs < re && xs < xe && B.charCodeAt(rs) === A.charCodeAt(xs)) {
    rs++;
    xs++;
  }
  while (re > rs && xe > xs && B.charCodeAt(re - 1) === A.charCodeAt(xe - 1)) {
    re--;
    xe--;
  }
  while (rs > 0 && isLow(B.charCodeAt(rs)) && isHigh(B.charCodeAt(rs - 1))) {
    rs--;
    xs--;
  }
  while (re < B.length && isLow(B.charCodeAt(re)) && re > rs && isHigh(B.charCodeAt(re - 1))) {
    re++;
    xe++;
  }
  if (rs > rs0) ops.push({ op: "eq", b: [rs0, rs], a: [xs0, xs] });
  middle(B, A, ops, rs, re, xs, xe);
  if (re0 > re) ops.push({ op: "eq", b: [re, re0], a: [xe, xe0] });
}

function middle(B: string, A: string, ops: Op[], rs: number, re: number, xs: number, xe: number) {
  if (rs === re && xs === xe) return;
  if (xs === xe || rs === re) {
    ops.push({ op: xs === xe ? "del" : "ins", b: [rs, re], a: [xs, xe] });
    return;
  }
  const tb = wordTokens(B.slice(rs, re));
  const ta = wordTokens(A.slice(xs, xe));
  const [ib, ia] = intern([tb, ta]) as [number[], number[]];
  const { pairs, incomplete } = commonPairs(ib, ia);
  if (incomplete) {
    ops.push({ op: "del", b: [rs, re], a: [xs, xs] }, { op: "ins", b: [rs, rs], a: [xs, xe] });
    return;
  }
  const offB = [rs];
  for (const t of tb) offB.push((offB[offB.length - 1] as number) + t.length);
  const offA = [xs];
  for (const t of ta) offA.push((offA[offA.length - 1] as number) + t.length);
  const local: Op[] = [];
  let i = 0;
  let j = 0;
  const gap = (ti: number, tj: number) => {
    if (i < ti)
      local.push({
        op: "del",
        b: [offB[i] as number, offB[ti] as number],
        a: [offA[j] as number, offA[j] as number],
      });
    if (j < tj)
      local.push({
        op: "ins",
        b: [offB[ti] as number, offB[ti] as number],
        a: [offA[j] as number, offA[tj] as number],
      });
  };
  for (const [pi, pj] of pairs) {
    gap(pi, pj);
    local.push({
      op: "eq",
      b: [offB[pi] as number, offB[pi + 1] as number],
      a: [offA[pj] as number, offA[pj + 1] as number],
    });
    i = pi + 1;
    j = pj + 1;
  }
  gap(tb.length, ta.length);
  // A word rewritten is often a cut inside it, or across words: what the two have the same at the
  // start and at the end is kept text, so the cut is found to the character.
  const cleaned = clean(local);
  for (let k = 0; k < cleaned.length; k++) {
    const o = cleaned[k] as Op;
    const next = cleaned[k + 1];
    if (o.op === "del" && next?.op === "ins") {
      let [bs, be] = o.b;
      let [as, ae] = next.a;
      const [bs0, be0, as0, ae0] = [bs, be, as, ae];
      while (bs < be && as < ae && B.charCodeAt(bs) === A.charCodeAt(as)) {
        bs++;
        as++;
      }
      while (be > bs && ae > as && B.charCodeAt(be - 1) === A.charCodeAt(ae - 1)) {
        be--;
        ae--;
      }
      while (bs > bs0 && isLow(B.charCodeAt(bs))) {
        bs--;
        as--;
      }
      while (be < be0 && isLow(B.charCodeAt(be))) {
        be++;
        ae++;
      }
      if (bs > bs0) ops.push({ op: "eq", b: [bs0, bs], a: [as0, as] });
      if (be > bs) ops.push({ op: "del", b: [bs, be], a: [as, as] });
      if (ae > as) ops.push({ op: "ins", b: [bs, bs], a: [as, ae] });
      if (be0 > be) ops.push({ op: "eq", b: [be, be0], a: [ae, ae0] });
      k++;
    } else ops.push(o);
  }
}

/**
 * Fold equal runs no longer than the edits on both sides of them into those edits, where text was
 * added: scattered words two rewrites have in common are not kept text. Between removals only,
 * nothing is folded, so a deletion is never taken for a rewrite.
 */
function clean(ops: Op[]): Op[] {
  let work = merge(ops);
  for (let changed = true; changed; ) {
    changed = false;
    for (let k = 0; k < work.length; k++) {
      const op = work[k] as Op;
      if (op.op !== "eq") continue;
      const size = (o: Op | undefined) => (o ? Math.max(o.b[1] - o.b[0], o.a[1] - o.a[0]) : 0);
      // The edits either side, up to the next equal run.
      let left = 0;
      let added = false;
      for (let p = k - 1; p >= 0 && (work[p] as Op).op !== "eq"; p--) {
        left = Math.max(left, size(work[p]));
        if ((work[p] as Op).op === "ins") added = true;
      }
      let right = 0;
      for (let p = k + 1; p < work.length && (work[p] as Op).op !== "eq"; p++) {
        right = Math.max(right, size(work[p]));
        if ((work[p] as Op).op === "ins") added = true;
      }
      const len = op.b[1] - op.b[0];
      if (added && left > 0 && right > 0 && len <= left && len <= right) {
        work.splice(
          k,
          1,
          { op: "del", b: op.b, a: [op.a[0], op.a[0]] },
          { op: "ins", b: [op.b[1], op.b[1]], a: op.a },
        );
        work = merge(work);
        changed = true;
        break;
      }
    }
  }
  return work;
}

/** Between equal runs: one removal, then one addition. */
function merge(ops: Op[]): Op[] {
  const out: Op[] = [];
  let del: Op | undefined;
  let ins: Op | undefined;
  const flush = () => {
    if (del) out.push(del);
    if (del && ins) ins.b = [del.b[0], del.b[0]];
    if (ins) out.push(ins);
    del = undefined;
    ins = undefined;
  };
  for (const o of ops) {
    if (o.op === "del") del = del ? { ...del, b: [del.b[0], o.b[1]] } : { ...o };
    else if (o.op === "ins") ins = ins ? { ...ins, a: [ins.a[0], o.a[1]] } : { ...o };
    else {
      flush();
      const last = out[out.length - 1];
      if (last?.op === "eq") last.b = [last.b[0], o.b[1]];
      else out.push({ ...o, b: [...o.b], a: [...o.a] });
      if (last?.op === "eq") last.a = [last.a[0], o.a[1]];
    }
  }
  flush();
  return out;
}

/**
 * What a change removed and added. Line by line first, then word by word inside what differs, and
 * to the character at the ends of a rewritten word. A change that only removed text is also read
 * by matching the after text into the before from either end, a character at a time and a run at a
 * time; the reading with fewest stretches, then fewest additions, then fewest rewrites, is taken, as
 * the likeliest account of what was deleted together. A tie goes to removals only: a change that
 * only deleted is never read as text added, which putting back would leave beside its old copy.
 */
export function changesOf(B: string, A: string): Changes {
  const candidates = [byLines(B, A)];
  if (A.length < B.length) {
    for (const left of [true, false]) {
      const ops = bySubsequence(B, A, left);
      if (ops) candidates.push({ ops, incomplete: false });
    }
    const runs = byRuns(B, A);
    if (runs) candidates.push({ ops: runs, incomplete: false });
  }
  let best: Changes | undefined;
  let bestKey: number[] = [];
  const better = (x: number[], y: number[]) => {
    for (let k = 0; k < x.length; k++)
      if (x[k] !== y[k]) return (x[k] as number) < (y[k] as number);
    return false;
  };
  for (const c of candidates) {
    const ch = fromOps(B, c.ops, c.incomplete);
    const key = [
      ch.removed.length + ch.added.length,
      ch.added.length,
      ch.removed.filter((r) => r.replaced).length,
    ];
    if (!best || better(key, bestKey)) {
      best = ch;
      bestKey = key;
    }
  }
  return best as Changes;
}

/**
 * The same, but where words added right under properties were read as part of the properties' own
 * change, the two are compared apart: undoing the whole change left those words in the note. Only
 * then, and only between two closed blocks: a line that opens or closes one moves the same words
 * from one side to the other.
 */
function changesApart(B: string, A: string): Changes {
  const whole = changesOf(B, A);
  if (propertiesAt(B).kind !== "block" || propertiesAt(A).kind !== "block") return whole;
  const bb = bodyStart(B);
  const ab = bodyStart(A);
  const over = (x: Addition) => x.from < ab && x.to > ab;
  if (!whole.added.some(over) && !whole.removed.some((r) => r.pair && over(r.pair))) return whole;
  const top = changesOf(B.slice(0, bb), A.slice(0, ab));
  const body = changesOf(B.slice(bb), A.slice(ab));
  const inA = (x: Addition): Addition => ({ from: x.from + ab, to: x.to + ab });
  return {
    removed: [
      ...top.removed,
      ...body.removed.map((r) => ({
        ...r,
        from: r.from + bb,
        to: r.to + bb,
        ...(r.at === undefined ? {} : { at: r.at + ab }),
        ...(r.pair ? { pair: inA(r.pair) } : {}),
      })),
    ],
    added: [...top.added, ...body.added.map(inA)],
    rough: top.rough || body.rough,
  };
}

/** Removals only, when the after text can be read off the before text in order. */
function bySubsequence(B: string, A: string, fromLeft: boolean): Op[] | null {
  const ops: Op[] = [];
  if (fromLeft) {
    let i = 0;
    let j = 0;
    while (i < B.length) {
      if (j < A.length && B.charCodeAt(i) === A.charCodeAt(j)) {
        const i0 = i;
        const j0 = j;
        while (i < B.length && j < A.length && B.charCodeAt(i) === A.charCodeAt(j)) {
          i++;
          j++;
        }
        ops.push({ op: "eq", b: [i0, i], a: [j0, j] });
      } else {
        const i0 = i;
        while (i < B.length && !(j < A.length && B.charCodeAt(i) === A.charCodeAt(j))) i++;
        ops.push({ op: "del", b: [i0, i], a: [j, j] });
      }
    }
    if (j < A.length) return null;
  } else {
    let i = B.length;
    let j = A.length;
    const rev: Op[] = [];
    while (i > 0) {
      if (j > 0 && B.charCodeAt(i - 1) === A.charCodeAt(j - 1)) {
        const i1 = i;
        const j1 = j;
        while (i > 0 && j > 0 && B.charCodeAt(i - 1) === A.charCodeAt(j - 1)) {
          i--;
          j--;
        }
        rev.push({ op: "eq", b: [i, i1], a: [j, j1] });
      } else {
        const i1 = i;
        while (i > 0 && !(j > 0 && B.charCodeAt(i - 1) === A.charCodeAt(j - 1))) i--;
        rev.push({ op: "del", b: [i, i1], a: [j, j] });
      }
    }
    if (j > 0) return null;
    ops.push(...rev.reverse());
  }
  // Never between the two halves of one character.
  for (const o of ops)
    if (o.op === "del" && (isLow(B.charCodeAt(o.b[0])) || isLow(B.charCodeAt(o.b[1])))) return null;
  return ops;
}

/**
 * Removals only, matched a run at a time from the left: where the two part, the cut runs to the
 * first place the before text holds the longest piece of what comes next in the after text. A cut
 * from inside one line to inside another keeps the rest of that line as kept text, where matching a
 * character at a time strews it in letters. Null when the after text cannot be read off that way,
 * or would take more than a few cuts.
 */
function byRuns(B: string, A: string): Op[] | null {
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  let cuts = 0;
  while (j < A.length) {
    if (i < B.length && B.charCodeAt(i) === A.charCodeAt(j)) {
      const i0 = i;
      const j0 = j;
      while (i < B.length && j < A.length && B.charCodeAt(i) === A.charCodeAt(j)) {
        i++;
        j++;
      }
      ops.push({ op: "eq", b: [i0, i], a: [j0, j] });
      continue;
    }
    if (++cuts > 8) return null;
    // The longest piece of A from j found in B after i: found for a length, found for any shorter.
    let lo = 0;
    let hi = A.length - j;
    let at = -1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const k = B.indexOf(A.slice(j, j + mid), i);
      if (k >= 0) {
        lo = mid;
        at = k;
      } else hi = mid - 1;
    }
    // `at` is where the last length found was found, which is the longest: lo moves only then.
    if (lo === 0) return null;
    ops.push({ op: "del", b: [i, at], a: [j, j] });
    i = at;
  }
  if (i < B.length) ops.push({ op: "del", b: [i, B.length], a: [j, j] });
  for (const o of ops)
    if (o.op === "del" && (isLow(B.charCodeAt(o.b[0])) || isLow(B.charCodeAt(o.b[1])))) return null;
  // Text kept between two cuts is a seam's worth at least: letters left between cuts are a word
  // rewritten (aXbYc to abc), never deletions to put back (Codex review, 11 November 2026).
  for (let k = 1; k + 1 < ops.length; k++) {
    const o = ops[k] as Op;
    if (o.op === "eq" && o.b[1] - o.b[0] < SEAM_CHARS) return null;
  }
  return ops;
}

/** Lines first, then words inside the lines that differ. */
function byLines(B: string, A: string): { ops: Op[]; incomplete: boolean } {
  const sb = lineStarts(B);
  const sa = lineStarts(A);
  const lines = (t: string, s: number[]) =>
    s
      .map((st, k) => t.slice(st, k + 1 < s.length ? s[k + 1] : t.length))
      .filter((l, k, all) => l !== "" || k < all.length - 1);
  const lb = lines(B, sb);
  const la = lines(A, sa);
  const offB = (k: number) => (k < sb.length ? (sb[k] as number) : B.length);
  const offA = (k: number) => (k < sa.length ? (sa[k] as number) : A.length);
  const ops: Op[] = [];
  // One stretch removed and nothing else changed, the commonest change of all: found exactly by
  // what the two have the same at the start and at the end, wherever in a line the cut falls.
  let pre = 0;
  while (pre < B.length && pre < A.length && B.charCodeAt(pre) === A.charCodeAt(pre)) pre++;
  let post = 0;
  while (
    post < B.length - pre &&
    post < A.length - pre &&
    B.charCodeAt(B.length - 1 - post) === A.charCodeAt(A.length - 1 - post)
  )
    post++;
  const single = pre + post === A.length && pre + post < B.length;
  if (single) {
    refine(B, A, ops, 0, B.length, 0, A.length);
    return { ops, incomplete: false };
  }
  const [ib, ia] = intern([lb, la]) as [number[], number[]];
  const { pairs: found, incomplete } = commonPairs(ib, ia);
  const pairs = blankAnchorsDropped(found, lb, lb.length, la.length);
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [lb.length, la.length] as [number, number]]) {
    if (pi > i || pj > j)
      refine(
        B,
        A,
        ops,
        offB(i),
        Math.min(offB(pi), B.length),
        offA(j),
        Math.min(offA(pj), A.length),
      );
    if (pi < lb.length)
      ops.push({ op: "eq", b: [offB(pi), offB(pi + 1)], a: [offA(pj), offA(pj + 1)] });
    i = pi + 1;
    j = pj + 1;
  }
  return { ops, incomplete };
}

/** Removals slid to their cleanest places, joined where they touch, with their places after. */
function fromOps(B: string, ops: Op[], incomplete: boolean): Changes {
  const sb = lineStarts(B);
  const added: Addition[] = [];
  for (const o of ops)
    if (o.op === "ins" && o.a[1] > o.a[0]) added.push({ from: o.a[0], to: o.a[1] });
  // Where each addition sits in the before text: a removal never slides across one, except the
  // addition made in its place.
  const points: Array<{ at: number; paired: boolean }> = ops.flatMap((o, k) =>
    o.op === "ins" ? [{ at: o.b[0], paired: ops[k - 1]?.op === "del" }] : [],
  );
  const blocks = locate(B);
  const starts = new Set([...blocks.map((b) => b.start), bodyStart(B), B.length]);
  const lineStartSet = new Set(sb);
  const raw = ops.flatMap((o, k) =>
    o.op === "del" && o.b[1] > o.b[0]
      ? [
          {
            from: o.b[0],
            to: o.b[1],
            paired: ops[k + 1]?.op === "ins",
            pairA: (ops[k + 1]?.op === "ins" ? (ops[k + 1] as Op).a : undefined) as
              | [number, number]
              | undefined,
          },
        ]
      : [],
  );
  // Slid one after another, each to the cleanest place it can reach; those that come to touch
  // are one stretch, slid again.
  const removed: Removal[] = [];
  for (let k = 0; k < raw.length; k++) {
    const r = raw[k] as Removal & { paired: boolean; pairA?: [number, number] };
    const prevEnd = removed.length ? (removed[removed.length - 1] as Removal).to : 0;
    const nextStart = k + 1 < raw.length ? (raw[k + 1] as Removal).from : B.length;
    const blockers = points
      .filter((p) => !(p.paired && (p.at === r.from || p.at === r.to)))
      .map((p) => p.at);
    const slid = slide(B, r, { prevEnd, nextStart, points: blockers, starts, lineStartSet });
    // Text typed in its place, and not slid away from it: a rewrite, not a deletion.
    const s: Removal = {
      ...slid,
      ...(r.paired && slid.from === r.from && slid.to === r.to
        ? { replaced: true, ...(r.pairA ? { pair: { from: r.pairA[0], to: r.pairA[1] } } : {}) }
        : {}),
    };
    const last = removed[removed.length - 1];
    if (last && last.to === s.from && !blockers.includes(s.from)) {
      const joined = slide(
        B,
        { from: last.from, to: s.to },
        {
          prevEnd: removed.length > 1 ? (removed[removed.length - 2] as Removal).to : 0,
          nextStart,
          points: blockers,
          starts,
          lineStartSet,
        },
      );
      removed[removed.length - 1] = {
        ...joined,
        ...(last.replaced || s.replaced ? { replaced: true } : {}),
      };
    } else removed.push(s);
  }
  // Where each cut is in the version after: its place in the before text, less what was removed
  // before it, plus what was added before it.
  const insAt = ops.flatMap((o, k) =>
    o.op === "ins"
      ? [
          {
            at: o.b[0],
            len: o.a[1] - o.a[0],
            ownOf: ops[k - 1]?.op === "del" ? (ops[k - 1] as Op).b[0] : -1,
          },
        ]
      : [],
  );
  const mapTo = (r: Removal): number => {
    let at = r.from;
    for (const x of removed) if (x.to <= r.from) at -= x.to - x.from;
    for (const x of insAt)
      if (x.at < r.from || (x.at === r.from && x.ownOf !== r.from)) at += x.len;
    return at;
  };
  return {
    removed: removed.map((r) => ({ ...r, at: mapTo(r) })),
    added,
    rough: incomplete,
  };
}

/** A line that proves nothing about the text around it: blank, a fence, a rule, a bare marker. */
const WEAK = /^\s*(?:`{3,}|~{3,}|-{3,}|\*{3,}|[-*+>]|\d{1,9}[.)])?\s*$/;

/**
 * Short runs of weak lines that the line comparison kept between two changes: a blank line or a
 * fence is no proof that the text around it stayed, so the changes either side are compared as one.
 */
function blankAnchorsDropped(
  pairs: Array<[number, number]>,
  lb: string[],
  nb: number,
  na: number,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let k = 0;
  while (k < pairs.length) {
    let e = k;
    while (
      e + 1 < pairs.length &&
      (pairs[e + 1] as [number, number])[0] === (pairs[e] as [number, number])[0] + 1 &&
      (pairs[e + 1] as [number, number])[1] === (pairs[e] as [number, number])[1] + 1
    )
      e++;
    const [fi, fj] = pairs[k] as [number, number];
    const [li, lj] = pairs[e] as [number, number];
    const prev = out[out.length - 1] ?? ([-1, -1] as [number, number]);
    const changeBefore = fi > prev[0] + 1 || fj > prev[1] + 1;
    const next = pairs[e + 1] ?? ([nb, na] as [number, number]);
    const changeAfter = next[0] > li + 1 || next[1] > lj + 1;
    const blank = e - k < 3 && pairs.slice(k, e + 1).every(([i]) => WEAK.test(lb[i] as string));
    if (!(blank && changeBefore && changeAfter)) out.push(...pairs.slice(k, e + 1));
    k = e + 1;
  }
  return out;
}

/**
 * Slide a removal over the equal text around it to where it is cleanest: from the start of a block
 * to the start of the next, as blocks own the blank lines before them, or at least line to line, or
 * touching the removal before it, so a selection deleted in one go is one stretch.
 */
function slide(
  B: string,
  r: Removal,
  o: {
    prevEnd: number;
    nextStart: number;
    points: number[];
    starts: Set<number>;
    lineStartSet: Set<number>;
  },
): Removal {
  const rightLimit = Math.min(o.nextStart, ...o.points.filter((p) => p >= r.to), B.length);
  const leftLimit = Math.max(o.prevEnd, ...o.points.filter((p) => p <= r.from), 0);
  const score = (s: number, e: number) =>
    (s === o.prevEnd && o.prevEnd > 0 ? 8 : 0) +
    (o.starts.has(s) ? 4 : o.lineStartSet.has(s) ? 2 : 0) +
    (o.starts.has(e) ? 4 : o.lineStartSet.has(e) || e === B.length ? 2 : 0);
  let best = r;
  let bestScore = score(r.from, r.to);
  const MAX = 4000;
  for (let k = 1; k <= MAX && r.to + k <= rightLimit; k++) {
    if (B.charCodeAt(r.from + k - 1) !== B.charCodeAt(r.to + k - 1)) break;
    const sc = score(r.from + k, r.to + k);
    if (sc > bestScore) {
      best = { from: r.from + k, to: r.to + k };
      bestScore = sc;
    }
  }
  for (let k = 1; k <= MAX && r.from - k >= leftLimit; k++) {
    if (B.charCodeAt(r.from - k) !== B.charCodeAt(r.to - k)) break;
    const sc = score(r.from - k, r.to - k);
    if (sc > bestScore) {
      best = { from: r.from - k, to: r.to - k };
      bestScore = sc;
    }
  }
  // Never between the two halves of one character.
  if (isLow(B.charCodeAt(best.from)) || isLow(B.charCodeAt(best.to))) return r;
  return best;
}

// ---------------------------------------------------------------------------------------------
// Placing a stretch

export type Status =
  /** Both neighbours sure and still next to each other, or its seam found once and whole. */
  | "exact"
  /** Right after the block before it, which is sure; the one after is gone or no longer next to it. */
  | "after"
  /** Right before the block after it, the only sure one. */
  | "before"
  /** Its seam changed since: offered as its own paragraph after the paragraph it was cut from. */
  | "apart"
  /** Already in its place: nothing to do. */
  | "there"
  /** No sure place: shown with Copy, never guessed. */
  | "nowhere";

export interface Placed {
  /** The stretch in the version it came from. */
  from: number;
  to: number;
  /** What goes back, byte for byte, in the note's own line endings. */
  text: string;
  status: Status;
  /** Where it goes, in the text it was placed on. */
  at?: number;
  /** Why it is placed with less certainty, in plain words. */
  reason?: string;
  /** Something that needs your choice before it goes back. */
  flag?: "duplicate" | "similar" | "id";
  /** For a similar paragraph: the heading it is under now. */
  under?: string;
}

/** A seam's sides: at least this many characters and this many bytes, unless the block ends first. */
export const SEAM_CHARS = 12;
export const SEAM_BYTES = 32;

const bytesOf = (s: string) => Buffer.byteLength(s, "utf8");
const charsOf = (s: string) => Array.from(s).length;

/** How many times `needle` occurs in `hay`, stopping at two. */
function occurrences(hay: string, needle: string): { count: number; at: number } {
  if (needle === "") return { count: 2, at: -1 };
  const first = hay.indexOf(needle);
  if (first < 0) return { count: 0, at: -1 };
  const second = hay.indexOf(needle, first + 1);
  return { count: second < 0 ? 1 : 2, at: first };
}

const eolOf = (text: string) =>
  text.includes("\r\n") && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";

/** Text in the note's own line endings. */
function inEndings(text: string, eol: string): string {
  return eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text.replace(/\r\n/g, "\n");
}

const startsBlank = (t: string) => /^[ \t]*(?:\r\n|\r|\n)/.test(t);

/** A short quotation of a block for a reason, cut by width and never inside a character. */
export function quote(text: string, width = 36): string {
  const one = text
    .replace(/^[\s#>*+-]*(?:\d+[.)]\s*)?(?:\[[ xX]\]\s*)?/, "")
    .replace(/\s+/g, " ")
    .trim();
  let w = 0;
  let out = "";
  for (const ch of one) {
    const cw = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
    if (w + cw > width) return `${out.trimEnd()}…`;
    out += ch;
    w += cw;
  }
  return out;
}

/** The heading a place in a text is under, if any. */
function headingAbove(blocks: Located[], index: number): string | undefined {
  for (let k = index; k >= 0; k--) {
    const b = blocks[k] as Located;
    if (b.kind === "heading") return b.core.replace(/^#+\s*/, "").replace(/\s+#+\s*$/, "");
  }
  return undefined;
}

/** Block ids at the end of a block's lines, as Obsidian writes them: ` ^name`. */
const BLOCK_ID = /[ \t]\^([A-Za-z0-9-]+)[ \t]*$/gm;

interface Version {
  text: string;
  blocks: Located[];
}
const version = (text: string): Version => ({ text, blocks: locate(text) });

/**
 * Place every removal of one change (from `before` to `after`) in `now`. `sameAfterAndNow` says
 * `now` is `after` itself, as for a change still being made.
 */
export function placeRemovals(
  before: string,
  after: string,
  now: string,
  removals: Removal[],
  sameAfterAndNow = after === now,
): Placed[] {
  const B = version(before);
  const A = sameAfterAndNow ? null : version(after);
  const N = version(now);
  const found = finder(B.blocks, A?.blocks ?? N.blocks, N.blocks, A === null);
  const eol = eolOf(now);
  const nBody = bodyStart(now);
  const bBody = bodyStart(before);
  const nowBags = N.blocks.map((b) => bagOf(b.core));
  const nowCores = new Set(N.blocks.map((b) => b.core));
  // Ids now in the note, and where.
  const idsNow = new Set<string>();
  for (const m of now.matchAll(BLOCK_ID)) idsNow.add(m[1] as string);

  /** A neighbour's place in now: its index there, or -1 for the start, N.length for the end. */
  type Side = { index: number; nowIndex: number } | null;
  const sure = (i: number): number | null => {
    const f = found[i];
    return f?.state === "sure" ? f.to : null;
  };
  /** Looking back from a block for the nearest one found in now, over blocks gone since. */
  const seekBack = (i: number): Side => {
    for (let k = i; k >= 0; k--) {
      const f = found[k] as Found;
      if (f.state === "sure") return { index: k, nowIndex: f.to };
      if (f.state === "unsure") return null;
    }
    return { index: -1, nowIndex: -1 };
  };
  const seekAhead = (i: number): Side => {
    for (let k = i; k < B.blocks.length; k++) {
      const f = found[k] as Found;
      if (f.state === "sure") return { index: k, nowIndex: f.to };
      if (f.state === "unsure") return null;
    }
    return { index: B.blocks.length, nowIndex: N.blocks.length };
  };
  const endOf = (nowIndex: number) =>
    nowIndex < 0 ? nBody : (N.blocks[nowIndex] as Located).contentEnd;
  const startOf = (nowIndex: number) =>
    nowIndex >= N.blocks.length ? now.length : (N.blocks[nowIndex] as Located).start;
  const said = (nowIndex: number) =>
    nowIndex < 0
      ? "the start of the note"
      : nowIndex >= N.blocks.length
        ? "the end of the note"
        : `“${quote((N.blocks[nowIndex] as Located).core)}”`;

  return removals.map((r): Placed => {
    let text = inEndings(before.slice(r.from, r.to), eol);
    const inside = (p: number) => B.blocks.findIndex((b) => b.contentStart < p && p < b.contentEnd);
    const cutL = inside(r.from);
    const cutR = inside(r.to);
    // The nearest blocks wholly outside the stretch.
    let L = -1;
    for (let k = 0; k < B.blocks.length; k++)
      if ((B.blocks[k] as Located).contentEnd <= r.from) L = k;
    let R = B.blocks.length;
    for (let k = B.blocks.length - 1; k >= 0; k--)
      if ((B.blocks[k] as Located).contentStart >= r.to) R = k;
    const lNow = L < 0 ? -1 : sure(L);
    const rNow = R >= B.blocks.length ? N.blocks.length : sure(R);

    // Flags that need a choice: the same text elsewhere, a near copy, a block id taken.
    let flag: Placed["flag"];
    let under: string | undefined;
    const whole = B.blocks.filter(
      (b) => b.contentStart >= r.from && b.contentStart + b.core.length <= r.to,
    );
    const trimmed = text.trim();
    if (whole.length === 0) {
      if (charsOf(trimmed) >= SEAM_CHARS && now.includes(trimmed)) flag = "duplicate";
    } else if (whole.some((b) => nowCores.has(b.core))) flag = "duplicate";
    else if (N.blocks.length * whole.length <= 400_000) {
      for (const b of whole) {
        const bag = bagOf(b.core);
        if (bag.total < 4) continue;
        const k = nowBags.findIndex((nb) => dice(bag, nb) >= 0.8);
        if (k >= 0) {
          flag = "similar";
          under = headingAbove(N.blocks, k);
          break;
        }
      }
    }
    const ids = [...text.matchAll(BLOCK_ID)]
      .map((m) => m[1] as string)
      .filter((id) => idsNow.has(id));
    if (ids.length) {
      text = text.replace(BLOCK_ID, (all, id: string) => (ids.includes(id) ? "" : all));
      flag ??= "id";
    }
    const base = {
      from: r.from,
      to: r.to,
      text,
      ...(flag ? { flag } : {}),
      ...(under ? { under } : {}),
    };
    const there = (at: number): Placed | null => {
      const t = trimmed;
      if (t === "") return null;
      const ahead = now.slice(at).trimStart();
      const behind = now.slice(0, at).trimEnd();
      const edge = (c: string | undefined) => c === undefined || /\s/.test(c);
      if (
        (ahead.startsWith(t) && edge(ahead[t.length])) ||
        (behind.endsWith(t) && edge(behind[behind.length - t.length - 1]))
      )
        return { from: r.from, to: r.to, text, status: "there", at };
      return null;
    };

    // Nothing changed since: the place is known exactly, where the cut is in the version after.
    if (A === null && r.at !== undefined) return { ...base, status: "exact", at: r.at };

    if (cutL < 0 && cutR < 0) {
      // From block to block: placed by its neighbours.
      if (lNow !== null && rNow !== null && rNow === lNow + 1) {
        const at = placeBetween(before, now, r, L, R, lNow, rNow, B.blocks, N.blocks, bBody, nBody);
        return there(at) ?? { ...base, text: atEnd(now, at, text, eol), status: "exact", at };
      }
      const back =
        lNow !== null
          ? { index: L, nowIndex: lNow }
          : found[L]?.state === "unsure"
            ? null
            : seekBack(L - 1);
      if (back) {
        const at = endOf(back.nowIndex);
        const why =
          back.index !== L
            ? `Its paragraph before was deleted later, so it goes after ${said(back.nowIndex)}.`
            : rNow === null
              ? `The paragraph after it was deleted or changed later, so it goes after ${said(back.nowIndex)}.`
              : `Something was written between its neighbours since, so it goes after ${said(back.nowIndex)}.`;
        return (
          there(at) ?? {
            ...base,
            text: separated(now, at, text, eol),
            status: "after",
            at,
            reason: why,
          }
        );
      }
      const ahead =
        rNow !== null
          ? { index: R, nowIndex: rNow }
          : found[R]?.state === "unsure"
            ? null
            : seekAhead(R + 1);
      if (ahead) {
        const at = startOf(ahead.nowIndex);
        return (
          there(at) ?? {
            ...base,
            text: separated(now, at, text, eol),
            status: "before",
            at,
            reason: `The paragraph before it cannot be told apart now, so it goes before ${said(ahead.nowIndex)}.`,
          }
        );
      }
      return { ...base, status: "nowhere", reason: "Pompom cannot tell where this went." };
    }

    // Cut inside a paragraph: the seam, the surviving text either side of the cut. Its neighbours
    // are the nearest blocks found in the note now, over any gone since.
    const seam =
      r.at === undefined
        ? seamOf(
            before,
            now,
            r,
            cutL >= 0 ? B.blocks[cutL] : undefined,
            cutR >= 0 ? B.blocks[cutR] : undefined,
          )
        : A === null
          ? { at: r.at, from: r.at, to: r.at }
          : seamAround(after, now, r.at, A.blocks);
    // The block next to a cut on its other side is joined to the cut paragraph, so it may not be
    // found on its own: the search goes on past it.
    const outL = lNow !== null ? lNow : (seekBack(L - 1)?.nowIndex ?? null);
    const outR = rNow !== null ? rNow : (seekAhead(R + 1)?.nowIndex ?? null);
    if (seam) {
      const at = seam.at;
      const okL = outL !== null && endOf(outL) <= seam.from;
      const okR = outR !== null && startOf(outR) >= seam.to;
      if (okL && okR) return there(at) ?? { ...base, status: "exact", at };
      return (
        there(at) ?? {
          ...base,
          status: "after",
          at,
          reason: "The paragraphs around it changed since, so it goes back where its cut is found.",
        }
      );
    }
    // The seam was edited since, or is found twice: as its own paragraph, after the one it was cut
    // from, if that is found, or after the block before it.
    const host = sure(cutL >= 0 ? cutL : cutR) ?? outL;
    if (host === null)
      return { ...base, status: "nowhere", reason: "Pompom cannot tell where this went." };
    const at = endOf(host);
    const alone = `${eol}${text.trim()}${eol}`;
    return {
      ...base,
      text: atEnd(now, at, alone, eol),
      status: "apart",
      at,
      reason: `The words around it changed since, so it goes back as its own paragraph after ${said(host)}.`,
    };
  });
}

/**
 * The seam of a cut, from the version just after it: the text either side of the cut, each at
 * least 12 characters and 32 bytes unless its block ends first, and longer until the two together
 * are found once in `now`.
 */
function seamAround(
  after: string,
  now: string,
  p: number,
  blocks: Located[],
): { at: number; from: number; to: number } | null {
  const left = blocks.find((b) => b.start <= p - 1 && p - 1 < b.end);
  const right = blocks.find((b) => b.start <= p && p < b.end);
  const lMin = left ? left.start : p;
  const rMax = right ? right.end : p;
  for (let n = SEAM_CHARS; ; n *= 2) {
    let from = p;
    for (
      let c = 0;
      from > lMin && (c < n || bytesOf(after.slice(from, p)) < (SEAM_BYTES * n) / SEAM_CHARS);
      c++
    ) {
      from--;
      if (from > lMin && isLow(after.charCodeAt(from))) from--;
    }
    let to = p;
    for (
      let c = 0;
      to < rMax && (c < n || bytesOf(after.slice(p, to)) < (SEAM_BYTES * n) / SEAM_CHARS);
      c++
    ) {
      to++;
      if (to < rMax && isLow(after.charCodeAt(to))) to++;
    }
    const l = after.slice(from, p);
    const r = after.slice(p, to);
    const found = occurrences(now, l + r);
    if (found.count === 1)
      return { at: found.at + l.length, from: found.at, to: found.at + l.length + r.length };
    if (found.count === 0 || (from === lMin && to === rMax)) return null;
  }
}

/** A stretch put at the very end of a note that has no last line break gets one first. */
function atEnd(now: string, at: number, text: string, eol: string): string {
  if (at === now.length && now !== "" && !/[\r\n]$/.test(now)) return eol + text;
  return text;
}

/** A stretch put next to a block it was not next to keeps a blank line from it. */
function separated(now: string, at: number, text: string, eol: string): string {
  let t = atEnd(now, at, text, eol);
  if (!startsBlank(t) && at > 0 && !/^[\r\n]/.test(t)) t = eol + t;
  if (!/(?:\r\n|\r|\n)$/.test(t) && at < now.length) t += eol;
  return t;
}

/**
 * Where a stretch goes between two sure neighbours that still meet: after the blank lines it had
 * after the block before it, or before those it had before the block after it.
 */
function placeBetween(
  before: string,
  now: string,
  r: Removal,
  L: number,
  R: number,
  lNow: number,
  rNow: number,
  bBlocks: Located[],
  nBlocks: Located[],
  bBody: number,
  nBody: number,
): number {
  const gapAfterL = before.slice(L < 0 ? bBody : (bBlocks[L] as Located).contentEnd, r.from);
  const nAfterL = lNow < 0 ? nBody : (nBlocks[lNow] as Located).contentEnd;
  if (/^\s*$/.test(gapAfterL) && now.slice(nAfterL, nAfterL + gapAfterL.length) === gapAfterL)
    return nAfterL + gapAfterL.length;
  if (R < bBlocks.length && rNow < nBlocks.length) {
    const gapBeforeR = before.slice(r.to, (bBlocks[R] as Located).contentStart);
    const nBeforeR = (nBlocks[rNow] as Located).contentStart;
    if (
      /^\s*$/.test(gapBeforeR) &&
      now.slice(nBeforeR - gapBeforeR.length, nBeforeR) === gapBeforeR
    )
      return nBeforeR - gapBeforeR.length;
  }
  return rNow >= nBlocks.length ? now.length : nAfterL;
}

/**
 * The seam of a cut: the text before the cut, back to the start of its block, and after it, to the
 * block's end, each at least 12 characters and 32 bytes unless the block ends first, and longer
 * until the two together are found once in `now`.
 */
function seamOf(
  before: string,
  now: string,
  r: Removal,
  left: Located | undefined,
  right: Located | undefined,
): { at: number; from: number; to: number } | null {
  const lMin = left ? left.contentStart : r.from;
  const rMax = right ? right.contentEnd : r.to;
  const takeLeft = (n: number) => {
    let from = r.from;
    let chars = 0;
    while (
      from > lMin &&
      (chars < n || bytesOf(before.slice(from, r.from)) < (SEAM_BYTES * n) / SEAM_CHARS)
    ) {
      from--;
      if (isLow(before.charCodeAt(from)) && from > lMin) from--;
      chars++;
    }
    return before.slice(from, r.from);
  };
  const takeRight = (n: number) => {
    let to = r.to;
    let chars = 0;
    while (
      to < rMax &&
      (chars < n || bytesOf(before.slice(r.to, to)) < (SEAM_BYTES * n) / SEAM_CHARS)
    ) {
      to++;
      if (isLow(before.charCodeAt(to)) && to < rMax) to++;
      chars++;
    }
    return before.slice(r.to, to);
  };
  for (let n = SEAM_CHARS; ; n *= 2) {
    const l = takeLeft(n);
    const rt = takeRight(n);
    const found = occurrences(now, l + rt);
    if (found.count === 1)
      return { at: found.at + l.length, from: found.at, to: found.at + l.length + rt.length };
    const full = l.length === r.from - lMin && rt.length === rMax - r.to;
    if (found.count === 0 || full) return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Several changes at once, on one version of the note

/** One change to reverse: the note just before it and just after it. */
export interface Step {
  before: string;
  after: string;
}

export interface Edit {
  from: number;
  to: number;
  insert: string;
}

export interface StretchResult extends Placed {
  /** Which step it came from, from 0. */
  step: number;
  kind: "deleted" | "added";
  /** Put back (or taken out) by this action. */
  included: boolean;
}

export interface Reversal {
  /** Edits on `now`, in order and never overlapping: what the put-back does. */
  edits: Edit[];
  /** Every stretch, with where it goes and how sure that is. */
  stretches: StretchResult[];
  /** One click: every stretch placed exactly, with nothing to choose. */
  exact: boolean;
  /** Too much changed to place anything. */
  rough: boolean;
  /** The change touched the properties too, which this does not cover. */
  properties: boolean;
  /** What it puts back, in words: "3 paragraphs and a list". */
  words: string;
  /** The note as it would be. */
  result: string;
}

type Run = { base: true; from: number; to: number } | { base: false; text: string };

/** The note as a put-back builds it, kept as pieces of the version it started from. */
class Pieces {
  runs: Run[];
  readonly baseText: string;
  constructor(baseText: string) {
    this.baseText = baseText;
    this.runs = baseText ? [{ base: true, from: 0, to: baseText.length }] : [];
  }
  text(): string {
    return this.runs.map((r) => (r.base ? this.baseText.slice(r.from, r.to) : r.text)).join("");
  }
  /** Split so that a run boundary falls at `pos`; the index of the run starting there. */
  #split(pos: number): number {
    let at = 0;
    for (let k = 0; k < this.runs.length; k++) {
      const r = this.runs[k] as Run;
      const len = r.base ? r.to - r.from : r.text.length;
      if (pos === at) return k;
      if (pos < at + len) {
        const cut = pos - at;
        const [a, b]: [Run, Run] = r.base
          ? [
              { base: true, from: r.from, to: r.from + cut },
              { base: true, from: r.from + cut, to: r.to },
            ]
          : [
              { base: false, text: r.text.slice(0, cut) },
              { base: false, text: r.text.slice(cut) },
            ];
        this.runs.splice(k, 1, a, b);
        return k + 1;
      }
      at += len;
    }
    return this.runs.length;
  }
  insert(pos: number, text: string) {
    if (text) this.runs.splice(this.#split(pos), 0, { base: false, text });
  }
  remove(from: number, to: number) {
    if (to <= from) return;
    const a = this.#split(from);
    const b = this.#split(to);
    this.runs.splice(a, b - a);
  }
  /** The edits that turn the starting version into this one. */
  edits(): Edit[] {
    const out: Edit[] = [];
    let cursor = 0;
    const push = (e: Edit) => {
      const last = out[out.length - 1];
      if (last && last.to === e.from) {
        last.to = e.to;
        last.insert += e.insert;
      } else out.push(e);
    };
    for (const r of this.runs) {
      if (r.base) {
        if (r.from > cursor) push({ from: cursor, to: r.from, insert: "" });
        cursor = r.to;
      } else push({ from: cursor, to: cursor, insert: r.text });
    }
    if (cursor < this.baseText.length) push({ from: cursor, to: this.baseText.length, insert: "" });
    return out;
  }
}

/** Kinds in words, one and many. */
const KIND_WORDS: Record<string, [string, string]> = {
  paragraph: ["a paragraph", "paragraphs"],
  heading: ["a heading", "headings"],
  list: ["a list", "lists"],
  listItem: ["a list item", "list items"],
  table: ["a table", "tables"],
  tableRow: ["a table row", "table rows"],
  code: ["a code block", "code blocks"],
  math: ["a formula", "formulas"],
  callout: ["a callout", "callouts"],
  quote: ["a quote", "quotes"],
  html: ["some HTML", "HTML blocks"],
  rule: ["a line", "lines"],
  other: ["a block", "blocks"],
  part: ["part of a paragraph", "parts of paragraphs"],
};

/** "3 paragraphs and a list", for the blocks of `text` in these stretches. */
export function describe(text: string, ranges: Array<{ from: number; to: number }>): string {
  const blocks = locate(text);
  const counts = new Map<string, number>();
  const add = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  let touched = 0;
  let onlyPart: string | undefined;
  for (const r of ranges) {
    let k = 0;
    const inR = (b: Located) => b.contentStart >= r.from && b.contentStart + b.core.length <= r.to;
    for (; k < blocks.length; k++) {
      const b = blocks[k] as Located;
      if (b.contentStart + b.core.length <= r.from || b.contentStart >= r.to) continue;
      touched++;
      if (!inR(b)) {
        add("part");
        onlyPart = text.slice(r.from, r.to);
        continue;
      }
      if (b.kind === "listItem" || b.kind === "tableRow" || b.kind === "tableRule") {
        const family = b.kind === "listItem" ? "list" : "table";
        const same = (x: Located | undefined) =>
          x !== undefined &&
          (family === "list"
            ? x.kind === "listItem"
            : x.kind === "tableRow" || x.kind === "tableRule");
        let e = k;
        while (same(blocks[e + 1]) && inR(blocks[e + 1] as Located)) e++;
        const whole = !same(blocks[k - 1]) && !same(blocks[e + 1]);
        if (whole) add(family);
        else
          for (let q = k; q <= e; q++)
            if ((blocks[q] as Located).kind !== "tableRule")
              add(family === "list" ? "listItem" : "tableRow");
        k = e;
        continue;
      }
      add(b.kind in KIND_WORDS ? b.kind : "other");
    }
  }
  // Words cut from inside one paragraph: a short quotation of them says more than "part of".
  // A space or a list's mark alone has no words to quote (18 December 2026: History said “”).
  if (touched === 1 && onlyPart !== undefined) {
    const said = quote(onlyPart);
    return said ? `“${said}”` : "some text";
  }
  const parts = [...counts].map(([k, n]) => {
    const [one, many] = KIND_WORDS[k] ?? (KIND_WORDS.other as [string, string]);
    return n === 1 ? one : `${n} ${many}`;
  });
  if (parts.length === 0) return "some text";
  return parts.length === 1
    ? (parts[0] as string)
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * Reverse changes on one version of the note, `now`: put back what each step removed (`deleted`),
 * or also take out what it added (`all`). Steps are given oldest first and worked newest first, each
 * on the note as the ones after it left it, so a stretch put back by a later step is a sure
 * neighbour for an earlier one. `also` names stretches (by their index in the result) to put back
 * although their text is already elsewhere or nearly so.
 */
export function reverse(
  steps: Step[],
  now: string,
  o: { parts?: "deleted" | "all"; also?: Set<number> } = {},
): Reversal {
  const parts = o.parts ?? "deleted";
  const pieces = new Pieces(now);
  const stretches: StretchResult[] = [];
  let rough = false;
  let properties = false;
  const describedRanges: Array<{ text: string; ranges: Removal[] }> = [];
  const pending: Array<{ stepIndex: number; placed: StretchResult[] }> = [];
  for (let s = steps.length - 1; s >= 0; s--) {
    const step = steps[s] as Step;
    if (step.before === step.after) continue;
    const ch = (parts === "all" ? changesApart : changesOf)(step.before, step.after);
    if (ch.rough) {
      rough = true;
      continue;
    }
    const bb = bodyStart(step.before);
    const ab = bodyStart(step.after);
    if (ch.removed.some((r) => r.from < bb) || ch.added.some((a) => a.from < ab)) properties = true;
    // A cut that took the properties and the body's start together (the front matter deleted with
    // the opening paragraph): its body part is a stretch of its own, put back after the properties
    // come back (docs/history-props-plan.md, section 6).
    const split = ch.removed.map(
      (r): Removal => (r.from < bb && r.to > bb && !r.replaced ? { ...r, from: bb } : r),
    );
    const inBody = split.filter((r) => r.from >= bb && (parts === "all" || !r.replaced));
    // A rewrite, undone as one: its old words go back exactly where its new words are taken out,
    // or neither happens and the wording now is left as it is.
    const rewrites = parts === "all" ? inBody.filter((r) => r.replaced && r.pair) : [];
    const removed = inBody.filter((r) => !rewrites.includes(r));
    const pairKey = (x: { from: number; to: number }) => `${x.from}:${x.to}`;
    const paired = new Set(rewrites.map((r) => pairKey(r.pair as { from: number; to: number })));
    const added =
      parts === "all" ? ch.added.filter((a) => a.from >= ab && !paired.has(pairKey(a))) : [];
    const current = pieces.text();
    const eolNow = eolOf(current);
    const placedHere: StretchResult[] = [];
    // What the change added, taken out first, so the text either side of a cut meets again. Each
    // is found on the note as it is, then all are taken out, the last first, so no place moves.
    const takes: Array<{ at: number; len: number; put?: string }> = [];
    const clashes = (at: number, len: number) =>
      takes.some((x) => at < x.at + x.len && x.at < at + len);
    const undone = new Set<Removal>();
    for (const r of rewrites) {
      const pair = r.pair as Addition;
      const typed = step.after.slice(pair.from, pair.to);
      let old = inEndings(step.before.slice(r.from, r.to), eolNow);
      const take = locateAdded(step.after, current, pair);
      const ok = take && take.status === "exact" && !clashes(take.at, typed.length) ? take : null;
      const left = "The words were changed again since, so they are left as they are.";
      // The old words go through the same checks as any text put back: a block id now on another
      // block is left off, and words the note has elsewhere are asked about first.
      let flag: Placed["flag"];
      if (ok) {
        const rest = current.slice(0, ok.at) + current.slice(ok.at + typed.length);
        const taken = [...old.matchAll(BLOCK_ID)]
          .map((m) => m[1] as string)
          .filter((id) => new RegExp(`\\^${id}(?![A-Za-z0-9-])`).test(rest));
        if (taken.length) {
          old = old.replace(BLOCK_ID, (all, id: string) => (taken.includes(id) ? "" : all));
          flag = "id";
        }
        const words = old.trim();
        if (charsOf(words) >= SEAM_CHARS && rest.includes(words)) flag = "duplicate";
      }
      const index = stretches.length + placedHere.length + 1;
      const chosen = ok !== null && (flag !== "duplicate" || o.also?.has(index) === true);
      placedHere.push(
        {
          step: s,
          kind: "added",
          from: pair.from,
          to: pair.to,
          text: typed,
          status: ok ? "exact" : "nowhere",
          ...(ok ? { at: ok.at } : { reason: left }),
          included: chosen,
        },
        {
          step: s,
          kind: "deleted",
          from: r.from,
          to: r.to,
          text: old,
          status: ok ? "exact" : "nowhere",
          ...(ok ? { at: ok.at } : { reason: left }),
          ...(flag ? { flag } : {}),
          included: chosen,
        },
      );
      if (ok && chosen) {
        // Its line end ended the note then: words another app put under it since keep it.
        const eol = /(?:\r\n|\r|\n)$/.exec(typed)?.[0] ?? "";
        const next = current[ok.at + typed.length];
        const own =
          pair.to === step.after.length &&
          next !== undefined &&
          !/[\r\n]/.test(next) &&
          !/[\r\n]$/.test(old);
        takes.push({ at: ok.at, len: typed.length, put: own ? old + eol : old });
        undone.add(r);
      }
    }
    for (const a of added) {
      const t = step.after.slice(a.from, a.to);
      const take = locateAdded(step.after, current, a);
      // Two takes may not overlap: the second is left as it is.
      const ok = take && !clashes(take.at, t.length) ? take : null;
      placedHere.push({
        step: s,
        kind: "added",
        from: a.from,
        to: a.to,
        text: t,
        status: ok ? ok.status : "nowhere",
        ...(ok ? { at: ok.at } : {}),
        ...(ok?.status === "exact"
          ? {}
          : {
              reason: ok
                ? "Found once in the note, not where it was added."
                : "Changed since, so it is left as it is.",
            }),
        included: ok !== null,
      });
      // It ended the note then, its first line end the one before it: words another app put after it
      // since keep a line of their own (Codex, 19 December 2026).
      const next = ok ? current[ok.at + t.length] : undefined;
      const joins =
        ok &&
        a.to === step.after.length &&
        ok.at > 0 &&
        !/[\r\n]/.test(current[ok.at - 1] as string) &&
        next !== undefined &&
        !/[\r\n]/.test(next);
      const eol = joins ? /\r\n|\r|\n/.exec(t)?.[0] : undefined;
      if (ok) takes.push({ at: ok.at, len: t.length, ...(eol ? { put: eol } : {}) });
    }
    for (const x of [...takes].sort((p, q) => q.at - p.at)) {
      pieces.remove(x.at, x.at + x.len);
      if (x.put) pieces.insert(x.at, x.put);
    }
    const afterTakingOut = pieces.text();
    // The version after, without what it added and with rewrites undone, so a cut's seam is the
    // text that met there.
    const ops = [
      ...added.map((a) => ({ from: a.from, to: a.to, put: "" })),
      ...rewrites
        .filter((r) => undone.has(r))
        .map((r) => {
          const pair = r.pair as Addition;
          return { from: pair.from, to: pair.to, put: step.before.slice(r.from, r.to) };
        }),
    ].sort((x, y) => y.from - x.from);
    let without = step.after;
    for (const x of ops) without = without.slice(0, x.from) + x.put + without.slice(x.to);
    const cuts = removed.map((r) => {
      const at = r.at;
      if (at === undefined) return r;
      const shift = ops.reduce((n, x) => n + (x.to <= at ? x.put.length - (x.to - x.from) : 0), 0);
      return { ...r, at: at + shift };
    });
    const placed = placeRemovals(
      step.before,
      without,
      afterTakingOut,
      cuts,
      without === afterTakingOut,
    );
    describedRanges.push({ text: step.before, ranges: removed });
    pending.push({
      stepIndex: s,
      placed: placed.map((p) => ({ ...p, step: s, kind: "deleted" as const, included: false })),
    });
    // Later stretches first at one place, so the earlier ends up first: they keep their old order.
    const order = placed
      .map((p, k) => ({ p, k }))
      .filter(({ p }) => p.at !== undefined && p.status !== "there" && p.status !== "nowhere")
      .sort((x, y) => (y.p.at as number) - (x.p.at as number) || y.k - x.k);
    const stepResults = pending[pending.length - 1]?.placed as StretchResult[];
    const offset = stretches.length + placedHere.length;
    // Properties whose closing line ends the note: the first words put back under it start a line.
    const under = propertiesAt(afterTakingOut);
    const fence =
      under.kind === "block" &&
      under.end === afterTakingOut.length &&
      !/[\r\n]$/.test(afterTakingOut)
        ? under.eol
        : undefined;
    const goes = (p: Placed, k: number) =>
      !p.flag || p.flag === "id" || o.also?.has(offset + k) === true;
    const first = order.findLast(({ p, k }) => p.at === afterTakingOut.length && goes(p, k))?.k;
    const noIds = (t: string) => t.replace(BLOCK_ID, "");
    for (const { p, k } of order) {
      if (!goes(p, k)) continue;
      // Not again where its place gave it a line ending already.
      const bare =
        fence !== undefined &&
        k === first &&
        noIds(p.text) === noIds(inEndings(step.before.slice(p.from, p.to), eolNow));
      pieces.insert(p.at as number, bare ? fence + p.text : p.text);
      (stepResults[k] as StretchResult).included = true;
    }
    stretches.push(...placedHere, ...stepResults);
  }
  const words = describedRanges
    .map((d) => describe(d.text, d.ranges))
    .filter((w) => w !== "some text");
  const exact =
    !rough &&
    stretches.every((x) => x.status === "exact" || x.status === "there") &&
    stretches.every((x) => !x.flag) &&
    stretches.some((x) => x.status === "exact");
  const edits = pieces.edits();
  return {
    edits,
    stretches,
    exact,
    rough,
    properties,
    // Something goes back though it has no words to quote (a space, an indent): said, or the
    // put-back would read "Nothing to put back".
    words: words.length ? joinWords(words) : edits.length ? "some text" : "",
    result: pieces.text(),
  };
}

function joinWords(list: string[]): string {
  return list.length === 1
    ? (list[0] as string)
    : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** Where an added stretch is in `now`: where its seam says, or, less surely, its only copy. */
function locateAdded(
  after: string,
  now: string,
  a: Addition,
): { at: number; status: "exact" | "after" } | null {
  const t = after.slice(a.from, a.to);
  if (after === now) return { at: a.from, status: "exact" };
  for (let n = SEAM_CHARS; n <= 4096; n *= 2) {
    const l = after.slice(Math.max(0, a.from - n), a.from);
    const r = after.slice(a.to, a.to + n);
    const found = occurrences(now, l + t + r);
    if (found.count === 1) return { at: found.at + l.length, status: "exact" };
    if (found.count === 0) break;
    if (l.length === a.from && r.length === after.length - a.to) break;
  }
  // Edited since on one side: the other side's seam, whole, found once, still says where it is.
  const l = after.slice(Math.max(0, a.from - SEAM_CHARS * 2), a.from);
  const r = after.slice(a.to, a.to + SEAM_CHARS * 2);
  if (charsOf(l) >= SEAM_CHARS || a.from === l.length) {
    const left = occurrences(now, l + t);
    if (left.count === 1) return { at: left.at + l.length, status: "exact" };
  }
  if (charsOf(r) >= SEAM_CHARS || a.to + r.length === after.length) {
    const right = occurrences(now, t + r);
    if (right.count === 1) return { at: right.at, status: "exact" };
  }
  if (charsOf(t.trim()) >= SEAM_CHARS) {
    const once = occurrences(now, t);
    if (once.count === 1) return { at: once.at, status: "after" };
  }
  return null;
}
