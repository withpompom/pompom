// The server's counter of completion's phrases (docs/completion-plan.md, section 3): one worker,
// one note at a time, a queue of at most 64 notes. A newer save of a note still waiting replaces
// the older one, whose caller is told it was superseded; past 64, the oldest waiting is dropped.
// The worker starts when first needed and again after it fails.
import { Worker } from "node:worker_threads";
import {
  endWorker,
  type ParagraphPhrases,
  type PhraseCounter,
  SupersededError,
  watchLoaded,
} from "@pompom/core";
import type { PhraseMessage, PhraseRequest } from "./phrase-worker.ts";

const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";

/** At most this many notes waiting to be counted. */
export const PHRASE_QUEUE = 64;

interface Job {
  id: number;
  path: string;
  text: string;
  resolve: (p: ParagraphPhrases[]) => void;
  reject: (e: Error) => void;
}

export class PhraseCounterHost {
  #worker: Worker | null = null;
  #waiting: Job[] = [];
  #running: Job | undefined;
  #next = 1;
  #closed = false;

  readonly count: PhraseCounter = (path, text) =>
    new Promise((resolve, reject) => {
      if (this.#closed) return reject(new Error("The server is stopping"));
      const older = this.#waiting.findIndex((j) => j.path === path);
      if (older >= 0) this.#waiting.splice(older, 1)[0]?.reject(new SupersededError());
      if (this.#waiting.length >= PHRASE_QUEUE)
        this.#waiting.shift()?.reject(new Error("Too many notes waiting to be counted"));
      this.#waiting.push({ id: this.#next++, path, text, resolve, reject });
      this.#pump();
    });

  /**
   * Starts the worker ahead of the first count, so the first phrase after the server starts is not
   * lost to the worker's own start-up (it loads core before it can count).
   */
  warm() {
    if (!this.#closed) this.#ensure();
  }

  /** Whether the worker is running, for tests. */
  get started(): boolean {
    return this.#worker !== null;
  }

  #pump() {
    if (this.#running || this.#closed) return;
    const job = this.#waiting.shift();
    if (!job) return;
    this.#running = job;
    this.#ensure().postMessage({
      id: job.id,
      path: job.path,
      text: job.text,
    } satisfies PhraseRequest);
  }

  #ensure(): Worker {
    if (this.#worker) return this.#worker;
    // It imports core, which loads better-sqlite3: never ended before it says it has loaded.
    const worker = watchLoaded(new Worker(new URL(`./phrase-worker.${ext}`, import.meta.url)));
    worker.on("message", (m: PhraseMessage) => {
      const job = this.#running;
      if (!job || !("id" in m) || job.id !== m.id) return;
      this.#running = undefined;
      if ("error" in m) job.reject(new Error(m.error));
      else job.resolve(m.paragraphs);
      this.#pump();
    });
    const lost = (why: string) => {
      if (this.#worker !== worker) return;
      this.#worker = null;
      const job = this.#running;
      this.#running = undefined;
      job?.reject(new Error(why));
      this.#pump();
    };
    worker.on("error", (e) => lost(`Counting phrases stopped: ${e.message}`));
    worker.on("exit", () => lost("Counting phrases stopped"));
    // Never keeps the server running by itself.
    worker.unref();
    this.#worker = worker;
    return worker;
  }

  async close() {
    this.#closed = true;
    for (const j of this.#waiting.splice(0)) j.reject(new Error("The server is stopping"));
    this.#running?.reject(new Error("The server is stopping"));
    this.#running = undefined;
    const w = this.#worker;
    this.#worker = null;
    if (w) await endWorker(w);
  }
}
