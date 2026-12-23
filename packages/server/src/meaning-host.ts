// Search by meaning in the server (docs/search-by-meaning-plan.md, sections 3, 4 and 8). The finder's
// worker starts once a model is usable and stays warm, so a cold search costs only the model. The model's worker
// starts on the first search or when there is reading to do, and ends after two idle minutes: no
// search waiting and nothing left to read. The download runs here, in the background: at start when
// the user said yes and the file is not here yet, or on Get it; Stop withdraws the yes, a
// shutdown does not.
import { Worker } from "node:worker_threads";
import {
  BGE_M3,
  CommandError,
  clearWanted,
  endModelWorker,
  endWorker,
  type GetOptions,
  getModelFiles,
  isWanted,
  KeepPartial,
  type MeaningAnswer,
  type MeaningService,
  type MeaningStatus,
  MODEL_END_MS,
  markAccepted,
  markWanted,
  modelStateOf,
  observeWorkerClose,
  type ReaderEvent,
  recordBytes,
  removeModel,
  watchLoaded,
} from "@pompom/core";
import type { MeaningFinderMessage, MeaningFinderRequest } from "./meaning-finder.ts";
import type { MeaningMessage, MeaningRequest } from "./meaning-worker.ts";
import { RANK, type ReadersTurns, type Turn } from "./readers-turns.ts";

const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";

/** The model's worker ends after this long with nothing to do. */
export const MEANING_IDLE_MS = 2 * 60 * 1000;
/**
 * After a search the model keeps the turn this long, though Related notes waits to read: someone
 * searching types the next search within moments, and loading the model again costs seconds.
 */
export const MEANING_HOLD_MS = 30 * 1000;

export interface MeaningHostOptions {
  vaultRoot: string;
  cacheDir: string;
  /** The model's folder, `models/bge-m3-q8` in the machine's own folder. */
  modelDir: string;
  /** The machine's own folder, where the yes is kept. */
  machineRoot: string;
  /** Tests only: the small fake model, with no download. */
  testModel?: boolean;
  /** Filing by meaning is on: the reader embeds a day's passages too (its plan, section 2.2). */
  filingMeaning?: boolean;
  idleMs?: number;
  /** Tests only: other files than the model's, fetched another way, for the download's tests. */
  testGet?: Pick<GetOptions, "request" | "files">;
  /** Tests only: how long a search keeps the turn. */
  holdMs?: number;
  log?: (line: string) => void;
  /** Taking turns with Related notes' reader, so the two models are never loaded at once. */
  turns?: ReadersTurns;
  /**
   * Related notes is on: the model's worker makes its rows from the pieces (step 9, part 3), told
   * here for Related's finder; and when the model's file is removed Related goes back (part 7).
   */
  related?: { event(e: ReaderEvent): void; removed(): void; ready(): void };
}

/** What a model worker says of its reading: heard only from the one in use. */
const SAYS_STATE = new Set(["idle", "progress", "failed"]);

export class MeaningHost implements MeaningService {
  readonly o: MeaningHostOptions;
  #model: Worker | null = null;
  #modelReady: Promise<void> | null = null;
  #finder: Worker | null = null;
  #finderReady: Promise<void> = Promise.resolve();
  #modelCheck: ReturnType<typeof setInterval> | undefined;
  #ids = 0;
  #asks = new Map<number, (m: MeaningMessage) => void>();
  #finds = new Map<number, (m: MeaningFinderMessage) => void>();
  #idle: ReturnType<typeof setTimeout> | undefined;
  #reading = false;
  /** Readings posted to the model's worker and not yet answered idle: one idle answers each. */
  #outstanding = 0;
  #pending: string[] | "all" | null = null;
  #writing = false;
  #battery = false;
  #closed = false;
  #getting: AbortController | null = null;
  #download: Promise<void> | null = null;
  #got = 0;
  #failed: string | undefined;
  #read = 0;
  #total = 0;
  #pieces = 0;
  #complete = false;
  #unreadable = 0;
  /** The file is here but failed its check: nothing loads it until it is got again. */
  #damaged = false;
  /** Being removed: no search or reading starts the model meanwhile. */
  #removing = false;
  /** The reader the model's worker reads and asks with (model, runner, pooling). */
  #reader: string | null = null;
  /** Searches under way, from asking to the finder's answer. */
  #searching = 0;
  /** Until when the last search keeps the turn. */
  #heldUntil = 0;
  #holdTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by Remove and close: a model's start that waited on the turn meanwhile is dropped. */
  #gen = 0;
  /** Model workers alive, ending ones included. */
  #live = 0;
  /** Model workers asked to end and not yet gone: close and remove wait for them too (Claude review). */
  #ending = new Map<Promise<void>, () => void>();
  /** The current model's ending, bound where its worker is made. */
  #end: () => Promise<void> = () => Promise.resolve();

