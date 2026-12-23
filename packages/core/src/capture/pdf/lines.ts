// A PDF page's text items rebuilt into lines and paragraphs, so a kept PDF reads as a page (rule
// 14; docs/capture-step4-plan.md, part A item 4). Pure: the PDF process calls it per page, and the
// running heads are found by the checker over all pages.

/** What pdf.js gives for one piece of text: its string, its place, and whether a line ends there. */
export interface Item {
  str: string;
  /** [a, b, c, d, x, y]. */
  transform: number[];
  height: number;
  hasEOL?: boolean;
}

/** One line of a page, with how far below the line before it starts (in the page's units). */
export interface Line {
  text: string;
  y: number;
  size: number;
}

/** Chinese, Japanese and Korean letters and their punctuation: no space between them. */
const CJK = /[⺀-鿿가-힯豈-﫿＀-￯　-〿]/u;

/** Ligatures written out; never a general NFKC, which would change full-width punctuation. */
const LIGATURES: Record<string, string> = {
  ﬀ: "ff",
  ﬁ: "fi",
  ﬂ: "fl",
  ﬃ: "ffi",
  ﬄ: "ffl",
  ﬅ: "st",
  ﬆ: "st",
};

export function unligature(s: string): string {
  return s.replace(/[ﬀ-ﬆ]/g, (c) => LIGATURES[c] ?? c);
}

/** Whether two pieces of text need a space between them. */
function spaced(before: string, after: string): boolean {
  const a = before.at(-1) ?? "";
  const b = after[0] ?? "";
  if (!a || !b || /\s/.test(a) || /\s/.test(b)) return false;
  return !(CJK.test(a) && CJK.test(b)) && !CJK.test(a) && !CJK.test(b);
}

/** The items of one page as lines, in the order the page gives them. */
export function linesOf(items: Item[]): Line[] {
  const lines: Line[] = [];
  let text = "";
  let y = Number.NaN;
  let size = 0;
  let lastX = Number.NaN;
  const end = () => {
    const t = text.replace(/\s+/g, " ").trim();
    if (t) lines.push({ text: t, y, size });
    text = "";
    y = Number.NaN;
    size = 0;
  };
  for (const item of items) {
    const ix = item.transform[4] ?? 0;
    const iy = item.transform[5] ?? 0;
    const h = Math.abs(item.height) || Math.abs(item.transform[3] ?? 0) || 10;
    // A new line when the baseline moves by more than half a letter's height.
    if (text && !Number.isNaN(y) && Math.abs(iy - y) > h * 0.5) end();
    const str = unligature(item.str);
    if (str) {
      if (Number.isNaN(y)) y = iy;
      if (text && spaced(text, str) && !(ix < lastX)) text += " ";
      text += str;
      size = Math.max(size, h);
      lastX = ix;
    }
    if (item.hasEOL) end();
  }
  end();
  return lines;
}

/**
 * Lines as paragraphs: a line ending in a hyphen joins the next when that starts in lower case; a
 * gap between lines well over the usual one starts a new paragraph.
 */
export function paragraphsOf(lines: Line[]): string[] {
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1];
    const b = lines[i];
    if (a && b) gaps.push(Math.abs(a.y - b.y));
  }
  const usual = median(gaps.filter((g) => g > 0)) || 0;
  const out: string[] = [];
  let para = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const before = lines[i - 1];
    const gap = before ? Math.abs(before.y - line.y) : 0;
    const breaks = !before || gap === 0 || (usual > 0 && gap > usual * 1.45) || gap < 0;
    if (para && breaks) {
      out.push(para);
      para = "";
    }
    if (!para) para = line.text;
    else if (/[A-Za-z]-$/.test(para) && /^[a-z]/.test(line.text))
      para = para.slice(0, -1) + line.text;
    else
      para +=
        spaced(para, line.text) || sentenceThenCjk(para, line.text) ? ` ${line.text}` : line.text;
  }
  if (para) out.push(para);
  return out;
}

/**
 * The lower median: with few lines (two gaps, one a paragraph's), the usual gap is the smaller,
 * since a paragraph's gap is never the usual one.
 */
function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)] ?? 0;
}

/** A sentence ended in Latin punctuation, then Chinese, Japanese or Korean on the next line. */
const sentenceThenCjk = (before: string, after: string) =>
  /[A-Za-z0-9)\]"'][.!?;:]$/.test(before) && CJK.test(after[0] ?? "");

/** A line's shape for comparing heads: digits made one mark, spaces and case ignored. */
const shape = (s: string) => s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, "");

/**
 * Running heads and page numbers: lines at a page's top or bottom (its first two or last two) that
 * repeat, in shape, on at least 60% of the pages. Only for four pages or more. Returns, per page,
 * the indexes of its lines that are running heads.
 */
export function runningHeads(pages: Line[][]): Set<number>[] {
  const result = pages.map(() => new Set<number>());
  if (pages.length < 4) return result;
  const edge = (lines: Line[]) => {
    const idx = new Set<number>();
    for (const i of [0, 1, lines.length - 2, lines.length - 1])
      if (i >= 0 && i < lines.length) idx.add(i);
    return [...idx];
  };
  const count = new Map<string, number>();
  for (const lines of pages) {
    const seen = new Set<string>();
    for (const i of edge(lines)) {
      const line = lines[i];
      if (line) seen.add(shape(line.text));
    }
    for (const s of seen) count.set(s, (count.get(s) ?? 0) + 1);
  }
  const need = Math.ceil(pages.length * 0.6);
  pages.forEach((lines, p) => {
    for (const i of edge(lines)) {
      const line = lines[i];
      if (line && line.text.length <= 120 && (count.get(shape(line.text)) ?? 0) >= need)
        result[p]?.add(i);
    }
  });
  return result;
}

/** Whether a page's text is mostly letters a font hides: replacement or private-use characters. */
export function garbled(text: string): boolean {
  const letters = [...text.replace(/\s/g, "")];
  if (letters.length < 8) return false;
  const bad = letters.filter((c) => {
    const n = c.codePointAt(0) ?? 0;
    return n === 0xfffd || (n >= 0xe000 && n <= 0xf8ff) || (n >= 0xf0000 && n <= 0x10ffff);
  }).length;
  return bad / letters.length > 0.3;
}
