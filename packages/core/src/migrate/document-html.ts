// HTML read inertly, through the same sanitiser as Notion notes, then written as plain Markdown.
import type { Element, Root, RootContent } from "hast";
import { toHtml } from "hast-util-to-html";
import { codeFence, htmlTree, markdownTable, sanitiseImportHtml } from "./html.ts";
import { LIMITS } from "./limits.ts";
import { ZipError } from "./zip.ts";

export interface HtmlDocument {
  markdown: string;
  title: string;
  properties: Record<string, string | string[]>;
  dropped: string[];
  anchors: Map<string, string>;
  firstHeading: string | null;
}

export const markdownText = (s: string) => s.replace(/([\\`*_{}[\]<>#!|])/g, "\\$1");
export const markdownMark = (text: string, marker: string) =>
  text.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, before: string, body: string, after: string) =>
    body ? `${before}${marker}${body}${marker}${after}` : text,
  );
const textOf = (n: Root | RootContent): string =>
  n.type === "text" ? n.value : "children" in n ? n.children.map(textOf).join("") : "";

export function convertHtml(
  html: string,
  image: (href: string, alt: string) => string | null,
  link?: (href: string) => string | null,
  anchorPrefix = "document",
): HtmlDocument {
  if (Buffer.byteLength(html) > LIMITS.part)
    throw new ZipError("The HTML part is larger than 8 MB.");
  const tree = htmlTree(html, false);
  const properties: HtmlDocument["properties"] = {};
  let title = "";
  const anchors = new Map<string, string>();
  let firstHeading: string | null = null;
  let blockCount = 0;
  let nodes = 0;
  const pending: { node: Root | RootContent; depth: number }[] = [{ node: tree, depth: 0 }];
  const dropped = new Set<string>();
  while (pending.length) {
    const { node, depth } = pending.pop() as (typeof pending)[number];
    if (++nodes > LIMITS.nodes || depth > LIMITS.depth)
      throw new ZipError("The HTML part is too complex or nests too deeply.");
    if (node.type === "element") {
      const id = node.properties.id;
      const heading = /^h[1-6]$/.test(node.tagName);
      if (heading || (typeof id === "string" && node.tagName === "p")) {
        const block = `${anchorPrefix}-${++blockCount}`;
        if (typeof id === "string") {
          if (anchors.has(id)) dropped.add("Repeated HTML anchors link to the first occurrence");
          else anchors.set(id, block);
        }
        if (heading) firstHeading ??= block;
        node.properties.id = block;
      }
      if (node.tagName === "title") title = textOf(node).trim();
      if (node.tagName === "meta") {
        const name = String(node.properties.name ?? node.properties.property ?? "").toLowerCase();
        const value = String(node.properties.content ?? "");
        if (["created", "modified"].includes(name)) properties[name] = value;
        if (name === "keywords")
          properties.tags = value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
      }
      if (node.tagName === "img") {
        const href = String(node.properties.src ?? "");
        const target = image(href, String(node.properties.alt ?? ""));
        if (target) node.properties.src = target;
        else {
          delete node.properties.src;
          dropped.add(`Picture not copied: ${href.slice(0, 200)}`);
        }
        // Display the original proportions, never a stretched width and height from a web page.
        delete node.properties.width;
        delete node.properties.height;
      }
    }
    if ("children" in node)
      for (const child of [...node.children].reverse())
        pending.push({ node: child, depth: depth + 1 });
  }
  const htmlElement = tree.children.find(
    (n): n is Element => n.type === "element" && n.tagName === "html",
  );
  const bodyElement = htmlElement?.children.find(
    (n): n is Element => n.type === "element" && n.tagName === "body",
  );
  const clean = sanitiseImportHtml(toHtml(bodyElement ?? tree));
  for (const d of clean.dropped) dropped.add(`HTML removed: ${d}`);
  const safe = clean.tree;
  const codeBlocks: string[] = [];
  const inline = (children: RootContent[]): string => children.map(render).join("");
  const table = (n: Element): string => {
    const rows: Element[] = [];
    const walk = (node: Element) => {
      for (const c of node.children)
        if (c.type === "element") {
          if (c.tagName === "tr") rows.push(c);
          else if (["thead", "tbody", "tfoot"].includes(c.tagName)) walk(c);
        }
    };
    walk(n);
    const cells = rows.map((row) =>
      row.children
        .filter((c): c is Element => c.type === "element" && ["td", "th"].includes(c.tagName))
        .map((cell) => {
          if (Number(cell.properties.colSpan ?? 1) > 1 || Number(cell.properties.rowSpan ?? 1) > 1)
            dropped.add("Merged table cells flattened; see the original");
          return inline(cell.children).trim().replace(/\n+/g, " ");
        }),
    );
    return markdownTable(cells);
  };
  const list = (node: Element, depth = 0): string => {
    const ordered = node.tagName === "ol";
    let number = Number(node.properties.start ?? 1);
    return node.children
      .filter((c): c is Element => c.type === "element" && c.tagName === "li")
      .map((item) => {
        const nested = item.children.filter(
          (c): c is Element => c.type === "element" && ["ul", "ol"].includes(c.tagName),
        );
        const body = item.children.filter((c) => !nested.includes(c as Element));
        const checkbox = body.find(
          (c): c is Element =>
            c.type === "element" && c.tagName === "input" && c.properties.type === "checkbox",
        );
        const marker = checkbox
          ? `- [${checkbox.properties.checked ? "x" : " "}]`
          : ordered
            ? `${number++}.`
            : "-";
        return `${"    ".repeat(depth)}${marker} ${inline(body)
          .trim()
          .replace(
            /\n+/g,
            `\n${"    ".repeat(depth + 1)}`,
          )}${nested.map((n) => `\n${list(n, depth + 1)}`).join("")}`;
      })
      .join("\n");
  };
  function render(n: RootContent): string {
    if (n.type === "text") return markdownText(n.value.replace(/\s+/g, " "));
    if (n.type !== "element") return "";
    const body = () => inline(n.children);
    const block =
      typeof n.properties.id === "string" &&
      n.properties.id.startsWith(`user-content-${anchorPrefix}-`)
        ? n.properties.id.slice("user-content-".length)
        : null;
    switch (n.tagName) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return `\n\n${"#".repeat(Number(n.tagName[1]))} ${body().trim()}${block ? `\n\n^${block}` : ""}\n\n`;
      case "p":
      case "div":
      case "section":
      case "article":
      case "figure":
      case "figcaption":
        return `\n\n${body().trim()}${block ? ` ^${block}` : ""}\n\n`;
      case "br":
        return "\n";
      case "hr":
        return "\n\n---\n\n";
      case "strong":
      case "b":
        return markdownMark(body(), "**");
      case "em":
      case "i":
        return markdownMark(body(), "*");
      case "del":
      case "s":
        return markdownMark(body(), "~~");
      case "pre": {
        const text = textOf(n).replace(/\n$/, "");
        const fence = codeFence(text, 3);
        const index = codeBlocks.push(`${fence}\n${text}\n${fence}`) - 1;
        return `\n\n\0code-${index}\0\n\n`;
      }
      case "code": {
        const text = textOf(n);
        const fence = codeFence(text, 1);
        return `${fence} ${text} ${fence}`;
      }
      case "blockquote":
        return `\n\n${body()
          .trim()
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n")}\n\n`;
      case "ul":
      case "ol":
        return `\n\n${list(n)}\n\n`;
      case "table":
        return table(n);
      case "img": {
        const src = n.properties.src;
        const alt = markdownText(String(n.properties.alt ?? ""));
        return src ? `![${alt}](<${String(src).replace(/ /g, "%20")}>)` : alt;
      }
      case "a": {
        const href = String(n.properties.href ?? "");
        if (!href) return body();
        let target: string | null = null;
        if (link) target = link(href);
        else if (/^(https?:|mailto:)/i.test(href)) target = href;
        else if (href.startsWith("#")) {
          let id = href.slice(1);
          try {
            id = decodeURIComponent(id);
          } catch {
            /* An unmatched anchor is reported below. */
          }
          const block = anchors.get(id);
          if (block) target = `#^${block}`;
        }
        if (!target) {
          if (href) dropped.add(`Link not followed or resolved: ${href.slice(0, 200)}`);
          return body();
        }
        return `[${body()}](<${target.replace(/[<>\n\r]/g, (s) => encodeURIComponent(s))}>)`;
      }
      case "input":
        return "";
      default:
        return body();
    }
  }
  const markdown = inline(safe.children)
    .replace(/ +\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // HTML parsing replaces null characters, so these tokens cannot come from the source. Keep
  // literal code outside the whitespace cleanup that separates the surrounding prose blocks.
  const restored = markdown.replace(
    /\0code-([0-9]+)\0/g,
    (_, index: string) => codeBlocks[Number(index)] ?? "",
  );
  return {
    markdown: `${restored}\n`,
    title,
    properties,
    dropped: [...dropped],
    anchors,
    firstHeading,
  };
}
