// Reading notes into vectors (docs/related-notes-plan.md, sections 3 and 5): only passages whose
// hash this reader has not seen go to the model; a note's vector is the length-weighted average of
// its passages'. The model itself is behind `Embedder`, so core holds no native code and tests use
// a small fake.

import { createHash } from "node:crypto";
import { parseNote } from "../markdown/parse.ts";
import { withoutCodes } from "../tasks/shown-words.ts";
import { DIM, quantise, unquantise, weightedMean } from "./maths.ts";
import { type Count, passagesOf, SCRIPTS } from "./passages.ts";
import { type NoteRow, type Stats, scriptOfRow, type VectorStore } from "./store.ts";

/** The model, as related notes uses it. */
export interface Embedder {
  /** The reader's version: model, runner, pooling and prefix. Vectors are kept per version. */
  reader: string;
  count: Count;
  /** Each text's vector, length 1, in order. */
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Passages sent to the model at once. */
export const BATCH = 8;

export const textHash = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

/**
 * Read one note: its passages, any not read before through the model, its vector. Returns the row
 * written, or undefined when the note holds nothing to read (its row, if any, is removed).
 * `between` runs after each batch, so the caller can pause for typing.
 */
export async function readNote(
  store: VectorStore,
  gen: number,
  embedder: Embedder,
  path: string,
  text: string,
  between: () => Promise<void> = async () => {},
): Promise<NoteRow | undefined> {
  const passages = passagesOf(parseNote(path, text), embedder.count);
  if (passages.length === 0) {
    store.deleteNote(gen, path);
    return undefined;
  }
  const known = store.passages(
    embedder.reader,
    passages.map((p) => p.hash),
  );
  const missing = [
    ...new Map(passages.filter((p) => !known.has(p.hash)).map((p) => [p.hash, p])).values(),
  ];
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const vecs = await embedder.embed(batch.map((p) => p.text));
    if (vecs.length !== batch.length) throw new Error("The model gave the wrong number of vectors");
    store.putPassages(
      embedder.reader,
      batch.map((p, j) => ({ hash: p.hash, vec: vecs[j] as Float32Array })),
    );
    batch.forEach((p, j) => {
      known.set(p.hash, vecs[j] as Float32Array);
    });
    await between();
  }
  const vector = weightedMean(
    passages.map((p) => known.get(p.hash) as Float32Array),
    passages.map((p) => p.tokens),
  );
  const { q, scale } = quantise(vector);
  const row: Omit<NoteRow, "script"> = {
    path,
    textHash: textHash(text),
    passages: passages.map((p) => ({
      hash: p.hash,
      line: p.line,
      tokens: p.tokens,
      preview: preview(p.first),
      script: p.script,
    })),
    q,
    scale,
  };
  store.putNote(gen, row);
  return { ...row, script: scriptOfRow(row.passages) };
}

/** The first words of a passage, for the reason a related note is shown. */
/** A passage's first words, cut after its codes are taken out, so none is left half cut. */
const preview = (text: string) => {
  const words = withoutCodes(text);
  return words.length > 160 ? `${words.slice(0, 159)}…` : words;
};

/** A script's own average needs this many notes (or passages); fewer take the whole vault's. */
export const MIN_PER_SCRIPT = 10;

/**
 * A note read for one answer only, nothing written: for a terminal with no server running, when
 * the note changed since it was last read (plan, section 5, Headless). Passages already read are
 * taken from `known`; the rest go through the model. Returns the note's row and the new passages'
 * vectors.
 */
export async function noteInMemory(
  embedder: Embedder,
  known: (hashes: string[]) => Map<string, Float32Array>,
  path: string,
  text: string,
): Promise<{ row: NoteRow; vectors: Map<string, Float32Array> } | undefined> {
  const passages = passagesOf(parseNote(path, text), embedder.count);
  if (passages.length === 0) return undefined;
  const have = known(passages.map((p) => p.hash));
  const fresh = new Map<string, Float32Array>();
  const missing = passages.filter((p) => !have.has(p.hash));
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const vecs = await embedder.embed(batch.map((p) => p.text));
    batch.forEach((p, j) => {
      fresh.set(p.hash, vecs[j] as Float32Array);
    });
  }
  const vec = (h: string) => (have.get(h) ?? fresh.get(h)) as Float32Array;
  const { q, scale } = quantise(
    weightedMean(
      passages.map((p) => vec(p.hash)),
      passages.map((p) => p.tokens),
    ),
  );
  const listed = passages.map((p) => ({
    hash: p.hash,
    line: p.line,
    tokens: p.tokens,
    preview: preview(p.first),
    script: p.script,
  }));
  return {
    row: {
      path,
      textHash: textHash(text),
      passages: listed,
      q,
      scale,
      script: scriptOfRow(listed),
    },
    vectors: fresh,
  };
}

/** Notes read before stats are worked out, and the growth that works them out again. */
export const FIRST_STATS_AT = 30;
export const STATS_GROWTH = 1.2;

/**
 * The vault's averages and the spread of scores between unrelated notes, worked out together.
 * `score` is the rescoring of one note against another, so the threshold is measured on the same
 * scale it is applied to. Pairs are drawn at random but from a fixed seed, so a rebuild gives the
 * same lists.
 */
