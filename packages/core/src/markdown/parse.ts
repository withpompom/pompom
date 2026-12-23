import { createHash } from "node:crypto";
import { iconOf } from "@pompom/emoji";
import type { Heading, List, ListItem, Nodes, Paragraph, Root, RootContent, Table } from "mdast";
import type { Position } from "unist";
import { visit } from "unist-util-visit";
import { parse as parseYaml } from "../yaml-quiet.ts";
import { holdsClosingKey, propertiesAt } from "./properties-at.ts";
import { heldWords, splitLinkValue, type WikiLink } from "./remark-obsidian.ts";
import { type ParagraphTable, paragraphTables } from "./table-rows.ts";
import { parseTreeUncached } from "./tree.ts";
import { type WrittenLink, writtenLinks } from "./written-links.ts";

export interface LinkRef {
  /** As written: the text inside `[[ ]]`, or the URL of a markdown link. */
  raw: string;
  target: string;
  anchor?: string;
  display?: string;
  embed: boolean;
  /** Where the link was written. */
  source: "body" | "property" | "markdown";
  /** For a property link, the property it was written in. */
  key?: string;
  line: number;
  /**
   * Where the whole link is in the note's text, for body and markdown links. Offsets are into the
   * text as parsed: Windows line endings made `\n`, and Unicode in its composed form.
   */
  start?: number;
  end?: number;
  /** For a markdown link, where its address part may start: after the link's text. */
  destFrom?: number;
}

/** A file a note's page reaches by raw HTML or by a reference, as the renderer asked for it (`drawnFiles`). */
export interface ShownRef {
  target: string;
  line: number;
  /** Drawn as a picture (`<img>`, `![x][ref]`), not reached by a link (`<a href>`, `[x][ref]`). */
  embed: boolean;
}

export interface HeadingRef {
  level: number;
  text: string;
  line: number;
}

export interface ParagraphRef {
  /** Position of the paragraph in the note, from 0. */
  pos: number;
  /** The headings above it, outermost first. */
  headingPath: string[];
  text: string;
  /** Short hash of the text, to tell which paragraphs changed. */
  hash: string;
  line: number;
  blockId?: string;
}

export interface TaskRef {
  text: string;
  done: boolean;
  line: number;
}

export interface ParsedNote {
  path: string;
  title: string;
  icon?: string;
  /** The YAML properties, or an empty object if there are none or they do not parse. */
  properties: Record<string, unknown>;
  /** Set when the YAML block does not parse; the note still renders. */
  propertyError?: string;
  /**
   * False when the tags may not all have been read: the parser fell back, the properties are not a
   * list of names and values, the property block is never closed, or the tags are in a shape that
   * is not a tag or a list of tags. Privacy treats such a note as unknown.
   */
  tagsComplete: boolean;
  id?: string;
  aliases: string[];
  /** Tags from properties and text, without `#`, in the order first seen. */
  tags: string[];
  /**
   * The `#` words in the text that read as no tag (tag-word.ts: #fff, #3rd, #️⃣), for privacy
   * alone: a word marked private still makes the note private (`privacyTags`).
   */
  held: string[];
  /**
   * Properties an older writer left among the words (`hiddenBlocks`), for privacy alone: their tags
   * are in `held`, and a screenshot mark among them still counts. Null for one that cannot be read.
   */
  hidden: Array<Record<string, unknown> | null>;
  links: LinkRef[];
  /**
   * Whether the note's page may draw a picture or a link that is not among `links`: raw HTML with
   * `<img` or `<a`, or a picture or link by reference. The index then asks the renderer itself which
   * files the page reaches (render.ts, `drawnFiles`), so a picture or PDF only a private note shows
   * is private (hunt P, 12 November 2026).
   */
  drawsMore?: true;
  headings: HeadingRef[];
  blockIds: string[];
  paragraphs: ParagraphRef[];
  tasks: TaskRef[];
  /** Hash of the note's text without its properties, to follow a note moved outside Pompom. */
  fingerprint: string;
  /** Property values as plain text, for search: everything but tags, aliases, title, id and icon. */
  propertyText: string;
  tree: Root;
}

