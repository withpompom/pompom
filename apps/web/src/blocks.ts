// Moving blocks within a note (docs/block-move-plan.md): the note read as top-level blocks, list
// items and sections, and the moves among them, on the text alone. Everything not moved is kept
// byte for byte: what comes before the first block (properties), what comes after the last, each
// unit's own text, and the space between units that stay side by side. Positions are offsets in the
// editor's text, one character per line break; the editor puts the note's own line endings back.

import { markdownLanguage } from "@codemirror/lang-markdown";
import { wordsFrom } from "@pompom/core/properties-at";
import { loneDashUnderline } from "./live/setext.ts";

type Tree = ReturnType<typeof markdownLanguage.parser.parse>;
type SyntaxNode = Tree["topNode"];

export interface Item {
  /** From the start of its first line (its indent) to the end of its last line that is not blank. */
  from: number;
  to: number;
  /** Its first line up to its words: indent, marker, and the spaces after the marker. */
  prefix: string;
  task: boolean;
  /** Lists inside it, in order. */
  lists: List[];
}

export interface List {
  from: number;
  to: number;
  ordered: boolean;
  items: Item[];
  /** Nested in another item, or a top-level block (the index of that block). */
  block?: number;
}

export interface Block {
  from: number;
  to: number;
  /** The syntax node's name: Paragraph, BulletList, ATXHeading2 … */
  name: string;
  /** A heading's level. */
  level?: number;
  list?: List;
}

export type Unit =
  | { kind: "block"; index: number; from: number; to: number; label: string }
  | {
      kind: "section";
      index: number;
      /** The section's last block. */
      end: number;
      level: number;
      from: number;
      to: number;
      label: string;
    }
  | { kind: "item"; list: List; index: number; from: number; to: number; label: string };

/** What a move did: the new text, and where the moved text now is. */
export interface Moved {
  text: string;
  from: number;
  to: number;
}

const BLOCK_ID_ALONE = /^\^[A-Za-z0-9-]+[ \t]*$/;

const lineStart = (text: string, pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
/** The end of the last line in [from, to) that is not blank. */
function trimEnd(text: string, from: number, to: number): number {
  let e = to;
  while (e > from && /\s/.test(text[e - 1] as string)) e--;
  return e;
}

function readList(text: string, node: SyntaxNode, block?: number): List {
  const items: Item[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name !== "ListItem") continue;
    const from = lineStart(text, c.from);
    const to = trimEnd(text, c.from, c.to);
    const mark = c.getChild("ListMark");
    const after = mark ? mark.to : c.from;
    const spaces = /^[ \t]*/.exec(text.slice(after))?.[0].length ?? 0;
    const lists: List[] = [];
    for (let k = c.firstChild; k; k = k.nextSibling)
      if (k.name === "BulletList" || k.name === "OrderedList") lists.push(readList(text, k));
    items.push({
      from,
      to,
      prefix: text.slice(from, after + spaces),
      task: !!c.getChild("Paragraph")?.getChild("Task") || !!c.getChild("Task"),
      lists,
    });
  }
  return {
    from: items[0]?.from ?? node.from,
    to: items[items.length - 1]?.to ?? node.to,
    ordered: node.name === "OrderedList",
    items,
    ...(block !== undefined ? { block } : {}),
  };
}

/** A picture alone on its line: `![[name]]` or `![words](address)`. */
const PICTURE_LINE = /^[ \t]*(?:!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\))[ \t]*$/;

/** Each line's range, when a paragraph is two or more lines that are each a picture alone. */
function pictureLines(text: string, from: number, to: number): Array<[number, number]> | null {
  const out: Array<[number, number]> = [];
  let at = from;
  for (const line of text.slice(from, to).split("\n")) {
    const body = line.replace(/\r$/, "");
    if (!PICTURE_LINE.test(body)) return null;
    out.push([at, at + body.length]);
    at += line.length + 1;
  }
  return out.length > 1 ? out : null;
}

/**
 * The note's top-level blocks after its properties, with their lists read item by item. A line
 * holding only a block id belongs to the block before it, as the core parser reads it.
 */
