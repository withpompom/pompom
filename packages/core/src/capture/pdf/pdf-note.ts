// A kept PDF's note (docs/capture-step4-plan.md, part B): the first page's picture, a short
// excerpt, the PDF linked with its page count, and its text folded by ten pages, each page under
// its own heading, kept under 60 KB so the note stays within the typing budget. The words are
// only words (rule 9): `asPlainWords` writes them so nothing in a PDF becomes Markdown structure.
import { literal } from "../article.ts";
import type { PdfPageText } from "./pdf-capture.ts";

/** The most a PDF's note holds, counting the folds' marks: room is left for the user's own writing. */
export const NOTE_MOST = 60 * 1024;
/** Pages in one fold. */
const FOLD = 10;
/** About how long the excerpt is. */
const EXCERPT = 600;

/**
 * Words as plain words in Markdown: every mark Markdown, GFM or Pompom gives a meaning escaped
 * with a backslash (never an entity, which the parser would read as a tag or a block id), and a
 * list's mark at a line's start. Lines never start with spaces here: a PDF's lines are trimmed.
 */
export const asPlainWords = (text: string) =>
  literal(text.replace(/\r\n?/g, "\n"))
    .replace(/^[ \t]+/gm, "")
    .replace(/^([-+])/gm, "\\$1")
    .replace(/^(\d{1,9})([.)])/gm, "$1\\$2");

/** Up to about 600 characters of the first paragraphs, ending at a sentence. */
export function excerptOf(pages: PdfPageText[], title: string): string {
  const paras = pages
    .slice(0, 2)
    .flatMap((p) => p.text.split(/\n{2,}/))
    .map((t) => t.trim())
    .filter(Boolean);
  // The title is the note's name already.
  if (paras[0] && paras[0].replace(/\s+/g, " ") === title.replace(/\s+/g, " ")) paras.shift();
  const out: string[] = [];
  let length = 0;
  for (const p of paras) {
    if (length + p.length <= EXCERPT) {
      out.push(p);
      length += p.length;
      continue;
    }
    if (out.length === 0) {
      const head = p.slice(0, EXCERPT);
      const end = Math.max(...[".", "!", "?", "。", "！", "？"].map((m) => head.lastIndexOf(m)));
      if (end >= EXCERPT / 3) out.push(head.slice(0, end + 1));
      else out.push(`${head.replace(/\s+\S*$/, "")}…`);
    }
    break;
  }
  return out.join("\n\n");
}

/** What a page that was not read says in its place. */
function unreadLine(p: PdfPageText): string {
  if (p.state === "scanned") return `Page ${p.n} is scanned and not read yet.`;
  if (p.state === "garbled") return `Page ${p.n}'s text could not be read.`;
  return `Page ${p.n} could not be read.`;
}

/** A page under its heading, as quoted lines in a fold. */
function pageBlock(p: PdfPageText): string {
  const words = p.state === "read" ? asPlainWords(p.text) : unreadLine(p);
  const lines = [`### Page ${p.n}`, ...(words ? ["", ...words.split("\n")] : [])];
  return lines.map((l) => (l ? `> ${l}` : ">")).join("\n");
}

const foldTitle = (from: number, to: number) =>
  from === to ? `Page ${from}` : `Pages ${from} to ${to}`;

/** The parts a PDF's note is made of; `around` is the size of everything else in the note. */
export interface PdfNoteParts {
  excerpt: string;
  /** The excerpt from the PDF's own text only, no page read from a picture: what an add takes. */
  ownExcerpt: string;
  /** The folds of its text, then the line for what is not in the note. */
  text: string;
}

/**
 * The excerpt and the folded text of a PDF's note, the text holding as many whole pages as fit
 * under 60 KB with everything else (`around` bytes), then one line for the rest.
 */
export function pdfNoteParts(
  pages: PdfPageText[],
  o: { title: string; count: number; around: number; mostPages?: number },
): PdfNoteParts {
  const most = o.mostPages ?? 500;
  const whole = asPlainWords(excerptOf(pages, o.title));
  // The excerpt too fits in the note's share: with many PDFs, or a long text beside them, a PDF
  // whose share is spent has its link and picture only.
  const excerpt = o.around + Buffer.byteLength(whole) + 400 <= NOTE_MOST ? whole : "";
  const own = pages.some((p) => p.picture)
    ? asPlainWords(
        excerptOf(
          pages.filter((p) => !p.picture),
          o.title,
        ),
      )
    : whole;
  const ownExcerpt = o.around + Buffer.byteLength(own) + 400 <= NOTE_MOST ? own : "";
  const byN = new Map(pages.map((p) => [p.n, p]));
  const last = Math.min(o.count, most);
  // Every page up to the last read, a page not reached in time said as such.
  const all: PdfPageText[] = [];
  for (let n = 1; n <= last; n++) all.push(byN.get(n) ?? { n, text: "", state: "failed" as const });
  const missing = new Set([...Array(last).keys()].map((i) => i + 1).filter((n) => !byN.has(n)));
  const block = (p: PdfPageText) =>
    missing.has(p.n) ? `> ### Page ${p.n}\n>\n> Page ${p.n} was not read in time.` : pageBlock(p);
  let used = o.around + Buffer.byteLength(excerpt) + 400;
  const folds: string[] = [];
  let shownTo = 0;
  outer: for (let from = 1; from <= last; from += FOLD) {
    const to = Math.min(from + FOLD - 1, last);
    const blocks: string[] = [];
    for (let n = from; n <= to; n++) {
      const b = block(all[n - 1] as PdfPageText);
      const size = Buffer.byteLength(b) + 4;
      if (used + size + 200 > NOTE_MOST) {
        if (blocks.length > 0)
          folds.push(`> [!note]- ${foldTitle(from, n - 1)}\n${blocks.join("\n>\n")}`);
        break outer;
      }
      blocks.push(b);
      used += size;
      shownTo = n;
    }
    folds.push(`> [!note]- ${foldTitle(from, to)}\n${blocks.join("\n>\n")}`);
  }
  const tail: string[] = [];
  if (shownTo < last)
    tail.push(
      // Merge 1b (the PDF's text in search) says "Search finds words in them" here.
      shownTo + 1 === last
        ? `${foldTitle(shownTo + 1, last)} is not in this note: it is in the PDF.`
        : `${foldTitle(shownTo + 1, o.count > most ? last : o.count)} are not in this note: they are in the PDF.`,
    );
  if (o.count > most) tail.push(`Pages after ${most} were not read.`);
  return { excerpt, ownExcerpt, text: [...folds, ...tail].join("\n\n") };
}
