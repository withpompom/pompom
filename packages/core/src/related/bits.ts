// The finder's table at bge-m3's 1024 numbers (docs/search-by-meaning-plan.md, step 9, part 4): the
// 8-bit table of 100,000 notes would be about 103 MB and its scan about 63 ms, over both gates, so
// the finder holds one bit a number instead, the sign of each note's centred vector (13 MB), finds a
// shortlist of 5% of the vault (at least 200) by how many signs differ, and rescores the shortlist
// exactly from the 8-bit rows on disk, read by a narrow query on the key. Measured in step 9b: the
// shortlist holds 100% of the full-precision best 5 at 7,804 notes, 22.6 ms a request warm at
// 100,000 notes, 34.6 ms at worst.
import { centred, dot, unquantise } from "./maths.ts";

/** What every table the finder scans offers: e5-small's `NoteTable` and this one. */
export interface NearTable {
  readonly size: number;
  has(path: string): boolean;
  set(path: string, q: Int8Array, scale: number, script?: number): void;
  delete(path: string): void;
  rename(from: string, to: string): void;
  centreOn(mu: Float32Array[]): void;
  nearest(
    q: Float32Array,
    k: number,
    skip: (path: string) => boolean,
  ): { path: string; score: number }[];
}

/** The shortlist: 5% of the vault, at least 200 (step 9b's verdict). */
export const SHORTLIST_SHARE = 0.05;
export const SHORTLIST_MIN = 200;

export const shortlistSize = (notes: number) =>
  Math.max(SHORTLIST_MIN, Math.ceil(SHORTLIST_SHARE * notes));

/** A note's 8-bit vector, as the store keeps it. */
export interface Row8 {
  q: Int8Array;
  scale: number;
}

export interface BitSource {
  /** These notes' 8-bit rows, by a narrow query on the key. */
  rowsOf(paths: string[]): Map<string, Row8>;
  /** Every note's row, for working the bits out again from new averages. */
  rows(): Iterable<Row8 & { path: string }>;
}

function signBits(v: Float32Array, out: Uint32Array, at: number, words: number) {
  for (let w = 0; w < words; w++) {
    let x = 0;
    const o = w * 32;
    for (let b = 0; b < 32; b++) if ((v[o + b] as number) > 0) x |= 1 << b;
    out[at + w] = x >>> 0;
  }
}

