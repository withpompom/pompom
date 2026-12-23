// The capture checker (docs/capture-step2-plan.md part B): a checking capture claimed, read in a
// worker thread (check-worker.ts) with a time and memory limit, and its results published as one
// immutable folder the row points at, with its privacy state set in the same transaction. The
// claim is renewed while the worker reads; a holder that lost it throws its own results away. The
// server runs it beside its work, a few at a time; with no server, the terminal's own process does.
import { closeSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { stopPlainWorker, watchLoaded } from "../platform/worker-end.ts";
import type { CheckAnswer, CheckedPart, CheckRequest, Part } from "./check-worker.ts";
import { writeWithManifest } from "./files.ts";
import { captureKind, kindDatedName, kindOfRow } from "./kind-words.ts";
import { safeName } from "./names.ts";
import { type PdfOutcome, pdfOutcome } from "./pdf/pdf-capture.ts";
import { readPdf } from "./pdf/pdf-reader.ts";
import {
  readLater,
  readScannedPage,
  type ScannedPage,
  scannedPagesOf,
  withScanned,
} from "./pdf/pdf-scanned.ts";
import {
  type CaptureQueue,
  type Facts,
  MOST_ATTEMPTS,
  MOST_CHECKING_MS,
  type Privacy,
  QueueMoved,
} from "./queue.ts";
import {
  type PictureReading,
  readPictures,
  sizeOfPicture,
  startsAsPicture,
} from "./read/picture-capture.ts";
import { pictureReading } from "./read/picture-reader.ts";

/** How long reading one capture may take, and how much memory its worker may use. */
const MOST_MS = 120_000;
const MOST_MB = 1024;
/** How many times a check that failed with an error is asked again while the server runs. */
const RETRIES = 3;

/**
 * A starved check (a picture or scanned page the reader could not get to, its processor time
 * unspent) is tried again, at most this many attempts at one revision and this long in all,
 * counting the planned waits between; past either it is recorded as not read, which means private
 * (fail-closed), with Try again offered (docs/capture-fixes-plan.md, D). The ten minutes count
 * only time the reader or a worker was reading it and the planned waits between attempts, never
 * its PDFs' turn in the lane (their own limits bound them) or a worker's turn; an interruption
 * starts them again, and a page kept (a scanned PDF going on) gives ten more from then (review
 * rounds 1 and 2). Errors and interruptions have bounds of their own (queue.ts, checkAttempt).
 */
export { MOST_ATTEMPTS, MOST_CHECKING_MS } from "./queue.ts";

/** The wait before a starved check's next attempt, times the attempts so far. */
const STARVED_WAIT_MS = 30_000;
/** A claim is renewed this often while its capture is read. */
const RENEW_MS = 20_000;
/** How often, at most, a PDF's progress is published while it is read (the first page at once). */
const READING_MS = 1_000;

/** Whether a file starts as a PDF does (`%PDF-`), read from its first bytes only. */
function startsAsPdf(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return false;
  }
  try {
    const head = Buffer.alloc(5);
    return readSync(fd, head, 0, 5, 0) === 5 && head.toString("latin1") === "%PDF-";
  } finally {
    closeSync(fd);
  }
}

/**
 * A capture's PDFs read, each in the PDF processes (pdf-reader.ts), one PDF at a time across this
 * process; by part file. What could not be read is said in each outcome, never thrown.
 */
export async function readPdfs(
  dir: string,
  parts: Part[],
  o: {
    signal?: AbortSignal;
    read?: typeof readPdf;
    /** Each page as it is read, of how many, for the card while the check runs. */
    onPage?: (page: number, of: number) => void;
  } = {},
): Promise<Record<string, PdfOutcome>> {
  const out: Record<string, PdfOutcome> = {};
  for (const p of parts) {
    if (p.as !== "file" || /[/\\]/.test(p.file) || p.file.startsWith(".")) continue;
    const file = join(dir, p.file);
    if (!startsAsPdf(file)) continue;
    if (o.signal?.aborted) break;
    const read = await (o.read ?? readPdf)(file, {
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.onPage ? { onPage: o.onPage } : {}),
    });
    out[p.file] = pdfOutcome(read, p.name ?? "");
  }
  return out;
}

