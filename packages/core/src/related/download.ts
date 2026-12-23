// One model file fetched into a partial file that is kept between tries, so 585 MB survives real
// connections (docs/search-by-meaning-plan.md, section 4). A partial already here is asked for from
// where it ends (`Range`); every answer has its path:
// - `206` is taken only when its `Content-Range` and length are exactly the rest of the file;
// - `200` starts again from the beginning;
// - `416`, or a `206` that does not match, and any partial that then fails the whole file's hash,
//   is deleted and the file is fetched afresh (once, in the same call);
// - anything else is "the server refused", and the partial is kept for the next try.
// The whole-file SHA-256 is checked at the end, with the existing guards: no redirect, no content
// encoding, never more bytes than the size, 30 seconds without a byte ends it, and a deadline that
// scales with what is left, fresh for each try. A failed connection keeps the partial; Stop removes
// it unless it was asked to keep it (a shutdown is not Stop, step 7).
import { createHash, type Hash } from "node:crypto";
import { createReadStream, createWriteStream, rmSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { FetchFailed } from "../update/stage.ts";

/** Abort with this to end a download and keep its partial file (a shutdown, not Stop). */
export class KeepPartial extends Error {
  constructor() {
    super("stopped");
    this.name = "KeepPartial";
  }
}

/** The slowest connection a whole file is given time for: 1 Mbit/s, plus two minutes. */
export const FLOOR_BYTES_PER_S = 125_000;
export const DEADLINE_SLACK_MS = 2 * 60 * 1000;
export const deadlineFor = (bytes: number, now = Date.now()) =>
  now + DEADLINE_SLACK_MS + Math.ceil((bytes / FLOOR_BYTES_PER_S) * 1000);

/** A write that failed, in fixed words. */
export const writeFailed = (e: NodeJS.ErrnoException) =>
  new FetchFailed(
    e.code === "ENOSPC" ? "not enough space on this computer" : "the file could not be written",
  );

/** Whether a signal's end withdraws a partial: only Stop does, not a timeout or a shutdown. */
export const withdraws = (signal: AbortSignal | undefined) =>
  !!signal?.aborted && stoppedWhy(signal) === "stopped" && !(signal.reason instanceof KeepPartial);

/** The partial cannot be continued: it is deleted, and the file fetched again from its start. */
export class Restart extends Error {
  constructor() {
    super("the file did not match");
    this.name = "Restart";
  }
}

/** Why a signal ended a download, in fixed words. */
export function stoppedWhy(signal: AbortSignal | undefined): string {
  return (signal?.reason as { name?: string } | undefined)?.name === "TimeoutError"
    ? "no connection"
    : "stopped";
}

/** How many bytes of the partial are here: 0 when there is none. */
export function partialSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** Hash a file's bytes, up to `length`, into `hash`. */
export async function hashInto(file: string, hash: Hash, length?: number): Promise<void> {
  if (length === 0) return;
  await new Promise<void>((resolve, reject) => {
    const s = createReadStream(file, length === undefined ? {} : { start: 0, end: length - 1 });
    s.on("data", (c) => hash.update(c));
    s.on("error", reject);
    s.on("end", () => resolve());
  });
}

export async function fileMatches(file: string, spec: { size: number; sha256: string }) {
  if (partialSize(file) !== spec.size) return false;
  const hash = createHash("sha256");
  try {
    await hashInto(file, hash);
  } catch {
    return false;
  }
  return hash.digest("hex") === spec.sha256;
}

/** `bytes a-b/c` exactly as asked: the rest of the file from `from`. */
export function rangeMatches(header: unknown, from: number, size: number): boolean {
  if (typeof header !== "string") return false;
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header.trim());
  return !!m && Number(m[1]) === from && Number(m[2]) === size - 1 && Number(m[3]) === size;
}

/**
 * Write one response into the partial `file`, of which `have` bytes are already here and were asked
 * to be continued (0: a whole file was asked for). Resolves once the whole file is here and matches.
 */
