// What the checker makes of a PDF it read (docs/capture-step4-plan.md, part A items 4, 6 and 8):
// its text by page for the note, everything the check reads (running heads, metadata, fields and
// the rest, never written into a note), whether it was read in full, why not in words, and its
// proposed name. Pure: the reading is pdf-reader.ts's, the publishing check.ts's.
import { type Line, paragraphsOf, runningHeads } from "./lines.ts";
import type { PdfPage, PdfRead } from "./pdf-reader.ts";
import type { PdfText } from "./pdf-store.ts";

/** Why part of a PDF was not read; pages as ranges, first to last. */
export type NotRead =
  | { why: "locked" | "unreadable" | "past-500" | "embedded" | "xfa" | "too-much" }
  | { why: "scanned" | "garbled" | "failed" | "time"; pages: [number, number][] };

/** What the tray, the card and `capture show` learn of a PDF: kept with the capture's facts. */
export interface PdfFacts {
  pages: number;
  notRead: NotRead[];
  /**
   * Pages read from a picture of them by Pompom Read (scanned pages, docs/capture-step5-plan.md,
   * part A item 4): their words are screenshot text, so what holds them is marked.
   */
  picture?: [number, number][];
}

/** One page of the note's text: its paragraphs, running heads left out. */
export interface PdfPageText {
  n: number;
  text: string;
  state: PdfPage["state"];
  /** Read from a picture of the page (a scanned page), not from the PDF's own text. */
  picture?: true;
}

/**
 * The reader's version: raised whenever reading changes what comes out (the text, its pages, what
 * counts as not read), so the PDF text store reads every PDF again (docs/capture-step4-1b-plan.md).
 */
export const PDF_READER_VERSION = 1;

/** A PDF as the checker hands it to the check and publishes it. */
export interface PdfOutcome {
  /** The note's text, by page. */
  pages: PdfPageText[];
  /** Every word the check reads: the pages' whole text, heads included, and the rest. */
  check: string;
  /** Read in full: nothing in it left unread. */
  full: boolean;
  /** Its links' addresses, for the address check. */
  urls: string[];
  /** The proposed name, raw: made a safe name by the checker as every capture's. */
  title: string;
  facts: PdfFacts;
  picture?: { png: Uint8Array; width: number; height: number };
  /** Pompom Read's version, when some of its pages were read from a picture of them. */
  readVersion?: number;
}

/** Numbers as ranges: [1, 2, 3, 7] as [[1, 3], [7, 7]]; at most `most` ranges. */
export function rangesOf(ns: number[], most = 50): [number, number][] {
  const sorted = [...new Set(ns)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of sorted) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  if (out.length > most) {
    // The rest folded into the last range kept, so no page is left out of what is said.
    const tail = out.slice(most - 1);
    out.length = most - 1;
    out.push([tail[0]?.[0] ?? 0, tail.at(-1)?.[1] ?? 0]);
  }
  return out;
}

/** "Page 3", "Pages 3 to 5", "Pages 1, 3 and 5 to 7": ranges in words, starting a sentence. */
export function pagesInWords(ranges: [number, number][]): { words: string; many: boolean } {
  const one = (r: [number, number]) => (r[0] === r[1] ? `${r[0]}` : `${r[0]} to ${r[1]}`);
  const many = ranges.length > 1 || (ranges[0] !== undefined && ranges[0][0] !== ranges[0][1]);
  const parts = ranges.map(one);
  const list =
    parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return { words: `${many ? "Pages" : "Page"} ${list}`, many };
}

/** Why a PDF was not read in full, in the card's words. */
export function notReadWords(facts: PdfFacts): string[] {
  return facts.notRead.map((r) => {
    switch (r.why) {
      case "locked":
        return "The PDF is locked with a password";
      case "unreadable":
        return "The PDF could not be opened";
      case "past-500":
        return "Only the first 500 pages were read";
      case "embedded":
        return "It holds files Pompom does not read";
      case "xfa":
        return "It holds a form Pompom does not read";
      case "too-much":
        return "It holds more text than Pompom reads";
      case "scanned": {
        const p = pagesInWords(r.pages);
        return `${p.words} ${p.many ? "are" : "is"} scanned and not read yet`;
      }
      case "garbled": {
        const p = pagesInWords(r.pages);
        return p.many
          ? `The text of ${p.words.toLowerCase()} could not be read`
          : `${p.words}'s text could not be read`;
      }
      case "failed":
        return `${pagesInWords(r.pages).words} could not be read`;
      case "time": {
        const p = pagesInWords(r.pages);
        return `${p.words} ${p.many ? "were" : "was"} not read in time`;
      }
    }
    return "Pompom could not check all of it";
  });
}

/** A document title worth proposing: not empty, not a file name, not "Untitled", not only marks. */
export function sensibleTitle(raw: string): string | null {
  const t = raw.replace(/\s+/g, " ").trim();
  if (!t || t.length >= 200) return null;
  if (/\.[A-Za-z0-9]{1,5}$/.test(t) && !/\s/.test(t)) return null;
  if (/^microsoft\s+(word|excel|powerpoint)\b/i.test(t)) return null;
  if (/^untitled(\s+document)?(\s*[-\d]*)?$/i.test(t)) return null;
  if (/^[\p{N}\p{P}\p{S}\s]+$/u.test(t)) return null;
  return t;
}

