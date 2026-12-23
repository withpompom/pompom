// Reading a vault file for a checkpoint: by Pompom itself, never by git, so no git setting or
// attribute can run a program or change the bytes. The rules match the safe-write path: walked name
// by name, no links, one spelling, nothing hidden; plus no file inside another repository and none
// over the size limit.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { platform } from "../platform/platform.ts";
import { pathKey } from "../vault/paths.ts";

export type Snapshot =
  | {
      kind: "file";
      bytes: Buffer;
      /** Null where the system keeps no such bit (Windows): history keeps the mode it has. */
      executable: boolean | null;
      size: number;
      /** When the file's inode last changed: content, mode or name. Nothing can set it back. */
      ctime: number;
      ino: number;
    }
  /** Not there under exactly this name: gone, or there only under another spelling. */
  | { kind: "gone" }
  /**
   * Not taken this time. `kept: false` means history never keeps it (a link, over the size limit,
   * inside another repository), so it is settled; otherwise it is tried again later.
   */
  | { kind: "skip"; reason?: string; kept?: false };

export function hiddenOrOdd(path: string): boolean {
  return path.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith("."));
}

/** Absent for sure, as opposed to unreadable. */
function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

const TRY_LATER: Snapshot = { kind: "skip" };

/** Folder listings for one batch of reads, so a folder of many files is listed once, not per file. */
export type Listings = Map<string, { names: Set<string>; keys: Map<string, number> } | null>;

function listing(dir: string, cache?: Listings) {
  const known = cache?.get(dir);
  if (known !== undefined) return known;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (absent(error)) {
      cache?.set(dir, null);
      return null;
    }
    throw error;
  }
  const keys = new Map<string, number>();
  for (const n of names) keys.set(pathKey(n), (keys.get(pathKey(n)) ?? 0) + 1);
  const out = { names: new Set(names), keys };
  cache?.set(dir, out);
  return out;
}

/**
 * Read one file as history keeps it. `limit` is the largest size kept. Pass the same `cache` for
 * a batch of reads; the identity checks after reading still look at the disk as it is.
 */
export function snapshot(root: string, path: string, limit: number, cache?: Listings): Snapshot {
  if (hiddenOrOdd(path)) return { kind: "skip", kept: false };
  const parts = path.split("/");
  const real = realpathSync(root);
  const nested = (upto: number): Snapshot => ({
    kind: "skip",
    kept: false,
    reason: `${parts.slice(0, upto).join("/")} is a git repository of its own, so its files are not in the vault's history.`,
  });
  const big: Snapshot = {
    kind: "skip",
    kept: false,
    reason: `${path} is larger than 20 MB, so only recent undo keeps it.`,
  };
  let dir = root;
  const folders: Array<{ full: string; ino: number; dev: number }> = [];
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i] as string;
    let names: ReturnType<typeof listing>;
    try {
      names = listing(dir, cache);
    } catch {
      return TRY_LATER;
    }
    if (names === null) return { kind: "gone" };
    if (i > 0 && names.names.has(".git")) return nested(i);
    // Another spelling of the same name is a different path to history: this one is gone.
    if (!names.names.has(name)) return { kind: "gone" };
    // Two names the disk might confuse: neither is taken until one is renamed.
    if ((names.keys.get(pathKey(name)) ?? 0) > 1)
      return {
        kind: "skip",
        reason: `More than one file in ${i === 0 ? "the vault" : parts.slice(0, i).join("/")} is named like ${name}.`,
      };
    const full = join(dir, name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch (error) {
      return absent(error) ? { kind: "gone" } : TRY_LATER;
    }
    if (st.isSymbolicLink())
      return {
        kind: "skip",
        kept: false,
        reason: `${parts.slice(0, i + 1).join("/")} is a link, which history does not follow.`,
      };
    if (i < parts.length - 1) {
      if (!st.isDirectory()) return { kind: "gone" };
      folders.push({ full, ino: st.ino, dev: st.dev });
      dir = full;
      continue;
    }
    if (st.isDirectory()) return readdirSafe(full).includes(".git") ? nested(i + 1) : TRY_LATER;
    if (!st.isFile()) return { kind: "skip", kept: false };
    if (st.size > limit) return big;
    let fd: number;
    try {
      fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      return absent(error) ? { kind: "gone" } : TRY_LATER;
    }
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.ino !== st.ino || opened.dev !== st.dev) return TRY_LATER;
      if (opened.size > limit) return big;
      const bytes = readAll(fd, limit);
      if (bytes === null) return big;
      // Changed in place while being read, the bytes may be a mix: read again later.
      const after = fstatSync(fd);
      if (
        after.size !== bytes.length ||
        after.size !== opened.size ||
        after.mtimeMs !== opened.mtimeMs ||
        after.ctimeMs !== opened.ctimeMs
      )
        return TRY_LATER;
      // The name must still be this file, and the folders walked the same ones, reached without a
      // link, inside the vault: otherwise something was swapped while reading.
      const named = lstatSync(full, { throwIfNoEntry: false });
      if (!named || named.ino !== opened.ino || named.dev !== opened.dev) return TRY_LATER;
      for (const f of folders) {
        const now = lstatSync(f.full, { throwIfNoEntry: false });
        if (!now || now.isSymbolicLink() || now.ino !== f.ino || now.dev !== f.dev)
          return TRY_LATER;
      }
      if (folders.length && realpathSync(dir) !== join(real, ...parts.slice(0, -1)))
        return TRY_LATER;
      return {
        kind: "file",
        bytes,
        executable: platform().executableBits ? (opened.mode & 0o111) !== 0 : null,
        size: opened.size,
        ctime: opened.ctimeMs,
        ino: opened.ino,
      };
    } catch {
      return TRY_LATER;
    } finally {
      closeSync(fd);
    }
  }
  return { kind: "gone" };
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Read up to `limit` bytes; null if the file holds more. */
function readAll(fd: number, limit: number): Buffer | null {
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const chunk = Buffer.alloc(Math.min(1 << 20, limit + 1 - total));
    const n = readSync(fd, chunk, 0, chunk.length, null);
    if (n === 0) break;
    total += n;
    if (total > limit) return null;
    chunks.push(n === chunk.length ? chunk : chunk.subarray(0, n));
  }
  return Buffer.concat(chunks, total);
}