export function readBlocks(text: string, tree?: Tree): Block[] {
  const t = tree ?? markdownLanguage.parser.parse(text);
  // Where core reads the properties, so no block moved to the top goes in above them, where a private
  // tag among them would read as words (rule 8).
  const fm = wordsFrom(text);
  const out: Block[] = [];
  for (let c = t.topNode.firstChild; c; c = c.nextSibling) {
    if (c.to <= fm) continue;
    const from = Math.max(c.from, fm);
    const to = trimEnd(text, from, c.to);
    if (to <= from) continue;
    const prev = out[out.length - 1];
    if (prev && c.name === "Paragraph" && BLOCK_ID_ALONE.test(text.slice(from, to))) {
      prev.to = to;
      continue;
    }
    // A lone "-" under a line is no underline: the block is a paragraph (live/setext.ts).
    const lone = c.name.startsWith("Setext") && loneDashUnderline(text, to);
    const heading = lone ? null : /^(?:ATXHeading|SetextHeading)(\d)$/.exec(c.name);
    // Pictures on lines of their own with no blank line between are one paragraph to Markdown,
    // but each is a block here: its own handle, menu and move (1 November 2026). As core reads
    // them (units.ts, `blocksOf`).
    if (c.name === "Paragraph") {
      const lines = pictureLines(text, from, to);
      if (lines) {
        for (const [a, z] of lines) out.push({ from: a, to: z, name: "Paragraph" });
        continue;
      }
    }
    const b: Block = { from, to, name: lone ? "Paragraph" : c.name };
    if (heading) b.level = Number(heading[1]);
    if (c.name === "BulletList" || c.name === "OrderedList") b.list = readList(text, c, out.length);
    out.push(b);
  }
  return out;
}

const isList = (b: Block | undefined) => !!b?.list;

function blockLabel(text: string, b: Block): string {
  if (b.level) return "Section";
  if (b.list) return "List";
  switch (b.name) {
    case "Blockquote":
      return /^\s*>\s*\[![^\]]+\]/.test(text.slice(b.from, b.to)) ? "Callout" : "Quote";
    case "FencedCode":
    case "CodeBlock":
      return "Code";
    case "Table":
      return "Table";
    case "Paragraph":
      return /^!\[\[[^\]]+\]\]$|^!\[[^\]]*\]\([^)]*\)$/.test(text.slice(b.from, b.to).trim())
        ? "Picture"
        : "Paragraph";
    default:
      return "Block";
  }
}

/** The index of the block a position is in, or -1 between blocks and in the properties. */
export function blockAt(blocks: Block[], pos: number): number {
  return blocks.findIndex((b) => b.from <= pos && pos <= b.to);
}

/** The section a heading block starts ends at this block: before the next heading as high. */
export function sectionEnd(blocks: Block[], i: number): number {
  const level = blocks[i]?.level ?? 7;
  let j = i + 1;
  while (j < blocks.length && !((blocks[j]?.level ?? 7) <= level)) j++;
  return j - 1;
}

/** The chain of lists and items holding a position, outermost first. */
function itemChain(list: List, pos: number): Array<{ list: List; index: number }> {
  for (const [i, item] of list.items.entries()) {
    if (pos < item.from || pos > item.to) continue;
    for (const inner of item.lists) {
      const deeper = itemChain(inner, pos);
      if (deeper.length) return [{ list, index: i }, ...deeper];
    }
    return [{ list, index: i }];
  }
  return [];
}

const itemUnit = (list: List, index: number): Unit => {
  const it = list.items[index] as Item;
  return {
    kind: "item",
    list,
    index,
    from: it.from,
    to: it.to,
    label: it.task ? "Task" : "List item",
  };
};

/** The unit at a position: the innermost item, a heading's section, or the top-level block. */
export function unitAt(text: string, blocks: Block[], pos: number): Unit | undefined {
  const i = blockAt(blocks, pos);
  const b = blocks[i];
  if (!b) return undefined;
  if (b.level) {
    const end = sectionEnd(blocks, i);
    return {
      kind: "section",
      index: i,
      end,
      level: b.level,
      from: b.from,
      to: (blocks[end] as Block).to,
      label: "Section",
    };
  }
  if (b.list) {
    const chain = itemChain(b.list, pos);
    const last = chain[chain.length - 1];
    if (last) return itemUnit(last.list, last.index);
  }
  return { kind: "block", index: i, from: b.from, to: b.to, label: blockLabel(text, b) };
}

