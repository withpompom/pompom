// Unlinked mentions as passages a person can read and act on (23 November 2026: a mention in a
// table showed the whole table flattened with its pipes, and no mention offered Link). A mention in
// a table's row is that row, as label and value pairs, the way Backlinks shows a row; a mention in
// its header is the table's column names. A passage Link can act on says where: the offset of its
// first linkable mention in the note's text, its line, and the note's hash, and `link mention`
// links only a place `linkSites` finds again at that offset in that very text.

import { type TableRecord, tableRecords } from "../tables/records.ts";
import { withoutCodes } from "../tasks/shown-words.ts";
import { sha256 } from "../write/records.ts";
import { type LinkSite, linkSites, linkText } from "./link-mention.ts";
import { mentions } from "./mentions.ts";

export interface MentionPassage {
  from: string;
  /** The passage's words: a paragraph's, or a row's pairs ("Name Dentist · When Tue"). */
  text: string;
  /** Where Link acts: the mention's offset in the note's text, its line, the note's hash. */
  at?: number;
  line?: number;
  hash?: string;
  /** Written in a table's row: where (its heading, or the note's title) and the row's cells. */
  row?: { in: string; cells: { header: string; value: string }[] };
}

/** A row's pairs as one line of words, as Backlinks reads a row. */
const pairWords = (cells: { header: string; value: string }[]) =>
  cells.map((c) => `${c.header} ${c.value}`).join(" · ");

/**
 * The mentions of any of `names` in one note's paragraphs (`paras`: all of them, in order). `note`
 * is the note's text, given only when it is the very text the index read (its hash matches), so a
 * row found in it is the row the paragraphs came from; without it each paragraph is shown as its
 * words, a table's with its cells parted by "·", never pipes. `target`, the words a link to the
 * mentioned note is written with from this note, is given only where Link may be offered.
 */
export function mentionPassages(
  from: string,
  title: string,
  paras: readonly { text: string; line: number }[],
  names: readonly string[],
  note: { text: string; hash: string } | undefined,
  target?: string,
): MentionPassage[] {
  // A day named only in a repeat's code or a notice's bracket is no mention.
  const named = (s: string) => {
    const words = withoutCodes(s);
    return names.some((n) => mentions(words, n));
  };
  if (!paras.some((p) => named(p.text))) return [];
  const plain = note?.text.normalize("NFC").replace(/\r\n?/g, "\n");
  let tables: TableRecord[] | undefined;
  const tableAt = (line: number) => {
    if (plain === undefined) return undefined;
    tables ??= plain.includes("|") ? tableRecords(plain) : [];
    return tables.find((t) => t.firstLine === line);
  };
  let sites: LinkSite[] | undefined;
  /** The first place Link can change in the block starting on line `block`, on lines `from` to
   *  before `to`: never in another block, a heading or a list item after it (Codex review r3). */
  const siteIn = (block: number, fromLine: number, toLine: number) => {
    if (!note || target === undefined) return undefined;
    sites ??= linkSites(note.text, names);
    return sites.find(
      (s) =>
        s.block === block &&
        s.line >= fromLine &&
        s.line < toLine &&
        linkText(target, s.words, s.inTable) !== undefined,
    );
  };
  const act = (s: LinkSite | undefined) =>
    s && note ? { at: s.at, line: s.line, hash: note.hash } : {};
  const out: MentionPassage[] = [];
  paras.forEach((p, i) => {
    if (!named(p.text)) return;
    const next = paras[i + 1]?.line ?? Number.POSITIVE_INFINITY;
    const table = p.text.includes(" | ") ? tableAt(p.line) : undefined;
    if (table) {
      let found = false;
      for (const r of table.rows) {
        const cells = r.cells
          .filter((c) => c.value.trim() !== "")
          .map((c) => ({ header: c.header, value: c.value.trim() }));
        if (!cells.some((c) => named(c.value))) continue;
        found = true;
        out.push({
          from,
          text: pairWords(cells),
          ...act(siteIn(p.line, r.line, r.line + 1)),
          row: { in: table.heading ?? title, cells },
        });
      }
      // Named only in a column's name: the columns, as words, without Link: a link in a header
      // would be a column's name, not a mention (Claude review).
      if (!found) out.push({ from, text: table.columns.join(" · ") });
      return;
    }
    // A table read only from its words: each row on its line, its cells parted as Pompom parts them.
    const text = p.text.includes(" | ")
      ? p.text
          .split("\n")
          .map((l) => l.split(" | ").join(" · "))
          .join("\n")
      : p.text;
    // Only within this paragraph: the next one starts at its own line (Codex review).
    out.push({ from, text, ...act(siteIn(p.line, p.line, next)) });
  });
  return out;
}

/** The note's text, when it is the very text the index read (`hash`), for `mentionPassages`. */
export function indexedText(
  read: (path: string) => string | undefined,
  path: string,
  hash: string | null | undefined,
): { text: string; hash: string } | undefined {
  if (!hash) return undefined;
  const text = read(path);
  if (text === undefined || sha256(Buffer.from(text, "utf8")) !== hash) return undefined;
  return { text, hash };
}
