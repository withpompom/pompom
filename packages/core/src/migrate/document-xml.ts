// The small XML vocabulary used by EPUB and Word, read as data. No DTDs, entity declarations or
// external resources; depth, nodes and text are bounded before conversion.

import { LIMITS } from "./limits.ts";
import { children, parseXml, type Xml } from "./xml.ts";
import { ZipError } from "./zip.ts";

export { children, value as xmlText, type Xml } from "./xml.ts";

export function readXml(text: string): Xml {
  if (Buffer.byteLength(text) > LIMITS.part || /<!DOCTYPE|<!ENTITY/i.test(text))
    throw new ZipError("The document's XML is too large or declares entities.");
  const element = parseXml(text, false, { left: LIMITS.nodes }, false);
  return { name: "", attrs: {}, children: [element] };
}

export const local = (node: Xml) => node.name.split(":").at(-1) as string;
export function elements(node: Xml, name: string): Xml[] {
  const out: Xml[] = [];
  const walk = (n: Xml) => {
    for (const c of children(n)) {
      if (local(c) === name) out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

/** Decode local text without silently replacing unreadable bytes. HTML may name a legacy charset. */
export function documentText(bytes: Buffer, html = false): string {
  const head = bytes.subarray(0, 2048).toString("latin1");
  const declared = html
    ? /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
    : /<\?xml\b[^>]*encoding\s*=\s*["']([\w-]+)["']/i.exec(head)?.[1];
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : (declared ?? "utf-8");
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new ZipError("The document's text encoding is unsupported or its text is damaged.");
  }
}
