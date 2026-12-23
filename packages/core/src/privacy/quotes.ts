// Step 13C: a question that quotes a private note is not sent to a cloud model. A heuristic, as
// decided on 8 October 2026: it catches a copied passage of eight or more tokens, not a
// paraphrase, a short quotation or a passage with words changed.
//
// Text is normalised (NFKC, full case folding) and split into tokens while word boundaries are
// still there: a Latin word, a run of digits, and each Chinese, Japanese or Korean character are one
// token each; spaces and punctuation are dropped. Every run of eight tokens in text a cloud model
// may not receive is kept as a keyed hash, so the table holds no text and cannot be searched for
// guessed phrases without the key, which lives in the Keychain. Each hash is one small row
// (`prints`), and each source keeps the list of its own (`print_sources`), by which they are taken
// away again; many sources at once (a first build) put theirs in together, in order of the hashes,
// so building costs what the notes hold and not a page for every hash. A note counts twice: as written,
// and as Pompom shows it (its title, aliases, paragraphs and property values), so a link or an
// entity in the source cannot hide a sentence that reads plainly on screen.
//
// The corpus: notes and text attachments that are private or unknown now, everything in the trash
// that was private, every version recent undo keeps that is private then or now, and every past
// version in history that is private now. Until an update has covered all of it, and nothing has
// changed since that update began, the check answers "unavailable" and sends that need it are held.
//
// Files opened from outside the vault join the corpus (Any Markdown file, decision 6), as sources
// named `opened:<grant id>:<name>`, and a text copying only them answers "opened", so the page can
// say the passage is from a file outside the vault. A text that copies a private passage too
// answers "quotes": the gentler words never confirm a passage is not private (Stream C).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { readFile as readBytes } from "node:fs/promises";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { fromHtml } from "hast-util-from-html";
import { toText } from "hast-util-to-text";
import { PDF_READER_VERSION } from "../capture/pdf/pdf-capture.ts";
import { MOST_PDF_BYTES, storedReadEnough } from "../capture/pdf/pdf-job.ts";
import type { PdfStore, StoredPicture } from "../capture/pdf/pdf-store.ts";
import { READ_VERSION } from "../capture/read/picture-capture.ts";
import { MOST_PICTURE_BYTES } from "../capture/read/picture-job.ts";
import { pictureReaderUnwell, readsPicturesHere } from "../capture/read/picture-reader.ts";
import { type Deletion, parseManifest } from "../files/trash.ts";
import type { ObjectReader } from "../history/git.ts";
import type { VaultHistory } from "../history/history.ts";
import { type NowLookup, RecordsUnsettled } from "../history/privacy-records.ts";
import { parseNote } from "../markdown/parse.ts";
import { isGrantId } from "../opened/grants.ts";
import { isMarkdownName } from "../opened/places.ts";
import { OPENED_PREFIX, type OpenedCover } from "../opened/quote-sources.ts";
import { privateDatabase } from "../platform/private.ts";
import type { SecretStore } from "../platform/types.ts";
import { fileType, type SearchIndex } from "../search/store.ts";
import { backlinkRowForms } from "../tables/backlink-row.ts";
import { tableRecords } from "../tables/records.ts";
import { toVaultPath } from "../vault/paths.ts";
import type { Vault } from "../vault/vault.ts";
import type { Records } from "../write/records.ts";
import { TRASH } from "../write/writer.ts";
import { classifyNote, inPrivateFolder, type Privacy, readPolicy, stricter } from "./classify.ts";
import { tokens } from "./words.ts";

/** How many tokens a copied passage must share. */
export const WINDOW = 8;
/**
 * The tokeniser's version: a change means every fingerprint is made again. 8: every Markdown
 * ending read as shown, so an opened .markdown file kept before is read again (Codex review 3).
 * 9: a table's rows also read as the records Pompom shows ("Name: X; Renewal date: Y"), so a
 * question copying a private row in that form is caught (docs/ask-tables-plan.md, "Private").
 * 10: and as Backlinks shows each row under each link, every cell holding only it left out
 * together (Codex review).
 */
export const NORMALISATION = "10";

/** The tokens of a text, as the check compares them (`words.ts`). */
export { tokens };

/** Every run of `WINDOW` tokens, each as one string. */
export function windows(text: string): string[] {
  const t = tokens(text);
  const out: string[] = [];
  for (let i = 0; i + WINDOW <= t.length; i++) out.push(t.slice(i, i + WINDOW).join("\u0001"));
  return out;
}

/** Attachments read as text. PDFs' text comes from the PDF text store; pictures have none yet. */
const TEXT_FILE = /\.(txt|text|csv|tsv|json|ya?ml|xml|html?|org|rst|tex|log|ini|toml|srt|vtt)$/i;
const isNote = (p: string) => /\.md$/i.test(p);

/** The texts of a file as stored and as shown: a note also as Pompom reads it. */
/**
 * Text as a page shows HTML: parsed as a browser does, entities read, inline tags joining their
 * words and blocks between lines (Codex: a pattern split "al<b>pha</b>" and missed "&eacute;").
 */
function htmlText(text: string): string {
  try {
    return toText(fromHtml(text, { fragment: true }));
  } catch {
    return "";
  }
}

function textsOf(path: string, text: string): string[] {
  // A file's name is shown too: the last part of its path, without its ending.
  const name = (path.split("/").pop() ?? "").replace(/\.[^.]*$/, "");
  // HTML's visible words too (Codex): "<b>bravo</b> charlie" reads "bravo charlie" on screen, so
  // the tags are taken out and entities read, and a copied passage of it is still caught.
  const visible = /<[a-z!/]/i.test(text) ? htmlText(text) : undefined;
  // Every Markdown ending, not only a note's .md: an opened README.markdown is shown rendered too
  // (Codex review 2).
  if (!isMarkdownName(path)) return visible ? [text, name, visible] : [text, name];
  const out = visible ? [text, name, visible] : [text, name];
  try {
    const n = parseNote(path, text);
    out.push(
      [n.title, ...n.aliases].join("\n"),
      n.headings.map((h) => h.text).join("\n"),
      n.paragraphs.map((p) => p.text).join("\n"),
      n.propertyText,
    );
    // Each table's rows as records, as Ask's citations and backlinks show them: a window across a
    // column's name and its value exists only in that form. Backlinks leave out the cell holding
    // only the link to the note looked at, so each row is also read without each one of its cells
    // in turn (Claude review: with that cell in the middle, no window of what Backlinks shows was
    // fingerprinted).
    // Backlinks' own forms too: every cell holding only one link left out together, as Backlinks
    // shows the row under that link (Codex review: two cells naming the same note).
    if (text.includes("|")) {
      const plain = text.normalize("NFC").replace(/\r\n?/g, "\n");
      // The parse's offsets are the stored text's: used only when normalising changed nothing.
      const tree = plain === text ? n.tree : undefined;
      out.push(backlinkRowForms(plain, tree).join("\n"));
      out.push(
        tableRecords(plain, tree)
          .flatMap((t) =>
            t.rows.flatMap((r) => {
              const pairs = r.cells
                .filter((c) => c.value.trim() !== "")
                .map((c) => `${c.header}: ${c.value.trim()}`);
              const without =
                pairs.length > 2
                  ? pairs.map((_, i) => pairs.filter((_, j) => j !== i).join("; "))
                  : [];
              return [pairs.join("; "), ...without];
            }),
          )
          .join("\n"),
      );
    }
  } catch {
    // The text as stored still counts.
  }
  return out;
}

export type QuoteVerdict = "ok" | "quotes" | "opened" | "unavailable";

const isPdf = (p: string) => /\.pdf$/i.test(p);
/** Kept in place of a hash for a picture's version too large for Pompom Read (merge 2b). */
const TOO_LARGE = "too-large";
/** A picture Pompom Read may have read (docs/capture-step5-plan.md, part B item 4). */
const isPicture = (p: string) => /\.(png|jpe?g|gif|webp|heic|heif|avif|tiff?|bmp)$/i.test(p);

/** A PDF's privacy now at a path: as an attachment while the index knows a file there, else unknown. */
function pdfPrivacyNow(index: SearchIndex, path: string): Privacy {
  if (inPrivateFolder(path)) return "private";
  if (!index.db.prepare("select 1 from files where path = ?").get(path)) return "unknown";
  return index.attachmentPrivacy(path);
}

/**
 * Whether the picture at a path is private now: in the Private folder, or a file the index knows
 * that is not known to be public. A path with no file now is a past version only, not private now.
 */
function attachmentPrivateNow(index: SearchIndex, path: string): boolean {
  if (!index.db.prepare("select 1 from files where path = ?").get(path)) return false;
  return inPrivateFolder(path) || index.attachmentPrivacy(path) !== "public";
}

/**
 * The parts of a private PDF left unread that do not hold cloud questions
 * (docs/capture-step4-1b-plan.md, section 5's table): a scanned page is a picture of text, as a
 * private picture is; embedded files and XFA forms are kinds Pompom does not read at all. Every
 * other reason holds, and so does any reason added later, until the table says otherwise.
 */
const PDF_NOT_HOLDING = new Set(["scanned", "embedded", "xfa"]);

/** Said while a private PDF has no text at today's reader yet: fixed words, never a path. */
export const PDF_STILL_READING = "Private PDFs are still being read";
/** Said while a private picture has no words read by today's Pompom Read yet (capture step 5). */
/** A stored picture's words for the check: as shown, then its lines as recognised, if any. */
const wordsToCheck = (text: string, check: string) => (check ? `${text}\n${check}` : text);

export const PICTURES_STILL_READING = "Private pictures are still being read";
/** Said while a private PDF could not be read in part or whole (the capture plan's D21). */
export const PDF_NOT_READ = "a private PDF could not be read";
/** Said while a private PDF's version in history, the trash or recent undo is not read yet. */
export const PDF_HISTORY_READING = "Private PDFs' history is still being read";
/**
 * Said while a private picture in history, the trash or recent undo has no words read by today's
 * Pompom Read yet (capture step 5, merge 2b).
 */
export const PICTURES_HISTORY_READING = "Private pictures' history is still being read";

/** A PDF's version kept outside the vault's own files, wanting the job to read it. */
/**
 * A private PDF that could not be read and holds the check (D21), for Ask's line and its buttons.
 * Its hash is null where none is known (a version too large to read): such a PDF cannot be left
 * out, only read again or removed (1b plan, choice 24).
 */
export interface PdfHeld {
  path: string;
  hash: string | null;
  /** Where it is: the vault, or a version in history, the trash or recent undo. */
  where: "vault" | "version";
}

export interface PdfVersionWanted {
  hash: string;
  /** Its bytes, from where they are kept (a git object, the trash's file, undo's saved copy). */
  bytes: () => Promise<Buffer | null>;
  /** A picture's version (merge 2b), read by Pompom Read; its name's ending, for the staged copy. */
  picture?: { ending: string };
}

/** How long a listing of opened files is used again before it is made afresh with no change seen. */
export const OPENED_RESCAN_MS = 5 * 60_000;

/** What the fingerprints need from the Keychain. */
export type KeyStore = Pick<SecretStore, "get" | "set">;

