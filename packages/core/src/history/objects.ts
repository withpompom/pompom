// Writing file contents into git's object store directly, as loose objects, so the bytes stored are
// exactly the bytes Pompom read. git's own format: "blob <size>\0<bytes>", named by its SHA-1 and
// stored deflated under objects/<first two>/<rest>.
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

/**
 * Write every byte to a file just opened, however many calls it takes: a disk may take only part
 * of what one call gives it (nearly full, or a network folder) and say so only by the count it
 * returns. A file cut short this way was once flushed and put in place as if whole (hunt W, 14
 * November 2026). No progress is an error, never a wait.
 */
export function writeWhole(fd: number, bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length; ) {
    const n = writeSync(fd, bytes, at, bytes.length - at);
    if (n <= 0) throw new Error("The file could not be written in full.");
    at += n;
  }
}

/** The id git gives these bytes as a file. */
export function blobId(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * Store bytes as a blob unless the store has it already, and return its id. Written to a temporary
 * file and linked into place, so a crash never leaves a partial object under the real name, and an
 * object already there is never replaced.
 */
export function writeBlob(gitDir: string, bytes: Uint8Array): string {
  return writeObject(gitDir, "blob", bytes);
}

/** The id git gives an object of this type and content. */
export function objectId(type: string, bytes: Uint8Array): string {
  return createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Store an object of any type, as `writeBlob` does. */
export function writeObject(gitDir: string, type: string, bytes: Uint8Array): string {
  const id = objectId(type, bytes);
  const dir = join(gitDir, "objects", id.slice(0, 2));
  const target = join(dir, id.slice(2));
  if (existsSync(target)) return id;
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `tmp_obj_pompom_${randomBytes(6).toString("hex")}`);
  const data = deflateSync(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]));
  const fd = openSync(temp, "wx", 0o444);
  try {
    writeWhole(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(temp, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temp);
  }
  return id;
}

/**
 * Many blobs as one pack, in git's pack format (version 2, every object whole), for `git
 * index-pack --stdin` to check and store with a single flush. Duplicates are left out.
 */
export async function packOf(
  blobs: Uint8Array[],
  /** Called between blobs, to hand control back during a long pack. */
  breathe: () => Promise<void> = async () => {},
): Promise<{ pack: Buffer; ids: string[] }> {
  const seen = new Set<string>();
  const parts: Buffer[] = [];
  const ids: string[] = [];
  for (const bytes of blobs) {
    await breathe();
    const id = blobId(bytes);
    ids.push(id);
    if (seen.has(id)) continue;
    seen.add(id);
    parts.push(objectHeader(3, bytes.length), deflateSync(bytes));
  }
  const header = Buffer.alloc(12);
  header.write("PACK", 0, "ascii");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(seen.size, 8);
  const body = Buffer.concat([header, ...parts]);
  const trailer = createHash("sha1").update(body).digest();
  return { pack: Buffer.concat([body, trailer]), ids };
}

/** An object's type and size, as a pack entry starts: 4 bits of size first, then 7 at a time. */
function objectHeader(type: number, size: number): Buffer {
  const out: number[] = [];
  let byte = (type << 4) | (size & 0x0f);
  let rest = Math.floor(size / 16);
  while (rest > 0) {
    out.push(byte | 0x80);
    byte = rest & 0x7f;
    rest = Math.floor(rest / 128);
  }
  out.push(byte);
  return Buffer.from(out);
}
