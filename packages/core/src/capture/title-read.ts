// A page's title and icons for a link (docs/link-titles-plan.md, 4.3), read in a worker with a time
// and memory limit that is ended after each page, as a clip's article was (extract.ts: since 25 December 2026 a process). Parsing an
// untrusted page in the server's own thread let a hostile one hold it for seconds or keep hundreds of
// megabytes (Codex review, 16 November 2026; the user: "cap it before the freeze").
import { Worker } from "node:worker_threads";
import { stopPlainWorker, watchLoaded } from "../platform/worker-end.ts";
import type { TitleAnswer, TitleRequest } from "./title-worker.ts";

export type { TitleAnswer, TitleRequest };

/** How long reading one page's title may take, and how much memory its worker may use, both of its
 * heap's generations (Node's default for the young one alone is 192 MB). A real page of a megabyte
 * is read in under a tenth of the time, and in about half the memory. */
export const TITLE_READ_MS = 3_000;
const MOST_MB = { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 };
/** How many pages are read at once: the fetcher's four at once end before their pages are read, so
 * the readers have their own count, held until a worker has gone (Codex review, 16 November 2026). */
export const TITLE_READERS = 2;
/** How many may wait for a turn; more are answered at once with no title. A wait counts against
 * the same time limit, from when it was asked (Codex recheck, 16 November 2026). */
export const TITLE_WAITING = 8;

let reading = 0;
const waiting: (() => void)[] = [];

/** How many pages are being read now, for the tests. */
export const titleReaders = () => reading;

/** A turn to read, given back once the worker has gone; null when the queue is full or the wait ran
 * past `until`. */
async function turn(until: number): Promise<(() => void) | null> {
  if (reading < TITLE_READERS) reading++;
  else {
    if (waiting.length >= TITLE_WAITING) return null;
    const got = await new Promise<boolean>((resolve) => {
      const go = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(go), 1);
        resolve(false);
      }, until - performance.now());
      // A read still waiting never keeps a closing process alive (Claude review, 17 November 2026).
      timer.unref?.();
      waiting.push(go);
    });
    // A turn handed on keeps `reading` as it was: the reader leaving gave it to this one.
    if (!got) return null;
  }
  return () => {
    const next = waiting.shift();
    if (next) next();
    else reading--;
  };
}

/** The page's title and icons; a page that cannot be read in time or memory has no title, and only
 * the site's usual icon. */
export async function readTitle(
  request: TitleRequest,
  mostMs = TITLE_READ_MS,
): Promise<TitleAnswer> {
  const until = performance.now() + mostMs;
  const done = await turn(until);
  if (!done) return none(request);
  // A turn that came with almost no time left starts no worker: it would only be ended at once
  // (Claude review, 17 November 2026).
  if (until - performance.now() < 100) {
    done();
    return none(request);
  }
  try {
    return await readOne(request, until - performance.now());
  } finally {
    done();
  }
}

/** No title, and the site's usual icon. */
const none = (request: TitleRequest): TitleAnswer => ({
  title: null,
  icons: [new URL("/favicon.ico", request.final).toString()],
});

/** One page in one worker, settled once the worker has gone. */
function readOne(request: TitleRequest, mostMs: number): Promise<TitleAnswer> {
  // The worker runs from the same kind of file as this one: .ts in development, .js when built.
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(new URL(`./title-worker.${ext}`, import.meta.url), {
    workerData: request,
    resourceLimits: MOST_MB,
  });
  watchLoaded(worker);
  return new Promise<TitleAnswer>((resolve) => {
    let done = false;
    const finish = (answer: TitleAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void stopPlainWorker(worker).then(
        () => resolve(answer),
        () => resolve(answer),
      );
    };
    const timer = setTimeout(() => finish(none(request)), mostMs);
    worker.on("message", (m: TitleAnswer) => finish(m));
    worker.on("error", () => finish(none(request)));
    worker.on("exit", () => finish(none(request)));
  });
}
