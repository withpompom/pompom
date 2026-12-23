// Reading the vault's PDFs into the PDF text store (docs/capture-step4-1b-plan.md, section 3).
// Each PDF is first taken as one snapshot: opened without following a symbolic link, cloned into a
// private folder, its size and mtime the same before and after, so the hash and the text always
// come from the same bytes however the file changes meanwhile. If the store already has that hash
// at today's reader, nothing is read (a moved, renamed or copied PDF); else the snapshot is read by
// merge 1a's reader, in its sandboxed processes, through the same lane as captures' PDFs, so a
// capture's PDF always goes first and two readers never run at once, under the store's claim on
// that hash, so the server's job and a CLI run never read one PDF twice.

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  createReadStream,
  createWriteStream,
  fstatSync,
  lstatSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { makePrivateDir } from "../../platform/private.ts";
import { type PictureReading, READ_VERSION } from "../read/picture-capture.ts";
import { PICTURE_TEXT_VERSION, readPictureIntoStore } from "../read/picture-job.ts";
import { type PdfOutcome, pdfOutcome, textForStore } from "./pdf-capture.ts";

export { textForStore };

import { PDF_READER_VERSION, readPdf } from "./pdf-reader.ts";
import { readScannedPage, type ScannedPage, scannedPagesOf, withScanned } from "./pdf-scanned.ts";
import type { PdfClaim, PdfStore, StoredPdf } from "./pdf-store.ts";

/**
 * PDFs larger than this are not read (the most Files takes in one drop). Not hashed either: the
 * index knows such a PDF by its size, and the quotation check holds for a private one (D21).
 */
export const MOST_PDF_BYTES = 200 * 1024 * 1024;

export interface PdfSnapshot {
  /** The private copy the reader reads. */
  file: string;
  hash: string;
  size: number;
  mtimeMs: number;
}

/** Why a PDF was not taken this time. */
export type SnapshotRefused = "gone" | "link" | "not-a-file" | "changed" | "too-large";

const same = (a: { size: number; mtimeMs: number }, b: { size: number; mtimeMs: number }) =>
  a.size === b.size && a.mtimeMs === b.mtimeMs;

/**
 * One snapshot of a PDF in the vault, in `tmp` (a private folder of the caller's), or why not. The
 * caller removes `file` when done. Hashing is streamed, so a large PDF never stalls the event loop.
 */
export function snapshotPdf(
  path: string,
  tmp: string,
  /** For tests: called once the copy is made, before the file is looked at again. */
  afterCopy?: () => void,
  /** For tests: called once the file is opened, before it is copied. */
  beforeCopy?: () => void,
): Promise<PdfSnapshot | SnapshotRefused> {
  return snapshotFile(path, tmp, { most: MOST_PDF_BYTES, ending: "pdf", afterCopy, beforeCopy });
}

/**
 * One snapshot of any file in the vault, as snapshotPdf takes a PDF: a picture for Pompom Read
 * (docs/capture-step5-plan.md, part B item 2) is taken the same way.
 */
export async function snapshotFile(
  path: string,
  tmp: string,
  o: {
    most: number;
    ending: string;
    afterCopy?: (() => void) | undefined;
    beforeCopy?: (() => void) | undefined;
  },
): Promise<PdfSnapshot | SnapshotRefused> {
  const { afterCopy, beforeCopy } = o;
  let before: { size: number; mtimeMs: number; link: boolean; file: boolean };
  try {
    const s = lstatSync(path);
    before = { size: s.size, mtimeMs: s.mtimeMs, link: s.isSymbolicLink(), file: s.isFile() };
  } catch {
    return "gone";
  }
  if (before.link) return "link";
  if (!before.file) return "not-a-file";
  if (before.size > o.most) return "too-large";
  makePrivateDir(tmp);
  const file = join(
    tmp,
    `${o.ending}-${process.pid}-${randomBytes(6).toString("hex")}.${o.ending}`,
  );
  let fd: number | undefined;
  try {
    // Opened without following a link, so a link swapped in after the lstat is refused too.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd);
    if (!opened.isFile() || !same(opened, before)) return "changed";
    beforeCopy?.();
    // Copied from the file opened, never through its path again, so a link swapped in meanwhile is
    // never followed (Claude review of 1b, finding 7); then the file must still be as it was.
    await pipeline(
      createReadStream("", { fd, autoClose: false, start: 0 }),
      createWriteStream(file, { flags: "wx", mode: 0o600 }),
    );
    afterCopy?.();
    const after = lstatSync(path);
    const still = fstatSync(fd);
    if (
      after.isSymbolicLink() ||
      !same(after, before) ||
      !same(still, before) ||
      after.ino !== opened.ino ||
      after.dev !== opened.dev
    ) {
      rmSync(file, { force: true });
      return "changed";
    }
  } catch (e) {
    rmSync(file, { force: true });
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ELOOP") return "link";
    if (code === "ENOENT") return "gone";
    return "changed";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const hash = await new Promise<string>((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file)
      .on("data", (c) => h.update(c))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });
  return { file, hash, size: before.size, mtimeMs: before.mtimeMs };
}

