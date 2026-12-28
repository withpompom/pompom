// Whether a note is private: in the Private folder, or carrying a tag the settings mark private.
// One check, used by everything that decides what may leave Pompom's own screens.
import { parseNote, privacyTags } from "../markdown/parse.ts";
import { clashKey } from "./paths.ts";

export const PRIVATE_FOLDER = "Private";

/**
 * Whether a path is in the Private folder, ignoring case and Unicode form: on this Mac's disk
 * `private/Health.md` opens the same file as `Private/Health.md`, so both count as private. So does
 * the name with characters that do not show, such as a zero-width joiner, anywhere in it: a Mac OS
 * Extended disk opens the same folder by it (21 December 2026). Any other name the disk takes for
 * another is refused before a file is reached (`nameAsOnDisk`). The one folder test every
 * classifier uses.
 */
export function inPrivateFolder(path: string): boolean {
  const end = path.indexOf("/");
  const top = end < 0 ? path : path.slice(0, end);
  return clashKey(top.replace(/\p{Default_Ignorable_Code_Point}/gu, "")) === FOLDER_KEY;
}
const FOLDER_KEY = clashKey(PRIVATE_FOLDER);

/**
 * Which folder test an index judged its notes by: raised with each change to `inPrivateFolder`, so
 * notes judged by an older one are judged again before anyone without the grant reads by it.
 */
export const FOLDER_RULE = "2";

/** Whether `path`, with these bytes, is private under these private tags (without `#`). */
export function isPrivateNote(
  path: string,
  bytes: Uint8Array | null,
  privateTags: string[],
): boolean {
  if (inPrivateFolder(path)) return true;
  if (!bytes || !/\.md$/i.test(path) || privateTags.length === 0) return false;
  // One Unicode form on both sides, as classify.ts compares (Codex).
  const key = (t: string) => t.normalize("NFC").toLowerCase().replace(/^#/, "");
  const tags = privateTags.map(key);
  return privacyTags(parseNote(path, Buffer.from(bytes).toString("utf8"))).some((t) =>
    tags.some((p) => key(t) === p || key(t).startsWith(`${p}/`)),
  );
}