/** Every unit of a note, outermost first: for the handles, and for checking against core. */
export function allUnits(text: string, blocks: Block[]): Unit[] {
  const out: Unit[] = [];
  const walk = (list: List) =>
    list.items.forEach((it, i) => {
      out.push(itemUnit(list, i));
      for (const l of it.lists) walk(l);
    });
  for (const [i, b] of blocks.entries()) {
    if (b.list) walk(b.list);
    else out.push(unitAt(text, blocks, b.from) as Unit);
    void i;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Runs: what the keys move. Siblings from one to another, at one level.

export type Run =
  | { level: "blocks"; start: number; end: number }
  | { level: "section"; start: number; end: number; heading: number }
  | { level: "items"; list: List; start: number; end: number };

/** The run a selection moves (docs/block-move-plan.md, "Which unit the keys move"). */
export function runOf(text: string, blocks: Block[], from: number, to: number): Run | undefined {
  // An end at the very start of a line does not reach that line.
  let end = to;
  if (to > from && (to === 0 || text[to - 1] === "\n")) end = to - 1;
  // A cursor in the properties or on a blank line between blocks moves nothing.
  if (from === to && blockAt(blocks, from) < 0) return undefined;
  // Ends between blocks or in the properties count from the nearest block inside.
  const first = blocks.findIndex((b) => b.to >= from);
  let bi = blockAt(blocks, from);
  if (bi < 0) bi = first;
  let bj = blockAt(blocks, end);
  if (bj < 0) {
    for (let k = blocks.length - 1; k >= 0; k--)
      if ((blocks[k] as Block).from <= end) {
        bj = k;
        break;
      }
  }
  if (bi < 0 || bj < 0 || bj < bi) return undefined;
  const a = blocks[bi] as Block;
  if (bi === bj) {
    if (a.level) {
      // On the heading's own lines: its section.
      if (from >= a.from && end <= a.to)
        return { level: "section", start: bi, end: sectionEnd(blocks, bi), heading: bi };
    }
    if (a.list) {
      const ca = itemChain(a.list, Math.max(from, a.from));
      const cb = itemChain(a.list, Math.min(end, a.to));
      // The deepest list holding both ends.
      let k = 0;
      while (
        k < ca.length &&
        k < cb.length &&
        ca[k]?.list === cb[k]?.list &&
        (k === 0 || ca[k - 1]?.index === cb[k - 1]?.index)
      )
        k++;
      const at = k - 1;
      if (at >= 0) {
        const x = ca[at] as { list: List; index: number };
        const y = cb[at] as { list: List; index: number };
        // Deeper ends inside the same item count as that item.
        return {
          level: "items",
          list: x.list,
          start: Math.min(x.index, y.index),
          end: Math.max(x.index, y.index),
        };
      }
    }
  }
  return { level: "blocks", start: bi, end: bj };
}

// ---------------------------------------------------------------------------------------------
// The moves.

/** Move blocks [start, end] to before block `to` (or after the last, when `to` is their number). */
export function moveBlocks(
  text: string,
  blocks: Array<{ from: number; to: number }>,
  start: number,
  end: number,
  to: number,
): Moved | null {
  const n = blocks.length;
  if (start < 0 || end < start || end >= n || to < 0 || to > n) return null;
  if (to >= start && to <= end + 1) return null;
  for (let i = 1; i < n; i++)
    if ((blocks[i] as Block).from < (blocks[i - 1] as Block).to) return null;
  const parts = blocks.map((b) => text.slice(b.from, b.to));
  const gaps = blocks.slice(1).map((b, i) => text.slice((blocks[i] as Block).to, b.from));
  if (gaps.some((g) => g.trim() !== "")) return null;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const order = [...parts.keys()].filter((k) => k < start || k > end);
  const moving = [...parts.keys()].slice(start, end + 1);
  order.splice(to > end ? to - (end - start + 1) : to, 0, ...moving);
  let out = text.slice(0, (blocks[0] as Block).from);
  let at = 0;
  let stop = 0;
  order.forEach((b, k) => {
    if (k > 0) {
      const prev = order[k - 1] as number;
      out += b === prev + 1 ? (gaps[prev] as string) : `${nl}${nl}`;
    }
    if (b === start) at = out.length;
    out += parts[b];
    if (b === end) stop = out.length;
  });
  return { text: out + text.slice((blocks[n - 1] as Block).to), from: at, to: stop };
}

/** Whether every item of a list starts with the same shape: then each place keeps its number. */
function samePrefixShape(list: List): boolean {
  const shape = (p: string) => /^([ \t]*)(\d+)([.)]) $/.exec(p);
  const first = shape(list.items[0]?.prefix ?? "");
  if (!list.ordered || !first) return false;
  return list.items.every((it) => {
    const m = shape(it.prefix);
    return (
      !!m &&
      m[1] === first[1] &&
      (m[2] as string).length === (first[2] as string).length &&
      m[3] === first[3]
    );
  });
}

/**
 * Move items [start, end] of a list to before item `to` (or the end). Each gap between items stays
 * where it is; in a numbered list whose items share one shape, each place keeps its number.
 */
export function moveItems(
  text: string,
  list: List,
  start: number,
  end: number,
  to: number,
): Moved | null {
  const n = list.items.length;
  if (start < 0 || end < start || end >= n || to < 0 || to > n) return null;
  if (to >= start && to <= end + 1) return null;
  const items = list.items;
  const keep = samePrefixShape(list);
  const body = items.map((it) => text.slice(it.from + (keep ? it.prefix.length : 0), it.to));
  const gaps = items.slice(1).map((it, i) => text.slice((items[i] as Item).to, it.from));
  const order = [...items.keys()].filter((k) => k < start || k > end);
  const moving = [...items.keys()].slice(start, end + 1);
  order.splice(to > end ? to - (end - start + 1) : to, 0, ...moving);
  let out = text.slice(0, (items[0] as Item).from);
  let at = 0;
  let stop = 0;
  order.forEach((b, k) => {
    if (k > 0) out += gaps[k - 1];
    if (b === start) at = out.length;
    out += (keep ? (items[k] as Item).prefix : "") + body[b];
    if (b === end) stop = out.length;
  });
  return { text: out + text.slice((items[n - 1] as Item).to), from: at, to: stop };
}

/**
 * Items [start, end] of a top-level list leave it, to before top-level block `to` (or the end),
 * as a list of their own. The list keeps its other items, and in a numbered list of one shape each
 * place keeps its number. Blocks that stay side by side keep their gap; new neighbours get one
 * blank line.
 */
export function liftItems(
  text: string,
  blocks: Block[],
  list: List,
  start: number,
  end: number,
  to: number,
): Moved | null {
  const bi = list.block;
  const items = list.items;
  const n = blocks.length;
  if (bi === undefined || start < 0 || end < start || end >= items.length) return null;
  if (start === 0 && end === items.length - 1) return null;
  if (to < 0 || to > n || to === bi || to === bi + 1) return null;
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const keep = samePrefixShape(list);
  const lifted = text.slice((items[start] as Item).from, (items[end] as Item).to);
  // The list without them: the remaining items, each place keeping its number.
  const itemGaps = items.slice(1).map((it, i) => text.slice((items[i] as Item).to, it.from));
  let listText = "";
  let r = 0;
  items.forEach((it, k) => {
    if (k >= start && k <= end) return;
    if (r > 0) listText += itemGaps[k - 1] ?? nl;
    listText +=
      (keep ? (items[r] as Item).prefix : "") +
      text.slice(it.from + (keep ? it.prefix.length : 0), it.to);
    r++;
  });
  const parts = blocks.map((b, i) => (i === bi ? listText : text.slice(b.from, b.to)));
  const gaps = blocks.slice(1).map((b, i) => text.slice((blocks[i] as Block).to, b.from));
  if (gaps.some((g) => g.trim() !== "")) return null;
  const order: number[] = [...parts.keys()];
  order.splice(to, 0, -1);
  let out = text.slice(0, (blocks[0] as Block).from);
  let at = 0;
  let stop = 0;
  order.forEach((b, k) => {
    if (k > 0) {
      const prev = order[k - 1] as number;
      out += b >= 0 && prev >= 0 && b === prev + 1 ? (gaps[prev] as string) : `${nl}${nl}`;
    }
    if (b < 0) {
      at = out.length;
      out += lifted;
      stop = out.length;
    } else out += parts[b];
  });
  return { text: out + text.slice((blocks[n - 1] as Block).to), from: at, to: stop };
}

/** The first block of each part at a level: the headings of that level or higher. */
export function partStarts(blocks: Block[], level: number): number[] {
  return blocks.flatMap((b, i) => (b.level && b.level <= level ? [i] : []));
}

/** Where the run can go among its siblings: the index to move it before, for each place. */
export function placesOf(blocks: Block[], run: Run): number[] {
  if (run.level === "items") return [...Array(run.list.items.length + 1).keys()];
  if (run.level === "blocks") return [...Array(blocks.length + 1).keys()];
  const level = (blocks[run.heading] as Block).level as number;
  return [...partStarts(blocks, level), blocks.length];
}

/** Move a run to a place among its siblings (an index from `placesOf`). */
export function moveRun(text: string, blocks: Block[], run: Run, to: number): Moved | null {
  if (run.level === "items") return moveItems(text, run.list, run.start, run.end, to);
  return moveBlocks(text, blocks, run.start, run.end, to);
}

/** One step up or down: past the sibling above or below, or out of a top-level list at its edge. */
export function stepRun(text: string, blocks: Block[], run: Run, by: -1 | 1): Moved | null {
  if (run.level === "items") {
    const n = run.list.items.length;
    if (by < 0 && run.start > 0)
      return moveItems(text, run.list, run.start, run.end, run.start - 1);
    if (by > 0 && run.end < n - 1)
      return moveItems(text, run.list, run.start, run.end, run.end + 2);
    if (run.list.block === undefined) return null;
    if (run.start === 0 && run.end === n - 1) {
      const b = run.list.block;
      return moveBlocks(text, blocks, b, b, by < 0 ? b - 1 : b + 2);
    }
    const b = run.list.block;
    return liftItems(text, blocks, run.list, run.start, run.end, by < 0 ? b - 1 : b + 2);
  }
  if (run.level === "blocks")
    return moveBlocks(text, blocks, run.start, run.end, by < 0 ? run.start - 1 : run.end + 2);
  const starts = placesOf(blocks, run);
  const k = starts.indexOf(run.start);
  if (by < 0) {
    const prev = starts[k - 1];
    return prev === undefined ? null : moveBlocks(text, blocks, run.start, run.end, prev);
  }
  // Past the next part: before the part after it, or to the end.
  const after = starts[k + 2];
  return after === undefined ? null : moveBlocks(text, blocks, run.start, run.end, after);
}

/** To the first or last place among its siblings. */
export function edgeRun(
  text: string,
  blocks: Block[],
  run: Run,
  edge: "top" | "bottom",
): Moved | null {
  const places = placesOf(blocks, run);
  return moveRun(
    text,
    blocks,
    run,
    edge === "top" ? (places[0] as number) : (places[places.length - 1] as number),
  );
}

/**
 * The text the block menu's Copy puts on the clipboard: the unit's lines without the indent they
 * share, so a nested item pastes as an item where it lands: kept, an indent of four spaces pasted
 * as a code block (10 November 2026). Each line loses the same leading spaces and tabs, a
 * blank line no more than it has.
 */
export function copyOfUnit(slice: string): string {
  const lines = slice.split("\n");
  let common: string | null = null;
  for (const l of lines) {
    if (!l.trim()) continue;
    const lead = /^[ \t]*/.exec(l)?.[0] ?? "";
    if (common === null) common = lead;
    else {
      let n = 0;
      while (n < common.length && n < lead.length && common[n] === lead[n]) n++;
      common = common.slice(0, n);
    }
    if (!common) break;
  }
  if (!common) return lines.join("\n");
  const cut = common.length;
  return lines.map((l) => l.slice(Math.min(cut, /^[ \t]*/.exec(l)?.[0].length ?? 0))).join("\n");
}

/** The run a unit is, on its own. */
export function runOfUnit(u: Unit): Run {
  if (u.kind === "item") return { level: "items", list: u.list, start: u.index, end: u.index };
  if (u.kind === "section")
    return { level: "section", start: u.index, end: u.end, heading: u.index };
  return { level: "blocks", start: u.index, end: u.index };
}

/**
 * The text with a unit taken out, and one set of the blank lines around it: those after it, or,
 * for the last unit, those before it, so the blocks either side keep their gap.
 */
export function deleteUnit(
  text: string,
  u: { from: number; to: number },
): { text: string; at: number } {
  const lines = text.split("\n");
  const fm = text.slice(0, wordsFrom(text));
  const fmLines = fm ? fm.replace(/\r?\n$/, "").split("\n").length : 0;
  const l1 = text.slice(0, u.from).split("\n").length - 1;
  const l2 = text.slice(0, u.to).split("\n").length - 1;
  const head = lines.slice(0, l1);
  const tail = lines.slice(l2 + 1);
  const blank = (s: string | undefined) => (s ?? "").trim() === "";
  if (tail.every(blank)) {
    while (head.length > fmLines && blank(head[head.length - 1])) head.pop();
    const out = head.join("\n") + (head.length && text.endsWith("\n") ? "\n" : "");
    return { text: out, at: out.length };
  }
  if (head.length === fmLines || blank(head[head.length - 1]))
    while (tail.length && blank(tail[0])) tail.shift();
  const at = head.length ? head.join("\n").length + 1 : 0;
  return { text: [...head, ...tail].join("\n"), at };
}

// ---------------------------------------------------------------------------------------------
// Rule 6: the new text is read again, and nothing may read differently but the places.

const linesOf = (s: string) =>
  s
    .split("\n")
    .filter((l) => l.trim() !== "")
    // Spaces at a line's end show nothing, and a move may drop them (an empty item's "- ").
    .map((l) => l.trimEnd().replace(/^(\s*)\d+([.)])/, "$1#$2"))
    .sort();

