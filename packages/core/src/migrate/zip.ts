// Reading a zip safely (docs/migrate-plan.md, section 3): Notion's export arrives as zips, often
// zips within a zip. Every entry's name is checked before anything is read; bytes are counted as
// they are inflated and the read stops at the budget, never trusting the sizes the zip claims;
// links and encrypted entries are refused and listed; Zip64 is read for archives over 4 GB.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  writeSync,
} from "node:fs";
import { sep } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { clashKey } from "../vault/paths.ts";
import { ENTRY_LIMIT, LIMITS } from "./limits.ts";

export { ENTRY_LIMIT } from "./limits.ts";

export class ZipError extends Error {}

export interface ZipEntry {
  /** The name as given, `/`-separated, UTF-8 when it reads as UTF-8. */
  name: string;
  /** A folder entry (its name ends with `/`). */
  folder: boolean;
  method: number;
  compressed: number;
  /** What the zip says it holds when inflated; never trusted, only a first check. */
  size: number;
  offset: number;
  /** The checksum the zip's directory gives for the bytes. */
  crc: number;
  /** Why it is not read, when it is not. */
  refused?: "link" | "encrypted" | "method" | "name" | "overlap" | "duplicate";
}

/** Bytes, from a file or from memory (an inner zip). */
interface Source {
  size: number;
  read(at: number, length: number): Buffer;
  close(): void;
}

function fileSource(path: string, max: number): Source {
  const before = lstatSync(path);
  if (!before.isFile()) throw new ZipError("Choose the zip itself, not a link or special file.");
  if (before.size > max || (sep !== "\\" && before.size > 0 && before.blocks === 0))
    throw new ZipError("The zip is too large or is not downloaded yet.");
  const full = realpathSync(path);
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev) {
    closeSync(fd);
    throw new ZipError("The zip changed while it was being opened.");
  }
  const size = stat.size;
  return {
    size,
    read(at, length) {
      const buf = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const n = readSync(fd, buf, got, length - got, at + got);
        if (n <= 0) break;
        got += n;
      }
      if (got < length) throw new ZipError("The zip ends early.");
      return buf;
    },
    close: () => closeSync(fd),
  };
}

function memorySource(bytes: Buffer): Source {
  return {
    size: bytes.length,
    read(at, length) {
      if (at < 0 || at + length > bytes.length) throw new ZipError("The zip ends early.");
      return bytes.subarray(at, at + length);
    },
    close() {},
  };
}

/** One budget for everything inflated from one export, across every zip in it. */
export class Budget {
  bytes: number;
  entries: number;
  constructor(bytes: number, entries: number) {
    this.bytes = bytes;
    this.entries = entries;
  }
}

