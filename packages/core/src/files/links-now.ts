// The files a note's words reach as the index reads them: its links, and the files its page draws
// by raw HTML or by a reference (hunt P). Shared by a move's privacy judgement (folder.ts) and a
// pin's side (pins.ts), so the two never disagree with the index about what a note shows
// (Codex's merge review of a-folder-fast, finding 4, 6 December 2026).
import { randomBytes } from "node:crypto";
import type { LinkResolver } from "../links/resolve.ts";
import { type LinkRef, parseNote } from "../markdown/parse.ts";
import { drawnFiles } from "../render/render.ts";
import { offsetMap, targetSpan } from "./move.ts";

/**
 * What `note`'s words `text` reach, with the note at `at` (its place after a move). A move rewrites
 * a moving note's own Markdown and wiki links that reached something so each reaches what it
 * reached before (move.ts), but never its raw HTML or a reference, nor a link broken before: those
 * resolve from the new folder.
 *
 * `every`: the Markdown links are read from `at` as well, as written. Asked for a public note by the
 * question a move asks, where a file too many only asks once more and one missed is shown: undoing a
 * move puts a link back as it was written, and a name with a `#` is read one way by the page and
 * another here (Codex, 26 December 2026). Never for a private note, which would then seem to hold a
 * file private that it no longer shows, nor for a pin.
 *
 * `taken`: whether a file left where it is shares its name with one moved in the same change.
 * `resolver` does not know the new places, and the moved file may take over an address written as a
 * name, so such a file is not counted as drawn: the move asks (Codex, 26 December 2026).
 */
export function filesReached(
  resolver: LinkResolver,
  note: string,
  text: string,
  at: string = note,
  every = false,
  taken?: (file: string) => boolean,
): Set<string> {
  const to = new Set<string>();
  const parsed = parseNote(note, text);
  const kept: LinkRef[] = [];
  for (const l of parsed.links) {
    let r = resolver.resolve(l, note);
    if (r.to && l.source === "markdown") kept.push(l);
    if (!r.to && at !== note) r = resolver.resolve(l, at);
    if (r.to) to.add(r.to);
  }
  // Every file the page draws, as the index keeps them (store.ts, hunt P), so the two never disagree
  // (Codex). Raw HTML that names what a Markdown link names is asked again: from `at` it may reach
  // another file. The Markdown link itself is not, but with `every`: the move keeps it on its own file, and read from
  // `at` it could seem to hold a file there private that the note no longer shows.
  if (parsed.drawsMore)
    for (const d of drawnFiles(note, at === note || every ? text : without(text, kept))) {
      const r = resolver.resolveTarget(d.target, at, true);
      if (r.to && !taken?.(r.to)) to.add(r.to);
    }
  return to;
}

/**
 * The text with these Markdown links' addresses put out of the way, so only what else names a file
 * is drawn. A link whose place cannot be told stays: the move is refused if it had to rewrite it.
 */
function without(text: string, links: LinkRef[]): string {
  const offsets = offsetMap(text);
  if (!offsets) return text;
  let out = offsets.parsed;
  // Unguessable, so it names no file of the vault.
  const nowhere = `pompom-kept-${randomBytes(8).toString("hex")}`;
  const spans = links.flatMap((l) => targetSpan(offsets.parsed, l) ?? []);
  for (const s of spans.sort((a, b) => b.start - a.start))
    out = out.slice(0, s.start) + nowhere + out.slice(s.end);
  return out;
}
