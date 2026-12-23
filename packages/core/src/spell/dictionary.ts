// Spelling (docs/spelling-plan.md, section 7, "Writing the dictionary"): your dictionary is a plain
// file, `Private/dictionary.txt`, one word to a line, kept sorted so changes from two computers merge
// cleanly. It is private, so a private name added there stays private. Each change reads the file's
// bytes and hash, applies one word, and writes with that hash; if the file changed in between, it
// reads again and applies its one change to what is there now.

import { PlainError } from "../commands/registry.ts";
import type { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { type VaultWriter, WriteConflict } from "../write/writer.ts";

export const DICTIONARY_PATH = "Private/dictionary.txt";

/** The words of the file's text: one to a line, blank lines and spaces around ignored. */
export function wordsOfDictionary(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Your dictionary's words as written, or none when there is no file. */
export function readDictionary(vault: Vault): string[] {
  try {
    return wordsOfDictionary(vault.read(DICTIONARY_PATH));
  } catch {
    return [];
  }
}

/** A word fit for the file: one line, no control characters, at most 64 characters. */
export function checkedWord(word: string): string {
  const w = word.trim();
  if (!w || [...w].length > 64 || /[\p{Cc}\p{Cf}\s]/u.test(w))
    throw new PlainError("usage", "A dictionary word is one word of at most 64 characters.");
  return w;
}

/** Add or remove one word, safely, trying again on a change made in between. */
export function changeDictionary(
  writer: VaultWriter,
  op: "add" | "remove",
  word: string,
): { changed: boolean; words: number } {
  const w = checkedWord(word);
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = writer.read(DICTIONARY_PATH);
    const before = bytes ? wordsOfDictionary(bytes.toString("utf8")) : [];
    const has = before.some((x) => x.toLowerCase() === w.toLowerCase());
    if ((op === "add" && has) || (op === "remove" && !has))
      return { changed: false, words: before.length };
    const after =
      op === "add"
        ? [...before, w].sort(
            (a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || (a < b ? -1 : 1),
          )
        : before.filter((x) => x.toLowerCase() !== w.toLowerCase());
    try {
      writer.write({
        path: DICTIONARY_PATH,
        content: after.length ? `${after.join("\n")}\n` : "",
        expected: bytes ? sha256(bytes) : null,
        author: "Pompom",
        reason:
          op === "add" ? `Added "${w}" to your dictionary` : `Removed "${w}" from your dictionary`,
      });
      return { changed: true, words: after.length };
    } catch (e) {
      if (!(e instanceof WriteConflict)) throw e;
    }
  }
  throw new PlainError("conflict", "Your dictionary kept changing. Try again.");
}
