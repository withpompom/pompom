// Searches off the main thread (docs/ask-followups-plan.md, section 6): Ask's retrieval searches,
// each a full search that takes 100 to 250 ms at 100,000 notes, held the command bar's typing while
// they ran. Here they run in workers, one per index and lane: Ask's, and the command bar's own, so a
// keystroke's search never queues behind Ask's. Each is started when first asked and ended after
// two idle minutes; it keeps the process alive only while it is asked. A worker that fails, or does
// not answer in time, gives no answer: the caller searches as it did before.
import { Worker } from "node:worker_threads";
import { endWorker, watchLoaded } from "../platform/worker-end.ts";
import type { SearchOptions, SearchResult } from "./search.ts";
import type { SearchAnswer, SearchRequest, SearchWorkerData } from "./search-worker.ts";
import type { SearchIndex } from "./store.ts";

/** End a worker after this long with nothing asked. */
const IDLE_MS = 2 * 60 * 1000;
/** Give up on an answer after this long: Ask's searches, and the bar's, which a keystroke waits for. */
const MOST_MS = { ask: 15_000, bar: 2_000 } as const;

/** A worker of its own for each: Ask's retrieval, and the command bar's searches. */
export type SearchLane = keyof typeof MOST_MS;

const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";

interface Thread {
  worker: Worker;
  waiting: Map<number, (a: SearchAnswer | undefined) => void>;
  idle: NodeJS.Timeout | undefined;
  /** The newest request that may be skipped once a newer one is sent, shared with the worker. */
  newest: Int32Array;
  /** Set once the worker is being ended, shared with it. */
  ended: Int32Array;
  /** A request failed in the worker, perhaps before it took in the names sent with it. */
  namesLost: boolean;
  /** How many requests failed: an answer to one sent before a failure is not taken. */
  failures: number;
  /** It has answered: its index is open and its resolver built. */
  ready: boolean;
}

const threads = new WeakMap<SearchIndex, Map<SearchLane, Thread>>();
let next = 1;

function threadOf(index: SearchIndex, lane: SearchLane): Thread | undefined {
  return threads.get(index)?.get(lane);
}

function forget(index: SearchIndex, lane: SearchLane, t: Thread) {
  const lanes = threads.get(index);
  if (lanes?.get(lane) === t) lanes.delete(lane);
}

/** A worker still loading sees `ended` at its first request and leaves before opening the index. */
function endThread(t: Thread) {
  Atomics.store(t.ended, 0, 1);
  void endWorker(t.worker);
}

function threadFor(index: SearchIndex, lane: SearchLane): Thread {
  const had = threadOf(index, lane);
  if (had) return had;
  const newest = new Int32Array(new SharedArrayBuffer(4));
  const ended = new Int32Array(new SharedArrayBuffer(4));
  const worker = watchLoaded(
    new Worker(new URL(`./search-worker.${ext}`, import.meta.url), {
      workerData: {
        root: index.vault.root,
        cacheDir: index.cacheDir,
        newest,
        ended,
      } satisfies SearchWorkerData,
    }),
  );
  const t: Thread = {
    worker,
    waiting: new Map(),
    idle: undefined,
    newest,
    ended,
    namesLost: false,
    failures: 0,
    ready: false,
  };
  const end = () => {
    forget(index, lane, t);
    clearTimeout(t.idle);
    for (const settle of [...t.waiting.values()]) settle(undefined);
  };
  worker.on("message", (a: SearchAnswer | { type: "loaded" }) => {
    if ("type" in a) return;
    const waiting = t.waiting.get(a.id);
    if (waiting) return waiting(a);
    // A request given up on that then failed: its names may not have been taken in, so they are
    // sent again, and no answer to a request sent before this is known is taken (Codex review).
    if (!a.ok && !a.superseded) {
      t.namesLost = true;
      t.failures++;
    }
  });
  worker.on("error", end);
  worker.on("exit", end);
  worker.unref();
  const lanes = threads.get(index) ?? new Map<SearchLane, Thread>();
  threads.set(index, lanes);
  lanes.set(lane, t);
  return t;
}

/** What a worker answered: its searches at one state of the index, skipped, or nothing. */
type Asked = { revision: number; lists: Map<string, SearchResult[]> } | "superseded" | undefined;

