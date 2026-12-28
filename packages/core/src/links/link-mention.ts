// Link an unlinked mention where it is written (23 November 2026: "no Link on a mention, as
// Obsidian offers"). Where a mention may be linked is read from the note's own parse, never from a
// line's characters: only plain words qualify, outside code, maths, HTML, properties, links, tags,
// footnotes and a table's header (Claude and Codex review, 24 November 2026). Listing and writing
// use this one reader on the file's very text, so the writer links only a place the list offered.

import type { Nodes, Root } from "mdast";
import { parseTree } from "../markdown/parse.ts";
import { inCode } from "../tasks/shown-words.ts";

const CJK = /[㐀-鿿豈-﫿]/;
const WORD = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}_]";

/** A place a mention may be linked: its offsets in the note's text, as written there. */
export interface LinkSite {
  /** UTF-16 offsets in the note's text, from `at` to `end`. */
  at: number;
  end: number;
  /** Its one-based line, as the parse counts lines. */
  line: number;
  /** The words written there. */
  words: string;
  /** In a table's body row, where a link's bar must be escaped. */
  inTable: boolean;
  /** The line its block starts on, as the index's paragraphs count them: a list item, or a block
   *  of the note or of a quote. A passage acts only on a site of its own block (Codex review r3). */
  block: number;
}

/** Nodes whose words are never linked: they are code, addresses, links, marks or properties. */
const CLOSED = new Set([
  "code",
  "inlineCode",
  "html",
  "yaml",
  "toml",
  "math",
  "inlineMath",
  "wikiLink",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "definition",
  "footnoteReference",
  "footnoteDefinition",
  "tag",
]);

/** Where each of `names` is written as a mention in one run of plain words. */
function matchesIn(value: string, names: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  for (const name of names) {
    const n = name.trim();
    if (!n) continue;
    if (CJK.test(n)) {
      for (let i = value.indexOf(n); i >= 0; i = value.indexOf(n, i + n.length))
        out.push([i, i + n.length]);
      continue;
    }
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const m of value.matchAll(new RegExp(`(?<!${WORD})${escaped}(?!${WORD})`, "giu")))
      out.push([m.index, m.index + m[0].length]);
  }
  // The earliest first; at one place the longest name, so "New York City" wins over "New York".
  out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const kept: [number, number][] = [];
  for (const m of out) if (!kept.length || m[0] >= (kept.at(-1)?.[1] ?? 0)) kept.push(m);
  return kept;
}

const countLines = (s: string) => s.match(/\r\n|\r|\n/g)?.length ?? 0;

/**
 * Whether the words `from` to `to` in `value` are part of an address the parse left as plain text:
 * `ftp://example.com/Dentist`, `www.Dentist.com`, `dentist@example.com`, `Dentist.com` (Codex
 * review r3: linking there would break the address).
 */
function inAddress(value: string, from: number, to: number): boolean {
  // An address ends at a space, or at Chinese or Japanese writing and its punctuation.
  const edge = (c: string | undefined) =>
    c === undefined || /[\s\u3000-\u303f\uff00-\uffef]/.test(c) || CJK.test(c);
  let s = from;
  while (s > 0 && !edge(value[s - 1])) s--;
  let e = to;
  while (e < value.length && !edge(value[e])) e++;
  const before = value.slice(s, from);
  const after = value.slice(to, e);
  return /[:/@]|\w\.$/.test(before) || /^www\./i.test(before) || /^(@|\.\w)/.test(after);
}

/**
 * Every place in `text` (a note's text exactly as stored) where one of `names` is written as plain
 * words that a link may replace, in order.
 */
export function linkSites(whole: string, names: readonly string[]): LinkSite[] {
  if (!names.some((n) => n.trim())) return [];
  // The parse leaves out a byte order mark, so its offsets count from after it.
  const bom = whole.charCodeAt(0) === 0xfeff ? 1 : 0;
  const text = whole.slice(bom);
  const root: Root = parseTree(text);
  const out: LinkSite[] = [];
  const walk = (node: Nodes, inTable: boolean, block: number) => {
    if (CLOSED.has(node.type)) return;
    // A heading is never one of the index's paragraphs, so no passage stands for it (Codex r3).
    if (node.type === "heading") return;
    if (node.type === "text") {
      const a = node.position?.start.offset;
      if (a === undefined) return;
      for (const [from, to] of matchesIn(node.value, names)) {
        // Only words written as they read, up to the mention's end: a quote's or a list's marks on
        // a later line, or an escape or an entity, make the offsets of the words and of the text
        // differ from there on, and only what comes before stays linkable (Codex review r3).
        if (text.slice(a, a + to) !== node.value.slice(0, to)) break;
        const at = a + from;
        const end = a + to;
        // Never against a mark that would join it into one: `!` (an embed), `#` (a tag), `^` (a
        // block id), `\` (an escape), or a bracket on either side (`[Dentist]` would become a
        // broken link).
        if (/[!#^\\[]/.test(text[at - 1] ?? "") || text[end] === "]") continue;
        if (inAddress(node.value, from, to)) continue;
        // Never a repeat's date or a notice's bracket: a link there would break them.
        const start = text.lastIndexOf("\n", at - 1) + 1;
        const stop = text.indexOf("\n", at);
        if (
          inCode(
            text.slice(start, stop < 0 ? undefined : stop).replace(/\r$/, ""),
            at - start,
            end - start,
          )
        )
          continue;
        const line = (node.position?.start.line ?? 1) + countLines(text.slice(a, at));
        out.push({
          at: at + bom,
          end: end + bom,
          line,
          words: text.slice(at, end),
          inTable,
          block,
        });
      }
      return;
    }
    if (node.type === "table") {
      // The header row names columns: a link there would change a column's name (Claude review).
      for (const row of node.children.slice(1)) walk(row, true, block);
      return;
    }
    if (!("children" in node)) return;
    // The blocks the index makes paragraphs of: each list item, and each block of the note or of a
    // quote (markdown/parse.ts, collectParagraphs).
    const opens = node.type === "root" || node.type === "blockquote";
    for (const child of node.children as Nodes[]) {
      const own =
        child.type === "listItem" || (opens && child.type !== "list" && child.type !== "blockquote")
          ? (child.position?.start.line ?? block)
          : block;
      walk(child, inTable, own);
    }
  };
  walk(root, false, 0);
  return out;
}

/**
 * The link written in place of `words`, linking to `target` (the link's own words for the note):
 * `[[Dentist]]`, or `[[Health/Dentist|dentist]]` keeping the words as written, its bar escaped in
 * a table's row. Undefined where no wikilink could say it safely: a name holding a bracket, a bar,
 * `#` or `^` would be read as another target, a heading or a block (Codex review: `C#`).
 */
export function linkText(target: string, words: string, inTable: boolean): string | undefined {
  if (/[[\]|#^\n\r]/.test(target) || /[[\]|\n\r]/.test(words)) return undefined;
  if (words === target) return `[[${words}]]`;
  return `[[${target}${inTable ? "\\|" : "|"}${words}]]`;
}
