// Keep (docs/capture-step2-plan.md part D): a capture in the queue made a note, or added to one, as
// one journal change under the capture's key `capture:<id>:<revision>:<attempt>`, in four
// recoverable steps: the row marked keeping with a new attempt (and the journal's identity and
// height noted in it), the change made, the folder moved to kept/ for the 24 hours Undo has, the row kept.
// The change is fenced by a precondition asked under the writer's lock, so a keeper that lost its
// claim never writes; a stop anywhere is settled by the journal (settle.ts). Captured words are
// data: task boxes are escaped and a captured file's own properties are kept as a fenced block.

import { existsSync, lstatSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { checkFolder, newFolders } from "../files/names.ts";
import { writePrivateFile } from "../platform/private.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { staysHere } from "../search/file-type.ts";
import { escapeTasks } from "../tasks/inert.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dailyPathOf, dayOfPath } from "../tasks/tasks.ts";
import { PathError, pathKey, toVaultPath } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { randomId, withNoteId } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { ChangeOp, Rebase } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { guardOf, type VaultWriter, WriteConflict } from "../write/writer.ts";
import { Document as YamlDocument } from "../yaml-quiet.ts";
import { allowed, unread } from "./allowed.ts";
import { literal } from "./article.ts";
import { PARTS_FILE } from "./check.ts";
import { type Part, type PartType, pdfPictureFile, pdfTextFile } from "./check-worker.ts";
import { clipPlan } from "./clip.ts";
import { flushDir } from "./files.ts";
import { captureKind, kindDatedName, kindOfRow } from "./kind-words.ts";
import { freePath, noLinks, safeName } from "./names.ts";
import { firstLinesFenced, kindInWords, sizeInWords, textAsBody } from "./other-files.ts";
import { PDF_READER_VERSION, type PdfPageText, pdfFactsOf } from "./pdf/pdf-capture.ts";
import { NOTE_MOST, pdfNoteParts } from "./pdf/pdf-note.ts";
import { PdfStore } from "./pdf/pdf-store.ts";
import { endingOf, kindOf } from "./picture-bytes.ts";
import { type CaptureQueue, CHOSEN_FILE, type Row } from "./queue.ts";
import {
  pictureRawWords,
  pictureRead,
  pictureWords,
  READ_VERSION,
} from "./read/picture-capture.ts";
import { pictureCallout } from "./read/picture-note.ts";
import { SAID_NAMES, saidOf } from "./said.ts";
import { keyOf } from "./settle.ts";

/**
 * Where a capture goes: Keep, Keep private, Add to a note, Add to today's note. Keep and Keep
 * private may name the note (made a safe name) and its folder (a vault path, resolved again by
 * `keepFolder` whenever it is kept).
 */
export type Destination =
  | { to: "inbox"; name?: string; folder?: string }
  | { to: "private"; name?: string; folder?: string }
  | { to: "note"; path: string }
  | {
      to: "today";
      /** The words its line says, given on the card; the capture's title if not given. */
      name?: string;
      /**
       * The card's default (Day-first D): a capture that is or turns private, while today's note is
       * not, goes to Private/Inbox instead, leaving no line in the public day (decision 10a).
       */
      privateToInbox?: boolean;
    };

export interface Kept {
  id: string;
  /** "keeping" when the change was made but is not yet sure to last (settled at the next start). */
  state: "kept" | "keeping" | "partly-kept";
  path: string;
  private: boolean;
  changeId: number;
  /** The note's hash after the Keep, so a screen holding it open knows its own text. */
  hash: string;
}

/** How many times a name taken underneath is tried again with the next free one. */
const RETRIES = 3;

export const NOT_SEEN =
  "This terminal cannot see private notes, so it cannot keep a private capture or add to a private note.";
export const PRIVATE_ONLY = "This capture is private, so it can only go to a private note.";
export const PRIVATE_FOLDER_ONLY = "This is private, so it can only go in Private.";
export const ALREADY_KEEPING = "Already being saved.";

/**
 * An answer that turned private and now asks the user (`asking` set in its JSON), in SQL: never carried
 * out, never lapsing by the hour; cleared by Not now (`capture cancel`), Let go or a new revision.
 */
export const ASKING_SQL =
  "(case when json_valid(pending_answer) then json_extract(pending_answer, '$.asking') end)";

/**
 * A folder's names as they are on disk (case and Unicode form), so a folder typed `private/ideas`
 * is the vault's `Private/Ideas` and the writer never refuses it; a file where a folder should
 * be, or two names alike, refused.
 */
function asOnDisk(root: string, folder: string): string {
  const parts = folder.split("/");
  let dir = root;
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i] as string;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return parts.join("/");
    }
    const same = names.filter((n) => pathKey(n) === pathKey(name));
    // Only another case or Unicode form (pathKey), never a look-alike (clashKey): a public "Prıvate"
    // must not take words kept to "Private" (Codex, 9 December 2026). A look-alike stays as typed and
    // the writer refuses it as a clash.
    const found = same.length === 1 ? same[0] : undefined;
    if (same.length > 1)
      throw new PathError(`More than one folder is named like "${name}"`, folder);
    if (found === undefined) return parts.join("/");
    const st = lstatSync(`${dir}/${found}`);
    if (!st.isDirectory()) throw new PathError(`"${found}" is a file, not a folder`, folder);
    parts[i] = found;
    dir = `${dir}/${found}`;
  }
  return parts.join("/");
}

/**
 * The folder a capture is kept in, as Move resolves one: names checked (`.` and `..` refused, a
 * slash at either end dropped), then resolved through the vault, so outside it, `.git` and hidden
 * folders are refused and a folder reached through a link is judged where it really is, spelt as
 * on disk. Folders not there yet must be names every system takes. "" is the vault's top. For the
 * terminal without the Private grant (`sees` false) a private folder is refused before anything
 * about it is looked at, and again once resolved, so nothing tells it whether one is there.
 */
export function keepFolder(vault: Vault, folder: string, sees = true): string {
  const f = checkFolder(folder);
  if (!sees && inPrivateFolder(f)) throw new CommandError("refused", NOT_SEEN);
  if (f === "") return "";
  const real = asOnDisk(vault.root, toVaultPath(vault.root, vault.resolve(f)));
  if (!sees && inPrivateFolder(real)) throw new CommandError("refused", NOT_SEEN);
  newFolders(real, (d) => {
    try {
      return lstatSync(join(vault.root, d)).isDirectory();
    } catch {
      return false;
    }
  });
  return real;
}
export const WAITS_IN_HISTORY =
  "Saving this capture stopped part way. Finish it or undo it on Today first.";

/**
 * A captured text's own properties, kept as a fenced `yaml` block at its start, never as the
 * note's: the note's properties are Pompom's, from trusted fields only.
 */
