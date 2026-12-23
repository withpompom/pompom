// What one block move carries, read by the core parser (docs/block-move-plan.md): a top-level block,
// a list item with everything under it, or a heading with its section. Lines are counted from 1, as
// the editor and the parser count them. The browser reads the same units from its own syntax tree;
// a shared corpus checks that the two agree (test/units.test.ts).
import type { List, ListItem, Root, RootContent } from "mdast";
import { parseNote } from "./parse.ts";

export type UnitKind = "block" | "item" | "section";

export interface Unit {
  kind: UnitKind;
  /** First and last line, from 1; blank lines after it are not part of it. */
  first: number;
  last: number;
  /** What it is, as the block menu names it. */
  label: string;
  /** A section's heading level. */
  level?: number;
  /** An item's list: numbered or not, and its bullet (`-`, `*`, `+`, `.` or `)`). */
  ordered?: boolean;
  bullet?: string;
  /** For a top-level block, its node type: `list` for a whole list. */
  type?: string;
}

export interface Block {
  first: number;
  last: number;
  type: string;
  /** A heading's level. */
  level?: number;
  node: RootContent;
}

/** The lines of the text, without their endings, as the parser counts them. */
export const linesOf = (text: string) => text.split(/\r\n|\r|\n/);

const BLOCK_ID_ALONE = /^\^[A-Za-z0-9-]+[ \t]*$/;

/** A picture alone on its line: `![[name]]` or `![words](address)`. */
const PICTURE_LINE = /^[ \t]*(?:!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\))[ \t]*$/;

/**
 * The note's top-level blocks after its properties, in order. A line holding only a block id, which
 * the parser takes out and gives to the block before it, is part of that block here too.
 */
export function blocksOf(text: string, tree: Root = parseNote("unit.md", text).tree): Block[] {
  const lines = linesOf(text);
  const out: Block[] = [];
  const children = tree.children.filter((c) => c.type !== "yaml" && c.position);
  for (const [i, c] of children.entries()) {
    const p = c.position as NonNullable<RootContent["position"]>;
    let last = p.end.line;
    const next = children[i + 1]?.position?.start.line ?? lines.length + 1;
    for (let l = last + 1; l < next; l++) {
      const t = lines[l - 1] ?? "";
      if (t.trim() === "") continue;
      if (BLOCK_ID_ALONE.test(t)) last = l;
      break;
    }
    // Pictures on lines of their own with no blank line between: a block each, as the editor's
    // margin shows them (1 November 2026; apps/web/src/blocks.ts, `readBlocks`).
    if (
      c.type === "paragraph" &&
      p.end.line > p.start.line &&
      lines.slice(p.start.line - 1, p.end.line).every((t) => PICTURE_LINE.test(t))
    ) {
      // A block id after them belongs to the last, as the editor reads it.
      for (let l = p.start.line; l <= p.end.line; l++)
        out.push({ first: l, last: l === p.end.line ? last : l, type: c.type, node: c });
      continue;
    }
    out.push({
      first: p.start.line,
      last,
      type: c.type,
      ...(c.type === "heading" ? { level: c.depth } : {}),
      node: c,
    });
  }
  return out;
}

/** The last line of a node that is not blank. */
function lastLine(lines: string[], first: number, last: number): number {
  let l = last;
  while (l > first && (lines[l - 1] ?? "").trim() === "") l--;
  return l;
}

const isTask = (i: ListItem) => typeof i.checked === "boolean";

function blockLabel(b: Block, lines: string[]): string {
  switch (b.type) {
    case "heading":
      return "Section";
    case "list":
      return "List";
    case "blockquote":
      return /^\s*>\s*\[![^\]]+\]/.test(lines[b.first - 1] ?? "") ? "Callout" : "Quote";
    case "code":
      return "Code";
    case "table":
      return "Table";
    case "paragraph": {
      const t = lines
        .slice(b.first - 1, b.last)
        .join("\n")
        .trim();
      return /^!\[\[[^\]]+\]\]$|^!\[[^\]]*\]\([^)]*\)$/.test(t) ? "Picture" : "Paragraph";
    }
    default:
      return "Block";
  }
}

/** The section a heading block starts ends at this block: before the next heading as high. */
export function sectionEnd(blocks: Block[], i: number): number {
  const level = blocks[i]?.level ?? 6;
  let j = i + 1;
  while (j < blocks.length && !((blocks[j]?.level ?? 7) <= level)) j++;
  return j - 1;
}

