// The reader (docs/related-notes-plan.md, section 5): keeps a vault's vectors up to date. The first
// pass goes most recently edited first, so the notes being worked on find their neighbours first;
// after it, only what changed. It runs in the server's own worker, or in the terminal for
// `pompom related build`; either way it is the one writer of `vectors.db`.
import { isDaily } from "../graph/dates.ts";
import type { Vault } from "../vault/vault.ts";
import { scorePair } from "./find.ts";
import {
  type Embedder,
  FIRST_STATS_AT,
  readNote,
  STATS_GROWTH,
  textHash,
  workOutStats,
} from "./read.ts";
import type { NoteRow, Stats, VectorStore } from "./store.ts";

export type ReaderEvent =
  | { type: "vector"; gen: number; path: string; q: Int8Array; scale: number; script: 0 | 1 }
  | { type: "gone"; gen: number; path: string }
  | { type: "stats"; gen: number; stats: Stats }
  | { type: "progress"; read: number; total: number }
  | { type: "complete"; gen: number };

/** A note related notes reads: Markdown, not a daily note, not hidden (the Trash is hidden). */
export function readable(path: string): boolean {
  return /\.md$/i.test(path) && !isDaily(path) && !path.split("/").some((p) => p.startsWith("."));
}

/** Wait this long after a batch while the user is writing. */
export const WRITING_PAUSE_MS = 2000;
/** Work out the stats again once this share of the notes has been replaced or removed. */
export const STATS_CHURN = 0.1;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ReaderOptions {
  vault: Vault;
  store: VectorStore;
  embedder: Embedder;
  /** True while a tab holds unsaved words or a key was pressed in the last 30 seconds. */
  writing?: () => boolean;
  post?: (e: ReaderEvent) => void;
}

export class RelatedReader {
  readonly gen: number;
  #queue = new Set<string>();
  #all = false;
  #running: Promise<void> | null = null;
  #churn = 0;
  #stopped = false;

  readonly o: ReaderOptions;

  constructor(o: ReaderOptions) {
    this.o = o;
    this.gen = o.store.readingGen(o.embedder.reader);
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

  #kick(): Promise<void> {
    if (!this.#running)
      this.#running = this.#run().finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #run() {
    const { store } = this.o;
    while (!this.#stopped && (this.#all || this.#queue.size)) {
      if (this.#all) {
        this.#all = false;
        await this.#pass();
        if (!store.isComplete(this.gen) && !this.#stopped) {
          this.#stats(true);
          store.complete(this.gen);
          this.o.post?.({ type: "complete", gen: this.gen });
        }
        continue;
      }
      const batch = [...this.#queue];
      this.#queue.clear();
      for (const p of batch) {
        if (this.#stopped) return;
        await this.#one(p);
      }
    }
  }

  /** The whole vault: notes gone dropped, notes changed or new read, most recently edited first. */
  async #pass() {
    const { vault, store } = this.o;
    const scan = vault.scan();
    const notes = scan.files.filter((f) => readable(f.path));
    const present = new Set(notes.map((f) => f.path));
    // A folder that could not be read: its notes are unknown, not gone.
    const unknown = (p: string) => scan.unreadable.some((u) => p === u || p.startsWith(`${u}/`));
    const known = store.readFrom(this.gen);
    for (const p of known.keys())
      if (!present.has(p) && !unknown(p)) {
        store.deleteNote(this.gen, p);
        this.#churn++;
        this.o.post?.({ type: "gone", gen: this.gen, path: p });
      }
    const order = [...notes].sort((a, b) => b.mtimeMs - a.mtimeMs);
    let read = 0;
    for (const f of order) {
      if (this.#stopped) return;
      // Changes that arrived meanwhile go first: they are what the user is working on.
      if (this.#queue.size) {
        const now = [...this.#queue];
        this.#queue.clear();
        for (const p of now) await this.#one(p);
      }
      let text: string;
      try {
        text = vault.read(f.path);
      } catch {
        continue;
      }
      if (known.get(f.path) !== textHash(text)) await this.#read(f.path, text);
      read++;
      if (read % 25 === 0 || read === order.length)
        this.o.post?.({ type: "progress", read, total: order.length });
    }
  }

  async #one(path: string) {
    const { vault, store } = this.o;
    if (!readable(path)) return;
    let text: string | undefined;
    try {
      text = vault.stat(path) ? vault.read(path) : undefined;
    } catch {
      text = undefined;
    }
    if (text === undefined) {
      if (store.note(this.gen, path)) {
        store.deleteNote(this.gen, path);
        this.#churn++;
        this.o.post?.({ type: "gone", gen: this.gen, path });
      }
      return;
    }
    if (store.note(this.gen, path)?.textHash === textHash(text)) return;
    this.#churn++;
    await this.#read(path, text);
  }

  async #read(path: string, text: string) {
    const { store, embedder } = this.o;
    let row: NoteRow | undefined;
    try {
      // While the user writes, a pause after each batch: reading goes on, at a gentler pace (section 5).
      row = await readNote(store, this.gen, embedder, path, text, async () => {
        if (!this.#stopped && this.o.writing?.()) await sleep(WRITING_PAUSE_MS);
      });
    } catch {
      // A note the model fails on is left out and counted, never named (section 5).
      this.#failed++;
      return;
    }
    if (row)
      this.o.post?.({
        type: "vector",
        gen: this.gen,
        path,
        q: row.q,
        scale: row.scale,
        script: row.script,
      });
    else this.o.post?.({ type: "gone", gen: this.gen, path });
    this.#stats(false);
  }

  #failed = 0;
  /** Notes the model failed on, as a count only. */
  get failed(): number {
    return this.#failed;
  }

  /** Work out the stats when the vault has grown or changed enough since the last time. */
  #stats(force: boolean) {
    const { store, embedder } = this.o;
    const count = store.count(this.gen);
    const last = store.stats(this.gen);
    const due = last
      ? count >= last.notes * STATS_GROWTH || this.#churn >= STATS_CHURN * Math.max(count, 1)
      : count >= FIRST_STATS_AT;
    if (!due && !(force && count >= FIRST_STATS_AT)) return;
    const stats = workOutStats(
      store,
      this.gen,
      embedder.reader,
      (last?.version ?? 0) + 1,
      scorePair,
    );
    if (!stats) return;
    store.setStats(this.gen, stats);
    this.#churn = 0;
    this.o.post?.({ type: "stats", gen: this.gen, stats });
  }
}
