// Files from the Dock app already made captures (docs/dock-steps4-6-plan.md, 4.2 and 4.3): a server
// that took a file and then went before telling the copy may be sent the same file again under a new
// reservation. A repeat of the same name, length and SHA-256 within the reservation time is answered
// as taken and not captured twice; a copy of the file under another name is another drop. The record
// is a small file in the vault's cache, so it survives a restart (Codex's condition on 4.2's limit);
// it holds digests, times and the capture's id only, the name's digest and never the name or a byte
// of the file, and entries past the reservation time are dropped at each write.
//
// Any process of this user can write the record (Codex, 4.3): an entry is believed only when the
// capture it names is in the capture queue, came from the Dock, arrived within the reservation time
// and holds these very bytes by its manifest, so a forged entry cannot make the server drop a file. The record is read without
// following a link or blocking (a FIFO put in its place is refused), only as a regular file of at
// most MOST_READ bytes.
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { AttachmentSource } from "@pompom/core";
import { STAGE_HOLD_MS } from "./window-staging.ts";

/** The record's name in the vault's cache folder. */
export const TAKEN_FILE = "dock-taken.json";
/** Entries kept at most: far more than the files a reservation time can bring (MOST_STAGED). */
const MOST_KEPT = 256;
/** The most of the record read: MOST_KEPT entries with room to spare; a larger one is not believed. */
const MOST_READ = 128 * 1024;
const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const CAPTURE = /^[0-9a-z]{16}$/;

interface Taken {
  sha256: string;
  length: number;
  /** The SHA-256 of the file's name and where it lies, never the name or the path. */
  named: string;
  /** The capture it became. */
  capture: string;
  at: number;
}

/** A file as the copy handed it over: its digest, its length, its name and where it lies. */
export interface DockFile {
  sha256: string;
  length: number;
  name: string;
  /**
   * Where the copy said it lies: part of the key, so the same bytes dropped from another place (a
   * private one) are judged by core afresh, never answered by an earlier capture (Codex, 4.3).
   */
  source?: AttachmentSource;
}

/** One key for a file: its digest, length and name's digest, the same for the busy and the taken. */
const keyOf = (f: { sha256: string; length: number; named: string }) =>
  `${f.sha256}:${f.length}:${f.named}`;
const namedOf = (f: DockFile) =>
  createHash("sha256")
    .update(
      f.source
        ? JSON.stringify([f.name, f.source.path, f.source.held, f.source.dev, f.source.ino])
        : JSON.stringify([f.name]),
    )
    .digest("hex");

const SHA = /^[0-9a-f]{64}$/;

/**
 * A small file's text, read on the server's own thread without following a link or blocking (a
 * FIFO is refused), only as a regular file of at most `most` bytes; undefined otherwise. For files
 * any process of this user may put in place: the record, and a capture's manifest it points at.
 */
export function readSmall(path: string, most: number): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, FLAGS);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > most) return undefined;
    const buf = Buffer.alloc(most + 1);
    let got = 0;
    for (;;) {
      const n = readSync(fd, buf, got, buf.length - got, got);
      if (n === 0) break;
      got += n;
      if (got > most) return undefined;
    }
    return buf.subarray(0, got).toString("utf8");
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export interface DockTakenOptions {
  /** The cache folder the record lives in. */
  dir: string;
  now?: () => number;
  holdMs?: number;
  log?: (message: string) => void;
}

export class DockTaken {
  readonly #o: DockTakenOptions;
  /** Digests being captured now, so the same file sent twice at once is captured once. */
  readonly #busy = new Set<string>();

  constructor(o: DockTakenOptions) {
    this.#o = o;
  }

  get #file(): string {
    return join(this.#o.dir, TAKEN_FILE);
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  /** Live entries from the file: past the reservation time, malformed or unreadable, left out. */
  #read(): Taken[] {
    const since = this.#now() - (this.#o.holdMs ?? STAGE_HOLD_MS);
    try {
      const raw = JSON.parse(this.#text()) as unknown;
      if (!Array.isArray(raw)) return [];
      return raw.filter(
        (t): t is Taken =>
          typeof t === "object" &&
          t !== null &&
          typeof t.sha256 === "string" &&
          SHA.test(t.sha256) &&
          typeof t.named === "string" &&
          SHA.test(t.named) &&
          typeof t.capture === "string" &&
          CAPTURE.test(t.capture) &&
          Number.isSafeInteger(t.length) &&
          typeof t.at === "number" &&
          t.at >= since &&
          t.at <= this.#now() + 60_000,
      );
    } catch {
      return [];
    }
  }

  /** The record's text, read safely (`readSmall`). */
  #text(): string {
    return readSmall(this.#file, MOST_READ) ?? "[]";
  }

  /**
   * Whether this file may be captured now: not taken within the reservation time and not being
   * captured. When it may, it is held as being captured until `done`. An entry counts only when
   * `real` finds its capture in the queue, from the Dock, within the reservation time.
   */
  claim(
    f: DockFile,
    real: (capture: string, since: number, f: DockFile) => boolean,
  ): "capture" | "taken" | "busy" {
    const key = keyOf({ ...f, named: namedOf(f) });
    if (this.#busy.has(key)) return "busy";
    const since = this.#now() - (this.#o.holdMs ?? STAGE_HOLD_MS);
    if (this.#read().some((t) => keyOf(t) === key && real(t.capture, since, f))) return "taken";
    this.#busy.add(key);
    return "capture";
  }

  /** The capture ended: recorded with its id when it was made, so a repeat is answered as taken. */
  done(f: DockFile, capture: string | undefined): void {
    const named = namedOf(f);
    this.#busy.delete(keyOf({ ...f, named }));
    if (capture === undefined || !CAPTURE.test(capture)) return;
    const kept = [
      ...this.#read(),
      { sha256: f.sha256, length: f.length, named, capture, at: this.#now() },
    ].slice(-MOST_KEPT);
    const tmp = `${this.#file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      // Flushed before it takes the record's place, so a stop leaves the old record or the new.
      const out = openSync(tmp, "wx", 0o600);
      try {
        writeSync(out, `${JSON.stringify(kept)}\n`);
        fsyncSync(out);
      } finally {
        closeSync(out);
      }
      renameSync(tmp, this.#file);
    } catch {
      rmSync(tmp, { force: true });
      this.#o.log?.(
        "Pompom could not note a file taken from the Dock app; a repeat may be kept twice.",
      );
    }
  }
}
