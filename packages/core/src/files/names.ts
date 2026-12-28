import { CommandError } from "../commands/registry.ts";
import { notPortable, openedAsKey } from "../vault/paths.ts";

/**
 * Characters a note or file name cannot have: a path separator, and the characters links use,
 * which Obsidian refuses too, so a name always works inside `[[ ]]`.
 */
const BAD = /[/\\:*?"<>|#^[\]]/;

/**
 * A note's name, without its folder or ending, that AI tools read as their instructions
 * (docs/decisions.md, 29 November 2026): never given to words from outside. Compared as
 * any disk might open it: `AGENTſ`, or `AGENTS` with a character that does not show, opens the
 * same file on some.
 */
export const isInstructionName = (name: string): boolean =>
  /^(?:agents|claude|gemini)(?:\.(?:local|override))?$/.test(openedAsKey(name.trim()));

/**
 * Check a name a person chose for a new note, file or folder, without its folder. It must work on
 * every system (release plan, D7), so a vault made here opens on Windows too.
 */
export function checkName(name: string, what = "A name"): string {
  const n = checkLinkable(name, what);
  if (/\.$/.test(n)) throw new CommandError("usage", `${what} cannot end with a dot.`);
  if (notPortable(n) !== null)
    throw new CommandError(
      "usage",
      `${what} cannot be "${n}": Windows keeps names like that for itself. Choose another.`,
    );
  return n;
}

/** A name links can carry: what every name a person types is checked for, old or new. */
function checkLinkable(name: string, what: string): string {
  const n = name.normalize("NFC").trim();
  if (n === "") throw new CommandError("usage", `${what} cannot be empty.`);
  if (n.startsWith(".")) throw new CommandError("usage", `${what} cannot start with a dot.`);
  if (BAD.test(n))
    throw new CommandError(
      "usage",
      `${what} cannot contain any of / \\ : * ? " < > | # ^ [ ], which links use.`,
    );
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[\u0000-\u001f\u007f]/.test(n))
    throw new CommandError("usage", `${what} cannot contain control characters.`);
  if (n.length > 200) throw new CommandError("usage", `${what} is too long.`);
  return n;
}

/**
 * Check a folder a person named: names separated by `/`, each checked, no leading or trailing `/`.
 * It may name a folder that is already there with a name other systems cannot take; one that does
 * not exist yet is checked with `newFolders` before anything is made in it.
 */
export function checkFolder(folder: string): string {
  const f = folder.trim().replace(/^\/+|\/+$/g, "");
  if (f === "") return "";
  return f
    .split("/")
    .map((part) => checkLinkable(part, "A folder name"))
    .join("/");
}

/**
 * Check the folders on the way to `folder` that are not there yet, which a write would make: each
 * is a new name, so it must work on every system. `exists` says whether a folder is there.
 */
export function newFolders(folder: string, exists: (folder: string) => boolean): void {
  if (folder === "") return;
  const parts = folder.split("/");
  const first = parts.findIndex((_, i) => !exists(parts.slice(0, i + 1).join("/")));
  if (first >= 0) for (const part of parts.slice(first)) checkName(part, "A folder name");
}

/** A note's path from its folder and name: `.md` is added if the name does not end with it. */
export function notePath(folder: string, name: string): string {
  const n = checkName(name.replace(/\.md$/i, ""), "A note's name");
  const f = checkFolder(folder);
  return f ? `${f}/${n}.md` : `${n}.md`;
}

export const folderOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * A name made portable to every system (release plan, D7), for names Pompom makes from text it was
 * given, where refusing would lose the file or the answer: the characters links and Windows refuse
 * become `by`, a dot or space at either end goes, and a name Windows keeps gets an underscore first. It may come back empty.
 */
export function portableName(name: string, by = "-"): string {
  let n = name.normalize("NFC").replace(REPLACED, by).trim();
  // No leading dot either: such a name would be hidden.
  n = n.replace(/[. ]+$/, "").replace(/^[. ]+/, "");
  return n !== "" && notPortable(n) !== null ? `_${n}` : n;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is replaced
const REPLACED = /[/\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g;

/** A dropped file's name made portable: for files that come from elsewhere, never refused for its characters. */
export function portableFileName(name: string): string {
  return checkName(portableName(name.slice(name.lastIndexOf("/") + 1)), "A file's name");
}