  constructor(o: MeaningHostOptions) {
    this.o = o;
    if (this.#here()) this.#finderReady = this.#startFinder();
    else {
      // A file added outside Get it is noticed too; no finder opens the cache meanwhile.
      this.#modelCheck = setInterval(() => {
        if (this.#here()) {
          clearInterval(this.#modelCheck);
          this.changed("all");
        }
      }, 2000);
      this.#modelCheck.unref();
    }
    o.turns?.join("meaning", {
      rank: () =>
        this.#searching > 0 || this.#asks.size > 0 || Date.now() < this.#heldUntil
          ? RANK.search
          : this.#reading || this.#pending
            ? RANK.meaningReading
            : RANK.idle,
      giveWay: () => this.#giveWay(),
    });
    // A yes kept from the install or an earlier Get it: the download goes on, so a reboot or an update never
    // turns a yes back into Get it.
    if (!o.testModel && isWanted(BGE_M3, o.machineRoot) && !this.#here()) this.get();
  }

  /** The model's file is here and usable: Related notes reads by its pieces (step 9, part 5). */
  here(): boolean {
    return !this.#removed && this.#here();
  }

  /** Removed, and not got again since (the test model has no file to remove). */
  #removed = false;

  #here() {
    if (this.#damaged || this.#removing) return false;
    return !!this.o.testModel || modelStateOf(BGE_M3, this.o.modelDir).state === "here";
  }

  status(): MeaningStatus {
    const m = modelStateOf(BGE_M3, this.o.modelDir, this.#getting !== null);
    return {
      model: this.#here()
        ? "here"
        : m.state === "getting"
          ? "getting"
          : this.#damaged
            ? "damaged"
            : "missing",
      got: this.#getting ? this.#got : m.state === "getting" ? m.got : 0,
      size: recordBytes(BGE_M3),
      ...(this.#failed ? { failed: this.#failed } : {}),
      wanted: isWanted(BGE_M3, this.o.machineRoot),
      warm: this.#model !== null,
      reading: this.#reading,
      read: this.#read,
      total: this.#total,
      pieces: this.#pieces,
      complete: this.#complete,
      unreadable: this.#unreadable,
      // Waiting is said while anything is still to read: the first reading, or notes changed
      // since (a day's passages for filing's card, docs/filing-meaning-plan.md section 1).
      ...((this.#writing || this.#battery) && (!this.#complete || this.#reading || this.#pending)
        ? { paused: this.#writing ? ("writing" as const) : ("battery" as const) }
        : {}),
    };
  }

  /** Notes changed, added or removed: read once the model is here. */
  changed(paths: string[] | "all") {
    if (this.#closed) return;
    if (!this.#here()) {
      this.#pending = "all";
      return;
    }
    if (paths === "all" || this.#pending === "all") this.#pending = "all";
    else this.#pending = [...(this.#pending ?? []), ...paths];
    if (!this.#finder) this.#finderReady = this.#startFinder();
    // While the user writes, or on battery, a model not yet up is not started for reading: loading it
    // costs seconds of work (rule 15) and over a gigabyte held. It starts once that ends (Fable).
    this.o.turns?.poke();
    if ((this.#writing || this.#battery) && !this.#model) return;
    void this.#ensureModel().then(() => this.#flush());
  }

  /** The user is writing: no model runs meanwhile. */
  writing(on: boolean) {
    if (on === this.#writing) return;
    this.#writing = on;
    this.#post({ type: "writing", writing: on });
    if (!on && !this.#battery && this.#pending && !this.#closed && this.#here())
      void this.#ensureModel().then(() => this.#flush());
  }

  battery(on: boolean) {
    if (on === this.#battery) return;
    this.#battery = on;
    this.#post({ type: "battery", onBattery: on });
    if (!on && !this.#writing && this.#pending && !this.#closed && this.#here())
      void this.#ensureModel().then(() => this.#flush());
  }

  async search(
    tab: string,
    text: string,
    o: { limit?: number; signal?: AbortSignal; skip?: string[] } = {},
  ): Promise<MeaningAnswer> {
    if (this.#closed || !this.#here()) return { state: "no model" };
    this.#searching++;
    this.o.turns?.poke();
    try {
      return await this.#search(tab, text, o);
    } finally {
      this.#searching--;
      // The turn is kept a little while for the next search, then Related notes may read.
      const hold = this.o.holdMs ?? MEANING_HOLD_MS;
      this.#heldUntil = Date.now() + hold;
      clearTimeout(this.#holdTimer);
      this.#holdTimer = setTimeout(() => this.o.turns?.poke(), hold + 1);
      this.#holdTimer.unref?.();
    }
  }

  async #search(
    tab: string,
    text: string,
    o: { limit?: number; signal?: AbortSignal; skip?: string[] },
  ): Promise<MeaningAnswer> {
    await this.#ensureModel();
    if (o.signal?.aborted) {
      // Its idle timer still starts, or a model woken for nothing stays up (Fable's review).
      this.#settle();
      return { state: "stale" };
    }
    if (!this.#model) return { state: "unavailable" };
    const reader = this.#reader;
    const id = ++this.#ids;
    const asked = await new Promise<MeaningMessage>((resolve) => {
      this.#asks.set(id, resolve);
      o.signal?.addEventListener("abort", () => this.#post({ type: "stale", id }), { once: true });
      this.#post({ type: "ask", id, tab, text });
    });
    this.#settle();
    if (asked.type !== "asked") return { state: "unavailable" };
    // No vector: a newer search from the same tab replaced it, or its signal stopped it.
    if (!asked.vector || reader === null) return { state: "stale" };
    if (!this.#finder) this.#finderReady = this.#startFinder();
    await this.#finderReady;
    if (!this.#finder) return { state: "unavailable" };
    const fid = ++this.#ids;
    const found = await new Promise<MeaningFinderMessage>((resolve) => {
      this.#finds.set(fid, resolve);
      this.#toFinder({
        type: "find",
        id: fid,
        vector: asked.vector as Float32Array,
        limit: o.limit ?? 20,
        model: reader,
        skip: o.skip ?? [],
      });
    });
    if (found.type !== "found") return { state: "unavailable" };
    return found.other ? { state: "other model" } : { state: "ready", found: found.found };
  }

  async findStored(
    vector: Float32Array,
    model: string,
    o: { limit?: number; skip?: string[] } = {},
  ): Promise<MeaningAnswer> {
    if (this.#closed) return { state: "unavailable" };
    // The model removed: its cache stays, but nothing is offered from it (filing-meaning-plan.md, 1).
    if (!this.#here()) return { state: "no model" };
    if (!this.#finder) this.#finderReady = this.#startFinder();
    await this.#finderReady;
    if (!this.#finder) return { state: "unavailable" };
    const fid = ++this.#ids;
    const found = await new Promise<MeaningFinderMessage>((resolve) => {
      this.#finds.set(fid, resolve);
      this.#toFinder({
        type: "find",
        id: fid,
        vector,
        limit: o.limit ?? 20,
        model,
        skip: o.skip ?? [],
      });
    });
    if (found.type !== "found") return { state: "unavailable" };
    return found.other
      ? { state: "other model" }
      : { state: "ready", found: found.found, rev: found.rev };
  }

  get() {
    if (this.#getting || this.#closed || this.#removing || this.#here()) return;
    this.#removed = false;
    markWanted(BGE_M3, this.o.machineRoot);
    // A file that failed its check goes, so the download fetches it whole and checks it again.
    if (this.#damaged) {
      try {
        removeModel(this.o.modelDir);
      } catch (e) {
        this.o.log?.(
          `Search by meaning could not remove its damaged file: ${(e as Error).message}`,
        );
      }
    }
    const stop = new AbortController();
    this.#getting = stop;
    this.#got = 0;
    this.#failed = undefined;
    this.#download = getModelFiles(BGE_M3, {
      ...this.o.testGet,
      dir: this.o.modelDir,
      signal: stop.signal,
      onProgress: (got) => {
        this.#got = got;
      },
    }).then(
      () => {
        this.#getting = null;
        this.#damaged = false;
        this.changed("all");
      },
      (e: Error) => {
        this.#getting = null;
        // Stop, Remove and a shutdown are not failures to report.
        if (stop.signal.aborted) return;
        this.#failed = e.message;
        this.o.log?.(`Search by meaning's file: ${e.message}`);
      },
    );
  }

  /** Stop a download and withdraw the yes: only Stop does, never a shutdown. */
  stop() {
    this.#getting?.abort();
    clearWanted(BGE_M3, this.o.machineRoot);
  }

  async remove() {
    // Set before the first wait, so no search or change starts the model while the file goes.
    this.#removing = true;
    this.#gen++;
    try {
      this.stop();
      await this.#download;
      // The model's worker holds the file: let it go first.
      clearTimeout(this.#idle);
      const w = this.#model;
      this.#model = null;
      this.#modelReady = null;
      this.#reading = false;
      this.#outstanding = 0;
      if (w) this.#end();
      const gone = await this.#endingGone();
      this.#unavailable();
      // One stuck in a run past the limit is still alive and holds the file: never removed under
      // it (Codex recheck).
      if (!gone)
        throw new CommandError(
          "refused",
          "The model is still finishing a piece of reading, so it was not removed. Try again in a minute.",
        );
      removeModel(this.o.modelDir);
      this.#damaged = false;
      this.#removed = true;
    } finally {
      this.#removing = false;
    }
    // Related notes reads with e5-small again; the generation made from pieces goes (part 7).
    this.o.related?.removed();
  }

  /** Tests only: the finder's worker, to end it as a crash would. */
  testFinder(): Worker | null {
    return this.#finder;
  }

  /** What the model's worker was asked and will not answer: said as unavailable. */
  #unavailable() {
    for (const r of this.#asks.values()) r({ type: "error", id: 0, message: "unavailable" });
    this.#asks.clear();
  }

  async close() {
    this.#closed = true;
    clearInterval(this.#modelCheck);
    this.#gen++;
    clearTimeout(this.#holdTimer);
    this.o.turns?.leave("meaning");
    this.#getting?.abort(new KeepPartial());
    await this.#download;
    clearTimeout(this.#idle);
    // Every model worker still ending (given way, idle) as well as the one in use: the process
    // must not end with one inside a run (Claude review).
    if (this.#model) this.#end();
    await Promise.all([this.#endingGone(), this.#finder && endWorker(this.#finder)]);
    this.#model = null;
    this.#finder = null;
    this.#unavailable();
    for (const r of this.#finds.values()) r({ type: "error", message: "closed" });
    this.#finds.clear();
  }

  #post(m: MeaningRequest) {
    this.#model?.postMessage(m);
  }

  #toFinder(m: MeaningFinderRequest) {
    this.#finder?.postMessage(m);
  }

  #flush() {
    if (!this.#pending || !this.#model || !this.#modelReady) return;
    this.#reading = true;
    this.#outstanding++;
    this.#post({ type: "changed", paths: this.#pending });
    this.#pending = null;
    clearTimeout(this.#idle);
  }

  /** Nothing waiting and nothing to read: the model's worker ends after the idle time. */
  #settle() {
    clearTimeout(this.#idle);
    if (this.#reading || this.#asks.size > 0 || !this.#model) return;
    this.#idle = setTimeout(() => {
      const w = this.#model;
      if (!w || this.#reading || this.#asks.size > 0) return;
      this.#model = null;
      this.#modelReady = null;
      void this.#end();
    }, this.o.idleMs ?? MEANING_IDLE_MS);
  }

  #startFinder(): Promise<void> {
    // The finder rebuilds from meaning.db, including events written before it starts.
    const finder = watchLoaded(
      new Worker(new URL(`./meaning-finder.${ext}`, import.meta.url), {
        workerData: { cacheDir: this.o.cacheDir },
      }),
    );
    this.#finder = finder;
    let settled: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      settled = resolve;
      finder.on("message", (m: MeaningFinderMessage) => {
        if (m.type === "ready") {
          this.#pieces = m.pieces;
          this.#complete = m.complete;
          resolve();
        } else if (m.type === "pieces") this.#pieces = m.pieces;
        else if (m.type === "found" || (m.type === "error" && m.id !== undefined)) {
          const id = m.id as number;
          const r = this.#finds.get(id);
          this.#finds.delete(id);
          r?.(m);
        } else if (m.type === "error") {
          this.o.log?.(`Search by meaning: ${m.message}`);
          resolve();
        }
      });
    });
    finder.on("error", (e) => this.o.log?.(`Search by meaning's finder stopped: ${e.message}`));
    finder.on("exit", () => {
      // It died (out of memory, an error): what it was asked is answered as unavailable, and the
      // next search starts another, which loads from meaning.db afresh.
      settled();
      if (this.#finder !== finder) return;
      this.#finder = null;
      for (const r of this.#finds.values()) r({ type: "error", message: "unavailable" });
      this.#finds.clear();
    });
    return ready;
  }

  /** Wait until every model worker ending has gone, or the limit: true if none is left. */
  async #endingGone(): Promise<boolean> {
    for (const observe of this.#ending.values()) observe();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(this.#ending.keys()),
      new Promise((resolve) => {
        timer = setTimeout(resolve, MODEL_END_MS);
      }),
    ]);
    clearTimeout(timer);
    return this.#ending.size === 0;
  }

  /**
   * Related notes needs the turn: the model's worker ends now, and what it was reading is read
   * again at its next turn (the reader skips what it has). Never asked while a search is under way.
   */
  #giveWay(): boolean {
    const w = this.#model;
    if (!w) return false;
    clearTimeout(this.#idle);
    this.#model = null;
    this.#modelReady = null;
    if (this.#reading) this.#pending = "all";
    this.#reading = false;
    this.#outstanding = 0;
    this.#unavailable();
    // Ends once the run in flight is over (stopped inside one, the whole server aborts); Related
    // notes has the turn when it has gone.
    // Asked for again once it has gone (Codex: asked at once, the turns could hand it straight
    // back while the old one finished its run); it then waits until Related notes' reader has gone.
    void this.#end().then(() => {
      if (this.#closed || this.#removing || this.#model) return;
      if (this.#pending && !this.#writing && !this.#battery && this.#here())
        void this.#ensureModel().then(() => this.#flush());
    });
    return true;
  }

  /** Tests only: how many model workers are alive, ending ones included. */
  get testLive(): number {
    return this.#live;
  }

  #ensureModel(): Promise<void> {
    if (this.#modelReady) return this.#modelReady;
    const turns = this.o.turns;
    if (!turns) return this.#startModel(null);
    const gen = this.#gen;
    const ready = turns.take("meaning").then((turn) => {
      // Removed, closed or given way while waiting: the turn goes straight back.
      if (gen !== this.#gen || this.#closed || this.#removing || this.#modelReady !== ready) {
        turns.release(turn);
        return;
      }
      if (!turn) return;
      // Nothing to wait on until the worker itself is up.
      this.#modelReady = null;
      return this.#startModel(turn);
    });
    this.#modelReady = ready;
    return ready;
  }

  #startModel(turn: Turn | null): Promise<void> {
    const model = watchLoaded(
      new Worker(new URL(`./meaning-worker.${ext}`, import.meta.url), {
        workerData: {
          vaultRoot: this.o.vaultRoot,
          cacheDir: this.o.cacheDir,
          modelDir: this.o.modelDir,
          testModel: this.o.testModel,
          related: !!this.o.related,
          filingMeaning: !!this.o.filingMeaning,
        },
      }),
    );
    this.#model = model;
    this.#end = () => {
      const gone = new Promise<void>((resolve) => model.once("exit", () => resolve()));
      this.#ending.set(gone, () => observeWorkerClose(model));
      void gone.then(() => this.#ending.delete(gone));
      void endModelWorker(model);
      return gone;
    };
    this.#live++;
    let ready = false;
    let settled: () => void = () => {};
    this.#modelReady = new Promise<void>((resolve) => {
      settled = resolve;
      model.on("message", (m: MeaningMessage) => {
        if (m.type === "ready") {
          ready = true;
          // Asked to end while it loaded: it is not the one in use (Claude review).
          if (this.#model !== model) return resolve();
          this.#reader = m.model;
          model.postMessage({ type: "writing", writing: this.#writing } satisfies MeaningRequest);
          model.postMessage({ type: "battery", onBattery: this.#battery } satisfies MeaningRequest);
          // Related's finder checks it answers from the generation in use: a worker that died
          // between completing the pieces' generation and saying so is caught up here (Codex).
          this.o.related?.ready();
          resolve();
        } else if (!ready && m.type === "error" && m.id === undefined) {
          // It could not start (a damaged file, the lock held): nothing waits on it, and the next
          // search or change tries again; a damaged file is not tried again until it is got again.
          this.o.log?.(`Search by meaning's model could not start: ${m.message}`);
          if (m.damaged) this.#damaged = true;
          if (this.#model === model) {
            this.#model = null;
            this.#modelReady = null;
          }
          void endWorker(model);
          resolve();
        } else if (this.#model === model || !SAYS_STATE.has(m.type)) this.#fromModel(m);
        // An ending worker finishes its run first: what it read still goes to the finder, but its
        // idleness and counts are no longer this host's.
      });
    });
    model.on("error", (e) => this.o.log?.(`Search by meaning's reader failed: ${e.message}`));
    model.on("exit", () => {
      this.#live--;
      settled();
      this.o.turns?.release(turn);
      if (this.#model !== model) return;
      // It died: what it asked is answered as unavailable, and what it was reading is read again
      // from the start at the next search or change (the reader skips what it has).
      this.#model = null;
      this.#modelReady = null;
      if (this.#reading) this.#pending = "all";
      this.#reading = false;
      this.#outstanding = 0;
      this.#unavailable();
    });
    // Asked to give way while it had no worker yet: it can now, once it is wholly set up, so giving
    // way clears what this start set (Codex recheck).
    const readyNow = this.#modelReady;
    this.o.turns?.poke();
    return readyNow;
  }

  #fromModel(m: MeaningMessage) {
    switch (m.type) {
      case "asked":
      case "error": {
        if (m.id === undefined) {
          if (m.type === "error") this.o.log?.(`Search by meaning: ${m.message}`);
          return;
        }
        const r = this.#asks.get(m.id);
        this.#asks.delete(m.id);
        r?.(m);
        return;
      }
      case "note":
      case "gone":
        this.#toFinder(m);
        return;
      case "related":
        this.o.related?.event(m.event);
        return;
      case "complete":
        this.#complete = true;
        // The model has read the whole vault: it is the one accepted for search (section 6), kept
        // outside the cache. Never for the test model, which is not a real record.
        if (!this.o.testModel) {
          try {
            markAccepted("search", BGE_M3, this.o.machineRoot);
          } catch (e) {
            this.o.log?.(
              `Search by meaning could not keep its model's record: ${(e as Error).message}`,
            );
          }
        }
        this.#toFinder(m);
        return;
      case "progress":
        this.#read = m.read;
        this.#total = m.total;
        return;
      case "failed":
        this.#unreadable = m.count;
        return;
      case "idle":
        // An older reading's idle can arrive after a newer one was posted: reading ends only
        // when every posted reading has answered (Codex review).
        this.#outstanding = Math.max(0, this.#outstanding - 1);
        if (this.#outstanding > 0) return;
        this.#reading = false;
        if (this.#pending) this.#flush();
        else this.#settle();
        // Related notes waiting on the turn has it now, not after two idle minutes.
        this.o.turns?.poke();
        return;
      default:
        return;
    }
  }
}
