// A capture's names in the vault (docs/capture-step2-plan.md parts D and F): a note's name from an
// untrusted title, by the vault's own name rules; a free path beside what is there; and a value
// kept with no `[[` or `]]`, which core would read as a link.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { checkName, isInstructionName } from "../files/names.ts";
import type { Vault } from "../vault/vault.ts";

/** A note's name from a page's title, by the vault's name rules: never empty, never refused. */
export function safeName(title: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are taken out
  let n = title.normalize("NFC").replace(/[/\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g, " ");
  n = n.replace(/\s+/g, " ").trim().replace(/^\.+/, "").replace(/\.+$/, "").trim();
  if (n.length > 120) n = `${n.slice(0, 120).trimEnd()}…`;
  if (!n) n = "Clipped page";
  // A page called "CLAUDE" is a page, not what an AI tool run in the vault should obey.
  if (isInstructionName(n)) return `${n} (page)`;
  try {
    return checkName(n);
  } catch {
    return `${n} (page)`;
  }
}

/** A free path for a new file: the name, then " 2", " 3" and on, never one that is there. */
export function freePath(
  vault: Vault,
  folder: string,
  name: string,
  ext: string,
  taken: Set<string>,
) {
  for (let n = 1; n < 1000; n++) {
    const file = `${n === 1 ? name : `${name} ${n}`}${ext}`;
    // "" is the vault's top.
    const path = folder === "" ? file : `${folder}/${file}`;
    if (!taken.has(path.toLowerCase()) && !vault.stat(path) && !existsSync(join(vault.root, path)))
      return path;
  }
  throw new CommandError("conflict", "No free name for the capture.");
}

/**
 * A property value as kept: quoted for YAML, and with no `[[` or `]]`, which core reads as a link
 * even inside a quoted value (Codex review); an address keeps them as percent codes.
 */
export const noLinks = (text: string) => text.replaceAll("[[", "[ [").replaceAll("]]", "] ]");
