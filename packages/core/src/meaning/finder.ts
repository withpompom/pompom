// Finding by meaning (docs/search-by-meaning-plan.md, section 8): a search's vector against every
// piece's, in two passes. In memory each piece is one bit a number (whether it is above zero) and
// its note, so 780,000 pieces take about 100 MB. The first pass counts, for every piece, the bits
// that differ from the search's; the best 1 in 200 of the pieces, and at least 400, are then scored
// exactly from their 8-bit vectors, and a note's score is its best piece's. Step 1 measured that the
// plain vectors' bits keep 1,491 of 1,500 answers, and 40 ms at 780,000 pieces.

/** At least this many pieces are scored exactly. */
export const EXACT_AT_LEAST = 400;
/** And at least this share of all pieces. */
export const EXACT_SHARE = 1 / 200;

export interface Found {
  path: string;
  score: number;
  /** The matched piece's index in its note. */
  idx: number;
}

/** Bits set in each byte value. */
const POP = new Uint8Array(256);
for (let i = 0; i < 256; i++) POP[i] = (i & 1) + (POP[i >> 1] as number);

/** One bit a number, eight to a byte: whether each number is above zero. */
export function signBits(v: Float32Array | Int8Array, into = new Uint8Array(v.length >> 3)) {
  into.fill(0);
  for (let d = 0; d < v.length; d++)
    if ((v[d] as number) > 0) into[d >> 3] = (into[d >> 3] as number) | (1 << (d & 7));
  return into;
}

/** A piece's 8-bit vector, fetched for the exact pass when the finder does not hold it. */
export type ExactVector = (
  path: string,
  idx: number,
) => { q: Int8Array; scale: number } | undefined;

export class Finder {
  readonly dim: number;
  /** Where the exact pass gets a piece's 8-bit vector; without it, the finder holds them all. */
  readonly #exact: ExactVector | undefined;
  #bytes: number;
  #bits = new Uint8Array(0);
  #q = new Int8Array(0);
  #scale = new Float32Array(0);
  #note = new Int32Array(0);
  #idx = new Int32Array(0);
  #n = 0;
  #paths: string[] = [];
  #pathIds = new Map<string, number>();
  /** Pieces whose note is gone are skipped until the table is built again. */
  #gone = new Set<number>();
  /** Pieces in the table for each note, and how many of the table's belong to notes gone. */
  #perNote: number[] = [];
  #goneN = 0;

  /**
   * `exact`: the 8-bit vectors stay in `meaning.db` and only the shortlist's are fetched, so memory
   * is the sign bits and notes alone, about 140 bytes a piece (section 8's 105 MB at 780,000).
   */
  constructor(dim: number, o: { exact?: ExactVector } = {}) {
    if (dim % 8) throw new Error("A vector's length must be a multiple of 8.");
    this.dim = dim;
    this.#bytes = dim >> 3;
    this.#exact = o.exact;
  }

  get size() {
    return this.#n - this.#goneN;
  }