/** The parts of a capture, as its folder lists them. */
export const PARTS_FILE = "parts.json";

/** Read a capture's parts in a worker of its own; its answer, or why it could not. */
export function readInWorker(request: CheckRequest, mostMs = MOST_MS): Promise<CheckAnswer> {
  // The worker runs from the same kind of file as this one: .ts in development, .js when built.
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(new URL(`./check-worker.${ext}`, import.meta.url), {
    workerData: { checker: true, request },
    resourceLimits: { maxOldGenerationSizeMb: MOST_MB },
  });
  watchLoaded(worker);
  return new Promise<CheckAnswer>((resolve) => {
    let done = false;
    const finish = (answer: CheckAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Stopped before answering, so a worker cut short is no longer writing its scratch folder.
      void stopPlainWorker(worker).finally(() => resolve(answer));
    };
    const timer = setTimeout(
      () => finish({ ok: false, message: "Checking took too long" }),
      mostMs,
    );
    worker.on("message", (m: CheckAnswer) => finish(m));
    worker.on("error", () => finish({ ok: false, message: "The checker stopped" }));
    worker.on("exit", () => finish({ ok: false, message: "The checker stopped" }));
  });
}

/** The privacy state from the reasons: not fully read first, then private, else clear. */
export function privacyOf(reasons: string[]): Privacy {
  if (reasons.some((r) => r.startsWith("unread:"))) return "unread";
  return reasons.length > 0 ? "private" : "clear";
}

export type Checked =
  /** Checked: whether a Keep given while checking waits for it. */
  | { checked: true; pending: boolean }
  /**
   * Not checked now: another holder has it, it is not checking, or the claim was lost; `later`,
   * the reader was starved and this attempt (of `attempts`) is to be followed by another.
   */
  | { checked: false; later?: { attempts: number } };

/**
 * Check one capture now. The worker never keeps: a Keep given while checking is the caller's to
 * run when `pending` comes back true.
 */
