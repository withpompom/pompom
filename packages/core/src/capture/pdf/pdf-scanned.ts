// A PDF's scanned pages read by Pompom Read (docs/capture-step5-plan.md, part A item 4): each page
// with no text of its own drawn at 200 dpi by the PDF picture drawer (in its sandboxed process, in
// the lane as a later page), staged where the Read process may read it, read as a picture is, and
// the drawing removed. One page a turn, each with the drawer's own 10 seconds and the reader's own
// 30, so no page runs another's time down; a capture's picture coming meanwhile stops the page's
// reading, which is read again next (reader.ts, `background`). Its text joins the PDF as the page's,
// marked as read from a picture, so the note, search and the quotation check treat it as any page,
// and what holds it is marked as a screenshot is (part A item 8). Pure but for the reading itself.
import { type PictureReading, READ_VERSION } from "../read/picture-capture.ts";
import type { ReadLine } from "../read/reader.ts";
import { type Line, paragraphsOf } from "./lines.ts";
import { type NotRead, type PdfOutcome, type PdfPageText, rangesOf } from "./pdf-capture.ts";
import { drawPage } from "./pdf-reader.ts";

/** One scanned page as Pompom Read read it, or why not. */
export type ScannedPage =
  | {
      n: number;
      ok: true;
      /** Its lines, in reading order, placed for paragraphs. */
      lines: Line[];
      /** Its QR codes' text, each a line of its own. */
      codes: string[];
      /** Lines as recognised, where a number's letters were read as digits: for the check. */
      raw?: string[];
      /** False when its text passed the reader's 1 MB and the rest was left out. */
      complete: boolean;
    }
  | {
      n: number;
      ok: false;
      /**
       * `later`: not read now, for a reason of the moment (no reader here, a reader busy past two
       * minutes, a reader closed meanwhile): never kept, the page stays scanned and is read again.
       */
      why: "failed" | "time" | "later";
      /**
       * `later` because the reader was starved or kept from it past the page's deadline (a busy
       * computer, not the page): a capture's check is tried again, bounded, rather than recorded
       * as not read (docs/capture-fixes-plan.md, D).
       */
      starved?: true;
    };

/** Whether a page was not read for a reason of the moment: it stays scanned, to be read again. */
export const readLater = (p: ScannedPage): boolean => !p.ok && p.why === "later";

/**
 * How long a page waits before asking a busy reader again, and how long in all: one deadline
 * across busy waits and yields to a capture's pictures, so the loop always ends.
 */
const BUSY_WAIT_MS = 200;
const BUSY_MOST_MS = 120_000;

/** The pages of a PDF its reader found scanned (no text, something painted), first to last. */
export function scannedPagesOf(o: PdfOutcome): number[] {
  const out: number[] = [];
  for (const r of o.facts.notRead)
    if (r.why === "scanned") for (const [a, b] of r.pages) for (let n = a; n <= b; n++) out.push(n);
  return [...new Set(out)].sort((a, b) => a - b);
}

/** A read line as a PDF line: its place and height in the drawn page's pixels. */
function asLine(l: ReadLine, height: number): Line {
  return {
    text: l.text.replace(/\s+/g, " ").trim(),
    y: l.box[1] * height,
    size: l.box[3] * height,
  };
}

/**
 * Read one scanned page: drawn, staged, read in the background, its drawing removed however it
 * ends. Stopped (the signal) comes back failed, and is never kept by the caller.
 */
export async function readScannedPage(
  pdf: string,
  n: number,
  o: {
    reading: PictureReading;
    signal?: AbortSignal;
    draw?: typeof drawPage;
    privateSource?: boolean;
    /** Tests: the page's one deadline across busy waits and yields (default two minutes). */
    mostMs?: number;
    /** Only an authorised capture attempt may defer a starved page. */
    defer?: boolean;
    /**
     * The capture's clock of reading time: running while the page is drawn (from its turn in the
     * lane) and read (from its turn in the reader), never while it waits for either. The page's
     * own deadline (`mostMs`) is apart from it and still counts the waits (review round 3).
     */
    turn?: { start: () => void; end: () => void };
  },
): Promise<ScannedPage> {
  const stageBytes = o.reading.stageBytes;
  if (!stageBytes) return { n, ok: false, why: "later" };
  // One deadline from before the drawing: a drawing kept waiting in the lane counts too.
  const until = Date.now() + (o.mostMs ?? BUSY_MOST_MS);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), Math.max(0, until - Date.now()));
  const signal = o.signal ? AbortSignal.any([o.signal, deadline.signal]) : deadline.signal;
  const starved = (): ScannedPage =>
    o.defer ? { n, ok: false, why: "later", starved: true } : { n, ok: false, why: "time" };
  const turn = o.turn;
  const admits = o.reading.admits === true;
  let drawn: Awaited<ReturnType<typeof drawPage>>;
  try {
    drawn = await (o.draw ?? drawPage)(pdf, n, {
      signal,
      ...(turn ? { onStart: turn.start } : {}),
    });
  } catch (e) {
    clearTimeout(timer);
    throw e;
  } finally {
    turn?.end();
  }
  if (o.signal?.aborted || !drawn) {
    clearTimeout(timer);
    if (o.signal?.aborted) return { n, ok: false, why: "failed" };
    return deadline.signal.aborted ? starved() : { n, ok: false, why: "failed" };
  }
  let name: string;
  try {
    name = stageBytes(drawn.png);
  } catch {
    clearTimeout(timer);
    return { n, ok: false, why: "failed" };
  }
  try {
    for (;;) {
      if (o.signal?.aborted) return { n, ok: false, why: "failed" };
      if (deadline.signal.aborted || Date.now() >= until) return starved();
      if (turn && !admits) turn.start();
      let got: Awaited<ReturnType<typeof o.reading.read>>;
      try {
        got = await o.reading.read(name, {
          background: true,
          signal,
          ...(o.privateSource ? { privateSource: true } : {}),
          ...(turn && admits ? { onStart: turn.start, onStop: turn.end } : {}),
        });
      } finally {
        turn?.end();
      }
      if (o.signal?.aborted) return { n, ok: false, why: "failed" };
      if (deadline.signal.aborted || Date.now() >= until) return starved();
      if (got.ok) {
        // Lines with text only; each placed by its box, so paragraphs come as on a page.
        const lines = got.lines
          .map((l) => asLine(l, got.height))
          .filter((l) => l.text.length > 0)
          .sort((a, b) => a.y - b.y);
        const codes = got.codes.map((c) => c.text.replace(/\s+/g, " ").trim()).filter(Boolean);
        const raw = got.lines.flatMap((l) => (l.raw ? [l.raw.replace(/\s+/g, " ").trim()] : []));
        return {
          n,
          ok: true,
          lines,
          codes,
          ...(raw.length > 0 ? { raw } : {}),
          complete: got.complete && got.frames === 1,
        };
      }
      // Given way to a capture's picture: read again at once, behind it, within the deadline.
      if (got.reason === "yielded") {
        if (Date.now() < until) continue;
        return starved();
      }
      if (got.reason === "busy" && Date.now() < until) {
        await new Promise((r) => setTimeout(r, BUSY_WAIT_MS));
        continue;
      }
      // Starved: its processor time unspent when the wall clock ran out. Read again, bounded.
      if (got.reason === "later") return starved();
      // Not the page's fault: no reader now, one busy for two minutes, or one closed meanwhile.
      if (got.reason === "no-reader" || got.reason === "busy" || got.reason === "cancelled")
        return { n, ok: false, why: "later" };
      return { n, ok: false, why: got.reason === "time" ? "time" : "failed" };
    }
  } finally {
    clearTimeout(timer);
    o.reading.drop(name);
  }
}

