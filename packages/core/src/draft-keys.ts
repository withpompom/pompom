/**
 * The names the web app keeps unsaved words under in the browser's storage, and the one pattern
 * that reads them all. The editor writes them (apps/web/src/live/drafts.ts) and the old address's
 * moved page offers them back (packages/server/src/https-front.ts); both take them from here, so a
 * new name can never be missed by the way back again (7 December 2026: the moved page read only
 * the older names and skipped every copy the editor had written since 14 November).
 */

/** The single copy kept before 14 November 2026: read, never written. */
export const DRAFT_OLD = "pompom.draft:";
/** Each editor's own copy of the words being typed. */
export const DRAFT_TYPING = "pompom.draft~";
/** The words offered back when a note opens, kept until settled. */
export const DRAFT_OFFERED = "pompom.draft-offered:";

/** An editor's own copy of the note at `path`. `owner` never holds a colon. */
export const typingKey = (owner: string, path: string) => `${DRAFT_TYPING}${owner}:${path}`;
export const offeredKey = (path: string) => `${DRAFT_OFFERED}${path}`;

/**
 * Every draft name, as a regular expression's source (the moved page builds it in its own script):
 * group 1 is the editor's name for a typing copy, group 2 the note's path, whatever it holds (a
 * line break included, which a Mac or Linux file name may have; Codex).
 */
export const DRAFT_KEY_SOURCE = String.raw`^pompom\.draft(?:~([^:]+)|-offered)?:([\s\S]*)$`;
const DRAFT_KEY = new RegExp(DRAFT_KEY_SOURCE);

/** What a storage name says about the draft kept under it, or undefined for any other name. */
export function readDraftKey(
  key: string,
): { kind: "old" | "typing" | "offered"; path: string; owner?: string } | undefined {
  const m = DRAFT_KEY.exec(key);
  if (!m) return undefined;
  const path = m[2] ?? "";
  if (m[1] !== undefined) return { kind: "typing", path, owner: m[1] };
  return { kind: key.startsWith(DRAFT_OFFERED) ? "offered" : "old", path };
}
