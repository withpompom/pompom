// The reader for search by meaning (docs/search-by-meaning-plan.md, section 8): keeps a vault's
// pieces up to date in `meaning.db`. The first pass goes most recently edited first, so the notes
// that matter are found early; after it, only what changed, and of a changed note only the pieces
// whose text changed. It reads daily notes too, since Today is where the user writes (rule 16), but only
// at rest: a read after every save in Today would run the model while the user writes (rule 15). Hidden
// folders and the Trash stay out.
//
// Writing comes first: reading is a true pause while the user writes, not a slower pace, and no model runs
// on battery. Pieces are read one at a time, always, so a search waiting for the model waits for one
// piece at most (`between`, which the worker uses to put a search first).
import { isDaily } from "../graph/dates.ts";
import { parseNote } from "../markdown/parse.ts";
import type { PiecesWriter } from "../related/from-pieces.ts";
import { scriptOf } from "../related/passages.ts";
import { type Embedder, textHash } from "../related/read.ts";
import { readable } from "../related/reader.ts";
import type { Vault } from "../vault/vault.ts";
import { cutNote, piecesOfPassage } from "./pieces.ts";
import type { MeaningStore } from "./store.ts";

/**
 * `rev`: the store's revision once the change is made, so the finder knows which revision it has
 * caught up with (filing by meaning keeps its answers by it).
 */
export type MeaningEvent =
  | { type: "note"; gen: number; path: string; rev?: number }
  | { type: "gone"; gen: number; path: string; rev?: number }
  | { type: "progress"; read: number; total: number }
  | { type: "complete"; gen: number; rev?: number };

/** A note search by meaning reads: Markdown and not hidden (the Trash is hidden). */
export function readableForMeaning(path: string): boolean {
  return /\.md$/i.test(path) && !path.split("/").some((p) => p.startsWith("."));
}

/** While held, look again this often. */
export const HOLD_POLL_MS = 500;

/** A pass lets the thread go after this many notes, read or not. */
export const YIELD_EVERY = 50;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface MeaningReaderOptions {
  vault: Vault;
  store: MeaningStore;
  embedder: Embedder;
  /** True while a tab holds unsaved words or a key was pressed in the last 30 seconds. */
  writing?: () => boolean;
  /** True while this computer runs on its battery. */
  onBattery?: () => boolean;
  /** Called before each piece, so a waiting search can have the model first. */
  between?: () => Promise<void>;
  post?: (e: MeaningEvent) => void;
  /**
   * Related notes' rows made from the pieces, written right after them (step 9, part 3), when this
   * reader holds Related's lock too; without it, the next pass that holds it writes what is missing.
   */
  related?: PiecesWriter;
  /**
   * Filing by meaning (docs/filing-meaning-plan.md, section 2.2): a daily note's passages long
   * enough to be matched by meaning, each embedded on its own, at rest, and kept by its words' hash.
   * Given only while the feature is on; without it, no passage is read.
   */
  dayPassages?: (path: string, text: string) => string[];
}

export class MeaningReader {
  readonly gen: number;
  readonly model: string;
  #queue = new Set<string>();
  /** Daily notes changed while the user was writing: read once writing stops. */
  #atRest = new Set<string>();
  #all = false;
  #running: Promise<void> | null = null;
  #stopped = false;
  #failed = 0;
  /** Notes that failed in this pass: left out of Related's coverage (part 5). */
  #failedPaths = new Set<string>();
  /** The day passages met in this pass, by hash: the rest are let go when it ends. */
  #passagesSeen: Set<string> | null = null;
  readonly o: MeaningReaderOptions;

  constructor(o: MeaningReaderOptions) {
    this.o = o;
    // The generation is bound to the embedder's reader: the whole record and the runner.
    this.model = o.embedder.reader;
    this.gen = o.store.readingGen(this.model);
  }

  /** Read these notes again (changed, added or removed). */
  queue(paths: string[]) {
    for (const p of paths) this.#queue.add(p);
    return this.#kick();
  }

  /** Check every note against what was read: at start, and after the index's own full check. */
  queueAll() {
    this.#all = true;
    return this.#kick();
  }

  stop() {
    this.#stopped = true;
  }

