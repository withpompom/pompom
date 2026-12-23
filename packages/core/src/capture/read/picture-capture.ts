// What the checker makes of a picture read by Pompom Read (docs/capture-step5-plan.md, part A,
// items 3 and 6): its words, line by line, then its QR codes as lines of their own; whether it was
// read in full; and a proposed name from its first line when that reads as a title. The reading is
// reader.ts's, done before the check's worker starts, as PDFs are (check.ts); this module is pure
// apart from `readPictures`, which stages each picture where the reader may read it.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { shapeOf } from "../../markdown/picture-shape.ts";
import { platform } from "../../platform/platform.ts";
import type { NotReadFormat } from "./paddle/check.ts";
import type { NotRead, PictureRead, ReadCode, ReadLine } from "./reader.ts";

/** The programs that read pictures: Apple's Vision on a Mac, PaddleOCR on Linux and Windows. */
export type ReaderName = "vision" | "paddle";

/** The reader of this machine. A text store holds one reader's readings (PdfStore.open). */
export const READER_NAME: ReaderName = platform().system === "darwin" ? "vision" : "paddle";

/**
 * The version of what each reader gives: raised whenever it changes (its models, its languages, how
 * lines are joined), so pictures in the text store are read again.
 */
const READ_VERSIONS: Record<ReaderName, number> = { vision: 1, paddle: 1 };

/** This machine's reader's version. */
export const READ_VERSION = READ_VERSIONS[READER_NAME];

/** How long a picture waits before asking a busy reader again. */
const BUSY_WAIT_MS = 200;
/** How long in all it waits for a busy reader, after which it is not read (Read again reads it). */
const BUSY_MOST_MS = 120_000;

/** A picture smaller than this on both sides (an icon) is not read: nothing in it reads as words. */
export const SMALLEST_SIDE = 32;

/** A picture as the checker hands it to the check and publishes it. */
export interface PictureOutcome {
  /** Read in full: every word Vision found is here. */
  full: boolean;
  /** Why not, when not. `partly` is an animated picture's later frames or text past 1 MB. */
  why?: NotRead | "partly" | "icon";
  /** A kind of picture Pompom does not read here (Linux and Windows), for the card to name. */
  format?: NotReadFormat;
  /** Read whole but for an animated picture's later frames, which can never be read. */
  laterFramesOnly?: boolean;
  lines: ReadLine[];
  codes: ReadCode[];
  width?: number;
  height?: number;
}

/** The published file holding a picture part's read lines, beside `text.txt`. */
export const pictureTextFile = (part: string) => `${part}.read.json`;

/** A picture part's read text, from its check's result folder; null when it was not read. */
export function pictureRead(result: string, part: string): PictureOutcome | null {
  try {
    const v = JSON.parse(
      readFileSync(join(result, pictureTextFile(part)), "utf8"),
    ) as PictureOutcome;
    return Array.isArray(v.lines) && Array.isArray(v.codes) ? v : null;
  } catch {
    return null;
  }
}

const FORMAT_NAME: Record<NotReadFormat, string> = {
  svg: "SVG",
  avif: "AVIF",
  heic: "HEIC",
  bmp: "BMP",
};

/**
 * Why a picture's text was not read, in the card's words; null when it was read in full. `seen`
 * is its published reading (none: no reader ran); `reader` whether Pompom Read is on this computer.
 */
export function pictureNotReadWords(
  seen: PictureOutcome | null,
  o: { platform: NodeJS.Platform; reader: boolean; why?: string | null },
): string | null {
  if (seen?.full) return null;
  switch (seen?.why) {
    case "time":
    case "later":
      return "Reading the text in the picture took too long";
    case "too-large":
      return "The picture is too large to read";
    case "partly":
      return "Only part of the text in the picture was read";
    case "icon":
      return "Pompom does not read pictures this small";
    case "not-a-picture":
      return seen?.format && FORMAT_NAME[seen.format]
        ? `Pompom cannot read the words in ${FORMAT_NAME[seen.format]} pictures here; save it as PNG to have it read`
        : "The text in the picture could not be read";
    case undefined:
    case "no-reader":
      if (o.reader) return "The text in the picture was not read";
      if (o.platform === "darwin")
        return "Pompom Read is not set up yet: install Pompom's notifier in Settings, under Notifications";
      return o.why
        ? `Pompom cannot read the text in pictures on this computer: ${o.why}`
        : "Pompom does not read the text in pictures on this computer";
    default:
      return "The text in the picture could not be read";
  }
}

