// What `pompom forget` looks for in words: a title or a path as a whole, never inside another
// word or another path, and what stands in its place.

/** In a forgotten note's place, in messages and reasons. */
export const FORGOTTEN_NOTE = "a forgotten note";

/** Letters that join into a word; a Chinese character beside one ends it, as in links/mentions.ts. */
export const JOINS = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}\\p{M}_]";

/** The word as a pattern's own text. */
export const literal = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** These words standing as a whole: `art.md`, but not inside `Start.md` or `art.mdx`. */
export const wholeWord = (word: string) =>
  new RegExp(`(?<!${JOINS})${literal(word)}(?!${JOINS})`, "gu");

/** `find` taken out of `text`, and whether it was there. What already stands in its place is not it. */
export function withoutWord(text: string, find: RegExp): { text: string; found: boolean } {
  let found = false;
  // A file may be named "a forgotten note.md", or "note.md": the words before its ending are not ours.
  const either = new RegExp(
    `(${find.source})|${FORGOTTEN_NOTE}(?![A-Za-z0-9_]|[.][A-Za-z0-9_])`,
    find.flags,
  );
  const out = text.replace(either, (_, word?: string) => {
    if (word !== undefined) found = true;
    return FORGOTTEN_NOTE;
  });
  return { text: out, found };
}

/**
 * A path in a conversation with Ask, whose notes are kept by path: there `Work/art.md` and
 * `draft-art.md` are other notes, and a thread about one is not let go of with `art.md`.
 */
export const wholePath = (path: string) =>
  new RegExp(`(?<!${JOINS}|[/-])${literal(path)}(?!${JOINS}|[./-]${JOINS})`, "u");

/**
 * Whether a conversation's turns name this path: exactly, where a note's path is kept (a source,
 * where it was asked), or as a whole path in what was said.
 */
export function turnsName(turns: string, path: string): boolean {
  const said = wholePath(path);
  const names = (value: unknown, key?: string): boolean => {
    if (typeof value === "string") return value === path || (key !== "path" && said.test(value));
    if (Array.isArray(value)) return value.some((v) => names(v));
    if (value && typeof value === "object")
      return Object.entries(value).some(([k, v]) => k === path || names(v, k));
    return false;
  };
  try {
    return names(JSON.parse(turns));
  } catch {
    return said.test(turns);
  }
}