/**
 * Whether the text after a move reads as the text before, rearranged: the same lines (numbers of
 * numbered items aside), the same blocks, and, for blocks moved whole, the same texts. `lists`
 * is how many more lists there are afterwards (1 when items leave their list as a list of their
 * own).
 */
export function readsTheSame(before: string, after: string, kind: "blocks" | "items", lists = 0) {
  const a = readBlocks(before);
  const b = readBlocks(after);
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  if (!same(linesOf(before.slice(a[0]?.from ?? 0)), linesOf(after.slice(b[0]?.from ?? 0))))
    return false;
  const texts = (s: string, bs: Block[], whole: boolean) =>
    bs
      .filter((x) => whole || !x.list)
      .map((x) => `${x.name.replace(/\d$/, "")}:${s.slice(x.from, x.to)}`)
      .sort();
  if (!same(texts(before, a, kind === "blocks"), texts(after, b, kind === "blocks"))) return false;
  // Every item keeps its first line and its depth.
  const items = (s: string, bs: Block[]) => {
    const out: string[] = [];
    const walk = (l: List, depth: number) => {
      for (const it of l.items) {
        const eol = s.indexOf("\n", it.from);
        out.push(
          `${depth}:${s.slice(it.from + it.prefix.length, eol < 0 || eol > it.to ? it.to : eol)}`,
        );
        for (const inner of it.lists) walk(inner, depth + 1);
      }
    };
    for (const x of bs) if (x.list) walk(x.list, 0);
    return out.sort();
  };
  if (!same(items(before, a), items(after, b))) return false;
  const count = (bs: Block[]) => bs.filter(isList).length;
  return count(b) === count(a) + lists && b.length === a.length + lists;
}

