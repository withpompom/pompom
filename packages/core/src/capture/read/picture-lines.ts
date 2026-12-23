// Where a search's words sit in a picture (docs/capture-step5-plan.md, part B item 3): the boxes of
// the lines Pompom Read found that hold any of the words, for the outline drawn over the picture
// when a search hit opens it. Read from the text store by the hash the index holds for the
// picture, and only while the file on disk is still the one the index read.

import type { SearchIndex } from "../../search/store.ts";
import type { Vault } from "../../vault/vault.ts";
import type { Box } from "./reader.ts";

/** The most words looked for, as a search's highlighted words are capped. */
export const MOST_OUTLINE_WORDS = 20;

/** As search folds a word: lower case, and Latin letters without their accents. */
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase();

/**
 * The boxes (fractions of the picture, origin top left) of the picture's lines that hold any of
 * `words`; none when the picture is not in the index, has changed on disk since it was read, or
 * has no lines stored.
 */
export function pictureOutline(
  index: SearchIndex,
  vault: Vault,
  path: string,
  words: string[],
): Box[] {
  const wanted = [...new Set(words.map((w) => fold(w.trim())).filter(Boolean))].slice(
    0,
    MOST_OUTLINE_WORDS,
  );
  if (wanted.length === 0) return [];
  const row = index.db
    .prepare(
      "select size, mtime, hash from files where path = ? and kind = 'file' and ftype = 'picture'",
    )
    .get(path) as { size: number; mtime: number; hash: string | null } | undefined;
  if (!row?.hash) return [];
  const now = vault.stat(path);
  if (!now || now.size !== row.size || now.mtimeMs !== row.mtime) return [];
  const lines = index.pdfText()?.pictureLines(row.hash) ?? [];
  const good = lines.filter(([, x, y, w, h]) =>
    [x, y, w, h].every((n) => typeof n === "number" && Number.isFinite(n)),
  );
  const texts = good.map(([text]) => fold(String(text)).replace(/\s+/g, ""));
  const hit = new Set<number>();
  for (const word of wanted) {
    const w = word.replace(/\s+/g, "");
    if (!w) continue;
    texts.forEach((t, i) => {
      if (t.includes(w)) hit.add(i);
      // A run that goes on to the next line read (a phrase, a Chinese run): this line ends with its
      // start and the next begins with the rest (Claude review).
      const next = texts[i + 1];
      if (next === undefined) return;
      for (let k = 1; k < w.length; k++)
        if (t.endsWith(w.slice(0, k)) && next.startsWith(w.slice(k))) {
          hit.add(i);
          hit.add(i + 1);
          break;
        }
    });
  }
  return good.filter((_, i) => hit.has(i)).map(([, x, y, w, h]) => [x, y, w, h] as Box);
}