  /** Resolves when there is nothing left to read. */
  idle(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  /** Notes the model failed on, as a count only. */
  get failed(): number {
    return this.#failed;
  }

  #kick(): Promise<void> {
    if (!this.#running)
      this.#running = this.#run().finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  /** Wait while the user writes or the computer is on battery: no model runs meanwhile. */
  async #hold() {
    while (!this.#stopped && (this.o.writing?.() || this.o.onBattery?.()))
      await sleep(HOLD_POLL_MS);
  }

  async #run() {
    const { store } = this.o;
    while (!this.#stopped && (this.#all || this.#queue.size || this.#atRest.size)) {
      if (this.#all) {
        this.#all = false;
        const covered = await this.#pass();
        // Complete only when every note was read and every piece has its vector: a generation that
        // missed some never replaces one that has them all (Codex review). What failed is tried
        // again at the next full look.
        if (covered && !this.#stopped && !store.isComplete(this.gen)) {
          store.complete(this.gen);
          this.o.post?.({ type: "complete", gen: this.gen, rev: store.revision() });
        }
        continue;
      }
      if (this.#queue.size) {
        const batch = [...this.#queue];
        this.#queue.clear();
        for (const p of batch) {
          if (this.#stopped) return;
          await this.#one(p);
        }
        continue;
      }
      // Only daily notes left, held for rest.
      await this.#hold();
      const later = [...this.#atRest];
      this.#atRest.clear();
      for (const p of later) {
        if (this.#stopped) return;
        await this.#one(p, true);
      }
    }
  }

  /**
   * The whole vault: notes gone dropped, notes changed or new read, most recently edited first.
   * True when it covered everything: no folder unreadable, no note failed, no piece left unread.
   */
  async #pass(): Promise<boolean> {
    const { vault, store } = this.o;
    const failedBefore = this.#failed;
    this.#failedPaths.clear();
    const scan = vault.scan();
    const notes = scan.files.filter((f) => readableForMeaning(f.path));
    const present = new Set(notes.map((f) => f.path));
    // A folder that could not be read: its notes are unknown, not gone.
    const unknown = (p: string) => scan.unreadable.some((u) => p === u || p.startsWith(`${u}/`));
    for (const p of store.paths(this.gen))
      if (!present.has(p) && !unknown(p)) {
        store.removeNote(this.gen, p);
        this.o.related?.gone(p);
        this.o.post?.({ type: "gone", gen: this.gen, path: p, rev: store.revision() });
      }
    // A row of Related's whose note search no longer has (a crash between the two removals).
    const related = this.o.related;
    related?.beginPass();
    if (related)
      for (const p of related.o.store.readFrom(related.gen).keys())
        if (!present.has(p) && !unknown(p)) related.gone(p);
    const order = [...notes].sort((a, b) => b.mtimeMs - a.mtimeMs);
    let read = 0;
    this.#passagesSeen = this.o.dayPassages ? new Set() : null;
    for (const f of order) {
      if (this.#stopped) {
        related?.endPass();
        this.#passagesSeen = null;
        return false;
      }
      // Changes that arrived meanwhile go first: they are what the user is working on.
      if (this.#queue.size) {
        const now = [...this.#queue];
        this.#queue.clear();
        for (const p of now) await this.#one(p);
      }
      await this.#one(f.path, true);
      read++;
      // Notes whose pieces are all read go through no model and so never wait: the thread is let
      // go now and then, so searches and the writing and battery signals are heard, and a pause is
      // kept (an upgraded cache cuts its whole vault again; Codex review).
      if (read % YIELD_EVERY === 0) {
        await new Promise((go) => setImmediate(go));
        await this.#hold();
      }
      if (read % 25 === 0 || read === order.length)
        this.o.post?.({ type: "progress", read, total: order.length });
    }
    store.tidy(this.model);
    // Every day was looked at: passages edited, filed or gone let their vectors go. A folder that
    // could not be read may hold days, and a note that failed this pass may be one, so nothing
    // goes then.
    if (this.#passagesSeen && scan.unreadable.length === 0 && this.#failed === failedBefore)
      store.keepPassages(this.model, this.#passagesSeen);
    this.#passagesSeen = null;
    if (related && !this.#stopped && scan.unreadable.length === 0)
      await this.#relatedCovered(notes);
    return (
      scan.unreadable.length === 0 &&
      this.#failed === failedBefore &&
      store.unreadCount(this.gen) === 0
    );
  }

  /**
   * Related's generation covers every note it lists (each has its row or needs none), leaving out
   * notes that failed: it becomes the one in use (part 5), whatever search still waits for.
   */
  async #relatedCovered(notes: { path: string }[]) {
    const related = this.o.related;
    if (!related || related.o.store.isComplete(related.gen)) return;
    const { store } = this.o;
    for (const [i, f] of notes.entries()) {
      if (i % YIELD_EVERY === YIELD_EVERY - 1) await new Promise((go) => setImmediate(go));
      if (this.#stopped) return;
      if (!readable(f.path) || this.#failedPaths.has(f.path)) continue;
      const hash = store.noteHash(this.gen, f.path);
      if (hash === undefined || !related.current(f.path, hash)) return;
    }
    await related.complete();
  }

  /** One note: gone, unchanged, or read again. `resting`: a daily note may be read now. */
  async #one(path: string, resting = false) {
    const { vault, store } = this.o;
    if (!readableForMeaning(path)) return;
    let text: string | undefined;
    try {
      text = vault.stat(path) ? vault.read(path) : undefined;
    } catch (e) {
      // Deleted between the look and the read: gone, below.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") text = undefined;
      else {
        // There but unreadable (permissions, a sync holding it): not gone. What was read of it
        // stays, and the failure keeps this generation from replacing the last (Codex recheck).
        this.#failed++;
        this.#failedPaths.add(path);
        return;
      }
    }
    if (text === undefined) {
      if (store.noteHash(this.gen, path) !== undefined) {
        store.removeNote(this.gen, path);
        this.o.post?.({ type: "gone", gen: this.gen, path, rev: store.revision() });
      }
      this.o.related?.gone(path);
      return;
    }
    const hash = textHash(text);
    if (
      store.noteHash(this.gen, path) === hash &&
      store.unreadOf(this.gen, path).length === 0 &&
      // Cut before passages were kept: cut again, which reads nothing through the model.
      !store.cutBeforePassages(this.gen, path)
    ) {
      // Its pieces are read; its Related row may be missing (a crash between the two files).
      const related = this.o.related;
      if (related && !related.current(path, hash)) this.#relate(path);
      // A day read before filing by meaning was on: its passages are read now, at rest.
      if (isDaily(path)) await this.#passages(path, text, resting);
      return;
    }
    if (isDaily(path) && !resting && this.o.writing?.()) {
      this.#atRest.add(path);
      this.#passagesOf(path, text);
      return;
    }
    await this.#read(path, text, hash);
    if (isDaily(path)) await this.#passages(path, text, true);
  }

  /** A day's passages for filing by meaning, by hash, noted as met in this pass. */
  #passagesOf(path: string, text: string): { text: string; hash: string }[] {
    const get = this.o.dayPassages;
    if (!get) return [];
    let texts: string[];
    try {
      texts = get(path, text);
    } catch {
      return [];
    }
    const out = texts.map((t) => ({ text: t, hash: textHash(t) }));
    for (const p of out) this.#passagesSeen?.add(p.hash);
    return out;
  }

  /**
   * A day's passages without vectors, each embedded on its own in pieces as search's are, one
   * piece at a time so a search waits for one piece at most. Only at rest: while the user writes the day
   * waits. A passage the model fails on is left for the next look, never counted against the
   * note's own reading.
   */
  async #passages(path: string, text: string, resting: boolean) {
    const { store, embedder } = this.o;
    const all = this.#passagesOf(path, text);
    const unread = new Set(
      store.unreadPassages(
        this.model,
        all.map((p) => p.hash),
      ),
    );
    if (unread.size === 0) return;
    if (!resting && this.o.writing?.()) {
      this.#atRest.add(path);
      return;
    }
    for (const p of all) {
      if (!unread.has(p.hash)) continue;
      unread.delete(p.hash);
      const pieces = piecesOfPassage(
        {
          text: p.text,
          heading: "",
          hash: p.hash,
          line: 0,
          tokens: embedder.count(p.text),
          first: p.text,
          script: scriptOf(p.text),
        },
        embedder.count,
      );
      if (pieces.length === 0) continue;
      const vecs: Float32Array[] = [];
      try {
        for (const piece of pieces) {
          if (this.#stopped) return;
          await this.#hold();
          await this.o.between?.();
          if (this.#stopped) return;
          const [v] = await embedder.embed([piece.text]);
          if (!v) throw new Error("No vector.");
          vecs.push(v);
        }
      } catch {
        // Counted for filing's card ("could not read"), by its hash; tried again next pass.
        try {
          store.failPassage(this.model, p.hash);
        } catch {
          // A store that cannot take the mark: the passage only stays unread.
        }
        continue;
      }
      store.putPassage(this.model, p.hash, vecs);
    }
  }

  async #read(path: string, text: string, hash: string) {
    const { store, embedder } = this.o;
    try {
      const { pieces, passages } = cutNote(parseNote(path, text), embedder.count);
      // The places first: the note's other pieces stay searchable while the changed ones are read.
      store.putNote(this.gen, path, hash, pieces, passages);
      for (const p of pieces) {
        if (this.#stopped) return;
        if (store.unread(this.model, [p.hash]).length === 0) continue;
        await this.#hold();
        await this.o.between?.();
        if (this.#stopped) return;
        const [v] = await embedder.embed([p.text]);
        if (v) store.putVec(this.model, p.hash, v);
      }
    } catch {
      // A note the model fails on is left out and counted, never named. Its places may have
      // changed all the same: the finder is told.
      this.#failed++;
      this.#failedPaths.add(path);
      this.o.post?.({ type: "note", gen: this.gen, path, rev: store.revision() });
      return;
    }
    this.#relate(path);
    this.o.post?.({ type: "note", gen: this.gen, path, rev: store.revision() });
  }

  /** Related's row for a note whose pieces are read: arithmetic only, nothing through the model. */
  #relate(path: string) {
    try {
      this.o.related?.note(path);
    } catch {
      // Left for the next pass, which writes what is missing; never named.
      this.#failedPaths.add(path);
    }
  }
}