/**
 * The version of the text the index copies from the store: the PDF reader's, and Pompom Read's
 * where it can read scanned pages here (docs/capture-step5-plan.md, part A item 4). So when Pompom
 * Read arrives, or reads differently, every PDF's text is copied in again from the store, and only
 * those with scanned pages are read again, only those pages. A PDF whose scanned pages are not all
 * read yet (a reader busy, or gone for the moment) is copied in one below, so the job takes it again
 * once it next looks afresh (`complete` false).
 */
export const textVersion = (reader: number, canRead: boolean, complete = true): number =>
  reader * 1000 + (canRead ? 2 * READ_VERSION - (complete ? 0 : 1) : 0);

/**
 * Whether the store's reading of a PDF is all there is to have here: by today's reader, and, where
 * Pompom Read can read, no scanned page left unread and its picture pages read by today's Read.
 */
export function storedCurrent(s: StoredPdf, reader: number, canRead: boolean): boolean {
  if (s.reader < reader) return false;
  if (!canRead) return true;
  return s.complete && (!s.fromPicture || s.readVersion >= READ_VERSION);
}

/**
 * Whether the store's reading holds every word there is to have here, by whichever Pompom Read:
 * what the quotation check waits for. An older Read's words are the PDF's words meanwhile, so a
 * reading only waiting to be redone by a newer Read never holds the check (Claude's review of merge
 * 1b: a redo that keeps failing would hold it for good).
 */
export function storedReadEnough(s: StoredPdf, reader: number, canRead: boolean): boolean {
  if (s.reader < reader) return false;
  return !canRead || s.complete;
}

/**
 * A stored reading as the checker's outcome, so only its scanned pages are read: those still
 * scanned, and with `again` those an older Pompom Read read, made scanned once more.
 */
function storedOutcome(store: PdfStore, s: StoredPdf, again: boolean): PdfOutcome {
  const pages = store.pages(s.hash);
  const redo = again ? pages.filter((p) => p.picture).map((p) => p.n) : [];
  // Every reason kept as stored (a "too-large" too: the store's own, carried through).
  const notRead = [...s.notRead] as PdfOutcome["facts"]["notRead"];
  if (redo.length > 0) notRead.push({ why: "scanned", pages: redo.map((n) => [n, n]) });
  return {
    pages: pages.map((p) =>
      redo.includes(p.n)
        ? { n: p.n, text: "", state: "scanned" as const }
        : {
            n: p.n,
            text: p.text,
            state: "read" as const,
            ...(p.picture ? { picture: true as const } : {}),
          },
    ),
    // The check's words as kept: an older Read's words stay in them, which only ever adds.
    check: store.checkText(s.hash),
    full: notRead.length === 0,
    urls: [],
    title: "",
    facts: { pages: s.pages, notRead },
    ...(s.fromPicture && !again ? { readVersion: s.readVersion } : {}),
  };
}

/** How a PDF is read into the store. */
export interface ReadOptions {
  tmp: string;
  read?: typeof readPdf;
  signal?: AbortSignal;
  reader?: number;
  /** Pompom Read, for scanned pages (null or none: they stay scanned and unread). */
  pictures?: PictureReading | null;
  /** Tests: a scanned page's reading in place of the drawer and Pompom Read. */
  readScanned?: typeof readScannedPage;
  /** Not known to be public: a reader that reads its pages reads no public picture after. */
  privateSource?: boolean;
}