/** Where each open set of fingerprints is found, by the vault's folder. */
const OPEN = new Map<string, QuoteFingerprints>();

/** Why the check is held that waiting a few seconds would not change (docs/ask-check-plan.md, part 3). */
const LASTING = new Set<string>([
  PDF_NOT_READ,
  PDF_STILL_READING,
  PICTURES_STILL_READING,
  PDF_HISTORY_READING,
  PICTURES_HISTORY_READING,
  "history is unavailable",
  "the key changed",
  // A private note that could not be read or looked at: waiting does not change it (Codex review).
  "a file could not be read",
  "a file could not be looked at",
]);

/** Text long enough to ask the check, for a follow-up whose new words alone are too short. */
export const FOLLOW_PROBE = "one two three four five six seven eight";

const STARTING = new Set<string>();

/** The server is opening this vault's check: a question then waits instead of being told no. */
export function quoteCheckStarting(vaultRoot: string, starting: boolean): void {
  if (starting) STARTING.add(vaultRoot);
  else STARTING.delete(vaultRoot);
}

/**
 * Waits while the check is only catching up, so a question goes as soon as it can. Returns at
 * once when it is answered, when there is no check to wait for, or when something lasting holds
 * it; the caller then sends as usual, and the boundary decides. Wakes at once on `signal`.
 */
export async function waitForQuoteCheck(
  vaultRoot: string,
  text: string,
  o: { until: number; signal?: AbortSignal | undefined },
): Promise<void> {
  while (Date.now() < o.until && !o.signal?.aborted) {
    if (checkQuote(vaultRoot, text) !== "unavailable") return;
    const fp = OPEN.get(vaultRoot);
    if (fp ? fp.lastingHold : !STARTING.has(vaultRoot)) return;
    await new Promise<void>((done) => {
      const end = () => {
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", end);
        done();
      };
      const timer = setTimeout(end, Math.min(200, Math.max(1, o.until - Date.now())));
      o.signal?.addEventListener("abort", end, { once: true });
    });
  }
}

/**
 * "Send anyway" (docs/ask-check-plan.md, part 4): a question the check matched may still go once the
 * user confirms it on Pompom's own screen. The confirmation is a token bound by a keyed hash to the
 * exact words and to what they matched. The key is made when this process starts and ends with it,
 * so a token holds no words and outlives neither the server nor its ten minutes.
 */
const SEND_ANYWAY_KEY = randomBytes(32);
export const SEND_ANYWAY_MS = 10 * 60 * 1000;
export type CopiedFrom = "quotes" | "opened";

const sendAnywayMac = (text: string, matched: CopiedFrom, expires: number) =>
  createHmac("sha256", SEND_ANYWAY_KEY)
    .update(`pompom send anyway v1\0${matched}\0${expires}\0${text}`, "utf8")
    .digest();

/** A token for these words and this kind of match, good for ten minutes. */
export function sendAnywayToken(text: string, matched: CopiedFrom, now = Date.now()): string {
  const expires = now + SEND_ANYWAY_MS;
  return `${expires}.${sendAnywayMac(text, matched, expires).toString("base64url")}`;
}

