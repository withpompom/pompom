// The capture checker's reading (docs/capture-step2-plan.md part B), in a worker thread of its own,
// never on the server's main thread: for each part, the type confirmed from its bytes (the name is
// only a hint), the text read where it can be, the private check run over all of it, and each part
// recorded as read in full or not at all. The results are written into the holder's own scratch
// folder with their manifest; the main thread publishes them. Nothing captured is ever run or
// followed (rule 9: captured content is data).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, threadId, workerData } from "node:worker_threads";
import { shapeOf } from "../markdown/picture-shape.ts";
import { NI_LABEL, NI_NUMBER, privateCheck } from "../privacy/private-check.ts";
import { isPage, pageText } from "./extract.ts";
import { addressKey } from "./fetcher.ts";
import { writeWithManifest } from "./files.ts";
import { kindInWords } from "./other-files.ts";
import { savedPageName } from "./page-title.ts";
import {
  PDF_READER_VERSION,
  type PdfFacts,
  type PdfOutcome,
  pdfWords,
  storeOnly,
} from "./pdf/pdf-capture.ts";
import { kindOf } from "./picture-bytes.ts";
import {
  type PictureOutcome,
  pictureCheckWords,
  pictureTextFile,
  READ_VERSION,
} from "./read/picture-capture.ts";

/**
 * One part of a capture as submitted: its file in the folder, how it came, and its given name.
 * A clip (part F) has three more, made by Pompom from the page it fetched, never by a program:
 * `fields`, its hidden fields' values, read for keys of a known shape only; `address`, the
 * addresses it was fetched at, one a line, read for a key in the address; `known`, a list of
 * reasons a clip staged before the queue already had (`clipped-private`). None is kept or shown.
 */
export interface Part {
  file: string;
  as: "text" | "link" | "file" | "fields" | "address" | "known";
  /** The name it was sent with: untrusted, a hint only. */
  name?: string;
}

export type PartType = "text" | "picture" | "pdf" | "other";

/** One part as the check found it; a picture with the size its header gives, when it does. */
export interface CheckedPart {
  file: string;
  type: PartType;
  read: "full" | "none";
  width?: number;
  height?: number;
  /** A PDF's page count and what of it was not read (`pdf-capture.ts`). */
  pdf?: PdfFacts;
  /** A kind Pompom does not read, in words: "a .docx file" (`other-files.ts`). */
  kind?: string;
  /** A picture read by Pompom Read: how many lines and codes it holds (none: a photo). */
  lines?: number;
}

/** The published file holding a PDF part's text by page, beside `text.txt`. */
export const pdfTextFile = (part: string) => `${part}.pages.json`;
/** The published file holding a PDF part's first page drawn, when it was. */
export const pdfPictureFile = (part: string) => `${part}.page-1.png`;

export interface CheckRequest {
  /** The capture's folder. */
  dir: string;
  /** The scratch folder to write the results into. */
  out: string;
  parts: Part[];
  /**
   * PDFs read before the worker started, by part file: the checker reads them in processes of
   * their own (pdf-reader.ts), never in this thread. A PDF part with none here is not read.
   */
  pdfs?: Record<string, PdfOutcome>;
  /**
   * Pictures read before the worker started, by part file, by Pompom Read (read/reader.ts). A
   * picture part with none here is not read (Linux, Windows, no Pompom app yet).
   */
  pictures?: Record<string, PictureOutcome>;
}

export type CheckAnswer =
  | {
      ok: true;
      reasons: string[];
      /** The proposed name, raw: the main thread makes it a safe name. */
      title: string;
      parts: CheckedPart[];
      /** The thread that read it: never the main thread's 0 when run as the checker. */
      thread: number;
    }
  | { ok: false; message: string };

