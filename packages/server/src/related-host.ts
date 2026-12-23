// Related notes in the server (docs/related-notes-plan.md, section 5): the reader in a worker of
// its own, started when there is something to read and ended after two idle minutes (the model's
// memory goes with it); the finder in another, answering requests. A reader that dies is started
// once more; if it dies again it stops, and the rail says so. Search and the index carry on.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  CommandError,
  endModelWorker,
  endWorker,
  getModel,
  isPiecesReader,
  KeepPartial,
  type ListState,
  MODEL_BYTES,
  ModelDamaged,
  modelState,
  type ReaderEvent,
  type Related,
  type RelatedService,
  removeModel,
  type RelatedStatus as Status,
  VectorStore,
  watchLoaded,
} from "@pompom/core";
import { RANK, type ReadersTurns, type Turn } from "./readers-turns.ts";
import type { FinderMessage, FinderRequest } from "./related-finder.ts";
import type { ReaderMessage, ReaderRequest } from "./related-worker.ts";

/** End the reader after this long with nothing to read. */
export const READER_IDLE_MS = 2 * 60 * 1000;
/** How often the server tells the reader whether the user is writing. */
const PACE_MS = 1000;
/** A request's time to be answered, once the finder has started. */
const ANSWER_MS = 10_000;
/** The finder's time to start: on a busy PC its worker took longer than an answer is given. */
const FINDER_START_MS = 60_000;

interface RelatedStatus {
  /** The model's files are on this computer. */
  model: boolean;
  reading: boolean;
  read: number;
  total: number;
  /** The reader failed twice and stopped. */
  stopped: boolean;
  /** Notes the model could not read, as a count. */
  failed: number;
}

const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
const MODEL_FILES = ["model_int8.onnx", "tokenizer.json", "tokenizer_config.json"];

export interface RelatedHostOptions {
  vaultRoot: string;
  cacheDir: string;
  modelDir: string;
  /** True while a tab holds unsaved words or a key was pressed in the last 30 seconds. */
  writing: () => boolean;
  log?: (line: string) => void;
  /** Tests only: the reader uses a small fake model. */
  testModel?: boolean;
  /** Tests only: a request's time to be answered, in place of ten seconds. */
  answerMs?: number;
  /** Taking turns with search by meaning's model, so the two are never loaded at once. */
  turns?: ReadersTurns;
  /**
   * Search by meaning's model is here: a vault whose Related reads by its pieces keeps doing so,
   * and its rows come from search's worker, not this host's reader (step 9, parts 5 and 8). False
   * or absent: such a vault goes back to e5-small (part 7).
   */
  meaningOn?: () => boolean;
  /**
   * Search by meaning's model is here, being got, or asked for: Related will read by its pieces
   * once search has read the vault, so while it reads, an absent e5-small file is neither missing
   * nor offered (a friend's report, 13 November 2026: the rail offered 135 MB it would never use).
   */
  meaningComing?: () => boolean;
}

export class RelatedHost implements RelatedService {
  readonly #state: RelatedStatus;
  #reader: Worker | null = null;
  #finder: Worker | null = null;
  #idleTimer: NodeJS.Timeout | undefined;
  #pace: NodeJS.Timeout | undefined;
  #deaths = 0;
  #pending: Array<string[] | "all"> = [];
  #next = 1;
  #waiting = new Map<number, (m: FinderMessage) => void>();
  #closed = false;
  /** The model is being removed: no reader starts meanwhile (Codex). */
  #removing = false;
  #wasWriting = false;

  readonly #o: RelatedHostOptions;

