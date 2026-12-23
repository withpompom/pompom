// A small fake of the embedding model, for tests here and in the server: no download, no native code.
import { DIM, normalise } from "./maths.ts";
import type { Embedder } from "./read.ts";

/** Words, and Chinese characters one by one. */
export const words = (text: string) =>
  text.toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? [];

/**
 * A small fake of the model: each word lights a few numbers of its own, and every text leans the
 * same way (as e5's vectors do), so centring has something to take away. Counts its calls.
 * `dim`: bge-m3's 1024 for search by meaning's worker in tests, so Related's move is tested at size.
 */
export function fakeModel(dim = DIM): Embedder & { calls: number; texts: number } {
  const lean = normalise(new Float32Array(dim).map((_, d) => (d % 3 === 0 ? 1 : 0.2)));
  const slot = (w: string, k: number) => {
    let h = 2166136261 ^ k;
    for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return (h >>> 0) % dim;
  };
  const m = {
    reader: "fake-1",
    calls: 0,
    texts: 0,
    count: (t: string) => words(t).length,
    async embed(texts: string[]) {
      m.calls++;
      m.texts += texts.length;
      return texts.map((t) => {
        const v = new Float32Array(dim);
        for (const w of words(t))
          for (let k = 0; k < 3; k++) v[slot(w, k)] = (v[slot(w, k)] as number) + 1;
        normalise(v);
        for (let d = 0; d < dim; d++) v[d] = (v[d] as number) + 3 * (lean[d] as number);
        return normalise(v);
      });
    },
  };
  return m;
}