const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export function titleOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.md$/i, "");
}

/** Plain text of a node as a reader sees it: link display text, `#tags`, no markup. */
export function textOf(node: Nodes): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "inlineMath":
    case "code":
    case "math":
      return node.value;
    case "wikiLink":
      if (node.embed) return "";
      return node.display ?? (node.anchor && !node.target ? node.anchor : node.target);
    case "tag":
      return `#${node.value}`;
    case "break":
      return "\n";
    case "html":
    case "yaml":
      return "";
    case "table":
      return (node as Table).children.map((row) => row.children.map(textOf).join(" | ")).join("\n");
    default:
      if ("children" in node) {
        const sep =
          node.type === "list" || node.type === "listItem" || node.type === "blockquote"
            ? "\n"
            : "";
        return (node.children as Nodes[]).map(textOf).join(sep);
      }
      return "";
  }
}

function asList(value: unknown, between = /[,\n]/): string[] {
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== undefined).map(String);
  if (typeof value === "string")
    return value
      .split(between)
      .map((s) => s.trim())
      .filter(Boolean);
  return [];
}

/**
 * The tags property's values: `tags` or `tag` in any capitals, every one the note has (hunt P, 12
 * November 2026). Older Obsidian versions read these spellings, and an import or a template may write `Tags:`; read
 * only in lower case, a note carrying a private tag there was public. One spelling never hides
 * another (`tags: []` beside `tag: health`).
 */
const TAGS_PROPERTY = /^tags?$/i;
const tagValues = (properties: Record<string, unknown>): unknown[] =>
  Object.entries(properties)
    .filter(([key]) => TAGS_PROPERTY.test(key))
    .map(([, value]) => value);
/** Written as one text, tags are parted by commas or spaces: a tag holds no space. */
const BETWEEN_TAGS = /[,\s]+/;

/** Where a node is in the note's text, when the parser knows. */
function offsets(node: { position?: Position | undefined }) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start !== undefined && end !== undefined ? { start, end } : {};
}

/** Where a markdown link's address may start: after its text, so a link inside it is skipped. */
function destFrom(node: { type: string; position?: Position | undefined; children?: unknown }) {
  const start = node.position?.start.offset;
  if (start === undefined) return {};
  const kids = (node.children as Array<{ position?: Position }> | undefined) ?? [];
  const last = kids.at(-1)?.position?.end.offset;
  return { destFrom: node.type === "link" && last !== undefined ? last : start };
}

/** Links written in property values. YAML can make cycles (`&a` … `*a`), so objects are visited once. */
function propertyLinks(
  value: unknown,
  out: LinkRef[],
  key: string,
  seen = new WeakSet<object>(),
  depth = 0,
) {
  if (depth > 20 || out.length > 1000) return;
  if (value && typeof value === "object") {
    if (seen.has(value)) return;
    seen.add(value);
  }
  if (typeof value === "string") {
    for (const m of value.matchAll(/(!?)\[\[([^[\]\n]+)\]\]/g)) {
      const raw = m[2] as string;
      out.push({
        raw,
        embed: m[1] === "!",
        source: "property",
        key,
        line: 1,
        ...splitLinkValue(raw),
      });
    }
  } else if (Array.isArray(value))
    for (const v of value) propertyLinks(v, out, key, seen, depth + 1);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) propertyLinks(v, out, key, seen, depth + 1);
}

/** Aliases from `aliases` (or `alias`), and a `title` property that differs from the file name. */
function aliasesOf(properties: Record<string, unknown>, fileTitle: string): string[] {
  const out = asList(properties.aliases ?? properties.alias);
  const t = properties.title;
  if (
    typeof t === "string" &&
    t.trim() &&
    t.trim().toLowerCase() !== fileTitle.toLowerCase() &&
    !out.includes(t.trim())
  )
    out.push(t.trim());
  return out;
}

const NOT_SEARCHED = new Set(["tags", "tag", "aliases", "alias", "id", "title", "icon"]);

