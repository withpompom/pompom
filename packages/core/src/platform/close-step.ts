import { AsyncLocalStorage } from "node:async_hooks";

export interface WorkerCloseStatus {
  kind: "native" | "model";
  silent: boolean;
  outcome: "waiting" | "spoke" | "exited" | "settlement deadline reached";
}

const closing = new AsyncLocalStorage<Set<WorkerCloseStatus>>();

/** Local diagnostics only; a worker's messages and the user's words are never collected. */
export function recordWorkerClose(status: WorkerCloseStatus): void {
  closing.getStore()?.add(status);
}

/** Names are fixed component names, never paths or note text. No shutdown policy changes. */
export async function timeCloseStep<T>(name: string, step: () => T | Promise<T>): Promise<T> {
  const workers = new Set<WorkerCloseStatus>();
  const start = performance.now();
  return closing.run(workers, async () => {
    try {
      return await step();
    } finally {
      const ms = performance.now() - start;
      if (ms > 5000) {
        const detail = [...workers].map(
          (w) => `${w.kind} worker: silent wait ${w.silent ? "yes" : "no"}, ${w.outcome}`,
        );
        console.warn(
          `Slow close: ${name} took ${(ms / 1000).toFixed(1)} s.${detail.length ? ` ${detail.join("; ")}.` : ""}`,
        );
      }
    }
  });
}