/** A picture's words as one string: its lines in reading order, then each code on its own line. */
export function pictureWords(o: Pick<PictureOutcome, "lines" | "codes">): string {
  return tidyLines([...o.lines.map((l) => l.text), ...o.codes.map((c) => c.text)]);
}

/**
 * The picture's lines again as recognised, where a number was read differently from its letters;
 * "" when none was. For the quotation check only, never shown or searched. Every line, in order,
 * so a passage running across lines is still whole (docs/picture-reader-plan.md, step 1; Codex).
 */
export function pictureRawWords(o: Pick<PictureOutcome, "lines">): string {
  return o.lines.some((l) => l.raw) ? tidyLines(o.lines.map((l) => l.raw ?? l.text)) : "";
}

/** What the quotation check reads of a picture: its words, then its lines as recognised. */
export function pictureCheckWords(o: Pick<PictureOutcome, "lines" | "codes">): string {
  return [pictureWords(o), pictureRawWords(o)].filter(Boolean).join("\n");
}

const tidyLines = (lines: string[]): string =>
  lines
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

/** A reader cuts a line or code at 8,192 characters without saying so: a line that long may be cut. */
const cutShort = (read: Extract<PictureRead, { ok: true }>) =>
  [...read.lines, ...read.codes].some((l) => l.text.length >= 8_000);

/** What the checker makes of one picture as read. */
export function pictureOutcome(read: PictureRead): PictureOutcome {
  if (!read.ok)
    return {
      full: false,
      why: read.reason,
      ...(read.format ? { format: read.format } : {}),
      lines: [],
      codes: [],
    };
  const partly = read.frames > 1 || !read.complete;
  return {
    full: !partly,
    ...(partly ? { why: "partly" as const } : {}),
    ...(read.complete && read.frames > 1 && !cutShort(read) ? { laterFramesOnly: true } : {}),
    lines: read.lines,
    codes: read.codes,
    width: read.width,
    height: read.height,
  };
}

/** Whether a file starts as a picture Pompom Read takes (PNG, JPEG, GIF, WebP, HEIC, TIFF, BMP). */
export function startsAsPicture(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return false;
  }
  try {
    const b = Buffer.alloc(16);
    const n = readSync(fd, b, 0, 16, 0);
    const at = (...xs: number[]) => n >= xs.length && xs.every((x, i) => b[i] === x);
    const ascii = (o: number, s: string) =>
      n >= o + s.length && b.toString("latin1", o, o + s.length) === s;
    return (
      at(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ||
      at(0xff, 0xd8, 0xff) ||
      ascii(0, "GIF87a") ||
      ascii(0, "GIF89a") ||
      (ascii(0, "RIFF") && ascii(8, "WEBP")) ||
      (ascii(4, "ftyp") &&
        /^(heic|heix|hevc|heim|heis|mif1|msf1|avif)$/.test(b.toString("latin1", 8, 12))) ||
      ascii(0, "II*\0") ||
      ascii(0, "MM\0*") ||
      (at(0x42, 0x4d) && n >= 15 && (b[14] ?? 0) >= 12)
    );
  } finally {
    closeSync(fd);
  }
}

export interface PictureReading {
  /**
   * Read the staged picture by its job name; never rejects. A `background` picture (a scanned
   * PDF page) gives way to a capture's, coming back `yielded`.
   */
  read: (
    name: string,
    o?: {
      background?: boolean;
      privateSource?: boolean;
      signal?: AbortSignal;
      /** Told when the picture's turn comes and it is sent to be read (only if `admits`). */
      onStart?: () => void;
      /** Told when it leaves the reader's hands: answered, or put back to wait again. */
      onStop?: () => void;
    },
  ) => Promise<PictureRead>;
  /**
   * `read` calls `onStart` when the picture's turn comes (Pompom Read's own queue): the reading is
   * timed from then. Without it the time is counted from when the picture is asked for.
   */
  admits?: boolean;
  /** Put a picture where the reader may read it; its job name. */
  stage: (path: string) => string;
  /** Put a drawn picture (PNG bytes) where the reader may read it; its job name. */
  stageBytes?: (png: Uint8Array) => string;
  /** Remove a staged picture. */
  drop: (name: string) => void;
  /** Start the reader and load Vision now, so a picture about to come is read sooner. */
  warm?: () => void;
  /** The reader is failing: the background job leaves it alone for now (a capture still asks). */
  resting?: () => boolean;
}

