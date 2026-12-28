// A remark plugin for Obsidian syntax: wikilinks, embeds, inline maths, tags, block ids and callouts.
import type {
  Blockquote,
  Heading,
  ListItem,
  Literal,
  Node,
  Nodes,
  Paragraph,
  Parent,
  PhrasingContent,
  Root,
  RootContent,
  Table,
  Text,
} from "mdast";
import type {
  CompileContext,
  Extension as FromMarkdownExtension,
  Token,
} from "mdast-util-from-markdown";
import type { Processor } from "unified";
import type { Position } from "unist";
import { SKIP, visit } from "unist-util-visit";
import { obsidianSyntax } from "./micromark-obsidian.ts";
import { TAG_AFTER, TAG_IN_TEXT, tagWord } from "./tag-word.ts";

export interface WikiLink extends Node {
  type: "wikiLink";
  /** The text between the brackets, as written. */
  raw: string;
  embed: boolean;
  /** The note or file part, before any `#`. Empty for a link to a heading in the same note. */
  target: string;
  /** Heading text, or a block id starting with `^`. */
  anchor?: string;
  /** Text after `|`: display text, or the size of an embedded image. */
  display?: string;
}

export interface Tag extends Literal {
  type: "tag";
  /** Without the `#`, as written. */
  value: string;
}

interface EscapedText extends Literal {
  type: "escapedText";
  value: string;
}

export interface CalloutData {
  type: string;
  fold: "" | "+" | "-";
}

declare module "mdast" {
  interface PhrasingContentMap {
    wikiLink: WikiLink;
    tag: Tag;
    escapedText: EscapedText;
  }
  interface RootContentMap {
    wikiLink: WikiLink;
    tag: Tag;
    escapedText: EscapedText;
  }
  interface Data {
    blockId?: string;
    callout?: CalloutData;
    calloutTitle?: boolean;
  }
}

/** Split `target#anchor|display`, where `\|` (needed inside tables) also separates. */
export function splitLinkValue(raw: string): Pick<WikiLink, "target" | "anchor" | "display"> {
  const pipe = raw.search(/\\?\|/);
  const head = pipe === -1 ? raw : raw.slice(0, pipe).replace(/\\$/, "");
  const display = pipe === -1 ? undefined : raw.slice(pipe).replace(/^\\?\|/, "");
  const hash = head.indexOf("#");
  const target = (hash === -1 ? head : head.slice(0, hash)).trim();
  const anchor = hash === -1 ? undefined : head.slice(hash + 1).trim();
  return {
    target,
    ...(anchor ? { anchor } : {}),
    ...(display !== undefined ? { display: display.trim() } : {}),
  };
}

function fromMarkdown(): FromMarkdownExtension {
  return {
    enter: {
      characterEscape(this: CompileContext, token: Token) {
        // Keep escapes separate until GFM's and our own text transforms have finished.
        this.enter({ type: "escapedText", value: "" }, token);
      },
      wikiLink(this: CompileContext, token: Token) {
        const raw = this.sliceSerialize(token);
        const embed = raw.startsWith("!");
        const value = raw.slice(embed ? 3 : 2, -2);
        const node = { type: "wikiLink", raw: value, embed, ...splitLinkValue(value) } as WikiLink;
        this.enter(node as unknown as Nodes & Parent, token);
      },
      obsidianMath(this: CompileContext, token: Token) {
        const value = this.sliceSerialize(token).slice(1, -1);
        const node = {
          type: "inlineMath",
          value,
          data: {
            hName: "code",
            hProperties: { className: ["language-math", "math-inline"] },
            hChildren: [{ type: "text", value }],
          },
        };
        this.enter(node as unknown as Nodes & Parent, token);
      },
    },
    exit: {
      characterEscapeValue(this: CompileContext, token: Token) {
        const node = this.stack.at(-1) as EscapedText;
        node.value = this.sliceSerialize(token);
      },
      characterEscape(this: CompileContext, token: Token) {
        this.exit(token);
      },
      wikiLink(this: CompileContext, token: Token) {
        this.exit(token);
      },
      obsidianMath(this: CompileContext, token: Token) {
        this.exit(token);
      },
    },
  };
}