/** Property values as text: strings, numbers and dates, any depth, cycles visited once, kept short. */
function propertyText(properties: Record<string, unknown>): string {
  const out: string[] = [];
  let size = 0;
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number) => {
    if (size > 4000 || depth > 10 || v === null || v === undefined) return;
    if (typeof v === "string" || typeof v === "number") {
      const s = String(v).replace(/\[\[|\]\]/g, "");
      out.push(s);
      size += s.length;
    } else if (v instanceof Date) out.push(v.toISOString().slice(0, 10));
    else if (typeof v === "object") {
      if (seen.has(v)) return;
      seen.add(v);
      for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
    }
  };
  for (const [k, v] of Object.entries(properties))
    if (!NOT_SEARCHED.has(k.toLowerCase())) walk(v, 0);
  return out.join("\n").slice(0, 4000);
}

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** A markdown link or image that points at a file in the vault, not at a website or another scheme. */
export function localUrl(url: string): boolean {
  return url !== "" && !url.startsWith("#") && !url.startsWith("//") && !SCHEME.test(url);
}

/**
 * Leaf blocks become paragraphs for search; lists give one paragraph per item. `tables`, when given,
 * is told each paragraph that is exactly one table (a table, or a list item holding only one), by
 * its position: Ask reads those row by row (docs/ask-tables-plan.md). `places`, when given, is told
 * where in the text each paragraph's words come from.
 */
function collectParagraphs(
  tree: Root,
  tables?: Map<number, Table>,
  places?: Place[][],
): ParagraphRef[] {
  const out: ParagraphRef[] = [];
  const path: string[] = [];
  const above: Place[] = [];
  // Nothing is known of where it is: it may be anywhere, so every link counts as in it.
  const placeOf = (n: Nodes): Place => [
    n.position?.start.offset ?? 0,
    n.position?.end.offset ?? Number.POSITIVE_INFINITY,
  ];
  const add = (node: RootContent, blockId?: string, from: readonly Nodes[] = [node]) => {
    const text = textOf(node).trim();
    if (!text) return;
    const id = blockId ?? node.data?.blockId;
    if (tables) {
      const kids = node.type === "listItem" ? (node as ListItem).children : [node];
      if (kids.length === 1 && kids[0]?.type === "table") tables.set(out.length, kids[0] as Table);
    }
    places?.push([...from.map(placeOf), ...above.filter(Boolean)]);
    out.push({
      pos: out.length,
      headingPath: path.filter(Boolean),
      text,
      hash: shortHash(text),
      line: node.position?.start.line ?? 0,
      ...(id ? { blockId: id } : {}),
    });
  };
  const walk = (nodes: RootContent[]) => {
    for (const node of nodes) {
      if (node.type === "heading") {
        const h = node as Heading;
        path.length = h.depth - 1;
        path[h.depth - 1] = textOf(h).trim();
        above.length = h.depth - 1;
        above[h.depth - 1] = placeOf(h);
      } else if (node.type === "list") {
        for (const item of (node as List).children) {
          const nested = item.children.filter((c) => c.type === "list");
          const own = item.children.filter((c) => c.type !== "list");
          const text = own.map(textOf).join("\n").trim();
          // Its words come from its own blocks alone, never from a list under it.
          if (text) add({ ...item, children: own } as ListItem, item.data?.blockId, own);
          walk(nested);
        }
      } else if (node.type === "blockquote") {
        walk(node.children);
      } else if (
        node.type !== "yaml" &&
        node.type !== "definition" &&
        node.type !== "thematicBreak" &&
        node.type !== "html"
      ) {
        // A callout's title is placed on its first line, but a link wrapped in it carries its words on.
        const title = node.type === "paragraph" && node.data?.calloutTitle;
        add(node, undefined, title ? [node, ...node.children] : undefined);
      }
    }
  };
  walk(tree.children);
  return out;
}

/**
 * While `withParseCache` runs, a text parsed again is not parsed twice. For a batch that plans many
 * steps on notes that change a little each time: every text one step writes is read by the next.
 * The parsed trees are only read by the planners; they are dropped when the batch ends.
 */
