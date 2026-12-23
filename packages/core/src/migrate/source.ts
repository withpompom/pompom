// Reading a notebook to move in (docs/migrate-plan.md, sections 2 and 5b): a folder read and never
// written, links and special files never followed, files not yet downloaded from iCloud never read
// (reading one would download it from iCloud). Everything here only reads.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  type Dir,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { inside } from "../vault/paths.ts";
import { LIMITS } from "./limits.ts";
import { ENTRY_LIMIT } from "./zip.ts";

/** One entry of a source, by its `/`-separated path inside it. */
export interface SourceFile {
  path: string;
  size: number;
  mtimeMs: number;
  ino: number;
  dev: number;
}

/** What a source holds, and what was left out without being read, with why. */
export interface SourceListing {
  root: string;
  files: SourceFile[];
  /** Links, pipes, devices and sockets: never followed or read. */
  skipped: { path: string; why: "link" | "special" }[];
  /** iCloud files not on this Mac yet: the user downloads them in Finder first. */
  notDownloaded: string[];
  /** Folders left out whole, with how many files each held (Obsidian's `.trash/`, `.git/`). */
  leftOut: { path: string; files: number }[];
}

export interface NotionTables {
  rowsOnly: number;
  pages: number;
  notice: string;
}

/** Converted sources all feed the same planner, approval and origins path. */
export interface ImportRead {
  listing: SourceListing;
  read: (file: SourceFile) => Buffer;
  origin: Map<string, string>;
  refused: { path: string; why: string; link?: string }[];
  approval?: { path: string; text: string }[];
  derived?: Map<string, string[]>;
  above?: Map<string, string[]>;
  cells?: { table: string; text: string; pages: string[][] }[];
  /** Source pages kept for privacy checks, whose contents are carried by a table instead. */
  tableRows?: Map<string, string>;
  notion?: NotionTables;
  unresolved?: { note: string; link: string }[];
  /** Converted wikilinks by source note and text inside `[[ ]]`, with each occurrence counted. */
  rewrittenLinks?: Map<string, Map<string, number>>;
  close: () => void;
}

/** Limits on what one source may hold (decision 5). */
export { LIMITS } from "./limits.ts";

export class SourceError extends Error {}

/**
 * A file the system keeps only in the cloud until it is opened: it has a size but no blocks on
 * disk. Seen from its metadata alone, so it is never fetched.
 */
const inCloudOnly = (st: Stats) =>
  // Windows gives no blocks for a small file kept inside NTFS's own record, so this cannot tell
  // there: OneDrive's files kept only online are read, which fetches them (docs/windows-build.md).
  sep !== "\\" && st.size > 0 && st.blocks === 0;

/**
 * List a folder source. `skipDir` names folders (by path inside the source) that are left out whole
 * and counted; folders whose name starts with `.` are left out unless `keepHidden` lets them in
 * (Obsidian's settings are read separately).
 */
export function listFolder(
  root: string,
  o: { skipDir?: (path: string) => boolean; unlimited?: boolean } = {},
): SourceListing {
  const real = realpathSync(resolve(root));
  if (!lstatSync(real).isDirectory()) throw new SourceError(`${root} is not a folder.`);
  const out: SourceListing = { root: real, files: [], skipped: [], notDownloaded: [], leftOut: [] };
  let bytes = 0;
  // One budget for counting every folder left out, entries and folders alike.
  const budget = { left: LIMITS.files };
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > LIMITS.depth) throw new SourceError(`Folders nest deeper than ${LIMITS.depth}.`);
    for (const name of readdirSync(dir).sort()) {
      const path = `${prefix}${name}`;
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        out.skipped.push({ path, why: "link" });
        continue;
      }
      if (st.isDirectory()) {
        if (name.startsWith(".") || o.skipDir?.(path)) {
          out.leftOut.push({ path, files: countFiles(full, budget) });
          continue;
        }
        walk(full, `${path}/`, depth + 1);
        continue;
      }
      if (!st.isFile()) {
        out.skipped.push({ path, why: "special" });
        continue;
      }
      if (name.startsWith(".")) continue;
      if (inCloudOnly(st)) {
        out.notDownloaded.push(path);
        continue;
      }
      out.files.push({ path, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, dev: st.dev });
      bytes += st.size;
      if (out.files.length > LIMITS.files)
        throw new SourceError(`It holds more than ${LIMITS.files.toLocaleString("en-GB")} files.`);
      if (!o.unlimited && bytes > LIMITS.bytes) throw new SourceError("It holds more than 20 GB.");
    }
  };
  walk(real, "", 0);
  return out;
}