export async function receivePartial(
  res: IncomingMessage,
  file: string,
  spec: { size: number; sha256: string },
  have: number,
  o: {
    deadline: number;
    signal?: AbortSignal | undefined;
    onBytes?: (n: number) => void;
    /** No byte for this long ends it (30 seconds). */
    stallMs?: number;
  },
): Promise<void> {
  const code = res.statusCode ?? 0;
  const length = Number(res.headers["content-length"]);
  const encoding = res.headers["content-encoding"];
  const drop = () => {
    try {
      rmSync(file, { force: true });
    } catch {
      // Left for the next try's check, which deletes a partial that does not match.
    }
  };
  if (encoding !== undefined && encoding !== "identity") {
    res.destroy();
    throw new FetchFailed("the server refused");
  }
  let from: number;
  if (have > 0 && code === 206) {
    if (
      !rangeMatches(res.headers["content-range"], have, spec.size) ||
      length !== spec.size - have
    ) {
      res.destroy();
      throw new Restart();
    }
    from = have;
  } else if (have > 0 && code === 416) {
    // The server says the partial is already as long as the file: only its hash can say whether it
    // is the file, and a partial shorter than the file is not.
    res.destroy();
    throw new Restart();
  } else if (code === 200) {
    if (!Number.isInteger(length) || length !== spec.size) {
      res.destroy();
      throw new FetchFailed("the file did not match");
    }
    from = 0;
  } else {
    res.destroy();
    throw new FetchFailed("the server refused");
  }
  // Bytes counted as here are thrown away: the whole file gets the time a whole file needs.
  const deadline =
    from === 0 && have > 0 ? Math.max(o.deadline, deadlineFor(spec.size)) : o.deadline;
  const hash = createHash("sha256");
  if (from > 0) {
    try {
      await hashInto(file, hash, from);
    } catch {
      res.destroy();
      throw new Restart();
    }
  }
  const out = createWriteStream(file, { flags: from > 0 ? "a" : "w", mode: 0o600 });
  let got = from;
  // What to do with the partial when this try fails.
  let keep = true;
  try {
    await new Promise<void>((resolve, reject) => {
      // Only the first ending counts: destroying the response can raise its own error after it.
      let ended = false;
      const fail = (e: Error, keepIt: boolean) => {
        if (ended) return;
        ended = true;
        keep = keepIt;
        clearTimeout(idle);
        clearTimeout(whole);
        o.signal?.removeEventListener("abort", stop);
        res.destroy();
        // A partial kept is flushed whole, so the next try continues from every byte that came;
        // one dropped is not written further.
        if (keepIt) out.end();
        else out.destroy();
        reject(e);
      };
      const stop = () => fail(new FetchFailed(stoppedWhy(o.signal)), !withdraws(o.signal));
      const stall = o.stallMs ?? 30_000;
      let idle = setTimeout(() => fail(new FetchFailed("no connection"), true), stall);
      const whole = setTimeout(
        () => fail(new FetchFailed("no connection"), true),
        Math.max(0, deadline - Date.now()),
      );
      if (o.signal?.aborted) return stop();
      o.signal?.addEventListener("abort", stop, { once: true });
      res.on("data", (c: Buffer) => {
        got += c.length;
        if (got > spec.size) return fail(new FetchFailed("the file did not match"), false);
        hash.update(c);
        if (!out.write(c)) res.pause();
        clearTimeout(idle);
        idle = setTimeout(() => fail(new FetchFailed("no connection"), true), stall);
        o.onBytes?.(got);
      });
      out.on("drain", () => res.resume());
      res.on("error", () => {
        if (o.signal?.aborted) return stop();
        fail(new FetchFailed("no connection"), true);
      });
      // A full disk: the partial goes, to free the space. Any other write error keeps it.
      out.on("error", (e: NodeJS.ErrnoException) => fail(writeFailed(e), e.code !== "ENOSPC"));
      res.on("end", () => {
        if (ended) return;
        clearTimeout(idle);
        clearTimeout(whole);
        o.signal?.removeEventListener("abort", stop);
        if (got !== spec.size) return fail(new FetchFailed("no connection"), true);
        if (hash.digest("hex") !== spec.sha256)
          return fail(from > 0 ? new Restart() : new FetchFailed("the file did not match"), false);
        // The last bytes are on disk before it counts: a failed final write is a failure (Codex).
        out.end((e?: Error | null) => {
          if (e)
            fail(
              writeFailed(e as NodeJS.ErrnoException),
              (e as NodeJS.ErrnoException).code !== "ENOSPC",
            );
          // Only once the file is closed: a failure to close is a failure too (Codex).
          else out.once("close", () => resolve());
        });
      });
    });
  } catch (e) {
    // The file is let go once its handle is closed (Windows refuses otherwise), keeping the reason.
    if (!out.closed) await new Promise<void>((r) => out.once("close", () => r()));
    if (!keep) drop();
    throw e;
  }
}
