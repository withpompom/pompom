// The Dock app's staging folder (docs/dock-steps4-6-plan.md, 4.2): a PDF, picture or text file
// dropped on the window copy's tile is too large for a frame, so the copy writes it into a folder of
// the server's, under an id the server gave it first, and tells its length and SHA-256 over the
// channel. The folder is found by its name and its permissions keep honest mistakes out, but nothing
// more: any process of this user can change a file in it, so the bytes are accepted only when their
// length and digest match what the copy said over the channel, which only the genuine copy can
// write. Room is reserved before a byte is written (MOST_STAGED files and MOST_STAGED_BYTES at once,
// each for STAGE_HOLD_MS), and cleaning follows the reservations, never a file's age: any file with
// no live reservation is removed.
//
// The folder is pinned by its identity (device and inode, taken when it was made and checked a link
// to nothing): before each use it must still be that folder, or staging stops, so a link put in its
// place is never followed by a clean-up or a read (Codex, 4.2). Node has no `openat`, so a swap
// between that check and the use is not ruled out; it could only point a clean-up of names in the
// folder at another folder's same names, which any process of this user may remove anyway, and a
// read at bytes the digest then refuses. The folder's identity is looked at again before each name
// a clean-up removes, so the window for such a swap is one name's removal. Clean-ups never recurse,
// look at MOST_LOOKED names and remove MOST_SWEPT a pass, and skip names they could not remove; a
// file is taken by an asynchronous read answered within TAKE_MS however its file system stalls,
// counted and kept from clean-ups until that read has ended.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  constants,
  lstatSync,
  mkdirSync,
  opendirSync,
  rmdirSync,
  type Stats,
  unlinkSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { type AttachmentSource, STAGE_LIMIT } from "@pompom/core";

/** The folder's name in the machine folder; no frame or argument names it. */
export const STAGING_FOLDER = "window-staging";
/** Files reserved at once, at most. */
export const MOST_STAGED = 8;
/** Bytes reserved at once, at most: four full-size files. */
export const MOST_STAGED_BYTES = 100 * 1024 * 1024;
/** How long a reservation lives without its file being taken or given up. */
export const STAGE_HOLD_MS = 2 * 60_000;
/** The longest a file's read may take; past it the file is refused. */
export const TAKE_MS = 10_000;
/** Names removed in one clean-up pass, at most; the rest wait for the next. */
export const MOST_SWEPT = 64;
/** Names looked at in one clean-up pass, at most, so a folder full of names never holds the server. */
export const MOST_LOOKED = 256;
/** Names that could not be removed, remembered so they never take a pass's share again; at most. */
const MOST_STUCK = 1024;

/** Why room was refused, as the copy is told it. */
export type StageRefusal = "busy" | "too-large" | "no-folder";

/** Why a staged file was not taken, as the copy is told it and for the log. */
export type TakeRefusal = "no-reservation" | "not-a-file" | "too-large" | "changed" | "slow";

/** A staged file taken: its bytes, its name for the card, and where the copy said it lies. */
export interface Taken {
  bytes: Buffer;
  name: string;
  source?: AttachmentSource;
}

interface Reservation {
  generation: number;
  size: number;
  name: string;
  /** Where the copy said the file lies, for core to judge (never opened here). */
  source?: AttachmentSource;
  until: number;
}

const ID = /^[0-9a-f]{32}$/;
const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export interface WindowStagingOptions {
  /** The staging folder's path: `<machine folder>/window-staging`. */
  dir: string;
  log: (message: string) => void;
  now?: () => number;
  takeMs?: number;
}

export class WindowStaging {
  readonly #o: WindowStagingOptions;
  readonly #held = new Map<string, Reservation>();
  /** Files being taken now: their names kept from clean-ups and their bytes counted (Codex recheck). */
  readonly #taking = new Map<string, number>();
  /** Names a clean-up could not remove (a folder with something in it): skipped after. */
  readonly #stuck = new Set<string>();
  /** The folder's identity once made; undefined while staging is off. */
  #pinned: { dev: number; ino: number } | undefined;

