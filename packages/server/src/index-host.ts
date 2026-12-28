import { join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  DamagedDatabase,
  damagedWords,
  endWorker,
  type PdfIndexView,
  SearchIndex,
  type SyncResult,
  type Vault,
  watchLoaded,
} from "@pompom/core";
import type { WorkerMessage, WorkerRequest } from "./index-worker.ts";

export interface IndexStatus {
  indexing: boolean;
  done: number;
  total: number;
  lastSync?: SyncResult;
  /** Set when the indexing worker has stopped; search still answers from the index as it was. */
  failed?: string;
  /** Notes still to fill for completion's additions (section 15.7 of the completion plan). */
  factsLeft?: number;
}

type Waiting = { resolve: (m: WorkerMessage) => void; reject: (e: Error) => void };

/**
 * The server's index: a worker thread writes, and `reader`, a second connection on the main
 * thread, answers queries. Requests to the worker run one at a time, in order. If the worker dies,
 * everything waiting on it is rejected and new work is refused, so nothing hangs.
 */
export class IndexHost {
  readonly reader: SearchIndex;
  readonly status: IndexStatus = { indexing: false, done: 0, total: 0 };
  readonly #worker: Worker;
  #next = 1;
  readonly #waiting = new Map<number, Waiting>();
  #queue: Promise<unknown> = Promise.resolve();
  #dead: Error | undefined;
  #closed = false;
  #filling = false;
  /** The whole check under way, sent to the worker a slice at a time (Part D). */
  #open: Promise<SyncResult> | undefined;
  /**
   * Shared with the worker: how many requests other than a whole check's own parts are queued and
   * not yet sent. While it is above 0 the slice being read ends after its current note, once its
   * least time has passed (Part D).
   */
  readonly #waitingCount: Int32Array;

