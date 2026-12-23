// A diff that understands markdown. It compares two versions of a note as data a screen can draw:
// properties field by field, then the body block by block (a moved block is a move), then words
// inside a changed block (characters for Chinese and other text with no spaces, lines for code).
// It reads no files and no git.

import type { ListItem, Root, RootContent, TableRow } from "mdast";
import { parseNote } from "../markdown/parse.ts";
import { parse as parseYaml } from "../yaml-quiet.ts";

/** One change to a property. Lists give the values added or removed; other values give old and new. */
export type PropertyChange =
  | { field: string; change: "added"; values: unknown[] }
  | { field: string; change: "removed"; values: unknown[] }
  | { field: string; change: "changed"; old: unknown; new: unknown };

export type BlockKind =
  | "paragraph"
  | "heading"
  | "listItem"
  | "tableRow"
  | "tableRule"
  | "code"
  | "math"
  | "callout"
  | "quote"
  | "html"
  | "rule"
  | "blank"
  | "other";

/**
 * A piece of a note. Lines count from 1 in the whole note, front matter included.
 *
 * The range convention: `lines` names whole lines, `from` to `to` inclusive, and the block owns every
 * byte of them, including the line ending of its last line (nothing if the note ends without one).
 * A block owns the blank lines (and any other lines no block claims) before its content, back to
 * where the block before it ends, so a block that moves or is added takes its spacing with it and
 * its neighbours are not touched. The first block starts at the top of the body, and the last runs
 * to the end of the note, so blank lines at the end of the note are the last block's. A body of
 * blank lines only is one block of kind `blank`. So the blocks of one version never overlap, every
 * byte of the body (everything after the front matter) belongs to exactly one block, and joining
 * the `text` of the blocks of a version gives the body back. There is no other gap. A block is
 * changed whenever any byte it owns differs, line endings and blank lines included.
 */
export interface DiffBlock {
  kind: BlockKind;
  /**
   * The block exactly as written, byte for byte: the whole lines the range names, each with its own
   * line ending, so putting `text` back over those lines restores the block. A list item's text is
   * the item's own lines (marker and indentation included); nested list items are blocks of their
   * own, and list markers that share a line make one block. Nothing is normalised: `\r\n`, Unicode
   * forms, a byte-order mark and every space stay as they were. Only `key`, which is for matching,
   * is normalised.
   */
  text: string;
  /**
   * What the block says, for matching and for the word diff: `text` without a list marker and
   * without trailing spaces (except in code, maths and HTML, where every space counts).
   */
  key: string;
  lines: { from: number; to: number };
}

/** A run of text that is the same in both versions, only in the first, or only in the second. */
export interface DiffPart {
  op: "equal" | "removed" | "added";
  text: string;
}

export type DiffUnit = "word" | "line";

export type BlockChange =
  | { type: "added"; after: DiffBlock }
  | { type: "removed"; before: DiffBlock }
  | { type: "changed"; before: DiffBlock; after: DiffBlock; unit: DiffUnit; parts: DiffPart[] }
  /** `parts` and `unit` are there only when the block was edited as well as moved. */
  | {
      type: "moved";
      before: DiffBlock;
      after: DiffBlock;
      unit?: DiffUnit;
      parts?: DiffPart[];
    };

export interface NoteDiff {
  /** True when the two texts differ in any way a reader would see. */
  changed: boolean;
  properties: PropertyChange[];
  /** Set instead of `properties` when the front matter of either version is not a YAML map. */
  propertiesText?: { before: string; after: string; parts: DiffPart[] };
  /** In the order of the second version, with removed blocks where they used to be. */
  blocks: BlockChange[];
}

// ---------------------------------------------------------------------------------------------
// Longest common subsequence (Myers' algorithm)

/** Gives up past this many differences, and the caller treats the stretch as replaced. */
const MAX_EDITS = 3000;

/**
 * Index pairs of a longest common subsequence. When the two are too different to finish, the pairs
 * proven so far (the same start and the same end) are returned, `incomplete` is set, and the stretch
 * between is left unmatched, or, with `fill`, matched greedily in order (every pair in order, but
 * not always the most pairs possible).
 */
export function commonPairs(
  a: number[],
  b: number[],
  fill = false,
): { pairs: Array<[number, number]>; incomplete: boolean } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const pairs: Array<[number, number]> = [];
  let incomplete = false;
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  if (endA > start && endB > start) {
    const middle = myers(a.slice(start, endA), b.slice(start, endB));
    if (middle) for (const [i, j] of middle) pairs.push([i + start, j + start]);
    else {
      incomplete = true;
      if (fill) for (const pair of greedyPairs(a, b, start, endA, start, endB)) pairs.push(pair);
    }
  }
  for (let i = 0; endA + i < a.length; i++) pairs.push([endA + i, endB + i]);
  return { pairs, incomplete };
}

/** Pairs equal items of two stretches in order: each of the second takes the next unused equal one. */
function greedyPairs(
  a: number[],
  b: number[],
  a0: number,
  a1: number,
  b0: number,
  b1: number,
): Array<[number, number]> {
  const slots = new Map<number, { list: number[]; at: number }>();
  for (let i = a0; i < a1; i++) {
    const slot = slots.get(a[i] as number);
    if (slot) slot.list.push(i);
    else slots.set(a[i] as number, { list: [i], at: 0 });
  }
  const pairs: Array<[number, number]> = [];
  let floor = a0;
  for (let j = b0; j < b1; j++) {
    const slot = slots.get(b[j] as number);
    if (!slot) continue;
    while (slot.at < slot.list.length && (slot.list[slot.at] as number) < floor) slot.at++;
    if (slot.at >= slot.list.length) continue;
    const i = slot.list[slot.at++] as number;
    pairs.push([i, j]);
    floor = i + 1;
  }
  return pairs;
}

