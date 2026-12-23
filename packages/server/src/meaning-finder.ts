// The finder for search by meaning (docs/search-by-meaning-plan.md, section 8): a small worker that
// holds every piece as one bit a number and 8 bits, so a search's two passes never delay a save or
// a text search on the server's main thread. It stays up whatever the model's worker does, so a cold
// start is only the model. The reader's events, passed on by the host, keep it current; it reads
// `meaning.db` and never writes it.
import { parentPort, workerData } from "node:worker_threads";
import {
  addPieces,
  type Finder,
  finderFrom,
  type MeaningEvent,
  MeaningStore,
  type PieceHashes,
  placed,
} from "@pompom/core";

export type MeaningFinderRequest =
  | MeaningEvent
  /** `model`: the reader that made the vector; another than the answering generation's is refused. */
  | {
      type: "find";
      id: number;
      vector: Float32Array;
      limit: number;
      model: string;
      /** Notes left out before the first pass (text search found them). */
      skip: string[];
    }
  | { type: "reload" };
export type MeaningFinderMessage =
  | { type: "ready"; pieces: number; model: string | null; complete: boolean }
  /** After a note is read again or gone: how many pieces now answer. */
  | { type: "pieces"; pieces: number }
  | {
      type: "found";
      id: number;
      found: { path: string; score: number; line: number; words: string; noteHash?: string }[];
      /** The search was made by another model than the one that read the answering generation. */
      other?: true;
      /** The store's revision the finder has caught up with: what it answered from. */
      rev: number;
    }
  | { type: "error"; id?: number; message: string };

const port = parentPort;
if (port) {
  const { cacheDir } = workerData as { cacheDir: string };
  const post = (m: MeaningFinderMessage) => port.postMessage(m);
  let store: MeaningStore;
  let gen = 0;
  let finder: Finder | undefined;
  let model: string | null = null;
  let hashes: PieceHashes = new Map();
  let make: ((dim: number) => Finder) | undefined;
  // The store's revision the finder holds: read before loading, so nothing later is claimed, and
  // raised by each event to the revision its change was made at.
  let rev = 0;

  /** The generation that answers: the newest complete one, else the one being read. */
  const load = () => {
    rev = store.revision();
    const a = finderFrom(store);
    gen = a.gen;
    finder = a.finder;
    model = a.model;
    hashes = a.hashes;
    make = a.make;
    post({ type: "ready", pieces: finder?.size ?? 0, model: a.model, complete: a.complete });
  };

  /** One note read again: its old pieces go, its new ones come. */
  const reread = (path: string) => {
    finder?.remove(path);
    hashes.delete(path);
    if (make) finder = addPieces(finder, hashes, store.readPieces(gen, path), make);
  };

  try {
    store = new MeaningStore(cacheDir);
    load();
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }

  port.on("message", (m: MeaningFinderRequest) => {
    try {
      if (m.type === "reload" || m.type === "complete") {
        load();
        if (m.type === "complete" && m.rev !== undefined && m.rev > rev) rev = m.rev;
      } else if (m.type === "note" || m.type === "gone") {
        // A newer generation while none is complete (a first reading): follow it at once.
        const answering = store.answeringGen();
        if (answering && answering.gen !== gen) load();
        else if (m.gen === gen) {
          if (m.type === "gone") {
            finder?.remove(m.path);
            hashes.delete(m.path);
          } else reread(m.path);
          post({ type: "pieces", pieces: finder?.size ?? 0 });
        }
        if (m.rev !== undefined && m.rev > rev) rev = m.rev;
      } else if (m.type === "find") {
        // A vector is compared only with vectors its own model and runner made (section 6).
        if (model !== null && m.model !== model)
          post({ type: "found", id: m.id, found: [], other: true, rev });
        else {
          const hits =
            finder && m.vector.length === finder.dim ? finder.find(m.vector, m.limit, m.skip) : [];
          post({ type: "found", id: m.id, found: placed(store, gen, hits, hashes), rev });
        }
      }
    } catch (error) {
      post({
        type: "error",
        ...(m.type === "find" ? { id: m.id } : {}),
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
