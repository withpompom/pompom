// What the related notes commands reach (docs/related-notes-plan.md, section 6): the server's
// reader, finder and download when it runs; otherwise the files on this computer, read here.
import { join } from "node:path";
import { BitTable, type NearTable } from "./bits.ts";
import type { Related } from "./find.ts";
import { findRelated } from "./find.ts";
import { isPiecesReader } from "./from-pieces.ts";
import { DIM, NoteTable } from "./maths.ts";
import { modelState } from "./model.ts";
import { type Embedder, noteInMemory, textHash } from "./read.ts";
import { VectorStore } from "./store.ts";

/** What the rail and `related status` show; single totals, never a note's name. */
export interface RelatedStatus {
  model: "here" | "missing" | "getting" | "damaged";
  /** Bytes of the model's download so far, and in all. */
  got: number;
  size: number;
  /** A download the terminal holds, which the screens can show but not stop. */
  elsewhere: boolean;
  /** Why the last download failed, in fixed words. */
  failed?: string;
  reading: boolean;
  read: number;
  total: number;
  /** The reader failed twice and stopped. */
  stopped: boolean;
  /** Notes read, in the generation in use. */
  notes: number;
  /** Notes the model could not read, as a count. */
  unreadable: number;
  /**
   * Related will read by search by meaning's pieces, which are still being read: e5-small's file
   * is not needed, so `model` says "here" and nothing is offered.
   */
  waitsForMeaning?: boolean;
}

export type ListState = "ready" | "thin" | "unread";

export interface RelatedService {
  find(path: string, skip: string[]): Promise<{ related: Related[]; state: ListState }>;
  status(): RelatedStatus;
  /** Start getting the model; returns at once, its progress in `status`. */
  get(): void;
  stop(): void;
  remove(): Promise<void>;
  /** Start reading again after the reader stopped. */
  retry(): void;
  /**
   * The related notes last found for a note, best first, if any were found while the server runs:
   * completion's phrases use them and never ask for them (docs/completion-plan.md, section 3).
   */
  known?(path: string): string[] | undefined;
}

/** Notes this many or fewer read: too few to trust the spread of scores (plan, section 2). */
export const THIN_VAULT = 30;

/**
 * The list from the files as they stand, for a terminal with no server running: the vectors read so
 * far, nothing written.
 */
export async function findHere(
  cacheDir: string,
  path: string,
  skip: string[],
  /** The note's text now, and how to read it if it changed since it was read (nothing written). */
  now?: { text: string; embedder: () => Promise<Embedder & { close(): Promise<void> }> },
): Promise<{ related: Related[]; state: ListState; notes: number }> {
  let store: VectorStore;
  try {
    store = new VectorStore(cacheDir, { readonly: true });
  } catch {
    return { related: [], state: "unread", notes: 0 };
  }
  try {
    const active = store.activeGen();
    const newest = store.db.prepare("select max(gen) as g from gens").get() as { g: number | null };
    const gen = active?.gen ?? newest.g ?? 0;
    const reader = (
      store.db.prepare("select reader from gens where gen = ?").get(gen) as
        | { reader: string }
        | undefined
    )?.reader;
    const stats = store.stats(gen);
    let open = store.note(gen, path);
    let extra = new Map<string, Float32Array>();
    // Read by search's pieces (step 9, part 5): a changed note is still being read, and no model is
    // loaded here for it; its stored row answers only while it matches the note.
    if (now && reader && isPiecesReader(reader) && open && open.textHash !== textHash(now.text))
      return { related: [], state: "unread", notes: store.count(gen) };
    if (now && reader && stats && open && open.textHash !== textHash(now.text)) {
      const embedder = await now.embedder().catch(() => undefined);
      let read: Awaited<ReturnType<typeof noteInMemory>> | "unread" = "unread";
      try {
        if (embedder && embedder.reader === reader)
          read = await noteInMemory(embedder, (h) => store.passages(reader, h), path, now.text);
      } finally {
        await embedder?.close();
      }
      // Changed and not readable here (no model, or another runner's numbers): its old content
      // would answer for words no longer there, so it is "not read yet" (Codex).
      if (read === "unread") return { related: [], state: "unread", notes: store.count(gen) };
      // Emptied since it was read: nothing to find others by.
      if (!read) return { related: [], state: "ready", notes: store.count(gen) };
      open = read.row;
      extra = read.vectors;
    }
    if (!open || !reader) return { related: [], state: "unread", notes: store.count(gen) };
    if (!stats) return { related: [], state: "thin", notes: store.count(gen) };
    const dim = store.dimOf(reader);
    const table: NearTable =
      dim > DIM
        ? new BitTable(dim, { rowsOf: (p) => store.vectorsOf(gen, p), rows: () => [] })
        : new NoteTable();
    table.centreOn(stats.mu);
    for (const r of store.notes(gen)) table.set(r.path, r.q, r.scale, r.script);
    const no = new Set(skip);
    const related = findRelated(
      open,
      table,
      (p) => store.note(gen, p),
      (h) => {
        const got = store.passages(reader, h);
        for (const x of h) {
          const v = extra.get(x);
          if (v) got.set(x, v);
        }
        return got;
      },
      stats,
      (p) => no.has(p),
    );
    return { related, state: "ready", notes: table.size };
  } finally {
    store.close();
  }
}

/** The status from the files as they stand, for a terminal with no server running. */
export function statusHere(cacheDir: string, dir?: string): RelatedStatus {
  let m = modelState(dir);
  let notes = 0;
  try {
    const store = new VectorStore(cacheDir, { readonly: true });
    const active = store.activeGen();
    notes = active === undefined ? 0 : store.count(active.gen);
    // Read by search's pieces: e5-small's file is not needed, so its absence is no missing model
    // (step 9, part 6).
    if (active && isPiecesReader(active.reader)) m = { state: "here" };
    store.close();
  } catch {
    // Nothing read yet.
  }
  return {
    model: m.state,
    got: m.state === "getting" ? m.got : 0,
    size: m.state === "getting" ? m.total : 0,
    elsewhere: m.state === "getting",
    reading: false,
    read: 0,
    total: 0,
    stopped: false,
    notes,
    unreadable: 0,
  };
}

export const vectorsFile = (cacheDir: string) => join(cacheDir, "vectors.db");

/** How a terminal makes the model for `related build`: the CLI supplies it from `packages/ai`. */
export type MakeEmbedder = (dir: string) => Promise<Embedder & { close(): Promise<void> }>;
