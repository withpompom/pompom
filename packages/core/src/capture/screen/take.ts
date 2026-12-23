// A screen capture's picture, as Pompom Capture left it in the machine folder's `screen-captures`:
// read once by the server, through one descriptor that never follows a link, checked to be a
// regular PNG within capture's limit, and removed whatever came of it. Pictures left there by a
// stop (the server gone between the capture and its reading) are removed when it starts again.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { SCREEN_FILE } from "./helper.ts";

/** capture's own limit (CONTENT_LIMIT, 25 MB): a 6K screen's PNG stays well under it. */
export const SCREEN_MOST_BYTES = 25 * 1024 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether these bytes start as a PNG does. */
export const isPng = (bytes: Uint8Array): boolean =>
  bytes.length > 8 && Buffer.from(bytes.subarray(0, 8)).equals(PNG);

/**
 * `dir` as a plain, owner-only folder of this person's, by its identity: never a link, which
 * would send reads and removals elsewhere, nor a folder others may write in (Codex review). Node
 * has no call that reads or removes through a held folder, so the identity is checked again
 * around each read and removal: a folder swapped in between is refused. Capture makes it
 * owner-only, and the machine folder above it is owner-only too, so only this person's own
 * programs could try.
 */
function screenFolder(dir: string): string | undefined {
  try {
    const st = lstatSync(dir, { bigint: true });
    const uid = process.getuid?.();
    if (!st.isDirectory() || st.isSymbolicLink()) return undefined;
    if (uid !== undefined && (st.uid !== BigInt(uid) || (st.mode & 0o077n) !== 0n))
      return undefined;
    return `${st.dev}:${st.ino}`;
  } catch {
    return undefined;
  }
}

/** Whether `dir` is a plain, owner-only folder of this person's (above). */
export const screenFolderSafe = (dir: string): boolean => screenFolder(dir) !== undefined;

/**
 * The picture named `file` in `dir`, removed from there: its bytes, or why not ("bad-name",
 * "bad-folder", "missing", "not-a-picture", "too-large").
 */
export function takeScreenFile(
  dir: string,
  file: string,
):
  | { bytes: Buffer }
  | { refused: "bad-name" | "bad-folder" | "missing" | "not-a-picture" | "too-large" } {
  if (!SCREEN_FILE.test(file)) return { refused: "bad-name" };
  const folder = screenFolder(dir);
  if (!folder) return { refused: "bad-folder" };
  const same = () => screenFolder(dir) === folder;
  const path = join(dir, file);
  /** Removed only while the folder is still the one judged. */
  const remove = () => {
    if (same()) rmSync(path, { force: true });
  };
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  } catch {
    remove();
    return { refused: "missing" };
  }
  try {
    const st = fstatSync(fd);
    // Opened in the folder judged: still the same folder, on the same disk (Codex recheck).
    if (!same() || String(st.dev) !== folder.split(":")[0]) return { refused: "bad-folder" };
    if (!st.isFile()) return { refused: "not-a-picture" };
    if (st.size > SCREEN_MOST_BYTES) return { refused: "too-large" };
    const bytes = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const n = readSync(fd, bytes, got, st.size - got, got);
      if (n === 0) break;
      got += n;
    }
    if (got !== st.size || !isPng(bytes)) return { refused: "not-a-picture" };
    return { bytes };
  } finally {
    closeSync(fd);
    try {
      remove();
    } catch {
      // A folder by that name: left alone, never its contents.
    }
  }
}

/** Every capture's picture left in `dir` (a stop before it was read): removed. How many. */
export function sweepScreenFiles(dir: string): number {
  const folder = screenFolder(dir);
  if (!folder) return 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of names)
    if (SCREEN_FILE.test(name)) {
      try {
        // A file or a link, never a folder's contents.
        if (screenFolder(dir) !== folder) break;
        rmSync(join(dir, name), { force: true });
        n++;
      } catch {
        // A folder by that name: left alone.
      }
    }
  return n;
}
