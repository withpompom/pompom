import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkOpenBrackets } from "../markdown/open-brackets.ts";

/** Plain text which cannot become markup, a tag, an entity or an automatic link. */
export function literalCell(value: string): string {
  return value
    .replace(/[:@#^]|(?<=www)(?=\.)/gi, (c) => `${c}\u2060`)
    .replace(/[\\`*_~=[\]<$%!|]/g, (c) => `\\${c}`)
    .replace(/&/g, "&amp;")
    .replace(/^[ \t]+|[ \t]+$/g, (s) => s.replace(/ /g, "&#32;").replace(/\t/g, "&#9;"))
    .replace(/\r/g, "&#13;")
    .replace(/\n/g, "<br>");
}
// Made on first use: importing the tables module (the editor does, for the reader) costs nothing.
let processor: ReturnType<typeof makeProcessor> | undefined;
const makeProcessor = () => unified().use(remarkParse).use(remarkGfm).use(remarkOpenBrackets);
const encoded = (s: string) => Array.from(s, (c) => `&#${c.codePointAt(0)};`).join("");

// Recognise Pompom's inline syntax before standard Markdown. Escapes and code spans are opaque,
// so a literalCell's escaped marks never acquire meaning after they have been unescaped.
function inlineSource(source: string): string {
  let out = "";
  for (let i = 0; i < source.length; ) {
    if (source[i] === "\\") {
      out += source.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (source[i] === "`") {
      const ticks = source.slice(i).match(/^`+/)?.[0] ?? "`";
      let end = source.indexOf(ticks, i + ticks.length);
      while (end >= 0) {
        if (source[end - 1] !== "`" && source[end + ticks.length] !== "`") break;
        end = source.indexOf(ticks, end + ticks.length);
      }
      if (end >= 0) {
        // GFM consumes one pipe escape even inside a table's code span.
        out += source.slice(i, end + ticks.length).replace(/\\\|/g, "|");
        i = end + ticks.length;
        continue;
      }
      out += ticks;
      i += ticks.length;
      continue;
    }
    const rest = source.slice(i);
    const wiki = /^(!?)\[\[([^[\]\n]+)\]\]/.exec(rest);
    if (wiki) {
      const parts = (wiki[2] ?? "").split(/\\?\|/);
      const head = (parts[0] ?? "").trim();
      const hash = head.indexOf("#");
      const target = (hash < 0 ? head : head.slice(0, hash)).trim();
      const label =
        parts.length > 1 ? parts.slice(1).join("|").trim() : target || head.slice(hash + 1).trim();
      out += wiki[1] ? "" : encoded(label);
      i += wiki[0].length;
      continue;
    }
    const comment = /^%%[\s\S]*?%%/.exec(rest);
    if (comment) {
      i += comment[0].length;
      continue;
    }
    const highlight = /^==([^=]+)==/.exec(rest);
    if (highlight) {
      out += inlineSource(highlight[1] ?? "");
      i += highlight[0].length;
      continue;
    }
    const maths = /^\$([^\s$](?:[^$]*?[^\s$])?)\$(?!\d)/.exec(rest);
    if (maths) {
      out += encoded(maths[1] ?? "");
      i += maths[0].length;
      continue;
    }
    out += source[i++];
  }
  return out;
}
function plain(node: Nodes, prose = false): string {
  if (
    prose &&
    (node.type === "inlineCode" ||
      (node.type === "link" &&
        node.children.length === 1 &&
        node.children[0]?.type === "text" &&
        (node.children[0].value === node.url ||
          `http://${node.children[0].value}` === node.url ||
          `mailto:${node.children[0].value}` === node.url)))
  )
    return " ";
  if (
    node.type === "image" ||
    node.type === "imageReference" ||
    node.type === "footnoteReference" ||
    node.type === "definition" ||
    node.type === "footnoteDefinition"
  )
    return "";
  if (node.type === "html") return /^<br\s*\/?\s*>$/i.test(node.value) ? "\n" : "";
  if (node.type === "break") return "\n";
  if ("children" in node) return node.children.map((child) => plain(child, prose)).join("");
  return "value" in node && typeof node.value === "string" ? node.value : "";
}
/**
 * Plain value without NFC conversion. Sorting alone replaces breaks and trims the result.
 * `definitions` are the note's link and footnote definitions (`definitionsOf`), so that a
 * reference reads as the note shows it: `[Zulu][z]` is Zulu, `![x][pic]` and `[^1]` nothing.
 * `prose` leaves out code spans and automatic links, for hints about the cell's words.
 */
export function cellValue(source: string, definitions = "", prose = false): string {
  // The sentinel makes this inline content: a value starting with a list or heading is still a
  // cell. GFM handles escapes, entities, links, emphasis, strike-through and code in one pass.
  processor ??= makeProcessor();
  const tree = processor.parse(
    `x ${inlineSource(source)}${definitions ? `\n\n${definitions}` : ""}`,
  );
  return plain(tree, prose)
    .slice(2)
    .replace(/\u2060/g, "");
}
