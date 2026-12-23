// Why two notes are connected: the sentence in each that links to the other, with the headings it
// sits under, as backlinks show it.
import { propertyWords } from "../markdown/remark-obsidian.ts";
import type { SearchIndex } from "../search/store.ts";

export interface LinkPassage {
  /** The note the link is written in, and the note it reaches. */
  from: string;
  to: string;
  /** The paragraph holding the link, or what an embed or a property link says. */
  text: string;
  /** The headings it sits under, outermost first. */
  headings: string[];
  line: number;
  kind: "text" | "embed" | "property";
}

/** What a passage says when the link is an embed: there is no sentence of its own. */
export function embedWords(raw: string): string {
  const anchor = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1).replace(/\|.*$/, "") : "";
  if (!anchor) return "Embeds the whole note";
  if (anchor.startsWith("^")) return "Embeds a paragraph from it";
  return `Embeds the section "${anchor.split("#").pop()}"`;
}

/** The paragraph a line falls in, and its headings without the note's title. */
export function passageAt(
  index: SearchIndex,
  note: number,
  line: number,
): { text: string; headings: string[] } {
  const r = index.db
    .prepare(
      "select text, heading_path from paras where note = ? and line <= ? order by line desc limit 1",
    )
    .get(note, line) as { text: string; heading_path: string } | undefined;
  if (!r) return { text: "", headings: [] };
  let headings: string[] = [];
  try {
    headings = (JSON.parse(r.heading_path) as string[]).slice(1);
  } catch {
    // A row that does not read has no headings to show.
  }
  return { text: r.text, headings };
}

export function passageOf(
  index: SearchIndex,
  l: {
    src: number;
    from: string;
    to: string;
    raw: string;
    line: number;
    source: string;
    embed: number;
  },
): LinkPassage {
  if (l.source === "property")
    return {
      from: l.from,
      to: l.to,
      text: `In its properties: ${propertyWords(l.raw)}`,
      headings: [],
      line: l.line,
      kind: "property",
    };
  if (l.embed === 1)
    return {
      from: l.from,
      to: l.to,
      text: embedWords(l.raw),
      headings: [],
      line: l.line,
      kind: "embed",
    };
  return { from: l.from, to: l.to, ...passageAt(index, l.src, l.line), line: l.line, kind: "text" };
}

/** Every link between two notes, both ways, as the index resolved them, for Pompom's own screens. */
export function linksBetween(index: SearchIndex, a: string, b: string): LinkPassage[] {
  const rows = index.db
    .prepare(
      `select l.src src, n.path "from", l.dest "to", l.raw raw, l.line line, l.source source, l.embed embed
       from links l join notes n on n.id = l.src
       where l.status = 'ok' and ((n.path = ? and l.dest = ?) or (n.path = ? and l.dest = ?))
       order by n.path = ? desc, l.line, l.rowid`,
    )
    .all(a, b, b, a, a) as {
    src: number;
    from: string;
    to: string;
    raw: string;
    line: number;
    source: string;
    embed: number;
  }[];
  return rows.map((r) => passageOf(index, r));
}
