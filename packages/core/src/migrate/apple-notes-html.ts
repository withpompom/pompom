// Apple Notes' exported HTML becomes plain Markdown, through the notes' own sanitiser first.
// Only exported checklist classes are read before sanitising; they never become active content.
import type { Element, Root, RootContent } from "hast";
import { toHtml } from "hast-util-to-html";
import { toText } from "hast-util-to-text";
import { visit } from "unist-util-visit";
import { codeFence, htmlTree, markdownTable, sanitiseImportHtml } from "./html.ts";
import { SourceError } from "./source.ts";

const classes = (el: Element) => String(el.properties.className ?? "").split(/[, ]+/);
const markdownText = (s: string) => s.replace(/([\\`*_[\]<>#])/g, "\\$1");

export function appleHtml(
  html: string,
  parser: boolean,
  link: (href: string, image: boolean, label: string) => string,
  loss: (why: string) => void,
): string {
  let tree = htmlTree(html);
  if (parser) {
    let content: Element | undefined;
    visit(tree, "element", (el) => {
      if (classes(el).includes("note-content")) content = el;
    });
    if (!content) throw new SourceError("The parser export has no note-content body.");
    tree = { type: "root", children: content.children };
  }
  visit(tree, "element", (el) => {
    if ((el.tagName === "ul" || el.tagName === "ol") && classes(el).includes("checklist")) {
      if (
        el.children.some(
          (c) =>
            c.type === "element" &&
            c.tagName === "li" &&
            !classes(c).some((name) => name === "checked" || name === "unchecked"),
        )
      )
        loss("Checklist items with unknown state remain plain list items");
    }
    if (
      el.tagName === "li" &&
      (classes(el).includes("checked") || classes(el).includes("unchecked"))
    )
      el.children.unshift({
        type: "element",
        tagName: "input",
        properties: { type: "checkbox", disabled: true, checked: classes(el).includes("checked") },
        children: [],
      });
    if (el.tagName === "img" && typeof el.properties.src === "string") {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(el.properties.src))
        loss("Remote pictures are left out; nothing is downloaded");
    }
    if (el.tagName === "td" || el.tagName === "th") {
      if (Number(el.properties.colSpan ?? 1) > 1 || Number(el.properties.rowSpan ?? 1) > 1)
        loss("Merged table cells are flattened");
    }
  });
  const clean = sanitiseImportHtml(toHtml(tree));
  if (clean.dropped.length)
    loss(`HTML removed by the sanitiser: ${clean.dropped.sort().join(", ")}`);
  tree = clean.tree;
  const children = (el: Element | Root) => el.children.map((n) => draw(n)).join("");
  const draw = (n: RootContent): string => {
    if (n.type === "text") return markdownText(n.value);
    if (n.type !== "element") return "";
    const tag = n.tagName;
    if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${children(n).trim()}\n\n`;
    if (tag === "br") return "\n";
    if (tag === "hr") return "\n\n---\n\n";
    if (tag === "img") {
      const src = String(n.properties.src ?? "");
      return src ? link(src, true, markdownText(String(n.properties.alt ?? ""))) : "";
    }
    if (tag === "a") {
      const body = children(n);
      const href = String(n.properties.href ?? "");
      const picture = n.children.find(
        (c): c is Element => c.type === "element" && c.tagName === "img",
      );
      if (picture)
        return href && href !== picture.properties.src
          ? `${body}\n\n${link(href, false, "Original file")}`
          : body;
      return href ? link(href, false, body) : body;
    }
    if (tag === "input") return n.properties.checked ? "[x] " : "[ ] ";
    if (tag === "pre") {
      const text = toText(n, { whitespace: "pre" });
      const fence = codeFence(text, 3);
      return `\n\n${fence}\n${text.trimEnd()}\n${fence}\n\n`;
    }
    if (tag === "code") {
      const text = toText(n);
      const fence = codeFence(text, 1);
      return `${fence} ${text} ${fence}`;
    }
    if (tag === "strong" || tag === "b") return `**${children(n)}**`;
    if (tag === "em" || tag === "i") return `*${children(n)}*`;
    if (tag === "del" || tag === "s") return `~~${children(n)}~~`;
    if (tag === "blockquote") return `\n\n${children(n).trim().replace(/^/gm, "> ")}\n\n`;
    if (tag === "ul" || tag === "ol") {
      let index = Number(n.properties.start ?? 1);
      const items = n.children.filter(
        (c): c is Element => c.type === "element" && c.tagName === "li",
      );
      const out = items.map((item) => {
        const body = children(item)
          .trim()
          .replace(/\n{3,}/g, "\n\n");
        const prefix = tag === "ol" ? `${index++}. ` : "- ";
        return prefix + body.replace(/\n/g, `\n${" ".repeat(prefix.length)}`);
      });
      return `\n${out.join("\n")}\n`;
    }
    if (tag === "table") {
      const rows: string[][] = [];
      visit(n, "element", (el) => {
        if (el.tagName !== "tr") return;
        rows.push(
          el.children
            .filter((c): c is Element => c.type === "element" && /^(td|th)$/.test(c.tagName))
            .map((cell) => children(cell).trim().replace(/\|/g, "\\|").replace(/\n+/g, "<br>")),
        );
      });
      return markdownTable(rows);
    }
    const body = children(n);
    return /^(p|div|section|figure|figcaption)$/.test(tag) ? `\n\n${body.trim()}\n\n` : body;
  };
  return children(tree)
    .replace(/\n[ \t]+\n/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
