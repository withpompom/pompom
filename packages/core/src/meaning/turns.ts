// One model, two kinds of work (docs/search-by-meaning-plan.md, section 8): the worker holds the
// model once for both reading pieces and turning searches into numbers, since holding it twice
// costs more than a gigabyte more. A search goes ahead of reading, and pieces go one at a time, so
// a search waits for one piece at most. A newer search from the same tab replaces its waiting one,
// and a search already made stale is dropped before the model runs. A search is cut to 32 tokens.
import type { Embedder } from "../related/read.ts";

export const SEARCH_TOKENS = 32;

/** The longest start of `text` that is at most `max` tokens, never ending inside a character. */
export function cutToTokens(count: (t: string) => number, text: string, max: number): string {
  if (count(text) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (count(text.slice(0, mid)) <= max) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0 && lo < text.length && /[\uD800-\uDBFF]/.test(text[lo - 1] ?? "")) lo--;
  return text.slice(0, lo).trim();
}

interface Waiting {
  text: string;
  signal?: AbortSignal | undefined;
  resolve: (v: Float32Array | undefined) => void;
  reject: (e: unknown) => void;
}

export class ModelTurns {
  readonly embedder: Embedder;
  /** Searches waiting, by tab, in the order they came. */
  #searches = new Map<string, Waiting>();
  #pieces: Waiting[] = [];
  #busy = false;
  /** How many times the model has run, for tests. */
  runs = 0;

  constructor(embedder: Embedder) {
    this.embedder = embedder;
  }

  /**
   * A search's vector, or undefined when a newer search from the same tab replaced it or it was
   * made stale before its turn.
   */
  search(tab: string, text: string, signal?: AbortSignal): Promise<Float32Array | undefined> {
    return new Promise((resolve, reject) => {
      this.#searches.get(tab)?.resolve(undefined);
      this.#searches.delete(tab);
      this.#searches.set(tab, {
        text: cutToTokens(this.embedder.count, text, SEARCH_TOKENS),
        signal,
        resolve,
        reject,
      });
      void this.#pump();
    });
  }

  /** A piece's vector, after every search waiting now. */
  piece(text: string): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      this.#pieces.push({
        text,
        resolve: (v) => (v ? resolve(v) : reject(new Error("The model gave no vector."))),
        reject,
      });
      void this.#pump();
    });
  }

  /** An embedder for the reader whose every piece takes its turn here. */
  forReader(): Embedder {
    return {
      reader: this.embedder.reader,
      count: this.embedder.count,
      embed: async (texts) => Promise.all(texts.map((t) => this.piece(t))),
    };
  }

  async #pump() {
    if (this.#busy) return;
    this.#busy = true;
    try {
      for (let firstPiece = true; ; firstPiece = false) {
        // The model's run holds the thread (onnxruntime's run is synchronous): a search sent
        // meanwhile is heard only once the loop turns. Let it turn before the next piece is taken,
        // so a search waits for the piece being read and no other (Stream D's heavy-work bench,
        // 15 November 2026: two pieces, about 280 ms, before this).
        if (!firstPiece) await new Promise<void>((r) => setImmediate(r));
        let next: Waiting | undefined;
        const first = this.#searches.entries().next();
        if (!first.done) {
          const [tab, w] = first.value;
          this.#searches.delete(tab);
          if (w.signal?.aborted) {
            w.resolve(undefined);
            continue;
          }
          next = w;
        } else next = this.#pieces.shift();
        if (!next) return;
        try {
          this.runs++;
          const [v] = await this.embedder.embed([next.text]);
          next.resolve(v);
        } catch (e) {
          next.reject(e);
        }
      }
    } finally {
      this.#busy = false;
    }
  }
}