// A tag is `#` after whitespace, an opening bracket or quote, or at the start, then letters, digits,
// `_`, `-` or `/`, read by the one rule in tag-word.ts (no colour codes, no numbered words such as
// #3rd, at least one letter). Trailing punctuation is not part of it.
const TAG = TAG_IN_TEXT;
const LEAD_END = new RegExp(`[${TAG_AFTER}]$`, "u");

/**
 * Where a piece of a text node is written, when the node's text is its source exactly (no escapes,
 * no line prefixes), so positions can be counted within it; otherwise none.
 */
function within(node: Text, from: number, to: number): { position?: Position } {
  const p = node.position;
  const a = p?.start.offset;
  const b = p?.end.offset;
  if (!p || a === undefined || b === undefined || b - a !== node.value.length) return {};
  const at = (i: number) => {
    const lines = node.value.slice(0, i).split("\n");
    return {
      line: p.start.line + lines.length - 1,
      column: lines.length > 1 ? (lines.at(-1)?.length ?? 0) + 1 : p.start.column + i,
      offset: a + i,
    };
  };
  return { position: { start: at(from), end: at(to) } };
}

function splitTags(node: Text, before: string, held: string[]): PhrasingContent[] | null {
  const out: PhrasingContent[] = [];
  let last = 0;
  for (const m of node.value.matchAll(TAG)) {
    if (m.index === 0 && !m[1] && before && !LEAD_END.test(before)) continue;
    const value = tagWord(m[2] as string);
    if (!value) {
      // Kept for privacy only: a private tag still marks a note however Pompom reads the word.
      const word = (m[2] as string).replace(/\/+$/, "");
      if (word && !held.includes(word)) held.push(word);
      continue;
    }
    const start = (m.index ?? 0) + (m[1] as string).length;
    if (start > last)
      out.push({
        type: "text",
        value: node.value.slice(last, start),
        ...within(node, last, start),
      });
    out.push({ type: "tag", value, ...within(node, start, start + 1 + value.length) });
    last = start + 1 + value.length;
  }
  if (!out.length) return null;
  if (last < node.value.length)
    out.push({
      type: "text",
      value: node.value.slice(last),
      ...within(node, last, node.value.length),
    });
  return out;
}

const BLOCK_ID_END = /\s\^([A-Za-z0-9-]+)\s*$/;
const BLOCK_ID_ALONE = /^\^([A-Za-z0-9-]+)\s*$/;
const CALLOUT = /^\[!([\w-]+)\]([+-]?)[ \t]*/;

function lastText(p: Paragraph): Text | undefined {
  const node = p.children[p.children.length - 1];
  return node?.type === "text" ? node : undefined;
}

/**
 * A block id on the line just below a table (`^id`) is the table's id, as Obsidian reads it; GFM
 * would take it as one more row of one cell. The row goes, and the table ends above it.
 */
function tableBlockIds(tree: Root, source: string) {
  if (!source.includes("^")) return;
  visit(tree, "table", (node: Table) => {
    const last = node.children.at(-1);
    const before = node.children.at(-2);
    const at = last?.position;
    if (!last || !before?.position || !at || at.start.offset === undefined) return;
    const line = source.slice(at.start.offset, at.end.offset ?? at.start.offset);
    const alone = line.replace(/^(?:[ \t]*>)*[ \t]*/, "").match(BLOCK_ID_ALONE);
    if (!alone) return;
    node.children.pop();
    node.data = { ...node.data, blockId: alone[1] as string };
    if (node.position) node.position.end = { ...before.position.end };
  });
}

