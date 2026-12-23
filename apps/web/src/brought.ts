// Bring into my vault, carried across the two pages it joins (3 December 2026): the copy opens
// at once, its top line saying once where it came from, and Back finds the outside file's page
// saying where the copy is. Kept in this tab only, for as long as it is open: nothing is written.

/** The vault note each outside file became, by the editor's key for that file (openedKey). */
const copies = new Map<string, string>();
/** Where each note brought in came from, for its first opening only. */
const from = new Map<string, string>();

/**
 * A copy made: `key` is the outside file's, `path` the new note's, `where` the file's place, given
 * only when the copy opens now: one not opened at once never says it at some later opening.
 */
export function noteBrought(key: string, path: string, where: string | undefined) {
  copies.set(key, path);
  if (where !== undefined) from.set(path, where);
}

/** The note an outside file was brought in as, in this tab. */
export const copyOf = (key: string) => copies.get(key);

/** Where a note was brought in from, said once: the next opening says nothing. */
export function takeBroughtFrom(path: string): string | undefined {
  const where = from.get(path);
  from.delete(path);
  return where;
}