export async function checkCapture(
  q: CaptureQueue,
  id: string,
  o: {
    now?: () => number;
    mostMs?: number;
    read?: typeof readInWorker;
    /** Tests: the PDF reader in place of the processes. */
    readPdf?: typeof readPdf;
    /** Tests: a scanned page's reading in place of the drawer and Pompom Read. */
    readScanned?: typeof readScannedPage;
    /** How pictures are read; null reads none (default: this computer's, `pictureReading`). */
    pictures?: PictureReading | null;
    /**
     * A worker's turn, taken once the PDFs are read: the checker's few workers are never held by
     * a capture waiting for the PDF lane, so a later capture's first page is not kept waiting.
     */
    workerTurn?: () => Promise<() => void>;
    /**
     * The caller tries a starved check again (the server's checker): a picture or scanned page the
     * reader was starved of comes back `later` instead of being recorded as not read, within
     * MOST_ATTEMPTS and MOST_CHECKING_MS. Without it (the terminal, no server) it is not read.
     */
    defer?: boolean;
  } = {},
): Promise<Checked> {
  const now = o.now ?? Date.now;
  const row = q.claim(id, ["checking"], now());
  if (!row) return { checked: false };
  const gen = row.claim_gen;
  // Counted as it starts, so the bound covers the waits between attempts too.
  const attempt = q.checkAttempt(id, gen, row.revision, now(), { wait: o.defer === true });
  if (!attempt) {
    q.release(id, gen);
    return { checked: false };
  }
  if (attempt.waiting && o.defer) {
    q.release(id, gen);
    return { checked: false, later: { attempts: attempt.attempts } };
  }
  const out = q.scratch(id, row.revision, gen);
  // The ten minutes, timed only while this capture is being read (review round 2): a stopwatch
  // that runs from when its pictures, scanned pages or worker start, and stands still while it
  // waits its PDFs' turn in the lane or a worker's turn. Timed by the clock the tests give, else
  // one that stops while the Mac sleeps, so a lid closed mid-check costs none of them (review I1).
  const tick = o.now ?? (() => performance.now());
  /** Of the ten minutes, used before the stopwatch last started (earlier attempts and waits). */
  let used = now() - attempt.since;
  let runningFrom: number | null = null;
  const worked = () => used + (runningFrom === null ? 0 : tick() - runningFrom);
  /** Where the ten minutes end, moved on by progress. */
  let end = MOST_CHECKING_MS;
  const expired = () => worked() >= end;
  const left = () => Math.max(0, end - worked());
  const unread = (why: "time" | "failed" = "time"): Checked => {
    rmSync(out, { recursive: true, force: true });
    const reasons = [`unread:${why}`];
    writeWithManifest(
      out,
      new Map([["check.json", Buffer.from(`${JSON.stringify({ failed: true, reasons })}\n`)]]),
    );
    const done = q.publishResult(id, gen, row.revision, out, { privacy: "unread", reasons });
    return done === false ? { checked: false } : { checked: true, pending: done.pending };
  };
  let lost = false;
  // A lost claim ends the PDF processes at once: their work would be thrown away.
  const stop = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  /** The stopwatch started (the capture is being read), its deadline armed. */
  const clockOn = () => {
    if (runningFrom !== null || stop.signal.aborted) return;
    runningFrom = tick();
    deadline = setTimeout(() => stop.abort(), left());
  };
  /** The stopwatch stopped (the capture waits its turn), its deadline cleared. */
  const clockOff = () => {
    if (runningFrom === null) return;
    used += tick() - runningFrom;
    runningFrom = null;
    clearTimeout(deadline);
  };
  // Progress (a PDF's page read, a scanned page kept) gives ten minutes from now: a long PDF that
  // goes on is never stopped by them, while a reader stuck on one page still is.
  const progress = () => {
    if (stop.signal.aborted) return;
    end = Math.max(end, worked() + MOST_CHECKING_MS);
    if (runningFrom === null) return;
    clearTimeout(deadline);
    deadline = setTimeout(() => stop.abort(), left());
  };
  const timer = setInterval(() => {
    try {
      if (!q.renew(id, gen, now())) lost = true;
    } catch {
      lost = true;
    }
    if (lost) stop.abort();
  }, RENEW_MS);
  try {
    if (attempt.exhausted || expired()) return unread(attempt.why ?? "time");
    const dir = join(q.root, id);
    let parts: Part[] = [];
    try {
      parts = JSON.parse(readFileSync(join(dir, PARTS_FILE), "utf8")) as Part[];
      if (!Array.isArray(parts)) parts = [];
    } catch {
      parts = [];
    }
    // PDFs first, outside the worker; the worker's own time starts once they are read, so a
    // PDF waiting its turn or being read never runs the capture's timer down (plan, part A item 5).
    // What the reader has reached is published as it goes, at most once a second, for the card.
    let told = 0;
    const onPage = (page: number, of: number) => {
      const at = now();
      if (page !== 1 && at - told < READING_MS) return;
      told = at;
      try {
        if (!lost) q.reading(id, gen, row.revision, { page, of });
      } catch {
        // Only the card's progress: the check goes on without it.
      }
    };
    // Pompom Read started now, while any PDF is read: a cold Vision takes seconds (the spike).
    const reader = o.pictures !== undefined ? o.pictures : pictureReading(q.root);
    if (
      reader?.warm &&
      parts.some(
        (p) =>
          p.as === "file" &&
          !/[/\\]/.test(p.file) &&
          !p.file.startsWith(".") &&
          startsAsPicture(join(dir, p.file)),
      )
    )
      reader.warm();
    // The PDFs' text is read with the stopwatch still: waiting for the lane is no reading, and the
    // PDF reader's own limits (a PDF's time, its pages) bound the reading (review round 2).
    const pdfs =
      parts.length > 0
        ? await readPdfs(dir, parts, {
            ...pdfOptions(stop.signal, o),
            onPage: (page, of) => {
              progress();
              onPage(page, of);
            },
          })
        : {};
    // Pictures next, by Pompom Read, also outside the worker (plan, part A item 3). The ten minutes
    // run only while the reader has this capture's picture (its turn come) or draws its scanned
    // page, never while it waits behind another capture's (review round 3).
    if (stop.signal.aborted || expired()) return lost ? { checked: false } : unread();
    const turn = { start: clockOn, end: clockOff };
    const pictures =
      parts.length > 0 && reader
        ? await readPictures(dir, parts, {
            reading: reader,
            signal: stop.signal,
            size: sizeOfPicture,
            turn,
          })
        : {};
    // Then the PDFs' scanned pages (plan, part A item 4), one a turn, after the capture's own
    // pictures; each kept in the capture's folder as it is read, so a restart goes on from the
    // next, and the capture stays Checking until the last is in.
    if (stop.signal.aborted || expired()) return lost ? { checked: false } : unread();
    // The last starved attempt reads what it can: attempts cut short or ended by an error are not
    // counted here (they have their own bounds), so an interrupted third attempt is not the last.
    const canDefer = o.defer === true && attempt.starved + 1 < MOST_ATTEMPTS;
    let starved = Object.values(pictures).some((p) => p.why === "later");
    if (reader?.stageBytes && !(starved && canDefer))
      for (const [file, pdf] of Object.entries(pdfs)) {
        const scanned = scannedPagesOf(pdf);
        if (scanned.length === 0) continue;
        const have = q.scannedPages(id, row.revision, file);
        const read: ScannedPage[] = [];
        for (const n of scanned) {
          if (stop.signal.aborted) break;
          let page = have.get(n);
          if (!page) {
            onPage(n, pdf.facts.pages);
            page = await (o.readScanned ?? readScannedPage)(join(dir, file), n, {
              reading: reader,
              signal: stop.signal,
              defer: canDefer,
              // The page's own two minutes, waits included; the capture's ten minutes are the
              // clock's, which runs only while the page is drawn or read (review round 3).
              turn,
            });
            if (stop.signal.aborted) break;
            const wasStarved = !page.ok && page.starved === true;
            if (wasStarved && !canDefer) page = { n, ok: false, why: "time" };
            // Not read for a reason of the moment (no reader, a busy one): not kept, read again.
            if (!readLater(page)) {
              if (!q.keepScanned(id, gen, row.revision, file, page)) {
                lost = true;
                stop.abort();
              } else if (!wasStarved) progress();
            }
          }
          read.push(page);
          if (lost) break;
          if (!page.ok && page.starved) {
            starved = true;
            // The rest waits for the next attempt, which goes on from the pages kept.
            if (canDefer) break;
          }
        }
        pdfs[file] = withScanned(pdf, read);
        if (starved && canDefer) break;
      }
    if (stop.signal.aborted || expired()) return lost ? { checked: false } : unread();
    if (starved && canDefer && !lost && !expired()) {
      // Nothing published: the capture stays checking, and the reader's lane is free meanwhile.
      // The wait is part of the ten minutes; when they began is kept for the next attempt.
      rmSync(out, { recursive: true, force: true });
      const at = now();
      const next = at + Math.min(left(), STARVED_WAIT_MS * (attempt.starved + 1));
      const since = at - (worked() - (end - MOST_CHECKING_MS));
      if (!q.checkLater(id, gen, row.revision, next, since)) return { checked: false };
      return { checked: false, later: { attempts: attempt.attempts } };
    }
    // Past the bound, or no one to try again: a starved picture is one not read in time.
    for (const [file, seen] of Object.entries(pictures))
      if (seen.why === "later") pictures[file] = { ...seen, why: "time" };
    // A worker's turn is waited for with the stopwatch still (review round 2): a capture behind
    // others is not cut off for their reading.
    const freeTurn = o.workerTurn ? await workerTurn(o.workerTurn, stop.signal) : () => {};
    clockOn();
    if (!freeTurn || stop.signal.aborted || expired()) {
      freeTurn?.();
      return lost ? { checked: false } : unread();
    }
    let answer: CheckAnswer;
    try {
      answer =
        parts.length > 0
          ? await (o.read ?? readInWorker)(
              { dir, out, parts, pdfs, pictures },
              Math.min(o.mostMs ?? MOST_MS, Math.max(1, left())),
            )
          : ({ ok: false, message: "The capture lists no parts" } as const);
    } finally {
      freeTurn();
    }
    if (!lost && (stop.signal.aborted || expired())) return unread();
    if (lost) {
      rmSync(out, { recursive: true, force: true });
      return { checked: false };
    }
    let reasons: string[];
    let title: string | undefined;
    if (answer.ok) {
      reasons = answer.reasons;
      // A title given when it was staged (a clip's page title) stays; else the check proposes one.
      title = answer.title && !row.title ? safeName(answer.title) : undefined;
    } else {
      // Not read at all: kept as private, as anything Pompom cannot read is (capture plan section 5).
      reasons = ["unread:failed"];
      rmSync(out, { recursive: true, force: true });
      writeWithManifest(
        out,
        new Map([["check.json", Buffer.from(`${JSON.stringify({ failed: true, reasons })}\n`)]]),
      );
    }
    // None of its own: its kind and the time it came (6 December 2026).
    if (!title && !row.title)
      title = kindDatedName(captureKind(kindOfRow(row)), new Date(row.received));
    const done = q.publishResult(id, gen, row.revision, out, {
      privacy: privacyOf(reasons),
      reasons,
      ...(title ? { title } : {}),
      ...(answer.ok ? { facts: factsOf(parts, answer.parts) } : {}),
    });
    return done === false ? { checked: false } : { checked: true, pending: done.pending };
  } catch (e) {
    rmSync(out, { recursive: true, force: true });
    // An error is not a starved attempt: it is asked again by the checker's own retries, and
    // counted on its own, so errors every time still end, not read (MOST_ERRORS, review round 2).
    try {
      q.checkFailed(id, gen, row.revision);
    } catch {
      // The claim or the queue is gone: counted as cut short when it is next attempted.
    }
    throw e;
  } finally {
    clearInterval(timer);
    clockOff();
    clearTimeout(deadline);
    q.release(id, gen);
  }
}

