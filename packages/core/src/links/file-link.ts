// The one way Pompom writes the Markdown that embeds a file that is not a note
// (docs/note-files-plan.md, section 1, Copy link): attaching, dragging from Files or At hand, and
// a tile's Copy link all write it here. A leaf with no imports, so the web app uses it as it is.
//
// The link names as much of the file's path as makes it the one: the name alone when no other
// file in the vault has it, else the shortest end of its path that no namesake's path ends with,
// so it reaches this file from any note (the resolver matches a path in a link against the end of
// a file's path, ignoring case: links/resolve.ts).

/** Characters a wikilink's target cannot hold: they end it, or start a heading, block or label. */
const NOT_IN_WIKILINK = /[[\]|#^\n\r]/;

/** A path as the resolver matches a link's words against it: NFC, lower case, `.md` left off. */
const key = (p: string) => p.normalize("NFC").toLowerCase().replace(/\.md$/, "");

/**
 * The Markdown that embeds the file at `path`. `namesakes` are the other files and notes with the
 * same name (any case, a note's `.md` left off) that the reader may see; others do not matter and
 * may be included.
 *
 * A wikilink naming the end of a path reaches the one file whose path ends so; when two do, the
 * resolver prefers the one in the linking note's folder, then the shallower, so a link that is not
 * the only match could reach the namesake from some note (Claude review). When even the whole path
 * is the end of a namesake's path (`a/x.png` and `b/a/x.png`), it goes in a Markdown link, whose path
 * with a folder in it is read from the vault's top. A file at the vault's top has no such path: its
 * name, which reaches it from every note outside its namesakes' folders, is the best a link can do.
 */
export function fileEmbed(path: string, namesakes: readonly string[] = []): string {
  const parts = path.split("/");
  const name = key(parts[parts.length - 1] ?? "");
  const others = namesakes
    .filter((p) => p !== path)
    .map(key)
    .filter((p) => p === name || p.endsWith(`/${name}`));
  const taken = (tail: string) => others.some((p) => p === tail || p.endsWith(`/${tail}`));
  let from = parts.length - 1;
  while (from > 0 && taken(key(parts.slice(from).join("/")))) from--;
  const target = parts.slice(from).join("/");
  const alone = !taken(key(target));
  if (!NOT_IN_WIKILINK.test(target) && (alone || parts.length === 1)) return `![[${target}]]`;
  // A name a wikilink cannot hold, or a whole path that is still not the only match, goes in a
  // Markdown link, each part of its path escaped. A path with a folder in it is read from the
  // vault's top, so it is written whole.
  const written = (from === parts.length - 1 && alone ? parts.slice(from) : parts)
    .map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
    .join("/");
  return `![](${written})`;
}

/**
 * The Markdown that links to the note at `path` (a note's Copy link, 25 November 2026): the
 * same rule as a file's embed, without the `!` and the `.md`; a whole path a wikilink cannot carry
 * goes in a Markdown link named by the note's name.
 */
export function noteLink(path: string, namesakes: readonly string[] = []): string {
  const e = fileEmbed(path, namesakes);
  const target = e.startsWith("![[") ? e.slice(3, -2).replace(/\.md$/i, "") : undefined;
  // A wikilink without `.md` only where that reaches the same note: a name that still ends in `.md`
  // (`Report.md.md`) or starts or ends with a space (trimmed when the link is read) reaches another
  // (Codex review, 26 November 2026), so it goes in a Markdown link instead.
  const last = target?.split("/").pop() ?? "";
  if (target !== undefined && !/\.md$/i.test(last) && last === last.trim()) return `[[${target}]]`;
  const name = (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/\s+/g, " ").trim();
  const written = path
    .split("/")
    .map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
    .join("/");
  // From the vault's top when the embed needed the path; else the name alone, as the embed wrote it.
  const where = e.startsWith("![](") ? e.slice(4, -1) : written;
  // The name's own marks escaped, so it shows as it is and never as emphasis or code (Stream E's
  // review, 4 December 2026).
  return `[${name.replace(/[\\`*_[\]<>~]/g, "\\$&")}](${where})`;
}
