// The files a note's words reach as the index reads them: its links, and the files its page draws
// by raw HTML or by a reference (hunt P). Shared by a move's privacy judgement (folder.ts) and a
// pin's side (pins.ts), so the two never disagree with the index about what a note shows
// (Codex's merge review of a-folder-fast, finding 4, 6 December 2026).
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { drawnFiles } from "../render/render.ts";
import { decodeUrlPath } from "../vault/paths.ts";

/**
 * What `note`'s words `text` reach, with the note at `at` (its place after a move). A move rewrites
 * a moving note's own Markdown and wiki links that reached something so each reaches what it
 * reached before (move.ts), but never its raw HTML or a reference, nor a link broken before: those
 * resolve from the new folder.
 */
export function filesReached(
  resolver: LinkResolver,
  note: string,
  text: string,
  at: string = note,
): Set<string> {
  const to = new Set<string>();
  const parsed = parseNote(note, text);
  for (const l of parsed.links) {
    let r = resolver.resolve(l, note);
    if (!r.to && at !== note) r = resolver.resolve(l, at);
    if (r.to) to.add(r.to);
  }
  // As the index keeps them: a drawn file is a row only when no Markdown link of the same kind
  // already names it by that key (store.ts, hunt P), so the two never disagree (Codex).
  if (parsed.drawsMore) {
    const key = (target: string, embed: boolean) =>
      `${embed ? 1 : 0} ${LinkResolver.keyOf(decodeUrlPath(target))}`;
    const rows = new Set(
      parsed.links.filter((l) => l.source === "markdown").map((l) => key(l.target, l.embed)),
    );
    for (const d of drawnFiles(note, text)) {
      if (rows.has(key(d.target, d.embed))) continue;
      rows.add(key(d.target, d.embed));
      const r = resolver.resolveTarget(d.target, at, true);
      if (r.to) to.add(r.to);
    }
  }
  return to;
}