/** What a file is, from its first bytes; text only if it is valid UTF-8 with no NUL. */
export function sniff(bytes: Uint8Array): PartType {
  const b = bytes;
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  const ascii = (i: number, s: string) => at(i, ...[...s].map((c) => c.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "picture";
  if (at(0, 0xff, 0xd8, 0xff)) return "picture";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "picture";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "picture";
  if (ascii(4, "ftyp") && /^(heic|heix|hevc|mif1|msf1|avif)$/.test(asciiAt(b, 8, 4)))
    return "picture";
  if (at(0, 0x42, 0x4d) && b.length > 26 && b[14] !== undefined && b[14] >= 12) return "picture";
  if (ascii(0, "II*\0") || ascii(0, "MM\0*")) return "picture";
  if (ascii(0, "%PDF-")) return "pdf";
  if (b.includes(0)) return "other";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return "text";
  } catch {
    return "other";
  }
}

/** HEIC by its bytes: an `ftyp` box naming one of HEIC's brands. */
export function isHeic(b: Uint8Array): boolean {
  return asciiAt(b, 4, 4) === "ftyp" && /^(heic|heix|mif1|msf1)$/.test(asciiAt(b, 8, 4));
}

function asciiAt(b: Uint8Array, i: number, n: number): string {
  return String.fromCharCode(...b.subarray(i, i + n));
}

/** The first heading, else the first line with words in it, from text. */
export function firstLine(text: string): string {
  const lines = text.split(/\r?\n/);
  const heading = lines.find((l) => /^#{1,6}\s+\S/.test(l));
  const line = heading ?? lines.find((l) => /\S/.test(l)) ?? "";
  return line
    .replace(/^#{1,6}\s+/, "")
    .trim()
    .slice(0, 200);
}

/** A saved web page: named so, or beginning as one does. */
function savedPage(name: string | undefined, bytes: Uint8Array): boolean {
  if (name && /\.x?html?$/i.test(name)) return true;
  // Never by its bytes when its name says Markdown or text: such a file may begin with markup and
  // keeps its own first heading (Claude review). Any other name ("index.php") is judged by them.
  if (name && /\.(md|markdown|mdx|txt|text)$/i.test(name)) return false;
  return isPage(
    "text/html",
    Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(2048, bytes.byteLength)),
  );
}

/**
 * How much of a saved page is parsed for its name: its title is at its start. A page of 24 MB of
 * tags took this worker past its memory, and V8 can then end the whole process, the server with it,
 * not only the worker (25 December 2026). What the parser makes of these bytes has a cap of its own
 * (page-title.ts, MOST_MADE). All of the page's text is still checked.
 */
const NAMED_BY = 2 * 1024 * 1024;

/**
 * Text that is a whole page's source, as sent from the terminal or a program: it opens as an HTML
 * document does. Never text that only begins with markup, which keeps its own first heading.
 */
const wholePage = (text: string) => /^\s*<(!doctype\s+html|html)\b/i.test(text.slice(0, 1024));

/** A link's proposed name: its host and path, without the scheme. */
function linkName(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 200);
  } catch {
    return url.slice(0, 200);
  }
}

/** The reasons a `known` part may carry: only what Pompom itself once found. */
const KNOWN = new Set(["clipped-private"]);

/** A clip's own parts (fields, address, known): their reasons; read in full, never words. */
function ownReasons(p: Part, bytes: Uint8Array): string[] {
  const text = new TextDecoder("utf-8").decode(bytes);
  if (p.as === "fields") return checkInPieces(text, { random: false });
  if (p.as === "address") {
    const found = new Set<string>();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const key = addressKey(line.trim());
        if (key) found.add(key);
      } catch {
        // Not an address: no key in it.
      }
    }
    return [...found];
  }
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    list = [];
  }
  return Array.isArray(list) ? list.filter((r): r is string => KNOWN.has(r)) : [];
}

/** Pieces the private check reads at a time, overlapping so nothing short is cut in two. */
const PIECE = 64 * 1024;
const OVERLAP = 1024;

/**
 * The private check over text of any length, a piece at a time: one long run read whole (25 MB of
 * one word) overflows the regular expressions' stack. Every reason the check gives is shorter than
 * the overlap, so none is missed at a seam.
 */
export function checkInPieces(text: string, o: { random?: boolean } = {}): string[] {
  const found = new Set<string>();
  for (let at = 0; at < text.length || at === 0; at += PIECE - OVERLAP) {
    for (const r of privateCheck(text.slice(at, at + PIECE), o)) found.add(r);
    if (at + PIECE >= text.length) break;
  }
  // A rule that needs its words anywhere in the text (a national insurance number and the words
  // naming one), read over the whole of it: neither expression can overflow (Codex, part F).
  if (text.length > PIECE && NI_NUMBER.test(text) && NI_LABEL.test(text)) found.add("identity");
  return [...found];
}

