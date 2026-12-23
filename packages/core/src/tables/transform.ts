import type { Nodes, Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkOpenBrackets } from "../markdown/open-brackets.ts";
import {
  type Align,
  type LineSource,
  prefixOf,
  type Row,
  readTable,
  type Table,
} from "./reader.ts";

export interface Change {
  from: number;
  to: number;
  insert: string;
}
export interface Changed {
  text: string;
  changes: Change[];
  selection?: { anchor: number; head?: number };
}
export interface Refused {
  refused: string;
}
export type TableResult = Changed | Refused;

// The plan supplies these fixed messages. Use its stale-action refusal for an invalid target
// or unavailable action whose menu wording has not yet been specified.
export const unavailable: Refused = { refused: "The table changed, so nothing was done" };
export const outsideChanged: Refused = {
  refused: "That would change the text after the table, so nothing was done",
};

/** Keep UTF-16 offsets in the original note, but do not pass CRLF's CR as cell content. */
export function sourceLines(text: string): LineSource {
  const lines: { from: number; text: string }[] = [];
  let from = 0;
  for (;;) {
    const lf = text.indexOf("\n", from);
    const end = lf < 0 ? text.length : lf;
    lines.push({
      from,
      text: text.slice(from, end > from && text[end - 1] === "\r" ? end - 1 : end),
    });
    if (lf < 0) break;
    from = lf + 1;
  }
  return { lines: lines.length, line: (n) => lines[n - 1] ?? { from: text.length, text: "" } };
}

// Core's parse is the judge of where a table starts and ends (the reader alone would run on into
// HTML, lazy text or a fence's lines). The tables module stays browser-safe, so core's own parser
// (which imports Node) is handed in by the commands; until then a plain GFM parse stands in.
let blockParser: ((text: string) => Root) | undefined;
let fallback: ReturnType<typeof makeFallback> | undefined;
const makeFallback = () =>
  unified()
    .use(remarkParse)
    .use(remarkFrontmatter)
    .use(remarkGfm)
    .use(remarkOpenBrackets)
    .use(remarkMath);

/** Use core's own parser to find tables and definitions (the commands call this once). */
export function useBlockParser(parse: (text: string) => Root): void {
  blockParser = parse;
  trees.clear();
}

// A transform reads the same note several times (the table, its neighbours, the result).
const trees = new Map<string, Root>();
/** The note's tree by core's own parse when the commands gave it (records read tables by it). */
export function treeOf(text: string): Root {
  const kept = trees.get(text);
  if (kept) return kept;
  let tree: Root;
  if (blockParser) tree = blockParser(text);
  else {
    fallback ??= makeFallback();
    tree = fallback.runSync(fallback.parse(text)) as Root;
  }
  if (trees.size >= 4) trees.delete(trees.keys().next().value as string);
  trees.set(text, tree);
  return tree;
}

/** Each table core's parse finds: its header line and last line, counted from 1. */
export function tableLines(text: string): Map<number, number> {
  const found = new Map<number, number>();
  const walk = (node: Nodes) => {
    if (node.type === "table" && node.position)
      found.set(node.position.start.line, node.position.end.line);
    else if ("children" in node) for (const child of node.children) walk(child as Nodes);
  };
  walk(treeOf(text));
  return found;
}

/** A definition as the note writes it, and its label as references match it. */
export interface Definition {
  id: string;
  source: string;
}

/**
 * The note's link, image and footnote definitions, so that a cell parsed with them reads as it does
 * in the note (`[Zulu][z]` is Zulu). Each keeps its own spelling (an escaped `]` stays escaped);
 * a footnote needs only its label.
 */
export function definitionsOf(text: string): Definition[] {
  const out: Definition[] = [];
  // Every definition, link or footnote, writes `]:` after its label: a note without it has none,
  // and is not parsed for them (speed: a table's kinds are read when it is drawn).
  if (!text.includes("]:")) return out;
  const own = (node: Nodes) => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) return null;
    // A definition in a quote: its later lines lose their `>` marks.
    return text
      .slice(from, to)
      .split(/\r?\n/)
      .map((line, i) => (i === 0 ? line : line.replace(/^(?:[ \t]*>)*/, "")))
      .join("\n");
  };
  const walk = (node: Nodes) => {
    if (node.type === "definition") {
      const source = own(node);
      if (source) out.push({ id: node.identifier, source });
    } else if (node.type === "footnoteDefinition") {
      const first = own(node)?.split("\n", 1)[0] ?? "";
      const end = first.indexOf("]:");
      if (end > 0) out.push({ id: `^${node.identifier}`, source: `${first.slice(0, end + 2)} x` });
    } else if ("children" in node) for (const child of node.children) walk(child as Nodes);
  };
  walk(treeOf(text));
  return out;
}

