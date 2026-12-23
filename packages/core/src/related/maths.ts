// The arithmetic of related notes (docs/related-notes-plan.md, section 3): vectors scaled to length
// 1, a note's vector as the length-weighted average of its passages', the vault's average taken
// away at scan time, an 8-bit copy for the scan, and the rescoring by passages.

/**
 * Numbers per vector: multilingual-e5-small's. The arithmetic below takes each vector's own
 * length, so bge-m3's 1024 (docs/search-by-meaning-plan.md, step 9) goes through the same code; a
 * table is made for one length.
 */
export const DIM = 384;

/** Scaled to length 1, in place; a vector of zeros stays zeros. */
export function normalise(v: Float32Array): Float32Array {
  let s = 0;
  for (let d = 0; d < v.length; d++) s += (v[d] as number) * (v[d] as number);
  if (s > 0) {
    const k = 1 / Math.sqrt(s);
    for (let d = 0; d < v.length; d++) v[d] = (v[d] as number) * k;
  }
  return v;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  // Every length used is a multiple of 4 (384, 1024).
  for (let d = 0; d < a.length; d += 4) {
    s0 += (a[d] as number) * (b[d] as number);
    s1 += (a[d + 1] as number) * (b[d + 1] as number);
    s2 += (a[d + 2] as number) * (b[d + 2] as number);
    s3 += (a[d + 3] as number) * (b[d + 3] as number);
  }
  return s0 + s1 + s2 + s3;
}

/** The average of vectors, each counted by its weight, scaled to length 1. */
export function weightedMean(vectors: Float32Array[], weights: number[]): Float32Array {
  const m = new Float32Array(vectors[0]?.length ?? DIM);
  vectors.forEach((v, i) => {
    const w = weights[i] ?? 1;
    for (let d = 0; d < m.length; d++) m[d] = (m[d] as number) + w * (v[d] as number);
  });
  return normalise(m);
}

/** `v` with `mu` taken away, scaled to length 1: a new vector. */
export function centred(v: Float32Array, mu: Float32Array): Float32Array {
  const c = new Float32Array(v.length);
  for (let d = 0; d < v.length; d++) c[d] = (v[d] as number) - (mu[d] as number);
  return normalise(c);
}

/** One byte a number: each number divided by the vector's largest, times 127. */
export function quantise(v: Float32Array): { q: Int8Array; scale: number } {
  let max = 0;
  for (let d = 0; d < v.length; d++) max = Math.max(max, Math.abs(v[d] as number));
  const scale = max > 0 ? max / 127 : 1;
  const q = new Int8Array(v.length);
  for (let d = 0; d < v.length; d++) q[d] = Math.round((v[d] as number) / scale);
  return { q, scale };
}

export function unquantise(q: Int8Array, scale: number): Float32Array {
  const v = new Float32Array(q.length);
  for (let d = 0; d < q.length; d++) v[d] = (q[d] as number) * scale;
  return v;
}

/**
 * The note vectors held for the scan: 8-bit, each with its scale and its length once the vault's
 * average is taken away, which is what lets the average be taken away at scan time exactly:
 * cos(n − μ, q) = (n·q − μ·q) / |n − μ| for a centred, normalised q.
 */
export class NoteTable {
  /** Numbers per vector. */
  readonly dim: number;
  #q = new Int8Array(0);
  #scale = new Float32Array(0);
  #len = new Float32Array(0);
  #paths: (string | null)[] = [];
  #at = new Map<string, number>();
  #free: number[] = [];
  #script = new Uint8Array(0);
  /** The vault's average note of each script (section 3). */
  #mu: Float32Array[] | null = null;

  constructor(dim = DIM) {
    this.dim = dim;
  }

  get size(): number {
    return this.#at.size;
  }

  has(path: string): boolean {
    return this.#at.has(path);
  }

