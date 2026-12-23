// Search by meaning without a server (docs/search-by-meaning-plan.md, section 9, rule 4): the
// finder made from `meaning.db` as the server's finder worker makes it, a search in the terminal's
// own process with the model loaded there, and the status from what is on disk. The server's
// workers use `finderFrom` too, so both find in exactly the same way.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BGE_M3, isWanted, modelStateOf, recordBytes } from "../related/model.ts";
import type { Embedder } from "../related/read.ts";
import { Finder } from "./finder.ts";
import type { MeaningFound, MeaningStatus } from "./service.ts";
import { MeaningStore } from "./store.ts";
import { cutToTokens, SEARCH_TOKENS } from "./turns.ts";

export interface Answering {
  finder: Finder | undefined;
  gen: number;
  /** The reader that wrote this generation (model, runner, pooling), or null with none. */
  model: string | null;
  complete: boolean;
  /** Each note's pieces' hashes as the finder holds them, by place: a row shows only its own piece. */
  hashes: PieceHashes;
  /** A new finder for this generation, for a first piece read after the load. */
  make: (dim: number) => Finder;
}

/** The hash of each piece the finder holds, by note and place in it. */
export type PieceHashes = Map<string, string[]>;

/** One note's pieces put in the finder, and their hashes beside it. */
export function addPieces(
  finder: Finder | undefined,
  hashes: PieceHashes,
  pieces: Iterable<{ path: string; idx: number; hash: string; q: Int8Array; scale: number }>,
  make: (dim: number) => Finder,
): Finder | undefined {
  for (const p of pieces) {
    finder ??= make(p.q.length);
    finder.add(p.path, p.idx, p.q, p.scale);
    let h = hashes.get(p.path);
    if (!h) {
      h = [];
      hashes.set(p.path, h);
    }
    h[p.idx] = p.hash;
  }
  return finder;
}

/** The generation that answers, every piece of it in a finder: the newest complete, else the one reading. */
export function finderFrom(store: MeaningStore): Answering {
  const answering = store.answeringGen();
  const gen = answering?.gen ?? 0;
  const hashes: PieceHashes = new Map();
  const model = answering?.model ?? null;
  // The 8-bit vectors stay in the file: the exact pass fetches the shortlist's by their hash.
  const make = (dim: number) =>
    new Finder(dim, {
      exact: (path, idx) => {
        const h = hashes.get(path)?.[idx];
        return h && model ? store.vecByHash(model, h) : undefined;
      },
    });
  const finder = addPieces(undefined, hashes, store.readPieces(gen), make);
  return {
    finder,
    hashes,
    make,
    gen,
    model: answering?.model ?? null,
    complete: answering?.complete ?? false,
  };
}

/**
 * The found pieces' words from where they sit. A piece whose place now holds another piece (the
 * note was cut again after an edit and its new vectors are not read yet) is left out, never shown
 * with words that did not match (section 8).
 */
export function placed(
  store: MeaningStore,
  gen: number,
  hits: { path: string; idx: number; score: number }[],
  hashes: PieceHashes,
): MeaningFound[] {
  return hits.flatMap((h) => {
    const place = store.place(gen, h.path, h.idx);
    return place && place.hash === hashes.get(h.path)?.[h.idx]
      ? [
          {
            path: h.path,
            score: h.score,
            line: place.line,
            words: place.words,
            noteHash: place.noteHash,
          },
        ]
      : [];
  });
}

export type HereAnswer =
  | { state: "ready"; found: MeaningFound[]; complete: boolean }
  /** Nothing read yet in this cache. */
  | { state: "unread" }
  /** Read by another model or runner than the one here: its numbers cannot be compared. */
  | { state: "other model" };

const hasStore = (cacheDir: string) => existsSync(join(cacheDir, "meaning.db"));

/** A search in this process: the model given, the pieces as `meaning.db` holds them now. */
export async function searchHere(
  cacheDir: string,
  text: string,
  embedder: () => Promise<Embedder & { close(): Promise<void> }>,
  limit: number,
  skip: string[] = [],
): Promise<HereAnswer> {
  if (!hasStore(cacheDir)) return { state: "unread" };
  const store = new MeaningStore(cacheDir, { readonly: true });
  try {
    const a = finderFrom(store);
    if (!a.finder || a.finder.size === 0) return { state: "unread" };
    const e = await embedder();
    try {
      if (e.reader !== a.model) return { state: "other model" };
      const [v] = await e.embed([cutToTokens(e.count, text, SEARCH_TOKENS)]);
      if (!v || v.length !== a.finder.dim) return { state: "other model" };
      return {
        state: "ready",
        found: placed(store, a.gen, a.finder.find(v, limit, skip), a.hashes),
        complete: a.complete,
      };
    } finally {
      await e.close();
    }
  } finally {
    store.close();
  }
}

/** The status from what is on disk, for a terminal with no server. */
export function meaningStatusHere(
  cacheDir: string,
  machineRoot: string,
  modelDir: string,
): MeaningStatus {
  const m = modelStateOf(BGE_M3, modelDir);
  let pieces = 0;
  let complete = false;
  if (hasStore(cacheDir)) {
    const store = new MeaningStore(cacheDir, { readonly: true });
    try {
      const a = store.answeringGen();
      complete = a?.complete ?? false;
      if (a)
        pieces =
          // Pieces with their vector, as the server's finder counts them.
          (
            store.db
              .prepare(
                `select count(*) as n from pieces p join gens g on g.gen = p.gen
               join vecs v on v.model = g.model and v.hash = p.hash where p.gen = ?`,
              )
              .get(a.gen) as { n: number }
          ).n;
    } finally {
      store.close();
    }
  }
  return {
    model: m.state === "getting" ? "getting" : m.state,
    got: m.state === "getting" ? m.got : 0,
    size: recordBytes(BGE_M3),
    wanted: isWanted(BGE_M3, machineRoot),
    warm: false,
    reading: false,
    read: 0,
    total: 0,
    pieces,
    complete,
    unreadable: 0,
  };
}