/** The definitions a cell's source could refer to (by label, as references match them). */
export function definitionsFor(cell: string, all: readonly Definition[]): string {
  if (!all.length || !cell.includes("[")) return "";
  const seen = cell.toLowerCase().replace(/\s+/g, " ");
  return all
    .filter((d) => seen.includes(d.id.toLowerCase()))
    .map((d) => d.source)
    .join("\n");
}

/** A table written on its own (a rewrite, before it is put back): the reader alone reads it. */
export function readAlone(text: string): Table | null {
  const table = readTable(sourceLines(text), 1);
  return table && table.to === text.length ? table : null;
}

/** Read the table whose header is line `n`, as far as core's parse says it goes. */
function boundedTable(text: string, source: LineSource, n: number): Table | null {
  const last = tableLines(text).get(n);
  if (last === undefined) return null;
  const table = readTable(source, n, last);
  return table && table.lastLine === last ? table : null;
}

/** `first` is a line's start offset, not the reader's one-based line number. */
export function tableAt(text: string, first: number): Table | null {
  if (
    !Number.isInteger(first) ||
    first < 0 ||
    first > text.length ||
    (first > 0 && text[first - 1] !== "\n")
  )
    return null;
  const source = sourceLines(text);
  let n = 1;
  while (n <= source.lines && source.line(n).from < first) n++;
  return n <= source.lines && source.line(n).from === first ? boundedTable(text, source, n) : null;
}
export const rowText = (text: string, row: Row) => text.slice(row.from, row.to);
export const words = (text: string, row: Row) =>
  row.cells.map((c) => text.slice(c.textFrom, c.textTo));
export const ending = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
export const delimiter = (align: Align, width = 3 + (align === "center" ? 2 : align ? 1 : 0)) =>
  (align === "left" || align === "center" ? ":" : "") +
  "-".repeat(Math.max(3, width - (align === "center" ? 2 : align ? 1 : 0))) +
  (align === "right" || align === "center" ? ":" : "");

/** Quote marks and list indentation belong to their line, not to its first cell. */
export function rowPrefix(text: string, row: Row): string {
  const line = rowText(text, row);
  const end = prefixOf(line).end;
  return line.slice(0, end) + (line.slice(end).match(/^[ \t]*/)?.[0] ?? "");
}
export function changed(text: string, from: number, to: number, insert: string): Changed {
  return text.slice(from, to) === insert
    ? { text, changes: [] }
    : {
        text: text.slice(0, from) + insert + text.slice(to),
        changes: [{ from, to, insert }],
      };
}

/**
 * Whether everything outside an edit reads as it did: every block and inline that core's parse
 * finds wholly before `from` or after the edit is there afterwards too, with the same place in the
 * tree and the same span (shifted past the edit). A list item taking the new lines in, a fence or
 * a table running on, or a paragraph changing what it belongs to all show as a difference.
 * Bytes outside the edit are never rewritten, so only how they are read can change.
 */
export function outsideSame(before: string, after: string, from: number, to: number): boolean {
  const shift = after.length - before.length;
  const outline = (text: string, end: number, delta: number) => {
    const out: string[] = [];
    const walk = (node: Nodes, path: string) => {
      const here = `${path}>${node.type}`;
      const start = node.position?.start.offset;
      const stop = node.position?.end.offset;
      if (start !== undefined && stop !== undefined && node.type !== "root") {
        if (stop <= from) out.push(`${here}@${start}-${stop}`);
        else if (start >= end) out.push(`${here}@${start - delta}-${stop - delta}`);
      }
      if ("children" in node) for (const child of node.children) walk(child as Nodes, here);
    };
    walk(treeOf(text), "");
    return out.join("\n");
  };
  return outline(before, to, 0) === outline(after, to + shift, shift);
}

/** Re-read the proposed table in place before allowing a whole-note replacement. */
export function replaceTable(
  text: string,
  table: Table,
  insert: string,
  separate = false,
): TableResult {
  // Read on its own, a table's lines may mean something else (four spaces of a list item's indent
  // are code), so it is read by the reader alone here, and judged by core's parse in place below.
  const expected = readAlone(insert);
  if (!expected) return outsideChanged;
  let gap = "";
  const tail = text.slice(table.to);
  if (separate && tail) {
    const next = tail.replace(/^\r?\n/, "").split(/\r?\n/, 1)[0] ?? "";
    const content = next.slice(prefixOf(next).end).trim();
    // A block id must stay attached to its table. An existing blank line stays byte-for-byte.
    if (content && !/^\^[\w-]+$/.test(content))
      gap = ending(text) + rowPrefix(insert, expected.body.at(-1) ?? expected.delimiter);
  }
  const result = changed(text, table.from, table.to, insert + gap);
  const again = tableAt(result.text, table.from);
  if (
    !again ||
    again.to !== table.from + insert.length ||
    again.columns !== expected.columns ||
    again.body.length !== expected.body.length
  )
    return outsideChanged;
  if (!outsideSame(text, result.text, table.from, table.to)) return outsideChanged;
  return result;
}