/** Stop waiting at the revision's deadline; give a turn arriving afterwards straight back. */
async function workerTurn(
  take: () => Promise<() => void>,
  signal: AbortSignal,
): Promise<(() => void) | null> {
  if (signal.aborted) return null;
  return new Promise((resolve, reject) => {
    const stopped = () => resolve(null);
    signal.addEventListener("abort", stopped, { once: true });
    take().then(
      (free) => {
        signal.removeEventListener("abort", stopped);
        if (signal.aborted) free();
        else resolve(free);
      },
      (error) => {
        signal.removeEventListener("abort", stopped);
        reject(error);
      },
    );
  });
}

function pdfOptions(signal: AbortSignal, o: { readPdf?: typeof readPdf }) {
  return { signal, ...(o.readPdf ? { read: o.readPdf } : {}) };
}

/**
 * What the tray and the card need from a check (`Facts`): the first picture it can show, with its
 * size, and whether it has words to copy: text or a link as sent, or a file read whole. A clip's
 * own parts (its fields, addresses and reasons) are the checker's, never words to copy.
 */
export function factsOf(parts: Part[], checked: CheckedPart[]): Facts {
  const as = new Map(parts.map((p) => [p.file, p.as]));
  let picture: Facts["picture"] = null;
  let words = false;
  let pdf: Facts["pdf"];
  for (const c of checked) {
    const how = as.get(c.file);
    if (how !== "text" && how !== "link" && how !== "file") continue;
    // A PDF's first page drawn is its picture, as a picture part's own is.
    if (!picture && (c.type === "picture" || c.type === "pdf") && c.width && c.height)
      picture = { width: c.width, height: c.height };
    // A picture read in full has words only if Vision found some (a photo has none).
    if (c.read === "full" && (c.type !== "picture" || (c.lines ?? 0) > 0)) words = true;
    if (!pdf && c.pdf) pdf = c.pdf;
  }
  return { picture, words, ...(pdf ? { pdf } : {}) };
}