  private constructor(worker: Worker, reader: SearchIndex, waiting: Int32Array) {
    this.#worker = worker;
    this.reader = reader;
    this.#waitingCount = waiting;
    worker.on("message", (m: WorkerMessage) => {
      if (m.type === "progress") {
        this.status.done = m.done;
        this.status.total = m.total;
      } else if (m.type === "done" || m.type === "error") {
        const w = this.#waiting.get(m.id);
        this.#waiting.delete(m.id);
        if (m.type === "error") w?.reject(new Error(m.message));
        else w?.resolve(m);
      }
    });
    const die = (error: Error) => {
      if (this.#dead) return;
      this.#dead = error;
      this.status.failed = error.message;
      this.status.indexing = false;
      for (const w of this.#waiting.values()) w.reject(error);
      this.#waiting.clear();
    };
    worker.on("error", (e) => die(e instanceof Error ? e : new Error(String(e))));
    worker.on("exit", (code) => die(new Error(`The indexing worker stopped (exit code ${code})`)));
  }

  /**
   * For tests: awaited between two slices of a whole check, after one has ended and before the
   * next is asked for, so a test can queue a save there and count what runs (Part D).
   */
  betweenSlices: (() => Promise<void> | void) | undefined;

  /**
   * `sliceMs`: how long a slice of a whole check reads at most (tests make it 0: one note a slice);
   * `sliceMinMs`: how long at least before it gives way to a waiting save (tests make it 0).
   */
  static async start(
    vault: Vault,
    cacheDir: string,
    options: { sliceMs?: number; sliceMinMs?: number } = {},
  ): Promise<IndexHost> {
    // The worker runs from the same kind of file as this one: .ts in development, .js when built.
    const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
    const waiting = new Int32Array(new SharedArrayBuffer(4));
    const worker = watchLoaded(
      new Worker(new URL(`./index-worker.${ext}`, import.meta.url), {
        workerData: {
          vaultRoot: vault.root,
          cacheDir,
          sliceMs: options.sliceMs,
          sliceMinMs: options.sliceMinMs,
          waiting,
        },
      }),
    );
    let onError: (e: Error) => void = () => {};
    let onExit: (code: number) => void = () => {};
    let onMessage: (m: WorkerMessage) => void = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        onError = reject;
        onExit = (code) =>
          reject(new Error(`The indexing worker stopped while starting (exit code ${code})`));
        onMessage = (m) =>
          m.type === "ready" ? resolve() : reject(new Error("The indexing worker did not start"));
        worker.on("error", onError);
        worker.on("exit", onExit);
        worker.on("message", onMessage);
      });
    } catch (error) {
      await endWorker(worker);
      // A damaged index crosses from the worker as a plain Error with Pompom's own sentence: made
      // a DamagedDatabase again, so the start says it rather than "Something went wrong". SQLite's own
      // error, which schemaWords reads, comes one level further down.
      const file = join(cacheDir, "index.db");
      if ((error as Error | undefined)?.message === damagedWords(file, "cache"))
        throw new DamagedDatabase(file, "cache", { cause: (error as Error).cause ?? error });
      throw error;
    } finally {
      // Only the startup listeners: the Worker keeps listeners of its own.
      worker.off("error", onError);
      worker.off("exit", onExit);
      worker.off("message", onMessage);
    }
    // The worker created the schema; the reader opens the same file.
    return new IndexHost(worker, new SearchIndex(vault, cacheDir), waiting);
  }

  /**
   * `checkPart`: one of a whole check's own requests (its begin, slices, end), which a slice never
   * gives way to; every other request counts as waiting from when it is queued until it is sent.
   */
  #request(make: (id: number) => WorkerRequest, checkPart = false): Promise<WorkerMessage> {
    if (!checkPart) Atomics.add(this.#waitingCount, 0, 1);
    let counted = !checkPart;
    const run = () =>
      new Promise<WorkerMessage>((resolve, reject) => {
        if (counted) {
          counted = false;
          Atomics.sub(this.#waitingCount, 0, 1);
        }
        if (this.#dead) return reject(this.#dead);
        if (this.#closed) return reject(new Error("The index is closed"));
        const id = this.#next++;
        this.#waiting.set(id, { resolve, reject });
        this.#worker.postMessage(make(id));
      });
    const p = this.#queue.then(run, run);
    this.#queue = p.catch(() => undefined);
    return p;
  }

  /**
   * Check the whole vault against the index, in slices: each slice is its own request, sent once
   * the one before has ended, so a save queued meanwhile is read between two (Part D). A check asked
   * while one is under way waits for that one outside the queue (where it would block the slices it
   * waits for), hears of its failure, and otherwise then checks again, so a change made during the
   * first is never missed.
   */
  async syncAll(): Promise<SyncResult> {
    while (this.#open) await this.#open;
    const open = this.#check();
    this.#open = open;
    try {
      const result = await open;
      if (this.#open === open) this.#open = undefined;
      // The fill, held while the check ran, goes on now.
      this.#fillFacts();
      return result;
    } finally {
      if (this.#open === open) this.#open = undefined;
    }
  }

  /** Whether a whole check is under way. */
  get checking(): boolean {
    return this.#open !== undefined;
  }

  async #check(): Promise<SyncResult> {
    this.status.indexing = true;
    let result: SyncResult | undefined;
    try {
      await this.#request((id) => ({ id, type: "syncBegin" }), true);
      for (;;) {
        const m = await this.#request((id) => ({ id, type: "syncSlice" }), true);
        if ((m as { result?: boolean }).result !== true) break;
        await this.betweenSlices?.();
      }
      const m = await this.#request((id) => ({ id, type: "syncEnd" }), true);
      result = (m as { result: SyncResult }).result;
      this.status.lastSync = result;
      return result;
    } catch (error) {
      // A check ended here, not in the worker (a test's hook threw): the worker drops its run, so
      // later saves relink everything again (review).
      if (!this.#dead && !this.#closed)
        void this.#request((id) => ({ id, type: "syncDrop" })).catch(() => undefined);
      throw error;
    } finally {
      // Link names are brought up to date: just the changed files when the sync lists them, or all
      // of them, after a failure or a large change. Then the resolver is rebuilt straight away, so the
      // next note to open does not pay for it.
      // Work that finishes after shutdown leaves the closed reader alone.
      if (!this.#closed) {
        if (result?.changedPaths) this.reader.refreshNames(result.changedPaths);
        else this.reader.resetResolver();
        setImmediate(() => {
          if (!this.#closed) this.reader.resolver();
        });
      }
      this.status.indexing = false;
    }
  }

  /**
   * Fill the facts' tables of notes indexed before they existed, newest first, in short requests
   * through the same queue as everything else, so a save waits for one batch at most. Stops when
   * none is left, a sweep fills nothing, the worker stops or the index closes; the next sync starts it again.
   */
  #fillFacts() {
    // Held while a whole check is under way: its end starts the fill again.
    if (this.#filling || this.#open) return;
    this.#filling = true;
    // Notes filled since this sweep began: only a whole sweep that filled none stops the fill.
    let sweepFilled = 0;
    const step = () => {
      if (this.#closed || this.#dead || this.#open) {
        this.#filling = false;
        return;
      }
      this.#request((id) => ({ id, type: "fillFacts" })).then(
        (m) => {
          const r = (m as { result?: { filled: number; left: number; swept: boolean } }).result;
          const left = r?.left ?? 0;
          this.status.factsLeft = left;
          // Going on while there is work it can do; a whole sweep that filled nothing (notes it
          // cannot read now) waits for the next sync to try again, rather than spinning.
          const before = sweepFilled + (r?.filled ?? 0);
          sweepFilled = r?.swept ? 0 : before;
          if (r && left > 0 && (before > 0 || !r.swept)) setTimeout(step, 10);
          else this.#filling = false;
        },
        () => {
          this.#filling = false;
        },
      );
    };
    step();
  }

  /** Re-read some files now; resolves with those that could not be read this time. */
  async syncFiles(paths: string[]): Promise<{ failed: string[] }> {
    try {
      const m = await this.#request((id) => ({ id, type: "syncFiles", paths }));
      // A note the fill passed over (unreadable then) may be readable now: try again.
      if ((this.status.factsLeft ?? 0) > 0) this.#fillFacts();
      return { failed: (m as { result?: { failed?: string[] } }).result?.failed ?? [] };
    } finally {
      if (!this.#closed) this.reader.refreshNames(paths);
    }
  }

  /**
   * The PDF text job's view of the index (docs/capture-step4-1b-plan.md, section 3): what it
   * reads, from the reader; what it writes, through the worker.
   */
  readonly pdfs: PdfIndexView = {
    pdfsWanting: (reader: number, epoch: string) => this.reader.pdfsWanting(reader, epoch),
    picturesWanting: (version: number, epoch: string, limit?: number) =>
      this.reader.picturesWanting(version, epoch, limit),
    picturesWantingCount: (version: number, epoch: string) =>
      this.reader.picturesWantingCount(version, epoch),
    setPdfHash: (path: string, size: number, mtime: number, hash: string, seen?: number | null) =>
      this.#result<boolean>((id) => ({
        id,
        type: "setPdfHash",
        path,
        size,
        mtime,
        hash,
        ...(seen !== undefined ? { seen } : {}),
      })),
    putPdfText: async (
      path: string,
      hash: string,
      reader: number,
      epoch: string,
      pages: { n: number; text: string }[],
    ) =>
      this.#result<boolean>((id) => ({ id, type: "putPdfText", path, hash, reader, epoch, pages })),
    dropPdfTextNotFrom: (epoch: string) =>
      this.#result<number>((id) => ({ id, type: "dropPdfTextNotFrom", epoch })),
    pdfHashOf: (path: string) => this.reader.pdfHashOf(path),
    forgetPdfHashes: (hashes: string[]) =>
      this.#result<number>((id) => ({ id, type: "forgetPdfHashes", hashes })),
    mendPdfFts: () => this.#result<boolean>((id) => ({ id, type: "mendPdfFts" })),
  };

  async #result<T>(make: (id: number) => WorkerRequest): Promise<T> {
    // The PDF job's writes wait for a whole check's end, never between its slices.
    while (this.#open)
      try {
        await this.#open;
      } catch {}
    const m = await this.#request(make);
    return (m.type === "done" ? m.result : undefined) as T;
  }

  /** Stop the worker. Work still queued is abandoned after a few seconds rather than waited on. */
  async close(): Promise<void> {
    this.#closed = true;
    // A slice under way gives way soon, as to a save: nothing more is read once closed (review).
    Atomics.add(this.#waitingCount, 0, 1);
    await Promise.race([this.#queue, new Promise((r) => setTimeout(r, 3000))]);
    await endWorker(this.#worker);
    this.reader.close();
  }
}