/**
 * One picture read by Pompom Read: staged where the reader may read it, read (waiting its turn while
 * the reader is busy, up to two minutes), and dropped. A picture smaller than SMALLEST_SIDE on both
 * sides is not read (`icon`). What could not be read is said in the outcome, never thrown.
 */
export async function readOnePicture(
  file: string,
  o: {
    reading: PictureReading;
    signal?: AbortSignal;
    size?: (file: string) => { width: number; height: number } | null;
    /** A background picture gives way to a capture's, coming back `yielded`. */
    background?: boolean;
    /** Known to be private before it is read: a reader that has read one reads no other kind. */
    privateSource?: boolean;
    /**
     * The caller's clock of reading time: started when the picture's turn comes in the reader
     * (or when it is asked for, from a reading that does not say), stopped when it answers, so
     * waiting behind other pictures or between busy tries is never counted (review round 3).
     */
    turn?: { start: () => void; end: () => void };
  },
): Promise<PictureOutcome> {
  const size = o.size?.(file);
  if (size && size.width < SMALLEST_SIDE && size.height < SMALLEST_SIDE)
    // Not read, so not Clear: a tiny picture may still hold a code or a few words (Codex).
    return { full: false, why: "icon", lines: [], codes: [], ...size };
  let name: string;
  try {
    name = o.reading.stage(file);
  } catch {
    return { full: false, why: "failed", lines: [], codes: [] };
  }
  try {
    const turn = o.turn;
    const admits = o.reading.admits === true;
    const how = {
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.background ? { background: true } : {}),
      ...(o.privateSource ? { privateSource: true } : {}),
      ...(turn && admits ? { onStart: turn.start, onStop: turn.end } : {}),
    };
    const ask = async () => {
      if (turn && !admits) turn.start();
      try {
        return Object.keys(how).length > 0
          ? await o.reading.read(name, how)
          : await o.reading.read(name);
      } finally {
        turn?.end();
      }
    };
    // The reader holds a few pictures waiting; past them (a burst of captures checked at once)
    // this one waits its turn rather than being recorded as not read.
    let got = await ask();
    const until = Date.now() + BUSY_MOST_MS;
    while (!got.ok && got.reason === "busy" && !o.signal?.aborted && Date.now() < until) {
      await new Promise((r) => setTimeout(r, BUSY_WAIT_MS));
      got = await ask();
    }
    return pictureOutcome(got);
  } finally {
    o.reading.drop(name);
  }
}

/** A picture file's size from its header, as shown; null when the header does not say. */
export function sizeOfPicture(file: string): { width: number; height: number } | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const head = Buffer.alloc(512 * 1024);
    const n = readSync(fd, head, 0, head.length, 0);
    return shapeOf(head.subarray(0, n));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * A capture's pictures read, one at a time, by part file. What could not be read is said in each
 * outcome, never thrown. With no reader (Linux, Windows, no Pompom app yet) nothing is read, and
 * the check records the pictures as not read, as before step 5.
 */
export async function readPictures(
  dir: string,
  parts: { file: string; as: string }[],
  o: {
    reading: PictureReading | null;
    signal?: AbortSignal;
    size?: (file: string) => { width: number; height: number } | null;
    /** The caller's clock of reading time (readOnePicture). */
    turn?: { start: () => void; end: () => void };
  },
): Promise<Record<string, PictureOutcome>> {
  const out: Record<string, PictureOutcome> = {};
  const reading = o.reading;
  if (!reading) return out;
  for (const p of parts) {
    if (p.as !== "file" || /[/\\]/.test(p.file) || p.file.startsWith(".")) continue;
    const file = join(dir, p.file);
    if (!startsAsPicture(file)) continue;
    if (o.signal?.aborted) break;
    out[p.file] = await readOnePicture(file, {
      reading,
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.size ? { size: o.size } : {}),
      ...(o.turn ? { turn: o.turn } : {}),
    });
  }
  return out;
}
