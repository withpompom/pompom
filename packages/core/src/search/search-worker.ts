// Searches run in a worker thread of their own (search-thread.ts), so a long one at 100,000 notes
// does not hold the main thread, where typing in the command bar is answered. The worker opens the
// index to be read and nothing else (the PDF text store as search opens it), and makes every request's searches inside one read
// transaction, with the index's change counter read in the same transaction: the caller compares
// that counter with its own, so results from a different state of the index are never taken.
import { statSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import Database from "better-sqlite3";
import { Vault } from "../vault/vault.ts";
import { type SearchOptions, type SearchResult, search } from "./search.ts";
import { SearchIndex } from "./store.ts";
import { segment } from "./text.ts";

export interface SearchWorkerData {
  root: string;
  cacheDir: string;
  /** The id of the newest skippable request sent, written by the main thread as it sends one. */
  newest: Int32Array;
  /** Set by the main thread once this worker is being ended. */
  ended: Int32Array;
}

export interface SearchRequest {
  id: number;
  /** Paths whose names may have changed since the last request, or "all" (takeNamesChanged). */
  names: string[] | "all";
  queries: string[];
  options: SearchOptions;
  /** Ahead of a search: open the index and load the Chinese dictionary, finding nothing. */
  warm?: true;
  /** The command bar's: not searched when a newer skippable request was sent meanwhile. */
  skippable?: true;
}

export type SearchAnswer =
  | { id: number; ok: true; revision: number; lists: [string, SearchResult[]][] }
  | { id: number; ok: false; message: string; superseded?: true };

const data = workerData as SearchWorkerData;
if (Atomics.load(data.ended, 0) !== 0) process.exit();

// Load SQLite even when there is no index file yet. An error reply must never mark this thread
// safe to stop before its first real database would load the addon.
new Database(":memory:").close();
parentPort?.postMessage({ type: "loaded" });

let index: SearchIndex | undefined;
let ino = 0;

function answer(r: SearchRequest): SearchAnswer {
  // An index deleted and made again is opened afresh, never read from the old file.
  const now = statSync(join(data.cacheDir, "index.db")).ino;
  if (index && now !== ino) {
    index.close();
    index = undefined;
  }
  if (!index) {
    index = new SearchIndex(new Vault(data.root), data.cacheDir, { lookOnly: true });
    ino = now;
  }
  const db = index.db;
  db.exec("begin");
  try {
    const revision = index.changeCounter();
    // The link resolver is kept in memory, and this connection never changes the index: the
    // names the main thread saw change are read again here, in this snapshot, so public-only
    // ranking reads links as the main thread does (Codex). Rebuilding it whole after every
    // change took seconds at 100,000 notes.
    if (r.names === "all") index.resetResolver();
    else if (r.names.length) index.refreshNames(r.names);
    // jieba loads its dictionary on its first Chinese words, about 150 ms and more under load.
    if (r.warm) segment("世界模型");
    // A keystroke the bar has already replaced is not searched; its names were taken in above.
    if (r.skippable && Atomics.load(data.newest, 0) !== r.id)
      return { id: r.id, ok: false, message: "superseded", superseded: true };
    const lists: [string, SearchResult[]][] = [];
    for (const q of new Set(r.queries)) lists.push([q, search(index, q, r.options)]);
    return { id: r.id, ok: true, revision, lists };
  } finally {
    db.exec("commit");
  }
}

parentPort?.on("message", (r: SearchRequest) => {
  // Ended while it was loading: it leaves without opening the index, so nothing holds its file.
  if (Atomics.load(data.ended, 0) !== 0) process.exit();
  let a: SearchAnswer;
  try {
    a = answer(r);
  } catch (e) {
    a = { id: r.id, ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  parentPort?.postMessage(a);
});