/**
 * As `readsTheSame`, reading only the part of the note a move changed, with one block more on
 * each side: the rest is the same text, read the same way, so a long note is checked quickly.
 */
export function readsTheSameAround(
  before: string,
  after: string,
  blocks: Block[],
  kind: "blocks" | "items",
  lists = 0,
): boolean {
  let s = 0;
  while (s < before.length && s < after.length && before[s] === after[s]) s++;
  let e = 0;
  while (
    e < before.length - s &&
    e < after.length - s &&
    before[before.length - 1 - e] === after[after.length - 1 - e]
  )
    e++;
  if (s === before.length && s === after.length) return true;
  // The blocks the change touches, and one more on each side.
  let i = blocks.findIndex((b) => b.to >= s);
  if (i < 0) i = blocks.length - 1;
  let j = blocks.length - 1;
  for (let k = blocks.length - 1; k >= 0; k--)
    if ((blocks[k] as Block).from <= before.length - e) {
      j = k;
      break;
    }
  i = Math.max(0, Math.min(i, j) - 1);
  j = Math.min(blocks.length - 1, Math.max(i, j) + 1);
  const from = i === 0 ? 0 : (blocks[i] as Block).from;
  const to = j === blocks.length - 1 ? before.length : (blocks[j] as Block).to;
  if (from > s || to < before.length - e) return readsTheSame(before, after, kind, lists);
  const shift = after.length - before.length;
  return readsTheSame(before.slice(from, to), after.slice(from, to + shift), kind, lists);
}
