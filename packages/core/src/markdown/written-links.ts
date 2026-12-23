// Where a note's text holds a link the parser reads, and the words each leaves: wikilinks, Markdown
// links and pictures, references and their definitions. For the rules on what leaves Pompom
// (privacy/handover-links.ts, boundary.ts).
import type { Definition, Nodes, Root } from "mdast";
import { visit } from "unist-util-visit";
import { localUrl, textOf } from "./parse.ts";
import type { WikiLink } from "./remark-obsidian.ts";

/** A link as the parser found it: where it is, what it points at, and the words it leaves. */
export interface WrittenLink {
  /** Offsets into the note's text as parsed: line endings as `\n`, Unicode composed. */
  start: number;
  end: number;
  target: string;
  /** After the target's `#`: a heading, or a block as `^id`. */
  anchor?: string;
  /** Written as an embed, `![[…]]` or `![…](…)`. */
  embed: boolean;
  /** A Markdown link, picture, reference or definition: its address resolved as a path. */
  markdown: boolean;
  /** The words it leaves in a paragraph's plain text (parse.ts, `textOf`); none for an embed. */
  words: string;
}

/** Every link in a parsed note, in order of where it starts; one inside another comes after it. */
export function writtenLinks(tree: Root): WrittenLink[] {
  // The first definition of a label is the one a reference uses (CommonMark).
  const defs = new Map<string, string>();
  visit(tree, "definition", (d: Definition) => {
    if (!defs.has(d.identifier)) defs.set(d.identifier, d.url);
  });
  const out: WrittenLink[] = [];
  const byUrl = (node: Nodes, url: string, embed: boolean, start: number, end: number) => {
    if (!localUrl(url)) return;
    const hash = url.indexOf("#");
    const anchor = hash === -1 ? "" : url.slice(hash + 1);
    out.push({
      start,
      end,
      target: hash === -1 ? url : url.slice(0, hash),
      ...(anchor ? { anchor } : {}),
      embed,
      markdown: true,
      words: embed || node.type === "definition" ? "" : textOf(node),
    });
  };
  visit(tree, (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    switch (node.type) {
      case "wikiLink": {
        const w = node as unknown as WikiLink;
        out.push({
          start,
          end,
          target: w.target,
          ...(w.anchor ? { anchor: w.anchor } : {}),
          embed: w.embed,
          markdown: false,
          words: textOf(node),
        });
        break;
      }
      case "link":
      case "image":
      case "definition":
        byUrl(node, node.url, node.type === "image", start, end);
        break;
      case "linkReference":
      case "imageReference": {
        const url = defs.get(node.identifier);
        if (url !== undefined) byUrl(node, url, node.type === "imageReference", start, end);
        break;
      }
    }
  });
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}
