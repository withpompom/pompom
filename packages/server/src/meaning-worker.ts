// The model for search by meaning (docs/search-by-meaning-plan.md, section 8), in a worker of its
// own so it never runs on the server's main thread. It holds bge-m3 once, for reading the vault's
// pieces and for turning searches into numbers, a search going ahead of reading (`ModelTurns`). It
// is the one writer of `meaning.db` while the server runs, and holds the cache's meaning lock while
// it does. The host starts it on the first settled search or a change to read, and ends it after two
// idle minutes (step 5); the finder, a worker of its own, stays up meanwhile.
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { loadEmbedder, stopModelRuns } from "@pompom/ai";
import {
  BGE_M3,
  dayPassagesForMeaning,
  LockHeld,
  loadModelFilesOf,
  type MeaningEvent,
  MeaningReader,
  MeaningStore,
  ModelDamaged,
  ModelTurns,
  PiecesWriter,
  type ReaderEvent,
  relatedFakeModel,
  takeLock,
  Vault,
  VectorStore,
} from "@pompom/core";

export type MeaningRequest =
  | { type: "changed"; paths: string[] | "all" }
  | { type: "writing"; writing: boolean }
  | { type: "battery"; onBattery: boolean }
  | { type: "ask"; id: number; tab: string; text: string }
  /** A search the user has moved on from: dropped if it has not had its turn. */
  | { type: "stale"; id: number }
  /** Finish the run in flight, start no more, and say "ended": the host stops it then. */
  | { type: "end" };
export type MeaningMessage =
  | MeaningEvent
  | { type: "ended" }
  /** Related notes' rows made from the pieces, for Related's finder (step 9, part 3). */
  | { type: "related"; event: ReaderEvent }
  | { type: "ready"; model: string }
  | { type: "idle" }
  | { type: "asked"; id: number; vector: Float32Array | null }
  | { type: "failed"; count: number }
  /** `damaged`: the model's file failed its check, so it is not loaded again until got again. */
  | { type: "error"; id?: number; message: string; damaged?: true };

const port = parentPort;
if (port) {
  const { vaultRoot, cacheDir, modelDir, testModel, related, filingMeaning } = workerData as {
    vaultRoot: string;
    cacheDir: string;
    modelDir: string;
    /** Tests only: a small fake model, so they need no download. */
    testModel?: boolean;
    /** Related notes is on: its rows are made from the pieces (step 9, part 3). */
    related?: boolean;
    /** Filing by meaning is on: a day's passages are embedded too (its plan, section 2.2). */
    filingMeaning?: boolean;
  };
  const post = (m: MeaningMessage) => port.postMessage(m);
  // Stopped from outside inside a model run, the whole server aborts: asked to end, it finishes
  // the run in flight first (`endModelWorker`).
  const end = () => void stopModelRuns().then(() => post({ type: "ended" }));
  let held: (() => void) | undefined;
  let heldRelated: (() => void) | undefined;
  try {
    // Related's lock first, then the meaning lock: the one order everywhere (step 9, part 3). Its
    // own reader never runs beside this worker (the readers' turns); the terminal's `related build`
    // may hold it, and then this worker reads pieces only, and a later one writes what is missing.
    if (related)
      for (let tries = 0; ; tries++) {
        try {
          heldRelated = takeLock(join(cacheDir, "vectors-lock.db"));
          break;
        } catch (e) {
          if (!(e instanceof LockHeld)) throw e;
          if (tries >= 10) break;
          await new Promise((r) => setTimeout(r, 200));
        }
      }
    // One reader at a time for this cache, as Related's: a moment's grace for one just ended.
    for (let tries = 0; ; tries++) {
      try {
        held = takeLock(join(cacheDir, "meaning-lock.db"));
        break;
      } catch (e) {
        if (!(e instanceof LockHeld) || tries >= 10) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const embedder = testModel
      ? relatedFakeModel(BGE_M3.dim)
      : // Hashed as read; the runner takes the bytes and the worker lets go of them.
        await loadEmbedder(loadModelFilesOf(BGE_M3, modelDir), { record: BGE_M3 });
    const turns = new ModelTurns(embedder);
    let writing = false;
    let onBattery = false;
    const store = new MeaningStore(cacheDir);
    const gen = store.readingGen(embedder.reader);
    const reader = new MeaningReader({
      vault: new Vault(vaultRoot),
      store,
      embedder: turns.forReader(),
      writing: () => writing,
      onBattery: () => onBattery,
      post,
      ...(filingMeaning ? { dayPassages: dayPassagesForMeaning } : {}),
      ...(heldRelated
        ? {
            related: new PiecesWriter({
              store: new VectorStore(cacheDir),
              meaning: store,
              meaningGen: gen,
              model: embedder.reader,
              dim: BGE_M3.dim,
              post: (event) => post({ type: "related", event }),
            }),
          }
        : {}),
    });
    const stale = new Map<number, AbortController>();
    let reported = 0;
    const done = () => {
      if (reader.failed !== reported) {
        reported = reader.failed;
        post({ type: "failed", count: reported });
      }
      post({ type: "idle" });
    };
    port.on("message", (m: MeaningRequest) => {
      if (m.type === "end") end();
      else if (m.type === "writing") writing = m.writing;
      else if (m.type === "battery") onBattery = m.onBattery;
      else if (m.type === "stale") stale.get(m.id)?.abort();
      else if (m.type === "ask") {
        const stop = new AbortController();
        stale.set(m.id, stop);
        turns.search(m.tab, m.text, stop.signal).then(
          (v) => {
            stale.delete(m.id);
            post({ type: "asked", id: m.id, vector: v ?? null });
          },
          (e: unknown) => {
            stale.delete(m.id);
            post({ type: "error", id: m.id, message: e instanceof Error ? e.message : String(e) });
          },
        );
      } else if (m.paths === "all") void reader.queueAll().then(done);
      else void reader.queue(m.paths).then(done);
    });
    post({ type: "ready", model: reader.model });
    port.on("close", () => {
      held?.();
      heldRelated?.();
    });
  } catch (error) {
    held?.();
    heldRelated?.();
    port.on("message", (m: MeaningRequest) => m.type === "end" && end());
    post({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof ModelDamaged ? { damaged: true as const } : {}),
    });
  }
}
