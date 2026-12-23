// Whether a note is private: in the Private folder, or carrying a tag the settings mark private.
// One check, used by everything that decides what may leave Pompom's own screens.
import { parseNote, privacyTags } from "../markdown/parse.ts";

export const PRIVATE_FOLDER = "Private";

/**
 * Whether a path is in the Private folder, ignoring case and Unicode form: on this Mac's disk
 * `private/Health.md` opens the same file as `Private/Health.md`, so both count as private. The one
 * folder test every classifier uses.
 */
export function inPrivateFolder(path: string): boolean {
  const key = path.normalize("NFC").toLowerCase();
  const folder = PRIVATE_FOLDER.toLowerCase();
  return key === folder || key.startsWith(`${folder}/`);
}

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
