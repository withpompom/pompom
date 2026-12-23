// Indexing runs here, off the server's main thread, so a long build never blocks a request. SQLite in
// WAL mode lets the main thread read while this thread writes.
import { parentPort, workerData } from "node:worker_threads";
import { SearchIndex, type SyncRun, Vault } from "@pompom/core";

export type WorkerRequest =
  // A whole check in parts (docs/save-wait-step3-plan.md, Part D): the host sends one slice at a
  // time, so a save queued meanwhile is read between two slices.
  | { id: number; type: "syncBegin" }
  | { id: number; type: "syncSlice" }
  | { id: number; type: "syncEnd" }
  | { id: number; type: "syncDrop" }
  | { id: number; type: "syncFiles"; paths: string[] }
  | { id: number; type: "fillFacts" }
  // The PDF text job's writes (docs/capture-step4-1b-plan.md, section 4): this worker is the
  // index's one writer in the server.
  | {
      id: number;
      type: "setPdfHash";
      path: string;
      size: number;
      mtime: number;
      hash: string;
      seen?: number | null;
    }
  | {
      id: number;
      type: "putPdfText";
      path: string;
      hash: string;
      reader: number;
      epoch: string;
      pages: { n: number; text: string }[];
    }
  | { id: number; type: "dropPdfTextNotFrom"; epoch: string }
  | { id: number; type: "forgetPdfHashes"; hashes: string[] }
  | { id: number; type: "mendPdfFts" };
export type WorkerMessage =
  | { type: "ready" }
  | { type: "progress"; done: number; total: number }
  | { type: "done"; id: number; result?: unknown; paths?: string[] }
  | { type: "error"; id: number; message: string };

const port = parentPort;
if (port) {
  const { vaultRoot, cacheDir, sliceMs, sliceMinMs, waiting } = workerData as {
    vaultRoot: string;
    cacheDir: string;
    sliceMs?: number;
    sliceMinMs?: number;
    /** How many of the host's own requests wait behind the slice being read (Part D). */
    waiting?: Int32Array;
  };
  const yieldNow = waiting ? () => Atomics.load(waiting, 0) > 0 : undefined;
  const index = new SearchIndex(new Vault(vaultRoot), cacheDir);
  const post = (m: WorkerMessage) => port.postMessage(m);
  post({ type: "ready" });
  /** The whole check under way, kept between its messages; dropped on any failure. */
  let run: SyncRun | undefined;
  port.on("message", (m: WorkerRequest) => {
    try {
      if (m.type === "syncBegin") {
        run = undefined;
        run = index.syncBegin({
          onProgress: (done, total) => post({ type: "progress", done, total }),
        });
        post({ type: "done", id: m.id });
      } else if (m.type === "syncSlice") {
        if (!run) throw new Error("No whole check is under way");
        post({
          type: "done",
          id: m.id,
          result: index.syncSlice(run, sliceMs, yieldNow, sliceMinMs),
        });
      } else if (m.type === "syncDrop") {
        run = undefined;
        index.syncDrop();
        post({ type: "done", id: m.id });
      } else if (m.type === "syncEnd") {
        if (!run) throw new Error("No whole check is under way");
        const open = run;
        run = undefined;
        post({ type: "done", id: m.id, result: index.syncEnd(open) });
      } else if (m.type === "fillFacts") {
        post({ type: "done", id: m.id, result: index.fillFacts({ ms: 40 }) });
      } else if (m.type === "setPdfHash") {
        post({
          type: "done",
          id: m.id,
          result: index.setPdfHash(m.path, m.size, m.mtime, m.hash, m.seen),
        });
      } else if (m.type === "putPdfText") {
        post({
          type: "done",
          id: m.id,
          result: index.putPdfText(m.path, m.hash, m.reader, m.epoch, m.pages),
        });
      } else if (m.type === "dropPdfTextNotFrom") {
        post({ type: "done", id: m.id, result: index.dropPdfTextNotFrom(m.epoch) });
      } else if (m.type === "mendPdfFts") {
        post({ type: "done", id: m.id, result: index.mendPdfFts() });
      } else if (m.type === "forgetPdfHashes") {
        post({ type: "done", id: m.id, result: index.forgetPdfHashes(m.hashes) });
      } else {
        const r = index.syncPaths(m.paths);
        post({ type: "done", id: m.id, paths: m.paths, result: r });
      }
    } catch (error) {
      // A part of a whole check that threw ends it: the store has turned its first-build state off,
      // and the host tells everyone waiting on the check.
      if (m.type === "syncBegin" || m.type === "syncSlice" || m.type === "syncEnd") {
        run = undefined;
        index.syncDrop();
      }
      post({
        type: "error",
        id: m.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