/** A page's text as the note has it: its paragraphs, then its codes, each on a line. */
export function scannedText(p: Extract<ScannedPage, { ok: true }>): string {
  return [...paragraphsOf(p.lines), ...p.codes].join("\n\n");
}

/** Ranges as page numbers. */
const pagesOf = (ranges: [number, number][]): number[] =>
  ranges.flatMap(([a, b]) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i));

/**
 * The PDF with its scanned pages' readings in: each page read becomes a page of text marked
 * `picture`, its words added to what the check reads, and what was not read said again (still
 * scanned where it was left for later, could not be read or not read in time where it failed).
 * Pages not in `read` stay as they were. A PDF is never named from a page read from a picture: its
 * name names its attachment too, which goes where the mark does not (Codex review of merge 1b).
 */
export function withScanned(o: PdfOutcome, read: ScannedPage[]): PdfOutcome {
  if (read.length === 0) return o;
  const byPage = new Map(read.map((p) => [p.n, p]));
  const pages: PdfPageText[] = o.pages.map((p) => {
    const r = byPage.get(p.n);
    if (!r?.ok || p.state !== "scanned") return p;
    return { n: p.n, text: scannedText(r), state: "read", picture: true };
  });
  // A scanned page the reader never listed among its pages (it gives each one) is added in order.
  for (const r of read)
    if (r.ok && !pages.some((p) => p.n === r.n))
      pages.push({ n: r.n, text: scannedText(r), state: "read", picture: true });
  pages.sort((a, b) => a.n - b.n);
  const fromPicture = read.filter((r) => r.ok).map((r) => r.n);
  const words = read.flatMap((r) =>
    r.ok ? [...r.lines.map((l) => l.text), ...(r.raw ?? []), ...r.codes] : [],
  );
  // Pages still scanned, and the pages that failed or ran out of time, merged with the reader's own.
  const stillScanned = new Set(scannedPagesOf(o));
  const failed: number[] = [];
  const late: number[] = [];
  for (const r of read) {
    if (r.ok) {
      stillScanned.delete(r.n);
      if (!r.complete) failed.push(r.n);
    } else if (r.why !== "later") {
      stillScanned.delete(r.n);
      (r.why === "time" ? late : failed).push(r.n);
    }
  }
  const notRead: NotRead[] = [];
  for (const r of o.facts.notRead) {
    if (r.why === "scanned") continue;
    if (r.why === "failed") failed.push(...pagesOf(r.pages));
    else if (r.why === "time") late.push(...pagesOf(r.pages));
    else notRead.push(r);
  }
  if (stillScanned.size > 0) notRead.push({ why: "scanned", pages: rangesOf([...stillScanned]) });
  if (failed.length > 0) notRead.push({ why: "failed", pages: rangesOf(failed) });
  if (late.length > 0) notRead.push({ why: "time", pages: rangesOf(late) });
  return {
    ...o,
    pages,
    check: [o.check, ...words].filter(Boolean).join("\n"),
    full: notRead.length === 0,
    ...(fromPicture.length > 0 ? { readVersion: READ_VERSION } : {}),
    facts: {
      ...o.facts,
      notRead,
      ...(fromPicture.length > 0 ? { picture: rangesOf(fromPicture) } : {}),
    },
  };
}

/** Whether a PDF holds any page read from a picture: what it says is screenshot text. */
export const readFromPicture = (o: { facts: { picture?: [number, number][] } }): boolean =>
  (o.facts.picture?.length ?? 0) > 0;
