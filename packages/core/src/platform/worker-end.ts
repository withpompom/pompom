// Ending a worker while a native addon loads can abort the whole process. Native workers must
// speak only after their addons have loaded, including SQLite's first `new Database`.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Worker } from "node:worker_threads";
import { recordWorkerClose, type WorkerCloseStatus } from "./close-step.ts";

/**
 * How long close waits for a silent worker, independently of keeping the process alive.
 * Settle only: past it, close returns, the worker stays referenced and is stopped when it speaks.
 * 5 s from the PC numbers (2 December 2026): 70 slow closes, all workers spoke, Meaning host up to
 * 14.6 s (mean 8.9 s); sequential 30 s waits made cold closes up to 90 s and timed out test hooks.
 */
export const LOADING_MS = 5_000;
/**
 * Termination OR process exit during native initialisation can abort the process (napi).
 * Keep silent workers referenced until they speak. A 120 s hang is far better than an abort;
 * native loading does not take this long in practice. At this last cap, warn and allow exit.
 */
export const LOADING_HARD_CAP_MS = 120_000;
let loadingHardCap = LOADING_HARD_CAP_MS;
/** Tests only: shorten the final process-lifetime cap, including model workers. */
export function setLoadingHardCapForTests(ms: number): void {
  loadingHardCap = ms;
}
function releaseAtCap(worker: Pick<Worker, "unref">, kind: "Native" | "Model") {
  return setTimeout(() => {
    console.warn(`${kind} worker reached the shutdown hard cap; allowing process exit.`);
    worker.unref();
  }, loadingHardCap);
}

type EndingWorker = Pick<Worker, "once" | "off" | "terminate" | "unref" | "ref">;

const loaded = new WeakSet<object>();
const exited = new WeakSet<object>();
const stopping = new WeakMap<object, Promise<void>>();
const closeStatus = new WeakMap<object, WorkerCloseStatus>();

type WorkerExit = { gone: Promise<void>; deadline: number };
const exits = new WeakMap<object, WorkerExit>();
const exitScope = new AsyncLocalStorage<Set<WorkerExit>>();

/** A close may settle before exit. Destructive cleanup waits on this separate, scoped signal. */
export class WorkerExitScope {
  #exits = new Set<WorkerExit>();