/** What became of one PDF. */
export type PdfJobResult =
  | { done: "known" | "stored"; hash: string; size: number; mtimeMs: number }
  | { done: "elsewhere" | "lost"; hash: string }
  | { done: SnapshotRefused; hash?: undefined };

/**
 * Read one PDF of the vault into the store, unless the store has it already at today's reader.
 * Never throws for what is in the PDF; a stop (the signal) leaves the store as it was, and the PDF
 * is read again next time from the start: a stop is never counted as a failure.
 */
export async function readIntoStore(
  store: PdfStore,
  path: string,
  o: ReadOptions,
): Promise<PdfJobResult> {
  const reader = o.reader ?? PDF_READER_VERSION;
  const canRead = !!o.pictures?.stageBytes;
  const snap = await snapshotPdf(path, o.tmp);
  if (typeof snap === "string") return { done: snap };
  let claim: PdfClaim | undefined;
  const abort = new AbortController();
  try {
    const known = store.get(snap.hash);
    if (known && storedCurrent(known, reader, canRead)) {
      store.seen([snap.hash]);
      return { done: "known", hash: snap.hash, size: snap.size, mtimeMs: snap.mtimeMs };
    }
    claim = store.claim(snap.hash);
    if (!claim) return { done: "elsewhere", hash: snap.hash };
    const held = claim;
    const signal = o.signal ? AbortSignal.any([o.signal, abort.signal]) : abort.signal;
    const stopped = () => o.signal?.aborted === true || abort.signal.aborted;
    let outcome: PdfOutcome;
    const again = !!known && known.fromPicture && known.readVersion < READ_VERSION;
    if (known && known.reader >= reader)
      // Its own text is today's: only its scanned pages are read (still scanned, or read by an
      // older Pompom Read), never the whole PDF again.
      outcome = storedOutcome(store, known, again);
    else {
      const read = await (o.read ?? readPdf)(snap.file, {
        // The store keeps text only: the first page's picture, which a capture's card shows, is
        // never drawn for it.
        picture: false,
        // The lease renewed after each page; a lost claim stops this reading.
        onPage: () => {
          if (!store.renew(held)) abort.abort();
        },
        signal,
      });
      // Stopped (Pompom stopping, or the claim lost): nothing kept, read again next time.
      if (stopped()) return { done: "lost", hash: snap.hash };
      outcome = pdfOutcome(read, "");
    }
    // Its scanned pages by Pompom Read where it can read here, one at a time, the lease renewed
    // after each (docs/capture-step5-plan.md, part A item 4).
    if (o.pictures && canRead) {
      const pages: ScannedPage[] = [];
      for (const n of scannedPagesOf(outcome)) {
        if (stopped()) break;
        if (o.pictures.resting?.()) {
          pages.push({ n, ok: false, why: "later" });
          continue;
        }
        pages.push(
          await (o.readScanned ?? readScannedPage)(snap.file, n, {
            reading: o.pictures,
            signal,
            ...(o.privateSource ? { privateSource: true } : {}),
          }),
        );
        if (!store.renew(held)) abort.abort();
      }
      if (stopped()) return { done: "lost", hash: snap.hash };
      // Read again by a newer Pompom Read, and a page not read this time: the older reading is
      // kept whole rather than lose that page's words (Claude's review of merge 1b).
      if (again && known && known.reader >= reader && pages.some((p) => !p.ok)) {
        store.seen([snap.hash]);
        return { done: "known", hash: snap.hash, size: snap.size, mtimeMs: snap.mtimeMs };
      }
      outcome = withScanned(outcome, pages);
    }
    const ok = store.put(snap.hash, reader, textForStore(outcome), held);
    return ok
      ? { done: "stored", hash: snap.hash, size: snap.size, mtimeMs: snap.mtimeMs }
      : { done: "lost", hash: snap.hash };
  } finally {
    if (claim) store.release(claim);
    rmSync(snap.file, { force: true });
  }
}

/**
 * Read one private PDF's version kept outside the vault's own files (history, the trash, recent
 * undo: the quotation check's list, docs/capture-step4-1b-plan.md section 5) into the store, from
 * its own bytes: written to the job's private folder, read as the vault's PDFs are (snapshot, claim,
 * the sandboxed reader), and removed after. Nothing goes into the index: such a version is no file
 * in the vault, and search never shows it. "gone" when its bytes cannot be had now.
 */