/** Whether a token confirms exactly these words, for this kind of match, and has not expired. */
export function sendAnywayValid(
  token: unknown,
  text: string,
  matched: CopiedFrom,
  now = Date.now(),
): boolean {
  if (typeof token !== "string") return false;
  const m = /^(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return false;
  const expires = Number(m[1]);
  if (!Number.isSafeInteger(expires) || expires <= now || expires > now + SEND_ANYWAY_MS)
    return false;
  const given = Buffer.from(m[2] as string, "base64url");
  const want = sendAnywayMac(text, matched, expires);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** The check the boundary asks: "unavailable" when no fingerprints are open and ready. */
export function checkQuote(vaultRoot: string, text: string): QuoteVerdict {
  // Fewer words than a match needs cannot copy anything, whether the check is ready or not.
  if (windows(text).length === 0) return "ok";
  return OPEN.get(vaultRoot)?.check(text) ?? "unavailable";
}

/**
 * What holds the check on private PDFs, for Ask's line (D21) on Pompom's own screens: the PDFs
 * that could not be read, and how many of the vault's private PDFs are read. Undefined when no
 * fingerprints are open (the terminal with no server running). Paths of private PDFs: only for
 * askers who may see them (`pdf held` checks).
 */
export function quotePdfHold(
  vaultRoot: string,
):
  | { held: PdfHeld[]; ready: boolean; read: number; of: number; reading: boolean; unwell: boolean }
  | undefined {
  const fp = OPEN.get(vaultRoot);
  if (!fp) return undefined;
  fp.refreshIfStale();
  const why = fp.notReadyBecause;
  return {
    held: why.includes(PDF_NOT_READ) ? fp.pdfsHeld() : [],
    ready: fp.readyNow,
    ...fp.pdfsRead(),
    reading:
      why.includes(PDF_STILL_READING) ||
      why.includes(PICTURES_STILL_READING) ||
      why.includes(PDF_HISTORY_READING),
    unwell: fp.canReadPictures() && fp.readerUnwell(),
  };
}

/**
 * A long piece of work's pauses: awaited between items, it lets the server's other work run once
 * the piece has held the event loop for `sliceMs` (a test sets 0 to pause at every item), so an
 * update over a vault of 100,000 notes never stops the server answering (it held it 1 to 2
 * seconds, 2 November 2026).
 */
export const quotePace = {
  sliceMs: 8,
  /**
   * From so many sources to fingerprint in one update (a first build, a new key), their rows go in
   * together and in order (`PrintBatch`) rather than a source at a time. Tests set it.
   */
  bulkFrom: 32,
  /** Rows a batch holds in memory before it is written: about 28 bytes each. */
  batchRows: 400_000,
};
/** Versions written in one transaction at most. */
const VERSION_SLICE = 500;
/** Fingerprints written in one transaction at most, when many go in together. */
const PRINT_SLICE = 1000;
/** A fingerprint's length: the keyed hash, cut. */
const PRINT = 16;

/**
 * The fingerprint tables' layout; a change means they are made again, as the cache may be. 2 (10
 * November 2026): each fingerprint is one small row under its hash, and each source keeps the list
 * of its own, so a first build can put them in in order. Kept under the hash and under the source
 * as two indexes, every fingerprint was written at a random place, a page a row: a first build
 * of 100,000 notes wrote some ten gigabytes, and each source took longer as the table grew.
 */
const LAYOUT = "2";
const PRINT_TABLES = `
  create table if not exists print_sources(id integer primary key, src text not null unique, o integer not null, sig text, hs blob not null);
  create table if not exists prints(h blob not null, o integer not null, s integer not null, primary key (h, o, s)) without rowid;`;

/**
 * Fingerprints of many sources, held until they can go into the table together and in order of
 * their hashes: sorted, a few thousand rows touch a few pages, where a source's own rows alone
 * touch a page each. Rows are filed as they arrive under the first twelve bits of the hash, so no
 * step is ever longer than sorting and writing one small slice.
 */
class PrintBatch {
  #all = Buffer.allocUnsafe(1024 * PRINT);
  #source = new Int32Array(1024);
  rows = 0;
  readonly buckets: number[][] = Array.from({ length: 4096 }, () => []);
  /** The sources whose rows are held, with the signature each gets once they are all in. */
  readonly sources: { id: number; sig: string }[] = [];

  add(id: number, sig: string, hs: Buffer): void {
    // Whole rows only: a list damaged on disk never files half a hash.
    const n = Math.floor(hs.length / PRINT);
    if (this.rows + n > this.#source.length) {
      const room = Math.max(this.#source.length * 2, this.rows + n);
      const all = Buffer.allocUnsafe(room * PRINT);
      this.#all.copy(all, 0, 0, this.rows * PRINT);
      this.#all = all;
      const source = new Int32Array(room);
      source.set(this.#source.subarray(0, this.rows));
      this.#source = source;
    }
    hs.copy(this.#all, this.rows * PRINT, 0, n * PRINT);
    for (let i = 0; i < n; i++) {
      const row = this.rows + i;
      const at = row * PRINT;
      this.#source[row] = id;
      (
        this.buckets[
          ((this.#all[at] as number) << 4) | ((this.#all[at + 1] as number) >> 4)
        ] as number[]
      ).push(row);
    }
    this.rows += n;
    this.sources.push({ id, sig });
  }

  hash(row: number): Buffer {
    return this.#all.subarray(row * PRINT, row * PRINT + PRINT);
  }

  sourceOf(row: number): number {
    return this.#source[row] as number;
  }

  /** One bucket's rows in order of their hashes. */
  sorted(bucket: number[]): number[] {
    const all = this.#all;
    return bucket.sort((a, b) =>
      all.compare(all, b * PRINT, b * PRINT + PRINT, a * PRINT, a * PRINT + PRINT),
    );
  }

  clear(): void {
    this.rows = 0;
    this.sources.length = 0;
    for (const b of this.buckets) b.length = 0;
  }
}
/**
 * An update asked to end by stop(): thrown at its next pause. Every pause is a point the update must
 * already survive the process being killed at (each source is signed only after its rows are in,
 * each commit marked done with its last slice), so ending there leaves what a crash would: the
 * check not ready, sends held, and the next update reads again what was cut short.
 */
export class UpdateStopped extends Error {
  constructor() {
    super("the check for private passages was stopped");
    this.name = "UpdateStopped";
  }
}

function pauses(stopped: () => boolean = () => false): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (stopped()) return Promise.reject(new UpdateStopped());
    if (performance.now() - since < quotePace.sliceMs) return undefined;
    return new Promise<void>((r) =>
      setImmediate(() => {
        since = performance.now();
        r();
      }),
    );
  };
}

/** Where a past version or a note is now: from the index. */
function nowFrom(index: SearchIndex): NowLookup {
  const byId = index.db.prepare("select path from notes where note_id = ?");
  return {
    privacyAt: (path) => index.privacyOf(path),
    pathOfId: (id) => {
      const rows = byId.all(id) as { path: string }[];
      return rows.length === 1 ? rows[0]?.path : undefined;
    },
  };
}

interface Wanted {
  sig: string;
  path: string;
  read: () => Promise<string | null> | string | null;
}

/** Whether a read failed because the file is gone (nothing to cover), not unreadable. */
const gone = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** What an update reads. */
interface UpdateOptions {
  vault: Vault;
  index: SearchIndex;
  records?: Records;
  /** History, or "unavailable" when it exists but cannot be read now: then nothing is ready. */
  history?: VaultHistory | "unavailable" | undefined;
  /** Files opened from outside the vault: their grants' revision now, and the listing. */
  opened?: { revision: () => number; cover: () => OpenedCover };
}

export class QuoteFingerprints {
  readonly #db: Database.Database;
  readonly #key: Buffer;
  readonly #keyId: string;
  readonly #root: string;
  #ready = false;
  /** Updates asked for and not finished. */
  #updatesUnderWay = 0;
  /** The server has queued an update it has not begun: it waits for the index to be idle. */
  #updateAsked = false;
  /** The generation the last update to end was asked under: its reasons hold only for that. */
  #finishedAt = -1;
  /** Why the last update did not end ready: fixed words, never a path or text. */
  #why: string[] = ["not updated yet"];
  /** Goes up with every change seen and every update begun: an update ready for an older one is not. */
  #generation = 0;
  /** stop() was called: the update under way ends at its next pause, and none begins. */
  #stopping = false;
  /** The grants' revision now, once an update has covered opened files; their revision it covered. */
  #openedNow: (() => number) | undefined;
  #openedCovered = -1;
  /** The last listing of opened files, used again until a change is seen or it grows old. */
  #openedLast: { cover: OpenedCover; at: number } | undefined;
  #openedDirty = true;
  /**
   * Called when a check is held while private PDFs (or their versions) are still being read: the
   * server hurries the PDF job (docs/capture-step4-1b-plan.md, section 5).
   */
  onPdfWait: (() => void) | undefined;
  /** Called when a check finds the grants changed since the last update: the server updates. */
  onStale: (() => void) | undefined;
  /**
   * Whether Pompom reads pictures on this computer, so a private PDF's scanned pages are still to
   * be read rather than unread for good (capture step 5); tests set it.
   */
  canReadPictures: () => boolean = readsPicturesHere;
  /**
   * Whether the reader cannot read just now. Nothing is released for it: what it cannot read is
   * listed among what holds the check, so Ask can say so and offer its way past (step 5).
   */
  readerUnwell: () => boolean = pictureReaderUnwell;
  #canRead(): boolean {
    return this.canReadPictures();
  }
  /** PDFs' versions the last update found not yet read, by hash, for the job (pdfVersionsWanted). */
  #pdfPending = new Map<string, PdfVersionWanted>();
  /** Private pictures' hashes, by path, at the size and time they were hashed. */
  #pictureHashes = new Map<string, { size: number; mtime: number; hash: string }>();
  /** Private PDFs that could not be read, as the last update found them (D21's line in Ask). */
  #pdfHeld: PdfHeld[] = [];
  /** The vault's private PDFs, and how many of them are read at today's reader ("3 of 5"). */
  #pdfCount = { read: 0, of: 0 };
  /** A trash file's hash, by its place, size and time: hashed once. */
  /** A PDF version's hash, kept in the fingerprint database by where it came from. */
  #knownPdfHash(c: string, path: string): unknown {
    return this.#db.prepare("select hash from pdf_hashes where c = ? and path = ?").get(c, path);
  }
  #keepPdfHash(c: string, path: string, hash: string): void {
    this.#db.prepare("insert or replace into pdf_hashes values (?, ?, ?)").run(c, path, hash);
  }
  /** The PDF text store's epoch and revision now, and as the last update covered them. */
  #pdfStoreNow: (() => string) | undefined;
  #pdfStoreCovered = "";

  private constructor(db: Database.Database, key: Buffer, keyId: string, root: string) {
    this.#db = db;
    this.#key = key;
    this.#keyId = keyId;
    this.#root = root;
  }

  /**
   * Open the fingerprints for a vault, making its key on first use. If another process made another
   * key, the table is made again under it, and a check with the old key answers "unavailable".
   */
  static async open(o: {
    vault: Vault;
    vaultId: string;
    cacheDir: string;
    keychain: KeyStore;
  }): Promise<QuoteFingerprints> {
    const account = `quote-key.${o.vaultId}`;
    let hex = await o.keychain.get(account);
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
      await o.keychain.set(account, randomBytes(32).toString("hex"));
      hex = await o.keychain.get(account);
      if (!hex || !/^[0-9a-f]{64}$/.test(hex))
        throw new Error("The quotation key could not be kept.");
    }
    const key = Buffer.from(hex, "hex");
    const keyId = createHash("sha256").update(key).digest("hex").slice(0, 16);
    const db = new Database(privateDatabase(join(o.cacheDir, "quotes.db")));
    db.pragma("journal_mode = WAL");
    db.exec(`
      create table if not exists meta(k text primary key, v text not null) without rowid;
      create table if not exists versions(c text not null, path text not null, then_p text not null, nid text, cur text, p text not null, primary key (c, path)) without rowid;
      create table if not exists commits(c text primary key) without rowid;
      create table if not exists pdf_commits(c text primary key) without rowid;
      create table if not exists picture_commits(c text primary key) without rowid;
      create table if not exists pdf_hashes(c text not null, path text not null, hash text not null, primary key (c, path)) without rowid;
    `);
    db.transaction(() => {
      const meta = (k: string) =>
        (db.prepare("select v from meta where k = ?").get(k) as { v: string } | undefined)?.v;
      // The first layout's tables, wherever they are found (an older Pompom run since makes them
      // again): nothing reads them now.
      db.exec("drop table if exists windows; drop table if exists sources;");
      // Another layout of the fingerprints' own tables: they are made again, empty, and the next
      // update fingerprints everything. What history's versions were judged to be stays.
      if (meta("layout") !== LAYOUT) {
        db.exec("drop table if exists prints; drop table if exists print_sources;");
        db.prepare("insert or replace into meta values ('layout', ?)").run(LAYOUT);
      }
      db.exec(PRINT_TABLES);
      // Another key, or another way of reading text: everything is made again.
      if (meta("key") !== keyId || meta("normalisation") !== NORMALISATION) {
        // Versions are kept with the facts that judge them (tokeniser version 4): made again.
        db.exec(
          "delete from prints; delete from print_sources; drop table if exists versions; delete from commits; delete from pdf_commits; delete from picture_commits; delete from pdf_hashes; delete from meta;",
        );
        db.exec(
          "create table versions(c text not null, path text not null, then_p text not null, nid text, cur text, p text not null, primary key (c, path)) without rowid;",
        );
        db.prepare("insert into meta values ('key', ?)").run(keyId);
        db.prepare("insert into meta values ('normalisation', ?)").run(NORMALISATION);
        db.prepare("insert into meta values ('layout', ?)").run(LAYOUT);
      }
    })();
    const fp = new QuoteFingerprints(db, key, keyId, o.vault.root);
    OPEN.set(o.vault.root, fp);
    return fp;
  }

  /**
   * Asks the update under way to end at its next pause, and any queued after it not to begin, so a
   * server stopping never waits for a whole update (after a burst of thousands of changed notes one
   * took over two minutes on the Linux runner, 18 November 2026). The check stays not ready. Then
   * `close()`, once the update's promise has settled.
   */
  stop(): void {
    this.#stopping = true;
    this.#ready = false;
  }

  close(): void {
    if (OPEN.get(this.#root) === this) OPEN.delete(this.#root);
    this.#db.close();
  }

  get ready(): boolean {
    return this.#ready;
  }

  /** Ready, with nothing written to the PDF store since: what a question asked now would find. */
  get readyNow(): boolean {
    return this.#ready && (!this.#pdfStoreNow || this.#pdfStoreNow() === this.#pdfStoreCovered);
  }

  /** Why the check is not ready, in fixed words; empty when it is. */
  get notReadyBecause(): string[] {
    return this.#ready ? [] : this.#why;
  }

  /**
   * Private PDFs' versions in history, the trash and recent undo that the store has no text for at
   * today's reader, as the last update found them: the job reads each from its own bytes, after the
   * vault's own PDFs (docs/capture-step4-1b-plan.md, section 5).
   */
  pdfVersionsWanted(): PdfVersionWanted[] {
    return [...this.#pdfPending.values()];
  }

  /** Private PDFs that could not be read and hold the check, as the last update found them. */
  pdfsHeld(): PdfHeld[] {
    return [...this.#pdfHeld];
  }

  /** The vault's private PDFs and how many are read, as the last update found them. */
  pdfsRead(): { read: number; of: number } {
    return { ...this.#pdfCount };
  }

  /** Something in the vault changed: nothing is ready until an update begun after it finishes. */
  invalidate(): void {
    this.#ready = false;
    this.#generation++;
  }

  /** An opened file changed (a save, the watcher): held until an update lists opened files again. */
  invalidateOpened(): void {
    this.#openedDirty = true;
    this.invalidate();
  }

  /**
   * A grant was closed: its windows go now, in one transaction, before the close is reported done,
   * so nothing is refused with the opened words for a file Pompom no longer reaches. Works with or
   * without the server running (the CLI's process opens the table itself). Never throws for a
   * missing table.
   */
  static forgetOpened(cacheDir: string, grantId: string): void {
    if (!isGrantId(grantId)) return;
    const file = join(cacheDir, "quotes.db");
    if (!existsSync(file)) return;
    const db = new Database(privateDatabase(file));
    try {
      db.pragma("busy_timeout = 5000");
      const like = `${OPENED_PREFIX}${grantId}:%`;
      db.transaction(() => {
        const drop = db.prepare("delete from prints where h = ? and o = ? and s = ?");
        for (const r of db
          .prepare("select id, o, hs from print_sources where src like ?")
          .all(like) as { id: number; o: number; hs: Buffer }[])
          for (let i = 0; i + PRINT <= r.hs.length; i += PRINT)
            drop.run(r.hs.subarray(i, i + PRINT), r.o, r.id);
        db.prepare("delete from print_sources where src like ?").run(like);
      })();
    } catch {
      // No table yet: nothing of the grant's is kept. (Tables of the first layout are dropped
      // whole when the fingerprints are next opened, before any check is answered.)
    } finally {
      db.close();
    }
  }

  #hash(window: string): Buffer {
    return createHmac("sha256", this.#key).update(window).digest().subarray(0, PRINT);
  }

  /** Take a source's fingerprints away, by the list it keeps of them, and then the source. */
  #dropSource(id: number): void {
    const was = this.#db.prepare("select o, hs from print_sources where id = ?").get(id) as
      | { o: number; hs: Buffer }
      | undefined;
    if (!was) return;
    const drop = this.#db.prepare("delete from prints where h = ? and o = ? and s = ?");
    for (let i = 0; i + PRINT <= was.hs.length; i += PRINT)
      drop.run(was.hs.subarray(i, i + PRINT), was.o, id);
    this.#db.prepare("delete from print_sources where id = ?").run(id);
  }

  /**
   * Keep a source with the list of its fingerprints, taking away the ones it had; its id. Every
   * row of `prints` belongs to a source whose list names it, so it can always be taken away again:
   * the list is kept before the rows go in, and `sig` only once they all are (null until then).
   * Called inside a transaction.
   */
  #putSource(src: string, sig: string | null, hs: Buffer): number {
    const had = this.#db.prepare("select id from print_sources where src = ?").get(src) as
      | { id: number }
      | undefined;
    if (had) this.#dropSource(had.id);
    return Number(
      this.#db
        .prepare("insert into print_sources(src, o, sig, hs) values (?, ?, ?, ?)")
        .run(src, src.startsWith(OPENED_PREFIX) ? 1 : 0, sig, hs).lastInsertRowid,
    );
  }

  /**
   * Put a batch's fingerprints in, or take them away, in order of their hashes, a slice at a time
   * with the server's other work between; then sign its sources, or take the sources away. None of
   * them is an opened file's, and each is unsigned in the table while this runs.
   */
  async #writeBatch(
    batch: PrintBatch,
    pause: () => Promise<void> | undefined,
    how: "put" | "drop",
  ): Promise<void> {
    const row = this.#db.prepare(
      how === "put"
        ? "insert or ignore into prints(h, o, s) values (?, 0, ?)"
        : "delete from prints where h = ? and o = 0 and s = ?",
    );
    let slice: number[] = [];
    const write = () => {
      const rows = slice;
      slice = [];
      this.#db
        .transaction(() => {
          for (const r of rows) row.run(batch.hash(r), batch.sourceOf(r));
        })
        .immediate();
    };
    for (const bucket of batch.buckets) {
      if (bucket.length === 0) continue;
      for (const r of batch.sorted(bucket)) slice.push(r);
      if (slice.length >= PRINT_SLICE) {
        write();
        await pause();
      }
    }
    if (slice.length > 0) write();
    const sign = this.#db.prepare("update print_sources set sig = ? where id = ?");
    const leave = this.#db.prepare("delete from print_sources where id = ?");
    for (let i = 0; i < batch.sources.length; i += VERSION_SLICE) {
      await pause();
      this.#db
        .transaction(() => {
          for (const s of batch.sources.slice(i, i + VERSION_SLICE))
            if (how === "put") sign.run(s.sig, s.id);
            else leave.run(s.id);
        })
        .immediate();
    }
    batch.clear();
  }

  /** Whether the table is still the one made under this instance's key. */
  #keyCurrent(): boolean {
    const key = this.#db.prepare("select v from meta where k = 'key'").get() as
      | { v: string }
      | undefined;
    return key?.v === this.#keyId;
  }

  /**
   * Ask for an update when the PDF store changed since the last one (a leave-out, a PDF read), so
   * what holds the check is told afresh without a question being checked.
   */
  refreshIfStale(): void {
    // While an update is on its way the store only looks stale (it is marked covered as the update
    // ends, and the update itself notices a change it missed): asking would queue a whole second
    // pass, which on a large vault means another minute of not being ready.
    if (this.#pdfStoreNow && this.#pdfStoreNow() !== this.#pdfStoreCovered) this.#askForUpdate();
  }

  /** Asks the server for an update, unless one is on its way already. */
  #askForUpdate(): void {
    if (this.#updatesUnderWay === 0 && !this.#updateAsked) this.onStale?.();
  }

  /** The server has queued an update, or that queued update has ended (ended well or not). */
  noteUpdateAsked(asked: boolean): void {
    this.#updateAsked = asked;
  }

  /**
   * Held for a lasting reason, by an update that finished after the last change seen. While one is
   * under way or asked for, the reasons kept are the last update's and say nothing about now.
   */
  get lastingHold(): boolean {
    return (
      !this.#ready &&
      this.#updatesUnderWay === 0 &&
      !this.#updateAsked &&
      this.#finishedAt === this.#generation &&
      this.#why.some((r) => LASTING.has(r))
    );
  }

  /** Whether a text copies eight or more tokens from the corpus. */
  check(text: string): QuoteVerdict {
    if (!this.#ready) {
      // A failed PDF holds it and the store has moved since (a leave-out from a terminal, whose
      // question is the only thing that looks): an update is asked for, or it would hold for ever.
      this.refreshIfStale();
      // A cloud question waits on private PDFs being read: the job reads through the user's writing.
      if (
        this.#why.includes(PDF_STILL_READING) ||
        this.#why.includes(PICTURES_STILL_READING) ||
        this.#why.includes(PDF_HISTORY_READING) ||
        this.#why.includes(PICTURES_HISTORY_READING)
      )
        this.onPdfWait?.();
      return "unavailable";
    }
    // Made again under another key since this opened: these hashes no longer match the table, and
    // waiting does not change that, so it is a lasting hold, said at once (Codex review).
    if (!this.#keyCurrent()) {
      this.#ready = false;
      this.#why = ["the key changed"];
      this.#finishedAt = this.#generation;
      return "unavailable";
    }
    // A grant made or closed since the last update: held, and an update asked for.
    if (this.#openedNow && this.#openedNow() !== this.#openedCovered) {
      this.#askForUpdate();
      return "unavailable";
    }
    // A listing of opened files grown old: held, and an update asked for, so a file another app
    // changed unseen is never answered for from an old listing (Codex review 2).
    if (this.#openedLast && Date.now() - this.#openedLast.at > OPENED_RESCAN_MS) {
      this.#askForUpdate();
      return "unavailable";
    }
    // The PDF text store written since the last update (a reading finished, another process's
    // job, a store deleted): held, and an update asked for.
    if (this.#pdfStoreNow && this.#pdfStoreNow() !== this.#pdfStoreCovered) {
      this.#askForUpdate();
      return "unavailable";
    }
    const isPrivate = this.#db.prepare("select 1 from prints where h = ? and o = 0 limit 1");
    const isOpened = this.#db.prepare("select 1 from prints where h = ? and o = 1 limit 1");
    let opened = false;
    // Every window is looked at for a private match before "opened" is answered.
    for (const w of windows(text)) {
      const h = this.#hash(w);
      if (isPrivate.get(h)) return "quotes";
      if (!opened && isOpened.get(h)) opened = true;
    }
    return opened ? "opened" : "ok";
  }

  /** The update running, if any: updates take turns, since each pauses for the server's other work. */
  #updating: Promise<void> = Promise.resolve();

  /**
   * Bring the fingerprints up to date. Ready only when everything was read, the index is complete
   * and current, history is covered to its tip, and nothing changed while it ran.
   */
  update(o: UpdateOptions): Promise<void> {
    // Not ready, and its generation taken, from the moment it is asked for, not when its turn
    // comes: a change seen in between still marks it stale (the update ahead of it is overtaken).
    this.#ready = false;
    const generation = ++this.#generation;
    this.#updatesUnderWay++;
    const run = this.#updating
      .then(() => this.#update(o, generation))
      .finally(() => {
        this.#updatesUnderWay--;
      });
    this.#updating = run.catch(() => undefined);
    return run;
  }

  async #update(o: UpdateOptions, generation: number): Promise<void> {
    this.#ready = false;
    if (this.#stopping) throw new UpdateStopped();
    // Made again under another key since this opened: this instance must not add to it, and the
    // hold is lasting, so Ask says so at once rather than waiting (docs/ask-check-plan.md, part 3).
    if (!this.#keyCurrent()) {
      this.#why = ["the key changed"];
      this.#finishedAt = generation;
      return;
    }
    const why = new Set<string>();
    const pause = pauses(() => this.#stopping);
    // The index as this update reads it: a change it takes in meanwhile leaves this update not
    // ready. A change after it is held by the server's invalidate(), called on every write and
    // watcher event before the index takes it in (docs/capture-step4-1b-plan.md, choice 25).
    const indexAt = o.index.changeCounter();
    if (!o.index.complete()) why.add("index not complete");
    const wanted = new Map<string, Wanted>();
    const held = new Map<string, PdfHeld>();
    const count = { read: 0, of: 0 };
    const readFile = (path: string): string | null => {
      try {
        return o.vault.readBytes(path).toString("utf8");
      } catch (error) {
        if (!gone(error)) why.add("a file could not be read");
        return null;
      }
    };

    // Notes and text attachments now that may not go: private, unknown, or not yet read again.
    const files = o.index.db
      .prepare(
        "select f.path, f.size, f.mtime, f.hash, n.private from files f left join notes n on n.path = f.path",
      )
      .all() as {
      path: string;
      size: number;
      mtime: number;
      hash: string | null;
      private: number | null;
    }[];
    // Private PDFs' text, from the store by the hash the index holds (section 5): the store's epoch
    // and revision as this update read them, so a check can tell a store written since.
    const pdfStore = o.index.pdfText();
    const storeAt = pdfStore ? { epoch: pdfStore.epoch, revision: pdfStore.revision() } : undefined;
    // Pictures' words the store holds: by the hash the index holds for the picture (the job's, as
    // for PDFs), or, for a kept capture the job has not taken yet, a private picture of one of the
    // stored sizes is hashed here. Where Pompom Read reads, a private picture with no words stored
    // holds the check until the job has read it (docs/capture-step5-plan.md, part B item 4).
    const readsPictures = this.#canRead();
    const unwell = readsPictures && this.readerUnwell();
    const pictureSizes = pdfStore?.pictureSizes() ?? new Set<number>();
    const pictureHashes = new Map<string, { size: number; mtime: number; hash: string }>();
    const seenPictures: string[] = [];
    const failed = new Set(
      (
        o.index.db.prepare("select path from failed union select path from held").all() as {
          path: string;
        }[]
      ).map((r) => r.path),
    );
    for (const f of files) {
      await pause();
      const hidden = isNote(f.path)
        ? f.private !== 0 || failed.has(f.path)
        : (TEXT_FILE.test(f.path) ||
            isPdf(f.path) ||
            // A picture by its name, or by its size matching a stored one whatever its name (a
            // picture kept as `.bin` when its name said nothing; Codex).
            (readsPictures && isPicture(f.path)) ||
            (pictureSizes.size > 0 && (isPicture(f.path) || pictureSizes.has(f.size)))) &&
          (inPrivateFolder(f.path) || o.index.attachmentPrivacy(f.path) !== "public");
      if (!hidden) continue;
      // The index may be behind the disk: what is read now is covered, and readiness waits. A file
      // that cannot be looked at (not gone, but unreachable) holds the check.
      let now: { size: number; mtimeMs: number };
      try {
        now = statSync(o.vault.resolve(f.path));
      } catch (error) {
        if (!gone(error)) why.add("a file could not be looked at");
        continue;
      }
      if (now.size !== f.size || now.mtimeMs !== f.mtime) why.add("the index is behind the disk");
      // A picture's words, by the hash of its bytes, whatever its name says (`scan.txt` or `.bin`
      // for a picture whose name said nothing; Codex). A file of a stored picture's size that is no
      // stored picture goes on as what its name says.
      let stored: StoredPicture | undefined;
      let hash = "";
      // A picture the job reads here: until its words are stored, it holds the check.
      // Exactly the pictures the job takes (its file type, an SVG never), so none holds for good.
      const toRead =
        readsPictures &&
        !isPdf(f.path) &&
        fileType(f.path) === "picture" &&
        !/\.svg$/i.test(f.path) &&
        now.size <= MOST_PICTURE_BYTES;
      // No text store at all (deleted with the cache, or not to be had now): a picture the job
      // reads holds the check until the job has made the store again and read it, never read as
      // text meanwhile (Codex review of merge 2a, finding 1).
      if (!pdfStore && toRead) {
        why.add(PICTURES_STILL_READING);
        count.of++;
        continue;
      }
      if (pdfStore && !isPdf(f.path) && (isPicture(f.path) || pictureSizes.has(now.size))) {
        const known = this.#pictureHashes.get(f.path);
        if (f.hash && f.size === now.size && f.mtime === now.mtimeMs) hash = f.hash;
        // An unwell reader: the picture is hashed, so Ask can name it and it can be left out.
        else if (!pictureSizes.has(now.size) && !(unwell && toRead)) {
          if (toRead) {
            // Left out while the reader could not read, it stays out: its hash was found then.
            const leftOut =
              known?.size === now.size &&
              known.mtime === now.mtimeMs &&
              pdfStore.isLeftOut(known.hash);
            if (!leftOut) why.add(PICTURES_STILL_READING);
            // Kept for the next update, or the hash found while unwell would be lost with this one.
            else if (known) pictureHashes.set(f.path, known);
            count.of++;
          }
          continue;
        } else if (known && known.size === now.size && known.mtime === now.mtimeMs)
          hash = known.hash;
        else {
          try {
            // Read and hashed a piece at a time, so a large picture never holds the event loop.
            hash = await hashInPieces(await readBytes(o.vault.resolve(f.path)));
          } catch (error) {
            if (!gone(error)) why.add("a file could not be read");
            continue;
          }
        }
        pictureHashes.set(f.path, { size: now.size, mtime: now.mtimeMs, hash });
        stored = pdfStore.picture(hash);
        if (toRead) {
          count.of++;
          if (stored && stored.reader >= READ_VERSION) count.read++;
          else if (unwell) {
            // Not to be read for now: held as one that could not be read, until read or left out.
            if (!pdfStore.isLeftOut(hash)) {
              why.add(PDF_NOT_READ);
              if (!held.has(hash)) held.set(hash, { path: f.path, hash, where: "vault" });
            }
            if (!stored) continue;
          } else {
            // Not read yet, or only by an older Pompom Read: its words, if any, still count
            // meanwhile (as an older Read's PDF pages do), and the check waits for the job.
            // One left out (while the reader could not read) stays out: it is read all the same.
            if (!pdfStore.isLeftOut(hash)) why.add(PICTURES_STILL_READING);
            if (!stored) continue;
          }
        }
        if (!stored && isPicture(f.path)) continue;
      }
      if (pdfStore && stored) {
        const words = wordsToCheck(stored.text, stored.check);
        seenPictures.push(hash);
        // Read only in part (an animated picture's later frames, text past 1 MB): it holds cloud
        // questions as an unread private PDF does (D21), until read again or left out.
        if (!stored.complete && !pdfStore.isLeftOut(hash)) {
          why.add(PDF_NOT_READ);
          if (!held.has(hash)) held.set(hash, { path: f.path, hash, where: "vault" });
        }
        wanted.set(`picture:${f.path}`, {
          sig: `${hash}:${stored.reader}:${stored.readAt}`,
          path: f.path,
          read: () => words,
        });
        continue;
      }
      if (isPdf(f.path)) {
        const pdf = this.#wantPdf(f.path, f.hash, f.size, pdfStore, why, held, count);
        if (pdf) wanted.set(`pdf:${f.path}`, pdf);
        // Changed since the index read it: its new bytes are not read yet.
        if (now.size !== f.size || now.mtimeMs !== f.mtime) why.add(PDF_STILL_READING);
        // Its bytes read as text are noise: only the store's text counts.
        continue;
      }
      wanted.set(`file:${f.path}`, {
        sig: `${now.size}:${now.mtimeMs}`,
        path: f.path,
        read: () => readFile(f.path),
      });
    }

    // Private PDFs' versions not yet read, found afresh by this update.
    const pending = new Map<string, PdfVersionWanted>();
    // Every PDF's hash the vault, history, the trash and recent undo still hold: marked seen in the
    // store once the update is complete, so only text nothing has held for 30 days is forgotten
    // (docs/capture-step4-1b-plan.md, section 2; Claude review of 1b, finding 5).
    const seenPdfs = new Set<string>(
      (
        o.index.db
          // Pictures' too, which the job hashes as it reads them (merge 2): their words are kept
          // while the vault holds them.
          .prepare("select hash from files where ftype in ('pdf', 'picture') and hash is not null")
          .all() as { hash: string }[]
      ).map((r) => r.hash),
    );
    for (const h of seenPictures) seenPdfs.add(h);
    this.#pictureHashes = pictureHashes;
    // The vault's PDFs that are public now, by the hash the index holds, asked once per update
    // when a version first needs them; each one a version would be skipped for is hashed again
    // from its bytes first, since a file changed with its size and time kept is not seen by the
    // index (Codex review, 6 November 2026).
    let publicPaths: Map<string, string[]> | undefined;
    const confirmed = new Map<string, Promise<boolean>>();
    const publicNow = (hash: string): Promise<boolean> => {
      if (!publicPaths) {
        publicPaths = new Map();
        for (const r of o.index.db
          // PDFs and pictures alike: a picture's version the same bytes as a public picture in the
          // vault holds nothing back either (merge 2b).
          .prepare(
            "select path, hash from files where ftype in ('pdf', 'picture') and hash is not null",
          )
          .all() as { path: string; hash: string }[])
          if (pdfPrivacyNow(o.index, r.path) === "public")
            publicPaths.set(r.hash, [...(publicPaths.get(r.hash) ?? []), r.path]);
      }
      const paths = publicPaths.get(hash);
      if (!paths) return Promise.resolve(false);
      let sure = confirmed.get(hash);
      if (!sure) {
        sure = (async () => {
          for (const path of paths)
            try {
              if ((await hashFile(join(o.vault.root, path))) === hash) return true;
            } catch {
              // Gone or unreadable: not this one.
            }
          return false;
        })();
        confirmed.set(hash, sure);
      }
      return sure;
    };
    const wantVersion = async (
      src: string,
      path: string,
      hash: string,
      bytes: PdfVersionWanted["bytes"],
    ): Promise<void> => {
      seenPdfs.add(hash);
      // A version with the same bytes as a PDF in the vault that is public now holds nothing back:
      // its words are public there already. So it is neither checked nor held, read or not (6 November 2026: a folder renamed left an unreadable PDF's earlier version holding every
      // cloud question). If that PDF turns private or goes, the next update judges the version again.
      if (await publicNow(hash)) return;
      this.#wantPdfVersion(src, path, hash, bytes, pdfStore, why, wanted, pending, held);
    };
    // A public picture in the vault, hashed at most once an update for each path.
    const publicPictureHash = new Map<string, Promise<string | null>>();
    const samePublicPicture = async (path: string, hash: string): Promise<boolean> => {
      if (fileType(path) !== "picture" || pdfPrivacyNow(o.index, path) !== "public") return false;
      let got = publicPictureHash.get(path);
      if (!got) {
        got = (async () => {
          try {
            // Exactly the file at that path, through no link in any part of it: a link's bytes may
            // be a private picture's elsewhere (Codex recheck of merge 2b). The vault's own
            // resolve() follows links, so the path is checked as spelt.
            const file = join(o.vault.root, path);
            const st = lstatSync(file);
            if (!st.isFile() || st.size > MOST_PICTURE_BYTES) return null;
            if (realpathSync(file) !== join(realpathSync(o.vault.root), path)) return null;
            const hash = await hashFile(file);
            // Still that file, unchanged, once hashed.
            const after = lstatSync(file);
            if (!after.isFile() || after.ino !== st.ino || after.mtimeMs !== st.mtimeMs)
              return null;
            return hash;
          } catch {
            return null;
          }
        })();
        publicPictureHash.set(path, got);
      }
      return (await got) === hash;
    };
    // A private picture's version in the trash, recent undo or history (capture step 5, merge 2b):
    // its words from the store by the hash of its bytes, as a PDF's version's text is. Where Pompom
    // Read reads, one with no words read by today's Read holds the check and is put on the job's
    // list, read from its own bytes; an older Read's words count meanwhile. Where it cannot read,
    // stored words count and nothing holds. The caller has left out one too large to read.
    const wantPicture = async (
      src: string,
      path: string,
      hash: string,
      bytes: PdfVersionWanted["bytes"],
      /** Where else this version is now known to be: a recent move's other end. */
      also: string[] = [],
    ): Promise<void> => {
      if (!/^[0-9a-f]{64}$/.test(hash)) return;
      seenPdfs.add(hash);
      if (await publicNow(hash)) return;
      // The same bytes as the public picture at its own path now (a public screenshot just pasted
      // or changed, which undo keeps, before the job has hashed it; on battery it never would):
      // public there already, so it holds nothing (Claude review of merge 2b).
      if (await samePublicPicture(path, hash)) return;
      const stored = pdfStore?.picture(hash);
      const toRead = readsPictures && fileType(path) === "picture" && !/\.svg$/i.test(path);
      if (toRead && (!stored || stored.reader < READ_VERSION)) {
        if (unwell && pdfStore) {
          if (!pdfStore.isLeftOut(hash)) {
            why.add(PDF_NOT_READ);
            if (!held.has(hash)) held.set(hash, { path, hash, where: "version" });
          }
        } else if (!pdfStore?.isLeftOut(hash)) why.add(PICTURES_HISTORY_READING);
        if (!pending.has(`picture:${hash}`)) {
          const ending = /\.([a-z0-9]{1,5})$/i.exec(path)?.[1]?.toLowerCase() ?? "img";
          // Keyed by kind: the same bytes under a PDF's name are read as a PDF on their own.
          pending.set(`picture:${hash}`, { hash, bytes, picture: { ending } });
        }
      }
      if (!pdfStore || !stored) return;
      // Read only in part: held as a private picture in the vault is, until read again or left out.
      // Not a past version of an animated picture whose first frame was read whole, unless it is
      // private now: its later frames can never be read, so it would hold every question for good
      // (8 November 2026).
      const laterFramesOnly =
        stored.why === "frames" && ![path, ...also].some((p) => attachmentPrivateNow(o.index, p));
      if (!stored.complete && !pdfStore.isLeftOut(hash) && !laterFramesOnly) {
        why.add(PDF_NOT_READ);
        if (!held.has(hash)) held.set(hash, { path, hash, where: "version" });
      }
      const words = wordsToCheck(stored.text, stored.check);
      wanted.set(src, {
        sig: `${hash}:${stored.reader}:${stored.readAt}`,
        path,
        read: () => words,
      });
    };

    // The trash, read here rather than through its list, so a damaged deletion holds sends.
    const versionTooLarge = (path: string) => {
      why.add(PDF_NOT_READ);
      if (!held.has(`version:${path}`))
        held.set(`version:${path}`, { path, hash: null, where: "version" });
    };
    if (
      !(await this.#coverTrash(o.vault, wanted, wantVersion, versionTooLarge, {
        // A picture by its name, or by its size matching a stored picture's whatever its name.
        is: (rel, size) => isPicture(rel) || (!isNote(rel) && pictureSizes.has(size)),
        want: wantPicture,
      }))
    )
      why.add("the trash could not be read");

    // Recent undo: saved versions private then or now, and both sides of each change.
    if (o.records) {
      const records = o.records;
      for (const s of records.storedTexts()) {
        await pause();
        let p: Privacy = s.privacy ?? "unknown";
        for (const at of [s.path, ...(s.toPath ? [s.toPath] : [])])
          p = stricter(
            p,
            // A picture is an attachment, judged as a PDF is (Claude review of merge 2b).
            isPdf(at) || isPicture(at)
              ? pdfPrivacyNow(o.index, at)
              : (o.index.privacyOf(at) ?? "unknown"),
          );
        if (p === "public") continue;
        // A picture's saved copy (merge 2b): its words from the store by its hash, as a PDF's.
        if ([s.path, ...(s.toPath ? [s.toPath] : [])].some(isPicture)) {
          const at = isPicture(s.path) ? s.path : (s.toPath as string);
          const ends = [s.path, ...(s.toPath ? [s.toPath] : [])];
          const blob = async () => {
            try {
              return records.blob(s.hash);
            } catch {
              return null;
            }
          };
          await wantPicture(`stored:${s.hash}:${at}`, at, s.hash, blob, ends);
          continue;
        }
        // A PDF's saved copy: its text from the store by its hash (undo keeps it by its sha256).
        if ([s.path, ...(s.toPath ? [s.toPath] : [])].some(isPdf)) {
          const at = isPdf(s.path) ? s.path : (s.toPath as string);
          await wantVersion(`stored:${s.hash}:${at}`, at, s.hash, async () => {
            try {
              return records.blob(s.hash);
            } catch {
              return null;
            }
          });
          continue;
        }
        // Its text as shown depends on where it lived (a note's title is its name): kept for each.
        // Only where it is a note or a text file, as the trash and history judge it: a picture's
        // bytes read as text are noise, and one moved-in vault's made millions of fingerprints.
        for (const at of [s.path, ...(s.toPath ? [s.toPath] : [])]) {
          if (!isNote(at) && !TEXT_FILE.test(at)) continue;
          wanted.set(`stored:${s.hash}:${at}`, {
            sig: s.hash,
            path: at,
            read: () => {
              try {
                return records.blob(s.hash).toString("utf8");
              } catch {
                why.add("a recent save could not be read");
                return null;
              }
            },
          });
        }
      }
    }

    // History: every version of a note that is private now, judged as history judges it.
    let reader: Promise<ObjectReader> | undefined;
    let coveredRevision = -1;
    // Whatever ends the update (a stop at a pause, an error), the object reader is closed: a git
    // child left open would keep the server's process from ending, and hold the vault on Windows.
    try {
      if (o.history === "unavailable") why.add("history is unavailable");
      else if (o.history) {
        const covered = await this.#coverHistory(
          o.history,
          o.index,
          pause,
          generation,
          o.records,
        ).catch((e) => {
          // Nothing of the commit being read was kept, so the next update reads it again.
          if (e instanceof RecordsUnsettled) return false;
          throw e;
        });
        if (!covered) why.add("history could not be read to its tip");
        const git = o.history.git;
        // Past versions are read through one running `git cat-file --batch` (a first update can
        // need one for every note in the vault); a path the batch cannot carry is read alone.
        const batch = (): Promise<ObjectReader> => (reader ??= git.objectReader());
        const alone = async (c: string, path: string) => {
          const got = await git.run(["cat-file", "blob", `${c}:${path}`], { ok: [0, 128] });
          return got.code === 0 ? got.out : null;
        };
        const getBytes = async (c: string, path: string): Promise<Buffer | null> => {
          try {
            const got = await (await batch()).getAt(c, path);
            return got && got.type === "blob" ? got.bytes : null;
          } catch {
            return alone(c, path);
          }
        };
        const knownHash = this.#db.prepare("select hash from pdf_hashes where c = ? and path = ?");
        const keepHash = this.#db.prepare("insert or replace into pdf_hashes values (?, ?, ?)");
        for (const r of this.#db
          .prepare("select c, path, cur from versions where p != 'public'")
          .all() as { c: string; path: string; cur: string | null }[]) {
          if (isPdf(r.path)) {
            // A past PDF's text comes from the store by the hash of its bytes, hashed once and kept.
            await pause();
            let hash = (knownHash.get(r.c, r.path) as { hash: string } | undefined)?.hash;
            if (!hash) {
              // Its size first, so a version too large is never loaded (choice 4): it holds as a PDF
              // that could not be read.
              const size = await git.run(["cat-file", "-s", `${r.c}:${r.path}`], { ok: [0, 128] });
              if (size.code === 0 && Number(size.out.toString().trim()) > MOST_PDF_BYTES) {
                versionTooLarge(r.path);
                continue;
              }
              const bytes = await getBytes(r.c, r.path);
              if (bytes === null) {
                why.add("a past version could not be read");
                continue;
              }
              if (bytes.length > MOST_PDF_BYTES) {
                versionTooLarge(r.path);
                continue;
              }
              // Hashed a piece at a time, so a large version never holds the event loop long.
              hash = await hashInPieces(bytes);
              keepHash.run(r.c, r.path, hash);
            }
            const { c, path } = r;
            // Read later by the job, after this update's batch reader has closed: read alone, so no
            // reader is opened outside the update and left holding the vault's folder (Windows).
            await wantVersion(`version:${c}:${path}`, path, hash, () => alone(c, path));
            continue;
          }
          if (isPicture(r.path)) {
            // A past picture's words, from the store by the hash of its bytes (merge 2b), hashed once
            // and kept as a PDF version's is. One too large for Pompom Read is a kind it does not read.
            await pause();
            let hash = (knownHash.get(r.c, r.path) as { hash: string } | undefined)?.hash;
            // Too large for Pompom Read, as found before: kept so git is not asked again each update.
            if (hash === TOO_LARGE) continue;
            if (!hash) {
              const size = await git.run(["cat-file", "-s", `${r.c}:${r.path}`], { ok: [0, 128] });
              if (size.code === 0 && Number(size.out.toString().trim()) > MOST_PICTURE_BYTES) {
                keepHash.run(r.c, r.path, TOO_LARGE);
                continue;
              }
              const bytes = await getBytes(r.c, r.path);
              if (bytes === null) {
                why.add("a past version could not be read");
                continue;
              }
              if (bytes.length > MOST_PICTURE_BYTES) {
                keepHash.run(r.c, r.path, TOO_LARGE);
                continue;
              }
              hash = await hashInPieces(bytes);
              keepHash.run(r.c, r.path, hash);
            }
            const { c, path } = r;
            // Where its picture is now, as history knows it: another file may have its old path.
            await wantPicture(
              `version:${c}:${path}`,
              path,
              hash,
              () => alone(c, path),
              r.cur ? [r.cur] : [],
            );
            continue;
          }
          wanted.set(`version:${r.c}:${r.path}`, {
            sig: r.c,
            path: r.path,
            read: async () => {
              let bytes: Buffer | null;
              try {
                const got = await (await batch()).getAt(r.c, r.path);
                bytes = got && got.type === "blob" ? got.bytes : null;
              } catch {
                bytes = await alone(r.c, r.path);
              }
              if (bytes === null) {
                why.add("a past version could not be read");
                return null;
              }
              return bytes.toString("utf8");
            },
          });
        }
      }

      // Opened files: listed again when a change was seen, the grants changed, or the listing is old;
      // otherwise the last listing (its files' sizes and times unchanged, nothing is read again).
      if (o.opened) {
        const revision = o.opened.revision();
        const last = this.#openedLast;
        const now = Date.now();
        let cover: OpenedCover;
        if (
          !last ||
          this.#openedDirty ||
          last.cover.revision !== revision ||
          now - last.at > OPENED_RESCAN_MS
        ) {
          this.#openedDirty = false;
          try {
            cover = o.opened.cover();
          } catch {
            cover = { revision: -1, sources: [], why: ["opened files could not be listed"] };
          }
          this.#openedLast = { cover, at: now };
        } else cover = last.cover;
        for (const reason of cover.why) why.add(reason);
        if (cover.revision !== revision) why.add("opened files changed during the update");
        // A file the grant no longer reaches, or that cannot be read, is one Pompom cannot show
        // either: it is left out, not held for.
        for (const s of cover.sources)
          wanted.set(s.src, { sig: s.sig, path: s.name, read: s.read });
        coveredRevision = cover.revision;
      }

      // Take away what is no longer wanted; add what is new or changed.
      const have = new Map(
        (
          this.#db.prepare("select src, id, sig from print_sources").all() as {
            src: string;
            id: number;
            sig: string | null;
          }[]
        ).map((r) => [r.src, r]),
      );
      const unwanted = [...have].filter(([src]) => !wanted.has(src));
      // Many at once (a tag no longer private, a folder moved out of Private, notes read again after
      // being held as unknown): their rows are taken away together, in order, as many are put in.
      const together = unwanted.length >= quotePace.bulkFrom;
      const leaving = new PrintBatch();
      for (const [src, h] of unwanted) {
        await new Promise((r) => setImmediate(r));
        // Stopped: rows left behind only hold more, and the next update takes them away.
        if (this.#stopping) throw new UpdateStopped();
        if (!together || src.startsWith(OPENED_PREFIX)) {
          this.#db.transaction(() => this.#dropSource(h.id))();
          continue;
        }
        // Unsigned before any of its rows goes: cut short, it never passes for whole, and the next
        // update takes the rest away, or fingerprints it again if it is wanted again by then.
        const hs = this.#db
          .transaction(() => {
            this.#db.prepare("update print_sources set sig = null where id = ?").run(h.id);
            return this.#db.prepare("select hs from print_sources where id = ?").pluck().get(h.id);
          })
          .immediate() as Buffer | undefined;
        if (!hs) continue;
        leaving.add(h.id, "", hs);
        if (leaving.rows >= quotePace.batchRows) await this.#writeBatch(leaving, pause, "drop");
      }
      if (leaving.sources.length > 0) await this.#writeBatch(leaving, pause, "drop");
      // A source kept without its signature (an update cut short while its rows went in) is done again.
      const todo = [...wanted].filter(([src, w]) => have.get(src)?.sig !== w.sig);
      // Many sources (a first build, a new key): their rows go in together, in order.
      const batch = todo.length >= quotePace.bulkFrom ? new PrintBatch() : undefined;
      for (const [src, w] of todo) {
        // One source at a time, then the server's other work: a large update never stops it answering.
        await new Promise((r) => setImmediate(r));
        // Stopped: what is in is whole (a source is signed only with its rows), the rest is read
        // again by the next update, as after a crash here.
        if (this.#stopping) throw new UpdateStopped();
        const text = await w.read();
        if (text === null) continue;
        const found = new Set<string>();
        for (const t of textsOf(w.path, text)) for (const win of windows(t)) found.add(win);
        const hs = Buffer.allocUnsafe(found.size * PRINT);
        let at = 0;
        for (const win of found) at += this.#hash(win).copy(hs, at);
        const opened = o.opened;
        const isOpened = src.startsWith(OPENED_PREFIX);
        if (batch && !isOpened) {
          // Its old rows go and the list of its new ones is kept now, without its signature; the
          // rows themselves go in with the batch, and only then is it signed. Cut short anywhere,
          // the next update finds it unsigned, takes away whatever went in, and does it again.
          const id = this.#db.transaction(() => this.#putSource(src, null, hs)).immediate();
          batch.add(id, w.sig, hs);
          if (batch.rows >= quotePace.batchRows) await this.#writeBatch(batch, pause, "put");
          continue;
        }
        const kept = this.#db
          .transaction(() => {
            // An opened file's grant closed since it was listed: its windows are not put back after
            // the close took them away (Codex review 2). Looked at holding the table's write lock,
            // which a close's forgetOpened also takes, after the grants file says closed.
            if (opened && isOpened && opened.revision() !== coveredRevision) return false;
            const id = this.#putSource(src, w.sig, hs);
            const put = this.#db.prepare("insert or ignore into prints(h, o, s) values (?, ?, ?)");
            for (let i = 0; i < hs.length; i += PRINT)
              put.run(hs.subarray(i, i + PRINT), isOpened ? 1 : 0, id);
            return true;
          })
          .immediate();
        if (!kept) why.add("opened files changed during the update");
      }
      if (batch) await this.#writeBatch(batch, pause, "put");
    } finally {
      if (reader) await (await reader.catch(() => undefined))?.close();
    }
    // Ready only if nothing changed since this update began, under the same key.
    if (generation !== this.#generation) why.add("the vault changed during the update");
    if (!this.#keyCurrent()) why.add("the key changed");
    if (o.opened) {
      this.#openedNow = o.opened.revision;
      this.#openedCovered = coveredRevision;
    }
    // The PDF store as covered: a write since (the server's job, or another process) holds the
    // check until an update covers it, and so does a store made since where there was none.
    const index = o.index;
    this.#pdfStoreNow = () => {
      const st = index.pdfText();
      return st ? `${st.epoch}:${st.revision()}` : "";
    };
    this.#pdfStoreCovered = storeAt ? `${storeAt.epoch}:${storeAt.revision}` : "";
    if (index.changeCounter() !== indexAt) why.add("the vault changed during the update");
    if (this.#pdfStoreNow() !== this.#pdfStoreCovered)
      why.add("PDF text changed during the update");
    this.#pdfPending = pending;
    this.#pdfHeld = [...held.values()];
    this.#pdfCount = count;
    // A stop asked during the last waits, where no pause looks: never ready once stopping.
    if (this.#stopping) throw new UpdateStopped();
    this.#ready = why.size === 0;
    this.#why = [...why];
    this.#finishedAt = generation;
    // Only after a complete update, which saw every place a PDF's text can be needed from.
    if (this.#ready && pdfStore) forgetPdfText(pdfStore, seenPdfs);
  }

  /**
   * A private (or unknown) PDF's place in the corpus (section 5): its pages as one continuous text,
   * so eight words running over a page break are found, and everything else its reader found
   * (running heads, metadata, outline, form fields, annotations). Only from a store row at today's
   * reader for the hash the index holds; until then the check holds as "still being read". A part
   * left unread for a reason the table says holds holds it too.
   */
  #wantPdf(
    path: string,
    hash: string | null,
    size: number,
    store: PdfStore | undefined,
    why: Set<string>,
    held: Map<string, PdfHeld>,
    count: { read: number; of: number },
  ): Wanted | undefined {
    count.of++;
    // Left out by Ask without checking it: by its hash, so new bytes hold the check again.
    const leftOut = hash !== null && store !== undefined && store.isLeftOut(hash);
    const notRead = () => {
      if (leftOut) return;
      why.add(PDF_NOT_READ);
      held.set(hash ?? `path:${path}`, { path, hash, where: "vault" });
    };
    // Too large to read at all (choice 4): it holds as a PDF that could not be read, not as one
    // still being read, since the job never takes it.
    if (size > MOST_PDF_BYTES) {
      notRead();
      return undefined;
    }
    const stored = hash && store ? store.get(hash) : undefined;
    // Where Pompom Read reads, a PDF's scanned pages are still to be read too (capture step 5).
    if (
      !hash ||
      !store ||
      !stored ||
      !storedReadEnough(stored, PDF_READER_VERSION, this.#canRead())
    ) {
      // Its text is read, and only its scanned pages wait on a reader that cannot read for now.
      if (stored && this.#canRead() && this.readerUnwell()) notRead();
      else if (!leftOut) why.add(PDF_STILL_READING);
      // An older reader's text is still the PDF's words: kept in the check meanwhile (choice 5).
      if (!hash || !store || !stored) return undefined;
    } else count.read++;
    if (stored.notRead.some((r) => !PDF_NOT_HOLDING.has(r.why))) notRead();
    return {
      // Its reading too: a PDF read again (Read again after a failure) under the same reader has
      // more words, and is read into the check again.
      sig: `${hash}:${stored.reader}:${stored.readAt}`,
      path,
      read: () =>
        `${store
          .pages(hash)
          .map((p) => p.text)
          .join("\n")}\n${store.checkText(hash)}`,
    };
  }

  /**
   * A private PDF's version kept outside the vault's own files (history, the trash, recent undo):
   * its text from the store by the hash of its bytes, as the vault's PDFs are. One the store has no
   * text for at today's reader holds the check as "history is still being read", and is put on the
   * job's list to be read from its own bytes; an older reader's text stays in the check meanwhile.
   */
  #wantPdfVersion(
    src: string,
    path: string,
    hash: string,
    bytes: PdfVersionWanted["bytes"],
    store: PdfStore | undefined,
    why: Set<string>,
    wanted: Map<string, Wanted>,
    pending: Map<string, PdfVersionWanted>,
    held: Map<string, PdfHeld>,
  ): void {
    const stored = store && /^[0-9a-f]{64}$/.test(hash) ? store.get(hash) : undefined;
    if (!stored || !storedReadEnough(stored, PDF_READER_VERSION, this.#canRead())) {
      if (stored && store && this.#canRead() && this.readerUnwell()) {
        if (!store.isLeftOut(hash)) {
          why.add(PDF_NOT_READ);
          if (!held.has(hash)) held.set(hash, { path, hash, where: "version" });
        }
      } else if (!store?.isLeftOut(hash)) why.add(PDF_HISTORY_READING);
      if (!pending.has(hash)) pending.set(hash, { hash, bytes });
    }
    if (!store || !stored) return;
    if (stored.notRead.some((r) => !PDF_NOT_HOLDING.has(r.why)) && !store.isLeftOut(hash)) {
      why.add(PDF_NOT_READ);
      if (!held.has(hash)) held.set(hash, { path, hash, where: "version" });
    }
    wanted.set(src, {
      sig: `${hash}:${stored.reader}:${stored.readAt}`,
      path,
      read: () =>
        `${store
          .pages(hash)
          .map((p) => p.text)
          .join("\n")}\n${store.checkText(hash)}`,
    });
  }

  /** Every file in the trash that was private, or whose record cannot be read. False if any fails. */
  async #coverTrash(
    vault: Vault,
    wanted: Map<string, Wanted>,
    wantVersion: (
      src: string,
      path: string,
      hash: string,
      bytes: PdfVersionWanted["bytes"],
    ) => Promise<void>,
    /** A private PDF there too large to read, by its path in the trash. */
    notRead: (path: string) => void,
    /** Pictures there (merge 2b): which files count as one, and taking one's words in. */
    pictures?: {
      is: (path: string, size: number) => boolean;
      want: (
        src: string,
        path: string,
        hash: string,
        bytes: PdfVersionWanted["bytes"],
      ) => Promise<void>;
    },
  ): Promise<boolean> {
    const dir = resolve(vault.root, TRASH);
    let ids: string[];
    try {
      const st = lstatSync(dir);
      // Something else where the trash should be cannot be read as the trash: hold.
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
      ids = readdirSync(dir);
    } catch (error) {
      return gone(error);
    }
    let ok = true;
    // The private tags in force now; settings that do not read count every note as private.
    const policy = readPolicy(vault);
    for (const id of ids) {
      // Stopped: the trash is only listed here, nothing written; the next update lists it again.
      if (this.#stopping) throw new UpdateStopped();
      if (id.startsWith(".")) continue;
      // The record as the trash itself reads it (one validator: paths inside the deletion, none
      // listed twice in any spelling). One that does not read whole holds sends, and every file
      // under it counts as private.
      let d: Deletion | undefined;
      try {
        d = parseManifest(id, readFileSync(join(dir, id, "manifest.yaml")));
      } catch {
        d = undefined;
      }
      const path = d ? d.path : null;
      // A manifest written before the folder test ignored case may call a Private file public.
      const wasPublic = !!d && !d.entries && !d.private && !inPrivateFolder(d.path);
      // Notes removed together say, entry by entry, which were public when they went.
      const publicEntries = new Set(
        d?.picked
          ? (d.entries ?? [])
              .filter((e) => !e.private && !inPrivateFolder(e.path))
              .map((e) => e.path)
          : [],
      );
      const files = join(dir, id, "files");
      const found: string[] = [];
      const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, e.name);
          if (e.isDirectory() && !e.isSymbolicLink()) walk(p);
          else if (e.isFile()) found.push(p);
        }
      };
      try {
        walk(files);
      } catch (error) {
        if (!gone(error)) ok = false;
        continue;
      }
      if (!d) ok = false;
      for (const file of found) {
        if (this.#stopping) throw new UpdateStopped();
        const rel = toVaultPath(files, file);
        if (rel.startsWith("..")) continue;
        // Public when deleted, by its record.
        const savedPublic = (wasPublic && path === rel) || publicEntries.has(rel);
        // An attachment counts as public by its record only where the trash judged attachments
        // (`attachments: judged`): an older record judged them by their folder alone, so a picture
        // or PDF only private notes showed may say public there (Codex review of merge 2b).
        const attachmentPublic = savedPublic && d?.attachmentsJudged === true;
        if (isPdf(rel)) {
          // A PDF that was private when it went (or whose record cannot be read): its text from
          // the store by its bytes' hash, hashed once for each place, size and time.
          if (attachmentPublic && !inPrivateFolder(rel)) continue;
          let key: string;
          try {
            const st = statSync(file);
            // Too large to read: holds as a PDF that could not be read (choice 4).
            if (st.size > MOST_PDF_BYTES) {
              notRead(rel);
              continue;
            }
            key = `${file}:${st.size}:${st.mtimeMs}`;
          } catch (error) {
            if (!gone(error)) ok = false;
            continue;
          }
          // Hashed once for each place, size and time, kept with the history versions' hashes so
          // a restart does not hash it again; streamed, off the event loop's long turns (Claude
          // review of 1b, finding 6).
          let hash = (this.#knownPdfHash(`trash:${key}`, rel) as { hash: string } | undefined)
            ?.hash;
          if (!hash) {
            try {
              hash = await hashFile(file);
            } catch (error) {
              if (!gone(error)) ok = false;
              continue;
            }
            this.#keepPdfHash(`trash:${key}`, rel, hash);
          }
          await wantVersion(`trash:${id}:${rel}`, rel, hash, async () => {
            try {
              return readFileSync(file);
            } catch {
              return null;
            }
          });
          continue;
        }
        // A picture that was private when it went: its words from the store by its bytes' hash,
        // hashed once for each place, size and time (merge 2b). One that also has a text file's
        // name (`scan.txt`) is read as text too, below.
        if (pictures && !(attachmentPublic && !inPrivateFolder(rel))) {
          let st: { size: number; mtimeMs: number } | undefined;
          try {
            st = statSync(file);
          } catch (error) {
            if (!gone(error)) ok = false;
            continue;
          }
          if (pictures.is(rel, st.size) && st.size <= MOST_PICTURE_BYTES) {
            const key = `${file}:${st.size}:${st.mtimeMs}`;
            let hash = (this.#knownPdfHash(`trash:${key}`, rel) as { hash: string } | undefined)
              ?.hash;
            if (!hash) {
              try {
                hash = await hashFile(file);
              } catch (error) {
                if (!gone(error)) ok = false;
                continue;
              }
              this.#keepPdfHash(`trash:${key}`, rel, hash);
            }
            await pictures.want(`trash:${id}:${rel}:picture`, rel, hash, async () => {
              try {
                return readFileSync(file);
              } catch {
                return null;
              }
            });
            if (!isNote(rel) && !TEXT_FILE.test(rel)) continue;
          }
        }
        if (!isNote(rel) && !TEXT_FILE.test(rel)) continue;
        let bytes: Buffer;
        try {
          bytes = readFileSync(file);
        } catch (error) {
          if (!gone(error)) ok = false;
          continue;
        }
        const text = bytes.toString("utf8");
        // And public now: a tag made private since the note went makes its words private here too.
        if (
          savedPublic &&
          (isNote(rel) ? classifyNote(rel, text, policy) === "public" : !inPrivateFolder(rel))
        )
          continue;
        wanted.set(`trash:${id}:${rel}`, {
          sig: createHash("sha256").update(bytes).digest("hex"),
          path: rel,
          read: () => text,
        });
      }
    }
    return ok;
  }

  /**
   * Judge every past version in history: private now, as history judges it, or public. For each
   * version the facts that do not change as notes do are kept: how private it was when saved, and
   * its note's id or the path its moves led to. Judging again after a save then needs no git at
   * all: only how private that note is now. Moves are followed again only for versions whose note
   * is no longer where it was, once history has moved on. Merge commits are read against each
   * parent. False if history could not be read to its tip.
   */
  async #coverHistory(
    history: VaultHistory,
    index: SearchIndex,
    pause: () => Promise<void> | undefined,
    generation: number,
    records?: Records,
  ): Promise<boolean> {
    const git = history.git;
    const tip = await history.tip();
    if (!tip) return true; // No history yet.
    await history.privacy.recheckRecords();
    const now = nowFrom(index);
    const judge = (path: string, was: string, nid: string | null, cur: string | null): Privacy => {
      // A PDF's version: private now as the PDF its moves led to is (attachmentPrivacy), or
      // stricter where history knew it was private when saved (the Private folder). History
      // records every other attachment as unknown when saved, so for a PDF that alone does not
      // count: "versions of a PDF private now" (plan section 5; choice 23).
      // A picture's likewise (merge 2b): an attachment, private now as the file its moves led to is.
      if (isPdf(path) || isPicture(path)) {
        const nowP = cur === null ? "unknown" : pdfPrivacyNow(index, cur);
        return was === "unknown" ? nowP : stricter(was as Privacy, nowP);
      }
      const at = nid ? (now.pathOfId(nid) ?? null) : cur;
      const nowP: Privacy = at === null ? "unknown" : (now.privacyAt(at) ?? "unknown");
      return stricter(was as Privacy, nowP);
    };
    // New commits: each changed file's lasting facts.
    const listed = await git.run(["rev-list", tip], { ok: [0, 128] });
    if (listed.code !== 0) return false;
    const done = this.#db.prepare("select 1 from commits where c = ?");
    const markDone = this.#db.prepare("insert or ignore into commits values (?)");
    // PDFs joined the check after commits were first read: a commit read before is read again
    // for its PDFs alone (the coverage's version, pdf_commits), from the first commit.
    const pdfDone = this.#db.prepare("select 1 from pdf_commits where c = ?");
    const markPdfDone = this.#db.prepare("insert or ignore into pdf_commits values (?)");
    // And pictures after PDFs (capture step 5, merge 2b): read again for its pictures alone.
    const pictureDone = this.#db.prepare("select 1 from picture_commits where c = ?");
    const markPictureDone = this.#db.prepare("insert or ignore into picture_commits values (?)");
    const putVersion = this.#db.prepare(
      "insert or replace into versions(c, path, then_p, nid, cur, p) values (?, ?, ?, ?, ?, ?)",
    );
    for (const c of listed.out.toString().split("\n").filter(Boolean)) {
      const notesDone = !!done.get(c);
      if (notesDone && pdfDone.get(c) && pictureDone.get(c)) continue;
      // A commit Pompom made whose privacy record is not written yet: it writes it straight after
      // moving the branch, but reads every file the commit saved first (a minute or more for
      // 100,000 notes), and keeps its marks for the commit meanwhile. Judged now, every version
      // it saved would be kept as unknown for good, since a commit is read once. Not covered yet:
      // an update after the record is written reads it. (The marks alone do not hold it: a record
      // filled in late leaves them behind.) A record there but unreadable is not waited for: it
      // will not change, and is judged as unknown, as a commit with no record is (Codex review).
      if (records?.privacyPending(c) && !(await history.privacy.has(c))) return false;
      const changed = await git.run(
        [
          "diff-tree",
          "--root",
          "-m",
          "--no-commit-id",
          "-r",
          "-z",
          "--name-only",
          "--diff-filter=AMRCT",
          c,
        ],
        { ok: [0, 128] },
      );
      if (changed.code !== 0) return false;
      const paths = new Set(
        changed.out
          .toString("utf8")
          .split("\0")
          .filter(
            (p) => isPdf(p) || isPicture(p) || (!notesDone && (isNote(p) || TEXT_FILE.test(p))),
          ),
      );
      const facts: [string, Awaited<ReturnType<typeof history.privacy.versionFacts>>][] = [];
      // The commit changed each of these paths, so it is the one that saved that version. Its
      // record is read once for them all: a first commit can save every note in the vault, and
      // reading it again for each file made the first update take minutes at 10,000 notes.
      const record = paths.size ? await history.privacy.read(c) : null;
      for (const p of paths) {
        await pause();
        facts.push([p, await history.privacy.versionFacts(p, c, tip, { savedIn: c, record })]);
      }
      // Put in slices with pauses between: the commit is marked done with its last slice, so one
      // cut short (a crash) is read again whole, and "insert or replace" puts the same rows back.
      for (let i = 0; i < facts.length || i === 0; i += VERSION_SLICE) {
        await pause();
        const last = i + VERSION_SLICE >= facts.length;
        this.#db.transaction(() => {
          for (const [p, f] of facts.slice(i, i + VERSION_SLICE))
            putVersion.run(
              c,
              p,
              f.was,
              f.id ?? null,
              f.current,
              judge(p, f.was, f.id ?? null, f.current),
            );
          if (last) {
            markDone.run(c);
            markPdfDone.run(c);
            markPictureDone.run(c);
          }
        })();
      }
    }
    // History moved on: versions whose note is no longer where its moves led follow them again.
    const lastTip = (
      this.#db.prepare("select v from meta where k = 'tip'").get() as { v: string } | undefined
    )?.v;
    if (lastTip !== tip) {
      // Which paths the index holds, taken at one moment, as the index would answer for each (a
      // note, or a file failed or held): a note made at a path while this update pauses cannot
      // hide that a version's note left it (Codex, 3 November 2026). One query, not one a version.
      const present = new Set(
        index.db
          .prepare(
            "select path from notes union select path from failed union select path from held union select path from files where ftype in ('pdf', 'picture')",
          )
          .pluck()
          .all() as string[],
      );
      // A PDF's or picture's path still there may hold another file since (moved away, another
      // put in its place): presence alone does not keep its versions' lineage, so those whose path
      // history touched since the last tip follow their moves again; with no last tip, or the diff
      // not to be had, every one does (Codex recheck of merge 2b).
      let touched: Set<string> | null = null;
      if (lastTip) {
        const diff = await git.run(
          ["diff", "--name-only", "-z", "--no-renames", lastTip, tip, "--"],
          { ok: [0, 128] },
        );
        if (diff.code === 0)
          touched = new Set(diff.out.toString("utf8").split("\0").filter(Boolean));
      }
      const lost = (
        this.#db
          .prepare("select c, path, cur from versions where nid is null and cur is not null")
          .all() as { c: string; path: string; cur: string }[]
      ).filter(
        (v) =>
          !present.has(v.cur) ||
          ((isPdf(v.cur) || isPicture(v.cur)) && (touched === null || touched.has(v.cur))),
      );
      const setCur = this.#db.prepare("update versions set cur = ? where c = ? and path = ?");
      for (const v of lost) {
        await pause();
        const f = await history.privacy.versionFacts(v.path, v.c, tip);
        setCur.run(f.current, v.c, v.path);
      }
      // Only a scan the vault did not change under is kept: a note made meanwhile at a path a
      // version's note left would otherwise stop that version following its move for good (Codex,
      // 3 November 2026). Unkept, the next update scans again.
      if (generation === this.#generation)
        this.#db.prepare("insert or replace into meta values ('tip', ?)").run(tip);
    }
    // Every version judged again from what is known now: no git, but three index lookups a version,
    // so judged with pauses and only the changed ones written. A change to the index meanwhile marks
    // this update stale (invalidate), and the next update judges every version again.
    const rows = this.#db.prepare("select c, path, then_p, nid, cur, p from versions").all() as {
      c: string;
      path: string;
      then_p: string;
      nid: string | null;
      cur: string | null;
      p: string;
    }[];
    const setP = this.#db.prepare("update versions set p = ? where c = ? and path = ?");
    const changed: [string, string, string][] = [];
    for (const r of rows) {
      await pause();
      const p = judge(r.path, r.then_p, r.nid, r.cur);
      if (p !== r.p) changed.push([p, r.c, r.path]);
    }
    // Written in slices too: a tag made private can change every version's verdict.
    for (let i = 0; i < changed.length; i += VERSION_SLICE) {
      await pause();
      this.#db.transaction(() => {
        for (const [p, c, path] of changed.slice(i, i + VERSION_SLICE)) setP.run(p, c, path);
      })();
    }
    return true;
  }
}

/**
 * Mark every hash still held as seen, then forget the text of hashes nothing has held for 30 days
 * (`PdfStore.forget`, one small query on the store's own rows). A store that cannot be written just
 * now (another process holds it) is left for the next update.
 */
function forgetPdfText(store: PdfStore, seen: Set<string>, now = Date.now()): void {
  try {
    store.seen(seen, now);
    store.forget(now);
  } catch {
    // Busy or read-only: tried again after the next update.
  }
}

/** The pieces large hashes are taken in, with a turn of the event loop between them. */
const HASH_PIECE = 4 * 1024 * 1024;

/** A buffer's sha256, a piece at a time. */
async function hashInPieces(bytes: Buffer): Promise<string> {
  const h = createHash("sha256");
  for (let i = 0; i < bytes.length; i += HASH_PIECE) {
    h.update(bytes.subarray(i, i + HASH_PIECE));
    if (i + HASH_PIECE < bytes.length) await new Promise<void>((r) => setImmediate(r));
  }
  return h.digest("hex");
}

/** A file's sha256, streamed. */
async function hashFile(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: HASH_PIECE }))
    h.update(chunk as Buffer);
  return h.digest("hex");
}
