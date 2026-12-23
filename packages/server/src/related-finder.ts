// The finder of related notes (docs/related-notes-plan.md, section 3, "Where the request runs"): a
// small worker holding every note's 8-bit vector, so a request (the scan, the passage reads, the
// rescoring) never delays a save or a search on the server's main thread. The reader tells it of
// each note's new vector after committing it; it reads `vectors.db` and never writes it.
import { parentPort, workerData } from "node:worker_threads";
import {
  BitTable,
  RELATED_DIM as DIM,
  findRelated,
  isPiecesReader,
  type NearTable,
  NoteTable,
  type ReaderEvent,
  type Related,
  type Stats,
  VectorStore,
} from "@pompom/core";

export type FinderRequest =
  | ReaderEvent
  | { type: "find"; id: number; path: string; skip: string[] }
  | { type: "reload" }
  /** Going back to e5-small: an empty list until the generation made from pieces is gone (part 7). */
  | { type: "empty" }
  /**
   * Search's worker started: load again if the generation in use is not the one answering, or if
   * going back was let go while the list was empty (Codex review).
   */
  | { type: "check" };
export type FinderMessage =
  /** `reader`: the generation's version, so the host knows a vault Related reads by pieces. */
  | { type: "ready"; notes: number; stats: boolean; reader: string }
  | { type: "notes"; notes: number }
  | { type: "found"; id: number; related: Related[]; state: "ready" | "thin" | "unread" }
  | { type: "error"; id?: number; message: string };

const port = parentPort;
if (port) {
  const { cacheDir } = workerData as { cacheDir: string };
  const post = (m: FinderMessage) => port.postMessage(m);
  let store: VectorStore;
  let gen = 0;
  let table: NearTable = new NoteTable();
  let stats: Stats | undefined;
  let reader = "";
  /** No generation: going back, until the reload. */
  const EMPTY = -1;
  /** Bumped by each load: new bits worked out for an older table are dropped. */
  let loads = 0;

  /** Every row of the generation, a page at a time (the connection free between pages). */
  function* rows(g: number) {
    let after = "";
    for (;;) {
      const page = store.notesPage(g, after, 1000);
      if (page.length === 0) return;
      yield page;
      after = page[page.length - 1]?.path ?? after;
    }
  }

  /**
   * The generation to answer from: the newest complete one; with none complete, the newest one
   * being read, e5-small's before one made from pieces, so the two first readings side by side
   * never make the finder change between them at every row (Claude review).
   */
  const choose = (): number => {
    const active = store.activeGen();
    if (active) return active.gen;
    const reading = store.db.prepare("select gen, reader from gens order by gen desc").all() as {
      gen: number;
      reader: string;
    }[];
    return (reading.find((r) => !isPiecesReader(r.reader)) ?? reading[0])?.gen ?? 0;
  };

  /** Load the generation to answer from. */
  const load = () => {
    loads++;
    gen = choose();
    reader = readerOf(gen);
    stats = store.stats(gen);
    const g = gen;
    // At bge-m3's 1024 numbers, sign bits in memory and the rows on disk (step 9, part 4).
    table =
      store.dimOf(reader) > DIM
        ? new BitTable(store.dimOf(reader), {
            rowsOf: (paths) => store.vectorsOf(g, paths),
            rows: function* () {
              for (const page of rows(g)) yield* page;
            },
          })
        : new NoteTable();
    // Averages first, so each row's bits are worked out as it is set, in one pass.
    if (stats) table.centreOn(stats.mu);
    for (const page of rows(gen)) for (const r of page) table.set(r.path, r.q, r.scale, r.script);
    post({ type: "ready", notes: table.size, stats: !!stats, reader });
  };

  /** New stats: the old ones and their bits answer until the new bits are worked out. */
  const takeStats = (s: Stats) => {
    if (!(table instanceof BitTable)) {
      stats = s;
      table.centreOn(s.mu);
      return;
    }
    const t = table;
    const at = loads;
    const g = gen;
    void t
      .centreOnInSteps(s.mu, async function* () {
        for (const page of rows(g)) {
          yield page;
          await new Promise((go) => setImmediate(go));
        }
      })
      .then((done) => {
        if (done && at === loads) stats = s;
      })
      .catch((error: unknown) =>
        post({ type: "error", message: error instanceof Error ? error.message : String(error) }),
      );
  };

  try {
    store = new VectorStore(cacheDir);
    load();
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }

  /**
   * A message for a newer generation, while none is complete: the first pass of a new cache. The
   * finder follows it at once, so notes read first find their neighbours before the pass ends.
   */
  const follow = (g: number) => {
    if (g !== gen && gen !== EMPTY && store.activeGen() === undefined && choose() !== gen) load();
  };

  port.on("message", (m: FinderRequest) => {
    try {
      if ("gen" in m && typeof m.gen === "number") follow(m.gen);
      switch (m.type) {
        case "vector":
          // Only the generation in use: a new reader's version fills its own until complete.
          if (m.gen === gen) table.set(m.path, m.q, m.scale, m.script);
          post({ type: "notes", notes: table.size });
          break;
        case "gone":
          if (m.gen === gen) table.delete(m.path);
          post({ type: "notes", notes: table.size });
          break;
        case "stats":
          if (m.gen === gen) takeStats(m.stats);
          break;
        case "complete":
        case "reload":
          load();
          break;
        case "check": {
          const active = store.activeGen();
          if (gen === EMPTY || (active && active.gen !== gen)) load();
          break;
        }
        case "empty":
          loads++;
          gen = EMPTY;
          reader = "";
          stats = undefined;
          table = new NoteTable();
          post({ type: "notes", notes: 0 });
          break;
        case "find": {
          const open = store.note(gen, m.path);
          if (!open) {
            post({ type: "found", id: m.id, related: [], state: "unread" });
            break;
          }
          if (!stats) {
            post({ type: "found", id: m.id, related: [], state: "thin" });
            break;
          }
          const skip = new Set(m.skip);
          const related = findRelated(
            open,
            table,
            (p) => store.note(gen, p),
            (h) => store.passages(reader, h),
            stats,
            (p) => skip.has(p),
          );
          post({ type: "found", id: m.id, related, state: "ready" });
          break;
        }
      }
    } catch (error) {
      post({
        type: "error",
        ...("id" in m ? { id: m.id } : {}),
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  function readerOf(g: number): string {
    const r = store.db.prepare("select reader from gens where gen = ?").get(g) as
      | { reader: string }
      | undefined;
    return r?.reader ?? "";
  }
}