function askThread(
  index: SearchIndex,
  lane: SearchLane,
  queries: string[],
  options: SearchOptions,
  o: { warm?: true; skippable?: true; most?: number },
): Promise<Asked> {
  let t: Thread;
  try {
    t = threadFor(index, lane);
  } catch {
    return Promise.resolve(undefined);
  }
  clearTimeout(t.idle);
  const id = next++;
  const failuresAtSend = t.failures;
  return new Promise((resolve) => {
    let done = false;
    const settle = (a: SearchAnswer | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      t.waiting.delete(id);
      // The worker may have failed before taking in this request's names: send them all next time,
      // and take no answer to a request already sent with only its own (answers come in order).
      if (a && !a.ok && !a.superseded) {
        t.namesLost = true;
        t.failures++;
      }
      if (a?.ok) t.ready = true;
      const got = a?.ok && t.failures !== failuresAtSend ? undefined : a;
      if (t.waiting.size === 0 && threadOf(index, lane) === t) {
        // Nothing asked: the worker no longer keeps the process alive.
        t.worker.unref();
        t.idle = setTimeout(() => {
          // Out of the map first, so a search asked meanwhile starts a new worker.
          forget(index, lane, t);
          endThread(t);
        }, IDLE_MS);
        t.idle.unref();
      }
      resolve(
        got?.ok
          ? { revision: got.revision, lists: new Map(got.lists) }
          : got?.superseded
            ? "superseded"
            : undefined,
      );
    };
    const timer = setTimeout(() => settle(undefined), o.most ?? MOST_MS[lane]);
    timer.unref();
    t.waiting.set(id, settle);
    // Kept alive while it is asked, so a headless `pompom ask` waits for the answer.
    t.worker.ref();
    const taken = index.takeNamesChanged(lane);
    const names = t.namesLost ? "all" : taken;
    t.namesLost = false;
    // Seen by the worker as it takes each request: one sent before this is no longer wanted.
    if (o.skippable) Atomics.store(t.newest, 0, id);
    // Messages are taken in order, so names sent with a request that times out still arrive.
    t.worker.postMessage({
      id,
      names,
      queries,
      options,
      ...(o.warm ? { warm: o.warm } : {}),
      ...(o.skippable ? { skippable: o.skippable } : {}),
    } satisfies SearchRequest);
  });
}

/**
 * Run Ask's searches in its worker, all at one state of the index: what each query found and
 * the index's change counter at that state, or undefined when the worker could not answer.
 */
export async function searchOffThread(
  index: SearchIndex,
  queries: string[],
  options: SearchOptions,
  warm?: true,
): Promise<{ revision: number; lists: Map<string, SearchResult[]> } | undefined> {
  const a = await askThread(index, "ask", queries, options, warm ? { warm } : {});
  return a === "superseded" ? undefined : a;
}

/**
 * One search of the command bar's, in its own lane: what it found and the index's change counter
 * at that state; "superseded" when a newer one was sent before the worker reached it, so this one
 * was not searched; undefined when the worker could not answer within 2 seconds.
 */
export async function searchInBarLane(
  index: SearchIndex,
  query: string,
  options: SearchOptions,
): Promise<{ revision: number; results: SearchResult[] } | "superseded" | undefined> {
  const a = await askThread(index, "bar", [query], options, { skippable: true });
  if (a === "superseded" || a === undefined) return a;
  const results = a.lists.get(query);
  return results ? { revision: a.revision, results } : undefined;
}

/**
 * Start the index's worker, open its index and load what its first search would, finding nothing:
 * asked as Ask begins, so its searches after the model's first call find the worker ready. A
 * worker started cold took 350 to 650 ms more than a warm one, at 10,000 and 100,000 notes.
 */
export function warmSearchThread(index: SearchIndex): void {
  void searchOffThread(index, [], {}, true);
}

/**
 * Whether the bar's worker has answered before, so its index is open and its names built: a
 * keystroke is sent to it only then. A cold one took 350 to 650 ms more, and longer at 100,000
 * notes, than a search on the main thread.
 */
export function barLaneReady(index: SearchIndex): boolean {
  return threadOf(index, "bar")?.ready === true;
}

/** Start the bar's worker and make it ready, finding nothing: the bar searches here meanwhile. */
export async function warmBarLane(index: SearchIndex): Promise<void> {
  // As long as Ask's: a worker opening its index under load may take more than a keystroke may wait.
  await askThread(index, "bar", [], {}, { warm: true, most: MOST_MS.ask });
}

/** Whether the index has a worker in this lane now (tests). */
export function hasSearchThread(index: SearchIndex, lane: SearchLane = "ask"): boolean {
  return threadOf(index, lane) !== undefined;
}

/** End an index's workers now, its index closing; anything still asked gets no answer. */
export function endSearchThread(index: SearchIndex): void {
  const lanes = threads.get(index);
  if (!lanes) return;
  threads.delete(index);
  for (const t of lanes.values()) {
    clearTimeout(t.idle);
    for (const settle of [...t.waiting.values()]) settle(undefined);
    endThread(t);
  }
}