  constructor(o: RelatedHostOptions) {
    this.#o = o;
    this.#state = {
      model: !!o.testModel || MODEL_FILES.every((f) => existsSync(join(o.modelDir, f))),
      reading: false,
      read: 0,
      total: 0,
      stopped: false,
      failed: 0,
    };
    // The file's layout is made here, once, before either worker opens it.
    const store = new VectorStore(o.cacheDir);
    this.#activeReader = store.activeGen()?.reader ?? "";
    this.#maybePieces = store.readers().some(isPiecesReader);
    store.close();
    this.#startFinder();
    o.turns?.join("related", {
      rank: () =>
        this.#inFlight > 0 || this.#pending.length > 0 ? RANK.relatedReading : RANK.idle,
      giveWay: () => this.#giveWay(),
    });
  }

  /** The version of the generation in use, as the finder last loaded it. */
  #activeReader = "";

  /**
   * Related reads by search's pieces here (step 9, part 5): search's worker writes its rows, so this
   * host starts no reader of its own and Related takes no turn (part 8).
   */
  #byPieces(): boolean {
    return (
      (isPiecesReader(this.#activeReader) || this.#movedNow) && (this.#o.meaningOn?.() ?? false)
    );
  }

  /**
   * Search's worker said its generation is complete: moved from that moment, before the finder's
   * reload says so, so a save in between starts no e5-small reader (Claude review).
   */
  #movedNow = false;

  /** Notes changed: read them (or the whole vault: at start and after the index's full check). */
  changed(paths: string[] | "all") {
    if (this.#closed) return;
    if (this.#byPieces()) return;
    // Search by meaning's file went (or its piece is off): back to e5-small, read again (part 7).
    if (!(this.#o.meaningOn?.() ?? false)) this.#goBack();
    if (!this.#state.model || this.#state.stopped) return;
    if (paths !== "all" && paths.length === 0) return;
    this.#pending.push(paths);
    this.#ensureReader();
    this.#flush();
    this.#o.turns?.poke();
  }

  /** The open note's related notes, leaving out `skip`; what state the list is in. */
  find(path: string, skip: string[]): Promise<{ related: Related[]; state: ListState }> {
    return new Promise((resolve, reject) => {
      const finder = this.#finder;
      if (!finder) return reject(new Error("Related notes are not running"));
      const id = this.#next++;
      const late = () => {
        this.#waiting.delete(id);
        this.#atStart.delete(started);
        reject(new Error("Related notes took too long to answer"));
      };
      // A note opened as Pompom starts asks while the finder is still loading: its time to answer
      // counts from when it can.
      const answerMs = this.#o.answerMs ?? ANSWER_MS;
      let timer = setTimeout(late, this.#started ? answerMs : FINDER_START_MS);
      const started = () => {
        clearTimeout(timer);
        timer = setTimeout(late, answerMs);
      };
      if (!this.#started) this.#atStart.add(started);
      this.#waiting.set(id, (m) => {
        clearTimeout(timer);
        this.#atStart.delete(started);
        if (m.type === "found") {
          this.#remember(
            path,
            m.related.map((r) => r.path),
          );
          resolve({ related: m.related, state: m.state });
        } else
          reject(new Error(m.type === "error" ? m.message : "Related notes answered strangely"));
      });
      finder.postMessage({ type: "find", id, path, skip } satisfies FinderRequest);
    });
  }

  /** The finder has loaded its rows once, so it answers from now on. */
  #started = false;
  /** Requests waiting for the finder to start. */
  readonly #atStart = new Set<() => void>();

  /** The related notes last found for each of the last notes asked, for completion's phrases. */
  readonly #found = new Map<string, string[]>();

  #remember(path: string, paths: string[]) {
    this.#found.delete(path);
    this.#found.set(path, paths);
    for (const k of this.#found.keys()) {
      if (this.#found.size <= 64) break;
      this.#found.delete(k);
    }
  }

  known(path: string): string[] | undefined {
    return this.#found.get(path);
  }

  /** Rows written by search's worker from its pieces, told on to the finder (part 3). */
  fromMeaning(e: ReaderEvent) {
    if (this.#closed) return;
    this.#maybePieces = true;
    if (e.type === "complete") this.#movedNow = true;
    this.#finder?.postMessage(e satisfies FinderRequest);
  }

  /** Search by meaning's file was removed: Related reads with e5-small again (part 7). */
  meaningRemoved() {
    this.#movedNow = false;
    this.changed("all");
  }

  /**
   * Search's worker started (step 9, part 5; Codex review). A going back that no e5-small reader
   * has carried out (its file is not here, or it waits for the turn, which it gives back once
   * Related reads by pieces again) is let go, since search by meaning is back; then the finder checks it answers from the generation in use, which catches
   * up a pieces generation completed by a worker that died before saying so.
   */
  meaningReady() {
    if (this.#closed) return;
    if (this.#dropPieces && !this.#reader) this.#dropPieces = false;
    if (this.#dropPieces) return;
    this.#finder?.postMessage({ type: "check" } satisfies FinderRequest);
  }

  /**
   * Going back: the finder answers with an empty list at once, and the next reader drops every
   * generation made from pieces in its own thread, under Related's lock, before reading with
   * e5-small. The e5-small generation went at the switch, so going back is a reading, not instant
   * (part 7).
   */
  #goBack() {
    if (this.#dropPieces || !(this.#maybePieces || isPiecesReader(this.#activeReader))) return;
    this.#dropPieces = true;
    this.#movedNow = false;
    this.#finder?.postMessage({ type: "empty" } satisfies FinderRequest);
  }

  /** The next reader drops the generations made from pieces first. */
  #dropPieces = false;

  /** A generation made from pieces may be in the file: looked for once, and after search's rows. */
  #maybePieces = true;

  #getting: AbortController | null = null;
  /** The download under way, settled (never rejected), for remove and close to wait on. */
  #download: Promise<void> = Promise.resolve();
  /** The reader died: the next one's first "ready" reloads the finder (Codex). */
  #afterCrash = false;
  #got = 0;
  #failedWhy: string | undefined;
  #damaged = false;
  #notes = 0;

  /** What the rail and `related status` show: single totals, never a note's name. */
  status(): Status {
    // Read by search's pieces: e5-small's file is not needed, so neither missing nor offered (part 6).
    if (this.#byPieces() && !this.#getting)
      return {
        model: "here",
        got: 0,
        size: 0,
        elsewhere: false,
        reading: false,
        read: 0,
        total: 0,
        stopped: false,
        notes: this.#notes,
        unreadable: 0,
      };
    const m = this.#getting ? undefined : modelState(this.#o.modelDir);
    // Search by meaning is reading (or its model comes): Related waits for its pieces, and e5-small,
    // which it would read with only until then, is not asked for. A file already here or coming
    // still reads meanwhile, as before.
    if (
      m &&
      m.state !== "here" &&
      m.state !== "getting" &&
      !this.#o.testModel &&
      (this.#o.meaningComing?.() ?? false)
    )
      return {
        model: "here",
        waitsForMeaning: true,
        got: 0,
        size: 0,
        elsewhere: false,
        reading: false,
        read: 0,
        total: 0,
        stopped: false,
        notes: this.#notes,
        unreadable: 0,
      };
    return {
      model: this.#getting
        ? "getting"
        : this.#damaged
          ? "damaged"
          : m?.state === "getting"
            ? "getting"
            : this.#o.testModel || m?.state === "here"
              ? "here"
              : "missing",
      got: this.#getting ? this.#got : m?.state === "getting" ? m.got : 0,
      size: this.#getting || m?.state === "getting" ? MODEL_BYTES : 0,
      elsewhere: !this.#getting && m?.state === "getting",
      ...(this.#failedWhy ? { failed: this.#failedWhy } : {}),
      reading: this.#state.reading,
      read: this.#state.read,
      total: this.#state.total,
      stopped: this.#state.stopped,
      notes: this.#notes,
      unreadable: this.#state.failed,
    };
  }

  /** Get the model in the background; reading starts once it is here. */
  get() {
    if (this.#getting || this.#closed) return;
    const stop = new AbortController();
    this.#getting = stop;
    this.#got = 0;
    this.#failedWhy = undefined;
    this.#download = getModel({
      dir: this.#o.modelDir,
      signal: stop.signal,
      onProgress: (got) => {
        this.#got = got;
      },
    }).then(
      () => {
        this.#getting = null;
        this.#damaged = false;
        this.#state.model = true;
        this.#state.stopped = false;
        this.#deaths = 0;
        this.changed("all");
      },
      (e: Error) => {
        this.#getting = null;
        this.#failedWhy = e.message;
        this.#o.log?.(`Related notes' file: ${e.message}`);
      },
    );
  }

  /** Whether a download is under way here. */
  get downloading(): boolean {
    return this.#getting !== null;
  }

  stop() {
    this.#getting?.abort();
  }

  async remove() {
    this.stop();
    // Its lock is let go once it has settled (Codex: removing at once met this host's own lock).
    await this.#download;
    this.#removing = true;
    try {
      if (this.#reader) {
        this.#ended = true;
        this.#ready = false;
        await endModelWorker(this.#reader);
      }
      // One stuck in a run past the limit is still alive and holds the file (Codex recheck).
      if (this.#live > 0)
        throw new CommandError(
          "refused",
          "The model is still finishing a piece of reading, so it was not removed. Try again in a minute.",
        );
      removeModel(this.#o.modelDir);
      this.#state.model = false;
    } finally {
      this.#removing = false;
    }
  }

  /** Start again after the reader stopped (Try again). */
  retry() {
    this.#state.stopped = false;
    this.#deaths = 0;
    this.changed("all");
  }

  async close() {
    this.#closed = true;
    this.#o.turns?.leave("related");
    // A download stops with Pompom, its lock let go (Codex); a shutdown is not Stop, so its partial
    // file is kept and Get it continues from where it ended (search by meaning plan, section 4).
    this.#getting?.abort(new KeepPartial());
    await this.#download;
    clearTimeout(this.#idleTimer);
    clearInterval(this.#pace);
    this.#failWaiting("Pompom is closing");
    await Promise.all([
      this.#reader && endModelWorker(this.#reader),
      this.#finder && endWorker(this.#finder),
    ]);
    this.#reader = null;
    this.#finder = null;
  }

  /** Tell every request still waiting that no answer comes; each lets its timer go. */
  #failWaiting(message: string) {
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const w of waiting) w({ type: "error", message });
  }

  #startFinder() {
    const finder = watchLoaded(
      new Worker(new URL(`./related-finder.${ext}`, import.meta.url), {
        workerData: { cacheDir: this.#o.cacheDir },
      }),
    );
    finder.on("message", (m: FinderMessage) => {
      if (m.type === "ready" || m.type === "notes") this.#notes = m.notes;
      if (m.type === "ready") {
        this.#activeReader = m.reader;
        this.#started = true;
        for (const go of this.#atStart) go();
        this.#atStart.clear();
      }
      if ((m.type === "found" || m.type === "error") && m.id !== undefined) {
        const w = this.#waiting.get(m.id);
        this.#waiting.delete(m.id);
        w?.(m);
      } else if (m.type === "error") this.#o.log?.(`Related notes: ${m.message}`);
    });
    finder.on("error", (e) => {
      this.#o.log?.(`Related notes' finder stopped: ${e.message}`);
      // Nothing answers any more: those waiting, and any asked later, are told at once.
      if (this.#finder === finder) this.#finder = null;
      this.#failWaiting("Related notes' finder stopped");
    });
    this.#finder = finder;
  }

  /** Waiting for search by meaning's model to give the turn. */
  #taking = false;

  #ensureReader() {
    if (this.#reader || this.#taking || this.#removing) return;
    const turns = this.#o.turns;
    if (!turns) return this.#startReader(null);
    this.#taking = true;
    void turns.take("related").then((turn) => {
      this.#taking = false;
      // Closed, or the model removed or stopped meanwhile: the turn goes straight back.
      if (
        this.#closed ||
        this.#removing ||
        !this.#state.model ||
        this.#state.stopped ||
        this.#pending.length === 0 ||
        this.#byPieces()
      )
        return turns.release(turn);
      if (turn) this.#startReader(turn);
    });
  }

  /** Search by meaning needs the turn: the reader ends now, and reads what was left at its next. */
  #giveWay(): boolean {
    if (!this.#reader) return false;
    clearTimeout(this.#idleTimer);
    this.#ended = true;
    this.#ready = false;
    // Ends once the run in flight is over: stopped inside one, the whole server aborts.
    void endModelWorker(this.#reader);
    return true;
  }

  #startReader(turn: Turn | null) {
    const reader = watchLoaded(
      new Worker(new URL(`./related-worker.${ext}`, import.meta.url), {
        workerData: {
          vaultRoot: this.#o.vaultRoot,
          cacheDir: this.#o.cacheDir,
          modelDir: this.#o.modelDir,
          testModel: this.#o.testModel,
          dropPieces: this.#dropPieces,
        },
      }),
    );
    this.#reader = reader;
    this.#readerDrops = this.#dropPieces;
    this.#live++;
    this.#state.reading = true;
    reader.on("message", (m: ReaderMessage) => this.#fromReader(m));
    reader.on("error", (e) => this.#o.log?.(`Related notes' reader failed: ${e.message}`));
    reader.on("exit", () => {
      this.#live--;
      this.#o.turns?.release(turn);
      if (this.#reader !== reader) return;
      this.#reader = null;
      this.#state.reading = false;
      clearInterval(this.#pace);
      this.#ready = false;
      // Ended while reading (it gave way to search by meaning, perhaps just after it took what was
      // waiting): what it was reading is read again from a check of the whole vault, which skips
      // what it has.
      if (this.#ended && this.#inFlight > 0) this.#pending.push("all");
      this.#inFlight = 0;
      clearTimeout(this.#idleTimer);
      if (this.#closed) return;
      if (this.#ended) {
        this.#ended = false;
        // Changes that came while it was ending are read by a new one.
        if (this.#pending.length > 0 && this.#state.model && !this.#state.stopped) {
          this.#ensureReader();
          this.#flush();
        }
        return;
      }
      // It died: once more, from a check of the whole vault; a second death stops it. What it
      // committed but never told the finder is picked up by reloading the finder.
      this.#deaths++;
      this.#afterCrash = true;
      if (this.#deaths >= 2) {
        this.#state.stopped = true;
        this.#o.log?.("Related notes stopped reading after failing twice.");
      } else this.changed("all");
    });
    // Asked to give way while it had no reader yet: it can now.
    this.#o.turns?.poke();
    this.#pace = setInterval(() => {
      const writing = this.#o.writing();
      if (writing === this.#wasWriting) return;
      this.#wasWriting = writing;
      this.#reader?.postMessage({ type: "writing", writing } satisfies ReaderRequest);
    }, PACE_MS);
  }

  #ready = false;
  #ended = false;
  /** The reader running was started to drop the generations made from pieces. */
  #readerDrops = false;
  /** Readers alive, ending ones included. */
  #live = 0;

  /** Tests only: how many readers are alive, ending ones included. */
  get testLive(): number {
    return this.#live;
  }

  /** Changes sent to the reader and not yet answered with "idle": it is busy while above 0. */
  #inFlight = 0;

  #flush() {
    if (!this.#reader || !this.#ready) return;
    clearTimeout(this.#idleTimer);
    for (const paths of this.#pending.splice(0)) {
      this.#inFlight++;
      this.#reader.postMessage({ type: "changed", paths } satisfies ReaderRequest);
    }
  }

  #fromReader(m: ReaderMessage) {
    switch (m.type) {
      case "ended":
        return;
      case "ready": {
        this.#ready = true;
        if (this.#readerDrops) {
          // Dropped: the finder answers from e5-small's generation, empty until it is read.
          this.#readerDrops = false;
          this.#dropPieces = false;
          this.#maybePieces = false;
          this.#activeReader = "";
          this.#finder?.postMessage({ type: "reload" } satisfies FinderRequest);
        }
        if (this.#afterCrash) {
          this.#afterCrash = false;
          this.#finder?.postMessage({ type: "reload" } satisfies FinderRequest);
        }
        const writing = this.#o.writing();
        this.#wasWriting = writing;
        this.#reader?.postMessage({ type: "writing", writing } satisfies ReaderRequest);
        this.#flush();
        return;
      }
      case "error":
        this.#o.log?.(`Related notes could not start reading: ${m.message}`);
        if (m.message === new ModelDamaged().message) {
          this.#damaged = true;
          this.#state.model = false;
        }
        this.#state.stopped = true;
        this.#ended = true;
        if (this.#reader) void endWorker(this.#reader);
        return;
      case "moved":
        // Moved meanwhile (a pieces generation completed): this reader is not needed (part 8).
        this.#activeReader = m.reader;
        this.#pending = [];
        this.#ended = true;
        if (this.#reader) void endWorker(this.#reader);
        return;
      case "progress":
        this.#state.read = m.read;
        this.#state.total = m.total;
        break;
      case "failed":
        this.#state.failed = m.count;
        return;
      case "idle":
        // Ended after two idle minutes: WebAssembly's memory never shrinks, and the native model's
        // is let go with the thread. The next change starts a new one, in about a second. Only
        // when every change sent has been answered: an "idle" for an earlier one is not idleness.
        this.#inFlight = Math.max(0, this.#inFlight - 1);
        // An ending reader finishing its run: its idleness is not the next one's (Codex).
        if (this.#ended || this.#closed) return;
        clearTimeout(this.#idleTimer);
        if (this.#inFlight > 0 || this.#pending.length > 0) return;
        this.#idleTimer = setTimeout(() => {
          this.#ended = true;
          this.#ready = false;
          if (this.#reader) void endModelWorker(this.#reader);
        }, READER_IDLE_MS);
        // Search by meaning waiting on the turn has it now, not after two idle minutes.
        this.#o.turns?.poke();
        return;
    }
    // Vectors, removals, stats and completion go on to the finder.
    this.#finder?.postMessage(m satisfies FinderRequest);
  }
}
