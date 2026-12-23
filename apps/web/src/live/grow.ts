// Growing the selection while writing (docs/keyboard-plan.md, sections 5 and 9): the steps from a
// word to the whole note, worked out on text alone. Words and sentences come from the browser's
// `Intl.Segmenter` on the one line the selection is in, never the whole note, so a key costs the
// length of a line. Blocks and sections come from the note read as blocks (../blocks.ts), the same
// units the handle and the moves use. Nothing here touches the editor.
import { type Block, blockAt, type Item, type List, sectionEnd } from "../blocks.ts";

/** A range of the note, from and to. */
export type Range = readonly [number, number];

/** Whether the vault knows a word of this spelling: a note title, a link target, an alias, a tag. */
export type Known = (name: string) => boolean;

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const sentenceSegmenter = new Intl.Segmenter("zh", { granularity: "sentence" });

const HAN = /\p{Script=Han}/u;
/** The longest vault name tried against a run of Chinese: a title longer than this is not a word. */
const LONGEST_NAME = 24;
/** The stretch of Chinese tried on either side of the caret, so a long line costs no more. */
const REACH = 60;

/** The word under a selection, as the browser splits words, with Chinese names the vault knows joined. */
export function wordAt(line: string, a: number, b: number, known: Known): Range | null {
  if (a > line.length || b > line.length) return null;
  const at = (i: number) => {
    const s = wordSegmenter.segment(line).containing(i);
    return s;
  };
  // A caret at the end of a word belongs to that word; a selection starts at its first character.
  let seg = a < line.length ? at(a) : undefined;
  if (a === b && a > 0 && !seg?.isWordLike) {
    const before = at(a - 1);
    if (before?.isWordLike) seg = before;
  }
  if (!seg?.isWordLike) return null;
  let from = seg.index;
  let to = seg.index + seg.segment.length;
  // A known name may start in another script (阿Q), so every word is tried; the name must have Han.
  const joined = joinNames(line, seg.index, to, a, known);
  if (joined) [from, to] = joined;
  return b <= to && from <= a ? [from, to] : null;
}

/**
 * A name the vault knows that covers the character under the caret and is made of whole pieces of
 * the browser's own split (叶 文 洁 becomes 叶文洁), the longest such name. A name that would cut
 * across a longer word of the browser's is not one: 世界 inside 世界模型 leaves that word whole.
 */
