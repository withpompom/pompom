// A note cut into passages for the embedding model (docs/related-notes-plan.md, section 3): a
// heading with the paragraphs under it, up to 200 of the model's tokens; a longer section cut at
// paragraph ends, a longer paragraph at sentence ends. Properties, code and embeds are left out
// (an embed's words belong to its own note). At most 128 passages a note.
import { createHash } from "node:crypto";
import type { Heading, List, ListItem, RootContent } from "mdast";
import { type ParsedNote, textOf } from "../markdown/parse.ts";
import { tableLineWords } from "../tables/row-words.ts";

export const PASSAGE_TOKENS = 200;
export const MAX_PASSAGES = 128;

export interface Passage {
  /** As the model reads it: the heading it sits under, then its words. */
  text: string;
  /** The heading it sits under, "" for none (search by meaning cuts its pieces under it). */
  heading: string;
  /** Hash of the text: a passage is read once whatever note it is in. */
  hash: string;
  /** The line it starts on, from 1, for the click that opens the note there. */
  line: number;
  /** Its length in the model's tokens, for the note's weighted average. */
  tokens: number;
  /** Its first paragraph, without the heading: the reason shown for a related note. */
  first: string;
  /** Its script: 1 when it is mostly Chinese, else 0 (each has its own average, section 3). */
  script: Script;
}

/** 0 for text mostly in alphabets, 1 for text mostly Chinese. */
export type Script = 0 | 1;
export const SCRIPTS = 2;

/** Mostly Chinese when at least three in ten of its letters are Chinese characters. */
export function scriptOf(text: string): Script {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  return letters > 0 && han / letters >= 0.3 ? 1 : 0;
}

/** How many of the model's tokens a text is. */
export type Count = (text: string) => number;

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

interface Para {
  heading: string;
  text: string;
  line: number;
  /** A table: its text is its rows, cells parted by " | " (`textOf`). */
  table?: true;
}

/** The note's paragraphs and list items, each with the heading it is under; no code or maths. */
export function parasOf(note: ParsedNote): Para[] {
  const out: Para[] = [];
  let heading = "";
  const add = (node: RootContent | ListItem) => {
    const text = textOf(node as RootContent).trim();
    if (text)
      out.push({
        heading,
        text,
        line: node.position?.start.line ?? 1,
        ...(node.type === "table" ? { table: true } : {}),
      });
  };
  const walk = (nodes: RootContent[]) => {
    for (const node of nodes) {
      switch (node.type) {
        case "heading":
          heading = textOf(node as Heading).trim();
          break;
        case "list":
          for (const item of (node as List).children) {
            const own = item.children.filter((c) => c.type !== "list");
            add({ ...item, children: own } as ListItem);
            walk(item.children.filter((c) => c.type === "list"));
          }
          break;
        case "blockquote":
          walk(node.children);
          break;
        case "code":
        case "math":
        case "yaml":
        case "html":
        case "definition":
        case "thematicBreak":
          break;
        default:
          add(node);
      }
    }
  };
  walk(note.tree.children as RootContent[]);
  return out;
}

const SENTENCE = /[^.!?。！？]+(?:[.!?。！？]+["'”’)）]*\s*|$)/gu;

/** A paragraph too long for one passage, cut at sentence ends into pieces that fit. */
function splitLong(text: string, count: Count): string[] {
  const out: string[] = [];
  let piece = "";
  for (const s of text.match(SENTENCE) ?? [text]) {
    const next = piece + s;
    if (piece && count(next) > PASSAGE_TOKENS) {
      out.push(piece.trim());
      piece = s;
    } else piece = next;
  }
  if (piece.trim()) out.push(piece.trim());
  return out;
}

/** The note's passages, in order, at most MAX_PASSAGES. */
export function passagesOf(note: ParsedNote, count: Count): Passage[] {
  const out: Passage[] = [];
  let heading: string | undefined;
  let words: string[] = [];
  // The passage's first words as a person reads them: a table's first row as its pairs (K6).
  let first = "";
  let line = 1;
  const flush = () => {
    if (!words.length) return;
    const text = [heading, ...words].filter(Boolean).join("\n");
    out.push({
      text,
      heading: heading ?? "",
      hash: hashOf(text),
      line,
      tokens: count(text),
      first,
      script: scriptOf(text),
    });
    words = [];
  };
  for (const p of parasOf(note)) {
    if (out.length >= MAX_PASSAGES) break;
    if (p.heading !== heading) {
      flush();
      heading = p.heading;
    }
    const pieces = count(p.text) > PASSAGE_TOKENS ? splitLong(p.text, count) : [p.text];
    for (const piece of pieces) {
      const together = [heading, ...words, piece].filter(Boolean).join("\n");
      if (words.length && count(together) > PASSAGE_TOKENS) flush();
      if (!words.length) {
        line = p.line;
        // A table cut into pieces: a later piece's preview is the row holding its start.
        const at = p.table ? p.text.indexOf(piece) : 0;
        first = !p.table ? piece : tableLineWords(p.text, at, at > 0 ? [[at, at]] : []).text;
      }
      words.push(piece);
    }
  }
  flush();
  return out.slice(0, MAX_PASSAGES);
}
