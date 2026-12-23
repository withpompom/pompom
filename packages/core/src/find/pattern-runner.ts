// Pattern's shared Node runner (docs/find-replace-plan.md, 4.2). One worker for the
// process, used by the server and the headless terminal alike, so `note find --pattern` with no
// server running has the same guard as the page's Web Worker: one limit for the whole search (a
// quarter of a second), at most 10,000 matches, one search at a time (a newer one from the same
// caller cancels that caller's older one; other callers' searches wait their turn, Codex review 17
// November 2026), and a stopped worker replaced by a fresh one. The process is kept alive while a
// search waits or runs, and only then, so a cold headless `note find` answers before it ends. The limit starts once the worker is up, so a
// cold start never eats a slow pattern's quarter second. Node only; the page has its own worker.

import { Worker } from "node:worker_threads";
import { stopPlainWorker, watchLoaded } from "../platform/worker-end.ts";

/** The worker's code, as plain JavaScript: no build step, no import from the package. */
const WORKER = `
const { parentPort } = require("node:worker_threads");
parentPort.on("message", ({ id, source, flags, segments, max }) => {
  let re;
  try { re = new RegExp(source, flags + "g"); }
  catch (e) { parentPort.postMessage({ id, error: String(e.message) }); return; }
  const out = [];
  const groups = [];
  for (let s = 0; s < segments.length; s++) {
    const text = segments[s];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] === "") {
        // An empty match moves on by one code point, never splitting a pair.
        const c = text.codePointAt(re.lastIndex);
        re.lastIndex += c !== undefined && c > 0xffff ? 2 : 1;
        if (re.lastIndex > text.length) break;
        continue;
      }
      out.push(s, m.index, m.index + m[0].length);
      groups.push(m.length > 1 ? m.slice(1, 10) : null);
      if (out.length / 3 > max) { parentPort.postMessage({ id, tooMany: true }); return; }
    }
  }
  parentPort.postMessage({ id, matches: out, groups });
});
`;

/** A match: its segment, where it is in the segment's words, and its groups (`$1` to `$9`). */
export interface PatternMatch {
  segment: number;
  from: number;
  to: number;
  groups?: (string | undefined)[];
}

export type PatternResult =
  | { matches: PatternMatch[] }
  | { stopped: "limit" | "too-many" | "cancelled" }
  | { error: string };

export interface PatternRequest {
  source: string;
  matchCase: boolean;
  segments: readonly string[];
}

const LIMIT_MS = 250;
/** How long a fresh worker may take to come up before the limit counts anyway. */
const START_MS = 1000;
const MAX_MATCHES = 10_000;

let worker: Worker | null = null;
/** Whether the worker has started, so its time can count. */
let online = false;
let nextId = 0;

interface Job {
  id: number;
  caller: string;
  req: PatternRequest;
  settle: (r: PatternResult) => void;
  timer: NodeJS.Timeout | undefined;
  start: () => void;
}
/** The search the worker has now, and those waiting for it, oldest first. */
let running: Job | null = null;
const waiting: Job[] = [];

/** How a worker is made: replaced in tests, to make one that cannot start. */
const defaultWorker = (): Worker => watchLoaded(new Worker(WORKER, { eval: true }));
let makeWorker = defaultWorker;
export function setWorkerMakerForTests(make?: () => Worker): void {
  makeWorker = make ?? defaultWorker;
}
const COULD_NOT = "Pompom could not start the search. Try again.";

function fresh(): Worker {
  const w = makeWorker();
  online = false;
  w.on("online", () => {
    if (worker !== w) return;
    online = true;
    running?.start();
  });
  w.on(
    "message",
    (msg: {
      id: number;
      matches?: number[];
      groups?: ((string | undefined)[] | null)[];
      tooMany?: boolean;
      error?: string;
    }) => {
      if (!running || running.id !== msg.id) return;
      if (msg.error !== undefined) finish({ error: msg.error });
      else if (msg.tooMany) finish({ stopped: "too-many" });
      else {
        const flat = msg.matches ?? [];
        const matches: PatternMatch[] = [];
        for (let i = 0; i < flat.length; i += 3) {
          const g = msg.groups?.[i / 3];
          matches.push({
            segment: flat[i] as number,
            from: flat[i + 1] as number,
            to: flat[i + 2] as number,
            ...(g ? { groups: g } : {}),
          });
        }
        finish({ matches });
      }
    },
  );
  w.on("error", () => {
    if (worker !== w) return;
    worker = null;
    online = false;
    // A worker that fails mid-search must not leave its search, and those waiting, hanging.
    if (running) finish({ stopped: "cancelled" });
  });
  // The process may end while the runner waits for work. After the listeners: adding a "message"
  // listener refs the worker's port again, which kept the headless terminal from ending. A search
  // refs it again while it waits or runs (next()).
  w.unref();
  return w;
}

/** Ends the worker at once (a search past its limit, or cancelled), for a fresh one next time. */
function stop(): void {
  const w = worker;
  worker = null;
  online = false;
  if (w) void stopPlainWorker(w);
}

/** The running search is answered; the next one waiting, if any, starts. */
function finish(r: PatternResult): void {
  const job = running;
  if (!job) return;
  clearTimeout(job.timer);
  running = null;
  job.settle(r);
  next();
}

function next(): void {
  if (running) return;
  const job = waiting.shift();
  if (!job) {
    worker?.unref();
    return;
  }
  try {
    worker ??= fresh();
    // Kept alive while a search needs the worker, its start included (Codex review, 17 November).
    worker.ref();
    worker.postMessage({
      id: job.id,
      source: job.req.source,
      flags: job.req.matchCase ? "um" : "umi",
      segments: job.req.segments,
      max: MAX_MATCHES,
    });
  } catch {
    // No thread to be had (the system's limit, say): this search is answered, never left waiting,
    // and nothing escapes into a timer's callback; the next one tries again (Codex recheck).
    stop();
    job.settle({ error: COULD_NOT });
    next();
    return;
  }
  running = job;
  if (online) job.start();
  // A worker that never comes up still meets a limit.
  else setTimeout(job.start, START_MS).unref();
}

/**
 * Matches a pattern over segments, within the one limit. A newer call from the same caller cancels
 * that caller's older one; another caller's search waits for the worker, so one guest's search
 * never cancels another's, nor the owner's replacement.
 */
export function runPattern(req: PatternRequest, caller = "here"): Promise<PatternResult> {
  for (let i = waiting.length - 1; i >= 0; i--) {
    const old = waiting[i] as Job;
    if (old.caller !== caller) continue;
    waiting.splice(i, 1);
    old.settle({ stopped: "cancelled" });
  }
  if (running?.caller === caller) {
    stop();
    finish({ stopped: "cancelled" });
  }
  const id = ++nextId;
  return new Promise((settle) => {
    const job: Job = {
      id,
      caller,
      req,
      settle,
      timer: undefined,
      // The limit counts from when the worker can run, once.
      start: () => {
        if (job.timer !== undefined || running !== job) return;
        job.timer = setTimeout(() => {
          if (running !== job) return;
          stop();
          finish({ stopped: "limit" });
        }, LIMIT_MS);
      },
    };
    waiting.push(job);
    next();
  });
}

/** For tests and a clean exit. */
export async function closePatternRunner(): Promise<void> {
  const w = worker;
  worker = null;
  online = false;
  if (w) await stopPlainWorker(w);
}
