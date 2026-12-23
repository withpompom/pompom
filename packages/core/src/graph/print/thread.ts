// Asking the print worker (print-worker.ts): one worker a request, ended when it answers, when the
// one asking has gone or asked again (its signal), or after a time limit. At most two run at once,
// so printouts asked for and left cannot pile up workers; the rest wait their turn, and one called
// off while it waits never starts.
import { Worker } from "node:worker_threads";
import { stopPlainWorker, watchLoaded } from "../../platform/worker-end.ts";
import type { PrintAnswer, PrintRequest } from "./print-worker.ts";

const MOST_MS = 60_000;
const MOST_MB = 1024;
/** Print workers running at once. */
export const MOST_WORKERS = 2;

const CALLED_OFF = "A newer printout was asked for.";

let running = 0;
const waiting: (() => void)[] = [];

/** Workers running now, for tests. */
export const printWorkersRunning = () => running;

/** A turn to run a worker: resolves true when it is this one's, false when called off first. */
function turn(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (running < MOST_WORKERS) {
    running++;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const go = () => {
      signal?.removeEventListener("abort", off);
      running++;
      resolve(true);
    };
    const off = () => {
      const at = waiting.indexOf(go);
      if (at >= 0) waiting.splice(at, 1);
      resolve(false);
    };
    waiting.push(go);
    signal?.addEventListener("abort", off, { once: true });
  });
}

function release() {
  running--;
  const next = waiting.shift();
  if (next) next();
}

export async function inWorker(request: PrintRequest, signal?: AbortSignal): Promise<PrintAnswer> {
  if (!(await turn(signal))) return { ok: false, message: CALLED_OFF };
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  // In the bundle every worker sits beside the main file under its own name (scripts/bundle/build.ts).
  const url = new URL(ext === "ts" ? "./print-worker.ts" : "./print-worker.js", import.meta.url);
  let worker: Worker;
  try {
    worker = new Worker(url, {
      workerData: request,
      resourceLimits: { maxOldGenerationSizeMb: MOST_MB },
    });
    watchLoaded(worker);
  } catch (e) {
    release();
    return { ok: false, message: String(e) };
  }
  return new Promise<PrintAnswer>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (answer: PrintAnswer) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      // Its turn is given back once the worker has ended, so no more than two are ever alive.
      void stopPlainWorker(worker)
        .catch(() => {})
        .finally(release);
      resolve(answer);
    };
    const stop = () => finish({ ok: false, message: CALLED_OFF });
    worker.on("message", (m: PrintAnswer) => finish(m));
    worker.on("error", (e) => finish({ ok: false, message: String(e) }));
    worker.on("exit", () => finish({ ok: false, message: "The printout could not be made." }));
    timer = setTimeout(
      () => finish({ ok: false, message: "Making the printout took too long." }),
      MOST_MS,
    );
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
  });
}