function blockIds(tree: Root) {
  visit(tree, (node, index, parent) => {
    if (!parent || index === undefined || node.type !== "paragraph") return;
    const text = lastText(node);
    if (!text) return;
    // A block id alone on a line after a table or list belongs to the block before it.
    if (node.children.length === 1) {
      const alone = text.value.match(BLOCK_ID_ALONE);
      const prev = parent.children[index - 1];
      if (alone && prev) {
        prev.data = { ...prev.data, blockId: alone[1] as string };
        parent.children.splice(index, 1);
        return [SKIP, index];
      }
    }
    const end = text.value.match(BLOCK_ID_END);
    if (end) {
      text.value = text.value.slice(0, end.index);
      const id = end[1] as string;
      node.data = { ...node.data, blockId: id };
      if (parent.type === "listItem") parent.data = { ...parent.data, blockId: id };
    }
    return undefined;
  });
}

/** A point in the source, from its offset. */
function pointAt(source: string, offset: number) {
  const before = source.slice(0, offset);
  const nl = before.lastIndexOf("\n");
  return { line: before.split("\n").length, column: offset - nl, offset };
}

function callouts(tree: Root, source: string) {
  visit(tree, "blockquote", (node: Blockquote) => {
    const first = node.children[0];
    if (first?.type !== "paragraph") return;
    const head = first.children[0];
    if (head?.type !== "text") return;
    const headAt = head.position?.start.offset;
    const firstEnd = first.position?.end.offset;
    const m = head.value.match(CALLOUT);
    if (!m) return;
    node.data = {
      ...node.data,
      callout: { type: (m[1] as string).toLowerCase(), fold: (m[2] ?? "") as CalloutData["fold"] },
    };
    head.value = head.value.slice(m[0].length);
    // The words keep where they are written, after the `[!type]` marker, so finding and copying can
    // place them (a callout's first lines were found nowhere, Codex review of find step 7).
    const placed = source.length > 0 && headAt !== undefined;
    const at = (from: number, to: number) =>
      placed ? { position: { start: pointAt(source, from), end: pointAt(source, to) } } : {};
    if (placed && head.position) head.position.start = pointAt(source, headAt + m[0].length);
    // The title is the rest of the first line; everything after it is the body.
    const title: PhrasingContent[] = [];
    const rest: PhrasingContent[] = [];
    let inTitle = true;
    for (const child of first.children) {
      if (inTitle && child.type === "text" && child.value.includes("\n")) {
        const nl = child.value.indexOf("\n");
        const from = child.position?.start.offset;
        const to = child.position?.end.offset;
        // Where the line ends in the source, and where the next line's words begin after its marks.
        const lineEnd = from === undefined ? -1 : source.indexOf("\n", from);
        const marks = lineEnd < 0 ? null : /^\n(?:[ \t]*>)*[ \t]*/.exec(source.slice(lineEnd));
        const ok = from !== undefined && to !== undefined && marks !== null;
        if (nl > 0)
          title.push({
            type: "text",
            value: child.value.slice(0, nl),
            ...(ok ? at(from, source[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd) : {}),
          });
        const after = child.value.slice(nl + 1);
        if (after)
          rest.push({
            type: "text",
            value: after,
            ...(ok ? at(lineEnd + (marks?.[0].length ?? 1), to) : {}),
          });
        inTitle = false;
      } else if (inTitle && child.type === "break") {
        inTitle = false;
      } else (inTitle ? title : rest).push(child);
    }
    // Where the title and the body are written: the rest of the first line, then the lines after
    // it, without their `>` marks.
    let titlePos: { position?: Paragraph["position"] } = {};
    let bodyPos: { position?: Paragraph["position"] } = {};
    if (headAt !== undefined && firstEnd !== undefined && source.length >= firstEnd) {
      const titleFrom = headAt + m[0].length;
      const nl = source.indexOf("\n", titleFrom);
      const titleTo = nl < 0 || nl > firstEnd ? firstEnd : nl;
      titlePos = { position: { start: pointAt(source, titleFrom), end: pointAt(source, titleTo) } };
      if (titleTo < firstEnd) {
        // Past every container's marks and indent on the next line (a callout in a list in a quote).
        const after = /^\n(?:[ \t]*>)*[ \t]*/.exec(source.slice(titleTo, firstEnd));
        const bodyFrom = titleTo + (after?.[0].length ?? 1);
        bodyPos = {
          position: { start: pointAt(source, bodyFrom), end: pointAt(source, firstEnd) },
        };
      }
    }
    const titleNode: Paragraph = {
      type: "paragraph",
      data: { calloutTitle: true },
      children: title.filter((c) => c.type !== "text" || c.value !== ""),
      ...titlePos,
    };
    const body: RootContent[] = rest.length
      ? [{ type: "paragraph", children: rest, ...bodyPos }]
      : [];
    node.children = [titleNode, ...body, ...node.children.slice(1)] as Blockquote["children"];
  });
}

/**
 * The `#` words in a tree's text that read as no tag (tag-word.ts: #fff, #3rd, #️⃣), kept on the
 * root for privacy alone, so a word someone marked private still marks the note private.
 */
export function heldWords(tree: Root): string[] {
  return ((tree.data as { heldTags?: string[] } | undefined)?.heldTags ?? []).slice();
}

function tags(tree: Root) {
  const held: string[] = [];
  tree.data = { ...tree.data, heldTags: held } as Root["data"];
  visit(tree, "text", (node: Text, index, parent) => {
    if (!parent || index === undefined) return;
    if (parent.type === "link" || parent.type === "linkReference") return;
    const previous = parent.children[index - 1];
    const parts = splitTags(node, previous?.type === "escapedText" ? previous.value : "", held);
    if (!parts) return;
    parent.children.splice(index, 1, ...(parts as typeof parent.children));
    return [SKIP, index + parts.length];
  });
}

export function remarkObsidian(this: Processor) {
  const data = this.data();
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), obsidianSyntax()];
  data.fromMarkdownExtensions = [...(data.fromMarkdownExtensions ?? []), fromMarkdown()];
  const parse = (text: string) => this.parse(text) as Root;
  return (tree: Root, file: { value?: unknown }) => {
    loneDashHeadings(tree, typeof file?.value === "string" ? file.value : "", parse);
    tableBlockIds(tree, typeof file?.value === "string" ? file.value : "");
    blockIds(tree);
    callouts(tree, typeof file?.value === "string" ? file.value : "");
    tags(tree);
    restoreEscapes(tree);
  };
}