export function read(request: CheckRequest): CheckAnswer {
  const texts: string[] = [];
  const parts: CheckedPart[] = [];
  const own: string[] = [];
  const made = new Map<string, Uint8Array>();
  /** Words only the check reads (a PDF's metadata, fields, running heads): never in text.txt. */
  const checkOnly: string[] = [];
  let title = "";
  for (const p of request.parts) {
    if (p.file.includes("/") || p.file.includes("\\") || p.file.startsWith("."))
      return { ok: false, message: "A part's name is not a file in the capture" };
    const bytes = readFileSync(join(request.dir, p.file));
    if (p.as === "fields" || p.as === "address" || p.as === "known") {
      own.push(...ownReasons(p, bytes));
      parts.push({ file: p.file, type: "text", read: "full" });
      continue;
    }
    // A text or a link came as a string: it is text whatever it holds.
    const type: PartType = p.as === "file" ? sniff(bytes) : "text";
    const pdf = type === "pdf" ? request.pdfs?.[p.file] : undefined;
    if (pdf) {
      // Every word it holds is checked, what the note shows and what only the check reads.
      if (p.name) texts.push(p.name);
      checkOnly.push(pdf.check);
      // Its links' addresses also as a clip's address is: a key in a query or a random part.
      for (const url of pdf.urls ?? []) {
        try {
          // One reason for any of them: the card says a link in it may hold a key.
          if (addressKey(url)) own.push("link-key");
        } catch {
          // Not an address (a relative one, a note's own words): its text is checked above.
        }
      }
      const words = pdfWords(pdf.pages);
      if (words) texts.push(words);
      // With what the PDF text store takes at Keep, and the reader that read it (1b plan, Keep).
      made.set(
        pdfTextFile(p.file),
        Buffer.from(
          `${JSON.stringify({ pages: pdf.pages, reader: PDF_READER_VERSION, ...storeOnly(pdf) })}\n`,
        ),
      );
      const drawn = pdf.picture;
      if (drawn) made.set(pdfPictureFile(p.file), drawn.png);
      parts.push({
        file: p.file,
        type,
        read: pdf.full ? "full" : "none",
        ...(drawn ? { width: drawn.width, height: drawn.height } : {}),
        pdf: pdf.facts,
      });
      if (!title) title = pdf.title;
      continue;
    }
    const seen = type === "picture" ? request.pictures?.[p.file] : undefined;
    if (seen) {
      // Its words are checked as any capture's, and kept for the card and Keep beside the result.
      if (p.name) texts.push(p.name);
      const words = pictureCheckWords(seen);
      if (words) texts.push(words);
      made.set(
        pictureTextFile(p.file),
        Buffer.from(`${JSON.stringify({ ...seen, reader: READ_VERSION })}\n`),
      );
      const shape =
        seen.width && seen.height
          ? { width: seen.width, height: seen.height }
          : kindOf(bytes) !== null || isHeic(bytes)
            ? shapeOf(bytes.subarray(0, 512 * 1024))
            : null;
      parts.push({
        file: p.file,
        type,
        read: seen.full ? "full" : "none",
        ...(shape ? { width: shape.width, height: shape.height } : {}),
        lines: seen.lines.length + seen.codes.length,
      });
      // Named by its file name, never by the first words read in it: a screen capture's name is
      // the time it was taken (6 December 2026: one was titled "Captures", read off Settings).
      if (!title && p.name) title = p.name.replace(/\.[^.]{1,8}$/, "").trim();
      continue;
    }
    const read = type === "text" ? "full" : "none";
    // A picture the card can show (PNG, JPEG, GIF, WebP, HEIC), with its size from its header
    // only (nothing decodes it here): the card's box, drawn before its bytes come.
    const shape =
      type === "picture" && (kindOf(bytes) !== null || isHeic(bytes))
        ? shapeOf(bytes.subarray(0, 512 * 1024))
        : null;
    parts.push({
      file: p.file,
      type,
      read,
      ...(shape ? { width: shape.width, height: shape.height } : {}),
      ...(type === "other" || type === "pdf" ? { kind: kindInWords(bytes, p.name) } : {}),
    });
    if (p.name) texts.push(p.name);
    if (read === "full") {
      const text = new TextDecoder("utf-8").decode(bytes);
      // Checked as it came, scripts and all: a page saved from a signed-in browser can hold the
      // user's own tokens there, so its check errs safe (29 November 2026).
      texts.push(text);
      // A saved page is named by the page, never by its source's first line ("!doctype html").
      const page =
        !title && (p.as === "file" ? savedPage(p.name, bytes) : p.as === "text" && wholePage(text));
      if (page)
        title = savedPageName(
          pageText(
            "text/html",
            Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, NAMED_BY)),
          ),
          p.name ?? "",
        );
      else if (!title) title = p.as === "link" ? linkName(text.trim()) : firstLine(text);
    }
    if (!title && p.name) title = p.name.replace(/\.[^.]{1,8}$/, "").trim();
  }
  const all = texts.join("\n");
  const reasons: string[] = [
    ...new Set([...checkInPieces([all, ...checkOnly].join("\n")), ...own]),
  ];
  for (const p of parts) if (p.read !== "full") reasons.push(`unread:${p.file}`);
  writeWithManifest(
    request.out,
    new Map<string, Uint8Array>([
      ["text.txt", Buffer.from(all)],
      ["check.json", Buffer.from(`${JSON.stringify({ parts, reasons })}\n`)],
      ...made,
    ]),
  );
  return { ok: true, reasons, title, parts, thread: threadId };
}

if (parentPort && (workerData as { checker?: boolean } | undefined)?.checker) {
  let answer: CheckAnswer;
  try {
    answer = read((workerData as { request: CheckRequest }).request);
  } catch (e) {
    answer = { ok: false, message: e instanceof Error ? e.name : "failed" };
  }
  parentPort.postMessage(answer);
}