/**
 * How many files a folder left out holds, counted only while the listing's one budget of entries
 * lasts and to the depth limit, read an entry at a time, so a huge hidden tree is never listed whole
 * (Codex, 26 November 2026). Links are not followed.
 */
function countFiles(dir: string, budget: { left: number }): number {
  let n = 0;
  const walk = (d: string, depth: number) => {
    if (depth > LIMITS.depth || budget.left <= 0) return;
    let handle: Dir;
    try {
      handle = opendirSync(d);
    } catch {
      return; // Unreadable: counted as none.
    }
    try {
      for (let e = handle.readSync(); e && budget.left > 0; e = handle.readSync()) {
        budget.left--;
        if (e.isFile()) n++;
        else if (e.isDirectory()) walk(join(d, e.name), depth + 1);
      }
    } finally {
      handle.closeSync();
    }
  };
  walk(dir, 0);
  return n;
}

/**
 * Read one listed file, only if it is still the file that was listed: opened without following a
 * link, inside the source by its real path, and with the listed inode, device, size and modification
 * time, so a file changed in place or swapped for a link since listing is refused.
 */
export function readListed(
  listing: SourceListing,
  file: SourceFile,
  max = LIMITS.attachment,
): Buffer {
  return Buffer.concat([...listedChunks(listing, file, max)]);
}

/** Read through one checked descriptor, with bounded buffers and no whole-export allocation. */
export function* listedChunks(
  listing: SourceListing,
  file: SourceFile,
  max = Infinity,
): Generator<Buffer> {
  const full = join(listing.root, ...file.path.split("/"));
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new SourceError(`${file.path} is no longer there.`);
  }
  if (real !== full || !inside(listing.root, real))
    throw new SourceError(`${file.path} is now reached through a link.`);
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== file.ino || st.dev !== file.dev)
      throw new SourceError(`${file.path} was replaced since it was read.`);
    if (st.size > max) throw new SourceError(`${file.path} is too large to import.`);
    if (st.size !== file.size || st.mtimeMs !== file.mtimeMs)
      throw new SourceError(`${file.path} changed since the report.`);
    for (let at = 0; at < st.size; ) {
      const buf = Buffer.alloc(Math.min(64 * 1024, st.size - at));
      const n = readSync(fd, buf, 0, buf.length, at);
      if (n <= 0) throw new SourceError(`${file.path} ends early.`);
      at += n;
      yield buf.subarray(0, n);
    }
    const after = fstatSync(fd);
    if (after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs)
      throw new SourceError(`${file.path} changed while it was read.`);
  } finally {
    closeSync(fd);
  }
}

/** A short hash of bytes, for checking a file is unchanged between reading and copying. */
export const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Whether `a` is `b` or inside it, by real path (a source inside the vault, or the vault in it). */
export function overlaps(a: string, b: string): boolean {
  const ra = realpathSync(a);
  const rb = realpathSync(b);
  // `inside` compares as the system does (Windows ignores case) and handles a drive's own folder.
  return inside(rb, ra) || inside(ra, rb);
}

/** Check generated files as well as the source listing, before handing it to the planner. */
export function checkOutput(files: SourceFile[], unlimited = false): void {
  if (files.length > LIMITS.files)
    throw new SourceError("The converted export has too many files.");
  let bytes = 0;
  for (const file of files) {
    if (file.size > (/\.md$/i.test(file.path) ? LIMITS.note : ENTRY_LIMIT))
      throw new SourceError(`${file.path} is too large to import.`);
    bytes += file.size;
  }
  if (!unlimited && bytes > LIMITS.bytes)
    throw new SourceError("The converted export holds more than 20 GB.");
}