export function fenceProperties(text: string): string {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return text;
  const inner = m[1] ?? "";
  // A fence longer than any run of backticks inside.
  const ticks = "`".repeat(Math.max(3, ...[...inner.matchAll(/`+/g)].map((r) => r[0].length + 1)));
  return `${ticks}yaml\n${inner}\n${ticks}\n${text.slice(m[0].length)}`;
}

/** Captured words as a note's body: properties fenced, then task boxes escaped. */
export const asBody = (text: string) => escapeTasks(fenceProperties(text.replace(/\r\n/g, "\n")));

/** The time on this Mac as a day's line starts with it: "09:42". */
function clockOf(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A time on this Mac to the minute, as properties show it. */
function minuteOf(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${dayOn(ms)}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** An address as kept: without its query and fragment unless the full one was asked for (D18). */
function keptAddress(url: string, full: boolean): string {
  if (full) return url;
  try {
    const u = new URL(url);
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

/** The note's properties, from trusted fields only, each value quoted. */
function properties(row: Row, url: string | undefined, pages?: number, marked?: boolean): string {
  const said = saidOf(row.said);
  const doc = new YamlDocument({
    source: row.route,
    // An approved program's name, or for a pasted answer which chatbot the user said it came
    // from (never both: a program cannot say). Either way the note is outside words by `source`.
    ...(row.source_name
      ? { from: noLinks(row.source_name) }
      : said
        ? { from: SAID_NAMES[said] }
        : {}),
    ...(url ? { url: url.replaceAll("[", "%5B").replaceAll("]", "%5D") } : {}),
    captured: minuteOf(row.received),
    // A PDF's page count, from the check: Pompom's own number, never the PDF's metadata.
    ...(pages !== undefined ? { pages } : {}),
    // Words read from a picture: closed to a cloud model unless the screenshots setting allows
    // (docs/capture-step5-plan.md, A.8, card 2). Written by Keep only, from the check's result.
    ...(marked ? { screenshot: true } : {}),
  });
  return `---\n${doc.toString({ defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" })}---\n`;
}

/** What the checker found each part to be, from the result the row points at. */
function typesOf(q: CaptureQueue, row: Row): Map<string, PartType> {
  const types = new Map<string, PartType>();
  if (!row.result_dir) return types;
  try {
    const check = JSON.parse(
      readFileSync(join(q.root, row.id, row.result_dir, "check.json"), "utf8"),
    ) as { parts?: { file: string; type: PartType }[] };
    for (const p of check.parts ?? []) types.set(p.file, p.type);
  } catch {
    // No result: every file part is kept as a file.
  }
  return types;
}

/** A file's extension from its given name, when it is a plain one, else from its bytes. */
function extensionOf(name: string | undefined, bytes: Buffer): string {
  const picture = kindOf(bytes);
  if (picture) return `.${picture}`;
  const m = name ? /\.([A-Za-z0-9]{1,8})$/.exec(name) : null;
  const ext = m?.[1]?.toLowerCase();
  // A picture or PDF without its own ending takes one, so every check that goes by the name knows it
  // for what it is (`staysHere`, search/file-type.ts; Codex, 12 December 2026).
  const known = endingOf(bytes);
  if (known && !(ext && staysHere(`x.${ext}`))) return `.${known}`;
  // Never one the vault would read as a note or a canvas.
  if (ext && ext !== "md" && ext !== "markdown" && ext !== "canvas") return `.${ext}`;
  return ".bin";
}

interface Planned {
  /** The capture's words and links as Markdown. */
  body: string;
  /**
   * Files to add beside the note, with the line that shows each: after the words, or for a clip
   * in its own place in them (`place`, a token in the body), named by its number in the page.
   */
  files: {
    bytes: Buffer;
    ext: string;
    embed: boolean;
    place?: string;
    number?: number;
    alt?: string;
    /** Named the note's name and this (a PDF's first page: ", page 1"), not by its number. */
    suffix?: string;
  }[];
  url?: string;
  /** What Add to a note and Add to today put in, when it is less than the note's body (a PDF). */
  addBody?: string;
  /** A PDF's page count, a property of its note. */
  pages?: number;
  /** The note starts with its name as a heading (a PDF's note). */
  titled?: boolean;
  /** A clip's own properties (title, source, url, clipped), and no id, as Clip this page kept. */
  properties?: (now: number) => string;
  /** The note holds words read from a picture: it carries the screenshot mark. */
  marked?: boolean;
  /**
   * What the files are named when added to a note or to today, where the mark does not go: never
   * a name read from a picture, so no read word reaches an unmarked note (plan, part A item 6).
   */
  neutral?: string;
}

/** A file's place token left in the words: never written, since it would lose the picture. */
function leftPlace(plan: Planned, text: string) {
  for (const f of plan.files)
    if (f.place !== undefined && text.includes(f.place))
      throw new Error("A picture's place was left in the capture");
}

/**
 * A kept or added capture's pictures' words into the text store (docs/capture-step5-plan.md, merge
 * 1), from what its check read, under the hash of the bytes kept: so the quotation check covers a
 * private picture's words wherever the picture goes, even added to a note without them. Never
 * throws: the note is kept either way.
 */
export function storeKeptPictures(store: PdfStore, q: CaptureQueue, row: Row, dir: string): number {
  if (row.kind === "clip" || !row.result_dir) return 0;
  let stored = 0;
  try {
    const types = typesOf(q, row);
    const parts = JSON.parse(readFileSync(join(dir, PARTS_FILE), "utf8")) as Part[];
    for (const p of parts) {
      if (types.get(p.file) !== "picture" || /[/\\]/.test(p.file) || p.file.startsWith("."))
        continue;
      try {
        const seen = pictureRead(join(dir, row.result_dir), p.file);
        const text = seen ? pictureWords(seen) : "";
        // A reading cut short is stored even with no words yet (an animated picture's blank first
        // frame), so it holds cloud questions; nothing is stored for a picture with nothing read
        // in full, or not read at all.
        if (!seen || seen.why === "icon" || (!text && (seen.full || seen.why !== "partly")))
          continue;
        const bytes = readFileSync(join(dir, p.file));
        const raw = pictureRawWords(seen);
        store.putPicture(sha256(bytes), {
          reader: READ_VERSION,
          bytes: bytes.length,
          text,
          complete: seen.full,
          ...(raw ? { check: raw } : {}),
          ...(seen.laterFramesOnly ? { why: "frames" as const } : {}),
        });
        stored++;
      } catch {
        // Left to the background job (merge 2).
      }
    }
  } catch {
    // No parts or no result: nothing to store.
  }
  return stored;
}

/**
 * A kept capture's PDFs into the PDF text store, from what its check read (1b plan, section 3,
 * Keep), so a kept PDF is searchable at once and never read twice: under the hash of the bytes
 * kept, by the reader that read them. Only what the store does not have at that reader already;
 * the job reads whatever this leaves. Never throws: the note is kept either way.
 */
export function storeKeptPdfs(store: PdfStore, q: CaptureQueue, row: Row, dir: string): number {
  if (row.kind === "clip" || !row.result_dir) return 0;
  let stored = 0;
  try {
    const types = typesOf(q, row);
    const parts = JSON.parse(readFileSync(join(dir, PARTS_FILE), "utf8")) as Part[];
    for (const p of parts) {
      if (types.get(p.file) !== "pdf" || /[/\\]/.test(p.file) || p.file.startsWith(".")) continue;
      try {
        const v = JSON.parse(
          readFileSync(join(dir, row.result_dir, pdfTextFile(p.file)), "utf8"),
        ) as Record<string, unknown>;
        const facts = pdfFactsOf({ pages: v.count, notRead: v.notRead });
        if (v.reader !== PDF_READER_VERSION || !facts || typeof v.check !== "string") continue;
        if (!Array.isArray(v.pages)) continue;
        const text = (v.pages as unknown[]).filter(
          (x): x is PdfPageText =>
            !!x &&
            typeof x === "object" &&
            Number.isInteger((x as PdfPageText).n) &&
            typeof (x as PdfPageText).text === "string" &&
            (x as PdfPageText).text.length > 0,
        );
        const readVersion = Number.isSafeInteger(v.readVersion) ? (v.readVersion as number) : 0;
        const hash = sha256(readFileSync(join(dir, p.file)));
        const known = store.get(hash);
        // What the store has is as good: as new a reader, its scanned pages no less read.
        if (
          known &&
          known.reader >= PDF_READER_VERSION &&
          known.readVersion >= readVersion &&
          (known.complete || facts.notRead.some((r) => r.why === "scanned"))
        ) {
          store.seen([hash]);
          continue;
        }
        const t = { pages: facts.pages, notRead: facts.notRead, check: v.check };
        if (
          store.put(hash, PDF_READER_VERSION, {
            ...t,
            text: text.map(({ n, text, picture }) => ({
              n,
              text,
              ...(picture ? { picture } : {}),
            })),
            ...(readVersion > 0 ? { readVersion } : {}),
          })
        )
          stored++;
      } catch {
        // This PDF is left to the job.
      }
    }
  } catch {
    // Left to the job.
  }
  return stored;
}

/** What a capture keeps, read from its folder: nothing captured is run or followed (rule 9). */
function planOf(q: CaptureQueue, row: Row, o: { fullAddress?: boolean }): Planned {
  if (row.kind === "clip") {
    const c = clipPlan(q, row, o);
    return {
      body: c.body,
      files: c.files.map((f) => ({ ...f, embed: true })),
      url: c.url,
      properties: c.properties,
    };
  }
  const dir = join(q.root, row.id);
  const parts = JSON.parse(readFileSync(join(dir, PARTS_FILE), "utf8")) as Part[];
  const types = typesOf(q, row);
  const bodies: string[] = [];
  /** What Add to a note puts in: a PDF's few lines, every other part as it keeps. */
  const adds: string[] = [];
  const both = (b: string) => {
    bodies.push(b);
    adds.push(b);
  };
  const files: Planned["files"] = [];
  let url: string | undefined;
  let pages: number | undefined;
  const pdfs: {
    at: number;
    file: string;
    name: string | undefined;
    bytes: Buffer;
    filesAt: number;
  }[] = [];
  let marked = false;
  let neutral: string | undefined;
  for (const p of parts) {
    if (p.file.includes("/") || p.file.includes("\\") || p.file.startsWith("."))
      throw new Error("A part's name is not a file in the capture");
    const bytes = readFileSync(join(dir, p.file));
    if (p.as === "link") {
      url = keptAddress(bytes.toString("utf8").trim(), o.fullAddress === true);
      both(`<${url.replaceAll("<", "%3C").replaceAll(">", "%3E")}>`);
    } else if (
      p.as === "text" ||
      (types.get(p.file) === "text" && textAsBody(p.name, bytes.length))
    ) {
      both(asBody(new TextDecoder("utf-8").decode(bytes)).trimEnd());
    } else if (types.get(p.file) === "text") {
      // A CSV, JSON, code or a large text: kept as its file, its first lines shown fenced, so
      // none of it becomes Markdown (part D). The check read all of it.
      const place = `pompom-file-${randomId(16)}`;
      files.push({ bytes, ext: extensionOf(p.name, bytes), embed: false, place });
      both(`${place}\n\n${firstLinesFenced(new TextDecoder("utf-8").decode(bytes))}`);
    } else if (types.get(p.file) === "other") {
      // A kind Pompom does not read: linked, with one line saying what it is (part D).
      const place = `pompom-file-${randomId(16)}`;
      files.push({ bytes, ext: extensionOf(p.name, bytes), embed: false, place });
      const kind = kindInWords(bytes, p.name);
      const said = `${kind.charAt(0).toUpperCase()}${kind.slice(1)}, ${sizeInWords(bytes.length)}, not read by Pompom.`;
      both(`${place}\n\n${literal(said)}`);
    } else if (types.get(p.file) === "pdf" && row.result_dir) {
      // Planned once the rest of the note is known, so every PDF's text shares what is left.
      pdfs.push({ at: bodies.length, file: p.file, name: p.name, bytes, filesAt: files.length });
      bodies.push("");
      adds.push("");
    } else if (types.get(p.file) === "picture" && row.result_dir) {
      // A picture read by Pompom Read: the picture, then its words folded under it, in the note
      // it keeps; Add to a note and Add to today take the picture only (card 3 not yet answered:
      // as step 4 has it), its text staying with the capture's check.
      const seen = pictureRead(join(dir, row.result_dir), p.file);
      const words = seen ? pictureWords(seen) : "";
      const ext = extensionOf(p.name, bytes);
      const embed = kindOf(bytes) !== null;
      if (!words) {
        files.push({ bytes, ext, embed });
        continue;
      }
      const place = `pompom-file-${randomId(16)}`;
      files.push({ bytes, ext, embed, place });
      const around = bodies.reduce((n, b) => n + Buffer.byteLength(b) + 2, 1024);
      bodies.push(`${place}\n\n${pictureCallout(words, around)}`);
      adds.push(place);
      marked = true;
      // The file's own name as sent, else its kind and the time it came ("Screen capture 7 Nov
      // 09.31", 6 December 2026).
      neutral ??=
        p.name?.replace(/\.[^.]{1,8}$/, "").trim() ||
        kindDatedName(captureKind(kindOfRow(row)), new Date(row.received));
    } else files.push({ bytes, ext: extensionOf(p.name, bytes), embed: kindOf(bytes) !== null });
  }
  if (pdfs.length > 0 && row.result_dir) {
    // The note stays under 60 KB with all its parts: what the other parts leave is shared out.
    const rest = bodies.reduce((s, b) => s + Buffer.byteLength(b) + 2, 1024);
    const share = Math.max(0, NOTE_MOST - rest) / pdfs.length;
    const around = Math.ceil(NOTE_MOST - share);
    const plans = pdfs.map((d) =>
      pdfPlan(join(dir, row.result_dir as string), d.file, d.bytes, row, around),
    );
    // Inserted from the last, so each part's place among the files is the one it had.
    for (let i = pdfs.length - 1; i >= 0; i--) {
      const d = pdfs[i] as (typeof pdfs)[number];
      const pdf = plans[i] as (typeof plans)[number];
      bodies[d.at] = pdf.body;
      adds[d.at] = pdf.addBody;
      files.splice(d.filesAt, 0, ...pdf.files);
      // Pages read from a picture of them: screenshot text, so the note is marked, and what goes
      // where the mark does not is named by the file as sent (plan, part A items 6 to 8).
      if (pdf.marked) {
        marked = true;
        neutral = d.name?.replace(/\.pdf$/i, "").trim() || neutral || "PDF";
      }
    }
    pages = plans.find((x) => x.pages !== undefined)?.pages;
  }
  return {
    body: bodies.filter(Boolean).join("\n\n"),
    files,
    ...(url ? { url } : {}),
    ...(pages !== undefined || marked
      ? { titled: true, addBody: [...adds].filter(Boolean).join("\n\n") }
      : {}),
    ...(pages !== undefined ? { pages } : {}),
    ...(marked ? { marked, ...(neutral ? { neutral } : {}) } : {}),
  };
}

/**
 * A PDF's part of a note (part B): its first page's picture and the PDF in their places, the
 * excerpt, the link with its page count, and the folded text. Read from the check's own result,
 * never from the PDF again.
 */
function pdfPlan(
  result: string,
  part: string,
  bytes: Buffer,
  row: Row,
  around: number,
): { body: string; addBody: string; files: Planned["files"]; pages?: number; marked: boolean } {
  let pages: PdfPageText[] = [];
  try {
    const v = JSON.parse(readFileSync(join(result, pdfTextFile(part)), "utf8")) as {
      pages?: unknown;
    };
    if (Array.isArray(v.pages))
      pages = v.pages.filter(
        (x): x is PdfPageText =>
          !!x &&
          typeof x === "object" &&
          Number.isInteger((x as PdfPageText).n) &&
          typeof (x as PdfPageText).text === "string",
      );
  } catch {
    // No text published: the note has the PDF and what its facts say.
  }
  let count = pages.length;
  // This PDF's own facts, from the check's record of each part: the capture's facts hold only the
  // first PDF's, so a second PDF would take its page count.
  let facts: ReturnType<typeof pdfFactsOf>;
  try {
    const checked = (
      JSON.parse(readFileSync(join(result, "check.json"), "utf8")) as {
        parts?: unknown;
      }
    ).parts;
    const mine = Array.isArray(checked)
      ? (checked as { file?: unknown; pdf?: unknown }[]).find((c) => c?.file === part)
      : undefined;
    facts = pdfFactsOf(mine?.pdf);
  } catch {
    // No record of the parts: the capture's facts, as before.
  }
  try {
    facts ??= pdfFactsOf((JSON.parse(row.facts ?? "{}") as { pdf?: unknown }).pdf);
  } catch {
    // The pages read.
  }
  if (facts) count = facts.pages;
  const files: Planned["files"] = [];
  const picturePlace = `pompom-pdf-picture-${randomId(16)}`;
  const linkPlace = `pompom-pdf-link-${randomId(16)}`;
  let picture: Buffer | null = null;
  try {
    const png = readFileSync(join(result, pdfPictureFile(part)));
    if (kindOf(png) === "png") picture = png;
  } catch {
    // Not drawn: the note has no picture.
  }
  if (picture)
    files.push({
      bytes: picture,
      ext: ".png",
      embed: true,
      place: picturePlace,
      suffix: ", page 1",
    });
  files.push({ bytes, ext: ".pdf", embed: false, place: linkPlace, suffix: "" });
  const { excerpt, ownExcerpt, text } = pdfNoteParts(pages, { title: row.title, count, around });
  const marked = pages.some((p) => p.picture === true) || (facts?.picture?.length ?? 0) > 0;
  // A PDF that could not be opened has no count to give: the link says nothing of pages.
  const link =
    count > 0 ? `${linkPlace} · ${count === 1 ? "1 page" : `${count} pages`}` : linkPlace;
  const head = [picture ? picturePlace : "", excerpt, link];
  return {
    body: [...head, text].filter(Boolean).join("\n\n"),
    // Added to a note or to today, where the mark does not go: an excerpt from the PDF's own text
    // only, never from a page read from a picture (card 3's rule, plan part A item 7).
    addBody: [picture ? picturePlace : "", ownExcerpt, link].filter(Boolean).join("\n\n"),
    files,
    ...(count > 0 ? { pages: count } : {}),
    marked,
  };
}

/** The ops of one attempt, and the note they keep to. */
function opsOf(
  vault: Vault,
  writer: VaultWriter,
  row: Row,
  plan: Planned,
  to: Destination,
  priv: boolean,
  now: number,
  sees: boolean,
): { ops: ChangeOp[]; path: string; guard?: string; private: boolean; hash: string } {
  const typed = (to.to === "inbox" || to.to === "private") && to.name?.trim();
  const adding = to.to === "note" || to.to === "today";
  const name = safeName(typed || (adding && plan.neutral) || row.title);
  const taken = new Set<string>();
  const ops: ChangeOp[] = [];
  /** The files' embeds, those after the words; a clip's are put in their places in `body`. */
  let body = adding ? (plan.addBody ?? plan.body) : plan.body;
  const attachments = (root: string) =>
    plan.files.flatMap((f, i) => {
      const path = freePath(
        vault,
        `${root}Attachments`,
        f.suffix !== undefined
          ? `${name}${f.suffix}`
          : f.number !== undefined
            ? `${name} ${f.number}`
            : plan.files.length === 1
              ? name
              : `${name} ${i + 1}`,
        f.ext,
        taken,
      );
      taken.add(path.toLowerCase());
      ops.push({ op: "create", path, content: f.bytes });
      // The whole path, so a private capture's file never resolves to a public one's name.
      const shown = f.embed ? `![[${path}${f.alt ? `|${f.alt}` : ""}]]` : `[[${path}]]`;
      if (f.place === undefined) return [shown];
      body = body.replace(f.place, () => shown);
      return [];
    });
  if (to.to === "inbox" || to.to === "private") {
    // Keep private goes to the chosen folder only when it is private already; a public one
    // chosen before is let go of for Private/Inbox.
    const folder =
      to.to === "private"
        ? to.folder !== undefined && inPrivateFolder(to.folder)
          ? to.folder
          : "Private/Inbox"
        : (to.folder ?? (priv ? "Private/Inbox" : "Inbox"));
    if (priv && !inPrivateFolder(folder)) throw new CommandError("refused", PRIVATE_FOLDER_ONLY);
    const path = freePath(vault, folder, name, ".md", taken);
    taken.add(path.toLowerCase());
    const noteText = (shown: string[]) => {
      const heading = plan.titled ? `# ${literal(noLinks(name))}` : "";
      const all = [heading, body, ...shown].filter(Boolean).join("\n\n");
      return plan.properties
        ? `${plan.properties(now)}\n${all}\n`
        : `${properties(row, plan.url, plan.pages, plan.marked)}\n${all}\n`;
    };
    // Private by its folder or by a private tag in its words: its files then go in Private too.
    const policy = readPolicy(vault);
    const notePrivate = priv || classifyNote(path, noteText([]), policy) !== "public";
    if (!sees && notePrivate) throw new CommandError("refused", NOT_SEEN);
    const shown = attachments(notePrivate ? "Private/" : "");
    const text = plan.properties ? noteText(shown) : withNoteId(noteText(shown)).text;
    leftPlace(plan, text);
    ops.unshift({ op: "create", path, content: text });
    return {
      ops,
      path,
      guard: guardOf(policy),
      private: notePrivate,
      hash: sha256(Buffer.from(text)),
    };
  }
  // Add to a note, or to today's note (made if missing, as the daily note is).
  const path = to.to === "today" ? dailyPathOf(dayOn(now)) : to.path;
  const said = saidOf(row.said);
  // The card's default: a private capture while today's note is not private goes to Private/Inbox,
  // nothing of it in the public day (Day-first D, decision 10a).
  if (to.to === "today" && to.privateToInbox && priv) {
    const day = writer.read(path);
    const dayText = day === null ? "" : day.toString("utf8");
    if (classifyNote(path, dayText, readPolicy(vault)) !== "private")
      return opsOf(
        vault,
        writer,
        row,
        plan,
        { to: "private", ...(to.name?.trim() ? { name: to.name } : {}) },
        priv,
        now,
        sees,
      );
  }
  if (said)
    return answerLinked(
      vault,
      writer,
      row,
      plan,
      to,
      path,
      priv,
      now,
      sees,
      (name) => `From ${SAID_NAMES[said]}: [[${name}]]`,
    );
  // A clip into the day: its page kept as a note of its own, the day gaining one line that links it
  // with its address, so the day reads as a day (Day-first D).
  if (to.to === "today" && plan.properties && plan.url) {
    const url = `<${plan.url.replaceAll("<", "%3C").replaceAll(">", "%3E")}>`;
    return answerLinked(
      vault,
      writer,
      row,
      plan,
      to,
      path,
      priv,
      now,
      sees,
      (name) => `${clockOf(now)} · [[${name}]] ${url}`,
    );
  }
  if (!/\.md$/i.test(path)) throw new CommandError("usage", "Captures are added to notes only.");
  const before = writer.read(path);
  if (before === null && to.to === "note") throw new CommandError("not_found", "No such note.");
  const text = before === null ? withNoteId("").text : before.toString("utf8");
  const policy = readPolicy(vault);
  const privacy = classifyNote(path, text, policy);
  if (!sees && privacy !== "public") throw new CommandError("refused", NOT_SEEN);
  const notePrivate = privacy === "private";
  // Judged now, under the hash the write checks: a private capture only into a private note.
  if (priv && !notePrivate) throw new CommandError("refused", PRIVATE_ONLY);
  const shown = attachments(notePrivate ? "Private/" : "");
  // The title as words only, on one line: a clip's raw page title never becomes a task, a tag or
  // a link here (rule 9; Codex, review of part F).
  // A title read from a picture never reaches a note without the mark: its neutral name instead.
  const given = to.to === "today" ? to.name?.trim() : undefined;
  const named = (given || (plan.marked ? (plan.neutral ?? "") : row.title))
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#+\s*/, "");
  // In the day, a line with its time instead of a heading, which would split the day in sections.
  const heading =
    to.to === "today"
      ? `${clockOf(now)} · ${named ? literal(noLinks(named)) : "Capture"}`
      : `## ${named ? literal(noLinks(named)) : "Capture"}`;
  // A clip added to a note says where it came from, as its own note's properties would.
  const source =
    plan.properties && plan.url
      ? `<${plan.url.replaceAll("<", "%3C").replaceAll(">", "%3E")}>`
      : "";
  const section = [heading, source, body, ...shown].filter(Boolean).join("\n\n");
  // In the note's own line endings: a note written with CRLF stays all CRLF.
  const crlf = text.includes("\r\n");
  const eol = (t: string) => (crlf ? t.replace(/\r?\n/g, "\r\n") : t);
  const sep =
    text === "" || /\r?\n\r?\n$/.test(text) ? "" : /\r?\n$/.test(text) ? eol("\n") : eol("\n\n");
  const after = `${text}${sep}${eol(section)}${eol("\n")}`;
  leftPlace(plan, section);
  ops.unshift(
    before === null
      ? { op: "create", path, content: after }
      : { op: "write", path, content: after, expected: sha256(before) },
  );
  return {
    ops,
    path,
    guard: guardOf(policy),
    private: notePrivate,
    hash: sha256(Buffer.from(after)),
  };
}

/**
 * A pasted answer added to a note or to today (docs/chatbot-bridge-plan.md, section 5): never its
 * words, which would take that note's label, possibly the user's. It is kept as a note of its own,
 * labelled from outside, and the note asked for gains a link to it, in the same change, so one
 * Undo takes both away. The answer's note is private when the capture is, or when the note it is
 * added to is, so words added to a private note stay private.
 */
function answerLinked(
  vault: Vault,
  writer: VaultWriter,
  row: Row,
  plan: Planned,
  to: Destination,
  path: string,
  priv: boolean,
  now: number,
  sees: boolean,
  lineOf: (name: string) => string,
): { ops: ChangeOp[]; path: string; guard?: string; private: boolean; hash: string } {
  if (!/\.md$/i.test(path)) throw new CommandError("usage", "Captures are added to notes only.");
  const before = writer.read(path);
  if (before === null && to.to === "note") throw new CommandError("not_found", "No such note.");
  const text = before === null ? withNoteId("").text : before.toString("utf8");
  const policy = readPolicy(vault);
  const privacy = classifyNote(path, text, policy);
  if (!sees && privacy !== "public") throw new CommandError("refused", NOT_SEEN);
  const notePrivate = privacy === "private";
  if (priv && !notePrivate) throw new CommandError("refused", PRIVATE_ONLY);
  // Public only when the note it is linked from is known to be public: a note whose privacy
  // cannot be read (broken properties) keeps the answer in Private too (Codex, bridge step 3).
  const ownPrivate = priv || privacy !== "public";
  // A name given on the card for today names the page's or the answer's own note (Codex).
  const given = to.to === "today" && to.name?.trim() ? { name: to.name.trim() } : {};
  const own = opsOf(
    vault,
    writer,
    row,
    plan,
    { to: ownPrivate ? "private" : "inbox", ...given },
    ownPrivate,
    now,
    sees,
  );
  // Private by a tag in its words, into a public note: its name would show there. Refused as a
  // private capture into a public note is.
  if (own.private && privacy === "public") {
    // The card's default for today: kept in Private/Inbox instead, nothing of it in the day, as a
    // private capture is (Day-first D, decision 10a; Claude review).
    if (to.to === "today" && to.privateToInbox)
      return opsOf(vault, writer, row, plan, { to: "private", ...given }, true, now, sees);
    throw new CommandError("refused", PRIVATE_ONLY);
  }
  const name = own.path.replace(/\.md$/i, "");
  const section = lineOf(name);
  const crlf = text.includes("\r\n");
  const eol = (t: string) => (crlf ? t.replace(/\r?\n/g, "\r\n") : t);
  const sep =
    text === "" || /\r?\n\r?\n$/.test(text) ? "" : /\r?\n$/.test(text) ? eol("\n") : eol("\n\n");
  const after = `${text}${sep}${eol(section)}${eol("\n")}`;
  // The note asked for first: recovery takes a Keep's note as its change's first Markdown file,
  // so a stop between the journal and the row names the same note (Codex, bridge step 3).
  const ops: ChangeOp[] = [
    before === null
      ? { op: "create", path, content: after }
      : { op: "write", path, content: after, expected: sha256(before) },
    ...own.ops,
  ];
  return {
    ops,
    path,
    guard: guardOf(policy),
    // Private when the answer's own note is: the capture is then private from now on, as Keep
    // private makes it (Codex's recheck: an unknown note's answer was left clear).
    private: notePrivate || own.private,
    hash: sha256(Buffer.from(after)),
  };
}

/** Why a capture cannot be kept now, in the card's words; nothing when it can. */
export function keepRefusal(row: Row | undefined): CommandError | undefined {
  if (!row || row.state === "staged" || row.state === "purging")
    return new CommandError("not_found", "No such capture.");
  if (row.state === "partly-kept") return new CommandError("conflict", WAITS_IN_HISTORY);
  if (row.state === "keeping" || row.state === "unkeeping")
    return new CommandError("conflict", "That capture is being saved already.");
  if (row.state === "kept") return new CommandError("refused", "That capture is already saved.");
  if (row.state === "let-go")
    return new CommandError("refused", "That capture was discarded. Restore it first.");
  if (row.state === "checking" || row.privacy === "checking")
    return new CommandError("refused", "This capture is still being checked.");
  return undefined;
}

/**
 * Keep a waiting capture: to `Inbox/` (or `Private/Inbox/` when it is not clear), privately, added
 * to a note or to today's note. A private capture goes only to a private note, judged at the moment
 * of writing. A name taken underneath is tried again with the next free one and a new attempt, at
 * most three times. Once the change has been asked for, only the journal says how it ended.
 */
export function keepCapture(
  q: CaptureQueue,
  vault: Vault,
  writer: VaultWriter,
  id: string,
  o: {
    to: Destination;
    author: string;
    fullAddress?: boolean;
    now?: number;
    /** False for the terminal without the Private grant: clear captures into public notes only. */
    seesPrivate?: boolean;
    /**
     * Carrying out an answer given while checking: kept only while that very answer (its text and
     * when it was given) is still the capture's, so a Cancel or a new answer that came first wins.
     */
    answer?: { at: number | null; text: string };
    /** Where a kept PDF's text goes, so it is searchable at once (1b plan, Keep). */
    pdfStore?: PdfStore;
    /**
     * Who asks may keep this capture, judged on the row as claimed, so nothing changes between the
     * judging and the Keep (the terminal without the Private grant and a clip, Hunt P).
     */
    allows?: { ok: (row: Row) => boolean; refusal: string };
  },
): Kept {
  const refusal = keepRefusal(q.get(id));
  if (refusal) throw refusal;
  const named = o.to.to === "inbox" || o.to.to === "private" ? o.to : undefined;
  if (
    (o.to.to === "note" && ("name" in o.to || "folder" in o.to)) ||
    (o.to.to === "today" && "folder" in o.to)
  )
    throw new CommandError("usage", "A name and a folder are for Keep only.");
  // Resolved again now, whatever it was when asked: a link changed meanwhile is judged as it is.
  // The terminal without the grant learns nothing of a private folder, and nothing is made.
  let to: Destination = o.to;
  if (named?.folder !== undefined)
    try {
      to = { ...named, folder: keepFolder(vault, named.folder, o.seesPrivate !== false) };
    } catch (e) {
      if (e instanceof PathError) throw new CommandError("refused", e.message);
      throw e;
    }
  const claimed = q.claim(id, ["ready"]);
  if (!claimed)
    throw new CommandError("conflict", "That capture is being saved or discarded already.");
  const gen = claimed.claim_gen;
  const dir = join(q.root, id);
  try {
    if (o.allows && !o.allows.ok(claimed)) throw new CommandError("not_found", o.allows.refusal);
    const now = o.now ?? Date.now();
    const pub = allowed(claimed, "keep-public");
    let priv = to.to === "private" || !pub;
    const sees = o.seesPrivate !== false;
    if (!sees && priv) throw new CommandError("refused", NOT_SEEN);
    const plan = planOf(q, claimed, o);
    // One not read yet goes to a private place whatever was asked: only a private place the user
    // named is their choice, which a later check that finds it clear must not undo.
    const askedPrivate =
      to.to === "private" ||
      to.to === "note" ||
      (to.to === "inbox" && to.folder !== undefined && inPrivateFolder(to.folder)) ||
      (to.to === "today" && !to.privateToInbox);
    const choice = (row: Row) =>
      row.privacy === "clear" || (row.privacy === "unread" && askedPrivate);
    /** An earlier attempt went into a private place: the capture is private from then on. */
    let chosePrivate = false;
    for (let tries = 0; ; tries++) {
      // A retry judges the capture as it is now: an attempt kept into a private place made it
      // private (chosen), and that holds even if the place has since turned public. Private status
      // is only ever gained here, never lost (Codex review of bridge-3, finding 7).
      // This Keep's own earlier choice of a private place counts, whatever keep-public says; an
      // older choice, since made public by `capture public`, does not (Codex review).
      if (tries > 0) {
        const fresh = q.get(id);
        if (chosePrivate || !fresh || !allowed(fresh, "keep-public")) priv = true;
        if (!sees && priv) throw new CommandError("refused", NOT_SEEN);
      }
      const {
        ops,
        path,
        guard,
        private: intoPrivate,
        hash,
      } = opsOf(
        vault,
        writer,
        claimed,
        plan,
        to,
        priv,
        // An answer given while checking is carried out as of when it was given: its line's time
        // and its day are that moment's, not the check's (Day-first D, Claude review).
        o.answer?.at ?? now,
        sees,
      );
      // Today's default sends a private capture to Private/Inbox when the day is public: checked too.
      if (
        (priv || intoPrivate) &&
        (to.to === "inbox" ||
          to.to === "private" ||
          (to.to === "today" && to.privateToInbox && inPrivateFolder(path)))
      )
        if (!ops.every((op) => "path" in op && inPrivateFolder(op.path)))
          throw new Error("A private capture must go in Private");
      // Step 1: keeping, with a new attempt and what the journal is now.
      const recordsId = writer.records.recordsId();
      const high = writer.records.highestChangeId();
      let attempt = 0;
      const marked = q.holding(id, gen, claimed.revision, (row) => {
        if (row.state !== "ready") return false;
        // The answer this Keep carries out is still there, on a retry too: an attempt that made nothing
        // put it back, so one gone now was cancelled, or answered otherwise, since.
        if (
          o.answer !== undefined &&
          (row.pending_answer !== o.answer.text || row.pending_at !== o.answer.at)
        )
          return false;
        attempt = row.attempt + 1;
        // Kept into a private place: the capture is private from now on, by the user's choice, so the
        // terminal without the grant no longer sees it, kept or after an Undo.
        const reasons = JSON.parse(row.reasons) as string[];
        // One not read yet stays unread, and is private once a check can read it.
        const chosen = intoPrivate && choice(row);
        if (chosen && !reasons.includes("chosen")) reasons.push("chosen");
        q.db
          .prepare(
            `update captures set state = 'keeping', attempt = ?, records_id = ?, journal_high = ?,
               note_path = ?, reasons = ?, pending_answer = null, pending_rev = null,
               pending_at = null, back = null,
               pending_checked_at = case when pending_answer is not null
                 then coalesce(pending_checked_at, pending_at) else null end,
               privacy = case when ? then 'private' else privacy end,
               public_rev = case when ? then null else public_rev end
             where id = ?`,
          )
          // Any Keep into a private place takes back an earlier `capture public`, so an Undo or a
          // retry never finds it fit to keep publicly (Claude and Codex reviews).
          .run(
            attempt,
            recordsId,
            high,
            path,
            JSON.stringify(reasons),
            chosen && row.privacy === "clear" ? 1 : 0,
            intoPrivate ? 1 : 0,
            id,
          );
        return true;
      });
      if (!marked) throw new CommandError("conflict", "That capture is no longer yours to keep.");
      if (intoPrivate) chosePrivate = true;
      // The choice kept beside the capture too, so a rebuilt queue never forgets it.
      if (intoPrivate && choice(claimed)) writePrivateFile(join(dir, CHOSEN_FILE), "");
      const key = keyOf(id, claimed.revision, attempt);
      // Step 2: the change, fenced: still keeping, under this claim and attempt, and the privacy
      // settings the destination was judged under.
      let done: { id: number; durable: boolean } | undefined;
      let failure: unknown;
      try {
        if (!q.renew(id, gen))
          throw new CommandError("conflict", "That capture is no longer yours to keep.");
        done = writer.change({
          kind: "capture",
          key,
          author: o.author,
          // A capture's name is shown in History; one not clear, or kept into a private place
          // (private from now on by that choice), is never named here, since a change's reason
          // can reach the server's log (a change set aside at start).
          reason:
            !priv && !intoPrivate
              ? `Saved ${
                  (plan.marked && (to.to === "note" || to.to === "today")
                    ? plan.neutral
                    : claimed.title) || "a capture"
                }`
              : "Saved a private capture",
          ops,
          ...(guard ? { guard } : {}),
          precondition: () => {
            const row = q.tx(() => q.get(id));
            if (row?.state !== "keeping" || row.claim_gen !== gen || row.attempt !== attempt)
              return false;
            return !guard || guardOf(readPolicy(vault)) === guard;
          },
        });
      } catch (e) {
        failure = e;
      }
      if (failure !== undefined) {
        // Only the journal says how it ended, never the error.
        const c = writer.changeKeyed(key);
        if (c?.state === "done") done = { id: c.id, durable: true };
        else if (c?.state === "needs-you") {
          q.holding(id, gen, claimed.revision, () =>
            q.db
              .prepare("update captures set state = 'partly-kept', change_id = ? where id = ?")
              .run(c.id, id),
          );
          throw failure;
        } else if (c && c.state !== "reversed")
          throw failure; // Not terminal: settled later.
        else {
          // Nothing landed: ready again, with a Keep once checked's answer put back in the same
          // step, so a refusal on the retry still leaves its question and a Cancel meanwhile
          // still finds the answer to cancel (Codex review and recheck).
          q.holding(id, gen, claimed.revision, () =>
            q.db
              .prepare(
                `update captures set state = 'ready', note_path = null, records_id = null,
                   journal_high = null,
                   pending_answer = coalesce(pending_answer, ?),
                   pending_rev = case when pending_answer is null and ? is not null then ?
                     else pending_rev end,
                   pending_at = case when pending_answer is null and ? is not null then ?
                     else pending_at end
                 where id = ? and state = 'keeping'`,
              )
              .run(
                o.answer?.text ?? null,
                o.answer?.text ?? null,
                claimed.revision,
                o.answer?.text ?? null,
                o.answer?.at ?? null,
                id,
              ),
          );
          // A name taken underneath: the next free one, under the claim still held.
          if (failure instanceof WriteConflict && tries < RETRIES) continue;
          throw failure;
        }
      }
      if (!done) throw new Error("The change was neither made nor refused");
      if (!done.durable)
        // Made, but not yet sure to last: the journal finishes it, and the next start settles it.
        return { id, state: "keeping", path, private: intoPrivate, changeId: done.id, hash };
      // The PDFs' text into the store while the folder is still where it was read.
      if (o.pdfStore) {
        storeKeptPdfs(o.pdfStore, q, claimed, dir);
        storeKeptPictures(o.pdfStore, q, claimed, dir);
      }
      // Step 3: the folder into kept/, for the 24 hours Undo has.
      const home = join(q.root, "kept", id);
      // Already there when recovery settled it after this claim lapsed.
      // Fenced: a keeper whose queue was rebuilt meanwhile moves nothing (the capture is
      // waiting again in its place). Nor does one whose claim lapsed: recovery has moved it, and the
      // user may have undone the Keep since, so the folder is where the capture waits.
      q.fenced(() => {
        const row = q.get(id);
        if (row?.state !== "keeping" || row.claim_gen !== gen) return;
        if (existsSync(dir) || !existsSync(home)) {
          renameSync(dir, home);
          flushDir(join(q.root, "kept"));
        }
      });
      // Step 4: kept. If the claim lapsed meanwhile, recovery has settled it
      // by the same journal: the change was made either way.
      const changeId = done.id;
      const held = q.holding(id, gen, claimed.revision, () =>
        q.db
          .prepare(
            `update captures set state = 'kept', change_id = ?, decided = ?, note_path = ?,
               pending_answer = null, pending_rev = null, pending_at = null, pending_checked_at = null
             where id = ?`,
          )
          .run(changeId, Date.now(), path, id),
      );
      // Settled by recovery, then undone by the user before this Keep went on: not kept.
      if (held === false && writer.changeKeyed(key)?.state === "reversed")
        throw new CommandError("conflict", "That save has been undone since.");
      return { id, state: "kept", path, private: intoPrivate, changeId, hash };
    }
  } finally {
    q.release(id, gen);
  }
}

/** A Keep given while the capture is being checked, carried out when the check ends. */
export interface Answer {
  to: Destination;
  fullAddress?: boolean;
  seesPrivate?: boolean;
  /** It turned private, so it was not kept: it waits for the user's word, with its name, on the card. */
  asking?: true;
  /**
   * Given in a tab with today's note open (Day-first D): once checked, that tab carries it out
   * under the open day's hold (`capture keep --carry-out`), so nothing is written under the typing;
   * the server carries it out itself only if the tab has not within a short while.
   */
  byTab?: true;
}

/** An answer left longer than this after its check ends returns to the tray. */
export const PENDING_MS = 60 * 60_000;

/**
 * Keep once checked (`--when-checked`): the answer recorded for the current revision while the
 * capture is being checked, and "pending" returned; "now" when it is already waiting, to keep at
 * once. A new revision, or an hour passing after the check, brings it back to the tray.
 */
export function keepWhenChecked(
  q: CaptureQueue,
  id: string,
  answer: Answer,
  now = Date.now(),
): "pending" | "now" {
  return q.tx(() => {
    const row = q.get(id);
    // Only one waiting for an answer: one discarded while its check goes on waits for Put back, and
    // one being removed is gone.
    const checking =
      row?.state === "checking" || (row?.state === "ready" && row.privacy === "checking");
    if (!checking) {
      const refusal = keepRefusal(row);
      if (refusal) throw refusal;
      return "now";
    }
    q.db
      .prepare(
        "update captures set pending_answer = ?, pending_rev = ?, pending_at = ?, pending_checked_at = null, back = null where id = ?",
      )
      .run(JSON.stringify(answer), row.revision, now, id);
    return "pending";
  });
}

/** What became of an answer carried out once checked. */
export type Carried = Kept | { id: string; state: "turned-private" } | null;

/**
 * Carry out the answer a capture's check was waiting for (the server's checker tells the main
 * thread, recovery finds one left, or the waiting CLI runs it): only for the revision it was given
 * for and within the hour. The answer stays recorded until Keep has taken it (cleared once the
 * capture is kept, or refused for good), so a stop part way never loses it, and the capture's
 * claim makes it happen once at most. If the check made the capture private and the answer was
 * Keep with no destination, nothing is kept: the capture says it turned private and the card asks
 * again. Null when there was nothing to carry out now.
 */
export function carryOut(
  q: CaptureQueue,
  vault: Vault,
  writer: VaultWriter,
  id: string,
  o: {
    author: string;
    now?: number;
    pdfStore?: PdfStore;
    /** Carry out an answer a tab said it would carry out (`byTab`): the tab, or its time is up. */
    force?: boolean;
  },
): Carried {
  const now = o.now ?? Date.now();
  let at: number | null = null;
  let raw = "";
  /** The answer read here cleared, and only that one (a newer one given meanwhile stays). */
  const clear = (back: Row["back"] = null) =>
    q.tx(() =>
      q.db
        .prepare(
          `update captures set pending_answer = null, pending_rev = null, pending_at = null,
             pending_checked_at = null, back = ?, first_seen = case when ? is not null then null else first_seen end
             where id = ? and pending_at is ? and pending_answer = ?`,
        )
        .run(back, back, id, at, raw),
    );
  const answer = q.tx((): Answer | null | "wait" => {
    const row = q.get(id);
    if (!row || row.pending_answer === null) return null;
    at = row.pending_at;
    raw = row.pending_answer;
    let parsed: Answer | null = null;
    try {
      parsed = JSON.parse(row.pending_answer) as Answer;
    } catch {
      parsed = null;
    }
    // A question waiting for the user is never carried out, and does not lapse by the hour. A check
    // again that finds the capture clear withdraws it where its result is published (queue.ts
    // publishResult, decision 36), so it is no longer asking here.
    const asking = parsed?.asking === true;
    const checking = row.state === "checking" || row.privacy === "checking";
    const current =
      row.pending_rev === row.revision &&
      (asking || checking || now - (row.pending_checked_at ?? row.pending_at ?? 0) <= PENDING_MS);
    if (current && asking && (row.state === "ready" || row.state === "checking")) return "wait";
    if (current && (row.state === "checking" || row.privacy === "checking")) return "wait";
    // A Keep under way (this answer's, cut short) is settled by recovery first.
    if (current && (row.state === "keeping" || row.state === "unkeeping")) return "wait";
    // The tab that asked carries it out under its open day's hold; left for it a while.
    if (current && parsed?.byTab && !o.force && row.state === "ready") return "wait";
    if (!current || row.state !== "ready" || !parsed) {
      clear(row.pending_rev !== row.revision ? "changed" : !current ? "expired" : "failed");
      return null;
    }
    return parsed;
  });
  if (answer === null || answer === "wait") return null;
  /**
   * It turned private: not kept, and the answer kept as a question for the user, with its name, for
   * this revision only (`capture list` shows it as `asking`).
   */
  const turned = () => {
    q.tx(() => {
      const row = q.get(id);
      if (!row || row.pending_at !== at) return;
      const reasons = JSON.parse(row.reasons) as string[];
      if (!reasons.includes("turned-private")) reasons.push("turned-private");
      q.db
        .prepare(
          "update captures set reasons = ?, pending_answer = ?, first_seen = null where id = ?",
        )
        .run(JSON.stringify(reasons), JSON.stringify({ ...answer, asking: true }), id);
    });
    return { id, state: "turned-private" as const };
  };
  const row = q.get(id);
  // Keep into a public place asks again (it would go to Private/Inbox, not where the user said); Keep
  // into a private folder goes ahead without asking, as the user chose; a note or today's note is
  // judged by Keep itself, which takes a private one.
  if (
    row &&
    answer.to.to === "inbox" &&
    !allowed(row, "keep-public") &&
    !(answer.to.folder !== undefined && inPrivateFolder(answer.to.folder))
  )
    return turned();
  try {
    const kept = keepCapture(q, vault, writer, id, {
      to: answer.to,
      author: o.author,
      now,
      answer: { at, text: raw },
      ...(o.pdfStore ? { pdfStore: o.pdfStore } : {}),
      ...(answer.fullAddress ? { fullAddress: true } : {}),
      ...(answer.seesPrivate === false ? { seesPrivate: false } : {}),
    });
    clear();
    return kept;
  } catch (e) {
    // Added to a note that is public: the same question as turning private.
    if (
      e instanceof CommandError &&
      (e.message === PRIVATE_ONLY || e.message === PRIVATE_FOLDER_ONLY)
    )
      return turned();
    // Another holder has the capture now (another process carrying it out, or the user): its answer
    // stays for whichever finishes.
    const state = q.get(id)?.state;
    if (
      e instanceof CommandError &&
      e.code === "conflict" &&
      (state === "ready" || state === "keeping" || state === "unkeeping")
    )
      return null;
    clear("failed");
    throw e;
  }
}

/** Waiting captures whose Keep once checked is due (a stop came before it was carried out). */
export function pendingDue(q: CaptureQueue): string[] {
  return (
    q.db
      .prepare(
        `select id from captures where state = 'ready' and privacy != 'checking'
           and pending_answer is not null
           and (${ASKING_SQL} is null or pending_rev is not revision)`,
      )
      .all() as { id: string }[]
  ).map((r) => r.id);
}

/**
 * Cancel a Keep given while checking, or the question a turned-private one left (the card's
 * Cancel and Not now, `capture cancel`): atomically, so a check that has started keeping it
 * answers "Already being kept" and the card shows the Keep's result instead. True when an answer
 * was cleared.
 */
export function cancelKeep(q: CaptureQueue, id: string, o: { scoped?: boolean } = {}): boolean {
  return q.tx(() => {
    const row = q.get(id);
    // The terminal without the grant: a capture it may not see is no capture at all.
    if (
      !row ||
      row.state === "staged" ||
      row.state === "purging" ||
      (o.scoped && !(row.state !== "checking" && row.privacy === "clear" && !unread(row)))
    )
      throw new CommandError("not_found", "No such capture.");
    if (
      row.state === "keeping" ||
      row.state === "kept" ||
      row.state === "partly-kept" ||
      row.state === "unkeeping"
    )
      throw new CommandError("conflict", ALREADY_KEEPING);
    const cancelled = row.pending_answer !== null;
    q.db
      .prepare(
        "update captures set pending_answer = null, pending_rev = null, pending_at = null, pending_checked_at = null, back = null where id = ?",
      )
      .run(id);
    return cancelled;
  });
}

/** What became of an Undo after Keep. */
export interface Unkept {
  id: string;
  /** Back waiting; set aside for you in History; or not yet sure (settled at the next start). */
  state: "ready" | "partly-kept" | "unkeeping";
}

/**
 * Undo after Keep (`capture unkeep`, the card's Undo), under the capture's claim so it never races
 * the 24-hour purge: the row unkeeping, the folder back from kept/, the change reversed. Its outcome
 * is read from the journal, never from the error (`undoChange` throws the same conflict for
 * "changed since" and "set aside for you"): reversed is ready again; set aside is partly kept;
 * refused leaves it kept, its folder back in kept/, and the refusal reported.
 */
export function unkeepCapture(
  q: CaptureQueue,
  writer: VaultWriter,
  id: string,
  o: {
    author: string;
    /** History's Undo names the change: refused unless it is still the capture's current Keep. */
    changeId?: number;
    /**
     * Asked under the writer's lock, just before the change is reversed: false refuses the Undo
     * (the terminal without the Private grant, when a note the change touched is not public now).
     */
    mayUndo?: () => boolean;
    /** The words of that refusal. */
    refusal?: string;
  },
): Unkept {
  const before = q.get(id);
  if (!before || before.state === "staged" || before.state === "purging")
    throw new CommandError("not_found", "No such capture.");
  if (before.state === "partly-kept") throw new CommandError("conflict", WAITS_IN_HISTORY);
  if (before.state !== "kept" || before.change_id === null)
    throw new CommandError("refused", "That capture is not saved.");
  const row = q.claim(id, ["kept"]);
  if (!row || row.change_id === null)
    throw new CommandError("conflict", "That capture is being saved or discarded already.");
  const gen = row.claim_gen;
  const changeId = row.change_id;
  const key = keyOf(id, row.revision, row.attempt);
  if (o.changeId !== undefined && o.changeId !== changeId) {
    q.release(id, gen);
    throw new CommandError("conflict", "That capture has been kept again since. Look again.");
  }
  const kept = join(q.root, "kept", id);
  const home = join(q.root, id);
  const lost = () => new CommandError("conflict", "That capture is no longer yours to undo.");
  /** The row set, under the claim; false when the claim was lost meanwhile. */
  const set = (sql: string, ...params: unknown[]) =>
    q.holding(id, gen, row.revision, (r) => {
      if (r.state !== "unkeeping") return false;
      q.db.prepare(`update captures set ${sql} where id = ?`).run(...params, id);
      return true;
    }) === true;
  /** What the row says now, when this claim no longer decides it (recovery settled it). */
  const now = (): Unkept => {
    const r = q.get(id);
    if (r?.state === "ready" || r?.state === "checking") return { id, state: "ready" };
    if (r?.state === "partly-kept") return { id, state: "partly-kept" };
    throw lost();
  };
  try {
    // Step 1: unkeeping before the folder moves; recovery finds it in either place.
    if (
      !q.holding(id, gen, row.revision, () =>
        // A Keep once checked still beside it (a stop came before it was cleared) is answered
        // by this Keep, and the user's Undo now says otherwise: it is never carried out again.
        q.db
          .prepare(
            `update captures set state = 'unkeeping', pending_answer = null, pending_rev = null,
               pending_at = null where id = ?`,
          )
          .run(id),
      )
    )
      throw lost();
    // A claim that lapsed meanwhile moves nothing: recovery has kept the capture again, its folder there.
    const moved = q.moving(row, () => {
      renameSync(kept, home);
      flushDir(q.root);
    });
    // (Or undone there too, which is what was asked.)
    if (!moved) return now();
    let failure: unknown;
    let refused = false;
    try {
      if (!q.renew(id, gen)) throw lost();
      // Fenced as Keep's change is: reversed only while this claim still holds the row, asked
      // under the writer's lock, so an Undo that paused past its claim never reverses the note.
      // A Keep into a day note written in since: the block it added comes out, the rest stays.
      const day = row.note_path && dayOfPath(row.note_path) ? row.note_path : undefined;
      const rebase: Rebase | undefined = day
        ? (part) => (part.path === day ? withoutAdded(part.now, part.before, part.after) : null)
        : undefined;
      writer.undoChange(
        changeId,
        o.author,
        () => {
          const r = q.tx(() => q.get(id));
          // And the change under that number is this Keep's, in this journal: a records file
          // made anew gives numbers again, and a number alone may now be another change.
          if (
            !(r?.state === "unkeeping" && r.claim_gen === gen && writer.changeKey(changeId) === key)
          )
            return false;
          if (o.mayUndo && !o.mayUndo()) {
            refused = true;
            return false;
          }
          return true;
        },
        [],
        rebase,
      );
    } catch (e) {
      failure = e;
    }
    const c = writer.changeKeyed(key);
    if (c?.state === "reversed") {
      // The folders the note leaves empty go, as undoing a move tidies them (git keeps none).
      if (row.note_path)
        try {
          // A pasted answer linked from a note left its own note in Inbox or Private/Inbox too.
          // A clip added to today's note too (Day-first D).
          const own =
            saidOf(row.said) || row.kind === "clip" ? ["Inbox/x.md", "Private/Inbox/x.md"] : [];
          writer.tidyFolders([row.note_path, ...own]);
        } catch {
          // Left as they are: an empty folder loses nothing.
        }
      // Waiting again, its seven days from when it is next seen; checked again if it never was.
      const ok = set(
        `state = case when privacy = 'checking' then 'checking' else 'ready' end,
           change_id = null, note_path = null, records_id = null, journal_high = null,
           decided = null, first_seen = null`,
      );
      return ok ? { id, state: "ready" } : now();
    }
    if (c?.state === "needs-you") {
      const ok = set("state = 'partly-kept', change_id = ?", Number(c.id));
      return ok ? { id, state: "partly-kept" } : now();
    }
    if (c?.state === "done") {
      // Refused, the change as it was: kept again at once, the refusal reported. Only while the
      // row is still this claim's: otherwise recovery has put it right already.
      const back = q.moving(row, () => {
        if (existsSync(home)) {
          renameSync(home, kept);
          flushDir(join(q.root, "kept"));
        }
      });
      if (back) set("state = 'kept'");
      if (refused) throw new CommandError("refused", o.refusal ?? "It may not be undone here.");
      throw failure ?? new CommandError("conflict", "It could not be undone.");
    }
    // Not yet terminal: left unkeeping for the journal's own recovery and the next start.
    if (failure) throw failure;
    return { id, state: "unkeeping" };
  } finally {
    q.release(id, gen);
  }
}

/**
 * What an Undo after Keep leaves in today's note written in since (Day-first D): the note as it is
 * now, less exactly the block the Keep added, found byte for byte once, anywhere in the note. Null
 * when the block was edited, is there twice, or the Keep was not a plain addition: the Undo then
 * refuses, nothing touched. A day note the Keep made keeps its properties, which were not the user's
 * capture.
 */
export function withoutAdded(now: Buffer, before: Buffer | null, after: Buffer): Buffer | null {
  let start: number;
  let end: number;
  if (before === null) {
    const head = /^(?:\uFEFF)?---\r?\n(?:[\s\S]*?\r?\n)?---\r?\n/.exec(after.toString("utf8"));
    start = head ? Buffer.byteLength(head[0]) : 0;
    end = after.length;
  } else {
    let p = 0;
    while (p < before.length && p < after.length && before[p] === after[p]) p++;
    let q = 0;
    while (
      q < before.length - p &&
      q < after.length - p &&
      before[before.length - 1 - q] === after[after.length - 1 - q]
    )
      q++;
    if (p + q !== before.length) return null;
    start = p;
    end = after.length - q;
  }
  const added = after.subarray(start, end);
  if (added.length === 0) return null;
  // The same block was there before: the one found may be the user's older copy, not this Keep's.
  if (before?.includes(added)) return null;
  const at = savedAsUtf8(now) ? now.indexOf(added) : -1;
  if (at < 0 || now.indexOf(added, at + 1) >= 0) return null;
  const above = now.subarray(0, at);
  const below = now.subarray(at + added.length);
  // Its heading is there twice and more words follow: this may be the start of another capture's
  // block, of the same minute and name, the one asked for having been edited since.
  const heading = /^\s*((?:\d\d:\d\d · |## )[^\r\n]*)/.exec(added.toString("utf8"))?.[1];
  const lines = now.toString("utf8").split(/\r?\n/);
  if (heading && lines.filter((l) => l === heading).length > 1) {
    // A heading with ## may be the other capture's own words, so only a line with its time is a
    // block of its own for certain.
    const next = below.toString("utf8").trimStart();
    if (next !== "" && !/^\d\d:\d\d · /.test(next)) return null;
  }
  // The block taken out gives the note as it was before: nothing to set apart.
  const without = Buffer.concat([above, below]);
  if (before?.equals(without)) return without;
  // The block brought the line break under a last line that had none. With words written below it
  // since, a break of the block's own stays, or they would join that line: the properties' closing
  // dashes, say, which would open them again (Codex, 18 December 2026).
  const fileStart = at === 0 || (at === 3 && above.toString("utf8") === "\uFEFF");
  const breaks = (byte?: number) => byte === undefined || byte === 10 || byte === 13;
  const words = added.toString("latin1");
  const own = /^[\r\n]+/.exec(words)?.[0] ?? /[\r\n]+$/.exec(words)?.[0] ?? "";
  const apart = fileStart || breaks(above.at(-1)) || breaks(below[0]) ? "" : own;
  return Buffer.concat([above, Buffer.from(apart), below]);
}

/** The capture a change belongs to, by its key: its id, or undefined for any other change. */
export function captureOfKey(key: string | null): string | undefined {
  return key ? /^capture:([0-9a-z]{16}):\d+:\d+$/.exec(key)?.[1] : undefined;
}

/**
 * Settling a partly kept capture's change in History (finish it, or put it back), with the queue
 * following at once: finished is kept, its folder in kept/; put back is ready again. Only for the
 * change under the capture's exact current key; false when the change is set aside again.
 */
export function settleCaptureChange(
  q: CaptureQueue,
  writer: VaultWriter,
  id: string,
  changeId: number,
  how: "finish" | "put back",
  o: {
    author: string;
    /** Asked under the writer's lock, just before: it throws what refuses it. */
    before?: () => void;
  },
): boolean {
  const row = q.claim(id, ["partly-kept"]);
  if (!row) throw new CommandError("conflict", "That capture is being saved or discarded already.");
  const gen = row.claim_gen;
  const key = keyOf(id, row.revision, row.attempt);
  const ours = (r: Row | undefined) => r?.state === "partly-kept" && r.claim_gen === gen;
  try {
    // Fenced as Keep's change is: settled only while this claim still holds the row, and only
    // when the change asked for is the capture's current Keep, in this journal.
    const settled = writer.settleChange(changeId, how, o.author, () => {
      if (!ours(q.tx(() => q.get(id))) || writer.changeKey(changeId) !== key) return false;
      o.before?.();
      return true;
    });
    const c = writer.changeKeyed(key);
    if (c?.state === "done") {
      const home = join(q.root, "kept", id);
      // From either place: a stop between the move and the row leaves it in kept/ already.
      // Not once the claim is lost: the capture may be waiting again, undone since.
      q.moving(row, () => {
        if (!existsSync(home)) {
          renameSync(join(q.root, id), home);
          flushDir(join(q.root, "kept"));
        }
      });
      q.holding(id, gen, row.revision, () =>
        q.db
          .prepare("update captures set state = 'kept', change_id = ?, decided = ? where id = ?")
          .run(c.id, Date.now(), id),
      );
    } else if (c?.state === "reversed") {
      // Waiting again, its seven days from when it is next seen; checked again if it never was.
      q.holding(id, gen, row.revision, () =>
        q.db
          .prepare(
            `update captures set state = case when privacy = 'checking' then 'checking' else 'ready' end,
               change_id = null, note_path = null, records_id = null, journal_high = null,
               first_seen = null, pending_answer = null, pending_rev = null, pending_at = null
             where id = ?`,
          )
          .run(id),
      );
    }
    return settled;
  } finally {
    q.release(id, gen);
  }
}

/**
 * Run a Keep with the PDF text store of a cache at hand, opened for it alone and closed after; a
 * store that cannot be opened leaves the kept PDFs to the job (1b plan, Keep).
 */
export function withPdfStore<T>(cacheDir: string, run: (pdfStore?: PdfStore) => T): T {
  let store: PdfStore | undefined;
  try {
    store = PdfStore.open(cacheDir);
  } catch {
    store = undefined;
  }
  try {
    return run(store);
  } finally {
    store?.close();
  }
}
