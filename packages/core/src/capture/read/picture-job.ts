// Reading the vault's pictures into the text store (docs/capture-step5-plan.md, part B item 2), as
// pdf-job.ts reads its PDFs: each picture taken as one snapshot (opened without following a link,
// copied into a private folder, its size and mtime the same before and after), so the hash and the
// words always come from the same bytes. If the store already has that hash at today's Pompom Read,
// nothing is read (a moved, renamed or copied picture); else the snapshot is staged for Pompom Read,
// whose sandbox reads nothing in the vault, read in the background (giving way to a capture's
// picture), and removed after, under the store's claim on that hash, so the server's job and a CLI
// run never read one picture twice.

import { createHash, randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePrivateDir } from "../../platform/private.ts";
import type { PdfJobResult } from "../pdf/pdf-job.ts";
import { snapshotFile } from "../pdf/pdf-job.ts";
import type { PdfClaim, PdfStore, PictureLine, PictureWhy } from "../pdf/pdf-store.ts";
import {
  type PictureOutcome,
  type PictureReading,
  pictureRawWords,
  pictureWords,
  READ_VERSION,
  readOnePicture,
  sizeOfPicture,
  startsAsPicture,
} from "./picture-capture.ts";

/**
 * Pictures larger than this are not read (Pompom Read's limit, part A): a kind Pompom does not
 * read, which holds nothing, as a picture on Linux does (decided 7 November
 * 2026: a 200 MB picture of text is not a thing people have).
 */
export const MOST_PICTURE_BYTES = 200 * 1024 * 1024;

/**
 * The version of a picture's words the index copies from the store: Pompom Read's, so a newer
 * Read copies (and reads) every picture again.
 */
export const PICTURE_TEXT_VERSION = READ_VERSION;

/** Reasons of the moment: nothing is stored, and the picture is taken again later. */
// A starved picture (`later`) is kept as `time`, as before: the vault's pictures have no bound on
// tries of their own, so a reader that never gets the processor must not read one again forever.
const LATER = new Set(["busy", "yielded", "cancelled", "no-reader"]);

/** What is kept of a reading: its words, whether they are all, why not, and where each line sits. */
export function storedReading(o: PictureOutcome): {
  text: string;
  complete: boolean;
  why: PictureWhy;
  lines: PictureLine[];
  check?: string;
} {
  const lines: PictureLine[] = [
    ...o.lines.map((l): PictureLine => [l.text, ...l.box]),
    ...o.codes.map((c): PictureLine => [c.text, ...c.box]),
  ];
  const text = pictureWords(o);
  const raw = pictureRawWords(o);
  const check = raw ? { check: raw } : {};
  if (o.full) return { text, complete: true, why: "", lines, ...check };
  switch (o.why) {
    // Kinds Pompom does not read: nothing is held for them.
    case "icon":
    case "not-a-picture":
      return { text: "", complete: true, why: o.why, lines: [] };
    case "partly":
      return {
        text,
        complete: false,
        why: o.laterFramesOnly ? "frames" : "partly",
        lines,
        ...check,
      };
    case "time":
    case "later":
    case "too-large":
      return { text: "", complete: false, why: o.why === "later" ? "time" : o.why, lines: [] };
    default:
      return { text: "", complete: false, why: "failed", lines: [] };
  }
}

/**
 * Read one picture of the vault into the store, unless the store has it already at today's Pompom
 * Read. Never throws for what is in the picture; a stop, or a reader busy or giving way, keeps
 * nothing, and the picture is taken again later: never counted as a failure.
 */
export async function readPictureIntoStore(
  store: PdfStore,
  path: string,
  o: { tmp: string; reading: PictureReading; signal?: AbortSignal; privateSource?: boolean },
): Promise<PdfJobResult> {
  const ending = /\.([a-z0-9]{1,5})$/i.exec(path)?.[1]?.toLowerCase() ?? "img";
  const snap = await snapshotFile(path, o.tmp, { most: MOST_PICTURE_BYTES, ending });
  if (snap === "too-large") return { done: "too-large" };
  if (typeof snap === "string") return { done: snap };
  let claim: PdfClaim | undefined;
  try {
    const known = store.picture(snap.hash);
    if (known && known.reader >= READ_VERSION) {
      store.seen([snap.hash]);
      return { done: "known", hash: snap.hash, size: snap.size, mtimeMs: snap.mtimeMs };
    }
    claim = store.claim(snap.hash);
    if (!claim) return { done: "elsewhere", hash: snap.hash };
    const outcome: PictureOutcome = startsAsPicture(snap.file)
      ? await readOnePicture(snap.file, {
          reading: o.reading,
          size: sizeOfPicture,
          background: true,
          ...(o.privateSource ? { privateSource: true } : {}),
          ...(o.signal ? { signal: o.signal } : {}),
        })
      : { full: false, why: "not-a-picture", lines: [], codes: [] };
    if (o.signal?.aborted || (outcome.why && LATER.has(outcome.why)) || !store.renew(claim))
      return { done: "lost", hash: snap.hash };
    store.putPicture(snap.hash, {
      reader: READ_VERSION,
      bytes: snap.size,
      ...storedReading(outcome),
    });
    return { done: "stored", hash: snap.hash, size: snap.size, mtimeMs: snap.mtimeMs };
  } finally {
    if (claim) store.release(claim);
    rmSync(snap.file, { force: true });
  }
}

/**
 * Read a private picture's version kept outside the vault's own files (history, the trash, recent
 * undo; capture step 5, merge 2b) into the store from its own bytes, as readVersionIntoStore does
 * for a PDF's: written to a private file of the job's own and read as a picture of the vault is.
 */
export async function readPictureVersionIntoStore(
  store: PdfStore,
  v: { hash: string; bytes: () => Promise<Buffer | null>; picture?: { ending: string } },
  o: { tmp: string; reading: PictureReading; signal?: AbortSignal },
): Promise<PdfJobResult> {
  const known = /^[0-9a-f]{64}$/.test(v.hash) ? store.picture(v.hash) : undefined;
  if (known && known.reader >= READ_VERSION) return { done: "elsewhere", hash: v.hash };
  let bytes: Buffer | null;
  try {
    bytes = await v.bytes();
  } catch {
    bytes = null;
  }
  if (bytes === null) return { done: "gone" };
  // Bytes read later than they were hashed (a file in the trash changed since): nothing is kept
  // under a hash they are not, and the check, hashing it again, lists what it holds now (Codex
  // recheck of merge 2b).
  if (createHash("sha256").update(bytes).digest("hex") !== v.hash)
    return { done: "lost", hash: v.hash };
  // Too large for Pompom Read: kept as a kind it does not read, which holds nothing, so a version
  // of it never holds the check for as long as it is kept (Claude and Codex reviews of merge 2b).
  if (bytes.length > MOST_PICTURE_BYTES) {
    store.putPicture(v.hash, {
      reader: READ_VERSION,
      bytes: bytes.length,
      text: "",
      complete: true,
      why: "too-large",
    });
    return { done: "too-large" };
  }
  const ending = /^[a-z0-9]{1,5}$/i.test(v.picture?.ending ?? "")
    ? (v.picture?.ending as string)
    : "img";
  makePrivateDir(o.tmp);
  const file = join(o.tmp, `version-${process.pid}-${randomBytes(6).toString("hex")}.${ending}`);
  try {
    writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
    // A version in history or the trash is kept only for a private picture.
    return await readPictureIntoStore(store, file, { ...o, privateSource: true });
  } finally {
    rmSync(file, { force: true });
  }
}