export function workOutStats(
  store: VectorStore,
  gen: number,
  reader: string,
  version: number,
  score: PairScore,
  pairs = 2000,
): Stats | undefined {
  const steps = statsSteps(store, gen, reader, version, score, pairs);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

type PairScore = (
  a: NoteRow,
  b: NoteRow,
  vectors: (hashes: string[]) => Map<string, Float32Array>,
  s: Pick<Stats, "mu" | "muPassage">,
) => { score: number } | null;

/** Pairs scored between giving way, when the stats are worked out in steps. */
export const STATS_STEP = 50;

/**
 * The stats worked out in steps that give way between them (docs/search-by-meaning-plan.md, step
 * 9, part 3), so a search in the same worker waits for one step at most. `recipe` names what the
 * scores depend on beyond the vectors (the length penalty), so a change to it works them out again.
 */
export async function workOutStatsInSteps(
  store: VectorStore,
  gen: number,
  reader: string,
  version: number,
  score: PairScore,
  recipe: string,
  pairs = 2000,
): Promise<Stats | undefined> {
  const steps = statsSteps(store, gen, reader, version, score, pairs);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value && { ...r.value, recipe };
    await new Promise((go) => setImmediate(go));
  }
}

function* statsSteps(
  store: VectorStore,
  gen: number,
  reader: string,
  version: number,
  score: PairScore,
  pairs: number,
): Generator<void, Stats | undefined> {
  // Read a page at a time, never all rows at once: at 1024 numbers and 100,000 notes they would be
  // hundreds of megabytes, and a page leaves the connection free for writes between steps.
  const pages = function* () {
    let after = "";
    for (;;) {
      const page = store.notesPage(gen, after, 1000);
      if (page.length === 0) return;
      yield page;
      after = (page[page.length - 1] as NoteRow).path;
    }
  };
  // First the paths and scripts, then each script's average note; a script with few notes takes
  // the whole vault's. The arithmetic is the one used when all rows were held, in the same order.
  const paths: string[] = [];
  const perScript = new Array<number>(SCRIPTS).fill(0);
  const listed: NoteRow["passages"] = [];
  let dim = 0;
  for (const page of pages()) {
    for (const r of page) {
      paths.push(r.path);
      perScript[r.script] = (perScript[r.script] as number) + 1;
      dim = r.q.length;
      // The average passage of each script, from up to 20,000 of them.
      for (const p of r.passages) if (listed.length < 20_000) listed.push(p);
    }
    yield;
  }
  if (paths.length < FIRST_STATS_AT) return undefined;
  const whole = new Float32Array(dim || DIM);
  const own = Array.from({ length: SCRIPTS }, () => new Float32Array(dim || DIM));
  for (const page of pages()) {
    for (const r of page) {
      const v = unquantise(r.q, r.scale);
      const m = own[r.script] as Float32Array;
      const n = perScript[r.script] as number;
      for (let d = 0; d < whole.length; d++) {
        whole[d] = (whole[d] as number) + (v[d] as number) / paths.length;
        m[d] = (m[d] as number) + (v[d] as number) / n;
      }
    }
    yield;
  }
  const mu = own.map((m, g) => ((perScript[g] as number) >= MIN_PER_SCRIPT ? m : whole));
  // The average passage of each script, read a thousand at a time with a step between: at 1024
  // numbers 20,000 passages held at once would be 80 MB (Claude review). The same sums in the same
  // order as when all were held: first how many there are, then the sums.
  const CHUNK = 1000;
  const chunks = function* () {
    for (let i = 0; i < listed.length; i += CHUNK) {
      const part = listed.slice(i, i + CHUNK);
      yield {
        part,
        vecs: store.passages(
          reader,
          part.map((p) => p.hash),
        ),
      };
    }
  };
  const distinct = new Set<string>();
  const perScriptP = new Array<number>(SCRIPTS).fill(0);
  for (const { part, vecs } of chunks()) {
    for (const p of part)
      if (vecs.has(p.hash)) {
        distinct.add(p.hash);
        perScriptP[p.script] = (perScriptP[p.script] as number) + 1;
      }
    yield;
  }
  const pdim = dim || DIM;
  const wholeP = new Float32Array(pdim);
  const ownP = Array.from({ length: SCRIPTS }, () => new Float32Array(pdim));
  const summed = new Set<string>();
  for (const { part, vecs } of chunks()) {
    for (const p of part) {
      const v = vecs.get(p.hash);
      if (!v) continue;
      // The whole vault's average counts each passage once, in the order first met.
      if (!summed.has(p.hash)) {
        summed.add(p.hash);
        for (let d = 0; d < pdim; d++)
          wholeP[d] = (wholeP[d] as number) + (v[d] as number) / distinct.size;
      }
      const m = ownP[p.script] as Float32Array;
      const n = perScriptP[p.script] as number;
      for (let d = 0; d < pdim; d++) m[d] = (m[d] as number) + (v[d] as number) / n;
    }
    yield;
  }
  const muPassage = ownP.map((m, g) => ((perScriptP[g] as number) >= MIN_PER_SCRIPT ? m : wholeP));
  let seed = 0x2f6b;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const scores: number[] = [];
  const s = { mu, muPassage };
  const vectors = (hashes: string[]) => store.passages(reader, hashes);
  yield;
  for (let i = 0; i < pairs; i++) {
    if (i > 0 && i % STATS_STEP === 0) yield;
    const pa = paths[Math.floor(rand() * paths.length)] as string;
    const pb = paths[Math.floor(rand() * paths.length)] as string;
    if (pa === pb) continue;
    // A note removed between steps is passed over.
    const a = store.note(gen, pa);
    const b = store.note(gen, pb);
    if (!a || !b) continue;
    const r = score(a, b, vectors, s);
    if (r) scores.push(r.score);
  }
  const mean = scores.reduce((x, y) => x + y, 0) / Math.max(1, scores.length);
  const sd = Math.sqrt(
    scores.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, scores.length),
  );
  return { version, mu, muPassage, mean, sd, notes: paths.length };
}
