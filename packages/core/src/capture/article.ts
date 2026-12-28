import { type Element, type Node, parseHTML } from "linkedom";
import { ADDRESS_ENDS } from "../markdown/address-end.ts";
import { defuseRepeats } from "../tasks/repeat.ts";

export interface ArticlePicture {
  src: string;
  alt: string;
}

export interface Article {
  markdown: string;
  pictures: ArticlePicture[];
}

/** The article's Markdown from Defuddle's cleaned HTML, written so nothing reads as Pompom's syntax. */
/**
 * `mark` names the pictures' places, `![alt](<mark:N>)`: a caller gives one of its own that no page
 * can know, so a page's own text can never pass for a place (Claude review).
 */
export function writeArticle(html: string, base: string, mark = "pompom-picture"): Article {
  const { document } = parseHTML(html);
  for (const element of document.querySelectorAll(
    "head, script, style, iframe, form, svg, math, object, embed, template, noscript, input, button, select, textarea, link, meta, base",
  ))
    element.remove();
  const pictures: ArticlePicture[] = [];

  function picture(element: Element): string {
    const src = address(biggest(element) ?? element.getAttribute("src"), base);
    if (!src) return "";
    const alt = spaces(element.getAttribute("alt") ?? "").trim();
    const index = pictures.push({ src, alt }) - 1;
    return `![${literal(alt)}](<${mark}:${index}>)`;
  }

  function inline(node: Node, cell = false, inLink = false, marks = 0): Part[] {
    if (node.nodeType === 3) return [{ text: literal(spaces(node.textContent ?? "")) }];
    if (node.nodeType !== 1) return [];
    const element = node as Element;
    const tag = element.localName;
    if (tag === "img") {
      const text = picture(element);
      return text ? [{ text, picture: true }] : [];
    }
    if (tag === "br") return [{ text: cell ? " " : "\\\n" }];
    if (tag === "code") {
      const text = spaces(element.textContent ?? "");
      if (!text) return [];
      const fence = ticks(text, 1);
      const pad = /^[ `]|[ `]$/.test(text) && !/^ +$/.test(text) ? " " : "";
      return [{ text: `${fence}${pad}${cell ? text.replaceAll("|", "\\|") : text}${pad}${fence}` }];
    }
    const bit = tag === "em" || tag === "i" ? 1 : tag === "strong" || tag === "b" ? 2 : 0;
    const parts = merge(
      Array.from(node.childNodes).flatMap((n) =>
        inline(n, cell, inLink || tag === "a", marks | bit),
      ),
    );
    if (["em", "i", "strong", "b", "a"].includes(tag)) {
      const href = tag === "a" && !inLink ? address(element.getAttribute("href"), base) : undefined;
      const mark = bit && !(marks & bit) ? "*".repeat(bit) : "";
      return parts.map((part) => {
        if (part.picture || !part.text.trim()) return part;
        const [, before = "", text = "", after = ""] = /^( *)([\s\S]*?)( *)$/.exec(part.text) ?? [];
        return {
          text: `${before}${href ? `[${text}](<${destination(href, cell)}>)` : mark ? `${mark}${text}${mark}` : text}${after}`,
          ...(mark && !before && !after ? { mark } : {}),
        };
      });
    }
    return parts;
  }

  function paragraphs(nodes: Node[], cell = false): string[] {
    return merge(nodes.flatMap((n) => inline(n, cell)))
      .map((part) =>
        part.picture
          ? part.text
          : lineStarts(part.text.replace(/^ +| +$/gm, "").replace(/(?:\\\n)+$/, "")),
      )
      .filter(Boolean);
  }

  function table(element: Element): string[] {
    const images: string[] = [];
    const rows = Array.from(element.querySelectorAll("tr"))
      .filter((row) => row.closest("table") === element)
      .map((row) =>
        Array.from(row.children)
          .filter((c) => c.localName === "th" || c.localName === "td")
          .map((cell) =>
            paragraphs(Array.from(cell.childNodes), true)
              .filter((part) => {
                if (!part.startsWith("![")) return true;
                images.push(part);
                return false;
              })
              .join(" "),
          ),
      );
    const width = Math.max(0, ...rows.map((row) => row.length));
    if (!width) return [];
    // A row of words each: no real table is this uneven, and every short row is filled out.
    if (width * rows.length > MOST_CELLS)
      return [...rows.map((row) => row.filter(Boolean).join(" ")).filter(Boolean), ...images];
    const lines = rows.map(
      (row) => `| ${Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ")} |`,
    );
    lines.splice(1, 0, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`);
    return [lines.join("\n"), ...images];
  }

  let nested = 0;
  /** What is in a list or a quote, one level further in; whether its own marks are still written. */
  function within(nodes: Node[]): { content: string; marked: boolean } {
    nested++;
    try {
      return { content: blocks(nodes).join("\n\n"), marked: nested <= MOST_NESTED };
    } finally {
      nested--;
    }
  }

  function list(element: Element): string {
    const ordered = element.localName === "ol";
    let number = integer(element.getAttribute("start")) ?? 1;
    return Array.from(element.children)
      .filter((child) => child.localName === "li")
      .map((item) => {
        number = integer(item.getAttribute("value")) ?? number;
        const marker = ordered ? `${number++}. ` : "- ";
        const { content, marked } = within(Array.from(item.childNodes));
        if (!marked) return content;
        if (!content) return marker.trimEnd();
        return (
          marker +
          content
            .split("\n")
            .map((line, i) => (i === 0 || !line ? line : " ".repeat(marker.length) + line))
            .join("\n")
        );
      })
      .filter(Boolean)
      .join("\n\n");
  }

  function blocks(nodes: Node[]): string[] {
    const out: string[] = [];
    let run: Node[] = [];
    const flush = () => {
      out.push(...paragraphs(run));
      run = [];
    };
    for (const node of nodes) {
      const element = node.nodeType === 1 ? (node as Element) : undefined;
      const tag = element?.localName ?? "";
      if (!element || !BLOCKS.has(tag)) {
        run.push(node);
        continue;
      }
      flush();
      if (/^h[1-6]$/.test(tag)) {
        const parts = paragraphs(Array.from(element.childNodes));
        out.push(
          ...parts.map((part) =>
            part.startsWith("![")
              ? part
              : `${"#".repeat(Math.max(2, Number(tag[1])))} ${part.replaceAll("\\\n", " ")}`,
          ),
        );
      } else if (tag === "pre") {
        const text = (element.textContent ?? "").replace(/\r\n?/g, "\n");
        const classes = `${element.getAttribute("class") ?? ""} ${element.querySelector("code")?.getAttribute("class") ?? ""}`;
        const lang =
          classes
            .split(/\s+/)
            .find((c) => /^language-[A-Za-z0-9_+-]{1,20}$/.test(c))
            ?.slice(9) ?? "";
        const fence = ticks(text, 3);
        out.push(`${fence}${lang}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`);
      } else if (tag === "ul" || tag === "ol") {
        out.push(list(element));
      } else if (tag === "blockquote") {
        const { content, marked } = within(Array.from(element.childNodes));
        if (content)
          out.push(
            marked
              ? content
                  .split("\n")
                  .map((line) => (line ? `> ${line}` : ">"))
                  .join("\n")
              : content,
          );
      } else if (tag === "hr") out.push("***");
      else if (tag === "table") out.push(...table(element));
      else out.push(...blocks(Array.from(element.childNodes)));
    }
    flush();
    return out.filter(Boolean);
  }

  // A page's repeat marker is words, never a live repeat (rule 9).
  const markdown = defuseRepeats(`${blocks(Array.from(document.childNodes)).join("\n\n")}\n`);
  return { markdown, pictures };
}

/**
 * How many lists and quotes deep an article is written; anything deeper keeps its words, at this
 * depth. Each level adds its marks to every line inside it, so a page of 24 KB nested a thousand
 * deep made a note of a megabyte that took 24 seconds to show (25 December 2026).
 */
const MOST_NESTED = 20;
/** The most cells a table may come to with its short rows filled out, as showing it does: one long
 * row over thousands of short ones is a small page and an enormous table. */
const MOST_CELLS = 100_000;

interface Part {
  text: string;
  picture?: boolean;
  mark?: string;
}

const BLOCKS = new Set([
  "html",
  "body",
  "article",
  "section",
  "main",
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "hr",
  "table",
  "figure",
  "figcaption",
  "header",
  "footer",
  "aside",
  "nav",
  "address",
  "details",
  "summary",
  "dl",
  "dt",
  "dd",
]);

const spaces = (text: string) => text.replace(/[\t\n\r\f ]+/g, " ");

// Only the punctuation Markdown, GFM or Pompom gives a meaning is escaped, so a kept note still
// reads as plain words in any editor: marks, links, tags, maths, comments, highlights, entities,
// and the starts of bare addresses (`https://`, `www.`, `a@b`). A line's start is escaped by
// lineStarts, once its paragraph is written.
export const literal = (text: string) =>
  text
    .replace(/[\\`*_[\]<>#!|~=$%^&@]/g, "\\$&")
    .replace(/:(?=\/\/)/g, "\\:")
    .replace(/\b(www)\./gi, "$1\\.");

/** A list's or a heading's mark at the start of a written line, escaped. */
const lineStarts = (text: string) =>
  text.replace(/^([-+])/gm, "\\$1").replace(/^(\d{1,9})([.)])/gm, "$1\\$2");

function merge(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last && !last.picture && !part.picture) {
      if (last.mark && last.mark === part.mark && part.text.startsWith(part.mark)) {
        last.text = last.text.slice(0, -last.mark.length) + part.text.slice(last.mark.length);
      } else {
        let next = part.text;
        // Entities keep punctuation-only emphasis flanking its marks, even inside a word.
        if (
          part.mark &&
          next.startsWith(part.mark) &&
          /^(?:\\.|[\p{P}\p{S}])/u.test(next.slice(part.mark.length))
        )
          last.text = last.text.replace(/[\p{L}\p{N}\p{M}]$/u, entity);
        if (last.mark && /[\p{P}\p{S}]$/u.test(last.text.slice(0, -last.mark.length)))
          next = next.replace(/^[\p{L}\p{N}\p{M}]/u, entity);
        last.text += last.text.endsWith(" ") && next.startsWith(" ") ? next.slice(1) : next;
        if (part.mark) last.mark = part.mark;
        else delete last.mark;
      }
    } else out.push({ ...part });
  }
  return out;
}

const entity = (character: string) => `&#${character.codePointAt(0)};`;

function ticks(text: string, minimum: number): string {
  let length = minimum;
  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
  return "`".repeat(length);
}

function integer(value: string | null): number | undefined {
  return value !== null && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
}

/** Widths past this are not chosen over a smaller one: a picture must stay within the size limit on a picture. */
const MOST_WIDTH = 2000;

/** The candidates of a `srcset`, read as the HTML standard does (a comma inside an address stays). */
export function srcsetCandidates(value: string): { url: string; width: number }[] {
  const out: { url: string; width: number }[] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i] as string)) i++;
    const start = i;
    while (i < value.length && !/\s/.test(value[i] as string)) i++;
    let url = value.slice(start, i);
    if (!url) break;
    let descriptor = "";
    if (url.endsWith(",")) url = url.replace(/,+$/, "");
    else {
      const from = i;
      let depth = 0;
      while (i < value.length && (depth > 0 || value[i] !== ",")) {
        if (value[i] === "(") depth++;
        else if (value[i] === ")") depth--;
        i++;
      }
      descriptor = value.slice(from, i).trim();
    }
    const w = /^(\d+)w$/.exec(descriptor);
    const x = /^(\d*\.?\d+)x$/.exec(descriptor);
    out.push({ url, width: w ? Number(w[1]) : x ? Number(x[1]) * 1000 : 1000 });
  }
  return out;
}

/**
 * The best address a picture offers: its own `src` is often a small stand-in while the page's
 * `srcset`, a `<picture>` source or a lazy-loading attribute holds the full picture. The widest
 * within MOST_WIDTH, else the narrowest above it. A source that names a type Pompom keeps no
 * picture of (AVIF, SVG) is passed over.
 */
function biggest(element: Element): string | undefined {
  const sets: string[] = [];
  const parent = element.parentElement;
  if (parent?.localName === "picture")
    for (const source of Array.from(parent.querySelectorAll("source"))) {
      const type = (source.getAttribute("type") ?? "").toLowerCase();
      if (!type || /^image\/(png|jpeg|gif|webp)$/.test(type))
        sets.push(source.getAttribute("srcset") ?? "");
    }
  sets.push(element.getAttribute("srcset") ?? "", element.getAttribute("data-srcset") ?? "");
  const candidates = sets.flatMap(srcsetCandidates);
  for (const attribute of ["data-src", "data-original"]) {
    const url = element.getAttribute(attribute);
    if (url) candidates.push({ url, width: 1 });
  }
  const fit = candidates.filter((c) => c.width <= MOST_WIDTH);
  const pool = fit.length ? fit : candidates.sort((a, b) => a.width - b.width).slice(0, 1);
  return pool.sort((a, b) => b.width - a.width)[0]?.url;
}

function address(value: string | null, base: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value, base);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    /* An invalid address leaves only its words. */
  }
  return undefined;
}

