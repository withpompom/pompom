// The passages of a daily note that filing may offer (docs/night-filing-plan.md, section 4): a
// paragraph, or a list item with its sub-items, a task line included. The note is walked once and
// the outermost item that qualifies is taken, so passages never overlap; an item too short to be
// one leaves its sub-items to be passages of their own. Nothing inside a quote, a callout or a code
// block, and no item holding a code block, a table or a quote, in this first release.
import { createHash } from "node:crypto";
import type { List, ListItem, Nodes, Paragraph, Root, RootContent } from "mdast";
import { visit } from "unist-util-visit";
import { type ParsedNote, textOf } from "../markdown/parse.ts";
import type { WikiLink } from "../markdown/remark-obsidian.ts";

/** A link written in a passage: to a note, a heading or a block in it. Embeds are not links here. */
export interface PassageLink {
  target: string;
  anchor?: string;
  /** A markdown link, whose address is a path. */
  markdown: boolean;
}

export interface Passage {
  kind: "paragraph" | "item";
  /** Its order among the note's passages, from 0. */
  pos: number;
  /** As a reader sees it, sub-items included. */
  text: string;
  /** Its Markdown as written (parsed: line endings `\n`, composed), links and all. */
  source: string;
  /** Short hash of its Markdown, block ids left out: its identity until it has a block id. */
  hash: string;
  /** Its first and last lines in the note, from 1. */
  line: number;
  endLine: number;
  /** Where it is in the note's text as parsed (line endings made `\n`, Unicode composed). */
  start: number;
  end: number;
  /**
   * Where its block id is or goes in the parsed text: the end of a paragraph's last line, or of a
   * list item's first paragraph, before any sub-items (the only place the parser reads one).
   */
  anchorAt: number;
  /** The block id it already has. */
  blockId?: string;
  /** The headings it sits under in the day, outermost first. */
  headingPath: string[];
  task: boolean;
  /** A ticked task: it has done its work in the day and is never offered (21 November 2026). */
  done?: boolean;
  links: PassageLink[];
  /** Tags written in the passage itself, without `#`, as written. */
  tags: string[];
}

export interface DayPassages {
  passages: Passage[];
  /** Block ids written more than once in the note: a passage with one is not filed (section 7). */
  duplicateIds: string[];
}

const CJK = /[㐀-鿿豈-﫿]/gu;
const WORD = /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu;

/** How long a text is: its words in alphabetic scripts, and its Chinese characters. */
export function measure(text: string): { words: number; chinese: number } {
  const chinese = text.match(CJK)?.length ?? 0;
  const words = text.replace(CJK, " ").match(WORD)?.length ?? 0;
  return { words, chinese };
}

/**
 * Long enough to be a thought of its own: 5 words, or 8 Chinese characters, or a mix weighing as
 * much; or any length with a link in it (section 4).
 */
export function longEnough(text: string, hasLink: boolean): boolean {
  if (hasLink) return true;
  const { words, chinese } = measure(text);
  return words + (chinese * 5) / 8 >= 5;
}

export const hashText = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Blocks a passage in the first release never holds. */
const NOT_INSIDE = new Set(["code", "table", "blockquote", "math"]);

