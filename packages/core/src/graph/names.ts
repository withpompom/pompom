// Names for topics, worked out locally from the notes (no network, no model): the tag most of a
// topic's notes share, else its most linked note's title, else its two most telling words.
import { chineseWords, HAS_CJK } from "../search/text.ts";
import type { GNode, NameSource } from "./types.ts";

const STOP = new Set(
  "a an and are as at be but by for from has have how i in is it its my of on or our so that the their then there this to was we what when where which who why will with you your about into not new notes note untitled".split(
    " ",
  ),
);

/** The words of some text that can name a topic: lower case, Chinese cut into words. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []) {
    if (HAS_CJK.test(piece)) {
      for (const run of piece.match(/[㐀-鿿豈-﫿]+|[^㐀-鿿豈-﫿]+/g) ?? []) {
        if (HAS_CJK.test(run)) {
          for (const w of chineseWords(run)) if ([...w].length >= 2) out.push(w);
        } else if (run.length >= 3 && !STOP.has(run) && !/^\d+$/.test(run)) out.push(run);
      }
    } else if (piece.length >= 3 && !STOP.has(piece) && !/^[\d-]+$/.test(piece)) out.push(piece);
  }
  return out;
}

const titleCase = (w: string) => (/^[a-z]/.test(w) ? w[0]?.toUpperCase() + w.slice(1) : w);

export interface Named {
  name: string;
  source: NameSource;
}

/** Works out names; the vault's word counts are made once, and only if a topic needs them. */
export class Namer {
  readonly #all: GNode[];
  #df: Map<string, number> | undefined;

  constructor(all: GNode[]) {
    this.#all = all;
  }

  #docTerms(n: GNode): Set<string> {
    return new Set(terms(`${n.title} ${n.heads.join(" ")}`));
  }

  #frequencies(): Map<string, number> {
    if (!this.#df) {
      const df = new Map<string, number>();
      for (const n of this.#all) for (const t of this.#docTerms(n)) df.set(t, (df.get(t) ?? 0) + 1);
      this.#df = df;
    }
    return this.#df;
  }

  name(members: GNode[]): Named {
    const n = members.length;
    // 1. The tag most of the notes share.
    const tagCount = new Map<string, { count: number; shown: string }>();
    for (const m of members) {
      const seen = new Set<string>();
      for (const raw of m.tags) {
        const tag = raw.replace(/^#/, "");
        const key = tag.toLowerCase();
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        const have = tagCount.get(key);
        if (have) have.count++;
        else tagCount.set(key, { count: 1, shown: tag });
      }
    }
    let bestTag: { key: string; count: number; shown: string } | undefined;
    for (const [key, v] of [...tagCount].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
      if (!bestTag || v.count > bestTag.count) bestTag = { key, ...v };
    if (bestTag && bestTag.count * 2 > n) return { name: bestTag.shown, source: "tag" };
    // 2. The title of the most linked note.
    let top: GNode | undefined;
    for (const m of members)
      if (
        !top ||
        m.backlinks > top.backlinks ||
        (m.backlinks === top.backlinks && m.path < top.path)
      )
        top = m;
    if (top && top.backlinks >= 1 && top.title.trim() !== "")
      return { name: top.title.trim(), source: "note" };
    // 3. The two words that its titles and headings use more than the rest of the vault does.
    const df = this.#frequencies();
    const inTopic = new Map<string, number>();
    for (const m of members)
      for (const t of this.#docTerms(m)) inTopic.set(t, (inTopic.get(t) ?? 0) + 1);
    const total = this.#all.length;
    const need = n >= 4 ? 2 : 1;
    const scored: [string, number][] = [];
    for (const [t, tdf] of inTopic) {
      if (tdf < need) continue;
      const rest = (df.get(t) ?? tdf) - tdf;
      const score = (tdf / n / ((rest + 0.5) / (total - n + 0.5))) * Math.log(1 + tdf);
      scored.push([t, score]);
    }
    scored.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const words = scored.slice(0, 2).map(([t]) => titleCase(t));
    if (words.length > 0) return { name: words.join(", "), source: "words" };
    // Nothing telling: the folder most of them are in.
    const folders = new Map<string, number>();
    for (const m of members) folders.set(m.folder, (folders.get(m.folder) ?? 0) + 1);
    const folder = [...folders].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
    return { name: folder ? (folder.split("/").pop() ?? folder) : "Notes", source: "folder" };
  }
}
