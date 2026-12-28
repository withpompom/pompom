import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { PlainError } from "./registry.ts";

/**
 * Refuse to change a note whose bytes, as they are on disk now, are not UTF-8 (GBK, Latin-1,
 * UTF-16): each letter read as a replacement mark would be written over the one the user has.
 */
export function refuseNotUtf8(bytes: Buffer | null): void {
  if (bytes && !savedAsUtf8(bytes))
    throw new PlainError(
      "refused",
      "Nothing was changed, the note is as it was: its text is not saved as UTF-8, so writing to it here would damage its letters. Save it as UTF-8 in the app that made it, then try again.",
    );
}
