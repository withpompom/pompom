// The section's new name ("From your daily notes", 8 November 2026; "Echoes from your daily
// notes", 20 November): the notes that have Pompom's own section under an earlier one are renamed, as one change that can be undone. Only what Pompom wrote changes: the
// property that records the section is Pompom's, and the heading it put there. A note a tab holds
// unsaved typing in waits for the next start, as night filing waits; so does a change that meets a
// note changing twice: nothing is lost, the heading only keeps its old name a little longer.

import { sha256 } from "../write/records.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { type VaultWriter, WriteConflict } from "../write/writer.ts";
import { SECTION, withSectionRenamed } from "./section.ts";

export function renameOldSections(
  paths: string[],
  writer: Pick<VaultWriter, "read" | "change" | "opens">,
  author: string,
  typingIn?: (paths: string[]) => string[],
  /** Told each note left as it was because the change would have made it public: the rest go on. */
  left?: (path: string) => void,
): number {
  const typing = new Set(typingIn?.(paths) ?? []);
  const skipped = new Set<string>();
  const attempt = () => {
    skipped.clear();
    const ops = paths.flatMap((path) => {
      if (typing.has(path)) return [];
      const bytes = writer.read(path);
      if (!bytes) return [];
      const before = bytes.toString("utf8");
      const text = withSectionRenamed(path, before);
      // Nor one not saved as UTF-8, whose letters it would damage: it keeps the old heading.
      if (text !== undefined && !savedAsUtf8(bytes)) return [];
      // The writer would refuse the whole change for this one note (`VaultWriter`'s net).
      if (text !== undefined && writer.opens(path, before, text)) {
        skipped.add(path);
        return [];
      }
      return text === undefined
        ? []
        : [{ op: "write" as const, path, content: text, expected: sha256(bytes) }];
    });
    if (ops.length === 0) return 0;
    writer.change({
      kind: "filing rename",
      author,
      reason: `Renamed Pompom's section to "${SECTION}" in ${ops.length} note${ops.length === 1 ? "" : "s"}`,
      ops,
    });
    return ops.length;
  };
  try {
    return attempt();
  } catch (error) {
    if (!(error instanceof WriteConflict)) throw error;
    // A note changed between the look and the write: looked at again, once.
    return attempt();
  } finally {
    for (const path of skipped) left?.(path);
  }
}