function pop(x: number) {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export class BitTable implements NearTable {
  readonly dim: number;
  readonly #words: number;
  readonly #src: BitSource;
  #bits = new Uint32Array(0);
  #script = new Uint8Array(0);
  /** Set before the averages were known: its bits wait for `centreOn`. */
  #blank = new Uint8Array(0);
  #paths: (string | null)[] = [];
  #at = new Map<string, number>();
  #free: number[] = [];
  #mu: Float32Array[] | null = null;
  /** While new bits are worked out in steps: the notes set meanwhile, worked out again after. */
  #touched: Set<string> | null = null;
  /** Bumped by each working out in steps: an older one still running gives up (Claude review). */
  #run = 0;

  constructor(dim: number, src: BitSource) {
    if (dim % 32 !== 0) throw new Error("A vector's length must be a multiple of 32");
    this.dim = dim;
    this.#words = dim / 32;
    this.#src = src;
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

  set(path: string, q: Int8Array, scale: number, script = 0) {
    if (q.length !== this.dim) throw new Error("A note's vector is the wrong length");
    let i = this.#at.get(path);
    if (i === undefined) {
      i = this.#free.pop() ?? this.#paths.length;
      if (i === this.#paths.length) this.#grow(i + 1);
      this.#paths[i] = path;
      this.#at.set(path, i);
    }
    this.#script[i] = script;
    this.#touched?.add(path);
    this.#put(i, q, scale);
  }

  #put(i: number, q: Int8Array, scale: number) {
    const mu = this.#mu;
    if (!mu) {
      this.#blank[i] = 1;
      return;
    }
    const m = (mu[this.#script[i] as number] ?? mu[0]) as Float32Array;
    signBits(centred(unquantise(q, scale), m), this.#bits, i * this.#words, this.#words);
    this.#blank[i] = 0;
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
    this.#touched?.add(to);
  }

  /** New averages: every note's bits worked out again from its row on disk, in one pass. */
  centreOn(mu: Float32Array[]) {
    this.#mu = mu;
    if (this.size === 0) return;
    for (const r of this.#src.rows()) {
      const i = this.#at.get(r.path);
      if (i !== undefined) this.#put(i, r.q, r.scale);
    }
  }

  /**
   * New averages worked out in steps that give way between them (part 3: not on a search's way),
   * the old bits answering meanwhile. A note set during the steps is worked out again at the end.
   */
  async centreOnInSteps(
    mu: Float32Array[],
    pages: () => AsyncIterable<(Row8 & { path: string })[]>,
  ): Promise<boolean> {
    const run = ++this.#run;
    const bits = new Uint32Array(this.#bits.length);
    const touched = new Set<string>();
    this.#touched = touched;
    try {
      for await (const page of pages()) {
        // A newer working out began: this one's averages are already old.
        if (run !== this.#run) return false;
        for (const r of page) {
          const i = this.#at.get(r.path);
          if (i === undefined || i * this.#words >= bits.length) continue;
          const m = (mu[this.#script[i] as number] ?? mu[0]) as Float32Array;
          signBits(centred(unquantise(r.q, r.scale), m), bits, i * this.#words, this.#words);
        }
      }
      if (run !== this.#run) return false;
    } finally {
      if (run === this.#run) this.#touched = null;
    }
    // Swapped in at once: the table grown meanwhile keeps its new rows, worked out below.
    this.#bits.set(bits.subarray(0, Math.min(bits.length, this.#bits.length)));
    this.#mu = mu;
    this.#blank.fill(0);
    const again = this.#src.rowsOf([...touched, ...this.#grownSince(bits.length)]);
    for (const [path, r] of again) {
      const i = this.#at.get(path);
      if (i !== undefined) this.#put(i, r.q, r.scale);
    }
    return true;
  }

  #grownSince(len: number): string[] {
    const out: string[] = [];
    for (let i = len / this.#words; i < this.#paths.length; i++) {
      const p = this.#paths[i];
      if (p) out.push(p);
    }
    return out;
  }

  nearest(
    q: Float32Array,
    k: number,
    skip: (path: string) => boolean,
  ): { path: string; score: number }[] {
    const mu = this.#mu;
    if (!mu) return [];
    const words = this.#words;
    const qb = new Uint32Array(words);
    signBits(q, qb, 0, words);
    const n = this.#paths.length;
    const dist = new Uint16Array(n);
    const hist = new Uint32Array(this.dim + 2);
    const bits = this.#bits;
    for (let i = 0; i < n; i++) {
      if (this.#paths[i] === null || this.#blank[i]) {
        dist[i] = this.dim + 1;
        // Counted, so the slots left out are never taken for filled ones (Codex review).
        hist[this.dim + 1] = (hist[this.dim + 1] as number) + 1;
        continue;
      }
      let s = 0;
      const o = i * words;
      for (let w = 0; w < words; w++) s += pop(((bits[o + w] as number) ^ (qb[w] as number)) >>> 0);
      dist[i] = s;
      hist[s] = (hist[s] as number) + 1;
    }
    // A counting sort by distance, then the nearest taken in order, skipping what is left out.
    const start = new Uint32Array(this.dim + 2);
    for (let d = 1; d <= this.dim + 1; d++)
      start[d] = (start[d - 1] as number) + (hist[d - 1] as number);
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const d = dist[i] as number;
      if (d > this.dim) continue;
      order[start[d] as number] = i;
      start[d] = (start[d] as number) + 1;
    }
    const counted = n - (hist[this.dim + 1] as number);
    const want = shortlistSize(this.size);
    const short: string[] = [];
    const scripts = new Map<string, number>();
    for (let j = 0; j < counted && short.length < want; j++) {
      const i = order[j] as number;
      const path = this.#paths[i];
      if (!path || skip(path)) continue;
      short.push(path);
      scripts.set(path, this.#script[i] as number);
    }
    // Rescored exactly, from the 8-bit rows on disk: the cosine once each script's average is gone.
    const rows = this.#src.rowsOf(short);
    const best: { path: string; score: number }[] = [];
    for (const path of short) {
      const r = rows.get(path);
      if (!r) continue;
      const m = (mu[scripts.get(path) as number] ?? mu[0]) as Float32Array;
      best.push({ path, score: dot(centred(unquantise(r.q, r.scale), m), q) });
    }
    return best.sort((a, b) => b.score - a.score).slice(0, k);
  }

  #grow(n: number) {
    if (n <= this.#script.length) return;
    const cap = Math.max(n, Math.ceil(this.#paths.length * 1.5), 64);
    const bits = new Uint32Array(cap * this.#words);
    bits.set(this.#bits);
    const script = new Uint8Array(cap);
    script.set(this.#script);
    const blank = new Uint8Array(cap);
    blank.set(this.#blank);
    this.#bits = bits;
    this.#script = script;
    this.#blank = blank;
  }
}
