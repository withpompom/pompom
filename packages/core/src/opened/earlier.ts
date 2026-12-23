// Any Markdown file (docs/markdown-reader-plan.md, Editing, "Undo and recovery without a trace
// there"): every version an opened file had before a save replaced it, kept in a store of its own
// in Pompom's cache, never backed up and never leaving the machine. Kept by the file's real path,
// so closing a grant and opening the file again finds them; seven days, at most 200 MB in all, the
// oldest going first; if even the version about to be replaced cannot be stored, the save stops.
// The CLI's process and the server may both save: index changes are made under a lock.
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "../platform/platform.ts";
import { within } from "./places.ts";
import { folderId, inFolder, openIn, ReachMoved } from "./reach.ts";

export const KEEP_MS = 7 * 24 * 3600 * 1000;
export const KEEP_BYTES = 200 * 1024 * 1024;

export interface EarlierSave {
  /** When it was replaced, ms. */
  at: number;
  hash: string;
  size: number;
  /** Its id in the store. */
  id: string;
}

interface Index {
  v: 1;
  /** The file's real path: the store is Pompom's own, on this Mac. */
  path: string;
  saves: EarlierSave[];
  /**
   * Pompom's own saves of the file since its last kept version, held aside, not listed: when a
   * save finds another app's version in place, those it does not match join the saves, and the
   * one it matches goes (hunt W, finding 8: a save of Pompom's written over by another app was
   * otherwise kept nowhere). A list, never one replaced by the next, so two processes saving at
   * once never take away each other's (Codex).
   */
  made?: EarlierSave[];
}

const SAVE_ID = /^[0-9]{13}-[0-9a-f]{8}$/;
const FILE_KEY = /^[0-9a-f]{24}$/;
const keyOf = (real: string) => createHash("sha256").update(real).digest("hex").slice(0, 24);

/** Write every byte, however many calls it takes; no progress is an error (Codex). */
export function writeAll(fd: number, bytes: Buffer): void {
  let done = 0;
  while (done < bytes.length) {
    const n = writeSync(fd, bytes, done, bytes.length - done, done);
    if (n <= 0) throw new Error("no progress writing");
    done += n;
  }
}

/**
 * Flush a folder, so a name just made or renamed in it survives a power cut. Windows cannot open a
 * folder to flush it (EPERM): there NTFS's journal is relied on, as for the vault's own writes
 * (docs/windows-build.md, flushesFolders), and a power cut may lose the newest rename.
 */