/**
 * Captures started at once by the server's checker. Each waits its PDFs' turn in the lane before it
 * takes a worker, so a burst's first pages all come before any PDF's later pages (plan, part A).
 */
const STARTED_AT_ONCE = 16;

/**
 * The server's checker: captures to check, a few at a time, each in its own worker. The queue is
 * opened for each round, and opened again when another process rebuilt it meanwhile.
 */
export class CaptureChecker {
  readonly #open: () => CaptureQueue;
  /** Checks started at once: most only wait their PDF's turn in the lane. */
  readonly #most: number;
  /** Workers at once (the part of a check that reads in a worker). */
  readonly #workers: number;
  #working = 0;
  readonly #turns: (() => void)[] = [];
  readonly #waiting = new Set<string>();
  readonly #onPending: (id: string) => void;
  readonly #onChecked: (id: string) => void;
  readonly #log: (m: string) => void;
  readonly #retryMs: number;
  #running = 0;
  readonly #active = new Set<string>();
  /** Asked for again while being checked: checked once more when the check in hand ends. */
  readonly #again = new Set<string>();
  readonly #starvedRetries = new Map<
    string,
    { revision: number; at: number; timer: ReturnType<typeof setTimeout> }
  >();
  readonly #tries = new Map<string, number>();
  readonly #retries = new Set<ReturnType<typeof setTimeout>>();
  #idle: (() => void)[] = [];
  #stopped = false;
  #held = false;
  #restoreWaiting = false;

