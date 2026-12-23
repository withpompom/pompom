// Pattern for the find bar (docs/find-replace-plan.md, 4.2): one Web Worker, one limit for the whole
// search (a quarter of a second, counted once the worker is up), at most 10,000 matches, one search
// at a time (a newer one cancels the older), and a stopped worker replaced by a fresh one. As the
// Node runner in core does for the terminal and the server.

/** A pattern's match: its segment, where it is in the segment's words, and its groups. */
export interface PatternHit {
  segment: number;
  from: number;
  to: number;
  groups?: (string | undefined)[];
}

export type PatternFound =
  | { matches: PatternHit[] }
  | { stopped: "limit" | "too-many" | "cancelled" }
  | { error: string };

const LIMIT_MS = 250;
/** How long a fresh worker may take to come up before the limit counts anyway. */
const START_MS = 1000;
const MAX_MATCHES = 10_000;

let worker: Worker | null = null;
let ready = false;
let nextId = 0;
let running: {
  id: number;
  settle: (r: PatternFound) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  start: () => void;
} | null = null;

function fresh(): Worker {
  const w = new Worker(new URL("./findPattern.worker.ts", import.meta.url), { type: "module" });
  ready = false;
  w.onmessage = (e: MessageEvent) => {
    if (worker !== w) return;
    const msg = e.data as {
      ready?: true;
      id?: number;
      matches?: number[];
      groups?: ((string | undefined)[] | null)[];
      tooMany?: true;
      error?: string;
    };
    if (msg.ready) {
      ready = true;
      running?.start();
      return;
    }
    if (!running || running.id !== msg.id) return;
    const { settle, timer } = running;
    clearTimeout(timer);
    running = null;
    if (msg.error !== undefined) settle({ error: msg.error });
    else if (msg.tooMany) settle({ stopped: "too-many" });
    else {
      const flat = msg.matches ?? [];
      const matches: PatternHit[] = [];
      for (let i = 0; i < flat.length; i += 3) {
        const g = msg.groups?.[i / 3];
        matches.push({
          segment: flat[i] as number,
          from: flat[i + 1] as number,
          to: flat[i + 2] as number,
          ...(g ? { groups: g } : {}),
        });
      }
      settle({ matches });
    }
  };
  w.onerror = () => {
    if (worker !== w) return;
    worker = null;
    // Ended, not left running orphaned (Claude's review of step 6).
    w.terminate();
    const r = running;
    running = null;
    if (r) {
      clearTimeout(r.timer);
      r.settle({ error: "The pattern could not be run" });
    }
  };
  return w;
}

/** Ends the worker at once, for a fresh one next time. */
function stop() {
  worker?.terminate();
  worker = null;
  ready = false;
}

/** Cancels the search running, if any. */
export function cancelPattern() {
  if (!running) return;
  const { settle, timer } = running;
  clearTimeout(timer);
  running = null;
  stop();
  settle({ stopped: "cancelled" });
}

/** Matches a pattern over segments of shown words, within the one limit. */
export function runPattern(
  source: string,
  matchCase: boolean,
  segments: readonly string[],
): Promise<PatternFound> {
  cancelPattern();
  worker ??= fresh();
  const id = ++nextId;
  return new Promise((settle) => {
    const job: NonNullable<typeof running> = {
      id,
      settle,
      timer: undefined,
      start: () => {
        if (job.timer !== undefined || running?.id !== id) return;
        job.timer = setTimeout(() => {
          if (running?.id !== id) return;
          running = null;
          stop();
          settle({ stopped: "limit" });
        }, LIMIT_MS);
      },
    };
    running = job;
    if (ready) job.start();
    else setTimeout(job.start, START_MS);
    (worker as Worker).postMessage({ id, source, matchCase, segments, max: MAX_MATCHES });
  });
}
