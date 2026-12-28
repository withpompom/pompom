// Related notes made from search by meaning's pieces (docs/search-by-meaning-plan.md, step 9): once
// bge-m3 has read a note's pieces, its Related row needs nothing more through the model. A passage's
// vector is the mean of its pieces' 8-bit vectors weighted by their tokens, kept in 8 bits as the
// pieces are; the note's vector is the mean of its covered passages' weighted by their tokens, as
// `readNote` makes it from passages read directly. Measured against passages read directly in step
// 9b (the plan's "Step 9b's first results" and "at size").

import { createHash } from "node:crypto";
import { MAX_PIECES, type PassageFacts, PIECE_TOKENS } from "../meaning/pieces.ts";
import type { MeaningStore } from "../meaning/store.ts";
import { withoutCodes } from "../tasks/shown-words.ts";
import { LENGTH_PENALTY, scorePair } from "./find.ts";
import { quantise, unquantise, weightedMean } from "./maths.ts";
import { FIRST_STATS_AT, STATS_GROWTH, workOutStatsInSteps } from "./read.ts";
import { type ReaderEvent, readable, STATS_CHURN } from "./reader.ts";
import { type NoteRow, scriptOfRow, type VectorStore } from "./store.ts";

/** How a passage's vector is made from its pieces: part of the reader's version and its identity. */
export const PIECES_MEAN = "pieces-mean-1";

/**
 * The version of Related's generation made from this meaning model's pieces: the meaning
 * embedder's own (model, runner, pooling) and the cutting rules, so vectors from different runners
 * or cuts are never mixed (part 3). The strictness and the length penalty stay out of it.
 */
export function piecesReader(meaningModel: string): string {
  return `${meaningModel}|pieces ${PIECE_TOKENS}/${MAX_PIECES}|${PIECES_MEAN}`;
}

/** True for the version of a Related generation made from pieces. */
export const isPiecesReader = (reader: string) => reader.endsWith(`|${PIECES_MEAN}`);

/** A passage's identity: its pieces' hashes in order, with the recipe (part 3). */
export const passageHash = (pieceHashes: string[]) =>
  createHash("sha256")
    .update(`${PIECES_MEAN}\n${pieceHashes.join("\n")}`)
    .digest("hex")
    .slice(0, 32);

/** A passage's first words, cut after its codes are taken out, so none is left half cut. */
const preview = (text: string) => {
  const words = withoutCodes(text);
  return words.length > 160 ? `${words.slice(0, 159)}…` : words;
};

export interface NoteFromPieces {
  textHash: string;
  facts: PassageFacts[];
  pieces: {
    passage: number;
    tokens: number;
    hash: string;
    q: Int8Array | null;
    scale: number | null;
  }[];
}

/**
 * A note's Related row and its passages' vectors, from its pieces. `"unread"` while any piece of a
 * covered passage has no vector yet; `null` when no passage is covered (the note needs no row).
 */
export function rowFromPieces(
  path: string,
  n: NoteFromPieces,
):
  | { row: Omit<NoteRow, "script">; vectors: { hash: string; vec: Float32Array }[] }
  | null
  | "unread" {
  const byPassage = new Map<number, NoteFromPieces["pieces"]>();
  for (const p of n.pieces) {
    const own = byPassage.get(p.passage);
    if (own) own.push(p);
    else byPassage.set(p.passage, [p]);
  }
  const listed: NoteRow["passages"] = [];
  const vectors: { hash: string; vec: Float32Array }[] = [];
  const weights: number[] = [];
  for (const [i, f] of n.facts.entries()) {
    if (!f.covered) continue;
    const own = byPassage.get(i) ?? [];
    if (own.length === 0) continue;
    if (own.some((p) => !p.q || p.scale === null)) return "unread";
    const mean = weightedMean(
      own.map((p) => unquantise(p.q as Int8Array, p.scale as number)),
      own.map((p) => p.tokens),
    );
    // Kept in 8 bits, as search keeps its pieces (part 2): the numbers Related scores are these.
    const { q, scale } = quantise(mean);
    const vec = unquantise(q, scale);
    const hash = passageHash(own.map((p) => p.hash));
    vectors.push({ hash, vec });
    weights.push(f.tokens);
    listed.push({
      hash,
      line: f.line,
      tokens: f.tokens,
      preview: preview(f.first),
      script: f.script,
    });
  }
  if (listed.length === 0) return null;
  const { q, scale } = quantise(
    weightedMean(
      vectors.map((v) => v.vec),
      weights,
    ),
  );
  return { row: { path, textHash: n.textHash, passages: listed, q, scale }, vectors };
}

/** What the scores depend on beyond the vectors: the stats are worked out again when it changes. */
export const STATS_RECIPE = `penalty ${LENGTH_PENALTY}|rescore 1`;

export interface PiecesWriterOptions {
  store: VectorStore;
  meaning: MeaningStore;
  /** The meaning generation the pieces are read into. */
  meaningGen: number;
  /** The meaning embedder's reader (model, runner, pooling). */
  model: string;
  /** Numbers per vector: bge-m3's 1024 (the tests' fake model, its own). */
  dim: number;
  /** Told of each row written or removed, the stats and completion, for Related's finder. */
  post?: (e: ReaderEvent) => void;
}

