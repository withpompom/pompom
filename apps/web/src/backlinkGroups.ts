// Backlinks as their cards show them: by the note they are in, each passage once, its codes gone.
import { withoutCodes } from "../../../packages/core/src/tasks/shown-words.ts";
import type { Links } from "./api.ts";

type Backlink = Links["backlinks"][number];
export type Passage = { text: string; raws: string[]; row?: Backlink["row"] };

/** A label that ends as a notice's bracket does, "[[Calendar|(@2026-12-18)]]": words, never a code. */
const labelled = (raw: string) => /\|.*\(@[^|]*$/.test(raw);

/** One card per linking note, holding each distinct passage that links here. */
export function groupByNote(backlinks: Backlink[]): [string, Passage[]][] {
  const groups = new Map<string, (Passage & { written: string })[]>();
  // Asked of the passage, not of one link in it.
  const asWritten = new Set(
    backlinks.filter((b) => labelled(b.raw)).map((b) => `${b.from}\0${b.text}`),
  );
  for (const b of backlinks) {
    const texts = groups.get(b.from) ?? [];
    const text = asWritten.has(`${b.from}\0${b.text}`) ? b.text : withoutCodes(b.text);
    // The same words in another table of the note are another passage; so are two rows of one that
    // differ only in a code, since a row shows its cells as they are written.
    const same = texts.find((t) =>
      b.row ? t.written === b.text && t.row?.in === b.row.in : t.text === text && !t.row,
    );
    // Alike only without their codes, they are shown once, with one's links: the other's are the same.
    if (same && same.written === b.text) same.raws.push(b.raw);
    else if (!same)
      texts.push({ text, written: b.text, raws: [b.raw], ...(b.row ? { row: b.row } : {}) });
    groups.set(b.from, texts);
  }
  return [...groups];
}
