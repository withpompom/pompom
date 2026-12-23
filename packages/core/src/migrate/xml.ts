// Document XML and Evernote ENEX/ENML are data, not HTML. This bounded reader accepts no custom entities or DTD subsets,
// and never resolves a declaration or reference outside the supplied text.
import { fromHtml } from "hast-util-from-html";
import { LIMITS } from "./limits.ts";
import { SourceError } from "./source.ts";

export interface Xml {
  name: string;
  attrs: Record<string, string>;
  children: (Xml | string)[];
}

function fail(): never {
  throw new SourceError("XML has mismatched elements, an unsupported XML entity or broken markup.");
}
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};
function decode(text: string, enml: boolean): string {
  return text.replace(/&([^;\s]*);|&/g, (_whole, entity: string | undefined) => {
    if (!entity) return fail();
    if (Object.hasOwn(entities, entity) && (enml || entity !== "nbsp"))
      return entities[entity] as string;
    if (!/^#(?:[0-9]+|x[0-9a-f]+)$/i.test(entity)) {
      if (enml && /^[a-z][a-z0-9]{1,31}$/i.test(entity)) {
        const tree = fromHtml(`&${entity};`, { fragment: true });
        const decoded = tree.children[0];
        if (
          tree.children.length === 1 &&
          decoded?.type === "text" &&
          decoded.value !== `&${entity};` &&
          (decoded.value === ";" || !decoded.value.endsWith(";"))
        )
          return decoded.value;
      }
      return fail();
    }
    const n =
      entity[1]?.toLowerCase() === "x"
        ? Number.parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
    if (n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return fail();
    return String.fromCodePoint(n);
  });
}

export function parseXml(
  text: string,
  enml = false,
  budget = { left: LIMITS.nodes },
  evernote = true,
): Xml {
  if (Buffer.byteLength(text) > LIMITS.input) throw new SourceError("The XML is too large.");
  const root: Xml = { name: "", attrs: {}, children: [] };
  const stack = [root];
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const add = (value: Xml | string) => {
    if (--budget.left < 0) throw new SourceError("The Evernote XML holds too many elements.");
    stack.at(-1)?.children.push(value);
  };
  while (at < text.length) {
    if (text[at] !== "<") {
      const end = text.indexOf("<", at);
      const to = end < 0 ? text.length : end;
      add(decode(text.slice(at, to), enml));
      at = to;
      continue;
    }
    if (
      text.startsWith("<![CDATA[", at) ||
      text.startsWith("<!--", at) ||
      text.startsWith("<?xml ", at)
    ) {
      const cdata = text.startsWith("<![CDATA[", at);
      const comment = text.startsWith("<!--", at);
      const endMark = cdata ? "]]>" : comment ? "-->" : "?>";
      const start = at + (cdata ? 9 : comment ? 4 : 2);
      const end = text.indexOf(endMark, start);
      if (end < 0) fail();
      if (cdata) add(text.slice(start, end));
      at = end + endMark.length;
      continue;
    }
    if (text.startsWith("<!DOCTYPE", at)) {
      const end = text.indexOf(">", at);
      const declaration = text.slice(at, end + 1);
      if (
        !evernote ||
        stack.length !== 1 ||
        !/^<!DOCTYPE\s+(?:en-export|en-note)(?:\s+SYSTEM\s+["'][^"'<>[\]]+["'])?\s*>$/.test(
          declaration,
        )
      )
        fail();
      at = end + 1;
      continue;
    }
    const end = /^<\s*\/([\w:-]+)\s*>/.exec(text.slice(at));
    if (end) {
      if (stack.length < 2 || stack.at(-1)?.name !== end[1]) fail();
      stack.pop();
      at += end[0].length;
      continue;
    }
    const open = /^<([\w:-]+)/.exec(text.slice(at));
    if (!open) fail();
    const node: Xml = { name: open[1] as string, attrs: {}, children: [] };
    at += open[0].length;
    while (true) {
      const space = /^\s*/.exec(text.slice(at))?.[0] ?? "";
      at += space.length;
      if (text.startsWith("/>", at) || text[at] === ">") break;
      if (!space) fail();
      const attr = /^([\w:-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(text.slice(at));
      if (!attr || Object.hasOwn(node.attrs, attr[1] as string)) fail();
      Object.defineProperty(node.attrs, attr[1] as string, {
        value: decode(attr[2] ?? attr[3] ?? "", enml),
        enumerable: true,
      });
      at += attr[0].length;
    }
    add(node);
    const self = text.startsWith("/>", at);
    at += self ? 2 : 1;
    if (!self) stack.push(node);
    if (stack.length > LIMITS.depth + 1)
      throw new SourceError("The Evernote XML nests too deeply.");
  }
  if (stack.length !== 1) fail();
  const elements = root.children.filter((c): c is Xml => typeof c !== "string");
  if (elements.length !== 1 || root.children.some((c) => typeof c === "string" && c.trim())) fail();
  return elements[0] as Xml;
}

export const children = (node: Xml, name?: string): Xml[] =>
  node.children.filter(
    (c): c is Xml => typeof c !== "string" && (name === undefined || c.name === name),
  );
export const value = (node: Xml): string =>
  node.children.map((c) => (typeof c === "string" ? c : value(c))).join("");
export const field = (node: Xml, name: string) => children(node, name).map(value)[0] ?? "";
export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function xmlText(node: Xml): string {
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join("");
  return `<${node.name}${attrs}>${node.children.map((c) => (typeof c === "string" ? escapeHtml(c) : xmlText(c))).join("")}</${node.name}>`;
}