  constructor(o: WindowStagingOptions) {
    this.#o = o;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  /**
   * Makes the folder, this user's only (0700), pins its identity and clears it: a folder left by a
   * server before has no live reservation here. A path that is a link or another's is refused, and
   * staging stays off: nothing is cleaned or read there.
   */
  prepare(): boolean {
    const { dir } = this.#o;
    this.#pinned = undefined;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const st = lstatSync(dir);
      const uid = process.getuid?.();
      if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) {
        this.#o.log(
          "The Dock app's staging folder is not Pompom's own; files dropped on it are refused.",
        );
        return false;
      }
      if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
      this.#pinned = { dev: st.dev, ino: st.ino };
      this.#stuck.clear();
      this.sweep();
      return true;
    } catch {
      this.#o.log(
        "The Dock app's staging folder could not be made; files dropped on it are refused.",
      );
      return false;
    }
  }

  /** Whether the folder is still the one pinned; if not, staging stops and says so once. */
  #still(): boolean {
    const pinned = this.#pinned;
    if (!pinned) return false;
    let st: Stats | undefined;
    try {
      st = lstatSync(this.#o.dir);
    } catch {}
    if (st?.isDirectory() && st.dev === pinned.dev && st.ino === pinned.ino) return true;
    this.#pinned = undefined;
    this.#held.clear();
    this.#o.log(
      "The Dock app's staging folder was replaced; files dropped on it are refused until Pompom restarts.",
    );
    return false;
  }

  /** Room for a file of `size` bytes, for the copy of `generation`: its id, or why not. */
  reserve(
    generation: number,
    size: number,
    name: string,
    source?: AttachmentSource,
  ): { id: string } | { refused: StageRefusal } {
    if (!this.#still()) return { refused: "no-folder" };
    this.sweep();
    if (!Number.isInteger(size) || size < 0 || size > STAGE_LIMIT) return { refused: "too-large" };
    let bytes = 0;
    for (const r of this.#held.values()) bytes += r.size;
    for (const b of this.#taking.values()) bytes += b;
    if (this.#held.size + this.#taking.size >= MOST_STAGED || bytes + size > MOST_STAGED_BYTES)
      return { refused: "busy" };
    const id = randomBytes(16).toString("hex");
    this.#held.set(id, {
      generation,
      size,
      name,
      ...(source ? { source } : {}),
      until: this.#now() + STAGE_HOLD_MS,
    });
    return { id };
  }

  /** The copy gave a file up, or its room's answer never reached it: the reservation ends, its file goes. */
  drop(generation: number, id: string): void {
    const r = this.#held.get(id);
    if (!r || r.generation !== generation) return;
    this.#held.delete(id);
    if (this.#still()) this.#remove(id);
  }

  /** A copy's generation ended: its reservations end, and their files go. */
  endGeneration(generation: number): void {
    const still = this.#still();
    for (const [id, r] of this.#held)
      if (r.generation === generation) {
        this.#held.delete(id);
        if (still) this.#remove(id);
      }
  }

  /**
   * The file the copy said it staged (`staged`): opened by its fixed path without following a link
   * or blocking, a regular file with one link and at most its reservation, read within that bound
   * and TAKE_MS, and removed; its bytes and name if their length and SHA-256 match what the copy
   * said. The reservation ends either way.
   */
  async take(
    generation: number,
    f: { id: string; length: number; sha256: string },
  ): Promise<Taken | { refused: TakeRefusal }> {
    if (!ID.test(f.id)) return { refused: "no-reservation" };
    const r = this.#held.get(f.id);
    if (!r || r.generation !== generation || r.until < this.#now() || !this.#still()) {
      return { refused: "no-reservation" };
    }
    this.#held.delete(f.id);
    this.#taking.set(f.id, r.size);
    const ms = this.#o.takeMs ?? TAKE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The whole take within TAKE_MS, a stalled open or read included: the server answers then,
    // and a read still stalled underneath finishes on its own without holding anything.
    const late = new Promise<{ refused: "slow" }>((resolve) => {
      timer = setTimeout(() => resolve({ refused: "slow" }), Math.max(0, ms));
    });
    const reading = this.#read(f, r, Date.now() + ms);
    try {
      return await Promise.race([reading, late]);
    } finally {
      clearTimeout(timer);
      // Its name is freed, and the file removed, only once the read itself has ended.
      void reading.finally(() => {
        this.#taking.delete(f.id);
        if (this.#still()) this.#remove(f.id);
      });
    }
  }

  async #read(
    f: { id: string; length: number; sha256: string },
    r: Reservation,
    deadline: number,
  ): Promise<Taken | { refused: TakeRefusal }> {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(join(this.#o.dir, f.id), FLAGS);
      const st = await handle.stat();
      if (!st.isFile() || st.nlink !== 1) return { refused: "not-a-file" };
      if (st.size > r.size || f.length > r.size) return { refused: "too-large" };
      // Read at most the reservation and one byte more: a file that grew is refused, not read on.
      const buf = Buffer.alloc(r.size + 1);
      let got = 0;
      for (;;) {
        if (Date.now() > deadline) return { refused: "slow" };
        const { bytesRead } = await handle.read(buf, got, buf.length - got, got);
        if (bytesRead === 0) break;
        got += bytesRead;
        if (got > r.size) return { refused: "too-large" };
      }
      const bytes = buf.subarray(0, got);
      const sha = createHash("sha256").update(bytes).digest("hex");
      if (got !== f.length || sha !== f.sha256) {
        this.#o.log("A file from the Dock app changed before Pompom could take it.");
        return { refused: "changed" };
      }
      return { bytes: Buffer.from(bytes), name: r.name, ...(r.source ? { source: r.source } : {}) };
    } catch {
      return { refused: "not-a-file" };
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  /**
   * Reservations past their time end; names with no live reservation are removed, at most
   * MOST_SWEPT a pass, never recursing: a folder put there goes only when empty.
   */
  sweep(): void {
    const now = this.#now();
    for (const [id, r] of this.#held) if (r.until < now) this.#held.delete(id);
    if (!this.#still()) return;
    let dir: ReturnType<typeof opendirSync> | undefined;
    try {
      dir = opendirSync(this.#o.dir);
      let looked = 0;
      let swept = 0;
      for (
        let e = dir.readSync();
        e && looked < MOST_LOOKED && swept < MOST_SWEPT;
        e = dir.readSync()
      ) {
        looked++;
        const name = e.name;
        if (this.#held.has(name) || this.#taking.has(name) || this.#stuck.has(name)) continue;
        swept++;
        // Looked at again before each name, so a folder swapped mid-pass stops it.
        if (!this.#still()) return;
        if (!this.#remove(name) && this.#stuck.size < MOST_STUCK) this.#stuck.add(name);
      }
    } catch {
      // Gone or unreadable: the next pass looks again.
    } finally {
      try {
        dir?.closeSync();
      } catch {}
    }
  }

  /** Removes one name in the folder, never following a link and never recursing; whether it went. */
  #remove(name: string): boolean {
    const path = join(this.#o.dir, name);
    try {
      unlinkSync(path);
      return true;
    } catch {
      try {
        rmdirSync(path);
        return true;
      } catch {
        return false;
      }
    }
  }

  /** The reservations live now, for tests. */
  get held(): number {
    return this.#held.size;
  }
}