  run<T>(close: () => T): T {
    return exitScope.run(this.#exits, close);
  }

  /** Call after close settles. Reject at the worker's existing cap; leave its cache untouched. */
  async exited(): Promise<void> {
    const timers: ReturnType<typeof setTimeout>[] = [];
    try {
      while (this.#exits.size)
        await Promise.all(
          [...this.#exits].map(({ gone, deadline }) =>
            Promise.race([
              gone,
              new Promise<never>((_, reject) => {
                timers.push(
                  setTimeout(
                    () => reject(new Error("a worker did not exit; the cache was left as it is")),
                    Math.max(0, deadline - Date.now()),
                  ),
                );
              }),
            ]),
          ),
        );
    } finally {
      for (const timer of timers) clearTimeout(timer);
    }
  }
}

function recordExit(exit: WorkerExit): void {
  const scope = exitScope.getStore();
  if (!scope || scope.has(exit)) return;
  scope.add(exit);
  void exit.gone.then(() => scope.delete(exit));
}

function trackExit(worker: Pick<Worker, "once">): void {
  let gone = exits.get(worker);
  if (!gone) {
    gone = {
      gone: exited.has(worker)
        ? Promise.resolve()
        : new Promise<void>((resolve) => worker.once("exit", () => resolve())),
      deadline: Date.now() + loadingHardCap,
    };
    exits.set(worker, gone);
  }
  recordExit(gone);
}

/** Include a worker whose ending began before this host's close step. */
export function observeWorkerClose(worker: object): void {
  const gone = exits.get(worker);
  if (gone) recordExit(gone);
  const status = closeStatus.get(worker);
  if (status) recordWorkerClose(status);
}

function closing(worker: Pick<Worker, "once">, kind: WorkerCloseStatus["kind"]): WorkerCloseStatus {
  trackExit(worker);
  let status = closeStatus.get(worker);
  if (!status) {
    status = {
      kind,
      silent: !loaded.has(worker) && !exited.has(worker),
      outcome: exited.has(worker) ? "exited" : loaded.has(worker) ? "spoke" : "waiting",
    };
    closeStatus.set(worker, status);
  }
  recordWorkerClose(status);
  return status;
}

/** Watch from creation: a first message means loaded; an exit needs no further stopping. */
export function watchLoaded<W extends Pick<Worker, "once" | "off">>(worker: W): W {
  const mark = () => loaded.add(worker);
  worker.once("message", mark);
  worker.once("exit", () => {
    exited.add(worker);
    worker.off("message", mark);
  });
  return worker;
}

/**
 * Terminate at once only workers that load no native addon and must be cut off mid-run, such as
 * a runaway regular expression or a page parser. Also accepts the browser's plain Web Workers.
 */
export function stopPlainWorker(
  worker: Pick<Worker, "terminate"> | { terminate(): void },
): Promise<void> {
  return Promise.resolve(worker.terminate()).then(
    () => {},
    () => {},
  );
}

/**
 * Stop a worker watched from creation. After loadingMs, settle without stopping or unreferencing it;
 * keep listening and stop it once it speaks. An exit needs no stopping. Never rejects.
 */
let loadingWait = LOADING_MS;
/** Tests only: a shorter wait for hosts that end their workers with the default. */
export function setLoadingWaitForTests(ms: number): void {
  loadingWait = ms;
}

export function endWorker(worker: EndingWorker, loadingMs = loadingWait): Promise<void> {
  return endNativeWorker(worker, loadingMs, false);
}

function endNativeWorker(worker: EndingWorker, loadingMs: number, abandon: boolean): Promise<void> {
  const status = closing(worker, "native");
  const already = stopping.get(worker);
  if (already) return already;
  const stop = () => {
    const termination = worker.terminate();
    // terminate() refs internally. Only a worker known to have spoken may be abandoned.
    if (abandon) worker.unref();
    return termination.then(
      () => {},
      () => {},
    );
  };
  const done = exited.has(worker)
    ? Promise.resolve()
    : loaded.has(worker)
      ? stop()
      : new Promise<void>((resolve) => {
          worker.ref();
          const cap = releaseAtCap(worker, "Native");
          const off = () => {
            clearTimeout(cap);
            clearTimeout(timer);
            worker.off("message", spoke);
            worker.off("exit", gone);
          };
          const spoke = () => {
            status.outcome = "spoke";
            off();
            void stop().then(resolve);
          };
          const gone = () => {
            status.outcome = "exited";
            off();
            resolve();
          };
          const timer = setTimeout(() => {
            status.outcome = "settlement deadline reached";
            resolve();
          }, loadingMs);
          worker.once("message", spoke);
          worker.once("exit", gone);
        });
  stopping.set(worker, done);
  return done;
}

/**
 * Give up a stuck keyring call, but never interrupt its addon's load. Its first message must
 * confirm that loading finished. The caller tracks exit separately: this wait can settle first.
 */
export function stopStuckNativeWorker(worker: EndingWorker): Promise<void> {
  return endNativeWorker(worker, loadingWait, true);
}

/**
 * How long a model worker asked to end is waited for. It is never stopped without saying "ended"
 * (stopped inside a run, the process aborts): after this, waiting ends, and it is stopped whenever
 * it does say so.
 */
export const MODEL_END_MS = 120_000;

type ModelWorker = Pick<
  Worker,
  "on" | "once" | "off" | "terminate" | "postMessage" | "ref" | "unref"
>;

const ending = new WeakMap<object, Promise<void>>();

/**
 * Stop a worker that runs a model (onnxruntime-node), which aborts the whole process if stopped
 * inside a run: it is asked to end (`{ type: "end" }`), finishes the run in flight and says
 * `{ type: "ended" }`, and only then is stopped. Settles once it has stopped, or after
 * `MODEL_END_MS` without stopping it; never rejects.
 */
export function endModelWorker(worker: ModelWorker): Promise<void> {
  const status = closing(worker, "model");
  const already = ending.get(worker);
  if (already) return already;
  if (exited.has(worker)) return Promise.resolve();
  worker.ref();
  const done = new Promise<void>((resolve) => {
    const cap = releaseAtCap(worker, "Model");
    let waiting = true;
    const finish = () => {
      if (!waiting) return;
      waiting = false;
      clearTimeout(timer);
      resolve();
    };
    const off = () => {
      clearTimeout(cap);
      worker.off("message", heard);
      worker.off("exit", gone);
    };
    const heard = (m: unknown) => {
      status.outcome = "spoke";
      if ((m as { type?: unknown } | null)?.type !== "ended") return;
      off();
      void worker.terminate().then(finish, finish);
    };
    const gone = () => {
      status.outcome = "exited";
      off();
      finish();
    };
    // A run never takes this long; a worker stuck in one is left to finish rather than stopped.
    const timer = setTimeout(
      () => {
        status.outcome = "settlement deadline reached";
        finish();
      },
      Math.min(MODEL_END_MS, loadingHardCap),
    );
    worker.on("message", heard);
    worker.once("exit", gone);
    try {
      worker.postMessage({ type: "end" });
    } catch {
      // Gone already: its "exit" settles this.
    }
  });
  ending.set(worker, done);
  return done;
}