/** Why a name from a zip cannot become a path, or null when it can (section 5b). */
export function badName(name: string): string | null {
  if (!name || /[\p{Cc}]/u.test(name)) return "is empty or has a control character";
  const parts = name.replace(/\\/g, "/").replace(/\/$/, "").split("/");
  if (parts.length - Number(!name.endsWith("/") && !name.endsWith("\\")) > LIMITS.depth)
    return "nests too deeply";
  if (name.startsWith("/") || name.startsWith("\\")) return "is an absolute path";
  if (/^[A-Za-z]:/.test(name)) return "names a drive";
  for (const [i, p] of parts.entries()) {
    if (p === "" && i < parts.length - 1) return "has an empty part";
    if (p === "." || p === "..") return "climbs out of its folder";
    if (p.includes(":")) return "names a stream";
  }
  return null;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

/** A name's bytes as UTF-8, whatever the zip's flag says, when they read as UTF-8; else Latin-1. */
function nameOf(bytes: Buffer): { name: string; utf8: boolean } {
  try {
    return { name: decoder.decode(bytes), utf8: true };
  } catch {
    return { name: bytes.toString("latin1"), utf8: false };
  }
}

export class Zip {
  readonly entries: ZipEntry[];
  /** Names that were not valid UTF-8, read as Latin-1: listed in the report. */
  readonly oddNames: string[] = [];
  readonly #src: Source;
  readonly #budget: Budget;
  /** Entries already counted against the budget: read again, they cost nothing more. */
  readonly #counted = new Set<number>();

  private constructor(src: Source, budget: Budget) {
    this.#src = src;
    this.#budget = budget;
    this.entries = this.#central();
  }

  static open(path: string, budget: Budget): Zip {
    const src = fileSource(path, budget.bytes === Infinity ? Infinity : LIMITS.bytes);
    try {
      return new Zip(src, budget);
    } catch (error) {
      src.close();
      throw error;
    }
  }

  /** A zip inside a zip, read from its bytes (already counted against the budget). */
  static fromBytes(bytes: Buffer, budget: Budget): Zip {
    return new Zip(memorySource(bytes), budget);
  }

  close() {
    this.#src.close();
  }

  #central(): ZipEntry[] {
    const src = this.#src;
    // The end-of-central-directory record is in the last 64 KB plus its own 22 bytes.
    const tail = Math.min(src.size, 65_557);
    const end = src.read(src.size - tail, tail);
    let eocd = -1;
    for (let i = end.length - 22; i >= 0; i--)
      if (end.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    if (eocd < 0) throw new ZipError("This is not a zip.");
    let count = end.readUInt16LE(eocd + 10);
    let cdSize = end.readUInt32LE(eocd + 12);
    let cdOffset = end.readUInt32LE(eocd + 16);
    // Zip64: the real values are in the Zip64 end record, found through its locator.
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // Read at its own place: a long comment can push it out of what was read for the end record.
      const loc = src.size - tail + eocd - 20;
      const locator = loc >= 0 ? src.read(loc, 20) : undefined;
      if (locator?.readUInt32LE(0) === 0x07064b50) {
        const z64at = Number(locator.readBigUInt64LE(8));
        const z64 = src.read(z64at, 56);
        if (z64.readUInt32LE(0) !== 0x06064b50)
          throw new ZipError("The zip's Zip64 record is broken.");
        count = Number(z64.readBigUInt64LE(32));
        cdSize = Number(z64.readBigUInt64LE(40));
        cdOffset = Number(z64.readBigUInt64LE(48));
        // A plain zip can hold exactly 65,535 entries too: then its count means what it says.
      } else if (cdSize === 0xffffffff || cdOffset === 0xffffffff)
        throw new ZipError("The zip's Zip64 record is missing.");
    }
    // One count of entries for the whole export, across every zip in it.
    if (count > this.#budget.entries) throw new ZipError("The export holds too many files.");
    this.#budget.entries -= count;
    if (cdOffset + cdSize > src.size) throw new ZipError("The zip's directory is out of bounds.");
    // The directory read whole, so bounded first: no more than its entries could need (Codex).
    if (cdSize > Math.min(512 * 1024 ** 2, count * (46 + 3 * 65_535)))
      throw new ZipError("The zip's directory is larger than its entries could need.");
    const cd = src.read(cdOffset, cdSize);
    const out: ZipEntry[] = [];
    // Each entry's data starts at its own place: two entries sharing one would be one file read
    // twice for the cost of once (Codex).
    const offsets = new Set<number>();
    const names = new Set<string>();
    let at = 0;
    for (let n = 0; n < count; n++) {
      if (at + 46 > cd.length || cd.readUInt32LE(at) !== 0x02014b50)
        throw new ZipError("The zip's directory is broken.");
      const flags = cd.readUInt16LE(at + 8);
      const method = cd.readUInt16LE(at + 10);
      let compressed = cd.readUInt32LE(at + 20);
      let size = cd.readUInt32LE(at + 24);
      const nameLen = cd.readUInt16LE(at + 28);
      const extraLen = cd.readUInt16LE(at + 30);
      const commentLen = cd.readUInt16LE(at + 32);
      const madeBy = cd.readUInt16LE(at + 4) >> 8;
      const external = cd.readUInt32LE(at + 38);
      let offset = cd.readUInt32LE(at + 42);
      const nameBytes = cd.subarray(at + 46, at + 46 + nameLen);
      const extra = cd.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
      // Zip64 sizes and offset, in the order the standard gives, only for fields that overflowed.
      for (let e = 0; e + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(e);
        const len = extra.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let p = e + 4;
          if (size === 0xffffffff) {
            size = Number(extra.readBigUInt64LE(p));
            p += 8;
          }
          if (compressed === 0xffffffff) {
            compressed = Number(extra.readBigUInt64LE(p));
            p += 8;
          }
          if (offset === 0xffffffff) offset = Number(extra.readBigUInt64LE(p));
        }
        e += 4 + len;
      }
      const { name: raw, utf8 } = nameOf(nameBytes);
      if (!utf8) this.oddNames.push(raw);
      const name = raw.replace(/\\/g, "/");
      const entry: ZipEntry = {
        name,
        folder: name.endsWith("/"),
        method,
        compressed,
        size,
        offset,
        crc: cd.readUInt32LE(at + 16),
      };
      // A Unix link's mode, kept in the high bits by zips made on Unix.
      if (madeBy === 3 && ((external >>> 16) & 0o170000) === 0o120000) entry.refused = "link";
      else if (flags & 0x1) entry.refused = "encrypted";
      else if (badName(raw)) entry.refused = "name";
      else if (names.has(clashKey(name.normalize("NFC").replace(/\/$/, ""))))
        entry.refused = "duplicate";
      else if (!entry.folder && method !== 0 && method !== 8) entry.refused = "method";
      else if (!entry.folder && offsets.has(offset)) entry.refused = "overlap";
      names.add(clashKey(name.normalize("NFC").replace(/\/$/, "")));
      if (!entry.folder) offsets.add(offset);
      out.push(entry);
      at += 46 + nameLen + extraLen + commentLen;
    }
    // A count at the most a plain zip can say, and more entries after it: never a part read as all.
    if (count === 0xffff && at !== cd.length)
      throw new ZipError("The zip's Zip64 record is missing.");
    return out;
  }

  /** Put an export entry onto private scratch disk, counted as read does, up to ENTRY_LIMIT. */
  extract(entry: ZipEntry, path: string, max = Infinity): void {
    const bytes = this.read(entry, Math.min(max, ENTRY_LIMIT));
    const fd = openSync(path, "wx", 0o600);
    let done = false;
    try {
      for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
      done = true;
    } finally {
      closeSync(fd);
      if (!done) rmSync(path, { force: true });
    }
  }

  /** An entry's bytes, counted against the budget as they are inflated. */
  read(entry: ZipEntry, max = ENTRY_LIMIT): Buffer {
    if (entry.refused) throw new ZipError(`${entry.name} cannot be read (${entry.refused}).`);
    const counted = this.#counted.has(entry.offset);
    if (!counted && entry.size > this.#budget.bytes)
      throw new ZipError("The export is larger than Pompom takes in.");
    if (entry.size > max || entry.compressed > ENTRY_LIMIT)
      throw new ZipError(`${entry.name} is too large to import.`);
    const head = this.#src.read(entry.offset, 30);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new ZipError(`${entry.name} is broken.`);
    const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    const raw = this.#src.read(start, entry.compressed);
    let bytes: Buffer;
    if (entry.method === 0) {
      if (raw.length > max) throw new ZipError(`${entry.name} is too large to import.`);
      bytes = Buffer.from(raw);
    } else {
      try {
        // Inflated only up to what is left of the budget, whatever the entry says it holds.
        bytes = inflateRawSync(raw, {
          maxOutputLength: Math.max(1, Math.min(counted ? max : this.#budget.bytes, max)),
        });
      } catch (error) {
        if (error instanceof RangeError && (counted || this.#budget.bytes > max))
          throw new ZipError(`${entry.name} is too large to import.`);
        if (error instanceof RangeError)
          throw new ZipError("The export is larger than Pompom takes in.");
        throw new ZipError(`${entry.name} is broken.`);
      }
    }
    if (!this.#counted.has(entry.offset)) {
      this.#counted.add(entry.offset);
      this.#budget.bytes -= bytes.length;
      if (this.#budget.bytes < 0) throw new ZipError("The export is larger than Pompom takes in.");
    }
    // A download damaged on the way inflates without complaint more often than not.
    if (crc32(bytes) !== entry.crc)
      throw new ZipError(
        `${entry.name} is damaged in the zip. Download or export it again, then import that.`,
      );
    return bytes;
  }
}