export async function readVersionIntoStore(
  store: PdfStore,
  v: { hash: string; bytes: () => Promise<Buffer | null> },
  o: ReadOptions,
): Promise<PdfJobResult> {
  const reader = o.reader ?? PDF_READER_VERSION;
  const known = /^[0-9a-f]{64}$/.test(v.hash) ? store.get(v.hash) : undefined;
  if (known && storedReadEnough(known, reader, !!o.pictures?.stageBytes))
    return { done: "elsewhere", hash: v.hash };
  let bytes: Buffer | null;
  try {
    bytes = await v.bytes();
  } catch {
    bytes = null;
  }
  if (bytes === null) return { done: "gone" };
  if (bytes.length > MOST_PDF_BYTES) return { done: "too-large" };
  makePrivateDir(o.tmp);
  const file = join(o.tmp, `version-${process.pid}-${randomBytes(6).toString("hex")}.pdf`);
  try {
    writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
    return await readIntoStore(store, file, o);
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * What the job needs of the index: search/store.ts's SearchIndex in the CLI, or the server's index
 * host, whose worker is the index's one writer there (so its writes are promises).
 */
export interface PdfIndexView {
  pdfsWanting(
    reader: number,
    epoch: string,
  ): {
    path: string;
    size: number;
    mtime: number;
    hash: string | null;
    /** Which taking-in of the row this is: another once the index took the file in again. */
    seen?: number | null;
    privacy: "public" | "private" | "unknown";
  }[];
  setPdfHash(
    path: string,
    size: number,
    mtime: number,
    hash: string,
    seen?: number | null,
  ): boolean | Promise<boolean>;
  putPdfText(
    path: string,
    hash: string,
    reader: number,
    epoch: string,
    pages: { n: number; text: string }[],
  ): boolean | Promise<boolean>;
  dropPdfTextNotFrom(epoch: string): number | Promise<number>;
  /**
   * The vault's pictures whose words the index has not copied at this version and store epoch
   * (docs/capture-step5-plan.md, part B item 2); none asked where Pompom Read cannot read.
   */
  picturesWanting?(
    version: number,
    epoch: string,
    limit?: number,
  ): {
    path: string;
    size: number;
    mtime: number;
    hash: string | null;
    seen?: number | null;
    privacy: "public" | "private" | "unknown";
  }[];
  /** How many pictures picturesWanting would give, and how many are not public. */
  picturesWantingCount?(version: number, epoch: string): { left: number; privateLeft: number };
  /** Read again's two: a PDF's hash as the index holds it, and hashes cleared to be taken again. */
  pdfHashOf(path: string): string | null;
  forgetPdfHashes(hashes: string[]): number | Promise<number>;
  /**
   * One step of mending bm25's totals for the PDF tables (choice 21), when they need it: true
   * while there is more to do. Run by the job when nothing is left to read, while the user is not writing.
   */
  mendPdfFts?(): boolean | Promise<boolean>;
}

/**
 * Read again (1b plan, section 3): one PDF, by its path, or with none every PDF whose reading
 * failed or ran out of time, forgotten by the store and the index alike, so the job reads it once
 * more. False when the index has no hash for that path (not a PDF, or not taken yet: the job
 * takes it anyway).
 */
export async function readPdfsAgain(
  index: PdfIndexView,
  store: PdfStore,
  path?: string,
): Promise<boolean> {
  if (path === undefined) {
    const gone = store.drop();
    if (gone.length > 0) await index.forgetPdfHashes(gone);
    return true;
  }
  const hash = index.pdfHashOf(path);
  if (!hash) return false;
  store.drop([hash]);
  await index.forgetPdfHashes([hash]);
  return true;
}

/** How far the job has got, for Settings' line ("Reading PDFs for search: 12 of 140"). */
export interface PdfJobProgress {
  left: number;
  privateLeft: number;
  /** Of `left`, how many are pictures. */
  picturesLeft?: number;
}

/**
 * One step of the job: the next PDF wanting its text, private ones first, read into the store if
 * the store does not have it, its hash recorded and its text copied into the index. Returns what
 * is left, or undefined when nothing is. PDFs that could not be taken this time (changed while
 * snapshotted, being read by another process) are skipped until the next step; one too large or
 * behind a link is skipped for good until its row changes.
 */
export async function pdfJobStep(o: {
  index: PdfIndexView;
  store: PdfStore;
  vaultRoot: string;
  tmp: string;
  read?: typeof readPdf;
  signal?: AbortSignal;
  reader?: number;
  /** Paths to leave this round (taken and not done); the caller keeps it between steps. */
  skip?: Set<string>;
  /** A PDF over the limit, or behind a link: never taken until its row changes. */
  refused?: Map<string, string>;
  /** Pompom Read, for scanned pages; none where it cannot read (Linux, Windows, no app yet). */
  pictures?: PictureReading | null;
  /** Tests: a scanned page's reading in place of the drawer and Pompom Read. */
  readScanned?: typeof readScannedPage;
  /**
   * Only private pictures (the Mac on battery): they hold cloud questions until read, the rest wait
   * for the mains (docs/capture-step5-plan.md, part B item 2). PDFs are read as before.
   */
  privatePicturesOnly?: boolean | (() => boolean);
}): Promise<PdfJobProgress | undefined> {
  const reader = o.reader ?? PDF_READER_VERSION;
  const canRead = !!o.pictures?.stageBytes;
  const version = textVersion(reader, canRead);
  await o.index.dropPdfTextNotFrom(o.store.epoch);
  const key = (p: { path: string; size: number; mtime: number }) => `${p.size}:${p.mtime}`;
  const taken = (p: { path: string; size: number; mtime: number }) =>
    !o.skip?.has(p.path) && o.refused?.get(p.path) !== key(p);
  // PDFs, and where Pompom Read reads here, pictures: newest first, private ones before the rest.
  // Pictures come private first then newest from the index, only as many as could be passed over
  // plus one, so a step costs one query however many wait.
  // A reader that is failing rests: nothing that only it can read is taken meanwhile, so the job
  // neither copies every picture nor starts a process for each (Claude review of step 5).
  const resting = o.pictures?.resting?.() === true;
  const waitsOnReader = (p: { hash: string | null }) => {
    const s = resting && p.hash ? o.store.get(p.hash) : undefined;
    return s !== undefined && !storedCurrent(s, reader, canRead);
  };
  const reads = canRead && o.pictures && !resting && o.index.picturesWanting;
  const pictures = reads
    ? (o.index.picturesWanting?.(
        PICTURE_TEXT_VERSION,
        o.store.epoch,
        (o.skip?.size ?? 0) + (o.refused?.size ?? 0) + 1,
      ) ?? [])
    : [];
  // Asked only when a public picture is waiting, the one case it decides: on Windows the answer
  // is a process of its own.
  const onlyPrivate =
    pictures.some((p) => taken(p) && p.privacy === "public") &&
    (typeof o.privatePicturesOnly === "function"
      ? o.privatePicturesOnly()
      : o.privatePicturesOnly === true);
  const wanting = [
    ...o.index
      .pdfsWanting(version, o.store.epoch)
      .filter((p) => taken(p) && !waitsOnReader(p))
      .map((p) => ({ ...p, picture: false })),
    ...pictures
      .filter((p) => taken(p) && (!onlyPrivate || p.privacy !== "public"))
      .map((p) => ({ ...p, picture: true })),
  ].sort((a, b) => b.mtime - a.mtime);
  if (wanting.length === 0) return undefined;
  const next = wanting.find((p) => p.privacy !== "public") ?? wanting[0];
  if (!next) return undefined;
  // Pictures' counts from the index, the PDFs' from their list.
  const counted =
    reads && o.index.picturesWantingCount
      ? o.index.picturesWantingCount(PICTURE_TEXT_VERSION, o.store.epoch)
      : undefined;
  const progress = () => progressOf(wanting, next, counted);
  if (next.picture && o.pictures) {
    await pictureStep(o, next, o.pictures);
    return progress();
  }
  // Already hashed and the store's reading all there is to have (only the text's version moved,
  // as when Pompom Read arrives): copied in from the store, never snapshotted or read again.
  const stored = next.hash ? o.store.get(next.hash) : undefined;
  const done: PdfJobResult =
    next.hash && stored && storedCurrent(stored, reader, canRead)
      ? { done: "known", hash: next.hash, size: next.size, mtimeMs: next.mtime }
      : await readIntoStore(o.store, join(o.vaultRoot, next.path), {
          tmp: o.tmp,
          reader,
          ...(o.read ? { read: o.read } : {}),
          ...(o.signal ? { signal: o.signal } : {}),
          ...(o.pictures ? { pictures: o.pictures } : {}),
          ...(o.readScanned ? { readScanned: o.readScanned } : {}),
          ...(next.privacy !== "public" ? { privateSource: true } : {}),
        });
  if (stored && done.done === "known" && done.hash === stored.hash) o.store.seen([done.hash]);
  if (done.done === "known" || done.done === "stored") {
    // Only where the index's row is still the one snapshotted: else it is taken again.
    // Scanned pages left for later (a reader busy or gone for the moment): copied in under a
    // version just below, and passed over this round, so the job takes it again when it next
    // looks afresh (a change in the vault, a restart), never in a loop.
    const complete = !canRead || o.store.get(done.hash)?.complete !== false;
    if (
      !(await o.index.setPdfHash(next.path, done.size, done.mtimeMs, done.hash, next.seen)) ||
      !(await o.index.putPdfText(
        next.path,
        done.hash,
        complete ? version : textVersion(reader, canRead, false),
        o.store.epoch,
        o.store.pages(done.hash),
      )) ||
      !complete
    )
      o.skip?.add(next.path);
  } else if (done.done === "too-large" || done.done === "link" || done.done === "not-a-file") {
    o.refused?.set(next.path, key(next));
  } else o.skip?.add(next.path);
  return progress();
}

/**
 * What is left once `next` is taken: PDFs counted from their list, pictures from the index's
 * count (their list is cut short), less those passed over this round.
 */
function progressOf(
  wanting: { privacy: string; picture: boolean }[],
  next: { privacy: string; picture: boolean },
  pictures?: { left: number; privateLeft: number },
): PdfJobProgress {
  const pdfs = wanting.filter((p) => !p.picture);
  const listed = wanting.filter((p) => p.picture);
  const pics = pictures ?? {
    left: listed.length,
    privateLeft: listed.filter((p) => p.privacy !== "public").length,
  };
  const all = pdfs.length + pics.left;
  const allPrivate = pdfs.filter((p) => p.privacy !== "public").length + pics.privateLeft;
  const left = Math.max(0, all - 1);
  const privateLeft = Math.max(0, allPrivate - (next.privacy !== "public" ? 1 : 0));
  const picturesLeft = Math.max(0, pics.left - (next.picture ? 1 : 0));
  return { left, privateLeft, picturesLeft };
}

/**
 * One picture of the job: read into the store unless it has it, its hash recorded and its words
 * copied into the index as its one page, where its row is still the one snapshotted.
 */
async function pictureStep(
  o: Parameters<typeof pdfJobStep>[0],
  next: {
    path: string;
    size: number;
    mtime: number;
    hash: string | null;
    seen?: number | null;
    privacy: "public" | "private" | "unknown";
  },
  reading: PictureReading,
): Promise<void> {
  const key = `${next.size}:${next.mtime}`;
  const stored = next.hash ? o.store.picture(next.hash) : undefined;
  const done: PdfJobResult =
    next.hash && stored && stored.reader >= PICTURE_TEXT_VERSION
      ? { done: "known", hash: next.hash, size: next.size, mtimeMs: next.mtime }
      : await readPictureIntoStore(o.store, join(o.vaultRoot, next.path), {
          tmp: o.tmp,
          reading,
          ...(o.signal ? { signal: o.signal } : {}),
          ...(next.privacy !== "public" ? { privateSource: true } : {}),
        });
  if (done.done === "known" || done.done === "stored") {
    o.store.seen([done.hash]);
    const text = o.store.picture(done.hash)?.text ?? "";
    if (
      !(await o.index.setPdfHash(next.path, done.size, done.mtimeMs, done.hash, next.seen)) ||
      !(await o.index.putPdfText(
        next.path,
        done.hash,
        PICTURE_TEXT_VERSION,
        o.store.epoch,
        text ? [{ n: 1, text }] : [],
      ))
    )
      o.skip?.add(next.path);
  } else if (done.done === "too-large" || done.done === "link" || done.done === "not-a-file")
    o.refused?.set(next.path, key);
  else o.skip?.add(next.path);
}
