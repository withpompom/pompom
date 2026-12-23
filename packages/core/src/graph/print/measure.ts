// How wide a name prints, without a browser (graph print plan, section 2). Latin letters are
// measured from IBM Plex Sans's own widths; everything the table lacks (Chinese, Japanese, emoji,
// scripts Plex does not draw) as one em, which is as wide as or wider than the system typefaces
// that draw them. A name measured wide leaves a little room to spare, never too little.
import { REGULAR, SEMIBOLD } from "./widths-table.ts";

export type Weight = "regular" | "semibold";

/** Millimetres in a typographic point. */
export const MM_PER_PT = 25.4 / 72;
/** A line's full height, in ems: room for accents above and Chinese below. */
export const LINE_EM = 1.25;
/** The smallest name, in points (landscape). */
export const NAME_PT = 7;
/** Topic names, in capitals. */
export const TOPIC_PT = 8;
/** Characters on a line of a name before it wraps; a wide (Chinese) character counts as two. */
export const LINE_CHARS = 28;
/** Spare width kept on every measure, as a share of it, for rounding in the browser's drawing. */
const SPARE = 1.02;

type Runs = readonly (readonly [number, number, number])[];

function lookup(runs: Runs, cp: number): number | undefined {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = runs[mid] as readonly [number, number, number];
    if (cp < r[0]) hi = mid - 1;
    else if (cp > r[1]) lo = mid + 1;
    else return r[2];
  }
  return undefined;
}

/** A character drawn wide: CJK, kana, Hangul, full-width forms, and emoji. */
export function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** A character's advance in thousandths of an em. */
export function advance(cp: number, weight: Weight): number {
  if (isWide(cp)) return 1000;
  return lookup(weight === "regular" ? REGULAR : SEMIBOLD, cp) ?? 1000;
}

/** How wide a line prints, in millimetres. */
export function widthMm(text: string, pt: number, weight: Weight = "regular"): number {
  let units = 0;
  for (const ch of text) units += advance(ch.codePointAt(0) as number, weight);
  return (units / 1000) * pt * MM_PER_PT * SPARE;
}

export const lineMm = (pt: number) => pt * MM_PER_PT * LINE_EM;

const cost = (ch: string) => (isWide(ch.codePointAt(0) as number) ? 2 : 1);

/**
 * A name in at most two lines of at most 28 characters (14 Chinese), breaking at a space where
 * there is one and anywhere between wide characters; what is left over ends in "…". Spaces round
 * the name and runs of them inside it are tidied first.
 */
export function wrapName(title: string, max = LINE_CHARS): string[] {
  const text = title.replace(/\s+/g, " ").trim() || "Untitled";
  const chars = [...text];
  const lines: string[] = [];
  let at = 0;
  while (at < chars.length && lines.length < 2) {
    let used = 0;
    let end = at;
    let lastBreak = -1;
    while (end < chars.length && used + cost(chars[end] as string) <= max) {
      used += cost(chars[end] as string);
      end++;
      const next = chars[end];
      const prev = chars[end - 1] as string;
      if (next === " " || prev === " " || cost(prev) === 2 || (next && cost(next) === 2))
        lastBreak = end;
    }
    if (end < chars.length && lines.length === 0 && lastBreak > at) end = lastBreak;
    lines.push(chars.slice(at, end).join("").trim());
    at = end;
    while (chars[at] === " ") at++;
  }
  if (at < chars.length) {
    const last = [...(lines[1] as string)];
    while (last.length > 0 && [...last].reduce((n, c) => n + cost(c), 0) + 1 > max) last.pop();
    lines[1] = `${last.join("").trimEnd()}…`;
  }
  return lines;
}
