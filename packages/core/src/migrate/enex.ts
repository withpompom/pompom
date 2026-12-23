// Scan XML boundaries without interpreting CDATA, comments or quoted attributes as tags.
import { appendFileSync } from "node:fs";
import { LIMITS } from "./limits.ts";
import { SourceError } from "./source.ts";
import type { Spool } from "./spool.ts";
import { parseXml, type Xml } from "./xml.ts";

function* tokens(chunks: Iterable<Buffer>): Generator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  const take = function* (end: boolean): Generator<string> {
    while (text) {
      let to: number;
      if (!text.startsWith("<")) {
        const at = text.indexOf("<");
        to = at < 0 ? text.length : at;
      } else {
        const special = [
          ["<![CDATA[", "]]>"],
          ["<!--", "-->"],
          ["<?", "?>"],
        ].find(([start]) => text.startsWith(start as string));
        if (!end && text.length < 9 && ["<![CDATA[", "<!--", "<?"].some((s) => s.startsWith(text)))
          return;
        if (special) {
          const at = text.indexOf(special[1] as string, (special[0] as string).length);
          if (at < 0) return;
          to = at + (special[1] as string).length;
        } else {
          let quote = "";
          to = 0;
          for (let i = 1; i < text.length; i++) {
            const c = text[i] as string;
            if (quote) {
              if (c === quote) quote = "";
            } else if (c === '"' || c === "'") quote = c;
            else if (c === ">") {
              to = i + 1;
              break;
            }
          }
          if (!to) return;
        }
      }
      yield text.slice(0, to);
      text = text.slice(to);
    }
  };
  try {
    for (const chunk of chunks) {
      text += decoder.decode(chunk, { stream: true });
      yield* take(false);
      if (Buffer.byteLength(text) > LIMITS.input)
        throw new SourceError("An Evernote XML part is too large.");
    }
    text += decoder.decode();
    yield* take(true);
  } catch (error) {
    if (error instanceof TypeError) throw new SourceError("The Evernote export is not UTF-8 XML.");
    throw error;
  }
  if (text) throw new SourceError("The Evernote XML ends in broken markup.");
}

export interface EnexNote {
  xml: Xml;
  attrs: Record<string, string>;
  budget: { left: number };
}

/** Resources are decoded onto disk as encountered; the parser sees one bounded note at a time. */
export function* enexNotes(chunks: Iterable<Buffer>, resources: Spool): Generator<EnexNote> {
  let envelope = "";
  let header = "";
  let note: string[] | undefined;
  let size = 0;
  let attrs: Record<string, string> | undefined;
  const stack: string[] = [];
  let data:
    | { key: string; tail: string; size: number; invalid: boolean; padded: boolean }
    | undefined;
  for (const token of tokens(chunks)) {
    const tag = /^<(\/?)([\w-]+)(?=[\s/>])/.exec(token);
    const name = tag?.[2];
    const closing = tag?.[1] === "/";
    if (!note && name === "note" && !closing) {
      {
        const root = parseXml(`${envelope}</en-export>`);
        if (root.name !== "en-export")
          throw new SourceError("This is not an Evernote ENEX export.");
        attrs = root.attrs;
        if (!header) header = envelope;
      }
      note = [];
      size = 0;
      stack.length = 0;
    }
    if (!note) {
      envelope += token;
      if (Buffer.byteLength(envelope) > LIMITS.input)
        throw new SourceError("The Evernote XML envelope is too large.");
      continue;
    }
    if (data && name !== "data") {
      if (token.startsWith("<")) throw new SourceError("Broken Evernote resource data.");
      const encoded = token.replace(/\s/g, "");
      if (data.padded && encoded) data.invalid = true;
      data.tail += encoded;
      const length = data.tail.length - (data.tail.length % 4);
      const part = data.tail.slice(0, length);
      data.tail = data.tail.slice(length);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(part)) data.invalid = true;
      if (part.includes("=")) data.padded = true;
      const bytes = Buffer.from(part, "base64");
      data.size += bytes.length;
      if (data.size > LIMITS.attachment)
        throw new SourceError("An Evernote resource is too large.");
      if (!data.invalid) appendFileSync(resources.files.get(data.key)?.path as string, bytes);
      continue;
    }
    if (data && closing && name === "data") {
      const saved = resources.files.get(data.key);
      if (data.invalid || data.tail || !data.size) {
        resources.delete(data.key);
        note.push("!!");
      } else {
        if (saved) saved.size = data.size;
        note.push(data.key);
      }
      data = undefined;
    }
    size += Buffer.byteLength(token);
    if (size > LIMITS.input) throw new SourceError("An Evernote note is too large.");
    note.push(token);
    if (name === "data" && !closing && stack.at(-1) === "resource" && !/\/\s*>$/.test(token)) {
      const key = `POMPOMRESOURCE${resources.size}`;
      resources.set(key, Buffer.alloc(0));
      data = { key, tail: "", size: 0, invalid: false, padded: false };
    }
    if (tag) {
      if (closing) stack.pop();
      else if (!/\/\s*>$/.test(token)) stack.push(name as string);
    }
    if (name === "note" && (closing || /\/\s*>$/.test(token))) {
      const budget = { left: LIMITS.nodes };
      yield {
        xml: parseXml(note.join(""), false, budget),
        attrs: attrs as Record<string, string>,
        budget,
      };
      note = undefined;
      envelope = header;
    }
  }
  if (note || data) throw new SourceError("The Evernote XML ends before its note.");
  const root = parseXml(envelope);
  if (root.name !== "en-export") throw new SourceError("This is not an Evernote ENEX export.");
}