/**
 * The writer of Related's generation made from pieces (step 9, part 3), run by the meaning reader
 * right after a note's pieces: it holds `vectors-lock.db`, taken before `meaning-lock.db`.
 */
export class PiecesWriter {
  readonly gen: number;
  readonly reader: string;
  readonly o: PiecesWriterOptions;
  #churn = 0;
  /** During a pass over the vault: each row's text hash, read once (Claude review). */
  #pass: Map<string, string> | null = null;
  #stats: Promise<void> | null = null;
  #statsAgain = false;

  constructor(o: PiecesWriterOptions) {
    this.o = o;
    this.reader = piecesReader(o.model);
    this.gen = o.store.readingGen(this.reader, o.dim);
  }

  /**
   * True when the note's row is current for this text: its row was made from it, or it is known to
   * need none (not a note Related lists, or no covered passage), so a pass never reads again a note
   * that wants no row and always writes a row that is missing (a crash between the two files).
   */
  current(path: string, textHash: string): boolean {
    if (!readable(path)) return true;
    const had = this.#pass ? this.#pass.get(path) : this.o.store.textHashOf(this.gen, path);
    if (had === textHash) return true;
    // A row made from older text is never current, even for a note that now needs none: it goes
    // (a crash after meaning.db took the emptied note, before its old row went; Codex review).
    if (had !== undefined) return false;
    const n = this.o.meaning.passagesOf(this.o.meaningGen, path);
    return n?.textHash === textHash && rowFromPieces(path, n) === null;
  }

  /** A pass over the vault begins: the rows' text hashes read once, kept current by the writes. */
  beginPass() {
    this.#pass = this.o.store.readFrom(this.gen);
  }

  endPass() {
    this.#pass = null;
  }

  /**
   * The note's row from its pieces, written or removed. `"unread"` while some piece has no vector
   * (the row waits; the note keeps its old row, if any, until then).
   */
  note(path: string): "row" | "none" | "unread" {
    if (!readable(path)) return "none";
    const n = this.o.meaning.passagesOf(this.o.meaningGen, path);
    if (!n) {
      this.gone(path);
      return "none";
    }
    const made = rowFromPieces(path, n);
    if (made === "unread") return "unread";
    if (made === null) {
      this.gone(path);
      return "none";
    }
    const { store } = this.o;
    store.db.transaction(() => {
      store.putPassages(this.reader, made.vectors);
      store.putNote(this.gen, made.row);
    })();
    this.#pass?.set(path, made.row.textHash);
    this.#churn++;
    const script = scriptOfRow(made.row.passages);
    this.o.post?.({
      type: "vector",
      gen: this.gen,
      path,
      q: made.row.q,
      scale: made.row.scale,
      script,
    });
    this.#due(false);
    return "row";
  }

  gone(path: string) {
    if (!this.o.store.note(this.gen, path)) return;
    this.o.store.deleteNote(this.gen, path);
    this.#pass?.delete(path);
    this.#churn++;
    this.o.post?.({ type: "gone", gen: this.gen, path });
    this.#due(false);
  }

  /**
   * Every note Related lists has its row, or needs none: this generation answers from now on, and
   * e5-small's goes (part 5). Its stats are worked out first.
   */
  async complete() {
    if (this.o.store.isComplete(this.gen)) return;
    await this.stats(true);
    this.o.store.complete(this.gen, { otherReaders: true });
    this.o.post?.({ type: "complete", gen: this.gen });
  }

  /** Resolves once stats being worked out are done. */
  async stats(force = false): Promise<void> {
    this.#due(force);
    while (this.#stats) await this.#stats;
  }

  #due(force: boolean) {
    const { store } = this.o;
    // Closed while stats were worked out (a shutdown, a generation let go): nothing more is due,
    // and asking the closed file would throw where nothing waits (the Windows suite, 13 November).
    if (!store.open) return;
    const count = store.count(this.gen);
    const last = store.stats(this.gen);
    const due = last
      ? last.recipe !== STATS_RECIPE ||
        count >= last.notes * STATS_GROWTH ||
        this.#churn >= STATS_CHURN * Math.max(count, 1)
      : count >= FIRST_STATS_AT;
    if (!due && !(force && count >= FIRST_STATS_AT)) return;
    if (this.#stats) {
      this.#statsAgain = true;
      return;
    }
    this.#churn = 0;
    this.#stats = workOutStatsInSteps(
      store,
      this.gen,
      this.reader,
      (last?.version ?? 0) + 1,
      scorePair,
      STATS_RECIPE,
    )
      .then((s) => {
        if (!s) return;
        store.setStats(this.gen, s);
        this.o.post?.({ type: "stats", gen: this.gen, stats: s });
      })
      // Worked out again at the next change; the old stats answer meanwhile.
      .catch(() => {})
      .finally(() => {
        this.#stats = null;
        if (this.#statsAgain) {
          this.#statsAgain = false;
          // Nothing waits here: a failure is worked out again at the next change, never thrown.
          try {
            this.#due(false);
          } catch {}
        }
      });
  }
}
