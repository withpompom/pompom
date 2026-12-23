// Keep's rich text goes through core's sanitiser before becoming Markdown. No address is opened;
// pictures can only name an attachment already present in the selected export.
import type { Element, ElementContent, RootContent } from "hast";
import { codeFence, markdownTable, sanitiseImportHtml } from "./html.ts";
import { LIMITS } from "./limits.ts";

/** Plain Keep text must not acquire Markdown, wikilinks, tags or maths on the way in. */
export const keepText = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/&/g, "&amp;")
    .replace(/[\\`*_{}[\]()<>#!|~$^=+.-]/g, "\\$&");

export function keepHtml(
  html: string,
  picture: (path: string, label: string) => string,
): { text: string; dropped: string[] } {
  const clean = sanitiseImportHtml(html);
  const tree = clean.tree;
  let nodes = 0;
  const children = (el: Element, depth: number): string =>
    el.children.map((c) => draw(c, depth + 1)).join("");
  const draw = (node: RootContent | ElementContent, depth: number): string => {
    if (++nodes > LIMITS.nodes || depth > LIMITS.depth)
      throw new Error("HTML has too many or too deeply nested parts");
    if (node.type === "text") return keepText(node.value);
    if (node.type !== "element") return "";
    const tag = node.tagName;
    if (tag === "img") {
      const path = node.properties.src;
      return typeof path === "string" ? picture(path, String(node.properties.alt ?? "")) : "";
    }
    if (tag === "br") return "\n";
    if (tag === "hr") return "\n\n---\n\n";
    if (tag === "input") return node.properties.checked ? "[x] " : "[ ] ";
    if (tag === "table") {
      const rows: string[][] = [];
      const collect = (el: Element, d: number) => {
        if (d > LIMITS.depth) throw new Error("HTML table nests too deeply");
        if (el.tagName === "tr") {
          rows.push(
            el.children
              .filter((c): c is Element => c.type === "element" && /^(td|th)$/.test(c.tagName))
              .map((c) => children(c, d).trim().replace(/\n+/g, "<br>")),
          );
        } else for (const c of el.children) if (c.type === "element") collect(c, d + 1);
      };
      collect(node, depth);
      return markdownTable(rows);
    }
    if (tag === "ul" || tag === "ol") {
      let n = Number(node.properties.start) || 1;
      const items = node.children
        .filter((c): c is Element => c.type === "element" && c.tagName === "li")
        .map((c) => {
          const body = children(c, depth).trim();
          const marker = tag === "ol" ? `${n++}. ` : "- ";
          return marker + body.replace(/\n/g, `\n${" ".repeat(marker.length)}`);
        });
      return `\n\n${items.join("\n")}\n\n`;
    }
    if (tag === "pre") {
      const raw = (el: Element): string =>
        el.children
          .map((c) => (c.type === "text" ? c.value : c.type === "element" ? raw(c) : ""))
          .join("");
      const value = raw(node);
      const fence = codeFence(value);
      return `\n\n${fence}\n${value.trimEnd()}\n${fence}\n\n`;
    }
    const text = children(node, depth);
    if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${text.trim()}\n\n`;
    if (tag === "strong" || tag === "b") return `**${text}**`;
    if (tag === "em" || tag === "i") return `*${text}*`;
    if (tag === "del" || tag === "s") return `~~${text}~~`;
    if (tag === "blockquote") return `\n\n${text.trim().replace(/^/gm, "> ")}\n\n`;
    if (tag === "a" && typeof node.properties.href === "string") {
      const href = node.properties.href;
      if (/^(https?:|mailto:)/i.test(href))
        return `[${text}](<${href.replace(/[<>\s]/g, (c) => encodeURIComponent(c))}>)`;
    }
    if (tag === "p" || tag === "div" || tag === "section") return `\n\n${text.trim()}\n\n`;
    return text;
  };
  return {
    text: tree.children
      .map((c) => draw(c, 0))
      .join("")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    dropped: clean.dropped,
  };
}