function restoreEscapes(tree: Root) {
  visit(tree, (node) => {
    if (!("children" in node)) return;
    const children: Nodes[] = [];
    for (const child of node.children) {
      const text: Nodes = child.type === "escapedText" ? { ...child, type: "text" } : child;
      const last = children.at(-1);
      if (last?.type === "text" && text.type === "text") {
        last.value += text.value;
        if (last.position && text.position) last.position.end = text.position.end;
      } else children.push(text);
    }
    node.children = children as typeof node.children;
  });
}

// Each gap belongs to the mark after it, or to the final indent.
export const QUOTED_FENCE = /^(?:[ \t]*>)*[ \t]*(?:```|~~~)/;
export const HAS_LONE_DASH = /\n(?:[ \t]*>)*[ \t]*-[ \t]*\r?(\n|$)/;
export const LONE_DASH_LINE = /^(?:[ \t]*>)*[ \t]*-[ \t]*$/;

const fenced = (line: string | undefined) => QUOTED_FENCE.test(line ?? "");

/**
 * The lines at `position`, each with its first `cut` columns taken off, parsed again as blocks,
 * with positions back in the note's own lines. Null when there is nothing to read.
 */
function readAgain(
  lines: string[],
  source: string,
  position: Position,
  cut: number,
  parse: (text: string) => Root,
): Root["children"] | null {
  const first = position.start.line;
  const last = position.end.line;
  const removed: number[] = [];
  const text: string[] = [];
  for (let n = first; n <= last; n++) {
    const line = lines[n - 1] ?? "";
    let col = 0;
    let i = 0;
    while (i < line.length && col < cut && /[ \t>]/.test(line[i] as string)) {
      col = line[i] === "\t" ? col + 4 - (col % 4) : col + 1;
      i++;
    }
    // A tab that reaches past the cut leaves its remaining columns as spaces.
    removed.push(i);
    text.push(" ".repeat(Math.max(0, col - cut)) + line.slice(i));
  }
  const root = parse(text.join("\n"));
  if (!root.children.length) return null;
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  visit(root, (node) => {
    const p = node.position;
    if (!p) return;
    for (const point of [p.start, p.end]) {
      const k = point.line - 1;
      point.line = first + k;
      point.column += removed[k] ?? 0;
      point.offset = (starts[point.line - 1] ?? 0) + point.column - 1;
    }
  });
  return root.children;
}

/**
 * A checkbox that opened an item's words while they were read as a heading, where Markdown looks for
 * none: the item is ticked or not, and the words start after the box, as in any other task.
 */
function taskAgain(item: ListItem, words: Heading, start: Position["start"], source: string) {
  const head = words.children[0];
  if (start.offset === undefined || head?.type !== "text") return;
  // A box is on its item's own line, or it is words, as Markdown has it.
  if (item.position?.start.line !== start.line) return;
  // The note's own characters are asked too: `\[ ] words` is no checkbox, though its text reads so.
  // The parser does not count a byte order mark at the file's start.
  const at = start.offset + (source.startsWith("\uFEFF") ? 1 : 0);
  const box = /^\[([ xX])\][ \t\n]/.exec(source.slice(at, at + 4));
  if (!box || !head.value.startsWith(box[0])) return;
  item.checked = box[1] !== " ";
  head.value = head.value.slice(4);
  if (!head.value) {
    words.children.shift();
    return;
  }
  start.column += 4;
  start.offset += 4;
  if (head.position) head.position.start = { ...start };
}

/** The column of `at` in a line, tabs to the next multiple of four, as Markdown counts. */
function visualColumn(text: string, at: number): number {
  let col = 0;
  for (let i = 0; i < at && i < text.length; i++)
    col = text[i] === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/**
 * A single "-" under a line of text is not a heading's underline in Pompom (15 October 2026:
 * typing "-" under a sentence to start a list turned the sentence into a big heading). Only "--" or
 * more, or "=", underline a heading. The heading goes back to the paragraph CommonMark would have
 * made without the underline: its words, then the "-" as the paragraph's next line.
 */
function loneDashHeadings(tree: Root, source: string, parse: (text: string) => Root) {
  // Quick way out for the many notes with no line that is a lone dash.
  if (!HAS_LONE_DASH.test(source)) return;
  const lines = source.split(/\r?\n/);
  visit(tree, "heading", (node, index, parent) => {
    if (node.depth !== 2 || !parent || index === undefined || !node.position) return;
    const { start, end } = node.position;
    // A setext heading spans two lines or more; its last line is the underline.
    if (end.line === start.line) return;
    const under = lines[end.line - 1] ?? "";
    // The heading's last line is its underline, so quote marks and any indent before the dash are
    // its container's (a quote, or a list item's own indent).
    if (!LONE_DASH_LINE.test(under)) return;
    const dashAt = under.indexOf("-");
    // Offsets from the heading's own: its end is the underline's end.
    const underStart = end.offset === undefined ? undefined : end.offset - (end.column - 1);
    const textEnd =
      underStart === undefined ? undefined : underStart - (source[underStart - 2] === "\r" ? 2 : 1);
    const paragraph = {
      type: "paragraph" as const,
      children: [
        ...node.children,
        {
          type: "text" as const,
          value: "\n-",
          position: {
            start: {
              line: end.line - 1,
              column: (lines[end.line - 2] ?? "").length + 1,
              ...(textEnd === undefined ? {} : { offset: textEnd }),
            },
            end: {
              line: end.line,
              column: dashAt + 2,
              ...(underStart === undefined ? {} : { offset: underStart + dashAt + 1 }),
            },
          },
        },
      ],
      position: node.position,
    };
    // Inside a list item the dash is an empty item nested under the words, as the editor reads it
    // (`- a\n\t- `, which Enter then Tab writes; docs/list-writing-plan.md, section 3.1).
    if (parent.type === "listItem") {
      // As the heading's first words, the item's checkbox was read as text: it is a task again.
      if (index === 0) taskAgain(parent, node, start, source);
      const words = {
        type: "paragraph" as const,
        children: node.children,
        position: {
          start,
          end: {
            line: end.line - 1,
            column: (lines[end.line - 2] ?? "").length + 1,
            ...(textEnd === undefined ? {} : { offset: textEnd }),
          },
        },
      };
      const at = {
        line: end.line,
        column: dashAt + 1,
        ...(underStart === undefined ? {} : { offset: underStart + dashAt }),
      };
      const nested = {
        type: "list" as const,
        ordered: false,
        start: null,
        spread: false,
        children: [
          {
            type: "listItem" as const,
            spread: false,
            checked: null,
            children: [],
            position: { start: at, end },
          },
        ],
        position: { start: at, end },
      };
      const siblings = parent.children as Array<{
        type: string;
        ordered?: boolean | null;
        children?: unknown[];
        position?: Position;
      }>;
      siblings.splice(index, 1, words, nested);
      // What follows reads as the editor reads it: blocks indented to the new item's words are
      // its own, and a list of bullets at the dash's column goes on from it (`- a\n  - \n  - b`
      // is one nested list of two items, not two lists).
      const dashCol = visualColumn(under, dashAt);
      const colOf = (n: { type?: string; position?: Position }) => {
        if (!n.position) return -1;
        const text = lines[n.position.start.line - 1] ?? "";
        // Indented code starts, for Markdown, inside its indent: its words' column is what counts.
        if (n.type === "code" && !fenced(text))
          return visualColumn(text, (/^[ \t>]*/.exec(text) as RegExpExecArray)[0].length);
        return visualColumn(text, n.position.start.column - 1);
      };
      const item = nested.children[0] as { children: unknown[]; position: Position };
      const i = index + 2;
      while (
        i < siblings.length &&
        colOf(siblings[i] as { type?: string; position?: Position }) >= dashCol + 2
      ) {
        const moved = siblings.splice(i, 1)[0] as { type: string; position?: Position };
        // Code by its indent under the old item may be words under the new one, whose words
        // start two columns further in (`- a\n  - \n      words`): read those lines again there.
        const again =
          moved.type === "code" && moved.position && !fenced(lines[moved.position.start.line - 1])
            ? readAgain(lines, source, moved.position, dashCol + 2, parse)
            : null;
        if (again) item.children.push(...again);
        else item.children.push(moved);
        if (moved.position) item.position = { start: at, end: moved.position.end };
        (nested as { position: Position }).position = item.position;
      }
      const next = siblings[i];
      if (next?.type === "list" && !next.ordered && colOf(next) === dashCol) {
        next.children?.unshift(item);
        if (next.position) next.position = { start: at, end: next.position.end };
        siblings.splice(index + 1, 1);
      }
      // The list after the words is visited next: what moved into it may hold more lone dashes.
      return [SKIP, index + 1];
    }
    (parent.children as unknown[])[index] = paragraph;
    return SKIP;
  });
}

/**
 * A link written in a note's properties, as words for the side rail: its display words as written
 * if it has them, otherwise its note, and a heading or block after a ›. Never its brackets.
 */
export function propertyWords(raw: string): string {
  const { target, anchor, display } = splitLinkValue(raw);
  if (display) return display;
  return anchor ? `${target} › ${anchor.replace(/^\^/, "")}` : target;
}