let parseCache: { trees: Map<string, Root>; notes: Map<string, ParsedNote> } | null = null;
export function withParseCache<T>(run: () => T): T {
  if (parseCache) return run();
  parseCache = { trees: new Map(), notes: new Map() };
  try {
    return run();
  } finally {
    parseCache = null;
  }
}

export function parseTree(text: string): Root {
  const kept = parseCache?.trees.get(text);
  if (kept) return kept;
  const tree = parseTreeUncached(text);
  parseCache?.trees.set(text, tree);
  return tree;
}

/** A key that makes a note private, or keeps it from the cloud model. */
const CLOSES = /^(?:tags?|screenshot|captured|kind)$/i;
const CLOSING_WORD = /tag|screenshot|captured|kind/i;
/** A name written with an escape (`"ta\u0067s"`): only the YAML reader knows it. One pass. */
const ESCAPED = /"[^"\\\n]*\\/;
/**
 * The longest block read here. The YAML reader compares each key with all before it, so a longer
 * one that looks like properties is unknown instead of read (Codex, 12 December 2026).
 */
const LONGEST_HIDDEN = 50_000;
/** A first line that could start YAML, its key as long as YAML allows; never a list's or a quote's. */
const YAMLISH = /^(?!(?:[-*+>]|\d+[.)]) )(?:["'?{&!]|[^\n]{1,1024}?:(?:[ \t]|$))/;

/** The same for a list's line, which may be a name too: `1. Plan: x`. */
const LISTLIKE = /^(?:[-*+>]|\d+[.)]) [^\n]{1,1024}?:(?:[ \t]|$)/;
/**
 * Whether lines read like properties, one of them closing. In doubt they do: a note held back by
 * mistake is mended by the user, one let out is not. Under a list's line, only a closing key no
 * further in than it: a list's own words are.
 */
function readsClosing(lines: readonly string[]): boolean {
  const text = lines.join("\n").normalize("NFC");
  const first = lines.find((l) => l.trim() !== "" && !l.trimStart().startsWith("#")) ?? "";
  const at = first.trimStart();
  if (YAMLISH.test(at)) return holdsClosingKey(text);
  if (!LISTLIKE.test(at) || !holdsClosingKey(text)) return false;
  const margin = first.length - at.length;
  return lines.some((l) => l.length - l.trimStart().length <= margin && holdsClosingKey(l));
}

/** Whether a note could hold hidden properties: most do not, so nothing is split or read twice. */
const mayHide = (source: string): boolean =>
  /\uFEFF---/.test(source.slice(1)) ||
  /(?:^|[\r\n])---(?:[ \t]|\r(?!\n))|\r---(?:[\r\n]|$)/.test(source);

/** Whether a note holds properties an older writer left among its words (`hiddenBlocks`). */
export const hidesProperties = (source: string): boolean =>
  mayHide(source) && parseNote("", source).hidden.length > 0;

/**
 * The properties an older writer left among a note's words, for privacy alone (Desk and Stream A,
 * 4 and 12 December 2026: a note already damaged must never read as public). Two faults did it: a
 * block or words put before a byte order mark at the note's start, and before a block whose opening
 * or closing line had spaces after it, or a lone `\r` at either end, which the writers did not see. So a
 * `---` line counts when a mark stands before it, anywhere past the note's own properties; and
 * without a mark only when one of its two lines is written that way, and it holds a key that closes
 * a note. Not in fenced code, where it is an example. Null for one that cannot be read.
 */
function hiddenBlocks(source: string, tree: Root): Array<Record<string, unknown> | null> {
  if (!mayHide(source)) return [];
  const own = propertiesAt(source);
  // Opened and never closed: unknown already.
  if (own.kind === "open") return [];
  const parts = source.slice(own.start).split(/(\r\n|\n|\r)/);
  const lines: string[] = [];
  const ends: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    lines.push(parts[i] as string);
    ends.push(parts[i + 1] ?? "");
  }
  const code = new Set<number>();
  visit(tree, "code", (n) => {
    const first = (n.position?.start.line ?? 1) - 1;
    const last = (n.position?.end.line ?? 1) - 1;
    // A fence nothing closes runs to the note's end, over whatever was there: it hides nothing.
    const opened = /(`{3,}|~{3,})/.exec(lines[first] ?? "")?.[1] ?? "";
    const shut = /^([\s>]*)(`{3,}|~{3,})\s*$/.exec(lines[last] ?? "");
    const quoted = /^[^`~]*>/.test(lines[first] ?? "") === (shut?.[1]?.includes(">") ?? false);
    if (last > first && opened !== "" && quoted && shut?.[2]?.startsWith(opened))
      for (let i = first; i <= last; i++) code.add(i);
  });
  const odd = (i: number) =>
    /[ \t]$/.test(lines[i] as string) || ends[i] === "\r" || ends[i - 1] === "\r";
  // Where each line's block would close, found once from the end: many openings never reread it.
  const closes = new Array<number>(lines.length + 1).fill(lines.length);
  for (let i = lines.length - 1; i >= 0; i--)
    closes[i] = /^---[ \t]*$/.test(lines[i] as string) ? i : (closes[i + 1] as number);
  const out: Array<Record<string, unknown> | null> = [];
  let from = 0;
  if (own.kind === "block")
    from = source.slice(own.start, own.end).split(/\r\n|\n|\r/).length - 1 || lines.length;
  let shared = 0;
  let unclosed = false;
  for (let i = from; i < lines.length; i++) {
    const opens = /^(\uFEFF*)---[ \t]*$/.exec(lines[i] as string);
    if (!opens || code.has(i)) continue;
    const j = closes[i + 1] as number;
    if (opens[1] && j >= lines.length) {
      // Nothing closes it, nor any after it: unknown.
      out.push(null);
      break;
    }
    if (!opens[1] && j >= lines.length) {
      // Nor here: unknown when what follows, code left out, reads like properties, one of them
      // closing. The first such line only: the rest would each be read to the note's end again.
      if (!odd(i) || unclosed) continue;
      unclosed = true;
      if (readsClosing(lines.slice(i + 1).filter((_, k) => !code.has(i + 1 + k)))) out.push(null);
      continue;
    }
    if (!opens[1] && !(odd(i) || odd(j))) continue;
    // Marked openings can share one close: past a few, the note is unknown rather than read again.
    shared = i > 0 && closes[i] === j ? shared + 1 : 0;
    if (shared > 20) {
      out.push(null);
      i = j;
      continue;
    }
    const under = lines.slice(i + 1, j);
    const yaml = under.join("\n").normalize("NFC");
    if (!opens[1] && !CLOSING_WORD.test(yaml) && !ESCAPED.test(yaml)) continue;
    const first = under.find((l) => l.trim() !== "" && !l.trimStart().startsWith("#"))?.trimStart();
    if (yaml.length > LONGEST_HIDDEN) {
      const map = first && /^[{&!]/.test(first);
      if (opens[1] || map || readsClosing(under)) out.push(null);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = parseYaml(yaml);
    } catch {
      // Without a mark, words between two rules often do not read as YAML: only lines that look
      // like properties, one of them closing, are taken for a block.
      if (opens[1] || readsClosing(under)) out.push(null);
      continue;
    }
    if (parsed === null || parsed === undefined) continue;
    const block =
      typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    if (!opens[1] && !(block && Object.keys(block).some((k) => CLOSES.test(k)))) continue;
    // A saved answer is as private as its sources, which are not followed from here: unknown.
    out.push(block?.kind === "answer" ? null : block);
  }
  return out;
}

/** Whether every tags property is a tag or a list of them, so all its tags are read. */
const tagsReadable = (properties: Record<string, unknown>): boolean =>
  tagValues(properties).every(
    (v) =>
      v === undefined ||
      v === null ||
      typeof v === "string" ||
      (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")),
  );

function parseNoteUnsafe(path: string, source: string, alone = false): ParsedNote {
  const text = source.normalize("NFC").replace(/\r\n?/g, "\n");
  const title = titleOf(path);
  let tree: Root;
  let complete = true;
  try {
    // Alone: never a tree from `withParseCache`, which other code may have changed.
    tree = alone ? parseTreeUncached(text) : parseTree(text);
  } catch (error) {
    complete = false;
    // The parser must never stop a note from loading: fall back to one plain paragraph.
    tree = {
      type: "root",
      children: [{ type: "paragraph", children: [{ type: "text", value: text }] } as Paragraph],
    };
    void error;
  }

  let properties: Record<string, unknown> = {};
  let propertyError: string | undefined;
  let body = text;
  const yamlNode = tree.children[0]?.type === "yaml" ? tree.children[0] : undefined;
  if (yamlNode) {
    body = text.slice(yamlNode.position?.end.offset ?? 0);
    try {
      const parsed = parseYaml(yamlNode.value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        properties = parsed as Record<string, unknown>;
      else if (parsed !== null && parsed !== undefined) complete = false;
    } catch (error) {
      propertyError = error instanceof Error ? error.message : String(error);
      complete = false;
    }
  } else if (/^\uFEFF?---[ \t]*\n/.test(text)) {
    // A property block that is opened and never closed: what it says cannot be trusted.
    complete = false;
  }
  if (!tagsReadable(properties)) complete = false;

  const tags: string[] = [];
  const addTag = (t: string) => {
    const tag = t.replace(/^#/, "").trim();
    if (tag && !tags.includes(tag)) tags.push(tag);
  };
  for (const v of tagValues(properties)) for (const t of asList(v, BETWEEN_TAGS)) addTag(t);
  // Properties an older writer left among the words: their tags count for privacy, and one that
  // cannot be read makes the note unknown.
  const hidden = hiddenBlocks(source, tree);
  const hiddenTags: string[] = [];
  for (const block of hidden) {
    if (!block || !tagsReadable(block)) complete = false;
    else
      for (const v of tagValues(block))
        for (const t of asList(v, BETWEEN_TAGS)) hiddenTags.push(t.replace(/^#/, "").trim());
  }

  const links: LinkRef[] = [];
  for (const [key, value] of Object.entries(properties))
    if (!TAGS_PROPERTY.test(key) && key !== "aliases") propertyLinks(value, links, key);

  const headings: HeadingRef[] = [];
  const blockIds: string[] = [];
  const tasks: TaskRef[] = [];
  // Whether the page may draw something `links` does not hold: raw HTML with a picture or a link,
  // or a picture or link by reference.
  let drawsMore = false;
  visit(tree, (node) => {
    const line = node.position?.start.line ?? 0;
    if (node.data?.blockId && !blockIds.includes(node.data.blockId))
      blockIds.push(node.data.blockId);
    switch (node.type) {
      case "wikiLink": {
        const w = node as WikiLink;
        const { raw, target, anchor, display, embed } = w;
        links.push({
          raw,
          target,
          embed,
          source: "body",
          line,
          ...offsets(node),
          ...(anchor ? { anchor } : {}),
          ...(display !== undefined ? { display } : {}),
        });
        break;
      }
      case "link":
      case "image":
        if (localUrl(node.url)) {
          const hash = node.url.indexOf("#");
          const anchor = hash === -1 ? undefined : node.url.slice(hash + 1);
          links.push({
            raw: node.url,
            target: hash === -1 ? node.url : node.url.slice(0, hash),
            embed: node.type === "image",
            source: "markdown",
            line,
            ...offsets(node),
            ...destFrom(node),
            ...(anchor ? { anchor } : {}),
          });
        }
        break;
      case "tag":
        addTag(node.value);
        break;
      case "html":
        if (/<(?:img|a)\b/i.test(node.value)) drawsMore = true;
        break;
      case "imageReference":
      case "linkReference":
        drawsMore = true;
        break;
      case "heading":
        headings.push({ level: (node as Heading).depth, text: textOf(node).trim(), line });
        break;
      case "listItem":
        if (typeof (node as ListItem).checked === "boolean")
          tasks.push({
            text: textOf((node as ListItem).children[0] ?? node).trim(),
            done: (node as ListItem).checked === true,
            line,
          });
        break;
    }
  });

  const id =
    typeof properties.id === "string" || typeof properties.id === "number"
      ? String(properties.id)
      : undefined;
  const icon = iconOf(properties.icon);
  return {
    path,
    title,
    ...(icon ? { icon } : {}),
    properties,
    ...(propertyError ? { propertyError } : {}),
    tagsComplete: complete,
    ...(id ? { id } : {}),
    aliases: aliasesOf(properties, title),
    tags,
    held: [...new Set([...heldWords(tree), ...hiddenTags].filter((w) => w && !tags.includes(w)))],
    hidden,
    links,
    ...(drawsMore ? { drawsMore: true as const } : {}),
    headings,
    blockIds,
    paragraphs: collectParagraphs(tree),
    tasks,
    fingerprint: shortHash(body.trim()),
    propertyText: propertyText(properties),
    tree,
  };
}

/** Parse a note. Never throws: a note that cannot be parsed becomes one plain paragraph. */
/**
 * A parse of its own, never shared through `withParseCache`: for what privacy decides and keeps,
 * which no other caller's handling of a shared result may change (Codex, Ask step 7).
 */
export function parseNoteAlone(path: string, source: string): ParsedNote {
  return parseNoteUncached(path, source, true);
}

/** A note's text as the parser reads it, so places in it are the tree's. */
export const asParsed = (raw: string) =>
  raw
    .replace(/^\uFEFF/, "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n");

/** A stretch of a note's text as parsed: from, and to just after. */
export type Place = readonly [number, number];

/** What Ask's reads take from a note's parse: kept narrow, since a whole tree is many times the text. */
export type KeptNote = Readonly<
  Pick<ParsedNote, "path" | "title" | "properties" | "hidden" | "paragraphs" | "headings"> & {
    /** Its paragraphs that are exactly one table, read as rows, for Ask (docs/ask-tables-plan.md). */
    tables: readonly ParagraphTable[];
    /**
     * The links that leave something in what Ask sends of it, for hiding one that reaches a private
     * note (card S2): those with words, and any in a table, whose cells are read from the source.
     */
    written: readonly WrittenLink[];
    /**
     * Where each paragraph's words come from, by its position: itself, and the headings above it. So
     * a link in what is sent is told by where it is, never by its words, which formatting and
     * entities change. Empty when there is no link of either kind to look for.
     */
    places: readonly (readonly Place[])[];
  }
>;

/** A note's table paragraphs as rows: only when it has a table, so other notes cost nothing more. */
function tablesOf(source: string, tree: Root): ParagraphTable[] {
  const has = (n: Nodes): boolean =>
    n.type === "table" || ("children" in n && (n.children as Nodes[]).some(has));
  if (!has(tree)) return [];
  const at = new Map<number, Table>();
  collectParagraphs(tree, at);
  // The text the tree was parsed from, as the parse reads it.
  return paragraphTables(asParsed(source), tree, at);
}

/** How many notes' parses `parseNoteKept` keeps, and the longest note kept, in characters. */
const KEEP = 512;
const KEEP_CHARS = 50_000;
const kept = new Map<string, KeptNote>();

/** Freeze a value and everything in it. */
function deepFreeze<T>(value: T): T {
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v !== "object" || v === null || Object.isFrozen(v)) continue;
    // A typed array with items cannot be frozen (YAML's !!binary gives a Buffer): left as it is,
    // since no decision reads one (Codex).
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) continue;
    Object.freeze(v);
    for (const k of Object.keys(v)) stack.push((v as Record<string, unknown>)[k]);
  }
  return value;
}

/**
 * A parse kept across calls, by the note's path and its text's hash, for reads that parse the
 * same notes again and again: Ask's passages and its check before showing an answer, each a
 * synchronous pass on the server's main thread (docs/ask-followups-plan.md, section 6). Parsed
 * alone (never from `withParseCache`'s trees, which other code may change), narrowed to what those
 * reads take, and frozen whole, so no caller can change what another reads; each caller still
 * reads and classifies the text itself, and only the parse of those very characters is shared.
 * The least recently used goes first; a very long note is parsed each time.
 */
export function parseNoteKept(path: string, source: string): KeptNote {
  const narrow = (n: ParsedNote): KeptNote => {
    const tables: Place[] = [];
    visit(n.tree, "table", (t: Table) => {
      tables.push([
        t.position?.start.offset ?? 0,
        t.position?.end.offset ?? Number.POSITIVE_INFINITY,
      ]);
    });
    let table = 0;
    const written = writtenLinks(n.tree).filter((l) => {
      while ((tables[table]?.[1] ?? Number.POSITIVE_INFINITY) <= l.start) table++;
      const inTable = l.start >= (tables[table]?.[0] ?? Number.POSITIVE_INFINITY);
      return l.target !== "" && (l.words.trim() !== "" || inTable);
    });
    const places: Place[][] = [];
    if (written.length) collectParagraphs(n.tree, undefined, places);
    return deepFreeze({
      path: n.path,
      title: n.title,
      properties: n.properties,
      hidden: n.hidden,
      paragraphs: n.paragraphs,
      tables: tablesOf(source, n.tree),
      // Where each section begins, for Ask's neighbours (docs/ask-signature-plan.md, part B0).
      headings: n.headings,
      written,
      places,
    });
  };
  if (source.length > KEEP_CHARS) return narrow(parseNoteUncached(path, source, true));
  // The text's own UTF-16 code units, so no two different strings share a key.
  const key = `${path}\0${createHash("sha256").update(Buffer.from(source, "utf16le")).digest("base64")}`;
  const had = kept.get(key);
  if (had) {
    kept.delete(key);
    kept.set(key, had);
    return had;
  }
  const note = narrow(parseNoteUncached(path, source, true));
  kept.set(key, note);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value as string);
  return note;
}

export function parseNote(path: string, source: string): ParsedNote {
  const key = `${path}\0${source}`;
  const kept = parseCache?.notes.get(key);
  if (kept) return kept;
  const note = parseNoteUncached(path, source);
  parseCache?.notes.set(key, note);
  return note;
}

/**
 * A note's properties as `parseNote` reads them (`{}` when there are none or they do not parse),
 * from the property block alone, with no Markdown parse: reading every note's properties this way
 * costs the YAML, not the whole text (28 November 2026: the first note after opening Pompom
 * waited 5 s while Echoes read every note whole to learn who made it).
 */
export function propertiesOnly(source: string): Record<string, unknown> {
  const text = source.normalize("NFC").replace(/\r\n?/g, "\n");
  const at = propertiesAt(text);
  if (at.kind !== "block") return {};
  try {
    const parsed = parseYaml(text.slice(at.from, at.to));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseNoteUncached(path: string, source: string, alone = false): ParsedNote {
  try {
    return parseNoteUnsafe(path, source, alone);
  } catch (error) {
    const text = source.replace(/\r\n?/g, "\n").trim();
    const tree: Root = {
      type: "root",
      children: [{ type: "paragraph", children: [{ type: "text", value: text }] } as Paragraph],
    };
    return {
      path,
      title: titleOf(path),
      properties: {},
      propertyError: `Could not read this note's structure: ${error instanceof Error ? error.message : String(error)}`,
      tagsComplete: false,
      aliases: [],
      tags: [],
      held: [],
      hidden: [],
      links: [],
      headings: [],
      blockIds: [],
      paragraphs: text ? [{ pos: 0, headingPath: [], text, hash: shortHash(text), line: 1 }] : [],
      tasks: [],
      fingerprint: shortHash(text),
      propertyText: "",
      tree,
    };
  }
}

/**
 * The words privacy matches a note's private tags against: its tags and the `#` words that read as
 * no tag (`held`), so a note tagged `#3d` or `#facade` before either was read as words stays as
 * private as it was (Codex review, 20 November 2026).
 */
export const privacyTags = (n: Pick<ParsedNote, "tags" | "held">): string[] => [
  ...n.tags,
  ...n.held,
];