  paths(): string[] {
    return [...this.#at.keys()];
  }

  /** The held vector of a note, as it was stored (not centred). */
  vector(path: string): Float32Array | undefined {
    const i = this.#at.get(path);
    return i === undefined
      ? undefined
      : unquantise(this.#q.subarray(i * this.dim, (i + 1) * this.dim), this.#scale[i] as number);
  }

  set(path: string, q: Int8Array, scale: number, script = 0) {
    if (q.length !== this.dim) throw new Error("A note's vector is the wrong length");
    let i = this.#at.get(path);
    if (i === undefined) {
      i = this.#free.pop() ?? this.#paths.length;
      if (i === this.#paths.length) this.#grow(i + 1);
      this.#paths[i] = path;
      this.#at.set(path, i);
    }
    this.#q.set(q, i * this.dim);
    this.#scale[i] = scale;
    this.#script[i] = script;
    this.#len[i] = this.#mu ? this.#lengthAt(i, this.#mu) : 1;
  }

  delete(path: string) {
    const i = this.#at.get(path);
    if (i === undefined) return;
    this.#at.delete(path);
    this.#paths[i] = null;
    this.#free.push(i);
  }

  rename(from: string, to: string) {
    const i = this.#at.get(from);
    if (i === undefined || this.#at.has(to)) return;
    this.#at.delete(from);
    this.#at.set(to, i);
    this.#paths[i] = to;
  }

  /** Take new averages, one for each script: every note's length is worked out again, in one pass. */
  centreOn(mu: Float32Array[]) {
    this.#mu = mu;
    for (let i = 0; i < this.#paths.length; i++)
      if (this.#paths[i] !== null) this.#len[i] = this.#lengthAt(i, mu);
  }

  /**
   * The `k` notes closest to `q` (centred on the held average, length 1), leaving out `skip`, each
   * with its score: the cosine of the two notes once the average is taken away.
   */
  nearest(
    q: Float32Array,
    k: number,
    skip: (path: string) => boolean,
  ): { path: string; score: number }[] {
    // Each note has its own script's average taken away: μ·q once for each script.
    // The length held in a local, so the scan's inner loop reads no field.
    const dim = this.dim;
    const muq = (this.#mu ?? []).map((mu) => {
      let s = 0;
      for (let d = 0; d < dim; d++) s += (mu[d] as number) * (q[d] as number);
      return s;
    });
    const best: { path: string; score: number }[] = [];
    let floor = -Infinity;
    const data = this.#q;
    for (let i = 0; i < this.#paths.length; i++) {
      const path = this.#paths[i];
      if (path === null || path === undefined) continue;
      const o = i * dim;
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let s3 = 0;
      for (let d = 0; d < dim; d += 4) {
        s0 += (data[o + d] as number) * (q[d] as number);
        s1 += (data[o + d + 1] as number) * (q[d + 1] as number);
        s2 += (data[o + d + 2] as number) * (q[d + 2] as number);
        s3 += (data[o + d + 3] as number) * (q[d + 3] as number);
      }
      const len = this.#len[i] as number;
      const m = muq[this.#script[i] as number] ?? 0;
      const score = len > 0 ? ((s0 + s1 + s2 + s3) * (this.#scale[i] as number) - m) / len : -1;
      if (best.length === k && score <= floor) continue;
      if (skip(path)) continue;
      let at = best.length;
      while (at > 0 && (best[at - 1] as { score: number }).score < score) at--;
      best.splice(at, 0, { path, score });
      if (best.length > k) best.pop();
      if (best.length === k) floor = (best[k - 1] as { score: number }).score;
    }
    return best;
  }

  #lengthAt(i: number, mus: Float32Array[]): number {
    const mu = (mus[this.#script[i] as number] ?? mus[0]) as Float32Array;
    const dim = this.dim;
    const o = i * dim;
    const scale = this.#scale[i] as number;
    let s = 0;
    for (let d = 0; d < dim; d++) {
      const x = (this.#q[o + d] as number) * scale - (mu[d] as number);
      s += x * x;
    }
    return Math.sqrt(s);
  }

  #grow(n: number) {
    if (n * this.dim <= this.#q.length) return;
    const cap = Math.max(n, Math.ceil(this.#paths.length * 1.5), 64);
    const q = new Int8Array(cap * this.dim);
    q.set(this.#q);
    const scale = new Float32Array(cap);
    scale.set(this.#scale);
    const len = new Float32Array(cap);
    len.set(this.#len);
    const script = new Uint8Array(cap);
    script.set(this.#script);
    this.#script = script;
    this.#q = q;
    this.#scale = scale;
    this.#len = len;
  }
}

/** A passage as the rescoring sees it: its vector centred on the average passage, and its line. */
export interface ScoredPassage {
  v: Float32Array;
  line: number;
  text: string;
}

/** How many of the open note's passages, and of each candidate's, the rescoring compares. */
export const OPEN_PASSAGES = 16;
export const CANDIDATE_PASSAGES = 8;

/** The `n` passages closest to a vector. */
export function closest(passages: ScoredPassage[], to: Float32Array, n: number): ScoredPassage[] {
  if (passages.length <= n) return passages;
  return passages
    .map((p) => ({ p, s: dot(p.v, to) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.p);
}

/**
 * A candidate's score against the open note: the average of its two best passage pairs, the two
 * using different passages on both sides, less a little for every passage it had to offer, so a
 * long note does not win by having many to try. Its reason is its passage from the best pair.
 */
export function rescore(
  open: ScoredPassage[],
  candidate: ScoredPassage[],
  candidatePassageCount: number,
  lengthPenalty: number,
): { score: number; reason: ScoredPassage } | null {
  const pairs: { s: number; a: number; b: number }[] = [];
  for (let a = 0; a < open.length; a++)
    for (let b = 0; b < candidate.length; b++)
      pairs.push({ s: dot((open[a] as ScoredPassage).v, (candidate[b] as ScoredPassage).v), a, b });
  if (pairs.length === 0) return null;
  pairs.sort((x, y) => y.s - x.s);
  const first = pairs[0] as { s: number; a: number; b: number };
  const second = pairs.find((p) => p.a !== first.a && p.b !== first.b);
  const score =
    (second ? (first.s + second.s) / 2 : first.s) -
    lengthPenalty * Math.log(Math.max(1, candidatePassageCount));
  return { score, reason: candidate[first.b] as ScoredPassage };
}