  #grow(need: number) {
    if (need <= this.#note.length) return;
    const cap = Math.max(need, this.#note.length * 2, 1024);
    const bits = new Uint8Array(cap * this.#bytes);
    bits.set(this.#bits);
    const q = new Int8Array(this.#exact ? 0 : cap * this.dim);
    if (!this.#exact) q.set(this.#q);
    const scale = new Float32Array(cap);
    scale.set(this.#scale);
    const note = new Int32Array(cap);
    note.set(this.#note);
    const idx = new Int32Array(cap);
    idx.set(this.#idx);
    this.#bits = bits;
    this.#q = q;
    this.#scale = scale;
    this.#note = note;
    this.#idx = idx;
  }

  /** Add one piece of a note. A note read again is first `remove`d. */
  add(path: string, idx: number, q: Int8Array, scale: number) {
    if (q.length !== this.dim) throw new Error("This piece is from another model.");
    let id = this.#pathIds.get(path);
    if (id === undefined || this.#gone.has(id)) {
      id = this.#paths.length;
      this.#paths.push(path);
      this.#perNote.push(0);
      this.#pathIds.set(path, id);
    }
    this.#perNote[id] = (this.#perNote[id] as number) + 1;
    this.#grow(this.#n + 1);
    const i = this.#n++;
    if (!this.#exact) this.#q.set(q, i * this.dim);
    signBits(q, this.#bits.subarray(i * this.#bytes, (i + 1) * this.#bytes));
    this.#scale[i] = scale;
    this.#note[i] = id;
    this.#idx[i] = idx;
  }

  /** A note gone or about to be read again: its pieces are no longer found. */
  remove(path: string) {
    const id = this.#pathIds.get(path);
    if (id === undefined) return;
    this.#gone.add(id);
    this.#goneN += this.#perNote[id] as number;
    this.#pathIds.delete(path);
    // Once a fifth of the table is pieces of notes gone, the table is built again without them.
    if (this.#goneN * 5 > this.#n) this.#compact();
  }

  #compact() {
    let w = 0;
    const B = this.#bytes;
    // Notes numbered afresh, so the names of notes gone do not pile up.
    const renumber = new Map<number, number>();
    const paths: string[] = [];
    const perNote: number[] = [];
    for (let i = 0; i < this.#n; i++) {
      const old = this.#note[i] as number;
      if (this.#gone.has(old)) continue;
      let id = renumber.get(old);
      if (id === undefined) {
        id = paths.length;
        renumber.set(old, id);
        paths.push(this.#paths[old] as string);
        perNote.push(0);
      }
      perNote[id] = (perNote[id] as number) + 1;
      if (w !== i) {
        this.#bits.copyWithin(w * B, i * B, (i + 1) * B);
        if (!this.#exact) this.#q.copyWithin(w * this.dim, i * this.dim, (i + 1) * this.dim);
        this.#scale[w] = this.#scale[i] as number;
        this.#idx[w] = this.#idx[i] as number;
      }
      this.#note[w] = id;
      w++;
    }
    this.#n = w;
    this.#paths = paths;
    this.#perNote = perNote;
    this.#pathIds = new Map(paths.map((p, i) => [p, i]));
    this.#gone.clear();
    this.#goneN = 0;
  }

  /**
   * The notes nearest a search's vector (length 1), best first, each by its best piece. `skip`:
   * notes left out before the first pass (those text search found), so they never fill the
   * shortlist that the exact pass scores.
   */
  find(v: Float32Array, limit = 20, skip: Iterable<string> = []): Found[] {
    if (v.length !== this.dim) throw new Error("This search is from another model.");
    const n = this.#n;
    if (n === 0) return [];
    const out = new Set(this.#gone);
    for (const p of skip) {
      const id = this.#pathIds.get(p);
      if (id !== undefined) out.add(id);
    }
    const want = signBits(v);
    // First pass: differing bits, kept as a count of pieces at each distance, to find the cut.
    const dist = new Uint16Array(n);
    const byDist = new Uint32Array(this.dim + 1);
    const B = this.#bytes;
    for (let i = 0; i < n; i++) {
      if (out.has(this.#note[i] as number)) {
        dist[i] = this.dim + 1;
        continue;
      }
      let d = 0;
      const o = i * B;
      for (let b = 0; b < B; b++)
        d += POP[(this.#bits[o + b] as number) ^ (want[b] as number)] as number;
      dist[i] = d;
      byDist[d] = (byDist[d] as number) + 1;
    }
    const live = byDist.reduce((a, b) => a + b, 0);
    if (live === 0) return [];
    const keep = Math.min(live, Math.max(EXACT_AT_LEAST, Math.ceil(live * EXACT_SHARE)));
    let cut = 0;
    for (let seen = 0; cut <= this.dim; cut++) {
      seen += byDist[cut] as number;
      if (seen >= keep) break;
    }
    // Second pass: exact scores for the pieces within the cut, a note's score its best piece's.
    const best = new Map<number, { score: number; idx: number }>();
    for (let i = 0; i < n; i++) {
      if ((dist[i] as number) > cut) continue;
      const id = this.#note[i] as number;
      let s = 0;
      if (this.#exact) {
        const e = this.#exact(this.#paths[id] as string, this.#idx[i] as number);
        // Gone from the file since (the note read again): left out until the finder hears.
        if (!e || e.q.length !== this.dim) continue;
        for (let d = 0; d < this.dim; d++) s += (e.q[d] as number) * (v[d] as number);
        s *= e.scale;
      } else {
        const o = i * this.dim;
        for (let d = 0; d < this.dim; d++) s += (this.#q[o + d] as number) * (v[d] as number);
        s *= this.#scale[i] as number;
      }
      const had = best.get(id);
      if (!had || s > had.score) best.set(id, { score: s, idx: this.#idx[i] as number });
    }
    return [...best]
      .map(([id, b]) => ({ path: this.#paths[id] as string, score: b.score, idx: b.idx }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
