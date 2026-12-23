// The reader of related notes (docs/related-notes-plan.md, section 5), in a worker of its own so the
// model never runs on the server's main thread or beside the index's writes. It is the only writer
// of `vectors.db` while the server runs, and holds the cache's reading lock while it does.
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { loadEmbedder, stopModelRuns } from "@pompom/ai";
import {
  isPiecesReader,
  LockHeld,
  loadModelFiles,
  type ReaderEvent,
  RelatedReader,
  relatedFakeModel,
  takeLock,
  Vault,
  VectorStore,
} from "@pompom/core";

export type ReaderRequest =
  | { type: "changed"; paths: string[] | "all" }
  | { type: "writing"; writing: boolean }
  /** Finish the run in flight, start no more, and say "ended": the host stops it then. */
  | { type: "end" };
export type ReaderMessage =
  | ReaderEvent
  | { type: "ended" }
  | { type: "ready" }
  | { type: "idle" }
  | { type: "failed"; count: number }
  /**
   * The vault reads by search's pieces (a complete generation made from them is in use): this
   * reader would read the vault again with e5-small for nothing, so it does not start (part 8).
   */
  | { type: "moved"; reader: string }
  | { type: "error"; message: string };

const port = parentPort;
if (port) {
  const { vaultRoot, cacheDir, modelDir, testModel, dropPieces } = workerData as {
    vaultRoot: string;
    cacheDir: string;
    modelDir: string;
    /** Tests only: a small fake model, so they need no download. */
    testModel?: boolean;
    /**
     * Going back: search's model was removed or its piece is off, so every generation made from
     * pieces goes first, here under Related's lock and off the server's main thread (part 7).
     */
    dropPieces?: boolean;
  };
  const post = (m: ReaderMessage) => port.postMessage(m);
  // Stopped from outside inside a model run, the whole server aborts: asked to end, it finishes
  // the run in flight first (`endModelWorker`).
  const end = () => void stopModelRuns().then(() => post({ type: "ended" }));
  const endOnly = () => port.on("message", (m: ReaderRequest) => m.type === "end" && end());
  let held: (() => void) | undefined;
  try {
    // One reader at a time for this cache: the server's, or `pompom related build`'s. A reader of
    // this server that just ended lets the lock go as its thread is torn down: a moment's grace.
    for (let tries = 0; ; tries++) {
      try {
        // Kept for the thread's life: let go, the lock's connection could be collected.
        held = takeLock(join(cacheDir, "vectors-lock.db"));
        break;
      } catch (e) {
        if (!(e instanceof LockHeld) || tries >= 10) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const store = new VectorStore(cacheDir);
    if (dropPieces) store.dropReaders(store.readers().filter(isPiecesReader));
    const active = store.activeGen();
    if (active && isPiecesReader(active.reader)) {
      post({ type: "moved", reader: active.reader });
      store.close();
      held?.();
      held = undefined;
      // The host ends this worker when it hears it.
      endOnly();
      await new Promise(() => {});
    }
    const embedder = testModel
      ? relatedFakeModel()
      : // Hashed as read, and the same bytes handed to the runner (plan, section 4).
        await loadEmbedder(loadModelFiles(modelDir));
    let writing = false;
    const reader = new RelatedReader({
      vault: new Vault(vaultRoot),
      store,
      embedder,
      writing: () => writing,
      post,
    });
    let reported = 0;
    const done = () => {
      if (reader.failed !== reported) {
        reported = reader.failed;
        post({ type: "failed", count: reported });
      }
      post({ type: "idle" });
    };
    port.on("message", (m: ReaderRequest) => {
      if (m.type === "end") end();
      else if (m.type === "writing") writing = m.writing;
      else if (m.paths === "all") void reader.queueAll().then(done);
      else void reader.queue(m.paths).then(done);
    });
    post({ type: "ready" });
    port.on("close", () => held?.());
  } catch (error) {
    endOnly();
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
}