export function fsyncDir(dir: string): void {
  if (!platform().flushesFolders) return;
  // A folder only: a FIFO in its place is refused at once rather than waited on (Codex).
  const fd = openSync(dir, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Write a file of the working folder (a store folder inFolder() checked) durably: a new file,
 * flushed, renamed in, and the folder flushed. Names only, so nothing outside is reached.
 */
function writeAtomic(name: string, data: Buffer | string): void {
  const tmp = `${name}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeAll(fd, typeof data === "string" ? Buffer.from(data) : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, name);
  // The version must be on disk before the save replaces the file (Codex).
  fsyncDir(".");
}

/** The index of the working folder, read without following a link. */
function readIndexHere(): Index | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(
      "index.json",
      constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0),
    );
    if (!fstatSync(fd).isFile()) return undefined;
    const raw = JSON.parse(readFileSync(fd, "utf8")) as Index;
    if (raw?.v !== 1 || !Array.isArray(raw.saves) || typeof raw.path !== "string") return undefined;
    const saves = raw.saves.filter((s) => SAVE_ID.test(s?.id ?? ""));
    const held = Array.isArray(raw.made) ? raw.made : raw.made ? [raw.made as EarlierSave] : [];
    const made = held.filter((s) => SAVE_ID.test(s?.id ?? ""));
    return { v: 1, path: raw.path, saves, ...(made.length ? { made } : {}) };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export class EarlierSaves {
  readonly root: string;
  readonly #now: () => number;

  constructor(cacheDir: string, now: () => number = Date.now) {
    this.root = join(cacheDir, "opened-saves");
    this.#now = now;
  }

  /**
   * A file's folder in the store, if it is the store's own: a plain folder, no link on the way,
   * inside the cache's real folder (Codex: a folder swapped for a link to elsewhere is not read).
   * Returns the folder and the real path it must have when a file in it is opened.
   */
  #dir(key: string): { dir: string; real: string } | undefined {
    const dir = join(this.root, key);
    try {
      for (const p of [this.root, dir]) {
        const st = lstatSync(p);
        if (!st.isDirectory() || st.isSymbolicLink()) return undefined;
      }
      const real = join(realpathSync.native(dirname(this.root)), "opened-saves", key);
      if (realpathSync.native(dir) !== real) return undefined;
      return { dir, real };
    } catch {
      return undefined;
    }
  }

  /**
   * A file of a store folder, opened bound to that folder (openIn): the folder swapped for a link
   * between the look in #dir() and the open cannot lead outside the store (Codex).
   */
  #open(key: string, name: string): number | undefined {
    const at = this.#dir(key);
    if (!at) return undefined;
    try {
      return openIn(at.dir, name, at.real);
    } catch {
      return undefined;
    }
  }

  /**
   * Run `fn` with the process inside a store folder, the very folder #dir() judged (inFolder), so
   * every read, write, rename and removal `fn` makes by name stays in the store (Codex review 3).
   * Throws if the folder is not the store's own.
   */
  #inKey<T>(key: string, fn: () => T): T {
    const at = this.#dir(key);
    if (!at) throw new ReachMoved();
    const id = folderId(at.dir);
    if (id.split("\0")[0] !== at.real) throw new ReachMoved();
    return inFolder(at.dir, id, fn);
  }

  /** Run `fn` with the process inside the store's own folder, judged as #dir() judges one. */
  #inRoot<T>(fn: () => T): T {
    const st = lstatSync(this.root);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new ReachMoved();
    const id = folderId(this.root);
    if (id.split("\0")[0] !== join(realpathSync.native(dirname(this.root)), "opened-saves"))
      throw new ReachMoved();
    return inFolder(this.root, id, fn);
  }

  /** A file's folder in the store removed, by its name inside the store's verified folder. */
  #removeKey(key: string): void {
    try {
      this.#inRoot(() => rmSync(key, { recursive: true, force: true }));
    } catch {
      // Not the store's own folder: nothing removed.
    }
  }

  #read(key: string): Index | undefined {
    try {
      return this.#inKey(key, readIndexHere);
    } catch {
      return undefined;
    }
  }

  /** Run `fn` holding the store's lock: a folder made exclusively, taken over when stale. */
  #locked<T>(fn: () => T): T {
    if (!existsSync(this.root)) {
      mkdirSync(dirname(this.root), { recursive: true, mode: 0o700 });
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
    }
    const lock = join(this.root, "lock");
    const started = Date.now();
    for (;;) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        try {
          if (Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock);
        } catch {
          // Gone meanwhile: try again.
        }
        if (Date.now() - started > 10_000) throw new Error("the store is busy");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    try {
      return fn();
    } finally {
      try {
        rmdirSync(lock);
      } catch {
        // Already gone.
      }
    }
  }

  /** Keep `bytes`, the version of the file at `real` a save is about to replace. Throws if it cannot. */
  keep(real: string, bytes: Buffer): EarlierSave {
    try {
      if (bytes.length > KEEP_BYTES) throw new Error("too large");
      return this.#locked(() => {
        const key = keyOf(real);
        const dir = join(this.root, key);
        // Made inside the store's own folder, never through a link put in its place.
        this.#inRoot(() => {
          if (!existsSync(key)) mkdirSync(key, { mode: 0o700 });
        });
        // Written only into the store's own folder, never through a link put in its place.
        if (this.#dir(key)?.dir !== dir) throw new Error("not the store's folder");
        // Every folder on the way flushed at every keep, so a first save, or one retried after a
        // failed flush, has the whole store on disk before the file is replaced (Codex).
        fsyncDir(dirname(this.root));
        fsyncDir(this.root);
        const at = this.#now();
        const hash = createHash("sha256").update(bytes).digest("hex");
        const id = `${String(at).padStart(13, "0")}-${randomBytes(4).toString("hex")}`;
        const save = { at, hash, size: bytes.length, id };
        const madeKept = new Set<string>();
        this.#inKey(key, () => {
          writeAtomic(id, bytes);
          const index: Index = readIndexHere() ?? { v: 1, path: real, saves: [] };
          const made = index.made ?? [];
          // Pompom's saves that are not what this save replaces: another app wrote over them (or
          // they never landed). Kept too, before the version over them; the one this save
          // replaces is the copy just kept, so its held one goes.
          for (const m of made)
            if (m.hash !== hash) {
              index.saves.push(m);
              madeKept.add(m.id);
            }
          delete index.made;
          index.saves.push(save);
          writeAtomic("index.json", `${JSON.stringify(index)}\n`);
          // Still the file's version: the copy just kept above is the same, so the held one goes.
          for (const m of made) if (m.hash === hash) rmSync(m.id, { force: true });
        });
        this.#prune(id, madeKept);
        return save;
      });
    } catch {
      throw new Error("Pompom could not keep the version this save replaces, so it did not save.");
    }
  }

  /**
   * Hold aside `bytes`, the version a save of Pompom's is about to write at `real`, beside any held
   * already (see Index.made), in the folder keep() made for this file. Throws if it cannot,
   * and the save is then not made.
   */
  made(real: string, bytes: Buffer): void {
    if (bytes.length > KEEP_BYTES) throw new Error("too large");
    this.#locked(() => {
      let held: string | undefined;
      this.#inKey(keyOf(real), () => {
        const index = readIndexHere();
        if (!index || index.path !== real) throw new Error("not this file's folder");
        // A copy no index names, left by a crash between an index's write and a removal: gone
        // now, under the store's lock, so none outlives its file (Claude's review).
        const named = new Set([
          ...index.saves.map((x) => x.id),
          ...(index.made ?? []).map((x) => x.id),
        ]);
        for (const n of readdirSync("."))
          if (SAVE_ID.test(n) && !named.has(n)) rmSync(n, { force: true });
        const at = this.#now();
        const hash = createHash("sha256").update(bytes).digest("hex");
        // Held already (a save started again): once is enough.
        if ((index.made ?? []).some((m) => m.hash === hash)) return;
        const id = `${String(at).padStart(13, "0")}-${randomBytes(4).toString("hex")}`;
        writeAtomic(id, bytes);
        index.made = [...(index.made ?? []), { at, hash, size: bytes.length, id }];
        writeAtomic("index.json", `${JSON.stringify(index)}\n`);
        held = id;
      });
      // Within the store's 200 MB with the copy held, as every keep is (Codex).
      if (held) this.#prune(held);
    });
  }

  /**
   * The versions of the file at `real` kept, newest first: those of one millisecond in the order
   * they were kept, the later first. None over seven days old, whether or not a later save pruned.
   */
  list(real: string): EarlierSave[] {
    const now = this.#now();
    return (this.#read(keyOf(real))?.saves ?? [])
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => now - s.at <= KEEP_MS)
      .sort((a, b) => b.s.at - a.s.at || b.i - a.i)
      .map(({ s }) => s);
  }

  /**
   * One version's bytes, if it is still kept and is what was kept: read without following a link,
   * no larger than the store allows, and hashing as recorded (Codex: the cache is a folder other
   * programs running as the user could change).
   */
  bytes(real: string, id: string): Buffer | undefined {
    if (!SAVE_ID.test(id)) return undefined;
    const save = this.list(real).find((s) => s.id === id);
    if (!save) return undefined;
    const fd = this.#open(keyOf(real), id);
    if (fd === undefined) return undefined;
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size !== save.size || st.size > KEEP_BYTES) return undefined;
      const bytes = readFileSync(fd);
      if (createHash("sha256").update(bytes).digest("hex") !== save.hash) return undefined;
      return bytes;
    } catch {
      return undefined;
    } finally {
      closeSync(fd);
    }
  }

  /** Drop everything over seven days old, with no save needed to start it: at the server's start. */
  prune(): void {
    try {
      this.#locked(() => this.#prune(""));
    } catch {
      // Busy or missing: the next save or start prunes.
    }
  }

  /** Remove the versions of one file, or of every file below a folder: returns how many went. */
  forget(real: string, kind: "file" | "folder"): number {
    return this.#locked(() => {
      let n = 0;
      for (const key of this.#keys()) {
        const index = this.#read(key);
        if (!index) continue;
        if (kind === "file" ? index.path !== real : !within(index.path, real, false)) continue;
        n += index.saves.length;
        this.#removeKey(key);
      }
      return n;
    });
  }

  #keys(): string[] {
    try {
      return readdirSync(this.root).filter((k) => FILE_KEY.test(k));
    } catch {
      return [];
    }
  }

  /** Drop what is over seven days old, then the oldest until all of it fits 200 MB. Under the lock. */
  #prune(keepId: string, alsoKeep: Set<string> = new Set()): void {
    const now = this.#now();
    // A file's held last save (Index.made) counts and ages as a kept version does.
    const all: { key: string; save: EarlierSave }[] = [];
    for (const key of this.#keys()) {
      const index = this.#read(key);
      for (const save of [...(index?.saves ?? []), ...(index?.made ?? [])]) all.push({ key, save });
    }
    all.sort((a, b) => a.save.at - b.save.at);
    let total = all.reduce((n, x) => n + x.save.size, 0);
    const drop = new Set<string>();
    for (const x of all) {
      if (
        (now - x.save.at > KEEP_MS || total > KEEP_BYTES) &&
        x.save.id !== keepId &&
        !alsoKeep.has(x.save.id)
      ) {
        drop.add(`${x.key}/${x.save.id}`);
        total -= x.save.size;
      }
    }
    if (drop.size === 0) return;
    for (const key of new Set(all.map((x) => x.key))) {
      let empty = false;
      try {
        // Inside the store folder itself: a folder swapped for a link removes nothing elsewhere.
        this.#inKey(key, () => {
          const index = readIndexHere();
          if (!index) return;
          const gone = (s: EarlierSave) => drop.has(`${key}/${s.id}`);
          const left = index.saves.filter((s) => !gone(s));
          const held = index.made ?? [];
          const made = held.filter((s) => !gone(s));
          if (left.length === index.saves.length && made.length === held.length) return;
          for (const s of [...index.saves, ...held]) if (gone(s)) rmSync(s.id, { force: true });
          if (left.length === 0 && made.length === 0) empty = true;
          else {
            const next: Index = {
              v: 1,
              path: index.path,
              saves: left,
              ...(made.length ? { made } : {}),
            };
            writeAtomic("index.json", `${JSON.stringify(next)}\n`);
          }
        });
      } catch {
        continue;
      }
      // Removed by its name inside the store's own folder, so neither it nor the store itself
      // swapped for a link leads the removal elsewhere (Codex review 4).
      if (empty) this.#removeKey(key);
    }
  }
}