export function destination(url: string, cell: boolean): string {
  return url
    .replaceAll("[[", "%5B%5B")
    .replace(/[<> \\|&]/g, (c) =>
      c === "&" ? "\\&" : c === "|" && !cell ? c : encodeURIComponent(c),
    );
}

/** An article's text as read: each block on its own line, no address of any link or picture. */
export function plainText(html: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  for (const el of document.querySelectorAll(
    "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr, br, div",
  ))
    el.after(document.createTextNode("\n"));
  // A picture's alt text stays in the note (as its label, or as a failed picture's link), so
  // it is read like any other words (Codex recheck).
  for (const img of document.querySelectorAll("img"))
    img.replaceWith(document.createTextNode(`${img.getAttribute("alt") ?? ""}\n`));
  return (document.body?.textContent ?? "").replace(ADDRESS, " ");
}

/** An address ends where the note's parser ends it, so `https://a.example，密码：…` keeps its words. */
const ADDRESS = new RegExp(`\\bhttps?://[^\\s${ADDRESS_ENDS}]+`, "g");

/** The values of a page's fields, hidden ones among them, one to a line. */
export function fieldValues(html: string): string {
  const { document } = parseHTML(html);
  return Array.from(document.querySelectorAll("input[value], textarea"))
    .map((el) => (el.localName === "textarea" ? el.textContent : el.getAttribute("value")) ?? "")
    .join("\n");
}