/** The proposed name: a sensible title, else the first line with words, else the file's name. */
export function pdfName(title: string, firstPage: Line[], fileName: string): string {
  const sensible = sensibleTitle(title);
  if (sensible) return sensible;
  const line = firstPage.find((l) => /\p{L}/u.test(l.text));
  if (line) return line.text.replace(/\s+/g, " ").trim().slice(0, 200);
  return fileName.replace(/\.pdf$/i, "").trim();
}

/** What the checker makes of one PDF as read. */
export function pdfOutcome(read: PdfRead, fileName: string, mostPages = 500): PdfOutcome {
  const notRead: NotRead[] = [];
  if (read.failed) {
    notRead.push({ why: read.failed });
    return {
      pages: [],
      check: [read.title, read.check].filter(Boolean).join("\n"),
      full: false,
      urls: [],
      title: pdfName("", [], fileName),
      facts: { pages: read.pages, notRead },
    };
  }
  const pages = [...read.read].sort((a, b) => a.n - b.n);
  const heads = runningHeads(pages.map((p) => (p.state === "read" ? p.lines : [])));
  const text: PdfPageText[] = pages.map((p, i) => {
    const own = heads[i] ?? new Set<number>();
    const lines = p.lines.filter((_, j) => !own.has(j));
    return { n: p.n, text: paragraphsOf(lines).join("\n\n"), state: p.state };
  });
  // The check reads every line, a running head too, and everything only the check reads.
  const check = [
    read.title,
    read.check,
    ...pages.flatMap((p) => [...p.lines.map((l) => l.text), p.check]),
  ]
    .filter(Boolean)
    .join("\n");
  const of = (state: PdfPage["state"]) => pages.filter((p) => p.state === state).map((p) => p.n);
  for (const why of ["scanned", "garbled", "failed"] as const) {
    const ns = of(why);
    if (ns.length > 0) notRead.push({ why, pages: rangesOf(ns) });
  }
  const late = read.unreached.filter((n) => n <= mostPages);
  if (late.length > 0) notRead.push({ why: "time", pages: rangesOf(late) });
  if (read.pages > mostPages) notRead.push({ why: "past-500" });
  if (read.embedded) notRead.push({ why: "embedded" });
  if (read.xfa) notRead.push({ why: "xfa" });
  const urls = pages.flatMap((p) => p.urls ?? []);
  if (read.tooMuch || urls.length > 5_000) notRead.push({ why: "too-much" });
  const first = pages.find((p) => p.n === 1);
  const outcome: PdfOutcome = {
    pages: text,
    check,
    full: notRead.length === 0,
    urls: urls.slice(0, 5_000),
    title: pdfName(read.title, first?.lines ?? [], fileName),
    facts: { pages: read.pages, notRead },
  };
  if (read.picture)
    outcome.picture = {
      png: new Uint8Array(read.picture.png),
      width: read.picture.width,
      height: read.picture.height,
    };
  return outcome;
}

/** A PDF's read text as one string, page after page, for Copy its text and `capture show`. */
export function pdfWords(pages: PdfPageText[]): string {
  return pages
    .map((p) => p.text)
    .filter(Boolean)
    .join("\n\n");
}

/** Facts as kept in the row, checked: anything malformed is no PDF facts at all. */
export function pdfFactsOf(v: unknown): PdfFacts | undefined {
  if (!v || typeof v !== "object") return undefined;
  const { pages, notRead } = v as Record<string, unknown>;
  if (!Number.isInteger(pages) || (pages as number) < 0 || !Array.isArray(notRead))
    return undefined;
  const WHY = new Set(["locked", "unreadable", "past-500", "embedded", "xfa", "too-much"]);
  const PAGED = new Set(["scanned", "garbled", "failed", "time"]);
  const out: NotRead[] = [];
  for (const r of notRead) {
    const why = (r as { why?: unknown })?.why;
    if (typeof why !== "string") return undefined;
    if (WHY.has(why)) out.push({ why } as NotRead);
    else if (PAGED.has(why)) {
      const ps = (r as { pages?: unknown }).pages;
      if (
        !Array.isArray(ps) ||
        !ps.every(
          (x) => Array.isArray(x) && x.length === 2 && x.every((n) => Number.isInteger(n) && n > 0),
        )
      )
        return undefined;
      out.push({ why, pages: ps as [number, number][] } as NotRead);
    } else return undefined;
  }
  const picture = (v as { picture?: unknown }).picture;
  if (picture === undefined) return { pages: pages as number, notRead: out };
  if (
    !Array.isArray(picture) ||
    !picture.every(
      (x) => Array.isArray(x) && x.length === 2 && x.every((n) => Number.isInteger(n) && n > 0),
    )
  )
    return undefined;
  return { pages: pages as number, notRead: out, picture: picture as [number, number][] };
}

/** What a reading gives the PDF text store, from the outcome: the job's and Keep's alike. */
export function textForStore(o: PdfOutcome): PdfText {
  return {
    pages: o.facts.pages,
    text: o.pages
      .filter((p) => p.text.length > 0)
      .map((p) => ({ n: p.n, text: p.text, ...(p.picture ? { picture: true } : {}) })),
    // Every word the reader found, heads, metadata, fields and all: the quotation check's.
    check: o.check,
    notRead: o.facts.notRead,
    ...(o.readVersion ? { readVersion: o.readVersion } : {}),
  };
}

/** What the store takes beyond the note's pages: written beside them by the check, for Keep. */
export function storeOnly(o: PdfOutcome): {
  check: string;
  notRead: NotRead[];
  count: number;
  readVersion?: number;
} {
  return {
    check: o.check,
    notRead: o.facts.notRead,
    count: o.facts.pages,
    ...(o.readVersion ? { readVersion: o.readVersion } : {}),
  };
}