function holdsNotFiled(node: Nodes): boolean {
  let found = false;
  visit(node, (n) => {
    if (n !== node && NOT_INSIDE.has(n.type)) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

function linksAndTags(node: Nodes): { links: PassageLink[]; tags: string[] } {
  const links: PassageLink[] = [];
  const tags: string[] = [];
  visit(node, (n) => {
    if (n.type === "wikiLink") {
      const w = n as unknown as WikiLink;
      if (!w.embed && w.target)
        links.push({
          target: w.target,
          markdown: false,
          ...(w.anchor ? { anchor: w.anchor } : {}),
        });
    } else if (n.type === "link") {
      const url = n.url;
      if (
        url &&
        !url.startsWith("#") &&
        !url.startsWith("//") &&
        !/^[a-z][a-z0-9+.-]*:/i.test(url)
      ) {
        const hash = url.indexOf("#");
        links.push({
          target: hash === -1 ? url : url.slice(0, hash),
          markdown: true,
          ...(hash === -1 ? {} : { anchor: url.slice(hash + 1) }),
        });
      }
    } else if (n.type === "tag") {
      const value = (n as { value: string }).value;
      if (!tags.includes(value)) tags.push(value);
    }
  });
  return { links, tags };
}

/** Every block id written in the note, as many times as it is written. */
function idCounts(tree: Root): Map<string, number> {
  const counts = new Map<string, number>();
  visit(tree, (n) => {
    const id = n.data?.blockId;
    // A list item carries its first paragraph's id too: counted once, at the paragraph.
    if (id && n.type !== "listItem") counts.set(id, (counts.get(id) ?? 0) + 1);
  });
  return counts;
}

/**
 * A passage's identity until it has an id (section 10), and what an answer is bound to: its
 * Markdown as written, embeds, link addresses, formatting and a task's box included, without the
 * block ids at the ends of its lines, which filing itself adds.
 */
export const sourceHash = (source: string) =>
  hashText(source.replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/gm, "").trimEnd());

/** The passages of a parsed note, in order. `source` is the text it was parsed from. */
export function passagesOf(note: ParsedNote, source: string): DayPassages {
  const parsed = source.normalize("NFC").replace(/\r\n?/g, "\n");
  // Definitions a passage may lean on (`[the cup][ref]`, a footnote, and what that footnote leans
  // on in turn): part of what it says, so part of what an answer is bound to. The first of the
  // same name is the one drawn, as CommonMark reads it.
  const defined = new Map<string, { text: string; node: Nodes }>();
  visit(note.tree, (n) => {
    if ((n.type === "definition" || n.type === "footnoteDefinition") && n.position) {
      const key = `${n.type}:${(n as { identifier: string }).identifier}`;
      if (!defined.has(key))
        defined.set(key, {
          text: parsed.slice(n.position.start.offset, n.position.end.offset),
          node: n,
        });
    }
  });
  const leansOn = (node: Nodes) => {
    const out: string[] = [];
    const seen = new Set<string>();
    const follow = (from: Nodes) =>
      visit(from, (n) => {
        const id = (n as { identifier?: string }).identifier;
        if (!id) return;
        const kind =
          n.type === "footnoteReference"
            ? "footnoteDefinition"
            : n.type === "linkReference" || n.type === "imageReference"
              ? "definition"
              : undefined;
        if (!kind) return;
        const key = `${kind}:${id}`;
        if (seen.has(key)) return;
        seen.add(key);
        const def = defined.get(key);
        out.push(def?.text ?? "");
        if (def) follow(def.node);
      });
    follow(node);
    return out.join("\n");
  };
  const out: Passage[] = [];
  const path: string[] = [];
  const add = (node: Paragraph | ListItem, anchorNode: Paragraph) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    const anchorAt = anchorNode.position?.end.offset;
    if (start === undefined || end === undefined || anchorAt === undefined) return false;
    const text = textOf(node).trim();
    const { links, tags } = linksAndTags(node);
    // An item is judged by its own words, not its sub-items', which may be passages instead.
    const own =
      node.type === "listItem"
        ? node.children
            .filter((c) => c.type !== "list")
            .map(textOf)
            .join("\n")
            .trim()
        : text;
    const ownLinks =
      node.type === "listItem"
        ? node.children.filter((c) => c.type !== "list").some((c) => linksAndTags(c).links.length)
        : links.length > 0;
    if (!own || !longEnough(own, ownLinks)) return false;
    const blockId = anchorNode.data?.blockId;
    out.push({
      kind: node.type === "paragraph" ? "paragraph" : "item",
      pos: out.length,
      text,
      source: parsed.slice(start, end),
      hash: sourceHash(`${parsed.slice(start, end)}\n${leansOn(node)}`),
      line: node.position?.start.line ?? 0,
      endLine: node.position?.end.line ?? 0,
      start,
      end,
      anchorAt,
      ...(blockId ? { blockId } : {}),
      headingPath: path.filter(Boolean),
      task: node.type === "listItem" && typeof node.checked === "boolean",
      ...(node.type === "listItem" && node.checked === true ? { done: true } : {}),
      links,
      tags,
    });
    return true;
  };
  const items = (list: List) => {
    for (const item of list.children) {
      const first = item.children[0];
      const taken =
        first?.type === "paragraph" && !holdsNotFiled(item) && add(item, first as Paragraph);
      if (taken) continue;
      // Too short, or holding what is not filed: its sub-items may be passages.
      for (const child of item.children) if (child.type === "list") items(child as List);
    }
  };
  for (const node of note.tree.children as RootContent[]) {
    if (node.type === "heading") {
      path.length = node.depth - 1;
      path[node.depth - 1] = textOf(node).trim();
    } else if (node.type === "paragraph") {
      // A picture, an embed or a rule on its own is not a passage: no words, no link.
      add(node, node);
    } else if (node.type === "list") items(node);
  }
  const counts = idCounts(note.tree);
  return {
    passages: out,
    duplicateIds: [...counts].filter(([, n]) => n > 1).map(([id]) => id),
  };
}
