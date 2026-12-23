// Read lines put in reading order (docs/picture-reader-plan.md, section 3, step 1): boxes that share
// a row are one line, left to right, so a line the detector split at a gap is joined again and the
// quotation check sees its words together, while columns further apart stay separate lines. Lines
// are then gathered into blocks (each line under the one before, overlapping it across), and blocks
// read top to bottom, left first, so a column's wrapped sentence is not cut by a label beside it
// (Codex review).

export type ReadBox = {
  text: string;
  confidence: number;
  /** The box's extent in the picture, in pixels. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** The text as recognised, when `numberShapes()` changed it; both go to the quotation check. */
  raw?: string;
};

export type ReadLine = ReadBox;

/** How far apart, in line heights, two pieces of one row may be: further, they are two columns. */
export const MOST_GAP = 3;

/**
 * True when two boxes overlap vertically by at least half the shorter one's height and the gap
 * between them is at most MOST_GAP line heights (a screen's side-by-side columns stay apart).
 */
function sameRow(a: ReadBox, b: ReadBox): boolean {
  const ha = a.bottom - a.top;
  const hb = b.bottom - b.top;
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const gap = Math.max(a.left, b.left) - Math.min(a.right, b.right);
  return overlap >= 0.5 * Math.min(ha, hb) && gap <= MOST_GAP * Math.max(ha, hb);
}

/** Whether a gap between two pieces of one row is a word space (Latin) or none (CJK). */
function joiner(left: string, right: string): string {
  const cjk = /[　-ヿ㐀-鿿豈-﫿＀-￯]/u;
  const l = left.slice(-1);
  const r = right.slice(0, 1);
  return cjk.test(l) && cjk.test(r) ? "" : " ";
}

/** Boxes grouped into lines in reading order; a line's extent covers its pieces. */
export function readingOrder(boxes: ReadBox[]): ReadLine[] {
  const sorted = [...boxes]
    .filter((b) => b.text.trim() !== "")
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const rows: ReadBox[][] = [];
  for (const box of sorted) {
    // A box joins the latest row it shares; rows are few at a time, so look back a little only.
    let placed = false;
    for (let i = rows.length - 1; i >= Math.max(0, rows.length - 3); i--) {
      const row = rows[i] as ReadBox[];
      if (row.some((r) => sameRow(r, box))) {
        row.push(box);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([box]);
  }
  const lines = rows.map((row) => {
    row.sort((a, b) => a.left - b.left);
    let text = "";
    let raw = "";
    let weighted = 0;
    let chars = 0;
    for (const piece of row) {
      text = text === "" ? piece.text : text + joiner(text, piece.text) + piece.text;
      const r = piece.raw ?? piece.text;
      raw = raw === "" ? r : raw + joiner(raw, r) + r;
      weighted += piece.confidence * piece.text.length;
      chars += piece.text.length;
    }
    return {
      text,
      ...(raw !== text ? { raw } : {}),
      confidence: chars ? weighted / chars : 0,
      left: Math.min(...row.map((r) => r.left)),
      top: Math.min(...row.map((r) => r.top)),
      right: Math.max(...row.map((r) => r.right)),
      bottom: Math.max(...row.map((r) => r.bottom)),
    };
  });
  return blocks(lines).flat();
}

/** How far below a block's last line, in line heights, its next line may start. */
export const BLOCK_GAP = 1.5;

/** Lines in top-to-bottom order gathered into blocks, the blocks read top first, then left. */
function blocks(lines: ReadLine[]): ReadLine[][] {
  const out: ReadLine[][] = [];
  for (const line of lines) {
    const h = line.bottom - line.top;
    let best: ReadLine[] | undefined;
    let bestGap = Number.POSITIVE_INFINITY;
    let under = 0;
    for (const block of out) {
      const last = block[block.length - 1] as ReadLine;
      const gap = line.top - last.bottom;
      const across = Math.min(line.right, last.right) - Math.max(line.left, last.left);
      const lh = Math.max(h, last.bottom - last.top);
      if (gap >= -0.5 * lh && gap <= BLOCK_GAP * lh && across > 0) {
        under++;
        if (gap < bestGap) {
          best = block;
          bestGap = gap;
        }
      }
    }
    // A line under two blocks at once (a footer across columns) starts its own (Codex recheck).
    if (best && under === 1) best.push(line);
    else out.push([line]);
  }
  const first = (b: ReadLine[]) => b[0] as ReadLine;
  return out.sort((a, b) => first(a).top - first(b).top || first(a).left - first(b).left);
}