function myers(a: number[], b: number[]): Array<[number, number]> | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  search: for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[off + k - 1] as number) < (v[off + k + 1] as number)))
        x = v[off + k + 1] as number;
      else x = (v[off + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        trace.push(v.slice(off - d, off + d + 1));
        break search;
      }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  if (found < 0) return null;

  const pairs: Array<[number, number]> = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1] as Int32Array;
    const at = (k: number) => prev[k + d - 1] as number;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      pairs.push([x, y]);
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    pairs.push([x, y]);
  }
  return pairs.reverse();
}

/** Turn strings into small integers so that comparing them is cheap. */
export function intern(lists: string[][]): number[][] {
  const ids = new Map<string, number>();
  return lists.map((list) =>
    list.map((s) => {
      let id = ids.get(s);
      if (id === undefined) {
        id = ids.size;
        ids.set(s, id);
      }
      return id;
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Words, characters and lines

// Scripts written without spaces: each character is its own unit.
const UNSPACED =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
const TOKEN = new RegExp(`\\s+|[${UNSPACED}]|[^\\s${UNSPACED}\\p{P}\\p{S}]+|.`, "gsu");

export function wordTokens(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

function lineTokens(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Group runs of changes into one removal then one addition, and merge touching equal runs. */
function tidy(parts: DiffPart[], mergeSpaces: boolean): DiffPart[] {
  let work = parts;
  if (mergeSpaces) {
    // Spaces between two changed words belong to the change, which reads as one edit.
    work = [];
    parts.forEach((part, i) => {
      const before = parts[i - 1];
      const after = parts[i + 1];
      if (
        part.op === "equal" &&
        /^\s+$/.test(part.text) &&
        before &&
        before.op !== "equal" &&
        after &&
        after.op !== "equal"
      ) {
        work.push({ op: "removed", text: part.text }, { op: "added", text: part.text });
      } else work.push(part);
    });
  }
  const out: DiffPart[] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) out.push({ op: "removed", text: removed });
    if (added) out.push({ op: "added", text: added });
    removed = "";
    added = "";
  };
  for (const part of work) {
    if (part.op === "removed") removed += part.text;
    else if (part.op === "added") added += part.text;
    else {
      flush();
      const last = out[out.length - 1];
      if (last?.op === "equal") last.text += part.text;
      else out.push({ ...part });
    }
  }
  flush();
  return out;
}

function diffTokens(a: string[], b: string[], mergeSpaces: boolean): DiffPart[] {
  const [ia, ib] = intern([a, b]) as [number[], number[]];
  const { pairs } = commonPairs(ia, ib);
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  const catchUp = (toI: number, toJ: number) => {
    if (i < toI) parts.push({ op: "removed", text: a.slice(i, toI).join("") });
    if (j < toJ) parts.push({ op: "added", text: b.slice(j, toJ).join("") });
  };
  for (const [pi, pj] of pairs) {
    catchUp(pi, pj);
    parts.push({ op: "equal", text: a[pi] as string });
    i = pi + 1;
    j = pj + 1;
  }
  catchUp(a.length, b.length);
  return tidy(parts, mergeSpaces);
}

function diffText(before: string, after: string, unit: DiffUnit): DiffPart[] {
  return unit === "line"
    ? diffTokens(lineTokens(before), lineTokens(after), false)
    : diffTokens(wordTokens(before), wordTokens(after), true);
}

// ---------------------------------------------------------------------------------------------
// Properties

export type YamlMap = Record<string, unknown>;

function readMap(text: string | undefined): YamlMap | undefined {
  if (text === undefined || text.trim() === "") return {};
  try {
    const value: unknown = parseYaml(text);
    if (value === null || value === undefined) return {};
    if (typeof value === "object" && !Array.isArray(value)) return value as YamlMap;
  } catch {
    // Compared as text below.
  }
  return undefined;
}

/** Thrown by `same` when a shared work budget runs out. */
class OutOfBudget extends Error {}

/** Work allowed for one comparison of two values, in nodes and keys looked at. */
const SAME_BUDGET = 1_000_000;

/**
 * Same value, structurally. Mapping keys may come in any order, list items may not. Safe for the
 * cycles YAML anchors can make: a pair already being compared is taken as equal. Iterative, so a
 * deep or cyclic value cannot run out of stack; every node and key looked at is charged to
 * `budget`, and `OutOfBudget` is thrown when it runs out.
 */
function same(a: unknown, b: unknown, budget = { left: SAME_BUDGET }): boolean {
  const seen = new Map<object, Set<object>>();
  const stack: Array<[unknown, unknown]> = [[a, b]];
  for (let pair = stack.pop(); pair; pair = stack.pop()) {
    const [x, y] = pair;
    if (--budget.left < 0) throw new OutOfBudget();
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") {
      if (Number.isNaN(x) && Number.isNaN(y)) continue;
      return false;
    }
    if (typeof x !== "object" || typeof y !== "object" || x === null || y === null) return false;
    const partners = seen.get(x) ?? new Set<object>();
    if (partners.has(y)) continue;
    partners.add(y);
    seen.set(x, partners);
    if (x instanceof Date || y instanceof Date) {
      if (x instanceof Date && y instanceof Date && Object.is(x.getTime(), y.getTime())) continue;
      return false;
    }
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
      budget.left -= x.length;
      if (budget.left < 0) throw new OutOfBudget();
      for (let i = x.length - 1; i >= 0; i--) stack.push([x[i], y[i]]);
      continue;
    }
    const keys = Object.keys(x);
    const other = Object.keys(y);
    budget.left -= keys.length + other.length;
    if (budget.left < 0) throw new OutOfBudget();
    if (keys.length !== other.length) return false;
    for (const k of keys) {
      if (!Object.hasOwn(y, k)) return false;
      stack.push([(x as YamlMap)[k], (y as YamlMap)[k]]);
    }
  }
  return true;
}

/** Same, or not known to be the same within the work allowed: then taken as changed. */
function sameWithin(a: unknown, b: unknown): boolean {
  try {
    return same(a, b);
  } catch (error) {
    if (error instanceof OutOfBudget) return false;
    throw error;
  }
}

const asValues = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

/** Work allowed for numbering the items of one pair of lists, in nodes looked at. */
const CLASSIFY_BUDGET = 1_000_000;
/** How deep, and how many children wide, the structural hash of an object looks. */
const HASH_DEPTH = 3;
const HASH_WIDTH = 16;

/**
 * A string that is the same for structurally equal values, as `same` reads them. It looks only to
 * a fixed depth and width, so cycles end and cost is bounded; different values may share a hash.
 */
function hashOf(v: unknown, depth: number, budget: { left: number }): string {
  budget.left--;
  if (typeof v !== "object" || v === null) return `${typeof v}:${String(v)}`;
  if (v instanceof Date) return `date:${v.getTime()}`;
  if (depth <= 0 || budget.left < 0) return "…";
  if (Array.isArray(v))
    return `[${v.length}:${v
      .slice(0, HASH_WIDTH)
      .map((x) => hashOf(x, depth - 1, budget))
      .join(",")}]`;
  const all = Object.keys(v);
  budget.left -= all.length;
  if (budget.left < 0) return "…";
  const keys = all.sort();
  return `{${keys.length}:${keys
    .slice(0, HASH_WIDTH)
    .map((k) => `${k.length}${k}=${hashOf((v as YamlMap)[k], depth - 1, budget)}`)
    .join(",")}}`;
}

/**
 * Give equal items the same number, or null when that costs more than the budget. Plain values go
 * through a map; objects are bucketed by a bounded structural hash and compared within a bucket.
 */
function classify(items: unknown[]): number[] | null {
  const budget = { left: CLASSIFY_BUDGET };
  let next = 0;
  const plain = new Map<unknown, number>();
  const buckets = new Map<string, Array<[unknown, number]>>();
  const ids: number[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      budget.left--;
      let id = plain.get(item);
      if (id === undefined) {
        id = next++;
        plain.set(item, id);
      }
      ids.push(id);
      continue;
    }
    const hash = hashOf(item, HASH_DEPTH, budget);
    let bucket = buckets.get(hash);
    if (!bucket) {
      bucket = [];
      buckets.set(hash, bucket);
    }
    let id = -1;
    try {
      for (const [rep, repId] of bucket) {
        if (same(rep, item, budget)) {
          id = repId;
          break;
        }
      }
    } catch (error) {
      if (error instanceof OutOfBudget) return null;
      throw error;
    }
    if (budget.left < 0) return null;
    if (id < 0) {
      id = next++;
      bucket.push([item, id]);
    }
    ids.push(id);
  }
  return ids;
}

/**
 * Two lists of one field. Items are compared by occurrence, so a repeated item added or removed
 * shows. If items were added or removed and the ones that stayed changed order, the change is not
 * separable and the complete old and new lists are given.
 */
function diffLists(field: string, old: unknown[], now: unknown[]): PropertyChange[] {
  const ids = classify([...old, ...now]);
  if (!ids) return [{ field, change: "changed", old, new: now }];
  const a = ids.slice(0, old.length);
  const b = ids.slice(old.length);
  const left = new Map<number, number>();
  const right = new Map<number, number>();
  for (const id of a) left.set(id, (left.get(id) ?? 0) + 1);
  for (const id of b) right.set(id, (right.get(id) ?? 0) + 1);
  let kept = 0;
  for (const [id, n] of left) kept += Math.min(n, right.get(id) ?? 0);

  const { pairs } = commonPairs(a, b);
  if (pairs.length < kept) return [{ field, change: "changed", old, new: now }];
  const keptOld = new Set(pairs.map(([i]) => i));
  const keptNew = new Set(pairs.map(([, j]) => j));
  const removed = old.filter((_, i) => !keptOld.has(i));
  const added = now.filter((_, j) => !keptNew.has(j));
  const out: PropertyChange[] = [];
  if (removed.length) out.push({ field, change: "removed", values: removed });
  if (added.length) out.push({ field, change: "added", values: added });
  return out;
}

/** Field-by-field changes between two parsed property maps. Exported for the tests. */
export function diffMaps(before: YamlMap, after: YamlMap): PropertyChange[] {
  const out: PropertyChange[] = [];
  const fields = [
    ...Object.keys(before),
    ...Object.keys(after).filter((k) => !Object.hasOwn(before, k)),
  ];
  for (const field of fields) {
    const inBefore = Object.hasOwn(before, field);
    const inAfter = Object.hasOwn(after, field);
    const old = before[field];
    const now = after[field];
    if (!inBefore) out.push({ field, change: "added", values: asValues(now) });
    else if (!inAfter) out.push({ field, change: "removed", values: asValues(old) });
    else if (!sameWithin(old, now)) {
      if (Array.isArray(old) && Array.isArray(now)) out.push(...diffLists(field, old, now));
      else out.push({ field, change: "changed", old, new: now });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Blocks

/** Line endings made `\n`, Unicode composed, and a byte-order mark at the start left out. */
const normalise = (text: string) => text.normalize("NFC").replace(/\r\n?/g, "\n").replace(/^﻿/, "");

const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;

/** Kinds where every space counts. */
const EXACT = new Set<BlockKind>(["code", "math", "html"]);

/**
 * The blocks of `text`. Line numbers are the parser's, plus `base`. Each block's `text` is the
 * whole lines of its range, so it is always the exact source slice.
 */
function blocksOf(text: string, tree: Root, base: number): DiffBlock[] {
  const blocks: DiffBlock[] = [];
  const lines = text.split("\n");
  // A text that ends with a line break has no line after it.
  const realLines = text.endsWith("\n") ? lines.length - 1 : lines.length;

  /** The last line a node covers. Its end offset is exclusive, and may sit just after a line break. */
  const lastLine = (startLine: number, from: number, to: number) => {
    let breaks = 0;
    for (let i = from; i < to; i++) if (text.charCodeAt(i) === 10) breaks++;
    if (text.charCodeAt(to - 1) === 10) breaks--;
    return Math.min(realLines, startLine + breaks);
  };

  const make = (kind: BlockKind, startLine: number, endLine: number, keySource: string) => {
    const raw = lines.slice(startLine - 1, endLine).join("\n");
    blocks.push({
      kind,
      text: raw,
      key: EXACT.has(kind) ? raw : keySource.trimEnd(),
      lines: { from: startLine + base, to: endLine + base },
    });
  };

  const span = (kind: BlockKind, node: RootContent | TableRow) => {
    const s = node.position?.start;
    const e = node.position?.end;
    if (s?.offset === undefined || e?.offset === undefined) return;
    make(kind, s.line, lastLine(s.line, s.offset, e.offset), text.slice(s.offset, e.offset));
  };

  const walk = (node: RootContent, bound = Number.POSITIVE_INFINITY) => {
    switch (node.type) {
      case "paragraph":
      case "heading":
      case "code":
      case "math":
      case "html":
        span(node.type, node);
        return;
      case "thematicBreak":
        span("rule", node);
        return;
      case "blockquote":
        span(node.data?.callout ? "callout" : "quote", node);
        return;
      case "list":
        node.children.forEach((item, i) => {
          // An item never reaches into the next one, whatever the parser says.
          const next = node.children[i + 1]?.position?.start.offset ?? Number.POSITIVE_INFINITY;
          listItem(item, Math.min(bound, next));
        });
        return;
      case "table":
        node.children.forEach((row, i) => {
          span("tableRow", row);
          if (i === 0) {
            // The line under the header holds the column alignment.
            const line = (row.position?.end.line ?? 0) + 1;
            const rule = lines[line - 1];
            if (rule !== undefined && line <= realLines) make("tableRule", line, line, rule);
          }
        });
        return;
      default:
        span("other", node);
    }
  };

  const listItem = (item: ListItem, bound: number) => {
    const s = item.position?.start;
    const e = item.position?.end;
    if (s?.offset === undefined || e?.offset === undefined) return;
    const end = Math.max(s.offset + 1, Math.min(e.offset, bound));
    const nested = item.children.findIndex((c) => c.type === "list");
    const first = nested < 0 ? undefined : item.children[nested]?.position?.start;
    let stop = end;
    let endLine: number;
    if (first?.offset !== undefined && first.offset < end) {
      // The item's own lines end where its nested list begins.
      stop = first.offset;
      endLine = Math.max(s.line, first.line - 1);
      while (endLine > s.line && (lines[endLine - 1] ?? "").trim() === "") endLine--;
    } else endLine = lastLine(s.line, s.offset, end);
    const marker = LIST_MARKER.exec(text.slice(s.offset, stop))?.[0].length ?? 0;
    const keySource = text.slice(s.offset + marker, stop);
    const prev = blocks[blocks.length - 1];
    if (prev?.kind === "listItem" && prev.lines.from === s.line + base) {
      // Markers that share a line (`- - child`) are one block: one restorable range per line.
      prev.lines.to = Math.max(prev.lines.to, endLine + base);
      prev.text = lines.slice(prev.lines.from - base - 1, prev.lines.to - base).join("\n");
      prev.key = `${prev.key} ${keySource.trimEnd()}`.trim();
    } else make("listItem", s.line, endLine, keySource);
    if (nested >= 0) for (const child of item.children.slice(nested)) walk(child, end);
  };

  for (const node of tree.children) walk(node);
  return blocks;
}

const DELIMITER = /^---[ \t]*$/;

/** The properties block at the top of a note, and how many lines it takes. Delimiters are whole lines. */
function frontMatter(lines: string[]): { yaml?: string; lines: number } {
  if (!DELIMITER.test(lines[0] ?? "")) return { lines: 0 };
  for (let i = 1; i < lines.length; i++)
    if (DELIMITER.test(lines[i] as string))
      return { yaml: lines.slice(1, i).join("\n"), lines: i + 1 };
  return { lines: 0 };
}

/**
 * A note's properties as `diffNotes` reads them: the front matter as a map, `{}` when there is
 * none, undefined when it is not a YAML map.
 */
export function propertiesOf(text: string): YamlMap | undefined {
  return readMap(frontMatter(normalise(text).split("\n")).yaml);
}

/**
 * A stretch of the body between blank lines. Parsing a long note whole is slow, so the two
 * versions are first compared chunk by chunk and only the stretches that differ are parsed.
 */
interface Chunk {
  text: string;
  /** First and last line of the chunk in the body, from 0. */
  from: number;
  to: number;
  /**
   * The lines the chunk owns, from 0: its own, the blank lines before it back to the chunk before,
   * and for the last chunk the blank lines after it. The owned ranges of all chunks tile the body.
   */
  ownFrom: number;
  ownTo: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Where a line may open an HTML block that carries on past blank lines, and what ends it. */
const HTML_PREFIX = "[ \\t]*(?:>[ \\t]*)*(?:(?:[-*+]|\\d{1,9}[.)])[ \\t]+)?";
const HTML_OPENERS: Array<{ open: RegExp; end: RegExp }> = [
  {
    open: new RegExp(`^${HTML_PREFIX}<(?:script|pre|style|textarea)(?=[ \\t>]|$)`, "i"),
    end: /<\/(?:script|pre|style|textarea)>/i,
  },
  { open: new RegExp(`^${HTML_PREFIX}<!--`), end: /-->/ },
  { open: new RegExp(`^${HTML_PREFIX}<\\?`), end: /\?>/ },
  { open: new RegExp(`^${HTML_PREFIX}<!\\[CDATA\\[`), end: /\]\]>/ },
  { open: new RegExp(`^${HTML_PREFIX}<![A-Za-z]`), end: />/ },
];

/**
 * Split at blank lines, except inside fenced code, `$$` maths and the HTML blocks that go on to
 * a closing line (`<script>`, comments and the like), which the parser reads as one block. A
 * stretch that starts with indentation belongs to the chunk before it, as the rest of a list item
 * does.
 */
function chunksOf(lines: string[]): Chunk[] {
  const spans: Array<[number, number]> = [];
  let start = -1;
  let fence: string | undefined;
  let html: RegExp | undefined;
  lines.forEach((line, i) => {
    if (fence === undefined && html === undefined && line.trim() === "") {
      if (start >= 0) spans.push([start, i - 1]);
      start = -1;
      return;
    }
    if (start < 0) start = i;
    const trimmed = line.trim();
    if (html !== undefined) {
      if (html.test(line)) html = undefined;
    } else if (fence !== undefined) {
      const closing =
        fence === "$$"
          ? trimmed === "$$"
          : new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line);
      if (closing) fence = undefined;
    } else {
      const open = FENCE.exec(line);
      if (open) fence = open[1] as string;
      else if (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$")) fence = "$$";
      else
        for (const kind of HTML_OPENERS) {
          const m = kind.open.exec(line);
          // An end on the opening line itself closes the block there.
          if (m && !kind.end.test(line.slice(m[0].length))) html = kind.end;
          if (m) break;
        }
    }
  });
  if (start >= 0) spans.push([start, lines.length - 1]);

  const merged: Array<[number, number]> = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && /^(\t| {2,})/.test(lines[span[0]] as string)) last[1] = span[1];
    else merged.push([...span]);
  }
  const real = lines.length - (lines[lines.length - 1] === "" ? 1 : 0);
  return merged.map(([from, to], i) => ({
    text: lines.slice(from, to + 1).join("\n"),
    from,
    to,
    ownFrom: i === 0 ? 0 : (merged[i - 1] as [number, number])[1] + 1,
    ownTo: i + 1 < merged.length ? to : real - 1,
  }));
}

/** The blocks of a stretch of the body, from its first line to its last. */
function stretchBlocks(lines: string[], firstLine: number, from: number, to: number): DiffBlock[] {
  const text = lines.slice(from, to + 1).join("\n");
  const base = firstLine + from - 1;
  const tree = parseNote("diff.md", text).tree;
  const whole = (): DiffBlock[] => [
    {
      kind: "paragraph",
      text,
      key: text.trimEnd(),
      lines: { from: base + 1, to: base + to - from + 1 },
    },
  ];
  if (tree.children.some((c) => !c.position)) return whole();
  const blocks = blocksOf(text, tree, base);
  const head = blocks[0];
  if (!head) return whole();
  // The stretch starts with its first block and ends with its last, even if the parser's ranges
  // say otherwise: the chunks around it are cut at these lines.
  head.lines.from = base + 1;
  const tail = blocks.reduce((a, b) => (b.lines.from >= a.lines.from ? b : a), head);
  tail.lines.to = base + to - from + 1;
  return blocks;
}

/**
 * Stand-ins for the chunks that are the same in both versions, marked by what they are and not by
 * their text: the number says which pair of chunks they stand for.
 */
const ANCHORS = new WeakMap<DiffBlock, number>();

/**
 * A chunk whose every line starts with a letter can only be one paragraph: nothing that starts
 * with a letter is a heading, list, quote, fence, table, rule, HTML or indented code, and no
 * line can be the underline of a setext heading. Such a chunk is read without the parser.
 */
const plainParagraph = (chunk: Chunk, lines: string[]) => {
  for (let i = chunk.from; i <= chunk.to; i++)
    if (!/^\p{L}/u.test(lines[i] as string)) return false;
  return true;
};

/**
 * Blocks of a note for matching. A chunk that is the same in both versions (`stay`) is not
 * parsed: it stands in as one marker block that the matching keeps in place. Chunks that differ
 * and touch are parsed together, as one stretch of source.
 */
function reduce(
  chunks: Chunk[],
  stay: Map<number, number>,
  lines: string[],
  firstLine: number,
): DiffBlock[] {
  const out: DiffBlock[] = [];
  let i = 0;
  while (i < chunks.length) {
    const chunk = chunks[i] as Chunk;
    const k = stay.get(i);
    const line = firstLine + chunk.from;
    if (k !== undefined) {
      const anchor: DiffBlock = {
        kind: "other",
        text: "",
        key: "",
        lines: { from: line, to: firstLine + chunk.to },
      };
      ANCHORS.set(anchor, k);
      out.push(anchor);
      i++;
    } else if (plainParagraph(chunk, lines)) {
      out.push({
        kind: "paragraph",
        text: chunk.text,
        key: chunk.text.trimEnd(),
        lines: { from: line, to: firstLine + chunk.to },
      });
      i++;
    } else {
      let j = i;
      const next = (n: number) =>
        n < chunks.length && !stay.has(n) && !plainParagraph(chunks[n] as Chunk, lines);
      while (next(j + 1)) j++;
      for (const b of stretchBlocks(lines, firstLine, chunk.from, (chunks[j] as Chunk).to))
        out.push(b);
      i = j + 1;
    }
  }
  return out;
}

/**
 * Make the ranges of a version's blocks tile its body. Each block ends where its content ends
 * (but before the next block starts), and starts on the line after the one before it ends, so it
 * owns the blank lines before its content. The first block starts at the top of the body and the
 * last runs to the last line. Blocks that start on the same line are one block. A body that has
 * lines but no block is one `blank` block.
 */
function tile(blocks: DiffBlock[], first: number, last: number): DiffBlock[] {
  if (last < first) return [];
  const sorted = blocks
    .map((block, i) => ({ block, i }))
    .sort((x, y) => x.block.lines.from - y.block.lines.from || x.i - y.i)
    .map((x) => x.block);
  const out: DiffBlock[] = [];
  for (const block of sorted) {
    block.lines.from = Math.min(Math.max(block.lines.from, first), last);
    block.lines.to = Math.min(Math.max(block.lines.to, block.lines.from), last);
    const prev = out[out.length - 1];
    if (prev && block.lines.from <= prev.lines.from) {
      prev.key = `${prev.key} ${block.key}`.trim();
      prev.lines.to = Math.max(prev.lines.to, block.lines.to);
    } else out.push(block);
  }
  if (!out.length) return [{ kind: "blank", text: "", key: "", lines: { from: first, to: last } }];
  out.forEach((b, i) => {
    const next = out[i + 1];
    if (next) b.lines.to = Math.min(b.lines.to, next.lines.from - 1);
    else b.lines.to = last;
  });
  out.forEach((b, i) => {
    b.lines.from = i === 0 ? first : (out[i - 1] as DiffBlock).lines.to + 1;
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Matching blocks between versions

const keyOf = (b: DiffBlock) => {
  const anchor = ANCHORS.get(b);
  return anchor === undefined ? `${b.kind}\0${b.key}` : `anchor:${anchor}`;
};

/** The words of a block and how often each occurs, for judging how alike two blocks are. */
interface Bag {
  words: Map<string, number>;
  total: number;
}

function bagOf(block: DiffBlock): Bag {
  const words = new Map<string, number>();
  let total = 0;
  for (const t of wordTokens(block.key))
    if (!/^\s+$/.test(t)) {
      words.set(t, (words.get(t) ?? 0) + 1);
      total++;
    }
  return { words, total };
}

/** The share of words two blocks have in common, from 0 to 1. */
function dice(a: Bag, b: Bag): number {
  if (a.total + b.total === 0) return 1;
  const [small, large] = a.words.size <= b.words.size ? [a.words, b.words] : [b.words, a.words];
  let common = 0;
  for (const [t, n] of small) common += Math.min(n, large.get(t) ?? 0);
  return (2 * common) / (a.total + b.total);
}

const IN_PLACE = 0.5;
const ELSEWHERE = 0.6;
/**
 * Work for every similarity stage together, counted in words looked at. A stretch that would cost
 * more than what is left is not compared pair by pair.
 */
const WORK_BUDGET = 3_000_000;
/** Without budget, a block is compared only with this many blocks either side of its place. */
const WINDOW = 4;
/** Kinds where a lone change next to its neighbours is one edit, however much of it changed. */
const SOLE = new Set<BlockKind>(["heading", "tableRow", "tableRule"]);
/** Added to the score of a lone block's only candidate, so that an alignment prefers to use it. */
const SOLE_BONUS = 0.001;

/**
 * The pairs `[x, p]` of most total score such that both `x` and `p` rise from pair to pair, taking
 * candidates `rows[p] = [[x, score], ...]` for each `p`. A weighted longest increasing subsequence,
 * found with a prefix-maximum tree over `x`: time grows with the number of candidates.
 */
function bestChain(rows: Array<Array<[number, number]>>, width: number): Array<[number, number]> {
  const top = new Float64Array(width + 1);
  const topAt = new Int32Array(width + 1).fill(-1);
  const edgeX: number[] = [];
  const edgeP: number[] = [];
  const edgeBack: number[] = [];
  const edgeSum: number[] = [];
  let bestEdge = -1;
  rows.forEach((row, p) => {
    const made: number[] = [];
    for (const [x, score] of row) {
      let sum = 0;
      let back = -1;
      for (let at = x; at > 0; at -= at & -at)
        if ((top[at] as number) > sum) {
          sum = top[at] as number;
          back = topAt[at] as number;
        }
      const edge = edgeX.length;
      edgeX.push(x);
      edgeP.push(p);
      edgeBack.push(back);
      edgeSum.push(sum + score);
      made.push(edge);
      if (bestEdge < 0 || sum + score > (edgeSum[bestEdge] as number)) bestEdge = edge;
    }
    // Only later rows may build on this one.
    for (const edge of made)
      for (let at = (edgeX[edge] as number) + 1; at <= width; at += at & -at)
        if ((edgeSum[edge] as number) > (top[at] as number)) {
          top[at] = edgeSum[edge] as number;
          topAt[at] = edge;
        }
  });
  const out: Array<[number, number]> = [];
  for (let edge = bestEdge; edge >= 0; edge = edgeBack[edge] as number)
    out.push([edgeX[edge] as number, edgeP[edge] as number]);
  return out.reverse();
}

function matchBlocks(before: DiffBlock[], after: DiffBlock[]) {
  const toB = new Array<number>(before.length).fill(-1); // before index -> after index
  const toA = new Array<number>(after.length).fill(-1);
  const moved = new Array<boolean>(after.length).fill(false);
  const link = (i: number, j: number, isMove: boolean) => {
    toB[i] = j;
    toA[j] = i;
    moved[j] = isMove;
  };

  // 1. The longest run of blocks that kept their order. If the versions are too different for
  // that, what is proven (the same start, the same end) stands and the middle is left open.
  const [ka, kb] = intern([before.map(keyOf), after.map(keyOf)]) as [number[], number[]];
  // In a stretch it could not finish, blocks that are equal and in the same order are matched
  // greedily, and `incomplete` stops anything there from being read as a move.
  const { pairs: stays, incomplete } = commonPairs(ka, kb, true);
  for (const [i, j] of stays) link(i, j, false);

  // 2. Blocks that are the same but somewhere else were moved. Not inferred in an unfinished stretch.
  const free = new Map<string, number[]>();
  before.forEach((b, i) => {
    if (toB[i] === -1 && !incomplete) {
      const list = free.get(keyOf(b));
      if (list) list.push(i);
      else free.set(keyOf(b), [i]);
    }
  });
  after.forEach((b, j) => {
    if (toA[j] === -1) {
      const i = free.get(keyOf(b))?.shift();
      if (i !== undefined) link(i, j, true);
    }
  });

  // What is left is looked at once for its words.
  const bagA: Array<Bag | undefined> = new Array(before.length);
  const bagB: Array<Bag | undefined> = new Array(after.length);
  before.forEach((b, i) => {
    if (toB[i] === -1) bagA[i] = bagOf(b);
  });
  after.forEach((b, j) => {
    if (toA[j] === -1) bagB[j] = bagOf(b);
  });
  let work = WORK_BUDGET;
  /** About what comparing every block of one list with every block of the other costs. */
  const costOf = (as: number[], bs: number[]) => {
    const mean = (list: number[], bags: Array<Bag | undefined>) =>
      list.reduce((sum, k) => sum + (bags[k]?.total ?? 0), 0) / list.length;
    return as.length * bs.length * (1 + Math.min(mean(as, bagA), mean(bs, bagB)));
  };
  /** Similarity, or 0 when even the best case cannot reach `floor`. */
  const similar = (i: number, j: number, floor: number) => {
    const a = bagA[i] as Bag;
    const b = bagB[j] as Bag;
    const sum = a.total + b.total;
    if (floor > 0 && sum > 0 && (2 * Math.min(a.total, b.total)) / sum < floor) return 0;
    return dice(a, b);
  };

  // 3. Between two blocks that stayed, a block that is mostly the same was edited in place.
  const anchors: Array<[number, number]> = [[-1, -1], ...stays, [before.length, after.length]];
  for (let g = 0; g + 1 < anchors.length; g++) {
    const [a0, b0] = anchors[g] as [number, number];
    const [a1, b1] = anchors[g + 1] as [number, number];
    const gapA: number[] = [];
    const gapB: number[] = [];
    for (let i = a0 + 1; i < a1; i++)
      if (toB[i] === -1 && !ANCHORS.has(before[i] as DiffBlock)) gapA.push(i);
    for (let j = b0 + 1; j < b1; j++)
      if (toA[j] === -1 && !ANCHORS.has(after[j] as DiffBlock)) gapB.push(j);
    if (!gapA.length || !gapB.length) continue;
    const kindsA = new Map<BlockKind, number[]>();
    const kindsB = new Map<BlockKind, number>();
    gapA.forEach((i, x) => {
      const kind = (before[i] as DiffBlock).kind;
      const list = kindsA.get(kind);
      if (list) list.push(x);
      else kindsA.set(kind, [x]);
    });
    for (const j of gapB) {
      const kind = (after[j] as DiffBlock).kind;
      kindsB.set(kind, (kindsB.get(kind) ?? 0) + 1);
    }
    const cost = costOf(gapA, gapB);
    const full = cost <= work;
    if (full) work -= cost;
    /** The blocks of the first version (as places in `gapA`) that block `p` of the gap could be, with scores. */
    const candidates = (p: number, from: number): Array<[number, number]> => {
      const j = gapB[p] as number;
      const kind = (after[j] as DiffBlock).kind;
      const ofKind = kindsA.get(kind);
      if (!ofKind) return [];
      const sole = SOLE.has(kind) && ofKind.length === 1 && kindsB.get(kind) === 1;
      let lo = from;
      let hi = gapA.length;
      if (sole) {
        lo = Math.max(from, ofKind[0] as number);
        hi = (ofKind[0] as number) + 1;
      } else if (!full) {
        const centre = Math.floor(((p + 0.5) * gapA.length) / gapB.length);
        lo = Math.max(from, centre - WINDOW);
        hi = Math.min(gapA.length, centre + WINDOW + 1);
      }
      const found: Array<[number, number]> = [];
      for (let x = lo; x < hi; x++) {
        const i = gapA[x] as number;
        if ((before[i] as DiffBlock).kind !== kind) continue;
        const score = similar(i, j, sole ? 0 : IN_PLACE);
        if (score >= IN_PLACE || sole) found.push([x, sole ? score + SOLE_BONUS : score]);
      }
      return found;
    };
    if (incomplete) {
      // An unfinished stretch is lined up by the order of its blocks: the set of pairs that keeps
      // their order and is alike most, not each block's best match in turn.
      const rows = gapB.map((_, p) => candidates(p, 0));
      for (const [x, p] of bestChain(rows, gapA.length))
        link(gapA[x] as number, gapB[p] as number, false);
      continue;
    }
    let from = 0;
    gapB.forEach((j, p) => {
      let best = -1;
      let bestScore = -1;
      for (const [x, score] of candidates(p, from))
        if (score > bestScore) {
          best = x;
          bestScore = score;
        }
      if (best >= 0) {
        link(gapA[best] as number, j, false);
        from = best + 1;
      }
    });
  }

  // 4. What is left and alike, wherever it is, was moved and edited. Left alone when the budget
  // does not cover it: those blocks are shown as removed and added.
  // Not in an unfinished stretch, where blocks that are alike are only lined up by their order.
  const restA = before
    .map((_, i) => i)
    .filter((i) => toB[i] === -1 && !ANCHORS.has(before[i] as DiffBlock));
  const restB = after
    .map((_, j) => j)
    .filter((j) => toA[j] === -1 && !ANCHORS.has(after[j] as DiffBlock));
  if (!incomplete && restA.length && restB.length && costOf(restA, restB) <= work) {
    for (const j of restB) {
      const bj = after[j] as DiffBlock;
      let best = -1;
      let bestScore = ELSEWHERE - Number.EPSILON;
      for (const i of restA) {
        if (toB[i] !== -1 || (before[i] as DiffBlock).kind !== bj.kind) continue;
        const score = similar(i, j, ELSEWHERE);
        if (score > bestScore) {
          best = i;
          bestScore = score;
        }
      }
      if (best >= 0) link(best, j, true);
    }
  }
  return { toB, toA, moved };
}

function diffBlocks(
  before: DiffBlock[],
  after: DiffBlock[],
  sourceA: (b: DiffBlock) => string,
  sourceB: (b: DiffBlock) => string,
): BlockChange[] {
  const { toB, toA, moved } = matchBlocks(before, after);
  const out: BlockChange[] = [];
  const exact = (b: DiffBlock, source: (b: DiffBlock) => string): DiffBlock => ({
    ...b,
    text: source(b),
  });

  // For each block of the second version, the first version's index of the next block that kept
  // its place, so removed blocks can be listed where they used to be.
  const nextAnchor = new Array<number>(after.length).fill(Number.POSITIVE_INFINITY);
  let upcoming = Number.POSITIVE_INFINITY;
  for (let j = after.length - 1; j >= 0; j--) {
    const i = toA[j] as number;
    if (i !== -1 && !moved[j]) upcoming = i;
    nextAnchor[j] = upcoming;
  }
  let removedFrom = 0;
  const flushRemoved = (upTo: number) => {
    for (; removedFrom < before.length && removedFrom < upTo; removedFrom++)
      if (toB[removedFrom] === -1 && !ANCHORS.has(before[removedFrom] as DiffBlock))
        out.push({ type: "removed", before: exact(before[removedFrom] as DiffBlock, sourceA) });
  };

  after.forEach((fresh, j) => {
    flushRemoved(nextAnchor[j] as number);
    if (ANCHORS.has(fresh)) return;
    const i = toA[j] as number;
    const block = exact(fresh, sourceB);
    if (i === -1) {
      out.push({ type: "added", after: block });
      return;
    }
    if (ANCHORS.has(before[i] as DiffBlock)) return;
    const old = exact(before[i] as DiffBlock, sourceA);
    // A block changed when its exact source differs, even if what it says (its key) is the same.
    const edited = old.key !== block.key || old.text !== block.text;
    const unit: DiffUnit = block.kind === "code" || block.kind === "math" ? "line" : "word";
    const parts = !edited
      ? []
      : old.key !== block.key
        ? diffText(old.key, block.key, unit)
        : diffText(old.text, block.text, unit);
    if (moved[j]) {
      out.push(
        edited
          ? { type: "moved", before: old, after: block, unit, parts }
          : { type: "moved", before: old, after: block },
      );
    } else if (edited) out.push({ type: "changed", before: old, after: block, unit, parts });
  });
  flushRemoved(before.length);
  return out;
}

// ---------------------------------------------------------------------------------------------

/** A note's lines as written, and the line ending after each, so any lines can be read back exactly. */
function sourceLines(text: string): { lines: string[]; ends: string[] } {
  const lines: string[] = [];
  const ends: string[] = [];
  const pattern = /\r\n|\r|\n/g;
  let last = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    lines.push(text.slice(last, m.index));
    ends.push(m[0]);
    last = m.index + m[0].length;
  }
  lines.push(text.slice(last));
  ends.push("");
  return { lines, ends };
}

/** The source of lines `from` to `to` (from 1), each with its line ending, the last one's included. */
function sliceOf(src: { lines: string[]; ends: string[] }, from: number, to: number): string {
  let out = "";
  for (let n = from; n <= to; n++) out += (src.lines[n - 1] ?? "") + (src.ends[n - 1] ?? "");
  return out;
}

/** How many lines a note has: a line break at the very end does not start another. */
const realLinesOf = (src: { lines: string[] }) =>
  src.lines.length - (src.lines[src.lines.length - 1] === "" ? 1 : 0);

/** One version of a note, read once: its source lines, front matter, body and chunks of the body. */
function prepare(text: string) {
  const src = sourceLines(text);
  const lines = normalise(text).split("\n");
  const front = frontMatter(lines);
  const body = lines.slice(front.lines);
  return { src, front, body, chunks: chunksOf(body), last: realLinesOf(src) };
}
type Prepared = ReturnType<typeof prepare>;

/** The exact source of the lines a block's range names, line endings included. */
const sourceOf = (p: Prepared) => (block: DiffBlock) =>
  sliceOf(p.src, block.lines.from, block.lines.to);

/** The blocks of one version, tiling its body, with the chunks in `stay` standing in as anchors. */
function versionBlocks(p: Prepared, stay: Map<number, number>): DiffBlock[] {
  const first = p.front.lines + 1;
  return tile(reduce(p.chunks, stay, p.body, first), first, p.last);
}

/**
 * The blocks of one note on its own, as `diffNotes` reads them, each with its exact source as
 * `text`. Their ranges follow the convention of `DiffBlock`: they tile the body. Exported for the tests.
 */
export function noteBlocks(text: string): DiffBlock[] {
  const p = prepare(text);
  const source = sourceOf(p);
  return versionBlocks(p, new Map()).map((b) => ({ ...b, text: source(b) }));
}

/**
 * Compare two versions of a note. Matching and parsing read a normalised copy (`\n` line endings,
 * composed Unicode, no byte-order mark); everything returned is the exact source of the lines a
 * range names, line endings included, so a block can be put back by replacing those lines with its
 * `text`. A block is changed whenever its exact source differs, whatever its key says. Differences
 * in the front matter are read as properties, so only what they say is compared, not how it is written.
 */
export function diffNotes(before: string, after: string): NoteDiff {
  if (before === after) return { changed: false, properties: [], blocks: [] };
  const left = prepare(before);
  const right = prepare(after);
  // Chunks stay only when the lines they own are the same, byte for byte.
  const owned = (p: Prepared) =>
    p.chunks.map((c) => sliceOf(p.src, p.front.lines + c.ownFrom + 1, p.front.lines + c.ownTo + 1));
  const [ka, kb] = intern([owned(left), owned(right)]) as [number[], number[]];
  const { pairs: stays } = commonPairs(ka, kb, true);
  const stayA = new Map<number, number>();
  const stayB = new Map<number, number>();
  stays.forEach(([i, j], k) => {
    stayA.set(i, k);
    stayB.set(j, k);
  });
  const blocks = diffBlocks(
    versionBlocks(left, stayA),
    versionBlocks(right, stayB),
    sourceOf(left),
    sourceOf(right),
  );

  const mapA = readMap(left.front.yaml);
  const mapB = readMap(right.front.yaml);
  let properties: PropertyChange[] = [];
  let propertiesText: NoteDiff["propertiesText"];
  if (mapA && mapB) properties = diffMaps(mapA, mapB);
  else if ((left.front.yaml ?? "") !== (right.front.yaml ?? "")) {
    const x = left.front.yaml ?? "";
    const y = right.front.yaml ?? "";
    propertiesText = { before: x, after: y, parts: diffText(x, y, "line") };
  }

  const changed = properties.length > 0 || propertiesText !== undefined || blocks.length > 0;
  return propertiesText
    ? { changed, properties, propertiesText, blocks }
    : { changed, properties, blocks };
}