/** The innermost list item holding a line, with its list. */
function itemAt(list: List, line: number): { item: ListItem; list: List } | undefined {
  for (const item of list.children) {
    const p = item.position;
    if (!p || line < p.start.line || line > p.end.line) continue;
    for (const c of item.children)
      if (c.type === "list") {
        const inner = itemAt(c, line);
        if (inner) return inner;
      }
    return { item, list };
  }
  return undefined;
}

const markerOf = (line: string) => /^[ \t]*([-*+]|\d+[.)])/.exec(line)?.[1];

/**
 * The unit at a line: the innermost item holding it, the section of a heading on it, or the
 * top-level block. Undefined on a blank line between blocks or in the properties.
 */
export function unitAt(text: string, line: number, blocks = blocksOf(text)): Unit | undefined {
  const lines = linesOf(text);
  // A blank line is no block's, not even inside a list.
  if ((lines[line - 1] ?? "").trim() === "") return undefined;
  const i = blocks.findIndex((b) => b.first <= line && line <= b.last);
  const b = blocks[i];
  if (!b) return undefined;
  if (b.type === "heading") {
    const end = blocks[sectionEnd(blocks, i)] as Block;
    return {
      kind: "section",
      first: b.first,
      last: lastLine(lines, b.first, end.last),
      label: "Section",
      level: b.level as number,
      type: "heading",
    };
  }
  if (b.node.type === "list") {
    const hit = itemAt(b.node, line);
    if (hit?.item.position) {
      const first = hit.item.position.start.line;
      const mark = markerOf(lines[first - 1] ?? "") ?? "-";
      return {
        kind: "item",
        first,
        last: lastLine(lines, first, hit.item.position.end.line),
        label: isTask(hit.item) ? "Task" : "List item",
        ordered: hit.list.ordered === true,
        bullet: /\d/.test(mark) ? mark.replace(/\d+/, "") : mark,
      };
    }
  }
  return {
    kind: "block",
    first: b.first,
    last: lastLine(lines, b.first, b.last),
    label: blockLabel(b, lines),
    type: b.type,
    ...(b.type === "list"
      ? {
          ordered: (b.node as List).ordered === true,
          bullet: (markerOf(lines[b.first - 1] ?? "") ?? "-").replace(/\d+/, ""),
        }
      : {}),
  };
}

/** Every unit a note has, for checking the browser's reading against this one. */
export function allUnits(text: string): Unit[] {
  const out: Unit[] = [];
  const seen = new Set<string>();
  const blocks = blocksOf(text);
  const lines = linesOf(text);
  for (let l = 1; l <= lines.length; l++) {
    const u = unitAt(text, l, blocks);
    if (!u) continue;
    const key = `${u.kind}:${u.first}:${u.last}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(u);
    }
  }
  return out;
}

/** What a note's structure is, for checking that a move changed only what it meant to (rule 6). */
export interface Shape {
  /** Top-level blocks that are not lists: type and text, with their lines. */
  blocks: Array<{ first: number; last: number; key: string }>;
  /** Every list item: its depth and its first line's words, with its first line. */
  items: Array<{ first: number; key: string }>;
  /** Top-level lists, with their lines. */
  lists: Array<{ first: number; last: number }>;
}

export function shapeOf(text: string): Shape {
  const lines = linesOf(text);
  const shape: Shape = { blocks: [], items: [], lists: [] };
  const walk = (list: List, depth: number) => {
    for (const item of list.children) {
      const first = item.position?.start.line ?? 0;
      const words = (lines[first - 1] ?? "").replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]*/, "");
      shape.items.push({ first, key: `${depth}:${words}` });
      for (const c of item.children) if (c.type === "list") walk(c, depth + 1);
    }
  };
  for (const b of blocksOf(text)) {
    if (b.node.type === "list") {
      shape.lists.push({ first: b.first, last: b.last });
      walk(b.node, 0);
    } else
      shape.blocks.push({
        first: b.first,
        last: b.last,
        key: `${b.type}:${lines.slice(b.first - 1, b.last).join("\n")}`,
      });
  }
  return shape;
}

/** The non-blank lines of a text, sorted: what a move may only rearrange. */
export const lineSet = (lines: string[]) => lines.filter((l) => l.trim() !== "").sort();