  constructor(o: {
    open: () => CaptureQueue;
    most?: number;
    /** A Keep waits for this capture's results: the main thread runs it (part D). */
    onPending?: (id: string) => void;
    /** A capture's check landed: the queue changed (the change feed's `captures`). */
    onChecked?: (id: string) => void;
    log?: (m: string) => void;
    /** The first wait before asking again after an error (tests). */
    retryMs?: number;
    /**
     * Tests only: no check starts until this settles, so a page can be seen while a capture is
     * still being checked ("Keeping when checked", the turned-private question). Checks that
     * were asked for meanwhile start once it settles, whether it resolves or rejects.
     */
    hold?: Promise<unknown>;
  }) {
    this.#retryMs = o.retryMs ?? 60_000;
    this.#open = o.open;
    this.#workers = o.most ?? 2;
    this.#most = Math.max(this.#workers, STARTED_AT_ONCE);
    this.#onPending = o.onPending ?? (() => {});
    this.#onChecked = o.onChecked ?? (() => {});
    this.#log = o.log ?? (() => {});
    if (o.hold) {
      this.#held = true;
      const go = () => {
        this.#held = false;
        this.#pump();
        this.#settleIdle();
      };
      o.hold.then(go, go);
    }
  }

  /** Check these captures soon. */
  add(...ids: string[]) {
    if (this.#stopped) return;
    // Recovery omits rows still in back-off, including at a fresh server start.
    this.#restoreWaiting = true;
    for (const id of ids)
      if (this.#active.has(id)) this.#again.add(id);
      else this.#waiting.add(id);
    this.#pump();
  }

  /** Settles when nothing waits and nothing runs (tests, and a clean stop). */
  idle(): Promise<void> {
    if (this.#running === 0 && this.#waiting.size === 0) return Promise.resolve();
    return new Promise((r) => this.#idle.push(r));
  }

  /** Take no more, and settle once the checks running now have finished. */
  stop(): Promise<void> {
    this.#stopped = true;
    this.#waiting.clear();
    this.#again.clear();
    for (const t of this.#retries) clearTimeout(t);
    this.#retries.clear();
    for (const retry of this.#starvedRetries.values()) clearTimeout(retry.timer);
    this.#starvedRetries.clear();
    // Waiters from before, with nothing running (a held checker), settle now.
    this.#settleIdle();
    return this.idle();
  }

  #settleIdle() {
    if (this.#running === 0 && this.#waiting.size === 0) for (const r of this.#idle.splice(0)) r();
  }

  #pump() {
    if (this.#held || this.#stopped) return;
    if (this.#restoreWaiting && this.#waiting.size === 0 && this.#running === 0) {
      let q: CaptureQueue | undefined;
      try {
        q = this.#open();
        this.#restore(q);
      } catch {
        // A later recovery round asks again; no attempt is spent here.
      } finally {
        q?.close();
      }
    }
    while (this.#running < this.#most && this.#waiting.size > 0) {
      const id = this.#waiting.values().next().value as string;
      this.#waiting.delete(id);
      this.#running++;
      this.#active.add(id);
      void this.#one(id).finally(() => {
        this.#active.delete(id);
        // A recovery that fenced off this check asked again meanwhile: the claim, revision and
        // back-off are judged afresh by the next check.
        if (this.#again.delete(id) && !this.#stopped) this.#waiting.add(id);
        this.#running--;
        this.#pump();
        this.#settleIdle();
      });
    }
  }

  /** A worker's turn: at most `most` at once, in the order asked. */
  #turn(): Promise<() => void> {
    const free = () => {
      this.#working--;
      const next = this.#turns.shift();
      if (next) next();
    };
    return new Promise((resolve) => {
      const take = () => {
        this.#working++;
        resolve(free);
      };
      if (this.#working < this.#workers) take();
      else this.#turns.push(take);
    });
  }

  /** Restore waits that survived a restart, without admitting them before they are due. */
  #restore(q: CaptureQueue) {
    if (!this.#restoreWaiting) return;
    this.#restoreWaiting = false;
    const waiting = q.tx(
      () =>
        q.db
          .prepare(
            "select id, revision, check_next from captures where state = 'checking' and check_rev = revision and check_next is not null",
          )
          .all() as { id: string; revision: number; check_next: number }[],
    );
    for (const row of waiting) this.#starved(row.id, row.revision, row.check_next);
  }

  /** One timer per capture revision, using the durable next attempt's time. */
  #starved(id: string, revision: number, at: number) {
    if (this.#stopped) return;
    const old = this.#starvedRetries.get(id);
    if (old?.revision === revision && old.at === at) return;
    if (old) clearTimeout(old.timer);
    const timer = setTimeout(
      () => {
        this.#starvedRetries.delete(id);
        // A newer revision has its own budget and schedule.
        let q: CaptureQueue | undefined;
        try {
          q = this.#open();
          const row = q.get(id);
          if (row?.state === "checking" && row.revision === revision) this.add(id);
        } catch {
          this.#later(id);
        } finally {
          q?.close();
        }
      },
      Math.max(0, at - Date.now()),
    );
    timer.unref?.();
    this.#starvedRetries.set(id, { revision, at, timer });
  }

  /** Asked again after a while, a few times, then left for the next start or housekeeping. */
  #later(id: string) {
    const n = (this.#tries.get(id) ?? 0) + 1;
    if (this.#stopped || n > RETRIES) {
      this.#tries.delete(id);
      return;
    }
    this.#tries.set(id, n);
    const t = setTimeout(() => {
      this.#retries.delete(t);
      this.add(id);
    }, this.#retryMs * n);
    t.unref?.();
    this.#retries.add(t);
  }

  async #one(id: string) {
    for (let tries = 0; tries < 2; tries++) {
      let q: CaptureQueue | undefined;
      try {
        q = this.#open();
        this.#restore(q);
        const done = await checkCapture(q, id, { workerTurn: () => this.#turn(), defer: true });
        this.#tries.delete(id);
        const row = q.get(id);
        if (
          !done.checked &&
          done.later &&
          row?.check_next !== null &&
          row?.check_next !== undefined
        )
          this.#starved(id, row.revision, row.check_next);
        else {
          const retry = this.#starvedRetries.get(id);
          if (retry) clearTimeout(retry.timer);
          this.#starvedRetries.delete(id);
        }
        if (done.checked && done.pending) this.#onPending(id);
        if (done.checked) this.#onChecked(id);
        return;
      } catch (e) {
        if (e instanceof QueueMoved) continue;
        // Ids only: never a title or a capture's words (part D, nothing private in logs).
        this.#log(`Capture ${id} could not be checked (${e instanceof Error ? e.name : "error"}).`);
        this.#restoreWaiting = false;
        this.#later(id);
        return;
      } finally {
        q?.close();
      }
    }
  }
}
