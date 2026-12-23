import type { ParsedNote } from "../markdown/parse.ts";

const CJK = /[㐀-鿿豈-﫿]/;

/**
 * Does `text` mention `name`? Chinese names match anywhere, because Chinese has no spaces between
 * words; other names match as whole words, ignoring case, so "art" is not found in "cartography".
 */
export function mentions(text: string, name: string): boolean {
  const n = name.trim();
  if (!n) return false;
  if (CJK.test(n)) return text.includes(n);
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Only letters of alphabetic scripts join a word; a Chinese character next to it is a boundary.
  const word = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}_]";
  return new RegExp(`(?<!${word})${escaped}(?!${word})`, "iu").test(text);
}

export interface Mention {
  from: string;
  paragraph: number;
  text: string;
}

/**
 * Paragraphs in other notes that name `note` by its title or an alias without linking to it. Notes
 * that already link to it are left out. This scan is the check; the index supplies the candidates.
 */
export function unlinkedMentions(
  note: ParsedNote,
  candidates: ParsedNote[],
  linkedFrom: Set<string>,
): Mention[] {
  const names = [note.title, ...note.aliases];
  const out: Mention[] = [];
  for (const other of candidates) {
    if (other.path === note.path || linkedFrom.has(other.path)) continue;
    for (const p of other.paragraphs) {
      if (names.some((n) => mentions(p.text, n)))
        out.push({ from: other.path, paragraph: p.pos, text: p.text });
    }
  }
  return out;
}