function joinNames(
  line: string,
  segFrom: number,
  segTo: number,
  caret: number,
  known: Known,
): Range | null {
  const lo = Math.max(0, segFrom - REACH);
  const hi = Math.min(line.length, segTo + REACH);
  const cuts = new Set<number>();
  for (const s of wordSegmenter.segment(line.slice(lo, hi))) {
    cuts.add(lo + s.index);
    cuts.add(lo + s.index + s.segment.length);
  }
  const pos = Math.min(Math.max(caret, segFrom), segTo - 1);
  let best: Range | null = null;
  for (let i = Math.max(lo, pos - LONGEST_NAME + 1); i <= pos; i++) {
    if (!cuts.has(i)) continue;
    for (let j = Math.min(hi, i + LONGEST_NAME); j > pos && j > i + 1; j--) {
      if (!cuts.has(j) || (best && j - i <= best[1] - best[0])) continue;
      const name = line.slice(i, j);
      if (HAN.test(name) && known(name)) {
        best = [i, j];
        break;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Sentences

const CLOSERS = "”’\"')\\]）】」』》〉";
const CLOSERS_AT_START = new RegExp(`^[${CLOSERS}]+`);
/** Words after which a full stop does not end a sentence. */
const ABBREVIATION = /(?:^|[^\p{L}\p{N}])(?:Dr|Mr|Mrs|Ms|Prof|Fig|vs|e\.g|i\.e)\.[”’"')\]]*\s*$/u;
const LOWER_OR_DIGIT = /^[\p{Ll}\p{N}]/u;
/** A line's own markdown at its start: list marker, task box, number, quote marks, heading marks. */
const MARKS = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)?/;

/** The pieces a line breaks into, with their trailing space, covering the line. */
function pieces(line: string): [number, number][] {
  const raw: [number, number][] = [];
  for (const s of sentenceSegmenter.segment(line)) raw.push([s.index, s.index + s.segment.length]);
  // ； ends a sentence too, with the closing marks that follow it.
  const split: [number, number][] = [];
  for (const [from, to] of raw) {
    let start = from;
    for (let i = from; i < to; i++) {
      if (line[i] !== "；") continue;
      let end = i + 1;
      const closers = CLOSERS_AT_START.exec(line.slice(end, to));
      if (closers) end += closers[0].length;
      while (end < to && /\s/.test(line[end] as string)) end++;
      if (end >= to) continue;
      split.push([start, end]);
      start = end;
      i = end - 1;
    }
    split.push([start, to]);
  }
  // A full stop after an abbreviation, or before a lower-case letter or a digit, ends nothing.
  const out: [number, number][] = [];
  for (const piece of split) {
    const last = out[out.length - 1];
    if (last) {
      const before = line.slice(last[0], last[1]);
      const after = line.slice(piece[0], piece[1]);
      const endsAtSemicolon = /；[”’"')\]）】」』》〉\s]*$/.test(before);
      const continues =
        !endsAtSemicolon &&
        (ABBREVIATION.test(before) ||
          (/\.[”’"')\]]*\s*$/.test(before) && LOWER_OR_DIGIT.test(after)));
      if (continues) {
        last[1] = piece[1];
        continue;
      }
    }
    out.push([piece[0], piece[1]]);
  }
  return out;
}

/** The sentence under a selection on one line, without its marker or the space around it. */
export function sentenceAt(line: string, a: number, b: number): Range | null {
  if (a > line.length || b > line.length) return null;
  const marks = MARKS.exec(line)?.[0].length ?? 0;
  const trimmed = pieces(line).flatMap(([from, to], i): Range[] => {
    let f = i === 0 ? Math.max(from, marks) : from;
    let t = to;
    while (t > f && /\s/.test(line[t - 1] as string)) t--;
    while (f < t && /\s/.test(line[f] as string)) f++;
    return t > f ? [[f, t]] : [];
  });
  const caret = a === b;
  // A caret at the end of a sentence is in that one; otherwise the one the selection starts in.
  const piece =
    (caret ? trimmed.find(([f, t]) => f < a && a <= t) : undefined) ??
    trimmed.find(([f, t]) => f <= a && a < t) ??
    (caret ? trimmed.find(([, t]) => a <= t) : undefined);
  if (!piece || piece[0] > a || b > piece[1]) return null;
  return piece;
}

// ---------------------------------------------------------------------------------------------
// Blocks and sections

/** The items holding a position, innermost first. */
function itemsAt(list: List, pos: number): Item[] {
  for (const item of list.items) {
    if (pos < item.from || pos > item.to) continue;
    for (const inner of item.lists) {
      const deeper = itemsAt(inner, pos);
      if (deeper.length) return [...deeper, item];
    }
    return [item];
  }
  return [];
}

/**
 * The blocks and sections holding a position, innermost first: the block (a list item, then the
 * item it is in, and so on out to the whole list), then each section it is in, up to the highest
 * heading. A heading's own line is its block, and its section is the next step.
 */
export function blockSteps(blocks: Block[], pos: number): Range[] {
  const i = blockAt(blocks, pos);
  const b = blocks[i];
  if (!b) return [];
  const out: Range[] = [];
  if (b.list) for (const item of itemsAt(b.list, pos)) out.push([item.from, item.to]);
  out.push([b.from, b.to]);
  // The headings that hold the block, nearest first, each one level higher than the last.
  let level = b.level ? b.level + 1 : 7;
  for (let j = i; j >= 0; j--) {
    const h = blocks[j] as Block;
    if (!h.level || h.level >= level) continue;
    level = h.level;
    out.push([h.from, (blocks[sectionEnd(blocks, j)] as Block).to]);
  }
  return out;
}

/** Whether the first range holds the second and is larger. */
const grows = (big: Range, a: number, b: number) =>
  big[0] <= a && big[1] >= b && (big[0] < a || big[1] > b);

/** Whether a position is in prose: in no code, table or HTML block, however deep it is nested. */
export function proseAt(
  tree: { resolveInner(pos: number, side?: -1 | 0 | 1): SyntaxNodeLike },
  pos: number,
): boolean {
  for (let n: SyntaxNodeLike | null = tree.resolveInner(pos, 1); n; n = n.parent)
    if (NOT_PROSE.has(n.name)) return false;
  return true;
}
interface SyntaxNodeLike {
  name: string;
  parent: SyntaxNodeLike | null;
}
const NOT_PROSE = new Set(["FencedCode", "CodeBlock", "Table", "HTMLBlock", "CommentBlock"]);

/** The line that holds a position, with where it starts. */
function lineOf(text: string, pos: number): { start: number; text: string } {
  const start = text.lastIndexOf("\n", pos - 1) + 1;
  const end = text.indexOf("\n", pos);
  return { start, text: text.slice(start, end < 0 ? undefined : end) };
}

/**
 * The next larger selection from a selection: the smallest step among the word, the sentence, the
 * block, the sections and the whole note that holds it and is larger. Null when nothing is larger.
 */
export function growFrom(
  text: string,
  blocks: Block[],
  a: number,
  b: number,
  known: Known,
  prose: (pos: number) => boolean = () => true,
): Range | null {
  const steps: Range[] = [];
  const line = lineOf(text, a);
  // Words and sentences are for prose: not in code, a table or the properties.
  const inside = blocks[blockAt(blocks, a)];
  const isProse =
    !!inside &&
    inside.name !== "FencedCode" &&
    inside.name !== "CodeBlock" &&
    inside.name !== "Table";
  if (isProse && prose(a) && b <= line.start + line.text.length) {
    const word = wordAt(line.text, a - line.start, b - line.start, known);
    if (word) steps.push([line.start + word[0], line.start + word[1]]);
    const sentence = sentenceAt(line.text, a - line.start, b - line.start);
    if (sentence) steps.push([line.start + sentence[0], line.start + sentence[1]]);
  }
  steps.push(...blockSteps(blocks, a));
  steps.push([0, text.length]);
  let best: Range | null = null;
  for (const s of steps) if (grows(s, a, b) && (!best || s[1] - s[0] < best[1] - best[0])) best = s;
  return best;
}
